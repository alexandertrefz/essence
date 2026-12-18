import type { common, enricher, parser } from "@essence-lang/interfaces"

import { bindNamespaceTarget } from "../types/inference"
import { bindsName } from "./declarationDemand"
import { type Enrichment } from "./enrichment"
import {
	noteNamespaceName,
	type ScopeVersions,
	scopeVersionSnapshot,
	scopeVersionsAreCurrent,
} from "./scope"
import {
	reportSpecifierIsNotANamespace,
	reportSpecifierNamesNoValue,
} from "./specifiers"
import {
	addLibraryConformances,
	addTravellingNamespaces,
	dropImportedHostNamespaces,
} from "./travellingNamespaces"

// The visible Namespaces each Scope answered with, kept while no version on
// its chain moved. See "Finding the Namespaces for a receiver" in
// DEVELOPMENT.md.
let namespacesInScopeCache = new WeakMap<
	enricher.Scope,
	{
		versions: ScopeVersions
		namespaces: Map<string, common.NamespaceType>
	}
>()

export function getAllNamespacesInScope(
	enrichment: Enrichment,
	identifier: parser.IdentifierNode | null,
): Map<string, common.NamespaceType> {
	let { scope } = enrichment

	// A named lookup walks to the nearest binding of the name, whatever it
	// is.
	if (identifier) {
		let namespaces: Map<string, common.NamespaceType> = new Map()
		let name = identifier.content
		let searchScope: enricher.Scope | null = scope

		while (searchScope !== null) {
			if (bindsName(searchScope, "value", name)) {
				let value = searchScope.members[name]

				if (value.kind === "Namespace") {
					namespaces.set(name, value)
				} else {
					reportSpecifierIsNotANamespace(
						identifier,
						value,
						Object.hasOwn(searchScope.declarations, name)
							? searchScope.declarations[name]
							: null,
						enrichment.diagnostics,
					)
				}

				return namespaces
			}

			searchScope = searchScope.parent
		}

		reportSpecifierNamesNoValue(identifier, enrichment)

		return namespaces
	}

	let cached = namespacesInScopeCache.get(scope)

	if (cached !== undefined && scopeVersionsAreCurrent(cached, scope)) {
		return cached.namespaces
	}

	// The parent's answer, amended by this Scope's own members.
	let parentNamespaces =
		scope.parent === null
			? EMPTY_NAMESPACES
			: getAllNamespacesInScope(enrichment.within(scope.parent), null)

	let travelling = scope.travellingNamespaces ?? []
	let library = scope.libraryConformances ?? []
	let amends = travelling.length > 0 || library.length > 0

	for (let key in scope.members) {
		if (
			scope.members[key]!.kind === "Namespace" ||
			parentNamespaces.has(key)
		) {
			amends = true

			break
		}
	}

	// A Scope that amends nothing shares its parent's answer by identity.
	let result = amends ? new Map(parentNamespaces) : parentNamespaces

	if (amends) {
		for (let key in scope.members) {
			let value = scope.members[key]!

			if (value.kind === "Namespace") {
				result.set(key, value)
				noteNamespaceName(key)
			} else {
				result.delete(key)
			}
		}

		addTravellingNamespaces(travelling, result, scope)
		addLibraryConformances(library, result, scope)
		dropImportedHostNamespaces(result)
	}

	namespacesInScopeCache.set(scope, {
		versions: scopeVersionSnapshot(scope),
		namespaces: result,
	})

	return result
}

// The shared answer for a Scope without a parent.
const EMPTY_NAMESPACES: Map<string, common.NamespaceType> = new Map()
// The visible Namespaces bucketed by the kind of Type they target. See
// "Finding the Namespaces for a receiver" in DEVELOPMENT.md.
type IndexedNamespace = {
	order: number
	name: string
	namespace: common.NamespaceType
}

type NamespaceIndex = {
	// Targets that can match any receiver.
	always: Array<IndexedNamespace>
	byKind: Map<common.Type["kind"], Array<IndexedNamespace>>
	// Record targets, each filed under its rarest member name.
	recordsByMember: Map<string, Array<IndexedNamespace>>
	// `for {}` targets every Record, so no member name can file them.
	recordsWithoutMembers: Array<IndexedNamespace>
}

let namespaceIndexes = new WeakMap<
	Map<string, common.NamespaceType>,
	NamespaceIndex
>()
function pushInto<Key>(
	map: Map<Key, Array<IndexedNamespace>>,
	key: Key,
	entry: IndexedNamespace,
): void {
	let bucket = map.get(key)

	if (bucket === undefined) {
		map.set(key, [entry])
	} else {
		bucket.push(entry)
	}
}

function buildNamespaceIndex(
	namespaces: Map<string, common.NamespaceType>,
): NamespaceIndex {
	let index: NamespaceIndex = {
		always: [],
		byKind: new Map(),
		recordsByMember: new Map(),
		recordsWithoutMembers: [],
	}

	let entries: Array<IndexedNamespace> = []
	let memberCounts: Map<string, number> = new Map()
	let order = 0

	for (let [name, namespace] of namespaces) {
		let entry = { order: order++, name, namespace }

		entries.push(entry)

		if (namespace.targetType?.kind === "Record") {
			for (let memberName in namespace.targetType.members) {
				memberCounts.set(
					memberName,
					(memberCounts.get(memberName) ?? 0) + 1,
				)
			}
		}
	}

	for (let entry of entries) {
		let targetType = entry.namespace.targetType

		// A Namespace without a target has no receiver.
		if (targetType === null || targetType === undefined) {
			continue
		}

		if (
			targetType.kind === "Union" ||
			targetType.kind === "Unknown" ||
			targetType.kind === "GenericUse"
		) {
			index.always.push(entry)
		} else if (
			targetType.kind === "List" ||
			targetType.kind === "GenericList"
		) {
			// The two List spellings share a bucket.
			pushInto(index.byKind, "List", entry)
		} else if (
			targetType.kind === "Dictionary" ||
			targetType.kind === "GenericDictionary"
		) {
			// And the two Dictionary spellings, for the same reason.
			pushInto(index.byKind, "Dictionary", entry)
		} else if (targetType.kind === "Record") {
			let rarest: string | null = null
			let rarestCount = Infinity

			for (let memberName in targetType.members) {
				let count = memberCounts.get(memberName) ?? 0

				if (count < rarestCount) {
					rarest = memberName
					rarestCount = count
				}
			}

			if (rarest === null) {
				index.recordsWithoutMembers.push(entry)
			} else {
				pushInto(index.recordsByMember, rarest, entry)
			}
		} else {
			pushInto(index.byKind, targetType.kind, entry)
		}
	}

	return index
}

// The Namespaces worth matching against `baseType`, a superset of those that
// match, in visible order. The Array is read-only, since a single bucket is
// returned itself.
function namespaceCandidatesFor(
	namespaces: Map<string, common.NamespaceType>,
	baseType: common.Type,
): Array<IndexedNamespace> {
	let index = namespaceIndexes.get(namespaces)

	if (index === undefined) {
		index = buildNamespaceIndex(namespaces)
		namespaceIndexes.set(namespaces, index)
	}

	let buckets: Array<Array<IndexedNamespace>> = []

	if (index.always.length > 0) {
		buckets.push(index.always)
	}

	collectKindCandidates(index, baseType, buckets)

	if (buckets.length === 0) {
		return EMPTY_CANDIDATES
	}

	if (buckets.length === 1) {
		return buckets[0]!
	}

	return mergeCandidateBuckets(buckets)
}

const EMPTY_CANDIDATES: Array<IndexedNamespace> = []
// The non-empty buckets a receiver of this kind reads, besides the ones every
// lookup reads. A refined receiver reads its base's and the refinements',
// and `matchTypes` decides which refinement fits.
function collectKindCandidates(
	index: NamespaceIndex,
	baseType: common.Type,
	buckets: Array<Array<IndexedNamespace>>,
): void {
	if (baseType.kind === "Refinement") {
		pushBucket(buckets, index.byKind.get("Refinement"))
		collectKindCandidates(index, baseType.base, buckets)

		return
	}

	if (baseType.kind === "Record") {
		pushBucket(buckets, index.recordsWithoutMembers)

		for (let memberName in baseType.members) {
			pushBucket(buckets, index.recordsByMember.get(memberName))
		}

		return
	}

	if (baseType.kind === "List" || baseType.kind === "GenericList") {
		// The two List spellings share one bucket.
		pushBucket(buckets, index.byKind.get("List"))

		return
	}

	if (
		baseType.kind === "Dictionary" ||
		baseType.kind === "GenericDictionary"
	) {
		// And the two Dictionary spellings, for the same reason.
		pushBucket(buckets, index.byKind.get("Dictionary"))

		return
	}

	pushBucket(buckets, index.byKind.get(baseType.kind))
}

function pushBucket(
	buckets: Array<Array<IndexedNamespace>>,
	bucket: Array<IndexedNamespace> | undefined,
): void {
	if (bucket !== undefined && bucket.length > 0) {
		buckets.push(bucket)
	}
}

// A merge of buckets each ascending by `order`, which is unique, so the
// result is the sorted concatenation. A linear scan for the smallest head
// suffices for so few buckets.
function mergeCandidateBuckets(
	buckets: Array<Array<IndexedNamespace>>,
): Array<IndexedNamespace> {
	let cursors: Array<number> = []
	let total = 0

	for (let bucket of buckets) {
		cursors.push(0)
		total += bucket.length
	}

	let merged: Array<IndexedNamespace> = []

	for (let written = 0; written < total; written++) {
		let smallestBucket = -1
		let smallestOrder = Infinity

		for (let index = 0; index < buckets.length; index++) {
			let cursor = cursors[index]!
			let bucket = buckets[index]!

			if (cursor >= bucket.length) {
				continue
			}

			let candidate = bucket[cursor]!

			if (candidate.order < smallestOrder) {
				smallestOrder = candidate.order
				smallestBucket = index
			}
		}

		merged.push(buckets[smallestBucket]![cursors[smallestBucket]!]!)
		cursors[smallestBucket]! += 1
	}

	return merged
}

// The remembered answers of `namespacesTargeting` for one Namespaces Map,
// which are pure: the inference each match makes is thrown away. See
// "Finding the Namespaces for a receiver" in DEVELOPMENT.md.
type TargetingAnswers = {
	// Receivers that are only their tag share one answer per tag.
	byTag: Map<string, Map<string, common.NamespaceType>>
	// Any other receiver, keyed by identity.
	byType: WeakMap<common.Type, Map<string, common.NamespaceType>>
}

// The Types with no field but `type`. The List and Dictionary Types are not
// among them, since their slots are fields.
const tagOnlyTypes: ReadonlySet<string> = new Set([
	"Unknown",
	"Error",
	"Boolean",
	"String",
	"Integer",
	"Rational",
	"Algebraic",
	"Transcendental",
])
let namespacesTargetingMemos = new WeakMap<
	Map<string, common.NamespaceType>,
	TargetingAnswers
>()
// Drops every candidate index and remembered answer, for a target rewritten
// in place.

export function forgetNamespaceTargets(): void {
	namespaceIndexes = new WeakMap()
	namespacesTargetingMemos = new WeakMap()
}

// Which of the given Namespaces target `baseType`, in the given order. It
// also answers for Namespaces not in scope, which "no such Method" asks about.
// The Map is shared, so a caller copies it before changing it.

export function namespacesTargeting(
	namespaces: Map<string, common.NamespaceType>,
	baseType: common.Type,
): Map<string, common.NamespaceType> {
	let memo = namespacesTargetingMemos.get(namespaces)

	if (memo === undefined) {
		memo = { byTag: new Map(), byType: new WeakMap() }
		namespacesTargetingMemos.set(namespaces, memo)
	}

	let byTag = tagOnlyTypes.has(baseType.kind)
	let remembered = byTag
		? memo.byTag.get(baseType.kind)
		: memo.byType.get(baseType)

	if (remembered !== undefined) {
		return remembered
	}

	let matchingNamespaces = computeNamespacesTargeting(namespaces, baseType)

	if (byTag) {
		memo.byTag.set(baseType.kind, matchingNamespaces)
	} else {
		memo.byType.set(baseType, matchingNamespaces)
	}

	return matchingNamespaces
}

function computeNamespacesTargeting(
	namespaces: Map<string, common.NamespaceType>,
	baseType: common.Type,
): Map<string, common.NamespaceType> {
	let matchingNamespaces: Map<string, common.NamespaceType> = new Map()

	// A generic Namespace matches by binding its Type Parameters, renamed
	// first by `bindNamespaceTarget`, against the receiver. The bindings only
	// select.
	for (let { name, namespace } of namespaceCandidatesFor(
		namespaces,
		baseType,
	)) {
		if (namespace.targetType) {
			if (namespace.targetType.kind === "Union") {
				// A Union receiver matches a Union target as a whole.
				if (bindNamespaceTarget(namespace, baseType) !== null) {
					matchingNamespaces.set(name, namespace)
					continue
				}

				for (let type of namespace.targetType.types) {
					if (
						bindNamespaceTarget(
							{
								targetType: type,
								generics: namespace.generics,
							},
							baseType,
						) !== null
					) {
						matchingNamespaces.set(name, namespace)
						break
					}
				}
			} else if (bindNamespaceTarget(namespace, baseType) !== null) {
				matchingNamespaces.set(name, namespace)
			}
		}
	}

	return matchingNamespaces
}

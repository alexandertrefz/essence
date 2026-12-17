// Inference built on `algebra.ts`: freshened Type Parameters, the Type a
// Namespace targets, phantom Type Arguments, undecided slots, and pairing a
// call's Arguments with its Parameters. See "Matching Arguments" in
// DEVELOPMENT.md.

import type { common } from "@essence-lang/interfaces"

import { overloadName } from "../helpers/names"
import {
	declaresMembers,
	undeclaredMembers,
} from "../helpers/undeclaredMembers"
import {
	bindingsWithErrorFallback,
	createInferenceContext,
	type GenericInferenceContext,
	isPartialOf,
	markBindings,
	matchesType,
	matchesTypeWithBindings,
	matchTypes,
	mentionedGenericNames,
	mergedRecordType,
	NESTED,
	OUTERMOST,
	restoreBindings,
	settleErrorBindings,
	signatureMatches,
} from "./algebra"
import { applyGenericBindings, type GenericBindings } from "./substitution"
import {
	decidesAnUndecidedSlot,
	flattenUnionMembers,
	freshGenericSeparator,
	genericNamesMentioned,
	missingRecordMembers,
	typeContainsUnknown,
	typeWalkFinds,
	withoutRefinements,
} from "./walks"

// The asynchrony a Type mismatch is one word short of, or null. Each is decided
// by assignability, so a `Future<Integer>` where a String is wanted is null.
//   - `"unstarted"`: a `Future<T>` stands where its `T` is wanted.
//   - `"in-flight"`: a `Started<T>` stands where its `T` is wanted.
//   - `"not-a-future"`: a `T` stands where a `Future<T>` is wanted.
export type AsynchronyMismatch = "unstarted" | "in-flight" | "not-a-future"

export function asynchronyMismatch(
	expected: common.Type,
	actual: common.Type,
): AsynchronyMismatch | null {
	if (
		(actual.kind === "Future" || actual.kind === "Started") &&
		expected.kind !== actual.kind &&
		matchesType(expected, actual.valueType)
	) {
		return actual.kind === "Future" ? "unstarted" : "in-flight"
	}

	if (
		expected.kind === "Future" &&
		actual.kind !== "Future" &&
		matchesType(expected.valueType, actual)
	) {
		return "not-a-future"
	}

	return null
}

// A counter for fresh names. Only its uniqueness matters, and it never reaches
// a Type a Program can observe, so compiling stays deterministic.
let freshGenericCounter = 0

// Whether a Type still holds a fresh Type Parameter this call has not solved.
// Such a slot is undecided, where an enclosing Function's own Type Parameter is
// a decision, so it must never be recorded as one.
export function mentionsUnsolvedTypeParameter(type: common.Type): boolean {
	return typeWalkFinds(
		type,
		(record) =>
			record.kind === "GenericUse" &&
			typeof record.name === "string" &&
			record.name.includes(freshGenericSeparator),
	)
}

// Renames a signature's Generics to fresh names for one call's Argument
// matching, so a caller's same-named Generic can not collide with them. See
// "Freshened Type Parameters" in DEVELOPMENT.md.
export function createFreshenedInference(signature: common.BaseFunction): {
	parameterTypes: common.BaseFunction["parameterTypes"]
	context: GenericInferenceContext
	freshToOriginal: Map<common.GenericName, common.GenericName>
} {
	if (signature.generics.length === 0) {
		return {
			parameterTypes: signature.parameterTypes,
			context: {
				bindableNames: new Set(),
				bindings: new Map(),
			},
			freshToOriginal: new Map(),
		}
	}

	let rename: GenericBindings = new Map()
	let freshToOriginal = new Map<common.GenericName, common.GenericName>()

	for (let generic of signature.generics) {
		let freshName = `${generic.name}${freshGenericSeparator}${(freshGenericCounter += 1)}`

		freshToOriginal.set(freshName, generic.name)
		rename.set(generic.name, { kind: "GenericUse", name: freshName })
	}

	let bindableNames = new Set<common.GenericName>()
	let bindings: GenericBindings = new Map()

	for (let generic of signature.generics) {
		let freshName = (rename.get(generic.name) as common.GenericUse).name

		if (generic.infer) {
			bindableNames.add(freshName)
		} else if (generic.defaultType !== null) {
			bindableNames.add(freshName)
			bindings.set(
				freshName,
				applyGenericBindings(generic.defaultType, rename),
			)
		}
	}

	let parameterTypes = signature.parameterTypes.map((parameter) => ({
		...parameter,
		type: applyGenericBindings(parameter.type, rename),
	}))

	return {
		parameterTypes,
		context: { bindableNames, bindings },
		freshToOriginal,
	}
}

// `matchArguments` over a freshened signature. A refusal carries what the
// inference bound, under the signature's own names. A report then judges a
// refused Argument against the Type Parameters the others decided.
export function matchFreshened<Reading>(
	inference: ReturnType<typeof createFreshenedInference>,
	matchableArguments: Array<MatchableArgument<Reading>>,
	reading: Reading,
	collectAllMismatches: boolean,
): ArgumentMatchResult {
	let result = matchArguments(
		inference.parameterTypes,
		matchableArguments,
		reading,
		{ collectAllMismatches, inference: inference.context },
	)

	if (result.type !== "ArgumentMismatch") {
		return result
	}

	let rename: GenericBindings = new Map()
	let decided: GenericBindings = new Map()

	for (let [fresh, original] of inference.freshToOriginal) {
		rename.set(fresh, { kind: "GenericUse", name: original })
	}

	for (let [fresh, bound] of inference.context.bindings) {
		let original = inference.freshToOriginal.get(fresh)

		if (original !== undefined) {
			decided.set(original, applyGenericBindings(bound, rename))
		}
	}

	return { ...result, decided }
}

// A Choice's Type Parameters renamed fresh for the payload match that binds
// them. An unbound one keeps its fresh name. See "Freshened Type Parameters" in
// DEVELOPMENT.md.
export function createFreshenedChoiceInference(
	choiceGenerics: Array<common.GenericDeclaration>,
): {
	rename: GenericBindings
	freshNames: Array<common.GenericName>
	context: GenericInferenceContext
} {
	let rename: GenericBindings = new Map()
	let freshNames: Array<common.GenericName> = []

	for (let generic of choiceGenerics) {
		let freshName = `${generic.name}${freshGenericSeparator}${(freshGenericCounter += 1)}`

		freshNames.push(freshName)
		rename.set(generic.name, { kind: "GenericUse", name: freshName })
	}

	return {
		rename,
		freshNames,
		context: {
			// Every one binds, since a Choice's Type Parameters are applied, not
			// declared `infer`.
			bindableNames: new Set(freshNames),
			bindings: new Map(),
		},
	}
}

// Substitutes each binding of one call into the others until nothing moves,
// while the names are fresh. Capped at one pass per binding. See "Freshened Type
// Parameters" in DEVELOPMENT.md.
function settlePins(bindings: GenericBindings): GenericBindings {
	let settled = bindings

	for (let pass = 0; pass < bindings.size; pass += 1) {
		let next: GenericBindings = new Map()
		let moved = false

		for (let [name, type] of settled) {
			let applied = applyGenericBindings(type, settled)

			moved ||= applied !== type
			next.set(name, applied)
		}

		if (!moved) {
			return settled
		}

		settled = next
	}

	return settled
}

// Translates bindings made under fresh names back to the declared names, keys
// and values. `settlePins` first settles any `defaultType` pin under the fresh
// names.
export function unfreshenBindings(
	bindings: GenericBindings,
	freshToOriginal: Map<common.GenericName, common.GenericName>,
): GenericBindings {
	if (freshToOriginal.size === 0) {
		return bindings
	}

	// The usual case: no binding mentions a pin or a fresh name, so only the keys
	// change. The memoised mention sets answer that without a walk.
	if (!bindingsMentionAPin(bindings, freshToOriginal)) {
		let renamedKeys: GenericBindings = new Map()

		for (let [name, type] of bindings) {
			renamedKeys.set(freshToOriginal.get(name) ?? name, type)
		}

		return renamedKeys
	}

	let reverse: GenericBindings = new Map()

	for (let [fresh, original] of freshToOriginal) {
		reverse.set(fresh, { kind: "GenericUse", name: original })
	}

	let result: GenericBindings = new Map()

	for (let [name, type] of settlePins(bindings)) {
		result.set(
			freshToOriginal.get(name) ?? name,
			applyGenericBindings(type, reverse),
		)
	}

	return result
}

// Whether any binding value names a Parameter this call bound or a fresh name.
// False means only the keys have to move.
function bindingsMentionAPin(
	bindings: GenericBindings,
	freshToOriginal: Map<common.GenericName, common.GenericName>,
): boolean {
	for (let [, type] of bindings) {
		for (let mentioned of mentionedGenericNames(type)) {
			if (bindings.has(mentioned) || freshToOriginal.has(mentioned)) {
				return true
			}
		}
	}

	return false
}

// A Namespace as the specificity order sees it: the target as declared, and its
// open Generics. See "Namespace targets" in DEVELOPMENT.md.
export type NamespaceTarget = {
	targetType: common.Type | null
	generics: Array<common.GenericDeclaration>
}

// A Namespace's own Generics bound from a receiver, or null where its target
// does not cover it. Every "does this Namespace target that value" question asks
// here. See "Namespace targets" in DEVELOPMENT.md.
export function bindNamespaceTarget(
	pattern: NamespaceTarget,
	subject: common.Type,
): GenericBindings | null {
	return matchNamespaceTarget(pattern, subject)?.bindings ?? null
}

// The bindings of `bindNamespaceTarget` that only the receiver's Type
// Arguments decide, since no payload names them. Null where the target does
// not cover the receiver.
export function typeArgumentBindings(
	pattern: NamespaceTarget,
	subject: common.Type,
): GenericBindings | null {
	let matched = matchNamespaceTarget(pattern, subject)

	return matched === null
		? null
		: new Map(
				[...matched.bindings].filter(([name]) =>
					matched.fromTypeArguments.has(name),
				),
			)
}

// Whether a Namespace's target covers a receiver by its payloads alone, as it
// would were the receiver's Type Arguments not asked. A Union target counts
// whole or by a member, as the lookup counts it.
export function coversApartFromTypeArguments(
	pattern: NamespaceTarget,
	subject: common.Type,
): boolean {
	let target = pattern.targetType
	let members = target?.kind === "Union" ? target.types : []

	return [target, ...members].some((targetType) => {
		if (targetType === null) {
			return false
		}

		let renamed = renamedNamespaceTarget(targetType, pattern.generics)

		return matchesTypeWithBindings(
			renamed.target,
			subject,
			createInferenceContext(renamed.generics),
		)
	})
}

function matchNamespaceTarget(
	pattern: NamespaceTarget,
	subject: common.Type,
): {
	bindings: GenericBindings
	fromTypeArguments: Set<common.GenericName>
} | null {
	if (pattern.targetType === null) {
		return null
	}

	if (pattern.generics.length === 0) {
		return matchesType(pattern.targetType, subject) &&
			bindCaseTypeArguments(
				pattern.targetType,
				subject,
				createInferenceContext([]),
			) !== null
			? { bindings: new Map(), fromTypeArguments: new Set() }
			: null
	}

	let renamed = renamedNamespaceTarget(pattern.targetType, pattern.generics)
	let context = createInferenceContext(renamed.generics)

	if (!matchesTypeWithBindings(renamed.target, subject, context)) {
		return null
	}

	let bound = bindCaseTypeArguments(renamed.target, subject, context)

	if (bound === null) {
		return null
	}

	settleErrorBindings(context)

	return {
		bindings: unfreshenBindings(context.bindings, renamed.freshToOriginal),
		fromTypeArguments: new Set(
			[...bound].map((name) => renamed.freshToOriginal.get(name) ?? name),
		),
	}
}

// Binds the Generics a subject Case's payload leaves to its Type Arguments,
// where every such Case agrees, and answers their names. Null where a Case's
// Type Arguments fit no Case of the same tag in the pattern.
function bindCaseTypeArguments(
	pattern: common.Type,
	subject: common.Type,
	context: GenericInferenceContext,
): Set<common.GenericName> | null {
	let arms = choiceCasesOf(pattern)
	let decided = new Map<common.GenericName, Array<common.Type>>()

	for (let carrier of choiceCasesOf(subject)) {
		// Only a Case of a generic Choice carries Type Arguments.
		if (carrier.typeArguments === undefined) {
			continue
		}

		let sameTag = arms.filter(
			(arm) => arm.choice === carrier.choice && arm.name === carrier.name,
		)

		if (sameTag.length === 0) {
			continue
		}

		let fitting = sameTag
			.map((arm) => typeArgumentsFit(arm, carrier, context.bindableNames))
			.find((bindings): bindings is GenericBindings => bindings !== null)

		if (fitting === undefined) {
			return null
		}

		for (let [name, type] of fitting) {
			decided.set(name, [...(decided.get(name) ?? []), type])
		}
	}

	let bound = new Set<common.GenericName>()

	for (let [name, [first, ...rest]] of decided) {
		let agreed = rest.every(
			(type) => matchesType(first, type) && matchesType(type, first),
		)

		if (agreed && !context.bindings.has(name)) {
			context.bindings.set(name, first)
			bound.add(name)
		}
	}

	return bound
}

// What a pattern's Case binds from a subject Case's Type Arguments, or null
// where one does not fit. Each Type Argument is matched on its own, so two
// that bind a Generic differently leave it open. A Generic the pattern's
// payload names is the payload's, so its binding here is dropped.
function typeArgumentsFit(
	arm: common.CaseType,
	carrier: common.CaseType,
	bindableNames: Set<common.GenericName>,
): GenericBindings | null {
	let payloadNames = payloadGenericNames(arm)
	let carried = carrier.typeArguments ?? []
	let kept: GenericBindings = new Map()
	let clashing = new Set<common.GenericName>()

	for (let [index, argument] of (arm.typeArguments ?? []).entries()) {
		let actual = carried[index]
		let scratch: GenericInferenceContext = {
			bindableNames,
			bindings: new Map(),
		}

		if (actual === undefined || typeContainsUnknown(actual)) {
			continue
		}

		if (!matchTypes(argument, actual, scratch, NESTED)) {
			return null
		}

		for (let [name, type] of scratch.bindings) {
			let held = kept.get(name)

			if (payloadNames.has(name)) {
				continue
			}

			if (held === undefined) {
				kept.set(name, type)
			} else if (!matchesType(held, type) || !matchesType(type, held)) {
				clashing.add(name)
			}
		}
	}

	for (let name of clashing) {
		kept.delete(name)
	}

	return kept
}

// The positions of a Case's Type Arguments that name a phantom Type Parameter
// of its Choice, one no payload of any of its Cases names.
export type PhantomPositions = (carrier: common.CaseType) => Array<number>

export type PhantomMismatch = {
	carrier: common.CaseType
	index: number
	target: common.Type
	actual: common.Type
}

// Remembered per declaration, which every Case of the Choice reads.
const phantomParametersMemo = new WeakMap<
	common.Type,
	Array<[number, common.GenericName]>
>()

// The phantom Type Parameters of a generic Choice's declaration, by position,
// or null for anything else. The caller finds the declaration.
export function phantomParametersOf(
	declared: common.Type,
): Array<[number, common.GenericName]> | null {
	if (
		declared.kind !== "GenericAlias" ||
		declared.aliasedType.kind !== "Union"
	) {
		return null
	}

	let remembered = phantomParametersMemo.get(declared)

	if (remembered === undefined) {
		let named = new Set(
			flattenUnionMembers(declared.aliasedType).flatMap((member) =>
				member.kind === "Case"
					? Object.values(member.members).flatMap((payload) => [
							...genericNamesMentioned(payload),
						])
					: [],
			),
		)

		remembered = declared.generics.flatMap((generic, index) =>
			named.has(generic.name)
				? []
				: [[index, generic.name] as [number, common.GenericName]],
		)
		phantomParametersMemo.set(declared, remembered)
	}

	return remembered
}

// The first phantom Type Argument of a subject's Cases that the target does
// not take, compared strictly once the target is bound by everything else.
// Null where each one fits. See "Phantom Type Arguments" in
// packages/compiler/src/enricher/DEVELOPMENT.md.
export function phantomMismatchOf(
	pattern: NamespaceTarget & { targetType: common.Type },
	subject: common.Type,
	phantom: PhantomPositions,
): PhantomMismatch | null {
	// Nearly no Choice has a phantom Type Parameter, so nothing is matched then.
	let carriers = choiceCasesOf(subject).filter(
		(carrier) =>
			carrier.typeArguments !== undefined && phantom(carrier).length > 0,
	)

	if (carriers.length === 0) {
		return null
	}

	let renamed = renamedNamespaceTarget(pattern.targetType, pattern.generics)
	let context = createInferenceContext(renamed.generics)

	if (
		!matchesTypeWithBindings(renamed.target, subject, context) ||
		bindCaseTypeArguments(renamed.target, subject, context) === null
	) {
		return null
	}

	let arms = choiceCasesOf(renamed.target)

	for (let carrier of carriers) {
		let positions = phantom(carrier)
		let mismatches = arms
			.filter(
				(arm) =>
					arm.choice === carrier.choice && arm.name === carrier.name,
			)
			.map((arm) =>
				strictPhantomMismatch(arm, carrier, positions, context),
			)

		if (mismatches.length > 0 && !mismatches.includes(null)) {
			let first = mismatches[0]!
			let original: GenericBindings = new Map(
				[...renamed.freshToOriginal].map(([fresh, name]) => [
					fresh,
					{ kind: "GenericUse", name },
				]),
			)

			return {
				...first,
				target: applyGenericBindings(first.target, original),
			}
		}
	}

	return null
}

// One pattern Case's first phantom Type Argument the subject Case contradicts.
// The other Type Arguments bind first, each where it fits.
function strictPhantomMismatch(
	arm: common.CaseType,
	carrier: common.CaseType,
	positions: Array<number>,
	context: GenericInferenceContext,
): PhantomMismatch | null {
	let bound: GenericInferenceContext = {
		bindableNames: context.bindableNames,
		bindings: new Map(context.bindings),
	}
	let pairs = (arm.typeArguments ?? []).flatMap((target, index) => {
		let actual = carrier.typeArguments?.[index]

		return actual === undefined || typeContainsUnknown(actual)
			? []
			: [{ index, target, actual }]
	})

	for (let pair of pairs.filter(({ index }) => !positions.includes(index))) {
		let mark = markBindings(bound)

		if (!matchTypes(pair.target, pair.actual, bound, NESTED)) {
			restoreBindings(bound, mark)
		}
	}

	let mismatch = pairs.find(
		({ index, target, actual }) =>
			positions.includes(index) &&
			!matchTypes(target, actual, bound, NESTED),
	)

	return mismatch === undefined
		? null
		: {
				...mismatch,
				carrier,
				target: applyGenericBindings(mismatch.target, bound.bindings),
			}
}

// Remembered per Case, which a Namespace renames once.
const payloadGenericNamesMemo = new WeakMap<
	common.CaseType,
	Set<common.GenericName>
>()

function payloadGenericNames(arm: common.CaseType): Set<common.GenericName> {
	let remembered = payloadGenericNamesMemo.get(arm)

	if (remembered === undefined) {
		remembered = new Set(
			Object.values(arm.members).flatMap((member) => [
				...genericNamesMentioned(member),
			]),
		)
		payloadGenericNamesMemo.set(arm, remembered)
	}

	return remembered
}

// The differing Type Arguments a subject's Cases carry where a Choice pattern
// names `genericName`, or null where they agree.
export function disagreeingTypeArguments(
	pattern: common.Type,
	subject: common.Type,
	genericName: common.GenericName,
): { choice: string; arity: number; typeArguments: Array<common.Type> } | null {
	let patternCase = choiceCasesOf(pattern)[0]
	let index =
		patternCase?.typeArguments?.findIndex(
			(argument) =>
				argument.kind === "GenericUse" && argument.name === genericName,
		) ?? -1

	if (patternCase === undefined || index === -1) {
		return null
	}

	let typeArguments: Array<common.Type> = []

	for (let carrier of choiceCasesOf(subject)) {
		let argument = carrier.typeArguments?.[index]

		if (carrier.choice !== patternCase.choice) {
			continue
		}

		if (argument === undefined) {
			return null
		}

		if (
			!typeArguments.some(
				(seen) =>
					matchesType(seen, argument) && matchesType(argument, seen),
			)
		) {
			typeArguments.push(argument)
		}
	}

	return typeArguments.length > 1
		? {
				choice: patternCase.choice,
				arity: patternCase.typeArguments!.length,
				typeArguments,
			}
		: null
}

function choiceCasesOf(type: common.Type): Array<common.CaseType> {
	if (type.kind === "Case") {
		return [type]
	}

	return type.kind === "Union"
		? type.types.filter(
				(member): member is common.CaseType => member.kind === "Case",
			)
		: []
}

// A Namespace's Generics under fresh names, its target rewritten to use them,
// and the way back. It depends on the pattern alone.
type RenamedNamespaceTarget = {
	generics: Array<common.GenericDeclaration>
	target: common.Type
	freshToOriginal: Map<common.GenericName, common.GenericName>
	declaredGenerics: Array<common.GenericDeclaration>
}

// Keyed by the target Type object, which outlives the wrapper a caller builds
// per candidate. See "Namespace targets" in DEVELOPMENT.md.
const renamedNamespaceTargets = new WeakMap<
	common.Type,
	RenamedNamespaceTarget
>()

// One set of fresh names per Namespace, reused for every receiver. Exported for
// its spec. See "Namespace targets" in DEVELOPMENT.md.
export function renamedNamespaceTarget(
	targetType: common.Type,
	declaredGenerics: Array<common.GenericDeclaration>,
): RenamedNamespaceTarget {
	let remembered = renamedNamespaceTargets.get(targetType)

	if (
		remembered !== undefined &&
		remembered.declaredGenerics === declaredGenerics
	) {
		return remembered
	}

	let rename: GenericBindings = new Map()
	let freshToOriginal = new Map<common.GenericName, common.GenericName>()

	for (let generic of declaredGenerics) {
		let freshName = `${generic.name}${freshGenericSeparator}${(freshGenericCounter += 1)}`

		freshToOriginal.set(freshName, generic.name)
		rename.set(generic.name, { kind: "GenericUse", name: freshName })
	}

	let renamed: RenamedNamespaceTarget = {
		generics: declaredGenerics.map((generic) => ({
			...generic,
			name: (rename.get(generic.name) as common.GenericUse).name,
			defaultType:
				generic.defaultType === null
					? null
					: applyGenericBindings(generic.defaultType, rename),
		})),
		target: applyGenericBindings(targetType, rename),
		freshToOriginal,
		declaredGenerics,
	}

	renamedNamespaceTargets.set(targetType, renamed)

	return renamed
}

// Whether `pattern`'s target covers `subject` with its own Generics open:
// `List<ItemType>` covers `List<Integer>`, `List<List<ItemType>>` only the nested.
function targetCoversAsPattern(
	pattern: NamespaceTarget,
	subject: common.Type,
): boolean {
	return bindNamespaceTarget(pattern, subject) !== null
}

// The specificity order over overlapping Namespaces, for dispatch and
// conformance alike. See "Specificity" in DEVELOPMENT.md.
function isStrictlyMoreSpecificTarget(
	target: NamespaceTarget,
	other: NamespaceTarget,
): boolean {
	if (target.targetType === null || other.targetType === null) {
		return false
	}

	return (
		targetCoversAsPattern(other, target.targetType) &&
		!targetCoversAsPattern(target, other.targetType)
	)
}

// Keeps the candidates no other is strictly more specific than, or all of them
// where a cyclic order would leave none.
export function filterMostSpecificByTarget<Candidate>(
	candidates: Array<Candidate>,
	targetOf: (candidate: Candidate) => NamespaceTarget,
): Array<Candidate> {
	let mostSpecific = candidates.filter(
		(candidate) =>
			!candidates.some(
				(other) =>
					other !== candidate &&
					isStrictlyMoreSpecificTarget(
						targetOf(other),
						targetOf(candidate),
					),
			),
	)

	return mostSpecific.length > 0 ? mostSpecific : candidates
}

// `stored` with every Unknown slot `value` answers filled in, or `stored` itself.
// See "Filling undecided slots" in DEVELOPMENT.md.
export function resolveUnknownSlots(
	stored: common.Type,
	value: common.Type,
): common.Type {
	// The Types being walked, a guard for a Type naming itself.
	let visiting = new Set<common.Type>()

	let resolve = (stored: common.Type, written: common.Type): common.Type => {
		if (stored === written || visiting.has(stored)) {
			return stored
		}

		// A decision never carries a refinement: a slot holds many values, and a
		// refinement proves something of one.
		if (stored.kind === "Unknown") {
			return decidesAnUndecidedSlot(written)
				? withoutRefinements(written)
				: stored
		}

		// A refinement over the container is looked through, and its proof dropped.
		let value = written

		while (value.kind === "Refinement") {
			value = value.base
		}

		// A written Union is resolved member by member and merged by
		// `agreedDecisions`, before the visiting guard, since each member is smaller.
		if (value.kind === "Union" && stored.kind !== "Union") {
			return agreedDecisions(
				stored,
				value.types.map((member) => resolve(stored, member)),
			)
		}

		visiting.add(stored)

		try {
			if (stored.kind === "List" && value.kind === "List") {
				let itemType = resolve(stored.itemType, value.itemType)

				return itemType === stored.itemType
					? stored
					: { kind: "List", itemType }
			}

			// One slot each, as a List's item Type.
			if (stored.kind === "Future" && value.kind === "Future") {
				let valueType = resolve(stored.valueType, value.valueType)

				return valueType === stored.valueType
					? stored
					: { kind: "Future", valueType }
			}

			if (stored.kind === "Started" && value.kind === "Started") {
				let valueType = resolve(stored.valueType, value.valueType)

				return valueType === stored.valueType
					? stored
					: { kind: "Started", valueType }
			}

			// Each slot is filled independently.
			if (stored.kind === "Dictionary" && value.kind === "Dictionary") {
				let keyType = resolve(stored.keyType, value.keyType)
				let valueType = resolve(stored.valueType, value.valueType)

				return keyType === stored.keyType &&
					valueType === stored.valueType
					? stored
					: { kind: "Dictionary", keyType, valueType }
			}

			if (stored.kind === "Record" && value.kind === "Record") {
				let members: Record<string, common.Type> = {}
				let pinned = false

				for (let [name, memberType] of Object.entries(stored.members)) {
					let valueMember = value.members[name]
					let resolved =
						valueMember === undefined
							? memberType
							: resolve(memberType, valueMember)

					members[name] = resolved
					pinned ||= resolved !== memberType
				}

				return pinned ? { kind: "Record", members } : stored
			}

			if (stored.kind === "Union" && value.kind === "Union") {
				// Arms pair by shape, only where exactly one written arm has it.
				let types = stored.types.map((arm) => {
					let candidates = value.types.filter(
						(candidate) => candidate.kind === arm.kind,
					)

					return candidates.length === 1
						? resolve(arm, candidates[0])
						: arm
				})

				// The name and the alias go with the arm they described.
				return types.some((arm, index) => arm !== stored.types[index])
					? { kind: "Union", types }
					: stored
			}

			return stored
		} finally {
			visiting.delete(stored)
		}
	}

	return resolve(stored, value)
}

// What several readings of `stored` agree its blanks are, slot by slot. One
// answer decides a slot, and differing answers leave it open.
function agreedDecisions(
	stored: common.Type,
	candidates: Array<common.Type>,
): common.Type {
	if (stored.kind === "Unknown") {
		let [first, ...rest] = candidates.filter(
			(candidate) => candidate.kind !== "Unknown",
		)

		if (first === undefined) {
			return stored
		}

		return rest.every(
			(other) => matchesType(first, other) && matchesType(other, first),
		)
			? first
			: stored
	}

	if (stored.kind === "List") {
		let itemType = agreedDecisions(
			stored.itemType,
			candidates.map((candidate) =>
				candidate.kind === "List"
					? candidate.itemType
					: stored.itemType,
			),
		)

		return itemType === stored.itemType
			? stored
			: { kind: "List", itemType }
	}

	if (stored.kind === "Future" || stored.kind === "Started") {
		let shape = stored.kind
		let valueType = agreedDecisions(
			stored.valueType,
			candidates.map((candidate) =>
				candidate.kind === shape
					? candidate.valueType
					: stored.valueType,
			),
		)

		if (valueType === stored.valueType) {
			return stored
		}

		return shape === "Future"
			? { kind: "Future", valueType }
			: { kind: "Started", valueType }
	}

	if (stored.kind === "Dictionary") {
		let keyType = agreedDecisions(
			stored.keyType,
			candidates.map((candidate) =>
				candidate.kind === "Dictionary"
					? candidate.keyType
					: stored.keyType,
			),
		)
		let valueType = agreedDecisions(
			stored.valueType,
			candidates.map((candidate) =>
				candidate.kind === "Dictionary"
					? candidate.valueType
					: stored.valueType,
			),
		)

		return keyType === stored.keyType && valueType === stored.valueType
			? stored
			: { kind: "Dictionary", keyType, valueType }
	}

	// Member by member, so `{ evens = [], odds = [] }` is decided one member per
	// branch.
	if (stored.kind === "Record") {
		let members: Record<string, common.Type> = {}
		let pinned = false

		for (let [name, memberType] of Object.entries(stored.members)) {
			let resolved = agreedDecisions(
				memberType,
				candidates.map((candidate) =>
					candidate.kind === "Record" &&
					Object.hasOwn(candidate.members, name)
						? candidate.members[name]
						: memberType,
				),
			)

			members[name] = resolved
			pinned ||= resolved !== memberType
		}

		return pinned ? { kind: "Record", members } : stored
	}

	// Arm by arm and by position, since every candidate came from the same
	// `stored`.
	if (stored.kind === "Union") {
		let arms = stored.types
		let types = arms.map((arm, index) =>
			agreedDecisions(
				arm,
				candidates.map((candidate) =>
					candidate.kind === "Union" &&
					candidate.types.length === arms.length
						? candidate.types[index]
						: arm,
				),
			),
		)

		return types.some((arm, index) => arm !== arms[index])
			? { kind: "Union", types }
			: stored
	}

	return stored
}

// The Method fulfilling a requirement, with its emitted name: a Simple Method,
// or the first matching Overload, as a call resolves. Staticness must agree.
export function findFulfillingMethod(
	methodName: string,
	requirement: common.BaseFunction,
	requiresStatic: boolean,
	implementation: common.MethodType,
): { name: string; method: common.BaseFunction } | null {
	if (
		implementation.kind === "SimpleMethod" ||
		implementation.kind === "StaticMethod"
	) {
		if ((implementation.kind === "StaticMethod") !== requiresStatic) {
			return null
		}

		return signatureMatches(requirement, implementation, null, {
			compareLabels: true,
		})
			? { name: methodName, method: implementation }
			: null
	}

	if ((implementation.kind === "OverloadedStaticMethod") !== requiresStatic) {
		return null
	}

	for (let [index, overload] of implementation.overloads.entries()) {
		if (
			signatureMatches(requirement, overload, null, {
				compareLabels: true,
			})
		) {
			return {
				name: overloadName(methodName, index),
				method: overload,
			}
		}
	}

	return null
}

// An Argument as `matchArguments` reads it. `getType` is asked only after the
// label matched, since enriching can report. A reading reports into the
// caller's `Reading`, which `matchArguments` hands on unread. A function that
// asks no reading takes `MatchableArgument` alone, which accepts any.
export type MatchableArgument<Reading = never> = {
	name: string | null
	getType: (position: ArgumentPosition, reading: Reading) => common.Type
	// Set on an Argument that binds no Type Parameter, a prefixed Case construction
	// with no Type Arguments, which its Parameter decides.
	bindsNothing?: boolean
	// Set while the call chooses among several Overloads. Every position the
	// Argument is read at then says so.
	amongOverloads?: true
	// Set where a caller reads the Arguments for one of several candidates.
	// Every position the Argument is read at carries it, unread here. See
	// "Probes" in packages/compiler/src/enricher/DEVELOPMENT.md.
	probe?: object
	// The enriched value as a merge into the position's Type reads it, so a
	// Literal with a path key is measured by its merge. Asked lazily, since it
	// enriches.
	mergedValue?: (
		position: ArgumentPosition,
		reading: Reading,
	) => common.typed.ExpressionNode | null | undefined
	// Set on an Argument written as a Record Literal, the only kind that may be
	// partial. See "Partial Record Arguments" in DEVELOPMENT.md.
	spellsItsMembers?: boolean
	// Set on an Argument written as a Record, List or Dictionary Literal.
	// See "Undeclared members" in packages/compiler/src/helpers/DEVELOPMENT.md.
	writtenLiteral?: boolean
}

// Where a match read one Argument: its Parameter's Type with the bindings
// known then, and the call's bindings. The match goes on filling them, so an
// Argument matched before its Type Parameters were decided reads them later.
// Each reading makes a position of its own, so what was read there can be
// found by it. See "Argument positions" in
// packages/compiler/src/enricher/DEVELOPMENT.md.
export type ArgumentPosition = {
	expectedType: common.Type
	bindings: GenericBindings | null
	// The Parameter's Type as declared, its Type Parameters left open. Absent
	// where a question reads the Argument away from its Parameter.
	declaredType?: common.Type
	// Set where the call chooses among several Overloads, from the Argument's
	// `amongOverloads`.
	amongOverloads?: true
	// The candidate's probe the Argument was read in, from its `probe`.
	probe?: object
	// Set on the positions of a match whose empty seeds the call decided. A
	// written container read there takes the Parameter Type the call decided.
	// See "Seeds an Invocation decides" in
	// packages/compiler/src/enricher/DEVELOPMENT.md.
	seedsDecided?: true
	// Set by the reading where it admitted the Argument only by converting it,
	// as an Integer is read as a Rational. See "Integers where a Rational is
	// declared" in packages/compiler/src/enricher/DEVELOPMENT.md.
	converted?: true
}

// Each Argument's position, in written order, or null for one never read.
export type ArgumentPositions = Array<ArgumentPosition | null>

// Which Argument each Parameter was given, or null for a default, and the
// omitted Parameters, both indexed over the full signature, receiver included.
export type ArgumentPairing = {
	forParameter: Array<number | null>
	omittedParameterIndices: Array<number>
}

// What one refused Argument was refused for, collected only for a report.
// `argumentType` is null where the label disagreed. `matchedParameters` orders
// candidates by how far the call got.
export type ArgumentMismatchDetail = {
	argumentIndex: number
	parameterIndex: number
	matchedParameters: number
	expectedType: common.Type
	argumentType: common.Type | null
}

export type ArgumentMatchResult =
	| {
			type: "Match"
			omittedParameterIndices: Array<number>
			positions: ArgumentPositions
	  }
	| { type: "ArityMismatch" }
	| (ArgumentMismatch & { positions: ArgumentPositions })

export type ArgumentMismatch = {
	type: "ArgumentMismatch"
	mismatchedArgumentIndices: Array<number>
	// For Argument `i`, the Parameter it was paired with, for the Validator.
	parameterForArgument: Array<number>
	// Set by `matchFreshened`.
	decided?: GenericBindings
}

// Collects every Type Parameter of this call that `type` mentions. Opaque
// Generics of an enclosing definition are not collected.
function collectBindableGenerics(
	type: common.Type,
	context: GenericInferenceContext,
	into: Set<common.GenericName>,
): void {
	typeWalkFinds(type, (record) => {
		if (
			record.kind === "GenericUse" &&
			typeof record.name === "string" &&
			context.bindableNames.has(record.name)
		) {
			into.add(record.name)
		}

		return false
	})
}

// Whether a callback's Parameters mention an unbound Type Parameter. Its return
// Type is one the callback binds, so it is not asked.
function callbackWaitsOnUnboundGeneric(
	callback: common.FunctionType,
	boundSoFar: ReadonlySet<common.GenericName>,
	context: GenericInferenceContext,
): boolean {
	let needed = new Set<common.GenericName>()

	for (let parameter of callback.parameterTypes) {
		collectBindableGenerics(parameter.type, context, needed)
	}

	for (let name of needed) {
		if (!boundSoFar.has(name)) {
			return true
		}
	}

	return false
}

// Whether a callback's Parameters read a Type Parameter that only an Error has
// met so far. See "Type Parameters" in DEVELOPMENT.md.
function callbackWaitsOnError(
	callback: common.Type,
	context: GenericInferenceContext | null,
): boolean {
	if (callback.kind !== "Function" || context?.metError === undefined) {
		return false
	}

	let needed = new Set<common.GenericName>()

	for (let parameter of callback.parameterTypes) {
		collectBindableGenerics(parameter.type, context, needed)
	}

	return [...needed].some(
		(name) =>
			context.metError?.has(name) === true && !context.bindings.has(name),
	)
}

// Whether a Parameter Type mentions an unbound Type Parameter of this call.
function parameterWaitsOnUnboundGeneric(
	parameterType: common.Type,
	boundSoFar: ReadonlySet<common.GenericName>,
	context: GenericInferenceContext,
): boolean {
	let needed = new Set<common.GenericName>()

	collectBindableGenerics(parameterType, context, needed)

	for (let name of needed) {
		if (!boundSoFar.has(name)) {
			return true
		}
	}

	return false
}

// The order to match Arguments in, or null for written order. A callback or a
// prefixed Case construction waiting on an unbound Generic goes last. See
// "Argument order" in DEVELOPMENT.md.
function deferredArgumentOrder(
	parameters: common.BaseFunction["parameterTypes"],
	context: GenericInferenceContext | null,
	matchableArguments: Array<MatchableArgument>,
	// Read through the pairing, so an omitted Parameter neither binds nor waits.
	pairing: ArgumentPairing,
): Array<number> | null {
	if (context === null || parameters.length < 2) {
		return null
	}

	let argumentFor = (index: number): MatchableArgument | undefined => {
		let argumentIndex = pairing.forParameter[index]

		return argumentIndex === null || argumentIndex === undefined
			? undefined
			: matchableArguments[argumentIndex]
	}

	// Nothing to reorder where the first waiting Parameter is the last.
	let firstWaiting = parameters.findIndex(
		(parameter, index) =>
			parameter.type.kind === "Function" ||
			argumentFor(index)?.bindsNothing === true,
	)

	if (firstWaiting === -1 || firstWaiting === parameters.length - 1) {
		return null
	}

	let boundSoFar = new Set<common.GenericName>()

	for (let name of context.bindableNames) {
		if (context.bindings.has(name)) {
			boundSoFar.add(name)
		}
	}

	let immediate: Array<number> = []
	let deferred: Array<number> = []

	for (let [index, parameter] of parameters.entries()) {
		if (
			parameter.type.kind === "Function" &&
			callbackWaitsOnUnboundGeneric(parameter.type, boundSoFar, context)
		) {
			deferred.push(index)

			continue
		}

		if (
			argumentFor(index)?.bindsNothing === true &&
			parameterWaitsOnUnboundGeneric(parameter.type, boundSoFar, context)
		) {
			deferred.push(index)

			continue
		}

		immediate.push(index)

		// What this Parameter can name counts as bound for the ones after it.
		collectBindableGenerics(parameter.type, context, boundSoFar)
	}

	let order = [...immediate, ...deferred]

	if (order.every((value, position) => value === position)) {
		return null
	}

	return order
}

// Whether one Argument answers one Parameter: assignable, or a partial Record
// the default completes. See "Partial Record Arguments" in DEVELOPMENT.md.
function argumentFits<Reading>(
	parameter: common.Parameter,
	position: ArgumentPosition,
	argument: MatchableArgument<Reading>,
	argumentType: common.Type,
	inferenceContext: GenericInferenceContext | null,
	reading: Reading,
): boolean {
	let { expectedType } = position

	// A Literal names only members its Parameter declares.
	// See "Undeclared members" in packages/compiler/src/helpers/DEVELOPMENT.md.
	if (
		argument.writtenLiteral === true &&
		declaresMembers(expectedType) &&
		undeclaredMembers(
			expectedType,
			argument.mergedValue?.(position, reading),
		).length > 0
	) {
		return false
	}

	// A Literal with a path key is measured by its merge, and only where the
	// default reaches into a member, since `mergedValue` enriches.
	let effectiveType =
		(parameter.defaultNesting !== undefined &&
		argument.spellsItsMembers === true
			? mergedRecordType(
					expectedType,
					parameter.defaultNesting,
					argument.mergedValue?.(position, reading),
					inferenceContext,
				)
			: null) ?? argumentType

	if (
		matchTypes(parameter.type, effectiveType, inferenceContext, OUTERMOST)
	) {
		return true
	}

	if (
		parameter.defaultMembers === undefined ||
		argument.spellsItsMembers !== true ||
		expectedType.kind !== "Record"
	) {
		return false
	}

	// A partial Literal is measured as the merge reads it, each written member
	// typed as it is admitted.
	let partial =
		effectiveType === argumentType
			? (argument.mergedValue?.(position, reading)?.type ?? argumentType)
			: effectiveType

	return (
		partial.kind === "Record" &&
		isPartialOf(expectedType, partial, inferenceContext) &&
		missingRecordMembers(expectedType, parameter.defaultMembers, partial)
			.length === 0
	)
}

// Whether Arguments match a parameter list: arity, labels, then Types. See
// "Matching Arguments" in DEVELOPMENT.md.
export function matchArguments<Reading>(
	parameters: common.BaseFunction["parameterTypes"],
	matchableArguments: Array<MatchableArgument<Reading>>,
	reading: Reading,
	options: {
		collectAllMismatches?: boolean
		inference?: GenericInferenceContext
		// Where to put what each refusal was about, for the reports naming it.
		explain?: Array<ArgumentMismatchDetail>
		// Set where the inference's seeds were decided; see `seedsDecided`.
		seedsDecided?: true
	} = {},
): ArgumentMatchResult {
	let pairing = pairArguments(parameters, matchableArguments)

	if (pairing === null) {
		return { type: "ArityMismatch" }
	}

	let inferenceContext = options.inference ?? null
	let mismatchedArgumentIndices: Array<number> = []
	let positions: ArgumentPositions = matchableArguments.map(() => null)

	let order = deferredArgumentOrder(
		parameters,
		inferenceContext,
		matchableArguments,
		pairing,
	)

	// A callback waiting on a Type Parameter only an Error has met goes to the
	// back once, since a later Argument may still bind it.
	let queue = parameters.map((_, position) =>
		order === null ? position : order[position],
	)
	let postponed = new Set<number>()

	for (let step = 0; step < queue.length; step++) {
		let i = queue[step]
		let parameter = parameters[i]
		let argumentIndex = pairing.forParameter[i]

		// A Parameter without an Argument takes its default, checked where it was
		// written, and binds nothing.
		if (argumentIndex === null) {
			continue
		}

		if (
			!postponed.has(i) &&
			callbackWaitsOnError(parameter.type, inferenceContext)
		) {
			postponed.add(i)
			queue.push(i)

			continue
		}

		let position = step - postponed.size
		let argument = matchableArguments[argumentIndex]

		// Substituting the bindings so far gives a deferred callback its real Types.
		// A callback is typed as if an Error met only had bound what it met.
		let expectedType =
			inferenceContext === null
				? parameter.type
				: applyGenericBindings(
						parameter.type,
						parameter.type.kind === "Function"
							? bindingsWithErrorFallback(inferenceContext)
							: inferenceContext.bindings,
					)

		// The label is compared first, so an Argument at the wrong label is never
		// typed.
		if (parameter.name === argument.name) {
			let argumentPosition: ArgumentPosition = {
				expectedType,
				bindings: inferenceContext?.bindings ?? null,
				declaredType: parameter.type,
				amongOverloads: argument.amongOverloads,
				probe: argument.probe,
				seedsDecided: options.seedsDecided,
			}

			positions[argumentIndex] = argumentPosition

			let argumentType = argument.getType(argumentPosition, reading)

			if (
				argumentFits(
					parameter,
					argumentPosition,
					argument,
					argumentType,
					inferenceContext,
					reading,
				)
			) {
				continue
			}

			options.explain?.push({
				argumentIndex,
				parameterIndex: i,
				matchedParameters: position,
				expectedType,
				argumentType,
			})
		} else {
			options.explain?.push({
				argumentIndex,
				parameterIndex: i,
				matchedParameters: position,
				expectedType,
				argumentType: null,
			})
		}

		if (!options.collectAllMismatches) {
			return {
				type: "ArgumentMismatch",
				mismatchedArgumentIndices: [argumentIndex],
				parameterForArgument: argumentPairingInverse(pairing),
				positions,
			}
		}

		mismatchedArgumentIndices.push(argumentIndex)
	}

	if (mismatchedArgumentIndices.length > 0) {
		// Sorted back into written order for the Validator.
		return {
			type: "ArgumentMismatch",
			mismatchedArgumentIndices: mismatchedArgumentIndices.sort(
				(left, right) => left - right,
			),
			parameterForArgument: argumentPairingInverse(pairing),
			positions,
		}
	}

	if (inferenceContext !== null) {
		settleErrorBindings(inferenceContext)
	}

	return {
		type: "Match",
		omittedParameterIndices: pairing.omittedParameterIndices,
		positions,
	}
}

// Which Argument answers which Parameter, from labels and `hasDefault` alone,
// so it is cheap and works before typing. The walk is greedy, which
// `indistinguishable-default-parameter` makes complete. Null is an arity mismatch.
export function pairArguments(
	parameters: common.BaseFunction["parameterTypes"],
	matchableArguments: Array<MatchableArgument>,
): ArgumentPairing | null {
	if (!parameters.some((parameter) => parameter.hasDefault)) {
		return parameters.length === matchableArguments.length
			? identityPairing(parameters.length)
			: null
	}

	let forParameter: Array<number | null> = []
	let omittedParameterIndices: Array<number> = []
	let next = 0

	for (let parameter of parameters) {
		let argument = matchableArguments[next]

		if (argument !== undefined && argument.name === parameter.name) {
			forParameter.push(next)
			next++
		} else if (parameter.hasDefault) {
			forParameter.push(null)
			omittedParameterIndices.push(forParameter.length - 1)
		} else if (argument !== undefined) {
			// A required Parameter and a disagreeing label are paired anyway, so the
			// mismatch is reported as a label, not a count.
			forParameter.push(next)
			next++
		} else {
			return null
		}
	}

	// Left-over Arguments mean the walk skipped a default a mislabelled Argument
	// was meant for. Where the counts agree, the identity pairing reports the label.
	if (next !== matchableArguments.length) {
		return parameters.length === matchableArguments.length
			? identityPairing(parameters.length)
			: null
	}

	return { forParameter, omittedParameterIndices }
}

// Argument `i` answers Parameter `i`. Cached per arity, since nothing writes
// into a pairing.
const identityPairings: Array<ArgumentPairing> = []

function identityPairing(length: number): ArgumentPairing {
	let cached = identityPairings[length]

	if (cached === undefined) {
		cached = {
			forParameter: Array.from({ length }, (_, index) => index),
			omittedParameterIndices: [],
		}
		identityPairings[length] = cached
	}

	return cached
}

// For Argument `i`, the Parameter it answers, built only where something must
// name that Parameter.
export function argumentPairingInverse(
	pairing: ArgumentPairing,
): Array<number> {
	let parameterForArgument: Array<number> = []

	for (let [index, argumentIndex] of pairing.forParameter.entries()) {
		if (argumentIndex !== null) {
			parameterForArgument[argumentIndex] = index
		}
	}

	return parameterForArgument
}

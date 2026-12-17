// How Types relate. It answers whether one fits another, binding Type
// Parameters as it goes, substitutes the bindings, and builds the Unions and
// merged Records the answers need. Union building asks whether one member
// subsumes another, so the two live together. See "Matching Types" in
// DEVELOPMENT.md.

import type { common } from "@essence-lang/interfaces"

import {
	distinctChain,
	isDistinct,
	isOpaque,
	provenAlongChain,
} from "./distinct"
import { conformsNow } from "./existentialAdmission"
import { trackedRefinementCopy } from "./pendingRefinements"
import {
	impliedConjunctKeys,
	predicateConjunctKey,
	provenConjuncts,
} from "./predicates"
import { installSubstitution, matchRecursive } from "./recursive"
import {
	decidesAnUndecidedSlot,
	genericNamesMentioned,
	isError,
	isLessSpecific,
	isMergedLevel,
	unionMembersKeepingNames,
} from "./walks"
import { carryingArms, withArmsOf, writtenRecords } from "./writtenArms"

export type GenericBindings = Map<common.GenericName, common.Type>

// The mutable state of one inference: the Type Parameters this call may bind,
// and their bindings so far. Any other Generic matches only itself.
export type GenericInferenceContext = {
	bindableNames: Set<common.GenericName>
	bindings: GenericBindings
	// The unbound Type Parameters an Error met, for `settleErrorBindings`.
	metError?: Set<common.GenericName>
}

// An `infer` Generic starts unbound on every call. A plain one is bound to its
// default Type, or stays opaque without one, which the caller reports.
export function createInferenceContext(
	generics: Array<common.GenericDeclaration>,
	seededBindings: GenericBindings | null = null,
): GenericInferenceContext {
	let bindableNames = new Set<common.GenericName>()
	let bindings: GenericBindings = new Map()

	for (let generic of generics) {
		if (generic.infer) {
			bindableNames.add(generic.name)
		} else if (generic.defaultType !== null) {
			bindableNames.add(generic.name)
			bindings.set(generic.name, generic.defaultType)
		}
	}

	if (seededBindings !== null) {
		for (let [name, type] of seededBindings) {
			if (bindableNames.has(name)) {
				bindings.set(name, type)
			}
		}
	}

	return { bindableNames, bindings }
}

// Substitutes bound Generics in `type`. Unbound and opaque Generics stay.
export function applyGenericBindings(
	type: common.Type,
	bindings: GenericBindings,
): common.Type {
	switch (type.kind) {
		case "GenericUse":
			return bindings.get(type.name) ?? type
		// A back edge keeps its definition, and its Type Arguments substitute.
		case "Recursive": {
			let typeArguments = type.typeArguments.map((typeArgument) =>
				applyGenericBindings(typeArgument, bindings),
			)

			return typeArguments.every(
				(typeArgument, index) =>
					typeArgument === type.typeArguments[index],
			)
				? type
				: { ...type, typeArguments }
		}
		case "List": {
			let itemType = applyGenericBindings(type.itemType, bindings)

			return itemType === type.itemType
				? type
				: { kind: "List", itemType }
		}
		// A Future's slot, so a `namespace Future<Value>` resolves its Methods as
		// any container does.
		case "Future": {
			let valueType = applyGenericBindings(type.valueType, bindings)

			return valueType === type.valueType
				? type
				: { kind: "Future", valueType }
		}
		case "Started": {
			let valueType = applyGenericBindings(type.valueType, bindings)

			return valueType === type.valueType
				? type
				: { kind: "Started", valueType }
		}
		// Both slots, and an unchanged Dictionary comes back as itself.
		case "Dictionary": {
			let keyType = applyGenericBindings(type.keyType, bindings)
			let valueType = applyGenericBindings(type.valueType, bindings)

			return keyType === type.keyType && valueType === type.valueType
				? type
				: { kind: "Dictionary", keyType, valueType }
		}
		// Only the base can hold a Generic. The conjuncts travel by reference, and the
		// applied spelling is substituted with the base.
		case "Refinement": {
			let base = applyGenericBindings(type.base, bindings)
			let typeArguments = type.typeArguments?.map((typeArgument) =>
				applyGenericBindings(typeArgument, bindings),
			)

			if (
				base === type.base &&
				(typeArguments === undefined ||
					typeArguments.every(
						(typeArgument, index) =>
							typeArgument === type.typeArguments?.[index],
					))
			) {
				return type
			}

			// A pending predicate is copied and registered, so a Namespace answering a
			// generic Alias' predicate can use the Alias in its signatures.
			// See "Pending refinement copies" in packages/compiler/src/enricher/DEVELOPMENT.md.
			return trackedRefinementCopy(type, {
				...type,
				base,
				...(typeArguments !== undefined ? { typeArguments } : {}),
			})
		}
		case "Union": {
			let types = type.types.map((memberType) =>
				applyGenericBindings(memberType, bindings),
			)
			let aliasArguments = type.alias?.typeArguments.map((typeArgument) =>
				applyGenericBindings(typeArgument, bindings),
			)

			if (
				types.every(
					(memberType, index) => memberType === type.types[index],
				) &&
				(aliasArguments === undefined ||
					aliasArguments.every(
						(typeArgument, index) =>
							typeArgument === type.alias?.typeArguments[index],
					))
			) {
				return type
			}

			// A `name` may spell the Type Parameters being replaced, so it is dropped. An
			// unchanged named Union returns as itself. An `alias` substitutes along, so
			// `Optional<ItemType>` becomes `Optional<Integer>`.
			let substituted: common.UnionType = { kind: "Union", types }

			if (type.alias !== undefined && aliasArguments !== undefined) {
				substituted.alias = {
					name: type.alias.name,
					typeArguments: aliasArguments,
				}
			}

			return substituted
		}
		case "Record": {
			let entries = Object.entries(type.members).map(
				([name, memberType]) =>
					[name, applyGenericBindings(memberType, bindings)] as const,
			)
			let aliasArguments = type.alias?.typeArguments.map((typeArgument) =>
				applyGenericBindings(typeArgument, bindings),
			)

			if (
				entries.every(
					([name, memberType]) => memberType === type.members[name],
				) &&
				(aliasArguments === undefined ||
					aliasArguments.every(
						(typeArgument, index) =>
							typeArgument === type.alias?.typeArguments[index],
					))
			) {
				return type
			}

			// The display fields follow the Union rule: `name` is dropped, `alias`
			// substitutes, and an unchanged named Record returns as itself.
			let substituted: common.RecordType = {
				kind: "Record",
				members: Object.fromEntries(entries),
			}

			if (type.alias !== undefined && aliasArguments !== undefined) {
				substituted.alias = {
					name: type.alias.name,
					typeArguments: aliasArguments,
				}
			}

			// The written arms substitute along, so `Box<Integer>` still declares
			// the wider arm's `value`.
			if (type.writtenArms !== undefined) {
				substituted.writtenArms = type.writtenArms.map(
					(arm) =>
						applyGenericBindings(
							arm,
							bindings,
						) as common.RecordType,
				)
			}

			return substituted
		}
		case "Case": {
			let entries = Object.entries(type.members).map(
				([name, memberType]) =>
					[name, applyGenericBindings(memberType, bindings)] as const,
			)
			let typeArguments = type.typeArguments?.map((typeArgument) =>
				applyGenericBindings(typeArgument, bindings),
			)

			let membersUnchanged = entries.every(
				([name, memberType]) => memberType === type.members[name],
			)
			let typeArgumentsUnchanged =
				typeArguments === undefined ||
				typeArguments.every(
					(typeArgument, index) =>
						typeArgument === type.typeArguments?.[index],
				)

			// A declared Case of a generic Choice is copied so its applied spelling can be
			// stamped. Any other unchanged Case returns as itself, which keeps the `===`
			// fast path in `matchTypes` cheap.
			let isDeclaredCase =
				type.choiceGenerics !== undefined &&
				type.typeArguments === undefined

			if (!isDeclaredCase && membersUnchanged && typeArgumentsUnchanged) {
				return type
			}

			let members = membersUnchanged
				? type.members
				: Object.fromEntries(entries)

			if (isDeclaredCase) {
				// The applied spelling, in declaration order. An unbound Generic stays a
				// `GenericUse`, so a later substitution can still bind it.
				return {
					kind: "Case",
					choice: type.choice,
					name: type.name,
					members,
					typeArguments: type.choiceGenerics!.map(
						(generic) =>
							bindings.get(generic.name) ?? {
								kind: "GenericUse",
								name: generic.name,
							},
					),
					// A fact about the declaration, kept whatever is bound.
					...(type.unitChoice === true
						? { unitChoice: true as const }
						: {}),
				}
			}

			return {
				...type,
				members,
				...(typeArguments !== undefined ? { typeArguments } : {}),
			}
		}
		case "Function":
		case "SimpleMethod":
		case "StaticMethod":
			return {
				...type,
				// Spread, so a Parameter keeps what documents it.
				parameterTypes: type.parameterTypes.map((parameter) => ({
					...parameter,
					type: applyGenericBindings(parameter.type, bindings),
				})),
				returnType: applyGenericBindings(type.returnType, bindings),
			}
		case "OverloadedMethod":
		case "OverloadedStaticMethod":
			return {
				...type,
				overloads: type.overloads.map((overload) => ({
					...overload,
					parameterTypes: overload.parameterTypes.map(
						(parameter) => ({
							...parameter,
							type: applyGenericBindings(
								parameter.type,
								bindings,
							),
						}),
					),
					returnType: applyGenericBindings(
						overload.returnType,
						bindings,
					),
				})),
			}
		default:
			return type
	}
}

// Matches a `GenericUse` on either side. A bindable Generic's first occurrence
// binds the other side, and later ones check against that binding.
function matchGenericUse(
	generic: common.GenericUse,
	otherType: common.Type,
	context: GenericInferenceContext | null,
	checkAgainstBinding: (binding: common.Type) => boolean,
): boolean {
	if (context?.bindableNames.has(generic.name)) {
		let binding = context.bindings.get(generic.name)

		if (binding !== undefined) {
			// A Generic bound to this same-named opaque Generic is consistent. Checking
			// the binding instead would match it against itself without end.
			if (
				binding.kind === "GenericUse" &&
				otherType.kind === "GenericUse" &&
				binding.name === otherType.name
			) {
				return true
			}

			return checkAgainstBinding(binding)
		}

		context.bindings.set(generic.name, otherType)

		return true
	}

	// A Generic not bindable here is opaque and matches only itself, which the
	// caller has checked.
	return false
}

// A mark taken before a match attempt: the number of bindings so far.
// INVARIANT: bindings only grow during a match, and a Map iterates in insertion
// order, so an attempt's own bindings are exactly those after the mark.
export function markBindings(context: GenericInferenceContext | null): number {
	return context === null ? 0 : context.bindings.size
}

// Rolls a context back to a mark after a failed attempt, whose bindings would
// otherwise decide the attempts after it. Drops them in place, so every holder
// keeps the same Map.
export function restoreBindings(
	context: GenericInferenceContext | null,
	mark: number,
): void {
	if (context === null || context.bindings.size <= mark) {
		return
	}

	let bound: Array<common.GenericName> = []
	let index = 0

	for (let name of context.bindings.keys()) {
		if (index >= mark) {
			bound.push(name)
		}

		index += 1
	}

	for (let name of bound) {
		context.bindings.delete(name)
	}
}

// Members that would bind an unbound Generic are tried last, so `String` matches
// the `String` member of `Value | String` rather than binding `Value`.
function orderUnionMembersForMatching(
	types: Array<common.Type>,
	context: GenericInferenceContext | null,
): Array<common.Type> {
	if (context === null) {
		return types
	}

	let bindingMembers: Array<common.Type> = []
	let concreteMembers: Array<common.Type> = []

	for (let type of types) {
		if (
			type.kind === "GenericUse" &&
			context.bindableNames.has(type.name) &&
			!context.bindings.has(type.name)
		) {
			bindingMembers.push(type)
		} else {
			concreteMembers.push(type)
		}
	}

	return [...concreteMembers, ...bindingMembers]
}

// Whether `supplied` fills in every member `promised` lets a call leave out.
// Both lists are sorted, so this is a merge.
function defaultMembersCover(
	supplied: ReadonlyArray<string> | undefined,
	promised: ReadonlyArray<string> | undefined,
): boolean {
	if (promised === undefined || promised.length === 0) {
		return true
	}

	if (supplied === undefined) {
		return false
	}

	let index = 0

	for (let name of promised) {
		while (index < supplied.length && supplied[index] < name) {
			index++
		}

		if (index === supplied.length || supplied[index] !== name) {
			return false
		}

		index++
	}

	return true
}

// Whether `actual` can stand where `expected` is wanted: Parameter Types are
// contravariant and the return Type covariant. Labels are no part of a value's
// Type, so only a Method fulfilling a Protocol's requirement, which a call
// reaches by name, compares them. That call holds back the Arguments the
// requirement does, so it compares laziness too.
export function signatureMatches(
	expected: common.BaseFunction,
	actual: common.BaseFunction,
	context: GenericInferenceContext | null,
	{ compareLabels = false }: { compareLabels?: boolean } = {},
): boolean {
	if (expected.parameterTypes.length !== actual.parameterTypes.length) {
		return false
	}

	for (let i = 0; i < expected.parameterTypes.length; i++) {
		if (
			compareLabels &&
			(expected.parameterTypes[i].name !==
				actual.parameterTypes[i].name ||
				expected.parameterTypes[i].lazy !==
					actual.parameterTypes[i].lazy)
		) {
			return false
		}

		// A Parameter the expected signature lets a call leave out must have a default
		// in the actual one, since the call passes `undefined` there.
		if (
			expected.parameterTypes[i].hasDefault === true &&
			actual.parameterTypes[i].hasDefault !== true
		) {
			return false
		}

		// The same rule for the members a Record Parameter's default fills in.
		if (
			!defaultMembersCover(
				actual.parameterTypes[i].defaultMembers,
				expected.parameterTypes[i].defaultMembers,
			)
		) {
			return false
		}

		if (
			!matchTypes(
				actual.parameterTypes[i].type,
				expected.parameterTypes[i].type,
				context,
				NESTED,
			)
		) {
			return false
		}
	}

	return matchTypes(expected.returnType, actual.returnType, context, NESTED)
}

export function matchesType(
	expected: common.Type,
	actual: common.Type,
): boolean {
	return matchTypes(expected, actual, null, OUTERMOST)
}

// Whether every member of `part` is one `whole` declares, at a Type that member
// admits: what a `with` right-hand side must be. `context` lets an inferring
// caller ask.
export function isPartialOf(
	whole: common.RecordType,
	part: common.RecordType,
	context: GenericInferenceContext | null = null,
): boolean {
	for (let [partName, partMemberType] of Object.entries(part.members)) {
		// `Object.hasOwn`, since a member may share a name with `Object.prototype`.
		if (
			!Object.hasOwn(whole.members, partName) ||
			!matchTypes(
				whole.members[partName],
				partMemberType,
				context,
				NESTED,
			)
		) {
			return false
		}
	}

	return true
}

// The Type a Record Literal with path keys has once merged into its default: a
// member a path key wrote stands for the whole member. Null where it wrote none,
// or where the merge does not hold and the position refuses it.
export function mergedRecordType(
	into: common.Type | common.GenericUse,
	nesting: common.DefaultNesting | undefined,
	value: common.typed.ExpressionNode | null | undefined,
	context: GenericInferenceContext | null = null,
): common.RecordType | null {
	if (
		into.kind !== "Record" ||
		value == null ||
		value.nodeType !== "RecordValue" ||
		!Object.values(value.members).some(isMergedLevel)
	) {
		return null
	}

	return mergedLevelType(into, nesting ?? {}, value, context)
}

function mergedLevelType(
	into: common.RecordType,
	nesting: common.DefaultNesting,
	value: common.typed.RecordValueNode,
	context: GenericInferenceContext | null,
): common.RecordType | null {
	let members: Record<string, common.Type> = {}

	for (let [name, member] of Object.entries(value.members)) {
		if (!isMergedLevel(member)) {
			members[name] = member.type

			continue
		}

		// `Object.hasOwn`, since a member may share a name with `Object.prototype`.
		if (
			!Object.hasOwn(into.members, name) ||
			!Object.hasOwn(nesting, name)
		) {
			return null
		}

		let declaredType = into.members[name]!

		if (declaredType.kind !== "Record") {
			return null
		}

		let inner = mergedLevelType(
			declaredType,
			nesting[name]!,
			member,
			context,
		)

		// The level must be a partial of the member it merges into. The default fills
		// in what it leaves out.
		if (inner === null || !isPartialOf(declaredType, inner, context)) {
			return null
		}

		members[name] = declaredType
	}

	return { kind: "Record", members }
}

// Whether `member` says nothing `existing` does not cover, the order a Union
// dedupes by. Where two members accept each other, the one spelling more out
// wins, so `[[], [1]]` builds `List<List<Integer>>`, not `List<List<Unknown>>`.
function subsumesForUnion(existing: common.Type, member: common.Type): boolean {
	if (!matchesType(existing, member)) {
		return false
	}

	return !(isLessSpecific(existing, member) && matchesType(member, existing))
}

// Builds a Union from a list of members. Members that subsume one another
// collapse, so `Integer` beside `Number` is `Number`. Anonymous nested Unions are
// flattened in, and named ones stay whole.
export function buildUnion(members: Array<common.Type>): common.Type {
	let distinct: Array<common.Type> = []

	let collect = (member: common.Type) => {
		if (
			member.kind === "Union" &&
			member.name === undefined &&
			member.alias === undefined
		) {
			for (let nestedMember of member.types) {
				collect(nestedMember)
			}

			return
		}

		let subsuming = distinct.find((existing) =>
			subsumesForUnion(existing, member),
		)

		// A Record kept in place of another keeps the written arms the other
		// carried.
		if (subsuming !== undefined) {
			distinct = distinct.map((existing) =>
				existing === subsuming
					? carryingArms(existing, member)
					: existing,
			)

			return
		}

		let taken = distinct.filter((existing) =>
			subsumesForUnion(member, existing),
		)

		distinct = distinct.filter((existing) => !taken.includes(existing))
		distinct.push(taken.reduce(carryingArms, member))
	}

	for (let member of members) {
		collect(member)
	}

	if (distinct.length === 1) {
		return distinct[0]
	}

	return { kind: "Union", types: distinct }
}

// A generic Case with each Type Parameter its prefix leaves open a blank, where
// nothing decides them: the Choice's, or a generic Alias's. Its payload is
// still asked for every member.
export function caseWithBlanks(
	declared: common.CaseType,
	open: Array<common.GenericDeclaration>,
): common.CaseType {
	let { choiceGenerics = [], ...instantiated } = declared
	let blanks: GenericBindings = new Map(
		[...choiceGenerics, ...open].map((generic) => [
			generic.name,
			{ kind: "Unknown" },
		]),
	)

	return applyGenericBindings(instantiated, blanks) as common.CaseType
}

// A Type without the holes `buildWrittenUnion` left in a Union, which is what
// the Union is measured and called by.
export function withoutHoles(type: common.Type): common.Type {
	return type.kind === "Union" && type.types.some(isError)
		? buildUnion(type.types.filter((member) => !isError(member)))
		: type
}

function measuredWithoutHoles(
	expected: common.Type,
	actual: common.Type,
): common.Type {
	return expected.kind === "GenericUse" ? actual : withoutHoles(actual)
}

// A written Union. A member that did not resolve stays beside the known ones
// as a hole, since `buildUnion` would keep or drop it by the written order.
export function buildWrittenUnion(members: Array<common.Type>): common.Type {
	let known = members.filter((member) => member.kind !== "Error")

	if (known.length === members.length || known.length === 0) {
		return known.length === 0
			? { kind: "Error" }
			: withWrittenArms(buildUnion(known), known)
	}

	let union = withWrittenArms(buildUnion(known), known)

	return {
		kind: "Union",
		types: [
			...(union.kind === "Union" ? union.types : [union]),
			{
				kind: "Error",
			},
		],
	}
}

// A written Union's Record arm may take in a wider arm by width. A Literal may
// still name the wider arm's members, so the survivor keeps every arm it took
// in. See "Undeclared members" in packages/compiler/src/helpers/DEVELOPMENT.md.
function withWrittenArms(
	union: common.Type,
	written: Array<common.Type>,
): common.Type {
	let records = writtenRecords(written)
	let stamp = (survivor: common.Type | common.GenericUse) => {
		if (survivor.kind !== "Record") {
			return survivor
		}

		return records
			.filter((arm) => arm !== survivor && matchesType(survivor, arm))
			.reduce(withArmsOf, survivor)
	}

	return union.kind === "Union"
		? { ...union, types: union.types.map(stamp) }
		: (stamp(union) as common.Type)
}

// The deduped member list `buildUnion` would make, for a caller that finishes
// the Union itself.
export function mergeUnionMembers(
	types: Array<common.Type>,
): Array<common.Type> {
	let distinct: Array<common.Type> = []

	for (let type of types) {
		let members =
			type.kind === "Union" &&
			type.name === undefined &&
			type.alias === undefined
				? unionMembersKeepingNames(type)
				: [type]

		for (let member of members) {
			if (
				distinct.some((existing) => subsumesForUnion(existing, member))
			) {
				continue
			}

			distinct = distinct.filter(
				(existing) => !subsumesForUnion(member, existing),
			)
			distinct.push(member)
		}
	}

	return distinct
}

// `matchesType` with a context: a bindable Generic binds on its first occurrence,
// and later ones are checked. Bindings accumulate in `context.bindings`.
export function matchesTypeWithBindings(
	expected: common.Type,
	actual: common.Type,
	context: GenericInferenceContext,
): boolean {
	return matchTypes(expected, actual, context, OUTERMOST)
}

// The Case pairs being compared, by the expected Case's identity, the coinductive guard in
// `matchTypes`. Empty between top-level matches.
const activeCasePairs = new Map<common.CaseType, Set<common.CaseType>>()

// The Generic names a binding mentions, remembered per Type object. No edit in
// place adds a name, so a remembered answer stays true.
const bindingMentionsMemo = new WeakMap<common.Type, Set<common.GenericName>>()

export function mentionedGenericNames(
	binding: common.Type,
): Set<common.GenericName> {
	let remembered = bindingMentionsMemo.get(binding)

	if (remembered === undefined) {
		remembered = genericNamesMentioned(binding)
		bindingMentionsMemo.set(binding, remembered)
	}

	return remembered
}

// Whether a Parameter's bindings lead back to itself, the occurs check over the
// whole binding graph. See "Type Parameters" in DEVELOPMENT.md.
function bindingCyclesBackTo(
	name: common.GenericName,
	context: GenericInferenceContext,
): boolean {
	// Nearly every binding mentions no Generic, which the memo answers at once.
	let held = context.bindings.get(name)

	if (held === undefined || mentionedGenericNames(held).size === 0) {
		return false
	}

	let seen = new Set<common.GenericName>([name])
	let pending: Array<common.GenericName> = [name]

	while (pending.length > 0) {
		let binding = context.bindings.get(pending.pop()!)

		if (binding === undefined) {
			continue
		}

		for (let mentioned of mentionedGenericNames(binding)) {
			if (mentioned === name) {
				return true
			}

			if (!context.bindableNames.has(mentioned) || seen.has(mentioned)) {
				continue
			}

			seen.add(mentioned)
			pending.push(mentioned)
		}
	}

	return false
}

// Whether a Generic is still open to binding: bindable, and not bound to a Type
// that leads back to itself. See "Type Parameters" in DEVELOPMENT.md.
function isOpenBindable(
	name: string,
	context: GenericInferenceContext | null,
): boolean {
	if (!context?.bindableNames.has(name)) {
		return false
	}

	return !(context.bindings.has(name) && bindingCyclesBackTo(name, context))
}

// Whether a Type Parameter is bound to a refinement, bound from inside a Type
// or applied by hand. Comparisons then go against that proof.
function refinementBoundTo(
	type: common.Type,
	context: GenericInferenceContext | null,
): boolean {
	if (type.kind !== "GenericUse" || !isOpenBindable(type.name, context)) {
		return false
	}

	return context?.bindings.get(type.name)?.kind === "Refinement"
}

// Whether a refinement accepts what it is handed as one of its own: always,
// unless it is distinct. A distinct Type takes only a value carrying its
// identity, with the same Type Arguments, so `Id<User>` is no `Id<Order>`.
function carriesIdentityOf(
	expected: common.RefinementType,
	actual: common.RefinementType,
	context: GenericInferenceContext | null,
): boolean {
	if (expected.distinct === undefined || expected === actual) {
		return true
	}

	let identity = expected.distinct.identity

	return distinctChain(actual).some(
		(carried) =>
			carried.distinct.identity === identity &&
			(expected.typeArguments ?? []).every((typeArgument, index) => {
				let other = carried.typeArguments?.[index]

				return (
					other !== undefined &&
					matchTypes(typeArgument, other, context, NESTED) &&
					matchTypes(other, typeArgument, context, NESTED)
				)
			}),
	)
}

// An opaque view never flows into its base. Only its own Type takes it, and
// an open Type Parameter binds it as itself. It takes whatever carries its
// identity. Null where neither side is one. See "Opaque exports" in
// packages/compiler/src/modules/DEVELOPMENT.md.
function opaqueMatch(
	expected: common.Type,
	actual: common.Type,
	context: GenericInferenceContext | null,
): boolean | null {
	if (
		isOpaque(actual) &&
		expected.kind !== "Union" &&
		expected.kind !== "Unknown" &&
		!(
			expected.kind === "GenericUse" &&
			isOpenBindable(expected.name, context)
		)
	) {
		return (
			expected.kind === "Refinement" &&
			expected.distinct?.identity === actual.distinct.identity &&
			carriesIdentityOf(expected, actual, context)
		)
	}

	if (isOpaque(expected) && actual.kind === "Refinement") {
		return carriesIdentityOf(expected, actual, context)
	}

	return null
}

// Where the comparison stands: the whole of a position, or inside a Type. Only
// the refinement rule reads it. See "Refinements" in DEVELOPMENT.md.
type MatchDepth = "outermost" | "nested"

export const OUTERMOST: MatchDepth = "outermost"

export const NESTED: MatchDepth = "nested"

// Notes each unbound Type Parameter on the side an Error met, anywhere in it.
// See "Type Parameters" in DEVELOPMENT.md.
function noteGenericsMetByError(
	expected: common.Type,
	actual: common.Type,
	context: GenericInferenceContext | null,
): void {
	if (context === null) {
		return
	}

	for (let name of mentionedGenericNames(
		expected.kind === "Error" ? actual : expected,
	)) {
		if (context.bindableNames.has(name) && !context.bindings.has(name)) {
			context.metError ??= new Set()
			context.metError.add(name)
		}
	}
}

// Binds each Type Parameter an Error met and nothing else bound to the Error,
// once every Argument that could bind it was matched.
export function settleErrorBindings(context: GenericInferenceContext): void {
	for (let name of context.metError ?? []) {
		if (!context.bindings.has(name)) {
			context.bindings.set(name, { kind: "Error" })
		}
	}
}

// The bindings a Function literal Argument is typed under. A Type Parameter an
// Error met and nothing bound yet reads as the Error.
export function bindingsWithErrorFallback(
	context: GenericInferenceContext,
): GenericBindings {
	let fallback = new Map(context.bindings)

	for (let name of context.metError ?? []) {
		if (!fallback.has(name)) {
			fallback.set(name, { kind: "Error" })
		}
	}

	return fallback
}

// The Types without parts, which match exactly their own kind.
const SCALAR_KINDS: ReadonlySet<common.Type["kind"]> = new Set([
	"String",
	"Boolean",
	"Integer",
	"Rational",
	"Algebraic",
	"Transcendental",
	"Randomness",
])

export function matchTypes(
	expected: common.Type,
	actual: common.Type,
	context: GenericInferenceContext | null,
	depth: MatchDepth,
): boolean {
	// An Error matches anything both ways, so one mistake does not cascade.
	if (expected.kind === "Error" || actual.kind === "Error") {
		noteGenericsMetByError(expected, actual, context)

		return true
	}

	// A back edge of a recursive Type. See "Recursive Types" in DEVELOPMENT.md.
	if (expected.kind === "Recursive" || actual.kind === "Recursive") {
		return matchRecursive(expected, actual, (inner, outer) =>
			matchTypes(inner, outer, context, depth),
		)
	}

	// A written Union holding a hole fits where its known members fit. A Type
	// Parameter binds it whole. See "Unions" in DEVELOPMENT.md.
	actual = measuredWithoutHoles(expected, actual)

	let opaque = opaqueMatch(expected, actual, context)

	if (opaque !== null) {
		return opaque
	}

	// An actual refinement flows into whatever its base does, before Generic
	// binding, so an outermost Type Parameter binds the base. Skipped nested, against
	// a Union, and for a Parameter bound to a refinement. See "Refinements" in
	// DEVELOPMENT.md.
	if (
		actual.kind === "Refinement" &&
		expected.kind !== "Refinement" &&
		expected.kind !== "Union" &&
		!(
			(depth === NESTED || isDistinct(actual)) &&
			expected.kind === "GenericUse" &&
			isOpenBindable(expected.name, context)
		) &&
		!refinementBoundTo(expected, context)
	) {
		return matchTypes(expected, actual.base, context, depth)
	}

	// An expected refinement needs a refinement whose proven keys contain its own.
	// A bound Generic on the actual side is compared through its binding.
	if (
		expected.kind === "Refinement" &&
		!(
			actual.kind === "GenericUse" &&
			context?.bindings.has(actual.name) === true &&
			isOpenBindable(actual.name, context)
		)
	) {
		if (actual.kind !== "Refinement") {
			return false
		}

		let proven = impliedConjunctKeys(provenAlongChain(actual), actual.base)

		return (
			matchTypes(expected.base, actual.base, context, depth) &&
			provenConjuncts(expected).every((conjunct) =>
				proven.has(predicateConjunctKey(conjunct)),
			) &&
			carriesIdentityOf(expected, actual, context)
		)
	}

	// Two same-named Generics match where neither is open. An open one must reach
	// `matchGenericUse` to record its binding.
	if (
		expected.kind === "GenericUse" &&
		actual.kind === "GenericUse" &&
		expected.name === actual.name &&
		!isOpenBindable(expected.name, context) &&
		!isOpenBindable(actual.name, context)
	) {
		return true
	}

	// An open Generic binds on either side, since compared signatures flip sides.
	if (
		expected.kind === "GenericUse" &&
		isOpenBindable(expected.name, context)
	) {
		return matchGenericUse(expected, actual, context, (binding) =>
			matchTypes(binding, actual, context, depth),
		)
	}

	if (actual.kind === "GenericUse" && isOpenBindable(actual.name, context)) {
		return matchGenericUse(actual, expected, context, (binding) =>
			matchTypes(expected, binding, context, depth),
		)
	}

	// An expected opaque Generic accepts only itself. As the actual Type it falls
	// through, so an expected Union can accept it as a member.
	if (expected.kind === "GenericUse") {
		return false
	}

	// An `Unknown` expected Type is the Compiler's recovery, which no author can
	// write, so it accepts everything. A container's `Unknown` slot has its own rules.
	if (expected.kind === "Unknown") {
		return true
	}

	// An `any P` holds a box of its own Protocol, or of one that extends it.
	// Any other value is boxed where it is admitted, not matched here. See
	// "Existentials" in packages/compiler/src/enricher/DEVELOPMENT.md.
	if (expected.kind === "Existential") {
		return (
			actual.kind === "Existential" &&
			(actual.constraint === expected.constraint ||
				conformsNow(actual, expected.constraint))
		)
	}

	if (actual.kind === "Existential" && expected.kind !== "Union") {
		return false
	}

	// A Union fits a Type that is no Union where every member fits it, so
	// `Small | Even` fits Integer. See "Unions" in DEVELOPMENT.md.
	if (actual.kind === "Union" && expected.kind !== "Union") {
		return actual.types.every((member) =>
			matchTypes(expected, member, context, depth),
		)
	}

	// A bare `List` Matcher accepts every List. Only a Matcher writes one.
	if (
		expected.kind === "GenericList" &&
		(actual.kind === "GenericList" || actual.kind === "List")
	) {
		return true
	}

	if (expected.kind === "List" && actual.kind === "List") {
		// An undecided item Type may be read as bottom, but a write must decide it
		// first. See "Containers and slots" in DEVELOPMENT.md.
		if (
			expected.itemType.kind === "Unknown" &&
			decidesAnUndecidedSlot(actual.itemType)
		) {
			return false
		}

		// An empty List Literal fits any List.
		if (actual.itemType.kind === "Unknown") {
			return true
		}

		return matchTypes(expected.itemType, actual.itemType, context, NESTED)
	}

	// A bare `Dictionary` Matcher accepts every Dictionary.
	if (
		expected.kind === "GenericDictionary" &&
		(actual.kind === "GenericDictionary" || actual.kind === "Dictionary")
	) {
		return true
	}

	if (expected.kind === "Dictionary" && actual.kind === "Dictionary") {
		// The write rule per slot: an undecided slot refuses a value that decides it.
		if (
			(expected.keyType.kind === "Unknown" &&
				decidesAnUndecidedSlot(actual.keyType)) ||
			(expected.valueType.kind === "Unknown" &&
				decidesAnUndecidedSlot(actual.valueType))
		) {
			return false
		}

		// The empty-List rule per slot, so `Dictionary<Unknown, Integer>` fits
		// `Dictionary<String, Integer>` and not `Dictionary<String, String>`.
		let keysMatch =
			actual.keyType.kind === "Unknown" ||
			matchTypes(expected.keyType, actual.keyType, context, NESTED)

		return (
			keysMatch &&
			(actual.valueType.kind === "Unknown" ||
				matchTypes(
					expected.valueType,
					actual.valueType,
					context,
					NESTED,
				))
		)
	}

	// Covariant, since nothing writes into a Future.
	if (expected.kind === "Future" && actual.kind === "Future") {
		return matchTypes(expected.valueType, actual.valueType, context, NESTED)
	}

	if (expected.kind === "Started" && actual.kind === "Started") {
		return matchTypes(expected.valueType, actual.valueType, context, NESTED)
	}

	if (expected.kind === actual.kind && SCALAR_KINDS.has(expected.kind)) {
		return true
	}

	if (expected.kind === "Union") {
		let lhsMembers = orderUnionMembersForMatching(expected.types, context)

		if (actual.kind === "Union") {
			// Every actual member must be accepted by some expected member, trying whole
			// members before decomposing a nested one. See "Unions" in DEVELOPMENT.md.
			let matchedWholeMembers = true

			for (let rhsType of actual.types) {
				let foundMatch = false
				// Each candidate starts from the bindings before it, not a failed one's.
				let attempt = markBindings(context)

				for (let lhsType of lhsMembers) {
					if (matchTypes(lhsType, rhsType, context, depth)) {
						foundMatch = true
						break
					}

					restoreBindings(context, attempt)
				}

				if (!foundMatch && rhsType.kind === "Union") {
					foundMatch = matchTypes(expected, rhsType, context, depth)
				}

				if (!foundMatch) {
					matchedWholeMembers = false
					break
				}
			}

			return matchedWholeMembers
		} else {
			// Each member is tried alone, and a failed member's bindings are rolled back,
			// so the order a Union was written in decides nothing.
			let attempt = markBindings(context)

			for (let type of lhsMembers) {
				if (matchTypes(type, actual, context, depth)) {
					return true
				}

				restoreBindings(context, attempt)
			}
		}

		return false
	}

	// A Case matches only a Case of the same Choice identity and name, then by its
	// payload members. `typeArguments` are display only. See "Cases, Records and
	// Functions" in DEVELOPMENT.md.
	if (expected.kind === "Case" && actual.kind === "Case") {
		if (
			expected.choice !== actual.choice ||
			expected.name !== actual.name
		) {
			return false
		}

		// One Case object matches itself at once, without bookkeeping.
		if (expected === actual) {
			return true
		}

		// A pair already being compared is assumed to hold. A counterexample differs at
		// a finite member path, so the assumption is sound.
		let inProgress = activeCasePairs.get(expected)

		if (inProgress?.has(actual)) {
			return true
		}

		if (inProgress === undefined) {
			inProgress = new Set()
			activeCasePairs.set(expected, inProgress)
		}

		inProgress.add(actual)

		try {
			// Cases sharing a tag share a declaration, so their member names agree, which
			// this checks rather than trusts.
			let lhsMemberNames = Object.keys(expected.members)

			if (lhsMemberNames.length !== Object.keys(actual.members).length) {
				return false
			}

			for (let memberName of lhsMemberNames) {
				if (actual.members[memberName] === undefined) {
					return false
				}

				if (
					!matchTypes(
						expected.members[memberName],
						actual.members[memberName],
						context,
						NESTED,
					)
				) {
					return false
				}
			}

			return true
		} finally {
			inProgress.delete(actual)

			if (inProgress.size === 0) {
				activeCasePairs.delete(expected)
			}
		}
	}

	if (expected.kind === "Record" && actual.kind === "Record") {
		for (let memberName in expected.members) {
			// `Object.hasOwn`, since a member may share a name with `Object.prototype`.
			if (!Object.hasOwn(actual.members, memberName)) {
				return false
			}

			if (
				!matchTypes(
					expected.members[memberName],
					actual.members[memberName],
					context,
					NESTED,
				)
			) {
				return false
			}
		}

		return true
	}

	// A Function, a `SimpleMethod` and a `StaticMethod` are one kind of value,
	// matched by signature in both directions. A named Method holds its receiver as
	// the first Parameter.
	if (
		(expected.kind === "Function" ||
			expected.kind === "SimpleMethod" ||
			expected.kind === "StaticMethod") &&
		(actual.kind === "Function" ||
			actual.kind === "SimpleMethod" ||
			actual.kind === "StaticMethod")
	) {
		return signatureMatches(expected, actual, context)
	}

	if (
		(expected.kind === "OverloadedMethod" &&
			actual.kind === "OverloadedMethod") ||
		(expected.kind === "OverloadedStaticMethod" &&
			actual.kind === "OverloadedStaticMethod")
	) {
		if (expected.overloads.length !== actual.overloads.length) {
			return false
		}

		for (let i = 0; i < expected.overloads.length; i++) {
			// An Overload set is reached by name, never as a value, and its
			// labels tell its Overloads apart.
			if (
				!signatureMatches(
					expected.overloads[i],
					actual.overloads[i],
					context,
					{ compareLabels: true },
				)
			) {
				return false
			}
		}

		return true
	}

	return false
}

installSubstitution(applyGenericBindings)

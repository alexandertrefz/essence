// What a Type holds, read without matching it against another. That is the
// Generics it mentions, whether an Error or a refinement sits in it, and its
// Union members. It also copies a Type without its record names.

import type { common } from "@essence-lang/interfaces"

import { hasLazyParameter } from "../helpers/lazyParameters"
import { exposed } from "./recursive"

// Every `kind` of a Type or a Protocol. A walk over a node's untyped fields
// needs it to tell a Type from a node's part. Patterns and test generators
// carry a `kind` too.
const typeKinds: Record<
	common.Type["kind"] | common.ProtocolType["kind"],
	true
> = {
	Algebraic: true,
	Boolean: true,
	Case: true,
	Dictionary: true,
	Error: true,
	Existential: true,
	Function: true,
	Future: true,
	GenericAlias: true,
	GenericDictionary: true,
	GenericList: true,
	GenericUse: true,
	Integer: true,
	List: true,
	Namespace: true,
	OverloadedMethod: true,
	OverloadedStaticMethod: true,
	Protocol: true,
	Randomness: true,
	Rational: true,
	Record: true,
	Recursive: true,
	Refinement: true,
	SimpleMethod: true,
	Started: true,
	StaticMethod: true,
	String: true,
	Transcendental: true,
	Union: true,
	Unknown: true,
}

// Whether an untyped value is a Type rather than a node or a node's part.
export function isTypeRecord(value: Record<string, unknown>): boolean {
	let kind = value["kind"]

	return (
		typeof kind === "string" &&
		Object.hasOwn(typeKinds, kind) &&
		!("nodeType" in value)
	)
}

// The unit Type, the empty Record `{}`: nothing can be read off it. The
// Validator lets a body that promises it fall off its end.
export function isUnitType(type: common.Type): boolean {
	return type.kind === "Record" && Object.keys(type.members).length === 0
}

// What a `<-` in a body answers with: the declared Type, or the inner Type of a
// completing body's declared Future. A completing body declaring no Future has
// been reported already, so it answers what it declared.
export function returnedTypeOf(
	declared: common.Type,
	completing: boolean,
): common.Type {
	return completing && declared.kind === "Future"
		? declared.valueType
		: declared
}

// The display field `typeWalkFinds` does not follow. The walk asks whether
// `found` holds of any object a Type is built from, visiting each once. See
// "Walking a Type" in DEVELOPMENT.md.
const displaySpelling = "alias"

export function typeWalkFinds(
	type: common.Type,
	found: (record: Record<string, unknown>) => boolean,
): boolean {
	let visited = new Set<object>()

	let walk = (value: unknown): boolean => {
		if (value === null || typeof value !== "object") {
			return false
		}

		if (visited.has(value)) {
			return false
		}

		visited.add(value)

		if (Array.isArray(value)) {
			return value.some(walk)
		}

		let record = value as Record<string, unknown>

		if (found(record)) {
			return true
		}

		// A back edge is walked through its Type Arguments. Its definition is
		// the body the walk is already inside.
		if (record.kind === "Recursive") {
			return walk(record.typeArguments)
		}

		// Only a Type with an `alias` takes the slower walk over its entries.
		if (
			record[displaySpelling] === undefined ||
			(record.kind !== "Record" && record.kind !== "Union")
		) {
			return Object.values(record).some(walk)
		}

		return Object.entries(record).some(
			([key, member]) => key !== displaySpelling && walk(member),
		)
	}

	return walk(type)
}

// What separates a fresh Generic's name from its counter. No written Generic
// can hold it.
export const freshGenericSeparator = "\u200B"

// The stable name a fabricated signature borrows a Type Parameter under, so
// freshening never pins a Parameter to itself. See "Freshened Type Parameters" in
// DEVELOPMENT.md.
export function borrowedGenericName(
	name: common.GenericName,
): common.GenericName {
	return `${name}${freshGenericSeparator}`
}

// Whether a Type mentions a Generic anywhere. A `where` condition on a Type
// Parameter the target never mentions is refused, since nothing could bind it.
export function typeMentionsGeneric(
	type: common.Type,
	genericName: string,
): boolean {
	return typeMentionsAnyGeneric(type, new Set([genericName]))
}

// The Generic names a Type mentions, as a refinement's base names the
// Parameters a value at its position may decide.
export function genericNamesMentioned(
	type: common.Type,
): Set<common.GenericName> {
	let names = new Set<common.GenericName>()

	// A search that never succeeds, so the whole Type is walked.
	typeWalkFinds(type, (record) => {
		if (record.kind === "GenericUse" && typeof record.name === "string") {
			names.add(record.name)
		}

		return false
	})

	return names
}

// The bound each of `names` gets from an applied Choice that bounds its
// position. So `X` in `SortedBox<X>` of a `choice SortedBox<Item is
// Comparable>` is bound to Comparable. `parametersOf` answers a Choice's
// declared Type Parameters, since an applied Case keeps only its Arguments.
export function choiceArgumentBounds(
	target: common.Type,
	names: ReadonlySet<common.GenericName>,
	parametersOf: (choice: string) => Array<common.GenericDeclaration>,
): Map<common.GenericName, string> {
	let bounds = new Map<common.GenericName, string>()

	for (let candidate of target.kind === "Union" ? target.types : [target]) {
		if (candidate.kind !== "Case") {
			continue
		}

		let parameters = parametersOf(candidate.choice)

		for (let [index, argument] of (
			candidate.typeArguments ?? []
		).entries()) {
			let constraint = parameters[index]?.constraint

			if (
				argument.kind === "GenericUse" &&
				names.has(argument.name) &&
				constraint != null
			) {
				bounds.set(argument.name, constraint)
			}
		}
	}

	return bounds
}

// Whether a Type mentions any of a set of Generic names, in one pass.
function typeMentionsAnyGeneric(
	type: common.Type,
	genericNames: ReadonlySet<common.GenericName>,
): boolean {
	return typeWalkFinds(
		type,
		(record) =>
			record.kind === "GenericUse" &&
			typeof record.name === "string" &&
			genericNames.has(record.name),
	)
}

// A Function whose Protocol-bounded Type Parameters take conformance
// Parameters that only a direct call passes, so it can not be a value.
export function isBoundFunctionType(type: common.Type): boolean {
	if (
		type.kind === "Function" ||
		type.kind === "SimpleMethod" ||
		type.kind === "StaticMethod"
	) {
		return type.generics.some((generic) => generic.constraint != null)
	}

	if (
		type.kind === "OverloadedMethod" ||
		type.kind === "OverloadedStaticMethod"
	) {
		return type.overloads.some((overload) =>
			overload.generics.some((generic) => generic.constraint != null),
		)
	}

	return false
}

// A Function the validator refuses as a value, unless a Function Type made
// the enricher read it as a literal that calls it. An overloaded one names
// every overload at once. A bounded one needs the witnesses only a direct
// call passes, and a lazy one holds back an Argument.
export function isFunctionRefusedAsValue(type: common.Type): boolean {
	return (
		type.kind === "OverloadedMethod" ||
		type.kind === "OverloadedStaticMethod" ||
		isBoundFunctionType(type) ||
		hasLazyParameter(type)
	)
}

// Whether a value of this Type is or holds such a Function, in a List, a
// Dictionary, a Record, a Case or a Union. A Namespace's Methods and a
// Function's signature are no values it holds, so the walk stops there.
export function holdsFunctionRefusedAsValue(
	type: common.Type,
	visited: Set<common.Type> = new Set(),
): boolean {
	if (visited.has(type)) {
		return false
	}

	visited.add(type)

	let holds = (inner: common.Type) =>
		holdsFunctionRefusedAsValue(inner, visited)

	switch (type.kind) {
		case "List":
			return holds(type.itemType)
		case "Dictionary":
			return holds(type.keyType) || holds(type.valueType)
		case "Record":
		case "Case":
			return Object.values(type.members).some(holds)
		case "Union":
			return type.types.some(holds)
		default:
			return isFunctionRefusedAsValue(type)
	}
}

// The Type with each Function refused as a value inside it read as a hole. The
// value around such a Function is still measured by its shape.
export function refusedFunctionsAsHoles(
	type: common.Type,
	visited: Set<common.Type> = new Set(),
): common.Type {
	if (visited.has(type) || !holdsFunctionRefusedAsValue(type)) {
		return type
	}

	visited.add(type)

	let hole = (inner: common.Type) => refusedFunctionsAsHoles(inner, visited)

	switch (type.kind) {
		case "List":
			return { ...type, itemType: hole(type.itemType) }
		case "Dictionary":
			return {
				...type,
				keyType: hole(type.keyType),
				valueType: hole(type.valueType),
			}
		case "Record":
		case "Case":
			return {
				...type,
				members: Object.fromEntries(
					Object.entries(type.members).map(([name, member]) => [
						name,
						hole(member),
					]),
				),
			}
		case "Union":
			return { ...type, types: type.types.map(hole) }
		default:
			return { kind: "Error" }
	}
}

// The value as a fit measures it: a Function refused as a value inside it is a
// hole. A mismatch reported from it names no such Function a second time.
export function measuredValue(
	value: common.typed.ExpressionNode,
): common.typed.ExpressionNode {
	// Holing keeps a Case a Case, so the Node keeps its kind.
	return holdsFunctionRefusedAsValue(value.type)
		? ({
				...value,
				type: refusedFunctionsAsHoles(value.type),
			} as common.typed.ExpressionNode)
		: value
}

// Whether a value of this Type was reported where it was written. It is the
// Error Type, or it is or holds a Function refused as a value. A check on such
// a value stands down.
export function isReportedValue(type: common.Type): boolean {
	return type.kind === "Error" || holdsFunctionRefusedAsValue(type)
}

// Whether an Error Type sits anywhere in this one. It was reported where it
// came from, so a Type holding one must not be reported again.
export function typeContainsError(type: common.Type): boolean {
	return typeWalkFinds(type, (record) => record.kind === "Error")
}

// Whether a checked refinement sits anywhere in this Type. The Rewriter treats
// one it is about to serialise as an internal error, since refinements erase.
export function typeContainsRefinement(type: common.Type): boolean {
	return typeWalkFinds(type, (record) => record.kind === "Refinement")
}

// Whether an undecided slot sits anywhere in this Type. See "Filling undecided
// slots" in DEVELOPMENT.md.
export function typeContainsUnknown(type: common.Type): boolean {
	switch (type.kind) {
		case "Unknown":
			return true
		case "List":
			return typeContainsUnknown(type.itemType)
		// A Future's or a Started's slot, which no Program can leave open itself.
		case "Future":
		case "Started":
			return typeContainsUnknown(type.valueType)
		// Either slot. A `GenericDictionary`'s Unknowns are declared defaults.
		case "Dictionary":
			return (
				typeContainsUnknown(type.keyType) ||
				typeContainsUnknown(type.valueType)
			)
		case "Record":
			return Object.values(type.members).some(typeContainsUnknown)
		case "Union":
			return type.types.some(typeContainsUnknown)
		// A refinement decides nothing its base has not.
		case "Refinement":
			return typeContainsUnknown(type.base)
		default:
			return false
	}
}

// Whether a written Type decides an undecided slot: anything but a blank,
// unless it holds an Error. See "Filling undecided slots" in DEVELOPMENT.md.
export function decidesAnUndecidedSlot(written: common.Type): boolean {
	return written.kind !== "Unknown" && !typeContainsError(written)
}

// The Type with every proof taken off it, or itself where it holds none. See
// "Display spellings" in DEVELOPMENT.md.
export function withoutRefinements(type: common.Type): common.Type {
	switch (type.kind) {
		case "Refinement":
			return withoutRefinements(type.base)
		case "List": {
			let itemType = withoutRefinements(type.itemType)

			return itemType === type.itemType
				? type
				: { kind: "List", itemType }
		}
		case "Future": {
			let valueType = withoutRefinements(type.valueType)

			return valueType === type.valueType
				? type
				: { kind: "Future", valueType }
		}
		case "Started": {
			let valueType = withoutRefinements(type.valueType)

			return valueType === type.valueType
				? type
				: { kind: "Started", valueType }
		}
		case "Dictionary": {
			let keyType = withoutRefinements(type.keyType)
			let valueType = withoutRefinements(type.valueType)

			return keyType === type.keyType && valueType === type.valueType
				? type
				: { kind: "Dictionary", keyType, valueType }
		}
		// A rebuilt Record drops its display spelling: it is no longer the Alias.
		case "Record": {
			let members: Record<string, common.Type> = {}
			let stripped = false

			for (let [name, memberType] of Object.entries(type.members)) {
				members[name] = withoutRefinements(memberType)
				stripped ||= members[name] !== memberType
			}

			return stripped ? { kind: "Record", members } : type
		}
		// The name and the alias go with the arm they described.
		case "Union": {
			let types = type.types.map(withoutRefinements)

			return types.some((arm, index) => arm !== type.types[index])
				? { kind: "Union", types }
				: type
		}
		default:
			return type
	}
}

// The Type with every Record's display spelling taken off, for the runtime and
// the embedding boundary. A Union keeps its own. See "Display spellings" in
// DEVELOPMENT.md.
export function withoutRecordNames(type: common.Type): common.Type {
	let visiting = new Set<common.Type>()

	let strip = (type: common.Type): common.Type => {
		if (visiting.has(type)) {
			return type
		}

		visiting.add(type)

		try {
			switch (type.kind) {
				case "Record":
				case "Case": {
					let members: Record<string, common.Type> = {}
					let changed = false

					for (let [name, memberType] of Object.entries(
						type.members,
					)) {
						members[name] = strip(memberType)
						changed ||= members[name] !== memberType
					}

					if (type.kind === "Case") {
						let typeArguments = strippedArguments(
							type.typeArguments,
							strip,
						)

						return changed || typeArguments !== type.typeArguments
							? {
									...type,
									members,
									...(typeArguments === undefined
										? {}
										: { typeArguments }),
								}
							: type
					}

					// A distinct Record's identity is no spelling: the runtime tests it.
					return changed ||
						type.name !== undefined ||
						type.alias !== undefined
						? {
								kind: "Record",
								members,
								...(type.distinctIdentities === undefined
									? {}
									: {
											distinctIdentities:
												type.distinctIdentities,
										}),
							}
						: type
				}
				case "List": {
					let itemType = strip(type.itemType)

					return itemType === type.itemType
						? type
						: { kind: "List", itemType }
				}
				case "Future": {
					let valueType = strip(type.valueType)

					return valueType === type.valueType
						? type
						: { kind: "Future", valueType }
				}
				case "Started": {
					let valueType = strip(type.valueType)

					return valueType === type.valueType
						? type
						: { kind: "Started", valueType }
				}
				case "Dictionary": {
					let keyType = strip(type.keyType)
					let valueType = strip(type.valueType)

					return keyType === type.keyType &&
						valueType === type.valueType
						? type
						: { kind: "Dictionary", keyType, valueType }
				}
				// An applied spelling's Type Arguments are stripped too, since they are
				// printed.
				case "Union": {
					let types = type.types.map((arm) =>
						arm.kind === "GenericUse" ? arm : strip(arm),
					)
					let alias = strippedArguments(
						type.alias?.typeArguments,
						strip,
					)

					if (
						types.every(
							(arm, index) => arm === type.types[index],
						) &&
						alias === type.alias?.typeArguments
					) {
						return type
					}

					return {
						...type,
						types,
						...(type.alias === undefined || alias === undefined
							? {}
							: {
									alias: {
										...type.alias,
										typeArguments: alias,
									},
								}),
					}
				}
				case "Refinement": {
					let base = strip(type.base)
					let typeArguments = strippedArguments(
						type.typeArguments,
						strip,
					)

					return base === type.base &&
						typeArguments === type.typeArguments
						? type
						: {
								...type,
								base,
								...(typeArguments === undefined
									? {}
									: { typeArguments }),
							}
				}
				// A Function Type is data in a descriptor like any other.
				case "Function":
				case "SimpleMethod":
				case "StaticMethod": {
					let signature = strippedSignature(type, strip)

					return signature === type ? type : { ...type, ...signature }
				}
				// An Overload set, which the embedding boundary prints.
				case "OverloadedMethod":
				case "OverloadedStaticMethod": {
					let overloads = type.overloads.map((overload) =>
						strippedSignature(overload, strip),
					)

					return overloads.every(
						(overload, index) => overload === type.overloads[index],
					)
						? type
						: { ...type, overloads }
				}
				default:
					return type
			}
		} finally {
			visiting.delete(type)
		}
	}

	return strip(type)
}

// The same for a signature, which has no `type` field, for `printSignature`.
export function withoutRecordNamesInSignature(
	signature: common.BaseFunction,
): common.BaseFunction {
	return strippedSignature(signature, withoutRecordNames)
}

// Type Arguments stripped, or the same list where nothing changed.
function strippedArguments<Argument extends common.Type>(
	typeArguments: Array<Argument> | undefined,
	strip: (type: common.Type) => common.Type,
): Array<Argument> | undefined {
	if (typeArguments === undefined) {
		return undefined
	}

	let stripped = typeArguments.map(
		(typeArgument) => strip(typeArgument) as Argument,
	)

	return stripped.every(
		(typeArgument, index) => typeArgument === typeArguments[index],
	)
		? typeArguments
		: stripped
}

function strippedSignature<Signature extends common.BaseFunction>(
	signature: Signature,
	strip: (type: common.Type) => common.Type,
): Signature {
	let parameterTypes = signature.parameterTypes.map((parameter) => {
		let type = strip(parameter.type)

		return type === parameter.type ? parameter : { ...parameter, type }
	})
	let returnType = strip(signature.returnType)

	return parameterTypes.every(
		(parameter, index) => parameter === signature.parameterTypes[index],
	) && returnType === signature.returnType
		? signature
		: { ...signature, parameterTypes, returnType }
}

export function flattenUnionMembers(
	type: common.UnionType,
): Array<common.Type> {
	let members: Array<common.Type> = []

	for (let union of type.types) {
		// A back edge among the members stands for the members of its body.
		let member = exposed(union)

		if (member.kind === "Union") {
			members.push(...flattenUnionMembers(member))
		} else {
			members.push(member)
		}
	}

	return members
}

// The Cases a Type declares: a Choice's, a generic Choice's through its
// Generic Alias, or a lone Case.
export function declaredCasesOf(type: common.Type): Array<common.CaseType> {
	let body = type.kind === "GenericAlias" ? type.aliasedType : type
	let members = body.kind === "Union" ? flattenUnionMembers(body) : [body]

	return members.filter((member) => member.kind === "Case")
}

// Like `flattenUnionMembers`, but a named nested Union, such as a Choice or an
// applied `Optional<X>`, stays whole, so its name is displayed.
export function unionMembersKeepingNames(
	type: common.UnionType,
): Array<common.Type> {
	let members: Array<common.Type> = []

	for (let member of type.types) {
		if (
			member.kind === "Union" &&
			member.name === undefined &&
			member.alias === undefined
		) {
			members.push(...unionMembersKeepingNames(member))
		} else {
			members.push(member)
		}
	}

	return members
}

// A level a path key built, which is a partial of the member it stands
// for. Written as a guard rather than read inline so that "was this written as a
// path" is asked in one spelling everywhere.
export function isMergedLevel(
	value: common.typed.ExpressionNode,
): value is common.typed.RecordValueNode {
	return value.nodeType === "RecordValue" && value.merged === true
}

// Whether `left` says strictly less about the same shape than `right`: an
// Unknown where `right` names a Type. No other difference counts.
export function isLessSpecific(left: common.Type, right: common.Type): boolean {
	if (left.kind === "Unknown") {
		return right.kind !== "Unknown"
	}

	if (left.kind === "List" && right.kind === "List") {
		return isLessSpecific(left.itemType, right.itemType)
	}

	if (
		(left.kind === "Future" && right.kind === "Future") ||
		(left.kind === "Started" && right.kind === "Started")
	) {
		return isLessSpecific(left.valueType, right.valueType)
	}

	// One slot saying less is enough.
	if (left.kind === "Dictionary" && right.kind === "Dictionary") {
		return (
			isLessSpecific(left.keyType, right.keyType) ||
			isLessSpecific(left.valueType, right.valueType)
		)
	}

	return false
}

// The Matcher without the members no candidate of its shape declares, at any
// depth. Records are open, so a value may still carry such a member, and the
// arm's reach is judged on the rest. See "Runtime overlap" in
// packages/compiler/src/validator/DEVELOPMENT.md.
export function withoutUndeclaredMembers(
	matcher: common.Type,
	candidates: Array<common.Type>,
): common.Type {
	if (matcher.kind !== "Record" && matcher.kind !== "Case") {
		return matcher
	}

	let shaped = candidates
		.flatMap((candidate) =>
			candidate.kind === "Union"
				? flattenUnionMembers(candidate)
				: [candidate],
		)
		.filter(
			(candidate): candidate is common.RecordType | common.CaseType =>
				matcher.kind === "Record"
					? candidate.kind === "Record"
					: candidate.kind === "Case" &&
						candidate.choice === matcher.choice &&
						candidate.name === matcher.name,
		)

	if (shaped.length === 0) {
		return matcher
	}

	let members: Record<string, common.Type> = {}

	for (let [name, memberMatcher] of Object.entries(matcher.members)) {
		let declared = shaped.flatMap((candidate) =>
			Object.hasOwn(candidate.members, name)
				? [candidate.members[name]!]
				: [],
		)

		if (declared.length > 0) {
			members[name] = withoutUndeclaredMembers(memberMatcher, declared)
		}
	}

	return { ...matcher, members }
}

export function isError(type: common.Type): boolean {
	return type.kind === "Error"
}

// The members a Record Argument had to write and did not, by name for the
// Validator.
export function missingRecordMembers(
	parameterType: common.RecordType,
	defaultMembers: ReadonlyArray<string>,
	argumentType: common.RecordType,
): Array<string> {
	let filled = new Set(defaultMembers)

	return Object.keys(parameterType.members).filter(
		(name) =>
			!filled.has(name) && !Object.hasOwn(argumentType.members, name),
	)
}

import type { common } from "@essence-lang/interfaces"

import { typeMentionsGeneric } from "../types/walks"

// A Protocol applied to Type Arguments, as in `Convertible<Kelvin>`, is a
// Protocol of its own. Its identity is the base's identity followed by a key
// of each Type Argument, and of each associated Type a bound fixes, as in
// `Container<Item = Integer>`. See "Protocol parameters" in
// packages/compiler/src/enricher/DEVELOPMENT.md.

const APPLIED_MARK = "\u001d"
const ARGUMENT_SEPARATOR = "\u001e"
const FIXES_MARK = "\u001c"

export type ProtocolApplication = {
	base: string
	typeArguments: Array<common.Type>
	// The associated Types a bound fixes, by name. Empty for a conformance's
	// clause, whose Namespace body fixes them.
	fixes: Record<string, common.Type>
}

// Each identity this process built, with what it was built from. An identity
// is a function of its parts, so one entry serves every compile.
let applications = new Map<string, ProtocolApplication>()

// The identity of `base` applied to `typeArguments` and `fixes`, or null
// where an Argument has no key, such as a Function Type. With neither, it is
// `base` itself.
export function appliedIdentity(
	base: string,
	typeArguments: Array<common.Type>,
	fixes: Record<string, common.Type> = {},
): string | null {
	let members = Object.keys(fixes).sort()

	if (typeArguments.length === 0 && members.length === 0) {
		return base
	}

	let keys = typeArguments.map(protocolArgumentKey)
	let fixedKeys = members.map((member) => {
		let key = protocolArgumentKey(fixes[member]!)

		return key === null ? null : `${member}=${key}`
	})

	if (keys.includes(null) || fixedKeys.includes(null)) {
		return null
	}

	let identity =
		base +
		APPLIED_MARK +
		keys.join(ARGUMENT_SEPARATOR) +
		(members.length === 0
			? ""
			: FIXES_MARK + fixedKeys.join(ARGUMENT_SEPARATOR))

	if (!applications.has(identity)) {
		applications.set(identity, { base, typeArguments, fixes })
	}

	return identity
}

// The identity without the associated Types a bound fixes, which is what a
// conformance declares.
export function unfixedIdentity(identity: string): string {
	let application = applicationOf(identity)

	return application === null
		? identity
		: (appliedIdentity(application.base, application.typeArguments) ??
				identity)
}

// The Protocol an identity applies, or the identity itself where it applies
// none. A provided body is emitted once, under the Protocol that wrote it.
export function unappliedIdentity(identity: string): string {
	let mark = identity.indexOf(APPLIED_MARK)

	return mark === -1 ? identity : identity.slice(0, mark)
}

// Whether a conformance declared as `declared` may be to `wanted` once the
// declaring Namespace's Type Parameters bind. Either both are one identity, or
// both apply one Protocol.
export function mayDeclare(declared: string, wanted: string): boolean {
	if (declared === wanted) {
		return true
	}

	let base = unappliedIdentity(declared)

	return base !== declared && base === unappliedIdentity(wanted)
}

// What an applied identity was built from, or null for any other identity.
export function applicationOf(identity: string): ProtocolApplication | null {
	return identity.includes(APPLIED_MARK)
		? (applications.get(identity) ?? null)
		: null
}

// The identity with each Type Parameter it mentions bound. Unchanged where it
// mentions none.
export function substituteProtocolIdentity(
	identity: string,
	substitute: (type: common.Type) => common.Type,
): string {
	let application = applicationOf(identity)

	if (application === null) {
		return identity
	}

	let typeArguments = application.typeArguments.map(substitute)
	let fixes = Object.fromEntries(
		Object.entries(application.fixes).map(([member, type]) => [
			member,
			substitute(type),
		]),
	)

	if (
		typeArguments.every(
			(typeArgument, index) =>
				typeArgument === application.typeArguments[index],
		) &&
		Object.entries(fixes).every(
			([member, type]) => type === application.fixes[member],
		)
	) {
		return identity
	}

	return appliedIdentity(application.base, typeArguments, fixes) ?? identity
}

// Whether an applied identity's Type Arguments name the Type Parameter.
export function protocolMentionsGeneric(
	identity: string,
	name: common.GenericName,
): boolean {
	let application = applicationOf(identity)

	return (
		application !== null &&
		[
			...application.typeArguments,
			...Object.values(application.fixes),
		].some((type) => typeMentionsGeneric(type, name))
	)
}

// Two Type Arguments with one key are the same Type. A Record is keyed by
// its members, and a Case by its Choice. A Type no written Argument resolves
// to, such as a Method's, has no key.
function protocolArgumentKey(type: common.Type): string | null {
	switch (type.kind) {
		case "Boolean":
		case "String":
		case "Integer":
		case "Rational":
		case "Algebraic":
		case "Transcendental":
		case "Randomness":
		case "Unknown":
		case "Error":
			return type.kind
		case "GenericUse":
			return `'${type.name}`
		case "Existential":
			return `any ${type.constraint}`
		case "List":
			return wrapped("List", [type.itemType])
		case "Future":
		case "Started":
			return wrapped(type.kind, [type.valueType])
		case "Dictionary":
			return wrapped("Dictionary", [type.keyType, type.valueType])
		case "Recursive":
			return wrapped(type.definition.identity, type.typeArguments)
		case "Case":
			return wrapped(
				`${type.choice}#${type.name}`,
				type.typeArguments ?? [],
			)
		case "Record": {
			let members = Object.keys(type.members)
				.sort()
				.map((name) => {
					let key = protocolArgumentKey(type.members[name]!)

					return key === null ? null : `${name}:${key}`
				})

			return members.includes(null) ? null : `{${members.join(",")}}`
		}
		case "Union": {
			let members = type.types.map(protocolArgumentKey)

			return members.includes(null)
				? null
				: `(${[...(members as Array<string>)].sort().join("|")})`
		}
		case "Function":
			return functionKey(type)
		case "Refinement": {
			let base = protocolArgumentKey(type.base)

			if (base === null) {
				return null
			}

			return type.distinct === undefined
				? wrapped(`${type.name}:${base}`, type.typeArguments ?? [])
				: wrapped(type.distinct.identity, type.typeArguments ?? [])
		}
		default:
			return null
	}
}

// A Function Type is keyed by its Parameter and return Types, since labels
// are not part of it. A lazy Parameter is marked, as it changes the call.
function functionKey(type: common.FunctionType): string | null {
	if (type.generics.length > 0) {
		return null
	}

	let parameters = type.parameterTypes.map((parameter) => {
		let key = protocolArgumentKey(parameter.type)

		return key === null || parameter.lazy !== true ? key : `lazy ${key}`
	})
	let returned = protocolArgumentKey(type.returnType)

	return returned === null || parameters.includes(null)
		? null
		: `(${parameters.join(",")})->${returned}`
}

function wrapped(
	name: string,
	typeArguments: Array<common.Type | common.GenericUse>,
): string | null {
	if (typeArguments.length === 0) {
		return name
	}

	let keys = typeArguments.map(protocolArgumentKey)

	return keys.includes(null) ? null : `${name}<${keys.join(",")}>`
}

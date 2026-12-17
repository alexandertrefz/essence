// Substituting a Type Parameter's binding wherever it is used. Matching binds
// Type Parameters, and unfolding a recursive Type's back edge binds its
// definition's, so both import this. See "Matching Types" in DEVELOPMENT.md.

import type { common } from "@essence-lang/interfaces"

import { trackedRefinementCopy } from "./pendingRefinements"

export type GenericBindings = Map<common.GenericName, common.Type>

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

			return sameTypes(typeArguments, type.typeArguments)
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
				sameTypes(typeArguments, type.typeArguments)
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
				sameTypes(types, type.types) &&
				sameTypes(aliasArguments, type.alias?.typeArguments)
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
				sameTypes(aliasArguments, type.alias?.typeArguments)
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
			let typeArgumentsUnchanged = sameTypes(
				typeArguments,
				type.typeArguments,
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

// Whether substituting left every Type as the same object. Absent substituted
// Types were absent before, so they are the same too.
function sameTypes(
	substituted: ReadonlyArray<common.Type> | undefined,
	original: ReadonlyArray<common.Type> | undefined,
): boolean {
	return (
		substituted === undefined ||
		substituted.every((type, index) => type === original?.[index])
	)
}

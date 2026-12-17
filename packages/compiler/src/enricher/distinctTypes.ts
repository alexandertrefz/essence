import type { common, enricher, parser } from "@essence-lang/interfaces"

import { primary, secondary } from "../diagnostics/index"
import { describeType, withArticle } from "../helpers/describe"
import { describePredicate } from "../helpers/predicateEval"
import { matchesType } from "../types/algebra"
import {
	constructedFrom,
	distinctChain,
	distinctRecordOf,
	type DistinctType,
	isDistinct,
} from "../types/distinct"
import { typeContainsError } from "../types/walks"
import { type Enrichment } from "./enrichment"
import { refusedOpaqueReach } from "./opaqueTypes"
import { describeProtocol, findTypeInScope, knownProtocol } from "./resolvers"
import { noteResolvedName } from "./scope"

// The constructor of a distinct Type, `UserId(42)`. A call whose callee names
// one is typed as a call of a Function from the base to the Type, so every
// Argument rule applies. See "Distinct Types" in DEVELOPMENT.md.

export type DistinctConstructor = {
	callee: common.typed.IdentifierNode
	construction: common.typed.DistinctConstruction
}

// The constructor a callee names, or null where it names no distinct Type. A
// value of the name wins, as it does anywhere a name is read. A Namespace does
// not, since `namespace UserId for UserId` is how a Type's Methods are written.
export function distinctConstructorOf(
	callee: parser.ExpressionNode,
	enrichment: Enrichment,
): DistinctConstructor | null {
	let { scope } = enrichment

	if (callee.nodeType !== "Identifier") {
		return null
	}

	let value = valueNamed(callee.content, scope)

	if (value !== null && value.kind !== "Namespace") {
		return null
	}

	let named = findTypeInScope(callee.content, scope)

	if (named === null) {
		return null
	}

	let generics = named.kind === "GenericAlias" ? named.generics : []
	let built = named.kind === "GenericAlias" ? named.aliasedType : named

	if (!isDistinct(built)) {
		return null
	}

	noteResolvedName(scope, callee.content)

	// An importer may not call an opaque Type's constructor. The call still
	// types, answering the Type, so nothing cascades.
	let refused = refusedOpaqueReach(
		built,
		callee.position,
		"build",
		scope,
		enrichment.diagnostics,
	)

	let declaration = declarationOf(callee.content, scope)

	return {
		callee: {
			nodeType: "Identifier",
			content: callee.content,
			position: callee.position,
			type: constructorType(built, generics, refused),
			...(declaration === null ? {} : { declaration }),
		},
		construction: {
			identity: built.distinct.identity,
			tags:
				distinctRecordOf(built) === null
					? []
					: distinctChain(built).map(
							(type) => type.distinct.identity,
						),
		},
	}
}

// A Function from what the constructor takes to the Type. A generic Type's
// Type Parameters are inferred, from the Argument, the position or the Type
// Arguments the call writes.
function constructorType(
	built: DistinctType,
	generics: Array<common.GenericDeclaration>,
	refused: boolean,
): common.FunctionType {
	return {
		kind: "Function",
		parameterTypes: [
			{
				type: refused ? { kind: "Unknown" } : takenBy(built),
				name: null,
			},
		],
		generics: generics.map((generic) => ({ ...generic, infer: true })),
		returnType: built,
	}
}

// What the constructor takes, named by its clause where it has one: the Type's
// own name would read as if a 'Port' were asked for. Only the fresh copy that
// carries the clause is renamed, never the base itself.
function takenBy(built: DistinctType): common.Type {
	let taken = constructedFrom(built)

	if (
		taken === built.base ||
		taken.kind !== "Refinement" ||
		taken.predicate.conjuncts === null
	) {
		return taken
	}

	taken.name = `${describeType(taken.base)} where ${describePredicate(taken)}`

	return taken
}

function valueNamed(name: string, scope: enricher.Scope): common.Type | null {
	for (
		let current: enricher.Scope | null = scope;
		current !== null;
		current = current.parent
	) {
		let member = current.members[name]

		if (member != null) {
			return member
		}
	}

	return null
}

// Where the Type was declared, for the language server's definition.
function declarationOf(
	name: string,
	scope: enricher.Scope,
): common.Position | null {
	for (
		let current: enricher.Scope | null = scope;
		current !== null;
		current = current.parent
	) {
		if (Object.hasOwn(current.types, name)) {
			return current.declarations[name] ?? null
		}
	}

	return null
}

// `userId::is(orderId)`, refused. A distinct receiver is its own `Self`, so a
// Protocol requirement the base's Namespace answers takes the Type itself
// where it takes `Self`. Answers whether it reported.
export function refuseForeignSelfArguments(
	node: parser.MethodInvocationNode,
	receiver: common.Type,
	namespace: common.NamespaceType,
	argumentTypes: () => Array<common.Type>,
	enrichment: Enrichment,
): boolean {
	if (!isDistinct(receiver) || targetsItself(namespace, receiver)) {
		return false
	}

	let requirement = selfRequirementOf(
		namespace,
		node.member.content,
		enrichment.scope,
	)

	if (
		requirement === null ||
		requirement.method.parameterTypes.length !== node.arguments.length + 1
	) {
		return false
	}

	let types = argumentTypes()

	for (let [index, argument] of node.arguments.entries()) {
		let parameter = requirement.method.parameterTypes[index + 1]!
		let type = types[index]!

		if (
			parameter.type.kind !== "GenericUse" ||
			parameter.type.name !== "Self" ||
			typeContainsError(type) ||
			matchesType(receiver, type)
		) {
			continue
		}

		reportForeignSelfArgument(
			node,
			argument.value.position,
			receiver,
			type,
			namespace,
			requirement.protocol,
			enrichment,
		)

		return true
	}

	return false
}

// Whether the Namespace was written for this distinct Type, or for one
// declared distinct from it, so its own Parameters say what it takes.
function targetsItself(
	namespace: common.NamespaceType,
	receiver: DistinctType,
): boolean {
	return (
		namespace.targetType !== null &&
		distinctChain(namespace.targetType).some(
			(target) =>
				distinctChain(receiver)[0]?.distinct.identity ===
				target.distinct.identity,
		)
	)
}

// The requirement a Method of this name answers, from a Protocol the
// Namespace conforms to or provides for. Null where it takes no `Self`.
function selfRequirementOf(
	namespace: common.NamespaceType,
	methodName: string,
	scope: enricher.Scope,
): { method: common.SimpleMethodType; protocol: string } | null {
	let identities =
		namespace.providedBy === undefined
			? (namespace.conformsTo ?? [])
			: [namespace.providedBy]

	for (let identity of identities) {
		let method = knownProtocol(identity, scope)?.methods[methodName]

		if (
			method?.kind === "SimpleMethod" &&
			method.parameterTypes
				.slice(1)
				.some(
					(parameter) =>
						parameter.type.kind === "GenericUse" &&
						parameter.type.name === "Self",
				)
		) {
			return { method, protocol: identity }
		}
	}

	return null
}

function reportForeignSelfArgument(
	node: parser.MethodInvocationNode,
	position: common.Position,
	receiver: DistinctType,
	argumentType: common.Type,
	namespace: common.NamespaceType,
	protocol: string,
	enrichment: Enrichment,
): void {
	let name = describeType(receiver)
	let base = describeType(constructedFrom(receiver))
	let method = node.member.content

	enrichment.diagnostics.reportError(
		`'${method}' takes another '${name}' here`,
		position,
		{
			code: "distinct-self-mismatch",
			labels: [
				primary(
					position,
					`this is ${withArticle(describeType(argumentType))}`,
				),
				secondary(node.base.position, `this is ${withArticle(name)}`),
			],
			notes: [
				`'${name}' is distinct, so it is its own 'Self'. '${describeProtocol(protocol, enrichment.scope)}' asks '${method}' for another '${name}', though '${namespace.name}' answers it.`,
			],
			// A distinct Record never equals a Record of another identity, so only
			// a scalar is offered its base.
			helps: [
				`Build one with its constructor, '${name}(…)'.`,
				...(distinctRecordOf(receiver) === null
					? [
							`Or bind the receiver to a Constant declared '${base}' first, to compare the two as '${base}'.`,
						]
					: []),
			],
		},
	)
}

import type { common, enricher, parser } from "@essence-lang/interfaces"

import { primary, secondary } from "../diagnostics/index"
import { providedMethodProtocol } from "../helpers/conformance"
import {
	composedParts,
	describeType,
	shownNamespaceName,
	withArticle,
} from "../helpers/describe"
import { argumentName, describeArguments } from "./argumentDispatch"
import { type Enrichment } from "./enrichment"
import { joinedWithAnd } from "./invocationRefusals"
import { type ArgumentTyper } from "./invocations"
import { getAllNamespacesInScope } from "./namespacesInScope"
import { compilesWithSpecifier } from "./protocolPicks"
import { describeProtocol, knownProtocol } from "./resolvers"

// One Namespace that answered a call, under the key its lookup filed it by.
export type AnsweringCandidate = {
	key: string
	namespaceType: common.NamespaceType
}

// A dispatch that met the ambiguity in one branch. It holds the receiver as
// written, the Union receiver's member for the branch, and each split
// Argument's member there. `typer` is the call's own, for the whole call.
export type DispatchedBranch = {
	type: common.Type
	member: common.Type | null
	arguments: Array<{
		index: number
		unionType: common.UnionType
		memberType: common.Type
	}>
	typer: ArgumentTyper
}

// Set while a specifier is tried on a whole call, whose dispatch may meet an
// ambiguity again. That report is dropped, so it tries nothing.
let tryingSpecifiers = false

// More than one candidate answers the call. Each is named as a call writes it
// to pick that one alone.
export function reportAmbiguousNamespace(
	node: parser.MethodInvocationNode,
	candidates: Array<AnsweringCandidate>,
	enrichment: Enrichment,
	branch: DispatchedBranch | null = null,
): void {
	let methodName = node.member.content
	let named = candidates.flatMap(
		(candidate) =>
			specifierFor(candidate, candidates, methodName, enrichment) ?? [],
	)
	let specifiers =
		branch === null
			? named
			: named.filter((name) =>
					compilesEverywhere(node, name, branch, enrichment),
				)
	let help =
		specifiers.length > 0
			? `Name it at the call, e.g. '${spelledReceiver(node.base)}::<${specifiers[0]}>${methodName}(…)'.`
			: named.length > 0
				? matchHelp(node, branch!, `<${named[0]}>`)
				: "Drop the conformance from all but one of these Namespaces."

	enrichment.diagnostics.reportError(
		`'${methodName}' is provided by more than one Namespace${branch === null ? "" : branchClause(branch)}`,
		node.position,
		{
			code: "ambiguous-namespace",
			labels: [
				primary(
					node.member.position,
					"these Arguments match all of them",
				),
				...(branch === null ? [] : branchLabels(node, branch)),
			],
			notes: candidates.map((candidate) =>
				candidateDeclaration(candidate, methodName, enrichment.scope),
			),
			helps: [help],
			// Every specifier, since a Quick Fix offers the choice the Help can
			// only show one of.
			data: { kind: "namespace-candidates", names: specifiers },
		},
	)
}

// A specifier written on a dispatched call holds for every member of the
// receiver and of each split Argument. So it is kept only where the whole
// call then compiles.
function compilesEverywhere(
	node: parser.MethodInvocationNode,
	name: string,
	branch: DispatchedBranch,
	enrichment: Enrichment,
): boolean {
	if (tryingSpecifiers) {
		return false
	}

	tryingSpecifiers = true

	try {
		return compilesWithSpecifier(
			node,
			{
				nodeType: "Identifier",
				content: name,
				position: node.member.position,
			},
			branch.type,
			enrichment,
			branch.typer,
		)
	} finally {
		tryingSpecifiers = false
	}
}

// What the branch is for: the receiver's member, and what each split Argument
// holds, as a refused combination names them.
function branchClause(branch: DispatchedBranch): string {
	let receiverClause =
		branch.member === null ? "" : ` for ${describeType(branch.member)}`

	return branch.arguments.length === 0
		? receiverClause
		: ` accepting ${describeArguments(branch.arguments)}${receiverClause}`
}

// Each split Argument's member, and the receiver's where the branch splits
// both. A Union receiver alone is named by the message.
function branchLabels(
	node: parser.MethodInvocationNode,
	branch: DispatchedBranch,
): Array<common.DiagnosticLabel> {
	if (branch.arguments.length === 0) {
		return []
	}

	return [
		...(branch.member === null
			? []
			: [
					secondary(
						node.base.position,
						`when this ${describeType(branch.type)} is ${withArticle(describeType(branch.member))}`,
					),
				]),
		...branch.arguments.map((argument) =>
			secondary(
				node.arguments[argument.index]!.value.position,
				`when this ${describeType(argument.unionType)} is ${withArticle(describeType(argument.memberType))}`,
			),
		),
	]
}

// Where no specifier holds for every member, the values the branch tests are
// matched first. The specifier is then written inside the arm for this
// branch, which no other member reaches.
function matchHelp(
	node: parser.MethodInvocationNode,
	branch: DispatchedBranch,
	specifier: string,
): string {
	let methodName = node.member.content

	if (branch.arguments.length === 0) {
		return `Match on the value, and call '@::${specifier}${methodName}(…)' in the arm for ${describeType(branch.member!)}.`
	}

	let values = [
		...(branch.member === null
			? []
			: [
					node.base.nodeType === "Identifier"
						? `'${node.base.content}'`
						: "the value",
				]),
		...branch.arguments.map(({ index }) => argumentName(node, index)),
	]
	let members = [
		...(branch.member === null ? [] : [branch.member]),
		...branch.arguments.map(({ memberType }) => memberType),
	].map((member) => withArticle(describeType(member)))

	return `Match on ${joinedWithAnd(values)}, and name the Namespace at the call where ${values.length === 1 ? "it is" : "they are"} ${joinedWithAnd(members)}, e.g. '${spelledReceiver(node.base)}::${specifier}${methodName}(…)'.`
}

// The receiver as the call wrote it, where it is a name, `@`, a plain
// literal or a chain of them. Anything else is spelled 'value'.
function spelledReceiver(base: parser.ExpressionNode): string {
	switch (base.nodeType) {
		case "Identifier":
			return base.content
		case "Self":
			return "@"
		case "IntegerValue":
			return base.value
		// Only text that needs no escape is spelled back.
		case "StringValue":
			return /^[^"\\{}\n]*$/.test(base.value)
				? `"${base.value}"`
				: "value"
		case "Lookup": {
			let inner = spelledReceiver(base.base)

			return inner === "value" ? inner : `${inner}.${base.member.content}`
		}
		case "MethodInvocation": {
			let inner = spelledReceiver(base.base)

			return inner === "value"
				? inner
				: `${inner}::${base.member.content}(…)`
		}
		default:
			return "value"
	}
}

// What a reader writes to pick this candidate alone: its Namespace, or for a
// provided Method the Protocol that provides it. Where other candidates reach
// that Protocol's body too, a Protocol only this candidate's Namespace
// conforms to is named instead. A travelling conformance has no name to write.
function specifierFor(
	candidate: AnsweringCandidate,
	candidates: Array<AnsweringCandidate>,
	methodName: string,
	enrichment: Enrichment,
): string | null {
	let { scope } = enrichment

	let body = candidate.namespaceType.providedBy
	let box = boxProtocol(candidate.namespaceType, methodName, scope)

	if (box !== null) {
		return describeProtocol(box, scope)
	}

	if (body === undefined) {
		return candidate.namespaceType.travelsFrom === undefined &&
			candidate.namespaceType.libraryConformance === undefined
			? candidate.key
			: null
	}

	let others = candidates.filter((other) => other !== candidate)

	if (!others.some((other) => other.namespaceType.providedBy === body)) {
		return describeProtocol(body, scope)
	}

	let namespaces = getAllNamespacesInScope(enrichment, null)
	let conformances = (other: AnsweringCandidate) =>
		namespaces.get(other.namespaceType.name)?.conformsTo ?? []
	let alone = conformances(candidate).find((identity) => {
		let protocol = knownProtocol(identity, scope)

		return (
			protocol !== null &&
			providedMethodProtocol(protocol, methodName) === body &&
			!others.some((other) => conformances(other).includes(identity))
		)
	})

	return alone === undefined ? null : describeProtocol(alone, scope)
}

// The Protocol of a box's own Methods that holds this one, which a call picks
// as `shape::<Shape>area()`. Null for any other Namespace.
function boxProtocol(
	namespaceType: common.NamespaceType,
	methodName: string,
	scope: enricher.Scope,
): string | null {
	let target = namespaceType.targetType

	if (
		namespaceType.existential === undefined ||
		target?.kind !== "Existential"
	) {
		return null
	}

	let parts = composedParts(target.constraint) ?? [target.constraint]

	return (
		parts.find(
			(part) =>
				knownProtocol(part, scope)?.methods[methodName] !== undefined,
		) ?? null
	)
}

// What one candidate declares, as a Note. A provided Method names both the
// Protocol and the Namespace it is reached through.
function candidateDeclaration(
	{ key, namespaceType }: AnsweringCandidate,
	methodName: string,
	scope: enricher.Scope,
): string {
	let box = boxProtocol(namespaceType, methodName, scope)

	if (box !== null) {
		return `'${describeProtocol(box, scope)}' declares '${methodName}' for '${namespaceType.name}'.`
	}

	return namespaceType.providedBy === undefined
		? `'${shownNamespaceName(key, namespaceType)}' declares '${methodName}'.`
		: `'${describeProtocol(namespaceType.providedBy, scope)}' provides '${methodName}' for '${shownNamespaceName(namespaceType.name, namespaceType)}'.`
}

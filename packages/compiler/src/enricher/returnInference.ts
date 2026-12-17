import type { common, parser } from "@essence-lang/interfaces"

import { containsErrors } from "../diagnostics/index"
import { buildUnion, mergeUnionMembers } from "../types/algebra"
import { enrichNode, enrichParameterList } from "./enrichers"
import type { Enrichment } from "./enrichment"
import { childScope } from "./scope"

// Every `<-` the body reaches, skipping nested Function literals, which return
// from themselves.
function collectReturnedTypes(
	nodes: Array<common.typed.ImplementationNode>,
	types: Array<common.Type>,
): void {
	for (let node of nodes) {
		switch (node.nodeType) {
			case "ReturnStatement":
				types.push(node.expression.type)
				break
			case "IfElseStatement":
				collectReturnedTypes(node.trueBody, types)
				collectReturnedTypes(node.falseBody, types)
				break
			case "IfStatement":
				collectReturnedTypes(node.body, types)
				break
			default:
				break
		}
	}
}

// One `<-` gives its Type, several the Union of the distinct ones.
export function unionOfTypes(types: Array<common.Type>): common.Type | null {
	let distinct = mergeUnionMembers(types)

	if (distinct.length === 0) {
		return null
	}

	if (distinct.length === 1) {
		return distinct[0]
	}

	return buildUnion(distinct)
}

// How many inference passes are running, nested literals included. See "Return
// Type inference from a body" in DEVELOPMENT.md.
let inferReturnTypeFromBodyDepth = 0
// Whether the body being read is read by an inference pass, whose reading
// is thrown away.

export function inferringReturnType(): boolean {
	return inferReturnTypeFromBodyDepth > 0
}

// The codes this pass causes by reading without an expected Type, which the
// real pass silences. See "Return Type inference from a body" in
// DEVELOPMENT.md.
const undecidedWithoutAReturnType: ReadonlySet<common.DiagnosticCode> = new Set(
	["ambiguous-case", "undecided-type-arguments", "match-without-type"],
)
// Infers a Function literal's return Type by enriching its body, with the
// Diagnostics dropped. See "Return Type inference from a body" in
// DEVELOPMENT.md.

export function inferReturnTypeFromBody(
	node: parser.FunctionDefinitionNode,
	parameterTypes: Array<common.Parameter>,
	enrichment: Enrichment,
	// Set where the body has errors of its own, so the caller does not restate
	// them as an unreadable return Type.
	refused?: { body: boolean },
): common.Type | null {
	inferReturnTypeFromBodyDepth += 1

	try {
		let trial = enrichment.trial()
		let result = bodyReturnType(node, parameterTypes, trial)

		// Errors here will be reported by the real pass, which is what
		// `refused` says. The codes this pass causes itself are left out.
		if (
			refused !== undefined &&
			containsErrors(
				trial.diagnostics.reported.filter(
					(diagnostic) =>
						!undecidedWithoutAReturnType.has(diagnostic.code),
				),
			)
		) {
			refused.body = true
		}

		// An Error this pass raised itself, as a bare Case it could not resolve
		// does, answers null. Any other was reported where it was written.
		return result?.kind === "Error" && trial.diagnostics.containsErrors()
			? null
			: result
	} finally {
		inferReturnTypeFromBodyDepth -= 1
	}
}

// What the body returns, read in a Scope of its own. That is a Union of every
// `<-`, an Error where one returns an Error, or null where none does.
function bodyReturnType(
	node: parser.FunctionDefinitionNode,
	parameterTypes: Array<common.Parameter>,
	enrichment: Enrichment,
): common.Type | null {
	let inferenceScope = childScope(enrichment.scope)
	let body = enrichment.within(inferenceScope)

	// Declared as the real pass declares them, so Pattern bindings are in
	// scope.
	enrichParameterList(node.parameters, body, parameterTypes)

	// Null rather than unset, so the search does not walk out to the enclosing
	// Function's return Type. A bare Case after `<-` therefore stays
	// unresolved.
	inferenceScope.expectedReturnType = null

	// The same barrier for asynchrony, so the enclosing body's is not
	// consulted.
	inferenceScope.completing = null

	let types: Array<common.Type> = []

	collectReturnedTypes(
		node.body.flatMap((bodyNode) => enrichNode(bodyNode, body)),
		types,
	)

	// An Error among the returned Types answers the hole. A body with no `<-`
	// answers null, and the validator reports the missing return.
	if (types.some((type) => type.kind === "Error")) {
		return { kind: "Error" }
	}

	let answer: common.Type | null = unionOfTypes(types)

	// A completing body's `<-` answers the value, so the return Type wraps it:
	// `(url) { <- complete headline(url) }` is `(_: String) -> Future<String>`.
	return answer === null || node.completing !== true
		? answer
		: { kind: "Future", valueType: answer }
}

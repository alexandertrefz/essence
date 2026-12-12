import type { common, enricher, parser } from "@essence-lang/interfaces"

import { collectDiagnostics, containsErrors } from "../diagnostics/index"
import { buildUnion, mergeUnionMembers } from "../types/algebra"
import { enrichNode, enrichParameterList } from "./enrichers"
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
	["ambiguous-case", "undecided-type-arguments"],
)
// Infers a Function literal's return Type by enriching its body, with the
// Diagnostics dropped. See "Return Type inference from a body" in
// DEVELOPMENT.md.

export function inferReturnTypeFromBody(
	node: parser.FunctionDefinitionNode,
	parameterTypes: Array<common.Parameter>,
	scope: enricher.Scope,
	// Set where the body has errors of its own, so the caller does not restate
	// them as an unreadable return Type.
	refused?: { body: boolean },
): common.Type | null {
	inferReturnTypeFromBodyDepth += 1

	try {
		let { result, diagnostics } = collectDiagnostics(() => {
			let inferenceScope = childScope(scope)

			// Declared as the real pass declares them, so Pattern bindings are
			// in scope. The bindings themselves are discarded.
			enrichParameterList(node.parameters, inferenceScope, parameterTypes)

			// Null rather than unset, so the search does not walk out to the
			// enclosing Function's return Type. A bare Case after `<-`
			// therefore stays unresolved.
			inferenceScope.expectedReturnType = null

			// The same barrier for asynchrony, so the enclosing body's is not
			// consulted.
			inferenceScope.completing = null

			let types: Array<common.Type> = []

			collectReturnedTypes(
				node.body.flatMap((bodyNode) =>
					enrichNode(bodyNode, inferenceScope),
				),
				types,
			)

			// An Error among the returned Types answers the hole. A body with
			// no `<-` answers null, and the validator reports the missing
			// return.
			if (types.some((type) => type.type === "Error")) {
				return { type: "Error" as const }
			}

			let answer: common.Type | null = unionOfTypes(types)

			// A completing body's `<-` answers the value, so the return Type
			// wraps it: `(url) { <- complete headline(url) }` is `(_: String)
			// -> Future<String>`.
			return answer === null || node.completing !== true
				? answer
				: { type: "Future" as const, valueType: answer }
		})

		// Errors here will be reported by the real pass, which is what
		// `refused` says. The codes this pass causes itself are left out.
		if (
			refused !== undefined &&
			containsErrors(
				diagnostics.filter(
					(diagnostic) =>
						!undecidedWithoutAReturnType.has(diagnostic.code),
				),
			)
		) {
			refused.body = true
		}

		// An Error this pass raised itself, as a bare Case it could not resolve
		// does, answers null. Any other was reported where it was written.
		return result?.type === "Error" && containsErrors(diagnostics)
			? null
			: result
	} finally {
		inferReturnTypeFromBodyDepth -= 1
	}
}

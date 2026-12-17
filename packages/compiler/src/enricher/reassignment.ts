import type { common, enricher, parser } from "@essence-lang/interfaces"

import { primary, secondary } from "../diagnostics/index"
import { choiceCarried } from "../helpers/describe"
import { type Enrichment } from "./enrichment"
import { findTypeInScope, resolveWrittenProtocol } from "./resolvers"

// Called where a `constant` Declaration binds a name, so a refused assignment
// to it can offer the `variable` keyword.
export function recordWrittenConstant(
	name: string,
	scope: enricher.Scope,
): void {
	scope.writtenConstants ??= new Set()
	scope.writtenConstants.add(name)
}

// An assignment to a name `declaringScope` holds as a Constant. Only a name a
// `constant` Declaration wrote can be declared with `variable` instead. A
// Function, a Namespace, a Parameter or an import takes the new value under a
// name of its own, and the answer says so.
function reportConstantReassignment(
	name: parser.IdentifierNode,
	enrichment: Enrichment,
): boolean {
	let declaringScope = enrichment.scope

	let declarationPosition = declaringScope.declarations[name.content] ?? null
	let written = declaringScope.writtenConstants?.has(name.content) === true
	let isNamespace = declaringScope.members[name.content]?.kind === "Namespace"

	enrichment.diagnostics.reportError(
		`'${name.content}' can not be reassigned`,
		name.position,
		{
			code: "constant-reassignment",
			labels: [
				primary(name.position, "assigned to here"),
				...(declarationPosition === null
					? []
					: [
							secondary(
								declarationPosition,
								written
									? "declared as a Constant here"
									: "declared here",
							),
						]),
			],
			notes: written
				? []
				: [
						isNamespace
							? `'${name.content}' is a Namespace, which holds Methods and statics and is no value of its own.`
							: "Only a name declared with 'variable' can be given a new value.",
					],
			helps: [
				written
					? "Declare it with 'variable' instead of 'constant' if it needs to change."
					: "Declare the new value under a name of its own, with 'constant' or 'variable'.",
			],
		},
	)

	return !written
}

// An assignment to a name no Variable can hold. `type` is what the assigned
// name reads as, an Error for a Type's or a Protocol's name, which no Scope
// binds as a value. Undefined leaves the name to be resolved as usual.
export function refuseReassignment(
	name: parser.IdentifierNode,
	declaringScope: enricher.Scope | null,
	enrichment: Enrichment,
): { refused: boolean; type?: common.Type } {
	let { scope } = enrichment

	if (declaringScope !== null) {
		return {
			refused:
				declaringScope.constants.has(name.content) &&
				reportConstantReassignment(
					name,
					enrichment.within(declaringScope),
				),
		}
	}

	let type = findTypeInScope(name.content, scope)
	let kind =
		type === null
			? resolveWrittenProtocol(name, scope) === null
				? null
				: "a Protocol"
			: choiceCarried(type) === null
				? "a Type"
				: "a Choice"

	if (kind === null) {
		return { refused: false }
	}

	enrichment.diagnostics.reportError(
		`'${name.content}' can not be reassigned`,
		name.position,
		{
			code: "constant-reassignment",
			labels: [primary(name.position, "assigned to here")],
			notes: [
				`'${name.content}' is ${kind}, which is no value of its own.`,
			],
			helps: [
				"Declare the new value under a name of its own, with 'constant' or 'variable'.",
			],
		},
	)

	return { refused: true, type: { kind: "Error" } }
}

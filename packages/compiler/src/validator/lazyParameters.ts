import type { common } from "@essence-lang/interfaces"

import { type Diagnostics, primary, secondary } from "../diagnostics/index"
import { barredCompletion } from "../helpers/describe"
import { dispatchedLazyIndices, heldArguments } from "../helpers/lazyParameters"
import { forEachTypedChild, type TypedNode } from "../visitor/typed"

// The refusals that keep a held-back Argument inside its call. A thunk that
// outlived the call would read the caller's names after they changed. See
// "Lazy Parameters" in packages/compiler/src/parser/DEVELOPMENT.md.

function keyOf(position: common.Position): string {
	return `${position.start.line}:${position.start.column}`
}

export function reportLazyParameters(
	program: common.typed.Program,
	diagnostics: Diagnostics,
): void {
	// Each lazy Parameter by where it was declared, with the depth of the
	// Function that declares it.
	let declaredAt = new Map<string, number>()

	let visit = (node: TypedNode, depth: number): void => {
		switch (node.nodeType) {
			case "FunctionDefinition":
				reportLazyDeclarations(node, diagnostics)

				for (let parameter of node.parameters) {
					if (
						parameter.lazy === true &&
						parameter.internalName !== null
					) {
						declaredAt.set(
							keyOf(parameter.internalName.position),
							depth + 1,
						)
					}
				}

				forEachTypedChild(node, (child) => visit(child, depth + 1))

				return
			case "Identifier": {
				let declared =
					node.declaration === undefined
						? undefined
						: declaredAt.get(keyOf(node.declaration))

				if (declared !== undefined && declared < depth) {
					reportCapturedLazyParameter(node, diagnostics)
				}

				return
			}
			case "MethodInvocation":
				reportLazyDispatch(node, diagnostics)
				reportHeldCompletes(node, diagnostics)
				break
			case "FunctionInvocation":
				reportHeldCompletes(node, diagnostics)
				break
			default:
				break
		}

		forEachTypedChild(node, (child) => visit(child, depth))
	}

	visit(program, 0)
}

// A lazy Parameter of a Function that suspends, or one whose Record default
// is merged into the Argument at the callee's entry.
function reportLazyDeclarations(
	node: common.typed.FunctionDefinitionNode,
	diagnostics: Diagnostics,
): void {
	for (let parameter of node.parameters) {
		if (parameter.lazy !== true) {
			continue
		}

		let label =
			node.completing === true
				? "this Function suspends, and its caller moves on before the body reads the Argument"
				: parameter.defaultValue !== null &&
					  parameter.type.kind === "Record"
					? "a Record default is merged into the Argument before the body runs"
					: null

		if (label === null) {
			continue
		}

		let position = parameter.internalName?.position ?? node.headPosition

		diagnostics.reportError("This Parameter can not be lazy", position, {
			code: "misplaced-lazy",
			labels: [primary(position, label)],
			helps: ["Remove 'lazy'."],
		})
	}
}

// A read of a lazy Parameter inside a Function the body creates, which could
// call it after the call that passed the Argument has returned.
function reportCapturedLazyParameter(
	node: common.typed.IdentifierNode,
	diagnostics: Diagnostics,
): void {
	diagnostics.reportError(
		`A Function can not capture '${node.content}', which is lazy`,
		node.position,
		{
			code: "misplaced-lazy",
			labels: [
				primary(node.position, "read inside a Function"),
				...(node.declaration === undefined
					? []
					: [secondary(node.declaration, "declared lazy here")]),
			],
			notes: [
				"A lazy Argument is evaluated inside the call that passed it, and a Function can outlive that call.",
			],
			helps: [
				`Read it first, into 'constant current = ${node.content}', and capture 'current'.`,
			],
		},
	)
}

// A call that dispatches over a Union to Methods that hold back different
// Arguments. The Arguments are passed once for every branch, so each must be
// held back by all of them or by none.
function reportLazyDispatch(
	node: common.typed.MethodInvocationNode,
	diagnostics: Diagnostics,
): void {
	if (dispatchedLazyIndices(node) !== null) {
		return
	}

	diagnostics.reportError(
		`This call dispatches over a Union to Methods that hold back different Arguments`,
		node.member.position,
		{
			code: "lazy-dispatch",
			labels: [
				primary(
					node.member.position,
					"each member of the Union calls a Method of its own",
				),
			],
			notes: [
				`A dispatched call passes its Arguments once, before it knows which '${node.member.name}' answers, so an Argument is held back for every member or for none.`,
			],
			helps: ["Match the value first, so each arm calls one Method."],
		},
	)
}

// A `complete` inside a held-back Argument, which runs inside the call. A
// Function literal in the Argument is a body of its own.
function reportHeldCompletes(
	node:
		| common.typed.MethodInvocationNode
		| common.typed.FunctionInvocationNode,
	diagnostics: Diagnostics,
): void {
	let barred = barredCompletion("lazy-argument")

	let visit = (inner: TypedNode): void => {
		if (inner.nodeType === "FunctionValue") {
			return
		}

		if (inner.nodeType === "Complete") {
			diagnostics.reportError(
				"'complete' waits, and nothing here can wait",
				inner.position,
				{
					code: "complete-outside-future",
					labels: [
						primary(
							inner.position,
							"this suspends, and a lazy Argument can not",
						),
					],
					notes: [barred.note],
					helps: barred.helps,
				},
			)
		}

		forEachTypedChild(inner, visit)
	}

	for (let value of heldArguments(node)) {
		visit(value)
	}
}

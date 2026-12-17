import type { common } from "@essence-lang/interfaces"

import { type Diagnostics, primary, secondary } from "../diagnostics/index"
import { forEachTypedChild, type TypedNode } from "../visitor/typed"

// A Function that captures a Variable reads the binding itself, as a
// JavaScript closure does. A Variable a Function captures must therefore be
// effectively final: nothing assigns it once the Function exists, and the
// Function never assigns it. Then reading the binding and reading a snapshot
// of it agree. See "Captured Variables" in DEVELOPMENT.md.

// A Function value's extent. A Method and a Function declared directly in
// `implementation` are hoisted: they exist before any Statement there runs.
// A Function declared in a body comes into scope at its own line.
type Closure = { span: common.Position; hoisted: boolean }

type Capture = { read: common.Position; closure: Closure }

type Assignment = {
	name: common.typed.IdentifierNode
	declaration: common.Position
}

const methodKinds = new Set([
	"SimpleMethod",
	"StaticMethod",
	"OverloadedMethod",
	"OverloadedStaticMethod",
])

function keyOf(position: common.Position): string {
	return `${position.start.line}:${position.start.column}`
}

function isBefore(left: common.Cursor, right: common.Cursor): boolean {
	return (
		left.line < right.line ||
		(left.line === right.line && left.column < right.column)
	)
}

function holds(span: common.Position, cursor: common.Cursor): boolean {
	return !isBefore(cursor, span.start) && !isBefore(span.end, cursor)
}

export function reportCapturedVariables(
	program: common.typed.Program,
	diagnostics: Diagnostics,
): void {
	let variables = new Set<string>()

	collectVariables(program, variables)

	if (variables.size === 0) {
		return
	}

	let captures = new Map<string, Array<Capture>>()
	let assignments: Array<Assignment> = []

	let visit = (
		node: TypedNode,
		closures: Array<Closure>,
		parent: TypedNode | null,
	): void => {
		if (node.nodeType === "FunctionValue") {
			let closure = {
				span: node.position,
				hoisted: parent !== null && methodKinds.has(parent.nodeType),
			}

			forEachTypedChild(node, (child) =>
				visit(child, [...closures, closure], node),
			)

			return
		}

		// An `overload` block is typed as one FunctionStatement per entry.
		if (node.nodeType === "FunctionStatement") {
			let closure = {
				span: node.position,
				hoisted: parent?.nodeType === "ImplementationSection",
			}

			forEachTypedChild(node, (child) =>
				visit(child, [...closures, closure], node),
			)

			return
		}

		if (node.nodeType === "VariableAssignmentStatement") {
			let declaration = node.declarationPosition

			if (declaration !== null && variables.has(keyOf(declaration))) {
				let capturing = capturingClosure(closures, declaration)

				if (capturing === null) {
					assignments.push({ name: node.name, declaration })
				} else {
					reportCapturedAssignment(
						node.name,
						declaration,
						diagnostics,
					)
				}
			}

			// The assigned name is no read of the Variable.
			visit(node.value, closures, node)

			return
		}

		if (
			node.nodeType === "Identifier" &&
			node.declaration !== undefined &&
			variables.has(keyOf(node.declaration))
		) {
			let capturing = capturingClosure(closures, node.declaration)

			if (capturing !== null) {
				let key = keyOf(node.declaration)
				let known = captures.get(key) ?? []

				known.push({ read: node.position, closure: capturing })
				captures.set(key, known)
			}
		}

		forEachTypedChild(node, (child) => visit(child, closures, node))
	}

	visit(program, [], null)

	for (let assignment of assignments) {
		let reaching = (captures.get(keyOf(assignment.declaration)) ?? []).find(
			(capture) =>
				!holds(capture.closure.span, assignment.name.position.start) &&
				(capture.closure.hoisted ||
					isBefore(
						capture.closure.span.start,
						assignment.name.position.start,
					)),
		)

		if (reaching !== undefined) {
			reportReassignedCapture(assignment, reaching, diagnostics)
		}
	}
}

// The outermost Function between the read and the Variable's declaration,
// whose creation is the capture. Null where the Variable is the read's own.
function capturingClosure(
	closures: Array<Closure>,
	declaration: common.Position,
): Closure | null {
	return (
		closures.find((closure) => !holds(closure.span, declaration.start)) ??
		null
	)
}

function collectVariables(node: TypedNode, variables: Set<string>): void {
	if (node.nodeType === "VariableDeclarationStatement") {
		variables.add(keyOf(node.name.position))
	}

	forEachTypedChild(node, (child) => collectVariables(child, variables))
}

function reportCapturedAssignment(
	name: common.typed.IdentifierNode,
	declaration: common.Position,
	diagnostics: Diagnostics,
): void {
	diagnostics.reportError(
		`A Function can not assign '${name.content}', which it captures`,
		name.position,
		{
			code: "captured-variable-assignment",
			labels: [
				primary(name.position, "assigned inside the Function"),
				secondary(declaration, "declared outside it"),
			],
			notes: [
				"A Function may read a Variable declared outside it, but never assign it, so every reader of the Variable sees one value at a time.",
			],
			helps: [
				`Answer the new value from the Function, and assign '${name.content}' where it is declared.`,
			],
		},
	)
}

function reportReassignedCapture(
	assignment: Assignment,
	capture: Capture,
	diagnostics: Diagnostics,
): void {
	let name = assignment.name

	diagnostics.reportError(
		`'${name.content}' is reassigned after a Function captured it`,
		name.position,
		{
			code: "captured-variable-reassigned",
			labels: [
				primary(name.position, "reassigned here"),
				secondary(
					capture.read,
					capture.closure.hoisted
						? "read by a hoisted Function, which exists before any Statement runs"
						: "read by a Function created before the assignment",
				),
			],
			notes: [
				"A Function may capture a Variable only if nothing assigns it once the Function exists, so the Function reads the value it was created with.",
			],
			helps: [
				`Read a constant in the Function instead: declare 'constant current = ${name.content}' where the Function is created, and read 'current'.`,
				`Or pass '${name.content}' to the Function as an Argument.`,
			],
		},
	)
}

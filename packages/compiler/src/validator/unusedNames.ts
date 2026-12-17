import type { common } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import { withoutOverloadSuffix } from "../helpers/names"
import { forEachTypedChild, type TypedNode } from "../visitor/typed"

// A name declared and never read is a warning. A leading `_` says it is unused
// on purpose. See "Unused names" in DEVELOPMENT.md.

type Kind = "constant" | "variable" | "binding" | "parameter" | "function"

type Declared = {
	name: common.typed.IdentifierNode
	kind: Kind
	// For a Function: its own span, where a read is recursion, not a use.
	span: common.Position | null
	parameter?: common.typed.ParameterNode
}

function keyOf(position: common.Position): string {
	return `${position.start.line}:${position.start.column}`
}

function holds(span: common.Position, inner: common.Position): boolean {
	let startsAfter =
		inner.start.line > span.start.line ||
		(inner.start.line === span.start.line &&
			inner.start.column >= span.start.column)
	let endsBefore =
		inner.end.line < span.end.line ||
		(inner.end.line === span.end.line &&
			inner.end.column <= span.end.column)

	return startsAfter && endsBefore
}

function optedOut(name: string): boolean {
	return name.startsWith("_")
}

class Collector {
	declared: Array<Declared> = []
	// Each read's declaration key, with where the read stands.
	reads = new Map<string, Array<common.Position>>()

	constructor(
		private judgesTopLevel: boolean,
		private exported: Set<string>,
		private valueCommentLines: Set<number>,
	) {}

	declare(
		name: common.typed.IdentifierNode | null,
		kind: Kind,
		span: common.Position | null = null,
		parameter?: common.typed.ParameterNode,
	): void {
		if (name !== null && !optedOut(name.content)) {
			this.declared.push({
				name,
				kind,
				span,
				...(parameter === undefined ? {} : { parameter }),
			})
		}
	}

	visit(node: TypedNode, parent: TypedNode | null): void {
		this.collect(node, parent)

		forEachTypedChild(node, (child, _state, field) => {
			if (
				child.nodeType === "Identifier" &&
				child.declaration !== undefined &&
				// Assigning a Variable reads nothing.
				!(
					node.nodeType === "VariableAssignmentStatement" &&
					field === "name"
				)
			) {
				let key = keyOf(child.declaration)
				let reads = this.reads.get(key) ?? []

				reads.push(child.position)
				this.reads.set(key, reads)
			}

			// A Protocol's requirement and a native's shim have no body to read
			// their Parameters.
			if (
				child.nodeType !== "ProtocolDeclarationStatement" &&
				child.nodeType !== "NativeShim"
			) {
				this.visit(child, node)
			}
		})
	}

	private collect(node: TypedNode, parent: TypedNode | null): void {
		let topLevel = parent?.nodeType === "ImplementationSection"

		this.collectParameters(node)

		if (topLevel && !this.judgesTopLevel) {
			return
		}

		switch (node.nodeType) {
			case "ConstantDeclarationStatement":
			case "VariableDeclarationStatement":
				if (
					!this.kept(node.name.content, node.position, topLevel) &&
					!("synthesized" in node && node.synthesized !== undefined)
				) {
					this.declare(
						node.name,
						node.nodeType === "ConstantDeclarationStatement"
							? "constant"
							: "variable",
					)
				}

				return
			case "PatternDeclarationStatement":
				if (!this.kept(null, node.position, topLevel)) {
					for (let binding of node.bindings) {
						this.declare(binding.name, "binding")
					}
				}

				return
			case "FunctionStatement":
				if (
					!this.kept(
						withoutOverloadSuffix(node.name.content),
						node.position,
						topLevel,
					)
				) {
					this.declare(node.name, "function", node.position)
				}

				return
		}
	}

	// The Parameters of a Function this Program declares, by name or as a
	// Constant's value. A Method's and a Function Argument's are left alone:
	// a Protocol, an Overload set or the callee dictates how many there are.
	private collectParameters(node: TypedNode): void {
		let definition =
			node.nodeType === "FunctionStatement"
				? node.value
				: (node.nodeType === "ConstantDeclarationStatement" ||
							node.nodeType === "VariableDeclarationStatement") &&
					  node.value.nodeType === "FunctionValue"
					? node.value.value
					: null

		for (let parameter of definition?.parameters ?? []) {
			this.declare(parameter.internalName, "parameter", null, parameter)

			for (let binding of parameter.bindings ?? []) {
				this.declare(binding.name, "binding")
			}
		}
	}

	// An exported declaration is read by its importers, and one a value
	// comment asks about is read by the editor.
	private kept(
		name: string | null,
		position: common.Position,
		topLevel: boolean,
	): boolean {
		return (
			(topLevel && name !== null && this.exported.has(name)) ||
			this.valueCommentLines.has(position.end.line)
		)
	}
}

// The name as written. An `overload` block's entries are named apart.
function spelledName(declared: Declared): string {
	return withoutOverloadSuffix(declared.name.content)
}

// Whether something other than the declaration's own body reads it. The
// entries of one `overload` block share a name, so a read of any is a read of
// all.
function isRead(declared: Declared, collector: Collector): boolean {
	let group =
		declared.kind === "function"
			? collector.declared.filter(
					(other) =>
						other.kind === "function" &&
						spelledName(other) === spelledName(declared),
				)
			: [declared]

	return group.some(({ name, span }) =>
		(collector.reads.get(keyOf(name.position)) ?? []).some(
			(read) => span === null || !holds(span, read),
		),
	)
}

// A Parameter's name may be its label too, so the Help keeps what a call
// writes.
function parameterHelp(
	parameter: common.typed.ParameterNode,
	name: string,
): string {
	let label = parameter.externalName

	if (label === null) {
		return "Where it is unused on purpose, leave the name out: '_: …'."
	}

	if (keyOf(label.position) === keyOf(parameter.internalName!.position)) {
		return `Where it is unused on purpose, name it apart from its label, as in '${name} _${name}: …', so that every call keeps the label.`
	}

	return `Where it is unused on purpose, start its name with '_': '${label.content} _${name}: …'.`
}

// A `from javascript` entry's name is the export's, so it can not change.
function helpFor(declared: Declared, javascript: ReadonlySet<string>): string {
	if (declared.kind === "function" && javascript.has(declared.name.content)) {
		return "Remove the entry from its 'from javascript' group."
	}

	switch (declared.kind) {
		case "parameter":
			return parameterHelp(declared.parameter!, declared.name.content)
		case "binding":
			return "Leave it out of the Pattern."
		default:
			return "Remove it, or start its name with '_' where it is unused on purpose."
	}
}

export type UnusedNameOptions = {
	// The names the export block publishes.
	exported: Set<string>
}

// A top-level declaration is judged only where the tests are part of the
// Program, since a test or an `@example` may be its only reader.
export function reportUnusedNames(
	program: common.typed.Program,
	options: UnusedNameOptions,
	diagnostics: Diagnostics,
): void {
	let exported = new Set([
		...options.exported,
		...(program.exports?.entries ?? []).map((entry) => entry.name),
	])
	let collector = new Collector(
		program.tests !== null,
		exported,
		new Set(
			(program.tests?.valueComments ?? []).map(
				(position) => position.end.line,
			),
		),
	)

	collector.visit(program, null)

	let javascript = new Set(
		(program.javascriptImports ?? []).flatMap((group) =>
			group.entries.map((entry) => entry.name),
		),
	)

	for (let declared of collector.declared) {
		if (isRead(declared, collector)) {
			continue
		}

		diagnostics.reportWarning(
			`'${spelledName(declared)}' is never used`,
			declared.name.position,
			{
				code: "unused-name",
				labels: [
					primary(
						declared.name.position,
						declared.kind === "function"
							? "nothing calls this Function"
							: "nothing reads this name",
					),
				],
				helps: [helpFor(declared, javascript)],
				tags: ["unnecessary"],
			},
		)
	}
}

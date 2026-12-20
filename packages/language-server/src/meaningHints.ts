import { heldArguments } from "@essence-lang/compiler/helpers"
import { printType } from "@essence-lang/compiler/printType"
import {
	findTypedChild,
	forEachTypedChild,
	type TypedNode,
} from "@essence-lang/compiler/visitor"
import type { common } from "@essence-lang/interfaces"

import type { InlayHint } from "./inlayHints"
import { typedProgramSections } from "./sections"

// Inlay Hints for what changes a Program's meaning and no text shows. See
// "Hints for meaning" in DEVELOPMENT.md.

// Each with a setting of its name under `essence.inlayHints`.
export const meaningHintKinds = [
	// An Argument that runs only if the callee asks for it.
	"lazyArguments",
	// An Integer that becomes a Rational where one is declared.
	"rationalConversions",
	// A value that goes into an `any P`.
	"boxedValues",
	// What a condition proved of a name.
	"narrowedTypes",
] as const

export type MeaningHintKind = (typeof meaningHintKinds)[number]

// The client's `essence.inlayHints`. `enabled` covers every Hint, and each kind
// for meaning has a switch of its own.
export type InlayHintSettings = {
	enabled: boolean
	meanings: ReadonlySet<MeaningHintKind>
}

// Everything is on unless the section turns it off. A client that has none
// answers null.
export function inlayHintSettingsOf(section: unknown): InlayHintSettings {
	let written = (section ?? {}) as Record<string, unknown>

	return {
		enabled: written["enabled"] !== false,
		meanings: new Set(
			meaningHintKinds.filter((kind) => written[kind] !== false),
		),
	}
}

// What is known of a name on the way down a body. `declared` is the Type it was
// declared with, and `current` the one it was last read at, both as printed.
type Known = { declared: string; current: string }
type Names = Map<string, Known>

type Search = {
	hints: Array<InlayHint>
	range: common.Position
	kinds: ReadonlySet<MeaningHintKind>
}

export function findMeaningHints(
	program: common.typed.Program,
	range: common.Position,
	kinds: ReadonlySet<MeaningHintKind>,
): Array<InlayHint> {
	if (kinds.size === 0) {
		return []
	}

	let search: Search = { hints: [], range, kinds }
	// A test reads the names of the sections around it.
	let namesOf = new Map<unknown, Names>()

	for (let section of typedProgramSections(program)) {
		let names: Names = new Map(namesOf.get(section.parent))

		for (let property of section.properties) {
			declare(property.name, property.type, names)
		}

		visitAll([...section.head, ...section.nodes], names, search)
		namesOf.set(section, names)
	}

	return search.hints
}

function visitAll(
	nodes: Iterable<TypedNode | null>,
	names: Names,
	search: Search,
): void {
	for (let node of nodes) {
		if (node !== null) {
			visitNode(node, names, search)
		}
	}
}

// `names` is shared by the Statements of one body, so what a guard with a `<-`
// proved holds for the ones after it. A body of its own gets a copy.
function visitNode(node: TypedNode, names: Names, search: Search): void {
	switch (node.nodeType) {
		case "MethodInvocation":
		case "FunctionInvocation":
			for (let argument of heldArguments(node)) {
				if (computes(argument)) {
					add(search, "lazyArguments", argument.position.start, {
						label: "lazy",
						tooltip:
							"This argument runs only if the call needs it.",
					})
				}
			}

			if (node.nodeType === "MethodInvocation" && node.widened) {
				addConversion(node, search)
			}

			break
		case "RationalValue":
			if (node.widened) {
				addConversion(node, search)
			}

			break
		case "ExistentialValue": {
			let type = printType(node.type)

			add(search, "boxedValues", node.position.end, {
				label: `→ ${type}`,
				tooltip: `The value is kept as ${type} from here on, and only what that promises can be called on it.`,
			})

			break
		}
		case "Identifier":
			visitRead(node, names, search)
			break
		case "ConstantDeclarationStatement":
		case "VariableDeclarationStatement":
			if (!isBinding(node)) {
				visitNode(node.value, names, search)
			}

			declare(node.name.content, node.name.type, names)
			return
		case "PatternDeclarationStatement":
			visitNode(node.value, names, search)

			for (let { name } of node.bindings) {
				declare(name.content, name.type, names)
			}

			return
		// The name stands for another value from here on.
		case "VariableAssignmentStatement":
			visitNode(node.value, names, search)
			declare(node.name.content, node.name.type, names)
			return
		case "Parameter":
			visitAll([node.defaultValue], names, search)

			if (node.internalName !== null) {
				declare(node.internalName.content, node.type, names)
			}

			for (let { name } of node.bindings ?? []) {
				declare(name.content, name.type, names)
			}

			return
		case "IfStatement":
			visitAll([node.condition], new Map(names), search)
			visitAll(node.body, new Map(names), search)
			return
		case "IfElseStatement":
			visitAll([node.condition], new Map(names), search)
			visitAll(node.trueBody, new Map(names), search)
			visitAll(node.falseBody, new Map(names), search)
			return
		case "Define":
			for (let arm of node.arms) {
				visitAll([arm.condition], new Map(names), search)
				visitAll([arm.value], new Map(names), search)
			}

			visitAll([node.otherwise.value], new Map(names), search)
			return
		case "Match":
			visitNode(node.value, names, search)

			for (let handler of node.handlers) {
				let arm = new Map(names)

				for (let { bindings } of handler.alternatives ?? []) {
					visitAll(bindings, arm, search)
				}

				// The Constants the Matcher binds open the body, and the Guard reads
				// them.
				let bindings = handler.body.filter(isBinding)

				visitAll(bindings, arm, search)
				visitAll([handler.guard], arm, search)
				visitAll(
					handler.body.filter((each) => !isBinding(each)),
					arm,
					search,
				)
			}

			return
		case "FunctionDefinition": {
			let body = new Map(names)

			visitAll(node.parameters, body, search)
			visitAll(node.body, body, search)
			return
		}
	}

	forEachTypedChild(node, (child, _state, field) => {
		// A name that declares or is looked up is no read of one.
		if (child.nodeType !== "Identifier" || !nameFields.has(field)) {
			visitNode(child, names, search)
		}
	})
}

// A Matcher's binding reads its value off steps nobody wrote as an Expression.
function isBinding(node: TypedNode): boolean {
	return (
		node.nodeType === "ConstantDeclarationStatement" &&
		node.synthesized === "binding"
	)
}

const nameFields: ReadonlySet<string> = new Set([
	"name",
	"member",
	"choice",
	"caseName",
	"steps",
])

function declare(name: string, type: common.Type, names: Names): void {
	let printed = printType(type)

	names.set(name, { declared: printed, current: printed })
}

// Hints a name at its first read under a new Type, and not again until that
// Type changes. A name this walk saw no declaration of, such as an imported one,
// counts as declared at its first read, which is outside any branch.
function visitRead(
	node: common.typed.IdentifierNode,
	names: Names,
	search: Search,
): void {
	let type = printType(node.type)
	let known = names.get(node.content)

	if (known === undefined) {
		names.set(node.content, { declared: type, current: type })

		return
	}

	if (type === known.current) {
		return
	}

	names.set(node.content, { ...known, current: type })

	if (type !== known.declared) {
		add(search, "narrowedTypes", node.position.end, {
			label: `: ${clipped(type)}`,
			tooltip: `A condition proved that this is ${type}. It is declared as ${known.declared}.`,
		})
	}
}

// How much of a Type is drawn inline, as a Choice of many Cases would push the
// line off the screen. The tooltip has the rest.
const MAXIMUM_LENGTH = 60

function clipped(type: string): string {
	return type.length <= MAXIMUM_LENGTH
		? type
		: `${type.slice(0, MAXIMUM_LENGTH - 1)}…`
}

function addConversion(
	node: common.typed.MethodInvocationNode | common.typed.RationalValueNode,
	search: Search,
): void {
	let type = printType(node.type)

	add(search, "rationalConversions", node.position.end, {
		label: `→ ${type}`,
		tooltip: `The Integer becomes a ${type} here.`,
	})
}

function add(
	{ hints, range, kinds }: Search,
	kind: MeaningHintKind,
	position: common.Cursor,
	text: { label: string; tooltip: string },
): void {
	if (
		kinds.has(kind) &&
		position.line >= range.start.line &&
		position.line <= range.end.line
	) {
		hints.push({ position, kind, textEdit: null, ...text })
	}
}

// Whether an Argument does anything a reader could notice running or not. A
// name, a literal and a value built of them do not. A Function literal runs
// nothing by itself.
function computes(node: TypedNode): boolean {
	switch (node.nodeType) {
		case "FunctionValue":
			return false
		case "FunctionInvocation":
		case "InterpolatedStringValue":
		case "Match":
		case "Define":
		case "Start":
		case "Complete":
			return true
		case "MethodInvocation":
			return node.widened === undefined || computes(node.base)
	}

	return (
		findTypedChild(node, (child) => computes(child) || undefined) === true
	)
}

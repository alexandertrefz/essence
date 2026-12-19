import { parseWithDiagnostics } from "@essence-lang/compiler/parser"
import {
	forEachParserChild,
	type ParserNode,
} from "@essence-lang/compiler/visitor"
import type { common, parser } from "@essence-lang/interfaces"

// The calls an Essence source writes, which the calls of the bundle are paired
// with. See "Choosing a call" in DEVELOPMENT.md.

export type SourceCall = {
	// The name of the Function or Method, without its Namespace.
	name: string
	// How a list of calls shows it, as in `::scale()` or `Circle.unit()`.
	label: string
	// Where the whole call starts, which is all its mapping says of it. The calls
	// of a chain all start where the chain does.
	start: common.Cursor
	end: common.Cursor
	// Where its name is written.
	position: common.Position
}

export function callsOf(sourceText: string): Array<SourceCall> {
	let { program } = parseWithDiagnostics(sourceText, {
		// A library source opens with one.
		allowDeclarationsHeader: true,
	})
	let calls: Array<SourceCall> = []
	let visit = (node: ParserNode) => {
		if (
			node.nodeType === "MethodInvocation" ||
			node.nodeType === "FunctionInvocation"
		) {
			let named = calledName(node)

			if (named !== null) {
				calls.push({ ...named, ...node.position })
			}
		}

		forEachParserChild(node, visit)
	}

	visit(program)

	return calls
}

function calledName(
	node: parser.MethodInvocationNode | parser.FunctionInvocationNode,
): Pick<SourceCall, "name" | "label" | "position"> | null {
	if (node.nodeType === "MethodInvocation") {
		let { content, position } = node.member

		return { name: content, label: `::${content}()`, position }
	}

	let callee = node.name

	if (callee.nodeType === "Identifier") {
		let { content, position } = callee

		return { name: content, label: `${content}()`, position }
	}

	if (callee.nodeType !== "Lookup") {
		return null
	}

	let { content, position } = callee.member
	let owner = callee.base.nodeType === "Identifier" ? callee.base.content : ""

	return { name: content, label: `${owner}.${content}()`, position }
}

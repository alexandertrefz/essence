import type { parser } from "@essence-lang/interfaces"

import * as generators from "./nodeGenerators"

// `from javascript "./slug.js" { slugify(_ text: String) -> String }` becomes
// an ordinary top-level Function, so labels, defaults and every check work as
// for one written in Essence. Its body hands each Argument to a hidden binding
// the emission builds from the export. See "JavaScript imports" in
// packages/compiler/src/enricher/DEVELOPMENT.md.

// No source can spell a name with a `$`, so the binding is never shadowed.
export const javascriptBindingPrefix = "$javascript_"

export function javascriptBindingOf(name: string): string {
	return javascriptBindingPrefix + name
}

// The Program with a Function for each entry, ahead of its own declarations.
// A Program that has them already is answered as it is.
export function withJavaScriptFunctions(
	program: parser.Program,
): parser.Program {
	let entries = javascriptEntriesOf(program)

	if (
		entries.length === 0 ||
		program.implementation.nodes.some(
			(node) =>
				node.nodeType === "FunctionStatement" &&
				node.javascript === true,
		)
	) {
		return program
	}

	return {
		...program,
		implementation: {
			...program.implementation,
			nodes: [
				...entries.map(javascriptFunction),
				...program.implementation.nodes,
			],
		},
	}
}

// Each entry once by name, the first written. A repeat is reported where the
// entries are bound.
export function javascriptEntriesOf(
	program: parser.Program,
): Array<parser.JavaScriptImportNode> {
	let seen = new Set<string>()

	return (program.imports?.javascript ?? [])
		.flatMap((group) => group.entries)
		.filter((entry) => {
			let repeated = seen.has(entry.name.content)

			seen.add(entry.name.content)

			return !repeated
		})
}

// Every node takes the entry's Position, so a Diagnostic or a definition
// lookup points at what was written. The hidden binding's read is the one
// exception.
function javascriptFunction(
	entry: parser.JavaScriptImportNode,
): parser.FunctionStatementNode {
	// `_: String` binds nothing, and the body has to pass it on. A Pattern was
	// refused where it was parsed, and is passed on the same way.
	let names = entry.parameters.map((parameter, index) =>
		parameter.internalName?.nodeType === "Identifier"
			? parameter.internalName
			: generators.identifier(`$argument${index}`, parameter.position),
	)
	let parameters = entry.parameters.map((parameter, index) => ({
		...parameter,
		internalName: names[index]!,
	}))
	// Empty, at the entry's end, so hover on the name finds the Function.
	let hidden = { start: entry.position.end, end: entry.position.end }
	let call = generators.functionInvocation(
		generators.identifier(javascriptBindingOf(entry.name.content), hidden),
		names.map((name) => generators.argument(null, name)),
		entry.position,
	)
	let definition = generators.functionDefinition(
		parameters,
		entry.returnType,
		[generators.returnStatement(call, entry.position)],
		entry.position,
		entry.documentation,
	)

	return {
		...generators.functionStatement(entry.name, definition, entry.position),
		javascript: true,
	}
}

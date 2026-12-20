import type {
	FragmentCompiler,
	FragmentPlace,
} from "@essence-lang/compiler/fragments"
import type { CompletionKind } from "@essence-lang/language-server/completion"
import type { DebugProtocol } from "@vscode/debugprotocol"
import * as acorn from "acorn"

import type { Bundle } from "./bundle"
import { DEBUGGER_GLOBAL } from "./door"
import type { BundleMap, GeneratedPosition } from "./maps"
import { bindingOf, scopesOf } from "./scopes"
import { presentScopeVariableName } from "./variables"

// Essence typed into the debugger, as JavaScript for the paused program. See
// "Evaluating Essence" in DEVELOPMENT.md.

export type Evaluation = {
	// A Function over the runtime, which answers one over `arguments`. The first
	// call sets up the standard library the expression needs, so a breakpoint
	// makes it only once.
	make: string
	// What the frame knows each name under, as JavaScript to read there.
	arguments: Array<string>
	isBoolean: boolean
	// The expression's Type as Essence spells it.
	type: string
}

export type EvaluatedScript = {
	entryPath: string
	map: BundleMap
	bundle: Bundle
	// Whether it was compiled with its `tests { … }` block.
	tests?: boolean
	// What its Modules are spelled from, for one that a dev server serves.
	root?: () => string
	// The text another script was compiled from.
	textOf?: (filePath: string) => string | null
}

export class Evaluator {
	private compiler: Promise<FragmentCompiler> | null = null

	constructor(private readonly script: EvaluatedScript) {}

	// The expression as it would mean at a place of the bundle. A name alone needs
	// none of this, see `generatedName`.
	async evaluation(
		text: string,
		position: GeneratedPosition,
	): Promise<Evaluation | { problem: string }> {
		let place = this.placeOf(position)

		if (place === null) {
			return { problem: "Essence can not be evaluated at this place." }
		}

		let { RUNTIME_PARAMETER, FRAGMENT_ANSWER, isBoolean, typeOf } =
			await import("@essence-lang/compiler/fragments")
		let compiler = await (this.compiler ??= this.createCompiler())
		let fragment = compiler.compile(text, place)

		if ("problem" in fragment) {
			return fragment
		}

		let { bundle } = this.script
		let { setup, statements, module } = fragment
		let names = freeNames(`${setup}\n${statements}`).filter(
			(name) => name !== RUNTIME_PARAMETER,
		)

		return {
			make: `(${RUNTIME_PARAMETER}) => {
${setup}
return (${names.join(", ")}) => {
${statements}
return ${FRAGMENT_ANSWER}
}
}`,
			arguments: names.map(
				(name) =>
					bundle.localName(name, position) ??
					`${DEBUGGER_GLOBAL}.read(${[
						bundle.scopeName(module) ?? "null",
						JSON.stringify(name),
						JSON.stringify(presentScopeVariableName(name) ?? name),
					].join(", ")})`,
			),
			isBoolean: isBoolean(fragment),
			type: typeOf(fragment),
		}
	}

	// What can stand at an offset of an expression that may be half written.
	async completions(
		text: string,
		offset: number,
		position: GeneratedPosition,
	): Promise<Array<DebugProtocol.CompletionItem>> {
		let place = this.placeOf(position)

		if (place === null) {
			return []
		}

		let { closedExpression, findExpressionCompletions } =
			await import("@essence-lang/language-server/expressionCompletions")
		let compiler = await (this.compiler ??= this.createCompiler())
		let document = compiler.document(closedExpression(text), place)

		if (document === null) {
			return []
		}

		// The part of the word before the cursor, which the entry replaces.
		let { length } = /[\p{ID_Continue}?$]*$/u.exec(
			text.slice(0, offset),
		)![0]

		return findExpressionCompletions(document, offset).map((entry) => ({
			label: entry.label,
			type: completionTypes[entry.kind],
			detail: entry.detail ?? undefined,
			sortText: `${entry.tier}${entry.label}`,
			start: offset - length,
			length,
		}))
	}

	private placeOf(position: GeneratedPosition): FragmentPlace | null {
		let place = this.script.map.originalPositionFor(position)

		return place === null
			? null
			: {
					filePath: place.source,
					line: place.line,
					column: place.column + 1,
				}
	}

	// Loaded on first use, since most sessions evaluate nothing but names.
	private async createCompiler(): Promise<FragmentCompiler> {
		let [{ FragmentCompiler }, { diskModuleHost }] = await Promise.all([
			import("@essence-lang/compiler/fragments"),
			import("@essence-lang/compiler/modules"),
		])

		let { entryPath, map, tests, root, textOf } = this.script

		return new FragmentCompiler(entryPath, {
			tests,
			emit:
				root === undefined ? undefined : { mode: "host", root: root() },
			// The text the program was compiled from, which the file may no longer
			// hold.
			host: {
				readFile: (filePath) =>
					map.sourceText(filePath) ??
					textOf?.(filePath) ??
					diskModuleHost.readFile(filePath),
			},
		})
	}
}

// What the client draws beside an entry.
const completionTypes: Partial<
	Record<CompletionKind, DebugProtocol.CompletionItemType>
> = {
	constant: "variable",
	variable: "variable",
	parameter: "variable",
	function: "function",
	namespace: "module",
	protocol: "interface",
	type: "class",
	method: "method",
	staticMethod: "method",
	property: "property",
	member: "field",
	case: "enum",
	keyword: "keyword",
	label: "text",
}

// The names a text reads and does not bind.
function freeNames(text: string): Array<string> {
	let { references } = scopesOf(
		acorn.parse(text, { ecmaVersion: "latest", sourceType: "module" }),
	)

	return [
		...new Set(
			references.flatMap(({ name, scope }) =>
				bindingOf(name, scope) === undefined ? [name] : [],
			),
		),
	]
}

// What V8 says of an expression that failed, for a reader of Essence. Its own
// kind of reference error means a name the frame did not keep.
export function failureOf(description: string): string {
	let [line] = description.split("\n")
	let missing = /^ReferenceError: (\S+) is not defined$/.exec(line!)

	if (missing !== null) {
		let name = presentScopeVariableName(missing[1]!) ?? missing[1]!

		return `'${name}' can not be read here, since the paused function does not use it.`
	}

	return line!.replace(/^(Uncaught )?[A-Za-z]*Error: /, "")
}

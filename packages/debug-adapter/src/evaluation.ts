import type { FragmentCompiler } from "@essence-lang/compiler/fragments"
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

export class Evaluator {
	private compiler: Promise<FragmentCompiler> | null = null

	constructor(
		private readonly entryPath: string,
		private readonly map: BundleMap,
		private readonly bundle: Bundle,
		private readonly tests: boolean,
	) {}

	// The expression as it would mean at a place of the bundle. A name alone needs
	// none of this, see `generatedName`.
	async evaluation(
		text: string,
		position: GeneratedPosition,
	): Promise<Evaluation | { problem: string }> {
		let place = this.map.originalPositionFor(position)

		if (place === null) {
			return { problem: "Essence can not be evaluated at this place." }
		}

		let { RUNTIME_PARAMETER, FRAGMENT_ANSWER, isBoolean, typeOf } =
			await import("@essence-lang/compiler/fragments")
		let compiler = await (this.compiler ??= this.createCompiler())
		let fragment = compiler.compile(text, {
			filePath: place.source,
			line: place.line,
			column: place.column + 1,
		})

		if ("problem" in fragment) {
			return fragment
		}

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
					this.bundle.localName(name, position) ??
					`${DEBUGGER_GLOBAL}.read(${[
						module,
						name,
						presentScopeVariableName(name) ?? name,
					]
						.map((each) => JSON.stringify(each))
						.join(", ")})`,
			),
			isBoolean: isBoolean(fragment),
			type: typeOf(fragment),
		}
	}

	// Loaded on first use, since most sessions evaluate nothing but names.
	private async createCompiler(): Promise<FragmentCompiler> {
		let [{ FragmentCompiler }, { diskModuleHost }] = await Promise.all([
			import("@essence-lang/compiler/fragments"),
			import("@essence-lang/compiler/modules"),
		])

		return new FragmentCompiler(this.entryPath, {
			tests: this.tests,
			// The text the program was compiled from, which the file may no longer
			// hold.
			host: {
				readFile: (filePath) =>
					this.map.sourceText(filePath) ??
					diskModuleHost.readFile(filePath),
			},
		})
	}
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

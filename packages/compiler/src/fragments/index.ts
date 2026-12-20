import type { common, parser } from "@essence-lang/interfaces"

import { type CompileMode, modeOf } from "../compileMode"
import { internalError } from "../diagnostics/index"
import { enrichDocument, isStdlibDocument, parseDocument } from "../documents"
import {
	diskModuleHost,
	linkContextOf,
	type LinkedGraph,
	linkModuleAgainst,
	linkModuleGraph,
	loadModuleGraph,
	type ModuleHost,
} from "../modules/index"
import { optimise, unoptimisedOptions } from "../optimiser/index"
import { printType } from "../printType"
import { BUNDLE_TARGET, type EmitTarget } from "../rewriter/emitTarget"
import { fragmentRewriting, rewriteFragment } from "../rewriter/fragment"
import type { Rewriting } from "../rewriter/rewriting"
import { simplify } from "../simplifier/index"
import { stdlibPrelude } from "../stdlib/prelude"
import { validate } from "../validator/index"
import {
	findTypedChild,
	forEachParserChild,
	type ParserNode,
	type TypedNode,
} from "../visitor/index"
import { offsetOf, type Slot, slotAt } from "./place"

// One expression, compiled as if it stood at a place of a Program that runs
// already. A debugger evaluates what comes out. See "Fragments" in DEVELOPMENT.md.

export { RUNTIME_PARAMETER } from "../rewriter/fragment"

// Lines and columns count from 1.
export type FragmentPlace = common.Cursor & { filePath: string }

export type Fragment = {
	// The standard library it needs, read off `RUNTIME_PARAMETER`.
	setup: string
	// Statements that bind the answer to `FRAGMENT_ANSWER`. The names of the
	// Program are free in them, as the compiler spells them.
	statements: string
	// What the emitted JavaScript calls the Module it stands in.
	module: string
	type: common.Type
}

// The Constant a fragment is the value of. An Essence source can hold the name,
// but hardly does.
export const FRAGMENT_ANSWER = "essenceFragmentAnswer"

export type SplicedSource = {
	text: string
	// What the expression spans in `text`, as offsets.
	start: number
	end: number
}

// A spliced source with what is known of it, for an editor's kind of question.
export type SplicedDocument = SplicedSource & {
	filePath: string
	program: parser.Program
	typed: common.typed.Program
	linked: LinkedGraph
	// The name the splice added, which the reader never wrote.
	answer: string
}

type Prepared = {
	linked: LinkedGraph
	context: ReturnType<typeof linkContextOf>
	rewriting: Rewriting
}

// Compiles fragments for one Program. Its Modules are linked once, for the first
// fragment, and only the Module a fragment stands in is read again.
export class FragmentCompiler {
	private prepared: Prepared | null = null

	constructor(
		private readonly entryPath: string,
		private readonly options: CompileMode & {
			host?: ModuleHost
			// What the Program was emitted for. A bundle, unless it says otherwise.
			emit?: EmitTarget
		} = {},
	) {}

	// The source of a file with an expression written in front of the Statement at
	// a place. Null where the file has no Statement there.
	spliced(
		text: string,
		{ filePath, line, column }: FragmentPlace,
	): (SplicedSource & Slot) | null {
		let source = this.sourceOf(filePath)

		if (source === null) {
			return null
		}

		let slot = slotAt(source, parseDocument(source, filePath).program, {
			line,
			column,
		})

		if (slot === null) {
			return null
		}

		let head = `${source.slice(0, slot.offset)}constant ${FRAGMENT_ANSWER} = `

		return {
			...slot,
			// The line break ends a Comment in the expression.
			text: `${head}${text}\n${source.slice(slot.offset)}`,
			start: head.length,
			end: head.length + text.length,
		}
	}

	// The file with an expression that may be half written. Null where none can
	// stand there.
	document(text: string, place: FragmentPlace): SplicedDocument | null {
		let spliced = this.spliced(text, place)

		if (spliced === null) {
			return null
		}

		let { program } = parseDocument(spliced.text, place.filePath)

		return {
			text: spliced.text,
			start: spliced.start,
			end: spliced.end,
			filePath: place.filePath,
			program,
			typed: this.enriched(program, spliced.text, place.filePath).program,
			linked: this.prepare().linked,
			answer: FRAGMENT_ANSWER,
		}
	}

	compile(
		expression: string,
		place: FragmentPlace,
	): Fragment | { problem: string } {
		try {
			return this.compileAt(expression.trim(), place)
		} catch (error) {
			return { problem: internalError(error).message }
		}
	}

	private compileAt(
		expression: string,
		place: FragmentPlace,
	): Fragment | { problem: string } {
		if (expression === "") {
			return { problem: "There is no expression to evaluate." }
		}

		let spliced = this.spliced(expression, place)

		if (spliced === null) {
			return { problem: "Essence can not be evaluated at this place." }
		}

		let { program, diagnostics } = parseDocument(
			spliced.text,
			place.filePath,
		)
		let problem = this.problemIn(spliced, diagnostics)

		if (problem !== null) {
			return { problem }
		}

		if (!holdsOneExpression(program, spliced)) {
			return { problem: `'${expression}' is not one expression.` }
		}

		let enriched = this.enriched(program, spliced.text, place.filePath)

		problem = this.problemIn(spliced, [
			...enriched.diagnostics,
			...validate(enriched.program),
		])

		if (problem !== null) {
			return { problem }
		}

		let answer = answerIn(enriched.program)

		if (answer === undefined || answer.value.type.kind === "Error") {
			return { problem: `'${expression}' has no type here.` }
		}

		let { rewriting } = this.prepare()
		let { setup, statements, awaits } = rewriteFragment(
			optimise(
				simplify({
					nodeType: "Program",
					imports: null,
					implementation: {
						nodeType: "ImplementationSection",
						nodes: [answer],
						position: answer.position,
					},
					tests: null,
					exports: null,
					position: answer.position,
				}),
				unoptimisedOptions,
			),
			// The library's own Namespaces are the ones a Program's would shadow.
			isStdlibDocument(place.filePath) ? [] : spliced.namespaces,
			rewriting,
		)

		if (awaits) {
			return {
				problem:
					"A Future can not be completed while the program is paused.",
			}
		}

		return {
			setup,
			statements,
			module:
				rewriting.emission.spellings.get(place.filePath) ??
				place.filePath,
			type: answer.value.type,
		}
	}

	// The first error about the expression itself. Where it broke the rest of the
	// file, that says nothing the reader wrote.
	private problemIn(
		{ text, start, end }: SplicedSource,
		diagnostics: Array<common.Diagnostic>,
	): string | null {
		let error = diagnostics.find(
			({ severity, position }) =>
				severity === "error" &&
				position !== null &&
				offsetOf(text, position.start) >= start &&
				offsetOf(text, position.start) <= end,
		)

		return error === undefined
			? null
			: [`${error.message}.`, ...error.helps].join(" ")
	}

	private enriched(
		program: parser.Program,
		sourceText: string,
		filePath: string,
	): {
		program: common.typed.Program
		diagnostics: Array<common.Diagnostic>
	} {
		let { linked, context } = this.prepare()
		let module = linked.modules.get(filePath)?.module

		return module === undefined
			? enrichDocument(program, filePath, modeOf(this.options))
			: linkModuleAgainst(
					{ ...module, program, sourceText, diagnostics: [] },
					context,
					modeOf(this.options),
				)
	}

	private sourceOf(filePath: string): string | null {
		return (
			this.prepare().linked.modules.get(filePath)?.module.sourceText ??
			(isStdlibDocument(filePath)
				? (this.host.readFile(filePath) ?? null)
				: null)
		)
	}

	private get host(): ModuleHost {
		return this.options.host ?? diskModuleHost
	}

	private prepare(): Prepared {
		if (this.prepared === null) {
			let linked = linkModuleGraph(
				loadModuleGraph(this.entryPath, this.host),
				modeOf(this.options),
			)

			this.prepared = {
				linked,
				context: linkContextOf(linked),
				rewriting: fragmentRewriting(
					[...linked.modules].map(([filePath, { program }]) => ({
						filePath,
						program: optimise(
							simplify(program),
							unoptimisedOptions,
						),
					})),
					linked.entryPath,
					stdlibPrelude(unoptimisedOptions),
					this.options.emit ?? BUNDLE_TARGET,
				),
			}
		}

		return this.prepared
	}
}

// Whether a fragment's answer can decide something.
export function isBoolean({ type }: Pick<Fragment, "type">): boolean {
	return type.kind === "Boolean"
}

export function typeOf({ type }: Pick<Fragment, "type">): string {
	return printType(type)
}

// A text such as `1 } constant x = { 2` parses as well, and changes the source
// around it. So nothing but the one Constant may start or end in the splice.
function holdsOneExpression(
	program: parser.Program,
	{ text, start, end }: SplicedSource,
): boolean {
	let answers = 0
	let isWhole = true

	let visit = (node: ParserNode): void => {
		if (
			node.nodeType === "ConstantDeclarationStatement" &&
			node.name.nodeType === "Identifier" &&
			node.name.content === FRAGMENT_ANSWER
		) {
			answers += 1
			isWhole &&= offsetOf(text, node.position.end) <= end

			return
		}

		let cursors =
			"position" in node ? [node.position.start, node.position.end] : []

		for (let cursor of cursors) {
			let offset = offsetOf(text, cursor)

			// The node after it starts behind the line break.
			isWhole &&= offset <= start || offset > end
		}

		forEachParserChild(node, visit)
	}

	visit(program)

	return isWhole && answers === 1
}

function answerIn(
	node: TypedNode,
): common.typed.ConstantDeclarationStatementNode | undefined {
	return node.nodeType === "ConstantDeclarationStatement" &&
		node.name.content === FRAGMENT_ANSWER
		? node
		: findTypedChild(node, answerIn)
}

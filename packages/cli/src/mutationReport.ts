import { Source } from "@essence-lang/ariadne"
import { renderDiagnostic } from "@essence-lang/compiler/diagnostics/render"
import { describeTogether } from "@essence-lang/compiler/mutation"
import { percentageOf } from "@essence-lang/compiler/testing"
import type { common } from "@essence-lang/interfaces"

import { diagnosticOptions } from "./diagnosticFormats"
import { bar, visibleLength } from "./layout"
import { shownPath } from "./paths"
import { pluralise, type ReportContext } from "./report"
import type { Verdict } from "./theme"

// What a person reads about a mutation run: a report for each file with changes
// that no test noticed, then the score.

const INDENT = "  "
const BAR_WIDTH = 24
const LEAST_BAR_WIDTH = 8

// What became of one mutant: the fields the `mutant` event carries, which the
// report reads too.
export type MutantRecord = {
	module: string | null
	position: common.Position
	operator: string
	description: string
	status: "killed" | "survived" | "uncovered" | "invalid" | "hung"
	killedBy: string | null
	tests: number
}

export type MutantCounts = {
	sites: number
	killed: number
	survived: number
	uncovered: number
	invalid: number
	hung: number
}

// The one tally the score and `mutation-end` both read. `sites` counts every site
// found, so under `--mutation-limit` it exceeds the records.
export function tallyMutants(
	mutants: Array<MutantRecord>,
	sites: number = mutants.length,
): MutantCounts {
	let counted = (status: MutantRecord["status"]): number =>
		mutants.filter((each) => each.status === status).length

	return {
		sites,
		killed: counted("killed"),
		survived: counted("survived"),
		uncovered: counted("uncovered"),
		invalid: counted("invalid"),
		hung: counted("hung"),
	}
}

type MutationDetails = {
	// How many sites `--mutation-limit` left without a verdict.
	unjudged?: number
	// Whether a survivor fails the run, which the badge then says.
	strict?: boolean
}

// The whole report. A file's survivors share one, so its source is quoted once.
export function renderMutation(
	mutants: Array<MutantRecord>,
	context: ReportContext,
	sourceOf: (module: string | null) => string | null,
	{ unjudged = 0, strict = false }: MutationDetails = {},
): Array<string> {
	let byModule = Map.groupBy(mutants, ({ module }) => module)

	return [
		"",
		...[...byModule].flatMap(([module, judged]) =>
			renderMutatedFile(module, judged, sourceOf(module), context),
		),
		...renderScore(
			tallyMutants(mutants, mutants.length + unjudged),
			context,
			{ unjudged, strict },
		),
		"",
	]
}

// #region The files

// What a mutant without a verdict of the tests says. Only `--verbose` shows them,
// since a project can have many lines that no test reaches. A hang counts as
// caught, but only this says which site hung.
const ASIDES: Partial<Record<MutantRecord["status"], string>> = {
	uncovered: "no test reaches it",
	invalid: "it did not compile",
	hung: "the run never came back, and was stopped",
}

function isShown({ status }: MutantRecord, { verbose }: ReportContext) {
	return status === "survived" || (verbose && ASIDES[status] !== undefined)
}

// The mutants of one place in the source that ended alike. They share a label.
type Site = MutantRecord & { descriptions: Array<string> }

function sitesOf(mutants: Array<MutantRecord>): Array<Site> {
	let sites = new Map<string, Site>()

	for (let mutant of mutants) {
		let { start, end } = mutant.position
		let key = [
			start.line,
			start.column,
			end.line,
			end.column,
			mutant.status,
		].join(":")
		let held = sites.get(key)

		if (held === undefined) {
			sites.set(key, { ...mutant, descriptions: [mutant.description] })
		} else {
			held.descriptions.push(mutant.description)
		}
	}

	return [...sites.values()]
}

function asideOf({ status, tests }: Site): string {
	return `(${ASIDES[status] ?? `reached by ${pluralise(tests, "test")}`})`
}

// The part of the report about one file, with the blank line after it. Empty where
// the file has nothing to show.
export function renderMutatedFile(
	module: string | null,
	judged: Array<MutantRecord>,
	sourceText: string | null,
	context: ReportContext,
): Array<string> {
	let mutants = judged.filter((mutant) => isShown(mutant, context))

	return mutants.length === 0
		? []
		: [...renderFile(module, mutants, sourceText, context), ""]
}

function renderFile(
	module: string | null,
	mutants: Array<MutantRecord>,
	sourceText: string | null,
	context: ReportContext,
): Array<string> {
	let sites = sitesOf(mutants)
	let fileName = module === null ? "(no module)" : shownPath(module)

	if (sourceText === null) {
		let { palette, theme } = context

		return sites.map((site) => {
			let { line, column } = site.position.start

			return `${INDENT}${palette.lookHere(theme.symbols.warning)} ${palette.path(
				fileName,
			)}:${line}:${column}  ${describeTogether(
				site.descriptions,
			)} ${palette.context(asideOf(site))}`
		})
	}

	return [
		renderDiagnostic(
			fileDiagnostic(mutants, sites),
			new Source(sourceText),
			fileName,
			diagnosticOptions(context, module),
		).replace(/\n$/, ""),
	]
}

// Only for the renderer: a survivor says nothing about whether the source
// compiles, so the Compiler never reports one.
function fileDiagnostic(
	mutants: Array<MutantRecord>,
	sites: Array<Site>,
): common.Diagnostic {
	let survivors = mutants.filter(({ status }) => status === "survived")
	let labels = sites.map(
		(site): common.DiagnosticLabel => ({
			position: site.position,
			message: describeTogether(site.descriptions),
			aside: asideOf(site),
			isQuiet: site.status !== "survived",
		}),
	)
	// A file without a survivor is here for its asides alone.
	let hasSurvivors = survivors.length > 0
	let count = hasSurvivors ? survivors.length : mutants.length
	let changes = count === 1 ? "this change" : `these ${count} changes`
	let isUnreached = mutants.every(({ status }) => status === "uncovered")
	let { position } =
		sites.find(({ status }) => status === "survived") ?? sites[0]!

	return {
		severity: hasSurvivors ? "warning" : "information",
		code: hasSurvivors ? "mutation-survived" : "mutation-unjudged",
		message: hasSurvivors
			? `No test notices ${changes}`
			: isUnreached
				? `No test reaches ${changes}`
				: `No test failed on ${changes}`,
		position,
		labels: labels as [
			common.DiagnosticLabel,
			...Array<common.DiagnosticLabel>,
		],
		notes: [],
		helps: [],
	}
}

// #endregion

// #region The score

// What the badge of a run says.
export function scoreOf(
	{ killed, hung, survived }: MutantCounts,
	strict: boolean,
): { verdict: Verdict; words: string } {
	let caught = killed + hung
	// Rounded down, so one survivor of a thousand is not 100%.
	let score = percentageOf({ covered: caught, total: caught + survived })

	return score === null
		? { verdict: "lookHere", words: "NO MUTANTS RAN" }
		: {
				verdict:
					survived === 0 ? "worked" : strict ? "failed" : "lookHere",
				words: `${score}% CAUGHT`,
			}
}

// The score, with a bar of it, over what became of every mutant. It is the share
// of the judged mutants that were caught. The others say nothing about the tests.
function renderScore(
	counts: MutantCounts,
	context: ReportContext,
	{ unjudged, strict }: Required<MutationDetails>,
): Array<string> {
	let { palette, terminal } = context
	let caught = counts.killed + counts.hung
	let judged = caught + counts.survived
	let { verdict, words } = scoreOf(counts, strict)
	let breakdown = renderCounts(counts, context, { unjudged, strict })

	if (judged === 0) {
		return [
			`${INDENT}${palette.badge[verdict](words)}${INDENT}${palette.context(
				counts.sites === 0
					? "nothing in the code to change"
					: "no test reaches the code to change",
			)}`,
			...breakdown,
		]
	}

	let lead = `${INDENT}${palette.badge[verdict](words)}${INDENT}`
	let share = `${INDENT}${palette.measure(`${caught} of ${judged}`)} mutants`
	let width = Math.max(
		LEAST_BAR_WIDTH,
		Math.min(
			BAR_WIDTH,
			terminal.width - visibleLength(lead) - visibleLength(share),
		),
	)

	return [
		`${lead}${scoreBar(caught, judged, width, context)}${share}`,
		...breakdown,
	]
}

// Never full while a mutant survived, however few there are.
function scoreBar(
	caught: number,
	judged: number,
	width: number,
	{ palette, theme }: ReportContext,
): string {
	let steps = width * (theme.symbols.barPartials.length + 1)
	let share = caught / judged
	let filled = bar(
		theme,
		caught === judged ? 1 : Math.min(share, 1 - 1 / steps),
		width,
	)

	return `${palette.bar(filled)}${palette.chrome(
		theme.symbols.barEmpty.repeat(width - filled.length),
	)}`
}

// What became of the mutants, for the report and for the progress before it.
export function renderCounts(
	counts: MutantCounts,
	{ palette, terminal, theme }: ReportContext,
	{ unjudged, strict }: Required<MutationDetails>,
): Array<string> {
	let ifAny = (
		count: number,
		words: string,
		paint: (text: string) => string,
	): Array<string> => (count === 0 ? [] : [paint(`${count} ${words}`)])
	let parts = [
		...ifAny(counts.killed, "killed", palette.worked),
		...ifAny(counts.hung, "hung", palette.worked),
		...ifAny(
			counts.survived,
			"survived",
			strict ? palette.failed : palette.lookHere,
		),
		...ifAny(counts.uncovered, "not reached by a test", palette.context),
		...ifAny(counts.invalid, "did not compile", palette.context),
		...ifAny(unjudged, "left by --mutation-limit", palette.context),
	]
	let separator = ` ${palette.chrome(theme.symbols.bullet)} `
	let lines: Array<string> = []

	for (let part of parts) {
		let last = lines.at(-1)
		let longer = `${last}${separator}${part}`

		if (last === undefined || visibleLength(longer) > terminal.width) {
			lines.push(`${INDENT}${part}`)
		} else {
			lines[lines.length - 1] = longer
		}
	}

	return lines
}

// #endregion

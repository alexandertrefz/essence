import type { CLIContext } from "./context"
import type { Checked } from "./doctor"
import { prose, proseMeasure, wrap } from "./help"
import { padEnd, widest } from "./layout"
import { pluralise, verdicts } from "./report"

// How `essence doctor` looks in a terminal.

const INDENT = "  "
const GAP = 3
// A project file can have a mistake on every line.
const SHOWN_PROBLEMS = 3

// One mark for a check, after the worst that it found.
function markOf(
	{ isAbsent, problems }: Checked,
	{ palette, theme }: CLIContext,
): string {
	return problems.some((problem) => problem.keepsFromBuilding)
		? palette.failed(theme.symbols.error)
		: problems.length > 0
			? palette.lookHere(theme.symbols.warning)
			: isAbsent === true
				? palette.chrome(theme.symbols.skip)
				: palette.worked(theme.symbols.success)
}

// The lines beside the name of a check: what it saw, then each problem with what to do.
function linesOf(
	{ lines, problems }: Checked,
	width: number,
	context: CLIContext,
): Array<string> {
	let { help, options, palette } = context
	let shown = problems.slice(0, SHOWN_PROBLEMS)
	let more = problems.length - shown.length

	return [
		...(options.quiet ? [] : lines).flatMap((line) =>
			wrap(prose(line, help), width),
		),
		...shown.flatMap((problem, index) => [
			...wrap(prose(problem.message, help), width),
			// Several mistakes in one file share their advice.
			...(problem.help === shown[index + 1]?.help
				? []
				: wrap(prose(problem.help, help, palette.context), width)),
		]),
		...(more === 0 ? [] : [palette.context(`and ${more} more`)]),
	]
}

// The last line. It says the colour in words too, since a pipe has none.
function renderVerdict(
	checked: Array<Checked>,
	{ palette }: CLIContext,
): string {
	let problems = checked.flatMap((each) => each.problems)
	let failed = problems.filter((problem) => problem.keepsFromBuilding).length
	let warnings = problems.length - failed
	let counts = [
		...(failed === 0 ? [] : [palette.failed(pluralise(failed, "error"))]),
		...(warnings === 0
			? []
			: [palette.lookHere(pluralise(warnings, "warning"))]),
	].join(", ")
	let badge =
		failed > 0
			? palette.badge.failed(verdicts.doctor.failed)
			: warnings > 0
				? palette.badge.lookHere(verdicts.doctor.worked)
				: palette.badge.worked(verdicts.doctor.worked)

	return `${INDENT}${badge}${counts === "" ? "" : INDENT + counts}`
}

export function renderDoctor(
	checked: Array<Checked>,
	context: CLIContext,
): string {
	let { options, palette } = context
	let named = widest(checked.map(({ name }) => name))
	let lead = INDENT.length + 2 + named + GAP
	let width = proseMeasure(context.help) - lead
	let shown = options.quiet
		? checked.filter(({ problems }) => problems.length > 0)
		: checked
	let rows = shown.flatMap((check) =>
		linesOf(check, width, context).map((line, index) =>
			index === 0
				? `${INDENT}${markOf(check, context)} ${palette.strong(
						padEnd(check.name, named),
					)}${" ".repeat(GAP)}${line}`
				: " ".repeat(lead) + line,
		),
	)
	let verdict = renderVerdict(checked, context)

	return options.quiet
		? [...rows, verdict].join("\n")
		: ["", ...rows, "", verdict, ""].join("\n")
}

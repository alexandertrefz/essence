import type { common, parser } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import { countOf } from "../helpers/describe"
import { parameterInternalName } from "../helpers/names"
import { closestMatch } from "../helpers/suggest"
import { suggestionData } from "./spelling"

// The `@param` lines of a documentation comment: whether each documents the
// Parameter at its position under its name, and what a Hover shows for each.

// Warns where a `@param` line does not name the Parameter at its position by
// its label, or `_`. Position tells one `_` from another. A block above an
// `overload` keyword instead accepts any name one of its entries takes.

export function reportDocumentationParameters(
	documentation: common.Documentation | null | undefined,
	signatures: Array<Array<parser.ParameterNode>>,
	diagnostics: Diagnostics,
): void {
	let tags = documentation?.parameters ?? []

	// No tag Position to point at, as in a block without `@param` or a
	// resolved signature's Documentation.
	if (!tags.some((tag) => tag.tag !== undefined)) {
		return
	}

	if (signatures.length === 1) {
		reportPositionalDocumentation(tags, signatures[0]!, diagnostics)

		return
	}

	reportUnknownDocumentationNames(tags, signatures, diagnostics)
}

// How closely `@param` lines are held to the signature. `"strict"` wants one
// line per Parameter, in order, named as the signature writes it.
// `"lenient"` also accepts a run that stops early, and an internal name where
// there is a label. A block without `@param` is left alone in both.
type DocumentationStrictness = "lenient" | "strict"

export const documentationStrictness: DocumentationStrictness = "strict"
// A Parameter's label and the name its body reads it under. A positional
// Parameter has no label, and a Pattern Parameter no single internal name.

export type DocumentedParameter = {
	label: string | null
	internalName: string | null
}

type DocumentationParameterProblem =
	// A line past the end of the Parameter list.
	| { kind: "unknown"; index: number }
	// A line naming something other than the Parameter at its position.
	| { kind: "misnamed"; index: number }
	// A Parameter no line reached. Strict only.
	| { kind: "undocumented"; index: number }
// The rule as a pure function, so both strictnesses can be tested alone.

export function documentationParameterProblems(
	tags: Array<string>,
	parameters: Array<DocumentedParameter>,
	strictness: DocumentationStrictness = documentationStrictness,
): Array<DocumentationParameterProblem> {
	let problems: Array<DocumentationParameterProblem> = []

	for (let [index, tag] of tags.entries()) {
		let parameter = parameters[index]

		if (parameter === undefined) {
			problems.push({ kind: "unknown", index })
		} else if (!namesParameter(tag, parameter, strictness)) {
			problems.push({ kind: "misnamed", index })
		}
	}

	if (strictness === "strict") {
		for (let index = tags.length; index < parameters.length; index += 1) {
			problems.push({ kind: "undocumented", index })
		}
	}

	return problems
}

function namesParameter(
	tag: string,
	parameter: DocumentedParameter,
	strictness: DocumentationStrictness,
): boolean {
	if (tag === writtenParameterName(parameter)) {
		return true
	}

	return (
		strictness === "lenient" &&
		parameter.internalName !== null &&
		tag === parameter.internalName
	)
}

// What the signature and its `@param` write for a Parameter: the label, or
// `_`.
function writtenParameterName(parameter: DocumentedParameter): string {
	return parameter.label ?? "_"
}

// What a reader is shown in place of `_`: the internal name.
function displayParameterName(parameter: DocumentedParameter): string {
	return parameter.label ?? parameter.internalName ?? "_"
}

function documentedParameter(
	parameter: parser.ParameterNode,
): DocumentedParameter {
	return {
		label: parameter.externalName?.content ?? null,
		internalName: parameterInternalName(parameter)?.content ?? null,
	}
}

const positionalRule =
	"A '@param' line documents the Parameter at its own position — the first line the first Parameter — and names it the way the signature does: its label, or '_' where it carries none."

// The line a Quick Fix would write, only for the first Parameter the run
// falls short of, since a later line would leave a gap. Spread as
// `suggestionData` is.
function documentationLineData(
	tags: Array<common.DocumentationParameter>,
	parameter: string,
	index: number,
): { data?: common.DiagnosticData } {
	let last = tags[tags.length - 1]?.tag

	if (index !== tags.length || last === undefined) {
		return {}
	}

	return {
		data: { kind: "documentation-line", parameter, after: last.position },
	}
}

function reportPositionalDocumentation(
	tags: Array<common.DocumentationParameter>,
	signature: Array<parser.ParameterNode>,
	diagnostics: Diagnostics,
): void {
	let parameters = signature.map(documentedParameter)
	let written = parameters.map(writtenParameterName)
	let problems = documentationParameterProblems(
		tags.map((tag) => tag.name),
		parameters,
	)
	let order =
		parameters.length === 0
			? []
			: [`The Parameters are '${written.join("', '")}', in that order.`]

	for (let problem of problems) {
		if (problem.kind === "undocumented") {
			let parameter = signature[problem.index]!
			// Where the name is already on another Parameter's line, both
			// reports describe one missing line. The Note says which to fix first.
			let alreadyWritten = tags.findIndex(
				(tag) => tag.name === written[problem.index],
			)

			diagnostics.reportWarning(
				"This Parameter has no '@param' line",
				parameter.position,
				{
					code: "undocumented-parameter",
					...documentationLineData(
						tags,
						written[problem.index]!,
						problem.index,
					),
					labels: [
						primary(
							parameter.position,
							`Parameter ${problem.index + 1} is undocumented`,
						),
					],
					notes:
						alreadyWritten === -1
							? [positionalRule]
							: [
									positionalRule,
									`'${written[problem.index]}' is already written on line ${alreadyWritten + 1} of the run, where it documents Parameter ${alreadyWritten + 1} — put that line right first, and the run reads in Parameter order.`,
								],
					helps: [
						`Write '@param ${written[problem.index]} — …' as line ${problem.index + 1} of the run.`,
					],
				},
			)

			continue
		}

		let tag = tags[problem.index]

		// A tag without a Position is skipped.
		if (tag?.tag === undefined) {
			continue
		}

		if (problem.kind === "unknown") {
			diagnostics.reportWarning(
				"This '@param' names a Parameter that does not exist",
				tag.tag.position,
				{
					code: "unknown-documentation-parameter",
					labels: [
						primary(
							tag.tag.position,
							parameters.length === 0
								? "what this documents takes no Parameters"
								: `there is no Parameter ${problem.index + 1}`,
						),
					],
					notes:
						parameters.length === 0
							? [
									"A '///' block documents whatever is declared below it. A '@param' belongs above something that takes Parameters — a Function, a Method, or a Declaration holding a Function literal.",
								]
							: [positionalRule, ...order],
					helps: [
						parameters.length === 0
							? "Remove the tag — there is no Parameter for it to describe."
							: `Remove the tag — this signature takes ${countOf(parameters.length, "Parameter")}.`,
					],
				},
			)

			continue
		}

		let parameter = parameters[problem.index]!
		let elsewhere = written.indexOf(tag.name)
		let notes = [positionalRule, ...order]

		// Usually a line was left out, so the lines run one Parameter late.
		if (elsewhere !== -1 && elsewhere !== problem.index) {
			notes.push(
				`'${tag.name}' is Parameter ${elsewhere + 1}, so a line for each Parameter before it belongs above this one.`,
			)
		}

		diagnostics.reportWarning(
			"This '@param' does not name the Parameter at its position",
			tag.tag.position,
			{
				code: "misnamed-documentation-parameter",
				// The fix writes the name a tag uses: the label, or `_`.
				...suggestionData(written[problem.index]!),
				labels: [
					primary(
						tag.tag.position,
						`Parameter ${problem.index + 1} is '${displayParameterName(parameter)}'`,
					),
				],
				notes,
				helps: [
					parameter.label === null
						? `Write '@param _' — Parameter ${problem.index + 1} carries no label.`
						: `Write '@param ${parameter.label}'.`,
				],
			},
		)
	}
}

// A `///` block above an `overload` keyword, where position says nothing. A
// name some entry takes is accepted.
function reportUnknownDocumentationNames(
	tags: Array<common.DocumentationParameter>,
	signatures: Array<Array<parser.ParameterNode>>,
	diagnostics: Diagnostics,
): void {
	let names: Array<string> = []

	for (let signature of signatures) {
		for (let parameter of signature) {
			let parameterNames = documentedParameter(parameter)

			for (let name of [
				parameterNames.label,
				parameterNames.internalName,
			]) {
				if (name !== null && !names.includes(name)) {
					names.push(name)
				}
			}
		}
	}

	for (let tag of tags) {
		if (tag.tag === undefined || names.includes(tag.name)) {
			continue
		}

		let suggestion = closestMatch(tag.name, names)

		diagnostics.reportWarning(
			"This '@param' names a Parameter that does not exist",
			tag.tag.position,
			{
				code: "unknown-documentation-parameter",
				...suggestionData(suggestion),
				labels: [
					primary(
						tag.tag.position,
						names.length === 0
							? "what this documents takes no Parameters"
							: `no Parameter is named '${tag.name}'`,
					),
				],
				notes: [
					names.length === 0
						? "A '///' block documents whatever is declared below it. A '@param' belongs above something that takes Parameters — a Function, a Method, or a Declaration holding a Function literal."
						: "A '@param' above an 'overload' block may name a Parameter of any of its Overloads, under either of the names that Parameter is written with.",
				],
				helps: [
					suggestion !== null
						? `Did you mean '${suggestion}'?`
						: names.length === 0
							? "Remove the tag — there is no Parameter for it to describe."
							: `The Parameters are '${names.join("', '")}'.`,
				],
			},
		)
	}
}

// What documents one Parameter: its own `///` block, else the `@param` line
// at its position.

export function parameterDocumentation(
	parameter: parser.ParameterNode,
	documentation: common.Documentation | null,
	index: number,
): string | undefined {
	if (parameter.documentation !== null) {
		return parameter.documentation.description
	}

	return documentation?.parameters[index]?.text
}

// The Documentation a resolved signature hands out, each `@param` renamed to
// the label or internal name, so Hover shows no bare `_`. A copy, since the
// formatter compares the parsed Documentation. The tag Positions are dropped.

export function resolvedDocumentation(
	documentation: common.Documentation | null | undefined,
	parameters: Array<parser.ParameterNode>,
): common.Documentation | undefined {
	if (documentation == null) {
		return undefined
	}

	return {
		...documentation,
		parameters: documentation.parameters.map((tag, index) => {
			let parameter = parameters[index]

			return {
				name:
					parameter === undefined
						? tag.name
						: displayParameterName(documentedParameter(parameter)),
				text: tag.text,
			}
		}),
	}
}

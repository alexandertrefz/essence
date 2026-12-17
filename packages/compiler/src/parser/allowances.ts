import type { common, parser } from "@essence-lang/interfaces"

import { containsErrors, Diagnostics, primary } from "../diagnostics/index"
import { configurableWarnings } from "../diagnostics/policy"
import { closestMatch } from "../helpers/suggest"

// A `//! code[, code]: reason` line takes the warnings it names off the
// element that starts next. See "Allowing a warning" in DEVELOPMENT.md.

export const ALLOW_COMMENT = "//!"

// A line the analysis accepted, and what it covers.
type Allowance = {
	codes: Array<{ code: string; position: common.Position }>
	reason: string
	// The line's text after `//!`.
	position: common.Position
	// The element, everything inside it, and the Comments above it.
	covers: common.Position
}

const linePattern = /^([^:]*?)[ \t]*(?::[ \t]*(.*?))?[ \t]*$/
const codePattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

function before(left: common.Cursor, right: common.Cursor): boolean {
	return (
		left.line < right.line ||
		(left.line === right.line && left.column < right.column)
	)
}

function atOrBefore(left: common.Cursor, right: common.Cursor): boolean {
	return !before(right, left)
}

function contains(span: common.Position, cursor: common.Cursor): boolean {
	return atOrBefore(span.start, cursor) && atOrBefore(cursor, span.end)
}

// A span of the Comment's one line, by offsets into its text.
function spanOf(
	comment: parser.AllowTag,
	from: number,
	to: number,
): common.Position {
	let { line, column } = comment.position.start

	return {
		start: { line, column: column + from },
		end: { line, column: column + to },
	}
}

type ReadTag = {
	codes: Array<{ code: string; position: common.Position }>
	reason: string
	position: common.Position
}

function reportNotCodes(
	whole: common.Position,
	diagnostics: Diagnostics,
): void {
	diagnostics.reportError(
		"A '//!' line holds only the warnings it allows",
		whole,
		{
			code: "malformed-allow",
			labels: [primary(whole, "not a list of warning codes")],
			notes: [
				"A '//!' line takes warnings off the element below it, and says nothing else. A note for a reader is a '//' Comment.",
			],
			helps: ["Write '//' for a Comment, or '//! code: reason'."],
		},
	)
}

// The codes and reason a `//!` line writes, or null after reporting what is
// wrong with it.
function readTag(
	tag: parser.AllowTag,
	diagnostics: Diagnostics,
): ReadTag | null {
	let text = tag.text.trimEnd()
	let bodyStart = ALLOW_COMMENT.length

	while (text[bodyStart] === " " || text[bodyStart] === "\t") {
		bodyStart++
	}

	let body = text.slice(bodyStart)
	let whole = spanOf(tag, bodyStart, Math.max(text.length, bodyStart))
	let [, written = "", reason] = linePattern.exec(body)!

	if (written === "") {
		diagnostics.reportError("This '//!' line names no warning", whole, {
			code: "malformed-allow",
			labels: [primary(whole, "a warning's code belongs here")],
			notes: [
				"A '//!' line names the codes it takes off, each a warning's code such as 'unused-name', separated by commas.",
			],
			helps: ["Write '//! code: reason'."],
		})

		return null
	}

	let codes: ReadTag["codes"] = []
	let offset = bodyStart

	for (let part of written.split(",")) {
		let code = part.trim()
		let start = offset + part.indexOf(code)
		let position = spanOf(tag, start, start + code.length)

		offset += part.length + 1

		if (codePattern.test(code)) {
			codes.push({ code, position })

			continue
		}

		// Words with no ':' after them are a note, not a misspelt code.
		if (reason === undefined) {
			reportNotCodes(whole, diagnostics)

			return null
		}

		diagnostics.reportError(
			`'${code}' is not written as a warning's code`,
			position,
			{
				code: "malformed-allow",
				labels: [
					primary(
						position,
						"a code is lowercase words joined by '-'",
					),
				],
				notes: [
					"Codes are separated by commas, as in '//! unused-name, unused-result: …'.",
				],
				helps: ["Write the code as a warning prints it."],
			},
		)

		return null
	}

	if (reason === undefined || reason === "") {
		diagnostics.reportError("This '//!' line gives no reason", whole, {
			code: "malformed-allow",
			labels: [primary(whole, "the reason belongs after a ':'")],
			notes: [
				"A warning is allowed for a reason, and the line keeps it beside the code for the next reader.",
			],
			helps: [`Write '//! ${written}: ' and the reason.`],
		})

		return null
	}

	return { codes, reason, position: whole }
}

// Reports a code no `//!` line can take off. Answers whether it can.
function checkCode(
	entry: { code: string; position: common.Position },
	diagnostics: Diagnostics,
): boolean {
	if (configurableWarnings.includes(entry.code as common.DiagnosticCode)) {
		return true
	}

	let suggestion = closestMatch(entry.code, [...configurableWarnings])

	diagnostics.reportError(
		`'${entry.code}' is not a warning a source can draw`,
		entry.position,
		{
			code: "unallowable-code",
			labels: [primary(entry.position, "no warning by this code")],
			notes: [
				"An Error keeps its level, so only a warning can be allowed.",
			],
			helps:
				suggestion === null
					? ["Write the code of a warning."]
					: [`Did you mean '${suggestion}'?`],
			...(suggestion === null
				? {}
				: { data: { kind: "suggestion" as const, suggestion } }),
		},
	)

	return false
}

function reportCoversNothing(
	tag: parser.AllowTag,
	position: common.Position,
	diagnostics: Diagnostics,
): void {
	diagnostics.reportError("This '//!' line covers nothing", position, {
		code: "misplaced-allow",
		labels: [
			primary(
				position,
				tag.afterCode
					? "code stands before it on its line"
					: "nothing follows it in its block",
			),
		],
		notes: ["A '//!' line covers the element written directly below it."],
		helps: [
			"Write it on a line of its own, directly above what it allows the warning on.",
		],
	})
}

// An element a tag can cover, and the source it spans.
type Candidate = { start: common.Cursor; end: common.Cursor }

const closers = new Set([")", "]", "}"])

function isPosition(value: unknown): value is common.Position {
	let position = value as common.Position | null

	return (
		typeof position === "object" &&
		position !== null &&
		typeof position.start?.line === "number" &&
		typeof position.end?.line === "number"
	)
}

// Every element under the Program's sections. A Node spans its Position. A
// match arm or a Record member has none, so it spans what it holds. Such an
// object counts only as an item of a list or a map. Fields grouped on a Node
// are part of that Node.
function elementsOf(program: parser.Program): Array<Candidate> {
	let elements: Array<Candidate> = []

	let visit = (value: unknown, loose: boolean): Candidate | null => {
		if (value === null || typeof value !== "object") {
			return null
		}

		let record = value as Record<string, unknown>
		let positioned = isPosition(record.position)
		let span: Candidate | null = positioned
			? {
					start: (record.position as common.Position).start,
					end: (record.position as common.Position).end,
				}
			: null
		let isList = Array.isArray(value)
		// A list, or a map such as a Record's `members`, holds elements.
		let holds = isList || (!positioned && !("nodeType" in record))

		for (let [key, member] of Object.entries(record)) {
			if (key === "position") {
				continue
			}

			let inner = visit(member, holds)

			if (positioned || inner === null) {
				continue
			}

			span =
				span === null
					? inner
					: {
							start: before(inner.start, span.start)
								? inner.start
								: span.start,
							end: before(span.end, inner.end)
								? inner.end
								: span.end,
						}
		}

		if (span !== null && !isList && (positioned || loose)) {
			elements.push(span)
		}

		return span
	}

	for (let [key, section] of Object.entries(program)) {
		if (key !== "position" && key !== "allowances") {
			visit(section, false)
		}
	}

	return elements
}

// Each line with what it covers: the outermost element that starts first on
// the line of the next code Token. The span starts at the run of Comments
// holding the line, so it covers a `///` block there too. A closing bracket
// next ends the enclosing block, so such a line covers nothing. The parser
// asks, since the enricher adds to the tree the walk reads.
export function coveredTags(
	program: parser.Program,
	tags: Array<parser.AllowTag>,
): Array<parser.AllowTag> {
	if (tags.length === 0) {
		return tags
	}

	let elements = elementsOf(program)

	return tags.map((tag) => {
		let next = tag.next

		if (tag.afterCode || next === null || closers.has(next.value)) {
			return tag
		}

		let from = next.position.start
		let covered: Candidate | null = null

		for (let element of elements) {
			if (
				element.start.line !== from.line ||
				before(element.start, from)
			) {
				continue
			}

			if (
				covered === null ||
				before(element.start, covered.start) ||
				(!before(covered.start, element.start) &&
					before(covered.end, element.end))
			) {
				covered = element
			}
		}

		if (covered === null) {
			return tag
		}

		return { ...tag, covers: { start: tag.blockStart, end: covered.end } }
	})
}

// The lines read, each mistake in one reported.
function allowancesOf(
	tags: Array<parser.AllowTag>,
	diagnostics: Diagnostics,
): Array<Allowance> {
	let allowances: Array<Allowance> = []

	for (let tag of tags) {
		let read = readTag(tag, diagnostics)

		if (read === null) {
			continue
		}

		if (tag.covers === null) {
			reportCoversNothing(tag, read.position, diagnostics)

			continue
		}

		let codes = read.codes.filter((entry) => checkCode(entry, diagnostics))

		if (codes.length > 0) {
			allowances.push({
				codes,
				reason: read.reason,
				position: read.position,
				covers: tag.covers,
			})
		}
	}

	return allowances
}

// The Diagnostics with every warning a `//!` line covers taken off, each line
// written wrong reported, and an `unused-allow` for each code that took
// nothing. Some warnings wait until a Program has no Errors, so a line is
// judged only then. A line inside the `tests` section is not judged when the
// tests were not analysed.
export function withAllowances(
	program: parser.Program,
	reported: Array<common.Diagnostic>,
	testsAnalysed: boolean,
): Array<common.Diagnostic> {
	let tags = program.allowTags ?? []

	if (tags.length === 0) {
		return reported
	}

	// Read here rather than by the parser, so a line written wrong never stops
	// the formatter.
	let problems = new Diagnostics()
	let allowances = allowancesOf(tags, problems)
	let diagnostics = [...reported, ...problems.reported]

	let used = new Set<string>()
	let key = (index: number, code: string) => `${index} ${code}`

	// The innermost line that names the code takes the warning off. Covered
	// spans nest, so it is the one starting last.
	let kept = diagnostics.filter((diagnostic) => {
		if (diagnostic.severity !== "warning" || diagnostic.position === null) {
			return true
		}

		let start = diagnostic.position.start
		let taker: number | null = null

		for (let [index, allowance] of allowances.entries()) {
			if (
				contains(allowance.covers, start) &&
				allowance.codes.some(
					(entry) => entry.code === diagnostic.code,
				) &&
				(taker === null ||
					atOrBefore(
						allowances[taker]!.covers.start,
						allowance.covers.start,
					))
			) {
				taker = index
			}
		}

		if (taker === null) {
			return true
		}

		used.add(key(taker, diagnostic.code))

		return false
	})

	if (containsErrors(diagnostics)) {
		return kept
	}

	let tests = program.tests?.position ?? null

	for (let [index, allowance] of allowances.entries()) {
		if (
			!testsAnalysed &&
			tests !== null &&
			contains(tests, allowance.position.start)
		) {
			continue
		}

		for (let entry of allowance.codes) {
			if (used.has(key(index, entry.code))) {
				continue
			}

			kept.push({
				severity: "warning",
				code: "unused-allow",
				message: `This '//!' line takes no '${entry.code}' off`,
				position: entry.position,
				labels: [
					primary(
						entry.position,
						"no such warning in what it covers",
					),
				],
				notes: [
					"A code that allows nothing would hide the warning if it came back elsewhere in what the line covers.",
				],
				helps: ["Remove the code, or the whole line."],
			})
		}
	}

	return kept
}

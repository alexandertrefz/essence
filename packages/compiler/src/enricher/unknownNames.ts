import type { common, parser } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import { displayChoiceName } from "../helpers/describe"
import {
	compoundAssignmentHelps,
	foreignOperatorAccount,
	foreignOperatorIn,
	foreignWord,
	type ForeignWord,
	semicolonAccount,
} from "../helpers/foreign"
import { isCapabilityName } from "./capabilities"
import { type Enrichment } from "./enrichment"
import { printedName } from "./printed"
import { findCaseTypesInScope, memberSpelling } from "./resolvers"

// What an undeclared name is told where it looks like something else. That may
// be another language's word or String, a Case without its `#`, or an operator.

// Reports an undeclared name as another language's habit, or as a Case
// without its `#`, before `unknown-name`, and answers whether it reported.
// Asked only of a name nothing declares, so a Program may declare `print`.
export function reportForeignName(
	node: parser.IdentifierNode,
	enrichment: Enrichment,
	context: NameContext,
): boolean {
	let name = node.content

	// The word table goes first, for `println!`, which the postfix rule would
	// otherwise take apart.
	if (reportForeignWord(node, foreignWord(name), enrichment.diagnostics)) {
		return true
	}

	if (isCapabilityName(name)) {
		reportUnimportedCapability(node, enrichment.diagnostics)

		return true
	}

	if (name === printedName) {
		enrichment.diagnostics.reportError(
			`'${name}' is not declared`,
			node.position,
			{
				code: "unknown-name",
				labels: [
					primary(node.position, "no such Variable or Constant"),
				],
				notes: [
					"'printed' is what a test has printed so far, and only a test's body reads it.",
				],
			},
		)

		return true
	}

	// The rest of a String in the other quotes, already reported on this
	// line. See `reportForeignString`.
	if (
		enrichment.diagnostics.reportedOnLine(
			"foreign-syntax",
			node.position.start.line,
			foreignStringMessage,
		)
	) {
		return true
	}

	if (name.startsWith("'") || name.startsWith("`")) {
		reportForeignString(node, name, enrichment.diagnostics)

		return true
	}

	// A `;` ends no name, so it arrives inside the name before it. Only the
	// `;` is reported; the name is the reader's own.
	if (name.endsWith(";")) {
		let semicolon = {
			start: {
				line: node.position.end.line,
				column: node.position.end.column - 1,
			},
			end: node.position.end,
		}

		enrichment.diagnostics.reportError(
			semicolonAccount.message,
			semicolon,
			{
				code: semicolonAccount.code,
				labels: [primary(semicolon, semicolonAccount.label)],
				notes: [...semicolonAccount.notes],
				helps: [...semicolonAccount.helps],
				data: {
					kind: "essence-spelling",
					position: semicolon,
					spelling: "",
				},
			},
		)

		return true
	}

	// `user!` and `user?` arrive as one name each. They are answered before
	// the operator table, which would read the `!` as a negation.
	if (name.length > 1 && (name.endsWith("!") || name.endsWith("?"))) {
		let value = name.slice(0, -1)
		// The `map` clause is offered only where a member is read, as in
		// `user?.name`, whose Help writes `map(.name)`.
		let reached = context.readMember ?? null

		enrichment.diagnostics.reportError(
			`Essence has no '${name.slice(-1)}' after a value`,
			node.position,
			{
				code: "foreign-syntax",
				labels: [primary(node.position, "this is read as one name")],
				notes: [
					"A value that may be missing is an Optional, which is taken apart rather than reached into or asserted away.",
				],
				helps: [
					reached === null
						? `Write '${value}::value(defaultingTo d)' for the value or a fallback.`
						: `Write '${value}::map(.${reached})' to reach through one, and '${value}::value(defaultingTo d)' for the value or a fallback.`,
					"Or take it apart with a 'match', which is the only way to the value itself.",
				],
			},
		)

		return true
	}

	let operator = foreignOperatorIn(name)

	if (operator !== null) {
		// `count++` is one Identifier, so the Help can write the reassignment
		// out. The parser answers `count += 1`, which the `=` splits.
		let counted =
			name.endsWith(operator) && name.length > operator.length
				? compoundAssignmentHelps(
						operator,
						name.slice(0, -operator.length),
						null,
					)
				: null

		// `!ready` is one Identifier, so the Help can name the operand. The
		// parser refuses an infix operator.
		reportOperatorNotSupported(
			operator,
			node.position,
			enrichment.diagnostics,
			counted !== null
				? [...counted]
				: operator === "!" && name.startsWith("!") && name.length > 1
					? [`Write '${name.slice(1)}::negate()'.`]
					: [],
		)

		return true
	}

	return reportBareCaseName(node, enrichment, context)
}

// Shared by the report and the rule that silences the rest of its line.
const foreignStringMessage = "A String is written in double quotes"
// `'hi'` and `` `hi` `` are one Identifier each, so the Help can respell the
// String. A `{` ends a name, so `` `Hello ${name}` `` arrives in pieces. It is
// reported once, at its opening quote, and only a whole String gets a fix.
function reportForeignString(
	node: parser.IdentifierNode,
	name: string,
	diagnostics: Diagnostics,
): void {
	let quote = name[0] as string
	let closed = name.length >= 2 && name.endsWith(quote)

	diagnostics.reportError(foreignStringMessage, node.position, {
		code: "foreign-syntax",
		labels: [
			primary(node.position, "this is read as a name, not a String"),
		],
		notes: [
			"Double quotes are the only String Literal, and every one of them interpolates: '\"Hello, {name}\"'.",
			...(closed
				? []
				: [
						"A hole carries no '$' — a '$' written in a String is a '$' the String prints.",
					]),
		],
		helps: closed
			? [`Write '"${name.slice(1, -1)}"'.`]
			: [
					`Write the whole String in double quotes, each hole in braces: '"Hello, {name}"'.`,
				],
		...(closed
			? {
					data: {
						kind: "essence-spelling" as const,
						position: node.position,
						spelling: `"${name.slice(1, -1)}"`,
					},
				}
			: {}),
	})
}

// `terminal::print(…)` in a Module that never named the terminal. A
// capability is only in scope where the import block names it.
function reportUnimportedCapability(
	node: parser.IdentifierNode,
	diagnostics: Diagnostics,
): void {
	diagnostics.reportError(
		`'${node.content}' is not declared`,
		node.position,
		{
			code: "unknown-name",
			labels: [primary(node.position, "no such Variable or Constant")],
			notes: [
				`'${node.content}' is a capability the host hands in, and a Module reaches one only by naming it.`,
			],
			helps: [
				`Name it in the import block: 'from host { ${node.content} }'.`,
			],
			data: { kind: "capability", name: node.content },
		},
	)
}

// One word of another language, answered where it stands. Answers whether
// it reported.
function reportForeignWord(
	node: parser.IdentifierNode,
	word: ForeignWord | null,
	diagnostics: Diagnostics,
): boolean {
	if (word === null) {
		return false
	}

	diagnostics.reportError(
		`'${node.content}' names nothing in Essence`,
		node.position,
		{
			code: "foreign-syntax",
			labels: [primary(node.position, "no such Variable or Constant")],
			notes: [word.note],
			helps: [...word.helps],
			...(word.spelling === null
				? {}
				: {
						data: {
							kind: "essence-spelling" as const,
							position: node.position,
							spelling: word.spelling,
						},
					}),
		},
	)

	return true
}

// `constant light: Light = Red`: a Case without its `#`, reported as an
// undeclared name whose Notes name every Choice declaring the Case. Nothing
// is said for an applied name whose Cases take no payload, or where a
// `foreign-syntax` report stands on the line. The fix is withheld for an
// unapplied name whose Cases all need a payload.
function reportBareCaseName(
	node: parser.IdentifierNode,
	enrichment: Enrichment,
	context: NameContext,
): boolean {
	let applied = context.applied === true

	let declaring = findCaseTypesInScope(enrichment.scope).filter(
		(candidate) => candidate.name === node.content,
	)

	if (
		declaring.length === 0 ||
		enrichment.diagnostics.reportedOnLine(
			"foreign-syntax",
			node.position.start.line,
		)
	) {
		return false
	}

	let carriesPayload = declaring.map(
		(candidate) => Object.keys(candidate.members).length > 0,
	)

	if (applied && carriesPayload.every((carries) => !carries)) {
		return false
	}

	let payloadWanted = !applied && carriesPayload.every((carries) => carries)

	let choiceNames = [
		...new Set(
			declaring.map((candidate) => displayChoiceName(candidate.choice)),
		),
	]

	// A Record Literal's shorthand member is spelled out, since `{ #Red }` is
	// no Record Literal.
	let written = memberSpelling(
		node.content,
		`#${node.content}${payloadWanted ? "(…)" : ""}`,
		context,
	)

	enrichment.diagnostics.reportError(
		`'${node.content}' is not declared`,
		node.position,
		{
			code: "unknown-name",
			labels: [primary(node.position, "no such Variable or Constant")],
			notes: [
				...choiceNames.map(
					(choiceName) =>
						`'${choiceName}' declares a Case '#${node.content}'.`,
				),
				"A Case is written with a '#' in front of it, which is what tells one from a name.",
			],
			helps: [
				payloadWanted
					? `Write '${written}' — the Case carries a payload.`
					: `Write '${written}'.`,
			],
			...(payloadWanted
				? {}
				: {
						data: {
							kind: "essence-spelling" as const,
							position: node.position,
							spelling: written,
						},
					}),
		},
	)

	return true
}

// Reported here or thrown by the parser, depending on how the operator lexes.
// Both read their words from `foreignOperatorAccount`.

export function reportOperatorNotSupported(
	operator: string,
	position: common.Position,
	diagnostics: Diagnostics,
	// Helps naming a prefix operator's operand, which replace the table's
	// Help with its placeholder.
	leadingHelps: Array<string> = [],
): void {
	let account = foreignOperatorAccount(operator, leadingHelps)

	if (account === null) {
		return
	}

	diagnostics.reportError(account.message, position, {
		code: account.code,
		labels: [primary(position, account.label)],
		notes: account.notes,
		helps: account.helps,
	})
}

// What the position a name stands in knows about it. None of it changes a
// lookup; it informs what an undeclared name is told.
export type NameContext = {
	// Written as a Record Literal's shorthand member, `{ x }`.
	shorthandMember?: boolean
	// Written with Arguments, as `Error("x")` is. See `reportBareCaseName`.
	applied?: boolean
	// The member read off it, the `name` of `user?.name`.
	readMember?: string | null
	// The whole of a String's hole, as in `"use { and } carefully"`, where the
	// reader likely meant to print the braces.
	inStringHole?: boolean
}

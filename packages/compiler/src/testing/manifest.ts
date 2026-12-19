import type { common } from "@essence-lang/interfaces"

import { derivedPrintableNamespaceName } from "../helpers/conformance"
import {
	evaluatePrimitive,
	integerLiteral,
	type Literal,
	rationalLiteral,
} from "../helpers/literalPrimitives"
import { relativeIdentityKey, testIdentityKey } from "./identity"

// What can be said of a test without running it. The simplifier puts the entries into
// the bundle, and `essence test --list` reads them off the typed Program.

type Entry = common.typedSimple.TestManifestEntry

// The entries of one test: one for each row of a table, and one otherwise.
export function manifestEntriesOf(node: common.typed.TestNode): Array<Entry> {
	let rows = node.table === null ? [null] : [...node.table.rows.keys()]

	return rows.map((row) => ({
		id: testIdentityKey(node.identity, row),
		key: relativeIdentityKey(node.identity, row),
		row,
		name: node.identity.name,
		interpolated: node.name.nodeType === "InterpolatedStringValue",
		suitePath: node.identity.suitePath,
		tags: node.tags,
		focused: node.focused !== null,
		skipped: node.skipped === null ? null : node.skipped.reason,
		benchmark: node.form === "benchmark",
		cases: node.cases,
		position: node.position,
		keywordPosition: node.keywordPosition,
	}))
}

// #region The names

// A name as a run shows it, piece by piece. What only the running program knows is a
// hole: the text of a number, or any text.
export type NamePiece = string | { hole: "number" | "text" }

export type ListedTest = Entry & {
	// Null for a name without holes, which is the entry's own.
	pieces: Array<NamePiece> | null
}

export type ListedModule = {
	// As the bundle registers it, so null where the Program is no Module.
	module: string | null
	tests: Array<ListedTest>
}

// The tests of one Module, in the order its bundle registers them.
export function listTests(program: common.typed.Program): ListedModule {
	let listed: ListedModule = { module: null, tests: [] }

	if (program.tests !== null) {
		let known: Known = new Map()

		for (let node of program.implementation.nodes) {
			declare(node, known)
		}

		listAmong(program.tests.nodes, known, listed)
	}

	return listed
}

function listAmong(
	nodes: Array<common.typed.TestsNode>,
	around: Known,
	listed: ListedModule,
): void {
	// Every suite is a Scope, and what it declares stays in it.
	let known = new Map(around)

	for (let node of nodes) {
		if (node.nodeType === "Suite") {
			listAmong(node.nodes, known, listed)
		} else if (node.nodeType === "Test") {
			listed.module = node.identity.modulePath

			for (let entry of manifestEntriesOf(node)) {
				listed.tests.push({
					...entry,
					pieces: piecesOf(node, entry.row, known),
				})
			}
		} else {
			declare(node, known)
		}
	}
}

function piecesOf(
	{ name, table }: common.typed.TestNode,
	row: number | null,
	around: Known,
): Array<NamePiece> | null {
	if (name.nodeType === "StringValue") {
		return null
	}

	let known = new Map(around)

	if (table !== null && row !== null) {
		known.set(table.binding, valueOf(table.rows[row]!, around))

		for (let binding of table.bindings) {
			declare(binding, known)
		}
	}

	let pieces: Array<NamePiece> = []

	for (let segment of name.segments) {
		let piece =
			segment.kind === "text" ? segment.value : filled(segment, known)
		let last = pieces.at(-1)

		if (typeof piece === "string" && typeof last === "string") {
			pieces[pieces.length - 1] = last + piece
		} else if (piece !== "") {
			pieces.push(piece)
		}
	}

	return pieces
}

// #endregion

// #region The values

// A value that the source writes out. Anything else is unknown, so a name is never
// filled with a guess.
type Value =
	| { kind: "literal"; literal: Literal }
	| { kind: "case"; name: string }
	| { kind: "record"; members: Map<string, Value | null> }

// What each name in scope holds, or null where only the running program knows.
type Known = Map<string, Value | null>

function declare(node: common.typed.ImplementationNode, known: Known): void {
	if (node.nodeType === "ConstantDeclarationStatement") {
		known.set(node.name.content, valueOf(node.value, known))
	} else if (
		"name" in node &&
		typeof node.name === "object" &&
		node.name !== null &&
		"content" in node.name
	) {
		// A Variable can change, and it may shadow a Constant that is known.
		known.set(node.name.content, null)
	}
}

function valueOf(
	node: common.typed.ExpressionNode,
	known: Known,
): Value | null {
	switch (node.nodeType) {
		case "StringValue":
			return literal({ kind: "String", value: node.value })
		case "BooleanValue":
			return literal({ kind: "Boolean", value: node.value })
		case "IntegerValue":
			return literal(integerLiteral(node.value))
		case "RationalValue":
			return literal(rationalLiteral(node.numerator, node.denominator))
		case "CaseValue":
			return node.value === null
				? { kind: "case", name: node.caseName.content }
				: null
		case "RecordValue":
			return {
				kind: "record",
				members: new Map(
					Object.entries(node.members).map(([name, member]) => [
						name,
						valueOf(member, known),
					]),
				),
			}
		case "Identifier":
			return known.get(node.content) ?? null
		case "Lookup": {
			let base = valueOf(node.base, known)

			return base?.kind === "record"
				? (base.members.get(node.member.content) ?? null)
				: null
		}
		default:
			return null
	}
}

function literal(literal: Literal | null): Value | null {
	return literal === null ? null : { kind: "literal", literal }
}

// #endregion

// #region The holes

// The Namespaces of the standard library whose `toString` is carried out here.
const PRINTING = new Set(["Integer", "Rational", "String", "Boolean"])

function filled(
	{
		conformance,
		expression,
	}: Extract<common.typed.InterpolationSegmentNode, { kind: "expression" }>,
	known: Known,
): NamePiece {
	let { source } = conformance
	let namespace = source.kind === "namespace" ? source.name : null
	let value = valueOf(expression, known)

	if (namespace !== null && PRINTING.has(namespace)) {
		let answer =
			value?.kind === "literal"
				? evaluatePrimitive(namespace, "toString", [value.literal])
				: null

		return answer?.kind === "String"
			? answer.value
			: {
					hole:
						namespace === "Integer" || namespace === "Rational"
							? "number"
							: "text",
				}
	}

	// A Choice without payloads prints as its Case, unless it says otherwise itself.
	return namespace === derivedPrintableNamespaceName && value?.kind === "case"
		? value.name
		: { hole: "text" }
}

// The characters of a number as its plain `toString` writes it.
const NUMBER = /^[-0-9/]$/

// Whether a run could fill the holes so that the text is a part of the name. It may
// say yes where none can, and never no where one can.
export function mayContain(pieces: Array<NamePiece>, text: string): boolean {
	let steps = pieces.flatMap(
		(piece): Array<NamePiece> =>
			typeof piece === "string" ? piece.split("") : [piece],
	)
	// The steps that the next character may stand at. A hole may stay empty, so what
	// follows it counts too, up to the end of the name.
	let openFrom = (first: number): Array<number> => {
		let last = first

		while (last < steps.length && typeof steps[last] !== "string") {
			last += 1
		}

		return Array.from({ length: last - first + 1 }, (_, at) => first + at)
	}
	let places = new Set(steps.keys())

	for (let character of text.split("")) {
		places = new Set(
			[...places].flatMap((place) => {
				let step = steps[place]

				if (step === undefined) {
					return []
				}

				if (typeof step === "string") {
					return step === character ? openFrom(place + 1) : []
				}

				return step.hole === "text" || NUMBER.test(character)
					? openFrom(place)
					: []
			}),
		)
	}

	return places.size > 0
}

// #endregion

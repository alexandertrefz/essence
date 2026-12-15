import type { common, parser } from "@essence-lang/interfaces"

// A refusal of text written in another language's habit. It is coded, so it
// survives speculation. See "Refusals of the text" in DEVELOPMENT.md.
export type ForeignRefusal = {
	code: common.DiagnosticCode
	message: string
	label: string
	position: common.Position
	notes: Array<string>
	helps: Array<string>
	data?: common.DiagnosticData
}

// The value before the brackets spelled back, where it is a name or a path
// of names such as `box.items`. Null otherwise, and the Help then writes a
// schematic name.
export function writtenReceiver(node: parser.ExpressionNode): string | null {
	switch (node.nodeType) {
		case "Identifier":
			return node.content
		case "Self":
			return "@"
		case "Lookup": {
			let base = writtenReceiver(node.base)

			return base === null ? null : `${base}.${node.member.content}`
		}
		default:
			return null
	}
}

// `primes[0]`: reading an item by its position in brackets, a habit that is a
// shape rather than a lexeme. Which Method reads an item depends on a Type the
// Parser does not know, so there is no `essence-spelling`.
export function indexRefusal(
	receiver: string | null,
	key: { text: string; keyed: boolean } | null,
	position: common.Position,
): ForeignRefusal {
	// Not `value`, since `'value::value(at 0)'` reads like a rule rather
	// than a name to substitute.
	let written = receiver ?? "collection"
	let subject =
		receiver === null ? "the value it stands behind" : `'${receiver}'`
	// A written String key means a Dictionary, since a List and a String
	// are read by Integer position. The position Methods never get the key.
	let keyed = key?.keyed === true
	let at = keyed ? "0" : (key?.text ?? "0")

	return {
		code: "foreign-syntax",
		message: "A value is not indexed with brackets",
		label: "nothing reads a value with brackets",
		position,
		notes: [
			`Nothing carries an Expression on into brackets: what stands here is ${subject} and then a List of its own — two Statements, and a reading of an item in neither.`,
			"A position or a key can always name nothing, so each of these answers an Optional — and each takes a 'defaultingTo:' entry that answers a value in its place.",
		],
		helps: keyed
			? [
					`Write '${written}::value(at ${key?.text})' for a Dictionary, which is the collection a String keys.`,
					`A List and a String are read by position instead: '${written}::item(at 0)' and '${written}::character(at 0)'.`,
				]
			: [
					`Write '${written}::item(at ${at})' for a List, and '${written}::character(at ${at})' for a String.`,
					`Write '${written}::value(at ${at})' for a Dictionary, whose keys are values of its own key Type rather than positions.`,
					`'item(fromEnd 0)' reads the last item, and 'firstItem()' and 'lastItem()' name the two ends of a List.`,
				],
	}
}

// `primes[0] = 5`: writing into a collection by position. Nothing changes a
// collection in place, so each Help reassigns the name from a Method's new
// collection. There is no `essence-spelling`, as for `indexRefusal`.
export function indexWriteRefusal(
	receiver: string | null,
	key: { text: string; keyed: boolean } | null,
	value: string | null,
	position: common.Position,
): ForeignRefusal {
	let written = receiver ?? "collection"
	let keyed = key?.keyed === true
	let at = key?.text ?? "0"
	let put = value ?? "…"

	return {
		code: "foreign-syntax",
		message: "A value is not written into with brackets",
		label: "nothing writes into a value with brackets",
		position,
		notes: [
			`Nothing changes a collection in place: a Method that changes one answers a NEW collection, which is why '${written}' is written again.`,
			`A name written again is a 'variable' — a 'constant' is bound once.`,
		],
		helps: keyed
			? [
					`Write '${written} = ${written}::set(${at}, to ${put})' for a Dictionary, which is the collection a String keys.`,
					`Or '${written} = [${written} with ${at} = ${put}]', which is the same Dictionary spelled as a Literal.`,
				]
			: [
					`Write '${written} = ${written}::replace(${put}, at ${at})' for a List.`,
					`Write '${written} = ${written}::set(${at}, to ${put})' for a Dictionary, whose keys are values of its own key Type rather than positions.`,
				],
	}
}

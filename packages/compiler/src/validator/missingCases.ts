import type { common } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import {
	declaredSpelling,
	describeType,
	type Spelling,
	spellCaseChoice,
	spellMatcher,
	spellType,
	withArticle,
} from "../helpers/describe"
import { eraseRefinements } from "../helpers/eraseRefinements"
import { matchesType } from "../types/algebra"
import { flattenUnionMembers } from "../types/walks"
import { isUnconditionalHandler } from "./handlerTests"
import type { Coverage, Witness } from "./patternCoverage"
import { crossingApplication } from "./runtimeOverlap"

// One Diagnostic for every unhandled member, which share a cause and a fix.
// One Matcher answers for every application of a Case. Each is spelled as the
// reader writes it, against the Union's members. A member the reader can name
// no Matcher for is left to a `case _`. A member whose application another
// application's Matcher already crosses into is spelled as that application,
// where the reader can name it.
export function reportMissingCases(
	node: common.typed.MatchNode,
	memberTypes: Array<common.Type>,
	unhandledTypes: Array<common.Type>,
	spell: Spelling,
	bound: Spelling,
	diagnostics: Diagnostics,
): void {
	let applied = unhandledTypes.map((type) => {
		let crossed = crossedApplication(node, memberTypes, type)

		return crossed === null ? null : namedApplication(crossed, bound)
	})
	let spelled = unhandledTypes.map(
		(type, index) =>
			applied[index] ?? spellMatcher(type, spell, memberTypes),
	)
	let written = [...new Set(spelled.filter((matcher) => matcher !== null))]
	let unnamed = spelled.includes(null)
	// The Note lists the members as the Union writes them, refinements kept.
	let described = [
		...new Set(
			unhandledTypes.map((type, index) =>
				type.kind === "Case" && applied[index] === null
					? (spelled[index] ?? spellMatcher(type, declaredSpelling))
					: spellType(type, spell),
			),
		),
	]
	let cases = written.map((matcher) => `'case ${matcher}'`).join(", ")

	diagnostics.reportError(
		`This Match Expression does not handle every Case`,
		node.position,
		{
			code: "missing-case",
			labels: [
				primary(
					node.value.position,
					`this is ${withArticle(describeType(node.value.type))}`,
				),
			],
			notes: [
				`Unhandled: ${described.map((description) => `'${description}'`).join(", ")}.`,
			],
			helps: [
				!unnamed
					? `Add ${cases}, or a 'case _' that covers the rest.`
					: written.length === 0
						? "Add a 'case _' for the Cases this file has no name for."
						: `Add ${cases}, and a 'case _' for the Cases this file has no name for.`,
			],
			// The same spellings, for the Quick Fix that writes the Handlers,
			// with `_` where one can not be written.
			data: {
				kind: "missing-case",
				unhandled: unnamed ? [...written, "_"] : written,
			},
		},
	)
}

// The values no Handler of a Match judged on its Pattern trees takes, each
// spelled as the Matcher that would take it. A combination can not be named
// member by member, so one Diagnostic lists them, up to a cap. See "Pattern
// trees" in DEVELOPMENT.md.
export function reportMissingCombinations(
	node: common.typed.MatchNode,
	coverage: Coverage,
	spell: Spelling,
	diagnostics: Diagnostics,
): void {
	let topLevel = node.value.type.kind === "Union"
	let spelled = coverage.missing.map((witness) =>
		spellWitness(witness, spell, topLevel),
	)
	let written = [
		...new Set(
			spelled.filter(
				(matcher): matcher is string =>
					matcher !== null && matcher !== "_",
			),
		),
	]
	// A value only `case _` can take: an unnamed Choice, a value no Pattern
	// names, or the ones past the cap.
	let rest =
		coverage.more ||
		spelled.some((matcher) => matcher === null || matcher === "_")
	let cases = written.map((matcher) => `'case ${matcher}'`).join(", ")
	let listed = written.map((matcher) => `'${matcher}'`)

	diagnostics.reportError(
		`This Match Expression does not handle every Case`,
		node.position,
		{
			code: "missing-case",
			labels: [
				primary(
					node.value.position,
					`this is ${withArticle(describeType(node.value.type))}`,
				),
			],
			notes: [
				listed.length === 0
					? "No Case takes some of its values, and they can not be listed one by one."
					: `Unhandled: ${listed.join(", ")}${rest ? ", and more" : ""}.`,
			],
			helps: [
				written.length === 0
					? "Add a 'case _' that covers the rest."
					: rest
						? `Add ${cases}, and a 'case _' for the rest.`
						: `Add ${cases}, or a 'case _' that covers the rest.`,
			],
			data: {
				kind: "missing-case",
				unhandled: rest ? [...written, "_"] : written,
			},
		},
	)
}

// A Witness as a Matcher. At the top of a Union a part is spelled as its own
// Matcher. Inside a Record or a Case, a part any value fills is left out. Null
// where it needs a Choice the reader binds no name for.
function spellWitness(
	witness: Witness,
	spell: Spelling,
	topLevel: boolean,
): string | null {
	let head = witness.head

	if (head === null) {
		return "_"
	}

	switch (head.kind) {
		case "case": {
			let name = spellMatcher(
				head.type,
				spell,
				siblingsOf(witness.column),
			)
			let payload = spellPayload(witness, head.names, spell)

			return name === null || payload === null ? null : name + payload
		}
		case "record": {
			let members = spellMembers(witness, head.names, spell)

			if (members === null || members.length > 0) {
				return members === null ? null : `{ ${members.join(", ")} }`
			}

			return topLevel ? spellMatcher(head.type, spell) : "_"
		}
		case "value":
			return spellValueKey(head.key)
		case "length":
			return spellList(witness, head.open, spell)
		default:
			return topLevel ? spellMatcher(head.type, spell) : "_"
	}
}

// A List of one count as a List Pattern, each item spelled as a Pattern. An
// open head takes the items between its front and its back with `...`.
function spellList(
	witness: Witness,
	open: boolean,
	spell: Spelling,
): string | null {
	let items: Array<string> = []

	for (let member of witness.members) {
		let item = member.head === null ? "_" : spellNested(member, spell)

		if (item === null) {
			return null
		}

		items.push(item)
	}

	// An open head reads only the columns the open Patterns write. It stands
	// for Lists of at least its count, so the rest of that count is spelled out.
	if (open && witness.head?.kind === "length") {
		let unread = Math.max(0, witness.head.count - items.length)

		items.splice(
			witness.head.front,
			0,
			...Array.from({ length: unread }, () => "_"),
			"...",
		)
	}

	return `[${items.join(", ")}]`
}

// A Case's parentheses: its one value's Pattern where the Case carries one,
// otherwise its payload Record's.
function spellPayload(
	witness: Witness,
	names: Array<string>,
	spell: Spelling,
): string | null {
	let [only] = witness.members
	let onlyHead = only?.head ?? null

	if (
		names.length === 1 &&
		onlyHead !== null &&
		(onlyHead.kind === "case" ||
			onlyHead.kind === "value" ||
			onlyHead.kind === "length")
	) {
		let value = spellNested(only!, spell)

		return value === null ? null : `(${value})`
	}

	let members = spellMembers(witness, names, spell)

	if (members === null) {
		return null
	}

	return members.length === 0 ? "" : `({ ${members.join(", ")} })`
}

// Each member a value does not fill, as a Pattern member.
function spellMembers(
	witness: Witness,
	names: Array<string>,
	spell: Spelling,
): Array<string> | null {
	let spelled: Array<string> = []

	for (let [index, member] of witness.members.entries()) {
		let head = member.head
		let name = names[index]!
		// A member whose Type has several parts names the part it is.
		let several = siblingsOf(member.column).length > 1

		if (head === null || head.kind === "rest") {
			continue
		}

		if (head.kind === "case" || head.kind === "value") {
			let value = spellNested(member, spell)

			if (value === null) {
				return null
			}

			spelled.push(`${name} = ${value}`)
		} else if (head.kind === "length") {
			let list = spellNested(member, spell)

			if (list === null) {
				return null
			}

			spelled.push(`${name} as ${list}`)
		} else if (head.kind === "record") {
			let nested = spellMembers(member, head.names, spell)
			let typed = several
				? `${name}: ${spellType(head.type, spell)}`
				: name

			if (nested === null) {
				return null
			}

			if (nested.length > 0) {
				spelled.push(`${typed} as { ${nested.join(", ")} }`)
			} else if (several) {
				spelled.push(typed)
			}
		} else if (several) {
			spelled.push(`${name}: ${spellType(head.type, spell)}`)
		}
	}

	return spelled
}

// A Case or a value inside another Matcher. A Case is written bare, which its
// place resolves, unless another Choice there has a Case of its name.
function spellNested(witness: Witness, spell: Spelling): string | null {
	let head = witness.head!

	if (head.kind === "value") {
		return spellValueKey(head.key)
	}

	if (head.kind === "length") {
		return spellList(witness, head.open, spell)
	}

	if (head.kind !== "case") {
		return "_"
	}

	let siblings = siblingsOf(witness.column)
	let shared = siblings.some(
		(sibling) =>
			sibling.kind === "Case" &&
			sibling.name === head.type.name &&
			sibling.choice !== head.type.choice,
	)
	let name = shared
		? spellMatcher(head.type, spell, siblings)
		: `#${head.type.name}`
	let payload = spellPayload(witness, head.names, spell)

	return name === null || payload === null ? null : name + payload
}

function siblingsOf(column: common.Type): Array<common.Type> {
	let erased = eraseRefinements(column)

	return erased.kind === "Union" ? flattenUnionMembers(erased) : [erased]
}

// A written value's key is its Type and its spelling.
function spellValueKey(key: string): string {
	return key.slice(key.indexOf(":") + 1)
}

// The Case, where its application has another Case that an unconditional
// Matcher of another application answers for. A Case Matcher for this one
// would leave that crossing unreported, while a Matcher for the application
// reports it as `type-argument-overlap`. See "Runtime overlap" in
// DEVELOPMENT.md.
function crossedApplication(
	node: common.typed.MatchNode,
	memberTypes: Array<common.Type>,
	type: common.Type,
): common.CaseType | null {
	if (type.kind !== "Case" || type.typeArguments === undefined) {
		return null
	}

	let crossed = memberTypes.some((sibling) => {
		if (
			sibling === type ||
			sibling.kind !== "Case" ||
			sibling.choice !== type.choice ||
			!sameApplication(sibling, type)
		) {
			return false
		}

		let answering = node.handlers.find(
			(handler) =>
				isUnconditionalHandler(handler) &&
				matchesType(handler.matcher, sibling),
		)

		return (
			answering !== undefined &&
			crossingApplication(answering.matcher, sibling) !== null
		)
	})

	return crossed ? type : null
}

// A Case's application as the reader writes it, or null where the reader binds
// no name for a Choice or a Type Argument it needs.
function namedApplication(
	type: common.CaseType,
	spell: Spelling,
): string | null {
	let unbound = false
	let tracking: Spelling = (declared, carrier) => {
		let name = spell(declared, carrier)

		unbound ||= name === null

		return name
	}
	let spelled = spellCaseChoice(type, tracking)

	return unbound ? null : spelled
}

function sameApplication(
	first: common.CaseType,
	second: common.CaseType,
): boolean {
	let firstArguments = first.typeArguments ?? []
	let secondArguments = second.typeArguments ?? []

	return (
		firstArguments.length === secondArguments.length &&
		firstArguments.every(
			(argument, index) =>
				matchesType(argument, secondArguments[index]) &&
				matchesType(secondArguments[index], argument),
		)
	)
}

import type { common } from "@essence-lang/interfaces"

import { eraseRefinements } from "../helpers/eraseRefinements"
import { listItemType } from "../helpers/listSteps"
import { matchesType } from "../types/algebra"
import { flattenUnionMembers, typeContainsError } from "../types/walks"
import { acceptsAllAtRuntime, overlapsAtRuntime } from "./runtimeOverlap"

// The coverage of a Match whose Matchers check values below their top, judged
// on the Handlers' Pattern trees. See "Pattern trees" in DEVELOPMENT.md.

type Pattern = common.typed.MatcherPattern

type ListPattern = Extract<Pattern, { kind: "list" }>

// One part of a column's Type that every Pattern takes apart the same way. A
// Case or a Record has a column per member. A written value of a scalar is a
// head of its own, and `rest` is every value of it no Pattern names.
export type Head =
	| { kind: "case"; type: common.CaseType; names: Array<string> }
	| { kind: "record"; type: common.RecordType; names: Array<string> }
	// The Lists of one number of items, or with `open` of that many or more.
	// An open head has a column per item a Pattern names at the front and at
	// the back. See "List heads" in DEVELOPMENT.md.
	| {
			kind: "length"
			type: common.Type
			itemType: common.Type
			count: number
			open: boolean
			front: number
			back: number
	  }
	| { kind: "value"; key: string; type: common.Type }
	| { kind: "rest"; type: common.Type }
	| { kind: "opaque"; type: common.Type }

// A value no Handler takes, as a tree of heads. A null head is any value, and
// `column` is the Type the head was taken from.
export type Witness = {
	head: Head | null
	column: common.Type
	members: Array<Witness>
}

export type Coverage = {
	// At most `WITNESS_CAP` of the values no unguarded Handler takes.
	missing: Array<Witness>
	// Whether there were more, or the search gave up before it knew.
	more: boolean
	// The Handlers no value reaches past the earlier ones, by index.
	unreachable: Array<number>
}

type Row = Array<Pattern>

// How far one search may go before it answers conservatively. The bound is a
// count of steps, so a verdict never depends on the machine.
type Search = { steps: number; exhausted: boolean }

const STEP_BUDGET = 20_000
const WITNESS_CAP = 8
const ANY: Pattern = { kind: "any" }

// Whether a Matcher checks a value below its top. That is a written value, a
// Case or a distinct Record's tag inside a Record or a Case. The parser's
// `checksValueBelow` asks the same of the written Matcher, Types aside, and a
// Case that did not resolve still counts. Alternatives mixing written values with other
// Matchers count too, since no flat verdict covers part of a Type.
export function checksBelowTop(pattern: Pattern): boolean {
	if (pattern.kind === "or") {
		let values = pattern.alternatives.filter(
			(alternative) => alternative.kind === "value",
		)

		return (
			pattern.alternatives.some(checksBelowTop) ||
			(values.length > 0 && values.length < pattern.alternatives.length)
		)
	}

	if (pattern.kind === "list") {
		return constrainsValue(pattern)
	}

	return (
		(pattern.kind === "record" || pattern.kind === "case") &&
		Object.values(pattern.members).some(constrainsValue)
	)
}

// A Handler's alternatives, or its one Pattern.
export function alternativesOf(pattern: Pattern): Array<Pattern> {
	return pattern.kind === "or" ? pattern.alternatives : [pattern]
}

function constrainsValue(pattern: Pattern): boolean {
	switch (pattern.kind) {
		case "value":
		case "case":
		case "or":
			return true
		// `{ item: Meters }` asks a distinct Record's tag below the top, which
		// only the tree judges, since the flat check compares whole Cases.
		case "type":
			return asksTag(pattern.type)
		case "record":
			return Object.values(pattern.members).some(constrainsValue)
		// Any List Pattern but a lone rest asks for a number of items.
		case "list":
			return (
				!pattern.open || pattern.front.length + pattern.back.length > 0
			)
		default:
			return false
	}
}

// Whether a Type's runtime check asks a distinct Record's tag.
function asksTag(type: common.Type): boolean {
	let erased = eraseRefinements(type)

	return erased.type === "Union"
		? flattenUnionMembers(erased).some(asksTag)
		: erased.type === "Record" && erased.distinctIdentities !== undefined
}

// Whether a tree holds a hole, which an earlier report already explained.
export function patternHoldsError(pattern: Pattern): boolean {
	switch (pattern.kind) {
		case "any":
			return false
		case "value":
		case "type":
			return typeContainsError(pattern.type)
		case "case":
			return (
				typeContainsError(pattern.type) ||
				Object.values(pattern.members).some(patternHoldsError)
			)
		case "record":
			return (
				(pattern.within !== null &&
					typeContainsError(pattern.within)) ||
				Object.values(pattern.members).some(patternHoldsError)
			)
		case "list":
			return (
				(pattern.within !== null &&
					typeContainsError(pattern.within)) ||
				[...pattern.front, ...pattern.back].some(patternHoldsError)
			)
		case "or":
			return pattern.alternatives.some(patternHoldsError)
	}
}

// Judges the Handlers in order. A guarded Handler covers nothing, since its
// Guard may decline, but it is still dead where the earlier Handlers take all
// it accepts. Each alternative is a row of its own, and a Handler is dead only
// where every alternative is.
export function judgeCoverage(
	subject: common.Type,
	handlers: Array<{ pattern: Pattern; guarded: boolean }>,
): Coverage {
	let earlier: Array<Row> = []
	let unreachable: Array<number> = []

	for (let [index, handler] of handlers.entries()) {
		let search = { steps: 0, exhausted: false }
		let alternatives = alternativesOf(handler.pattern)

		if (
			!alternatives.some((alternative) =>
				isUseful(earlier, [alternative], [subject], search),
			)
		) {
			unreachable.push(index)
		}

		if (!handler.guarded) {
			earlier.push(...alternatives.map((alternative) => [alternative]))
		}
	}

	let search = { steps: 0, exhausted: false }
	let missing = missingValues(earlier, [subject], search).map(
		([witness]) => witness!,
	)

	return {
		missing: missing.slice(0, WITNESS_CAP),
		more: missing.length > WITNESS_CAP || search.exhausted,
		unreachable,
	}
}

function spend(search: Search): boolean {
	search.steps++
	search.exhausted ||= search.steps > STEP_BUDGET

	return search.exhausted
}

// Whether some value `query` accepts is accepted by no row. A Pattern that
// overlaps a head only in part counts as accepting all of it. So no Handler is
// called dead for a value the earlier rows may miss.
function isUseful(
	rows: Array<Row>,
	query: Row,
	types: Array<common.Type>,
	search: Search,
): boolean {
	let [first, ...queryRest] = query
	let [type, ...typesRest] = types

	if (first === undefined || type === undefined) {
		return rows.length === 0
	}

	// Gives up as "useful", so no Handler is called dead on a guess.
	if (spend(search)) {
		return true
	}

	let firsts = rows.map((row) => row[0]!)

	if (
		first.kind === "any" &&
		firsts.every((pattern) => pattern.kind === "any")
	) {
		return isUseful(rows.map(tail), queryRest, typesRest, search)
	}

	let heads = headsOf(type, [...firsts, first])

	// Where some head no row takes apart is left, only the rows that accept
	// anything reach it, and they decide alone.
	if (
		first.kind === "any" &&
		heads.some((head) => !isClaimed(firsts, head))
	) {
		return isUseful(
			rows.filter((row) => row[0]!.kind === "any").map(tail),
			queryRest,
			typesRest,
			search,
		)
	}

	return heads.some((head) => {
		let specialized = specialize(first, head)

		if (specialized === null) {
			return false
		}

		let columns =
			specialized === "partial"
				? columnTypes(head).map(() => ANY)
				: specialized

		return isUseful(
			specializeRows(rows, head),
			[...columns, ...queryRest],
			[...columnTypes(head), ...typesRest],
			search,
		)
	})
}

// The values no row accepts, each as one Witness per column. A head no row
// takes apart is reached only by the rows that accept anything, so that
// matrix is searched once for all such heads.
function missingValues(
	rows: Array<Row>,
	types: Array<common.Type>,
	search: Search,
): Array<Array<Witness>> {
	let [type, ...typesRest] = types

	if (type === undefined) {
		return rows.length === 0 ? [[]] : []
	}

	if (spend(search)) {
		return []
	}

	let firsts = rows.map((row) => row[0]!)

	if (firsts.every((pattern) => pattern.kind === "any")) {
		return missingValues(rows.map(tail), typesRest, search).map(
			(witnesses) => [anyWitness(type), ...witnesses],
		)
	}

	let witnesses: Array<Array<Witness>> = []
	let defaults: Array<Array<Witness>> | null = null

	for (let head of headsOf(type, firsts)) {
		let arity = columnTypes(head).length
		let found: Array<Array<Witness>>

		if (isClaimed(firsts, head)) {
			found = missingValues(
				specializeRows(rows, head),
				[...columnTypes(head), ...typesRest],
				search,
			).map((values) => [
				{ head, column: type, members: values.slice(0, arity) },
				...values.slice(arity),
			])
		} else {
			defaults ??= missingValues(
				rows.filter((row) => row[0]!.kind === "any").map(tail),
				typesRest,
				search,
			)
			found = defaults.map((values) => [
				{
					head,
					column: type,
					members: columnTypes(head).map(anyWitness),
				},
				...values,
			])
		}

		witnesses.push(...found)

		if (witnesses.length > WITNESS_CAP) {
			break
		}
	}

	return witnesses
}

function tail(row: Row): Row {
	return row.slice(1)
}

function anyWitness(column: common.Type): Witness {
	return { head: null, column, members: [] }
}

// Whether some row takes the head apart as its own: a Pattern other than `_`
// that accepts all of it.
function isClaimed(firsts: Array<Pattern>, head: Head): boolean {
	return firsts.some(
		(pattern) =>
			pattern.kind !== "any" && Array.isArray(specialize(pattern, head)),
	)
}

// The rows that accept every value of the head, its columns in place of their
// first. A row that accepts only some of them is dropped, so the rows left
// never claim a value they may miss.
function specializeRows(rows: Array<Row>, head: Head): Array<Row> {
	return rows.flatMap((row) => {
		let specialized = specialize(row[0]!, head)

		return Array.isArray(specialized)
			? [[...specialized, ...tail(row)]]
			: []
	})
}

function columnTypes(head: Head): Array<common.Type> {
	if (head.kind === "length") {
		let columns = head.open ? head.front + head.back : head.count

		return Array.from({ length: columns }, () => head.itemType)
	}

	return head.kind === "case" || head.kind === "record"
		? head.names.map((name) => head.type.members[name]!)
		: []
}

// The heads of a column's Type. A scalar is split by the values the column's
// Patterns write for it, and a Boolean always into its two.
function headsOf(type: common.Type, patterns: Array<Pattern>): Array<Head> {
	let erased = eraseRefinements(type)
	let members =
		erased.type === "Union" ? flattenUnionMembers(erased) : [erased]
	let values = patterns.filter((pattern) => pattern.kind === "value")
	let lists = patterns.filter((pattern) => pattern.kind === "list")

	return members.flatMap((member) => {
		let itemType = listItemType(member)

		return itemType !== null && lists.length > 0
			? listHeads(member, itemType, lists)
			: headsOfMember(member, values)
	})
}

// A List split by its number of items. Past the most a closed Pattern names,
// and the most an open one names at both ends, every count is judged alike.
// See "List heads" in DEVELOPMENT.md.
function listHeads(
	type: common.Type,
	itemType: common.Type,
	lists: Array<ListPattern>,
): Array<Head> {
	let open = lists.filter((list) => list.open)
	let front = Math.max(0, ...open.map((list) => list.front.length))
	let back = Math.max(0, ...open.map((list) => list.back.length))
	let closed = lists.filter((list) => !list.open)
	let longest = Math.max(-1, ...closed.map((list) => list.front.length))
	let counted = Math.max(longest + 1, front + back)
	let head = (count: number, isOpen: boolean): Head => ({
		kind: "length",
		type,
		itemType,
		count,
		open: isOpen,
		front,
		back,
	})

	return [
		...Array.from({ length: counted }, (_, count) => head(count, false)),
		head(counted, true),
	]
}

function headsOfMember(
	member: common.Type,
	values: Array<Extract<Pattern, { kind: "value" }>>,
): Array<Head> {
	if (member.type === "Case" || member.type === "Record") {
		return [
			member.type === "Case"
				? {
						kind: "case",
						type: member,
						names: Object.keys(member.members),
					}
				: {
						kind: "record",
						type: member,
						names: Object.keys(member.members),
					},
		]
	}

	if (member.type === "Boolean") {
		return [true, false].map((value) => ({
			kind: "value",
			key: `Boolean:${value}`,
			type: member,
		}))
	}

	let keys = [
		...new Set(
			values
				.filter((value) => matchesType(member, value.type))
				.map((value) => value.key),
		),
	]

	if (keys.length === 0) {
		return [{ kind: "opaque", type: member }]
	}

	return [
		...keys.map((key): Head => ({ kind: "value", key, type: member })),
		{ kind: "rest", type: member },
	]
}

// What a Pattern asks of each column of a head. That is an Array where it
// accepts every value of the head, "partial" where it may accept some, and
// null where it accepts none.
function specialize(
	pattern: Pattern,
	head: Head,
): Array<Pattern> | "partial" | null {
	switch (pattern.kind) {
		case "any":
			return columnTypes(head).map(() => ANY)
		case "type":
			return byType(pattern.type, head)
		case "value":
			return byValue(pattern, head)
		case "case":
			return byCase(pattern, head)
		case "record":
			return byRecord(pattern, head)
		case "list":
			return byList(pattern, head)
		// Alternatives stand only at a Handler's top, where `judgeCoverage`
		// makes each a row. Anywhere else one is only ever partial.
		case "or":
			return pattern.alternatives.some(
				(alternative) => specialize(alternative, head) !== null,
			)
				? "partial"
				: null
	}
}

function byType(
	type: common.Type,
	head: Head,
): Array<Pattern> | "partial" | null {
	if (acceptsAllAtRuntime(type, head.type)) {
		return columnTypes(head).map(() => ANY)
	}

	return overlapsAtRuntime(type, head.type) ? "partial" : null
}

function byValue(
	pattern: Extract<Pattern, { kind: "value" }>,
	head: Head,
): Array<Pattern> | "partial" | null {
	if (head.kind === "value") {
		return head.key === pattern.key ? [] : null
	}

	// `rest` holds no value a Pattern of its column names.
	return head.kind === "opaque" && overlapsAtRuntime(pattern.type, head.type)
		? "partial"
		: null
}

function byCase(
	pattern: Extract<Pattern, { kind: "case" }>,
	head: Head,
): Array<Pattern> | "partial" | null {
	if (head.kind === "opaque") {
		return overlapsAtRuntime(pattern.type, head.type) ? "partial" : null
	}

	if (
		head.kind !== "case" ||
		head.type.choice !== pattern.type.choice ||
		head.type.name !== pattern.type.name
	) {
		return null
	}

	// Another application of the Case, which only its payload tells apart.
	if (!acceptsAllAtRuntime(pattern.type, head.type)) {
		return overlapsAtRuntime(pattern.type, head.type) ? "partial" : null
	}

	return membersOf(pattern.members, head.names)
}

function byRecord(
	pattern: Extract<Pattern, { kind: "record" }>,
	head: Head,
): Array<Pattern> | "partial" | null {
	if (head.kind === "opaque") {
		return head.type.type === "GenericUse" || head.type.type === "Unknown"
			? "partial"
			: null
	}

	if (head.kind !== "record") {
		return null
	}

	// `name: Type as { … }` asks the Type before the members.
	if (
		pattern.within !== null &&
		!acceptsAllAtRuntime(pattern.within, head.type)
	) {
		return overlapsAtRuntime(pattern.within, head.type) ? "partial" : null
	}

	return membersOf(pattern.members, head.names)
}

// A List Pattern's items in the head's columns. A closed Pattern takes one count
// alone, and an open one every count its items fit, `_` filling the middle.
function byList(
	pattern: ListPattern,
	head: Head,
): Array<Pattern> | "partial" | null {
	if (head.kind === "opaque") {
		return listItemType(head.type) !== null ||
			head.type.type === "GenericUse" ||
			head.type.type === "Unknown"
			? "partial"
			: null
	}

	if (head.kind !== "length") {
		return null
	}

	if (
		pattern.within !== null &&
		!acceptsAllAtRuntime(pattern.within, head.type)
	) {
		return overlapsAtRuntime(pattern.within, head.type) ? "partial" : null
	}

	let named = pattern.front.length + pattern.back.length
	let fill = (count: number) => Array.from({ length: count }, () => ANY)

	if (!pattern.open) {
		return !head.open && head.count === named ? pattern.front : null
	}

	if (head.open) {
		return [
			...pattern.front,
			...fill(head.front - pattern.front.length),
			...fill(head.back - pattern.back.length),
			...pattern.back,
		]
	}

	return head.count < named
		? null
		: [...pattern.front, ...fill(head.count - named), ...pattern.back]
}

// A Pattern's members in the head's column order. One the head does not
// declare may still be carried, since Records are open, so it accepts only
// some of the head's values.
function membersOf(
	members: Record<string, Pattern>,
	names: Array<string>,
): Array<Pattern> | "partial" {
	let undeclared = Object.entries(members).some(
		([name, pattern]) => !names.includes(name) && pattern.kind !== "any",
	)

	return undeclared ? "partial" : names.map((name) => members[name] ?? ANY)
}

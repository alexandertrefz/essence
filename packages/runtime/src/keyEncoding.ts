import { reduced } from "./bigRational"
import type { BooleanType } from "./Boolean"
import type { IntegerType } from "./Integer"
import { canonical } from "./Integer"
import type { ListType } from "./List"
import { runsOf } from "./List"
import type { RationalType } from "./Rational"
import type { RecordType } from "./Record"
import type { StringType } from "./String"
import { normalisedFormOf } from "./String"
import { type AnyType, distinctKeySymbol, typeKeySymbol } from "./type"

// The canonical key encoding, which Dictionaries and the set-shaped List
// natives find keys by. See "The key encoding" in DEVELOPMENT.md.
//
// A text travels in a box, so it never meets a String key's encoding.
export type TextKey = { text: string }

export type EncodedKey = string | number | bigint | boolean | TextKey

// The conforming Namespace's method map a bounded Method is handed.
// `structural` says its equality is the standard library's own. See "The
// structural brand" in DEVELOPMENT.md.
export type EquatableWitness<Value extends AnyType> = {
	is: (first: Value, second: Value) => BooleanType
	// Unread here, and named so that a whole witness fits the Type.
	isNot?: (first: Value, second: Value) => BooleanType
	structural?: true
}

// INVARIANT: two encodings are `===` exactly when the kind's `is` calls the
// keys equal. A kind that can not keep that answers `null`.
export function canonicalEncoding(key: AnyType): EncodedKey | null {
	// A Function has no tag, so it falls through to the scan path.
	let tag = key[typeKeySymbol]

	if (tag === "String") {
		// The NFC form, the same answer `stringEquals` decides by.
		return normalisedFormOf(key as StringType)
	} else if (tag === "Integer") {
		// One Integer has one representation, so the value itself is the key.
		return (key as IntegerType).value
	} else if (tag === "Rational") {
		let rational = key as RationalType

		// The reduced parts, so `1/2` and `2/4` are one key.
		let parts =
			rational.denominator === 1n
				? rational
				: reduced(rational.numerator, rational.denominator)

		if (parts.denominator === 1n) {
			// The Integer it equals, so `3` and `3/1` are one key.
			return canonical(parts.numerator)
		}

		// The sign is on the numerator, so the text is one per value.
		return { text: `${parts.numerator}/${parts.denominator}` }
	} else if (tag === "Boolean") {
		return (key as BooleanType).value
	}

	// A composite encodes as text when every part of it encodes. A payload-free
	// Case that remembers its text skips the walk, which allocates.
	let text =
		(key as { [unitCaseTextKey]?: string })[unitCaseTextKey] ??
		compositeText(key)

	if (text !== null) {
		return { text }
	}

	// The scan path, which asks the witness of every candidate.
	return null
}

// A List's text, remembered on its box once spelled. It can not go stale,
// since a box's items never change. See "Composite key texts" in
// DEVELOPMENT.md.
const listTextKey: unique symbol = Symbol("listText")

// Where a List's text began, as a count of parts, so its box remembers the
// text once its last item is spelled. A class, so no Record is taken for one.
class ListMark {
	constructor(
		readonly list: { [listTextKey]?: string },
		readonly start: number,
	) {}
}

// A composite spelled from a stack of its own, so no depth overflows it. Each
// entry is a value to spell, a text to write, or a List's mark. Members and
// items are pushed last first, so they are spelled in order.
//
// Only a List outside every other List remembers its text. The remembered
// texts never overlap, so a deep List costs time linear in its size.
function compositeText(root: AnyType): string | null {
	let parts: Array<string> = []
	let pending: Array<AnyType | string | ListMark> = []
	let next: AnyType | string | ListMark | undefined = root
	let openLists = 0

	for (; next !== undefined; next = pending.pop()) {
		if (typeof next === "string") {
			parts.push(next)

			continue
		}

		if (next instanceof ListMark) {
			next.list[listTextKey] = parts.slice(next.start).join("")
			openLists--

			continue
		}

		let value = next as AnyType

		// A Function compares by identity, which no text can spell.
		if (typeof value === "function") {
			return null
		}

		let tag = value[typeKeySymbol]
		let scalar = scalarText(value, tag)

		if (scalar !== null) {
			parts.push(scalar)
		} else if (tag === "Record") {
			parts.push(`${recordHead(value as RecordType)}{`)
			pushMembers(value, pending)
		} else if (tag === "List") {
			let memo = value as { [listTextKey]?: string }
			let remembered = memo[listTextKey]

			if (remembered !== undefined) {
				parts.push(remembered)
			} else {
				if (openLists === 0) {
					pending.push(new ListMark(memo, parts.length))
					openLists++
				}

				parts.push(listStart(value as ListType<AnyType>, pending))
			}
		} else if (typeof tag === "string" && tag.includes("#")) {
			parts.push(caseStart(value, tag, pending))
		} else {
			return null
		}
	}

	return parts.join("")
}

// A part that holds no other value, or `null` for one that does.
function scalarText(value: AnyType, tag: unknown): string | null {
	if (tag === "String") {
		let form = normalisedFormOf(value as StringType)

		return `s${form.length}:${form}`
	} else if (tag === "Integer") {
		return `i${(value as IntegerType).value};`
	} else if (tag === "Rational") {
		// A whole Rational spells the Integer it equals, as `anyIs` compares
		// them.
		let rational = value as RationalType
		let parts =
			rational.denominator === 1n
				? rational
				: reduced(rational.numerator, rational.denominator)

		return parts.denominator === 1n
			? `i${parts.numerator};`
			: `r${parts.numerator}/${parts.denominator};`
	} else if (tag === "Boolean") {
		return (value as BooleanType).value ? "t;" : "f;"
	}

	return null
}

// The members by name, each after its name's length and the name itself.
function pushMembers(
	value: AnyType,
	pending: Array<AnyType | string | ListMark>,
): void {
	let names = Object.keys(value).sort()

	pending.push("};")

	for (let index = names.length - 1; index >= 0; index--) {
		let name = names[index]

		pending.push(
			(value as Record<string, AnyType>)[name],
			`${name.length}:${name}=`,
		)
	}
}

// A List's item count, with its items pushed to spell next.
function listStart(
	value: ListType<AnyType>,
	pending: Array<AnyType | string | ListMark>,
): string {
	let view = runsOf(value)

	for (let index = view.backCount - 1; index >= 0; index--) {
		pending.push(view.back[index])
	}

	for (let index = 0; index < view.frontCount; index++) {
		pending.push(view.front[index])
	}

	return `l${view.total}:`
}

// A payload-free Case's text, remembered on its shared instance. See
// "Composite key texts" in DEVELOPMENT.md.
const unitCaseTextKey: unique symbol = Symbol("unitCaseText")

// The head of a Case's text, `c<length>:<tag>`, remembered per tag for the
// Cases that carry a payload.
const caseHeads = new Map<string, string>()

function caseStart(
	value: AnyType,
	tag: string,
	pending: Array<AnyType | string | ListMark>,
): string {
	let memo = value as { [unitCaseTextKey]?: string }
	let remembered = memo[unitCaseTextKey]

	if (remembered !== undefined) {
		return remembered
	}

	let head = caseHeads.get(tag)

	if (head === undefined) {
		head = `c${tag.length}:${tag}`
		caseHeads.set(tag, head)
	}

	if (Object.keys(value).length === 0) {
		let text = `${head}{};`

		memo[unitCaseTextKey] = text

		return text
	}

	pushMembers(value, pending)

	return `${head}{`
}

// A Record's head carries the distinct Type it was built as, since `is` tells
// two such Records apart. The outermost identity settles it.
function recordHead(value: RecordType): string {
	let identity = value[distinctKeySymbol]?.[0]

	return identity === undefined ? "R" : `d${identity.length}:${identity}`
}

// The canonical encoding under a branded witness, and `null` otherwise, so a
// written `is` is never bypassed. See "The structural brand" in DEVELOPMENT.md.
export function encodeKey<Key extends AnyType>(
	key: Key,
	conformance: EquatableWitness<Key> | null,
): EncodedKey | null {
	return conformance !== null && conformance.structural === true
		? canonicalEncoding(key)
		: null
}

// A count per key for `mode`, keys in the order first met. It takes no
// witness. See "Key sets and counts" in DEVELOPMENT.md.
export type KeyCount<Key extends AnyType> = {
	primitives: Map<string | number | bigint | boolean, number>
	texts: Map<string, number>
	keys: Array<Key>
	counts: Array<number>
}

export function freshKeyCount<Key extends AnyType>(): KeyCount<Key> {
	return {
		primitives: new Map(),
		texts: new Map(),
		keys: [],
		counts: [],
	}
}

export function countKey<Key extends AnyType>(
	count: KeyCount<Key>,
	key: Key,
): void {
	let encoded = canonicalEncoding(key)

	if (encoded === null) {
		throw new Error(
			"A key of this kind has no canonical encoding to count it by.",
		)
	}

	let index =
		typeof encoded === "object"
			? count.texts.get(encoded.text)
			: count.primitives.get(encoded)

	if (index !== undefined) {
		count.counts[index] += 1

		return
	}

	let fresh = count.keys.length

	count.keys.push(key)
	count.counts.push(1)

	if (typeof encoded === "object") {
		count.texts.set(encoded.text, fresh)
	} else {
		count.primitives.set(encoded, fresh)
	}
}

// The keys a set-shaped List native has met. `keys` holds every key, for a
// probe with no encoding. See "Key sets and counts" in DEVELOPMENT.md.
export type KeySet<Key extends AnyType> = {
	primitives: Set<string | number | bigint | boolean>
	texts: Set<string>
	keys: Array<Key>
	unencoded: Array<Key>
	conformance: EquatableWitness<Key>
}

export function freshKeySet<Key extends AnyType>(
	conformance: EquatableWitness<Key>,
): KeySet<Key> {
	return {
		primitives: new Set(),
		texts: new Set(),
		keys: [],
		unencoded: [],
		conformance,
	}
}

// The scan path: each candidate asked through the witness.
function anyMatches<Key extends AnyType>(
	set: KeySet<Key>,
	candidates: Array<Key>,
	key: Key,
): boolean {
	for (let index = 0; index < candidates.length; index++) {
		if (set.conformance.is(candidates[index], key).value) {
			return true
		}
	}

	return false
}

function holds<Key extends AnyType>(
	set: KeySet<Key>,
	key: Key,
	encoded: EncodedKey | null,
): boolean {
	if (encoded === null) {
		return anyMatches(set, set.keys, key)
	}

	if (
		typeof encoded === "object"
			? set.texts.has(encoded.text)
			: set.primitives.has(encoded)
	) {
		return true
	}

	return set.unencoded.length === 0
		? false
		: anyMatches(set, set.unencoded, key)
}

export function hasKey<Key extends AnyType>(
	set: KeySet<Key>,
	key: Key,
): boolean {
	return holds(set, key, encodeKey(key, set.conformance))
}

// Adds the key and answers whether it was new, in one lookup.
export function addKey<Key extends AnyType>(
	set: KeySet<Key>,
	key: Key,
): boolean {
	let encoded = encodeKey(key, set.conformance)

	if (holds(set, key, encoded)) {
		return false
	}

	set.keys.push(key)

	if (encoded === null) {
		set.unencoded.push(key)
	} else if (typeof encoded === "object") {
		set.texts.add(encoded.text)
	} else {
		set.primitives.add(encoded)
	}

	return true
}

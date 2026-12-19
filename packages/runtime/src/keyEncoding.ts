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

	composites = 0

	// A composite encodes as text when every part of it encodes. One that
	// remembers its text needs nothing else.
	let text =
		(key as TextMemo)[textKey] ??
		compositeText(key, tag, recursedLevels, false)

	if (text === undefined) {
		composites = 0
		text = walkedText(key, false, new Set())
	}

	// Without a text it is the scan path, which asks the witness of every
	// candidate.
	return typeof text === "string" ? { text } : null
}

// A text remembered on the value it spells: a List's box, or the shared
// instance of a payload-free Case. It can not go stale, since neither ever holds
// anything else. See "Composite key texts" in DEVELOPMENT.md.
const textKey: unique symbol = Symbol("text")

type TextMemo = { [textKey]?: string }

// Where a List's text began, as a count of parts, so its box remembers the
// text once its last item is spelled. A class, so no Record is taken for one.
class ListMark {
	constructor(
		readonly list: TextMemo,
		readonly start: number,
	) {}
}

// How many levels of a composite are spelled by recursion, which allocates far
// less than the walk does. What lies deeper is walked, so no depth overflows the
// engine stack. See "Composite key texts" in DEVELOPMENT.md.
const recursedLevels = 16

// How often a key may spell its composites over, on average and in a small one,
// before it goes without a text. A part held in many places is spelled in each,
// so the text of a few parts may never end. See "Composite key texts" in
// DEVELOPMENT.md.
const repeatAllowance = 16
const unrepeatedParts = 1024

// The composites spelled so far for the key being encoded.
let composites = 0

// A text, or `null` for a value with no encoding. `undefined` is for a key with
// so many composites that the distinct ones have to be counted.
type Spelled = string | null | undefined

// The text of one part, or `null` for a part with no encoding. `inList` says
// that a List around it will remember the text.
function partText(value: AnyType, levels: number, inList: boolean): Spelled {
	// A Function compares by identity, which no text can spell.
	if (typeof value === "function") {
		return null
	}

	let tag = value[typeKeySymbol]

	return scalarText(value, tag) ?? compositeText(value, tag, levels, inList)
}

function compositeText(
	value: AnyType,
	tag: unknown,
	levels: number,
	inList: boolean,
): Spelled {
	if (levels === 0) {
		return walkedText(value, inList, null)
	}

	if (++composites > repeatAllowance * unrepeatedParts) {
		return undefined
	}

	if (tag === "List") {
		return listText(value as ListType<AnyType>, levels, inList)
	}

	let text = headOf(value, tag)

	if (text === null) {
		return null
	}

	let names = Object.keys(value).sort()

	for (let index = 0; index < names.length; index++) {
		let name = names[index]
		let member = partText(
			(value as Record<string, AnyType>)[name],
			levels - 1,
			inList,
		)

		if (typeof member !== "string") {
			return member
		}

		text += `${name.length}:${name}=${member}`
	}

	text += "};"

	if (names.length === 0 && tag !== "Record") {
		;(value as TextMemo)[textKey] = text
	}

	return text
}

// Joined rather than concatenated, so the text a box remembers is flat.
function listText(
	value: ListType<AnyType>,
	levels: number,
	inList: boolean,
): Spelled {
	let view = runsOf(value)
	let parts = [`l${view.total}:`]

	for (let index = view.frontCount - 1; index >= 0; index--) {
		let item = partText(view.front[index], levels - 1, true)

		if (typeof item !== "string") {
			return item
		}

		parts.push(item)
	}

	for (let index = 0; index < view.backCount; index++) {
		let item = partText(view.back[index], levels - 1, true)

		if (typeof item !== "string") {
			return item
		}

		parts.push(item)
	}

	let text = parts.join("")

	if (!inList) {
		;(value as TextMemo)[textKey] = text
	}

	return text
}

// A composite spelled from a stack of its own, so no depth overflows it. Each
// entry is a value to spell, a text to write, or a List's mark. Members and
// items are pushed last first, so they are spelled in order.
//
// Only a List outside every other List remembers its text. The remembered
// texts never overlap, so a deep List costs time linear in its size.
function walkedText(
	root: AnyType,
	inList: boolean,
	// The composites met so far, where the distinct ones are counted.
	met: Set<AnyType> | null,
): Spelled {
	let parts: Array<string> = []
	let pending: Array<AnyType | string | ListMark> = []
	let next: AnyType | string | ListMark | undefined = root
	let openLists = inList ? 1 : 0

	for (; next !== undefined; next = pending.pop()) {
		if (typeof next === "string") {
			parts.push(next)

			continue
		}

		if (next instanceof ListMark) {
			next.list[textKey] = parts.slice(next.start).join("")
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

			continue
		}

		met?.add(value)

		if (
			++composites >
			repeatAllowance * (unrepeatedParts + (met?.size ?? 0))
		) {
			return met === null ? undefined : null
		}

		if (tag === "List") {
			if (openLists === 0) {
				pending.push(new ListMark(value as TextMemo, parts.length))
				openLists++
			}

			parts.push(listStart(value as ListType<AnyType>, pending))
		} else {
			let head = headOf(value, tag)

			if (head === null) {
				return null
			}

			parts.push(head)
			pushMembers(value, pending)
		}
	}

	// A List remembers this very text. Two copies of it would be compared
	// character by character at every lookup.
	return (root as TextMemo)[textKey] ?? parts.join("")
}

// The text of a part that needs no look inside: one that holds no other value,
// or that remembers its text. `null` for any other.
export function scalarText(value: AnyType, tag: unknown): string | null {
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

	return (value as TextMemo)[textKey] ?? null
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

// The head of a Case's text, `c<length>:<tag>{`, remembered per tag.
const caseHeads = new Map<string, string>()

// What the members of a Record or a Case are written after, or `null` for a
// value that is neither. A Record's head carries the distinct Type it was built
// as, since `is` tells two such Records apart. The outermost identity settles
// it.
export function headOf(value: AnyType, tag: unknown): string | null {
	if (tag === "Record") {
		let identity = (value as RecordType)[distinctKeySymbol]?.[0]

		return identity === undefined
			? "R{"
			: `d${identity.length}:${identity}{`
	}

	if (typeof tag !== "string" || !tag.includes("#")) {
		return null
	}

	let head = caseHeads.get(tag)

	if (head === undefined) {
		head = `c${tag.length}:${tag}{`
		caseHeads.set(tag, head)
	}

	return head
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

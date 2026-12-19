import { headOf, scalarText } from "./keyEncoding"
import type { ListType } from "./List"
import { itemOfView, runsOf } from "./List"
import { type AnyType, typeKeySymbol } from "./type"

// Compares two values by classing every part of both, innermost first. Equal
// parts get one class, so pairing up the keys of two Dictionaries takes no
// search. See "Equality classes" in DEVELOPMENT.md.

// A key a Dictionary box can see, and what stands under it: a value, or the
// Symbol that marks a removed key.
export type SeenEntry = [AnyType, AnyType | symbol]

type EntriesOf = (dictionary: AnyType) => Array<SeenEntry>

type Equality = (first: AnyType, second: AnyType) => boolean

// A composite whose parts are being classed. Their classes stand from `start`
// on. A JavaScript class, so no value is taken for one.
class Opened {
	constructor(
		readonly value: AnyType,
		readonly head: string,
		readonly start: number,
	) {}
}

type Pending = Array<AnyType | symbol | Opened>

// INVARIANT: two parts get one class exactly when `anyIs` calls them equal.
// Answers `null` where some part can have no class, so that `anyIs` searches.
//
// A class is a scalar's text or a number, so it stays short however deep the
// part is. `equal` is `anyIs`, handed in so that a Program that never compares
// does not carry it.
export function sameClass(
	first: AnyType,
	second: AnyType,
	entriesOf: EntriesOf,
	equal: Equality,
): boolean | null {
	// By a composite's text, spelled from the classes of its parts.
	let byText = new Map<string, string>()
	// By the box, so a value held in many places is classed once.
	let byValue = new Map<AnyType, string>()
	let textless: Array<AnyType> = []
	let classes: Array<string> = []
	let pending: Pending = [first, second]

	while (pending.length > 0) {
		let next = pending.pop()!

		if (typeof next === "symbol") {
			classes.push("")

			continue
		}

		// Every class given is kept in `byValue`, so this one is new.
		let fresh = `#${byValue.size};`

		if (next instanceof Opened) {
			let text = closedText(next, classes.splice(next.start))

			if (text === null) {
				return null
			}

			let own = byText.get(text) ?? fresh

			byText.set(text, own)
			byValue.set(next.value, own)
			classes.push(own)

			continue
		}

		let known = scalarClass(next) ?? byValue.get(next)

		if (known !== undefined) {
			classes.push(known)
		} else if (!opened(next, pending, classes.length, entriesOf)) {
			// A box of an `any P` has no tag, and `anyIs` throws for two.
			if (typeof next !== "function" && !(typeKeySymbol in next)) {
				return null
			}

			let twin =
				typeof next === "function"
					? undefined
					: textless.find((other) => equal(other, next))
			let own = twin === undefined ? fresh : byValue.get(twin)!

			textless.push(next)
			byValue.set(next, own)
			classes.push(own)
		}
	}

	return classes[0] === classes[1]
}

// The class of a value that can spell itself: the text a key encoding writes
// for it. A remembered text is not one, since an equal value may have none.
function scalarClass(value: AnyType): string | undefined {
	if (typeof value === "function") {
		return undefined
	}

	switch (value[typeKeySymbol]) {
		case "String":
		case "Integer":
		case "Rational":
		case "Boolean":
			return scalarText(value, value[typeKeySymbol])!
		default:
			return undefined
	}
}

// Pushes a composite's parts, to be classed before it closes. `false` for a
// value that is no composite.
function opened(
	value: AnyType,
	pending: Pending,
	start: number,
	entriesOf: EntriesOf,
): boolean {
	if (typeof value === "function") {
		return false
	}

	let tag: string = value[typeKeySymbol]

	if (tag === "List") {
		let view = runsOf(value as ListType<AnyType>)

		pending.push(new Opened(value, `l${view.total}:`, start))

		for (let index = 0; index < view.total; index++) {
			pending.push(itemOfView(view, index))
		}

		return true
	}

	if (tag === "Dictionary") {
		pending.push(new Opened(value, "D", start))

		for (let [key, held] of entriesOf(value)) {
			pending.push(held, key)
		}

		return true
	}

	let head = headOf(value, tag)

	if (head === null) {
		return false
	}

	let names = Object.keys(value).sort()

	for (let name of names) {
		head += `${name.length}:${name}`
	}

	pending.push(new Opened(value, head, start))

	for (let name of names) {
		pending.push((value as Record<string, AnyType>)[name])
	}

	return true
}

// A composite's text. Every class and name in it is prefixed by its length or
// terminated, so two texts are the same exactly when all their parts are.
//
// The entries of a Dictionary are sorted, so their order is not spelled. `null`
// where two of its keys are equal, as only a written `is` can leave them. Which
// of the two a comparison meets then depends on their order.
function closedText(composite: Opened, parts: Array<string>): string | null {
	if (composite.head !== "D") {
		return composite.head + parts.join("")
	}

	let keys = new Set<string>()
	let entries: Array<string> = []

	for (let index = 0; index < parts.length; index += 2) {
		let key = parts[index]
		let held = parts[index + 1]

		if (keys.has(key)) {
			return null
		}

		keys.add(key)

		if (held !== "") {
			entries.push(key + held)
		}
	}

	return `D${entries.sort().join("")}`
}

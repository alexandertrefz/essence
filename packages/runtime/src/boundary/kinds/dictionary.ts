// Dictionaries across the boundary: a `Map` both ways. The runtime builds the
// Dictionary and decides whether two keys are one. See "Values from the bundle"
// in packages/runtime/src/boundary/DEVELOPMENT.md.

import type { Kind } from "../core"
import type { Descriptor, EssenceValue } from "../descriptor"
import { EssenceMarshalError } from "../errors"
import {
	type Entry,
	type Inbound,
	type Outbound,
	type Path,
	type Plain,
	plainRules,
	spell,
	type Step,
	type Walk,
	walker,
} from "../rules"
import { dictionaryPartsOf, hasTag, plainObject } from "../shapes"

type DictionaryDescriptor = Extract<Descriptor, { kind: "dictionary" }>

export const dictionaryKind: Kind = {
	name: "dictionary",
	install(core) {
		let { typeKey, compileIn, compileOut, mismatch, settledJS, walkJS } =
			core

		function walkingDictionary(
			expected: DictionaryDescriptor,
			build: (entries: Array<Entry>) => EssenceValue | number,
		): Inbound {
			let shown = expected.shown
			let readKey = compileIn(expected.key)
			let readValue = compileIn(expected.value)

			return walker(function* (value, at, step): Walk<EssenceValue> {
				if (!(value instanceof Map)) {
					throw plainObject(value) === null
						? mismatch(value, shown, at, step)
						: objectSpelledDictionary(shown, at, step)
				}

				let inside: Path = { at, step }
				// oxlint-disable-next-line unicorn/no-new-array -- the answer's length
				let entries: Array<Entry> = new Array(value.size)
				let position = 0

				for (let [key, held] of value) {
					let where: Path = { at: inside, step: position }
					let read = (
						readKey.walks === true
							? yield readKey(key, where, "key")
							: readKey(key, where, "key")
					) as EssenceValue

					entries[position] = [
						read,
						(readValue.walks === true
							? yield readValue(held, where, "value")
							: readValue(held, where, "value")) as EssenceValue,
					]
					position++
				}

				let built = build(entries)

				if (typeof built === "number") {
					throw duplicateKey({ at: inside, step: built }, "key")
				}

				return built
			})
		}

		// A Dictionary's entries in its order, as a `Map` of this side's own.
		// They are read through the bridge, since which entries are live is a
		// rule the runtime states in `liveEntriesOf`.
		function mapOf(
			value: object,
			at: Path | null,
			step: Step,
			key: Plain<unknown>,
			held: Plain<unknown>,
		): Map<unknown, unknown> {
			let dictionaryEntries = core.bridge.dictionaryEntries

			if (dictionaryEntries === undefined) {
				throw noDictionaryDoor(at, step)
			}

			let entries = dictionaryEntries(value)
			let answer = new Map<unknown, unknown>()
			let inside: Path = { at, step }

			for (let position = 0; position < entries.length; position++) {
				let entry = entries[position]!
				let where: Path = { at: inside, step: position }

				answer.set(
					key(entry[0], where, "key"),
					held(entry[1], where, "value"),
				)
			}

			// A Namespace's own `is` may hold apart two keys that are one
			// JavaScript value. The lost entry shows as a smaller count.
			if (answer.size !== entries.length) {
				throw collidingKeys(at, step, entries.length, answer.size)
			}

			return answer
		}

		// The walking twin of `mapOf`, for a shape whose keys or values walk.
		function* walkMap(
			value: object,
			at: Path | null,
			step: Step,
			key: Outbound,
			held: Outbound,
		): Walk<Map<unknown, unknown>> {
			let dictionaryEntries = core.bridge.dictionaryEntries

			if (dictionaryEntries === undefined) {
				throw noDictionaryDoor(at, step)
			}

			let entries = dictionaryEntries(value)
			let answer = new Map<unknown, unknown>()
			let inside: Path = { at, step }

			for (let position = 0; position < entries.length; position++) {
				let entry = entries[position]!
				let where: Path = { at: inside, step: position }
				let read =
					key.walks === true
						? yield key(entry[0], where, "key")
						: key(entry[0], where, "key")

				answer.set(
					read,
					held.walks === true
						? yield held(entry[1], where, "value")
						: held(entry[1], where, "value"),
				)
			}

			if (answer.size !== entries.length) {
				throw collidingKeys(at, step, entries.length, answer.size)
			}

			return answer
		}

		return {
			// A `Map` only, read entry by entry in its order.
			in(described) {
				let expected = described as DictionaryDescriptor
				let shown = expected.shown
				let build = core.bridge.dictionary

				if (build === undefined) {
					return (_value, at, step) => {
						throw noDictionaryDoor(at, step)
					}
				}

				let halves = plainRules([
					compileIn(expected.key),
					compileIn(expected.value),
				])

				if (halves === null) {
					return walkingDictionary(expected, build)
				}

				let [readKey, readValue] = halves as [
					Plain<EssenceValue>,
					Plain<EssenceValue>,
				]

				return (value, at, step) => {
					if (!(value instanceof Map)) {
						// A plain object is refused with the shape to write
						// instead, by `objectSpelledDictionary`.
						throw plainObject(value) === null
							? mismatch(value, shown, at, step)
							: objectSpelledDictionary(shown, at, step)
					}

					let inside: Path = { at, step }
					// oxlint-disable-next-line unicorn/no-new-array -- the answer's length
					let entries: Array<Entry> = new Array(value.size)
					let position = 0

					// An Error names the entry's position and the wrong half,
					// as in `argument 1 → [2].value`.
					for (let [key, held] of value) {
						let where: Path = { at: inside, step: position }

						entries[position] = [
							readKey(key, where, "key"),
							readValue(held, where, "value"),
						]
						position++
					}

					let built = build(entries)

					// A number is the position of a key the Dictionary already
					// holds, which this side names. See `createDictionaryFrom`.
					if (typeof built === "number") {
						throw duplicateKey({ at: inside, step: built }, "key")
					}

					return built
				}
			},
			out(described) {
				let expected = described as DictionaryDescriptor
				let key = compileOut(expected.key)
				let held = compileOut(expected.value)

				if (key.walks === true || held.walks === true) {
					return walker(function* (value, at, step): Walk<unknown> {
						return hasTag(value, typeKey, "Dictionary")
							? yield* walkMap(
									value as object,
									at,
									step,
									key,
									held,
								)
							: yield* walkJS(value, at, step, expected)
					})
				}

				return (value, at, step) =>
					hasTag(value, typeKey, "Dictionary")
						? mapOf(
								value as object,
								at,
								step,
								key as Plain<unknown>,
								held as Plain<unknown>,
							)
						: settledJS(value, at, step, expected)
			},
			walk(value, at, step, expected) {
				let parts = dictionaryPartsOf(expected)

				return walkMap(
					value,
					at,
					step,
					core.out(parts === null ? null : parts.key),
					core.out(parts === null ? null : parts.value),
				)
			},
		}
	},
}

// A Dictionary written as a plain object, answered with the shape to write.
// An object is no second spelling: it puts integer-looking keys first,
// whatever order they were written in.
function objectSpelledDictionary(
	shown: string,
	at: Path | null,
	step: Step,
): EssenceMarshalError {
	let where = spell(at, step)

	return new EssenceMarshalError(
		`${where}: expected ${shown}, which crosses as a Map rather than as a plain object — 'new Map(Object.entries(…))' builds one.`,
		where,
		true,
	)
}

// Two Map keys that are one Dictionary key, as `1` and `1n` are, or a String
// in two Unicode spellings.
function duplicateKey(at: Path | null, step: Step): EssenceMarshalError {
	let where = spell(at, step)

	return new EssenceMarshalError(
		`${where}: this key is already held — a Map tells its keys apart by '===' where a Dictionary tells them apart by the key Type's own equality, so two entries of this Map are one entry of it.`,
		where,
	)
}

// Dictionary keys that are one JavaScript value, refused rather than handed
// over short.
function collidingKeys(
	at: Path | null,
	step: Step,
	held: number,
	spelled: number,
): EssenceMarshalError {
	let where = spell(at, step)

	return new EssenceMarshalError(
		`${where}: this Dictionary's ${held} keys are ${spelled} JavaScript value${
			spelled === 1 ? "" : "s"
		} — a Map tells its keys apart by '===' where the Module tells them apart by the key Type's own 'is', so a Map of it would not hold them all.`,
		where,
	)
}

// A Dictionary where the bundle carries no door for one. See "Values from the
// bundle" in packages/runtime/src/boundary/DEVELOPMENT.md.
function noDictionaryDoor(at: Path | null, step: Step): EssenceMarshalError {
	let where = spell(at, step)

	return new EssenceMarshalError(
		`${where}: this bundle carries no Dictionary door — it was built for a boundary that declares none, so a Dictionary can only have reached this position through something the boundary does not name. Declare it: give the member a Type, or export a Dictionary somewhere on the boundary.`,
		where,
	)
}

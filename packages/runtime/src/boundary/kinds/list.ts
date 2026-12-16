// Lists across the boundary: an Array in, and an Array of this side's own out.
// See "List boxes" in packages/runtime/src/boundary/DEVELOPMENT.md.

import type { Kind } from "../core"
import type { Descriptor, EssenceValue } from "../descriptor"
import {
	type Inbound,
	type Outbound,
	type Path,
	type Plain,
	type Step,
	type Walk,
	walker,
} from "../rules"
import { hasTag, listItemOf } from "../shapes"

// A List box as the runtime lays it out, read and never written. See "List
// boxes" in packages/runtime/src/boundary/DEVELOPMENT.md.
export type ListBox = {
	value: Array<unknown>
	length?: number
	front?: Array<unknown>
	frontLen?: number
	writes?: {
		log: {
			version: number
			positions: Array<number>
			items: Array<unknown>
		}
		seen: number
	}
}

// The back run as this box sees it, with later writes undone in a copy. See
// "List boxes" in packages/runtime/src/boundary/DEVELOPMENT.md.
export function backRunSeenBy(list: ListBox): Array<unknown> {
	let writes = list.writes

	if (writes === undefined || writes.seen === writes.log.version) {
		return list.value
	}

	let count = list.length ?? list.value.length
	let own = list.value.slice(0, count)
	let positions = writes.log.positions
	let items = writes.log.items

	for (
		let version = writes.log.version - 1;
		version >= writes.seen;
		version--
	) {
		let position = positions[version]

		if (position < count) {
			own[position] = items[version]
		}
	}

	return own
}

export const listKind: Kind = {
	name: "list",
	install(core) {
		let { typeKey, compileIn, compileOut, mismatch, settledJS, walkJS } =
			core
		let makeInteger = core.bridge.integer
		let makeString = core.bridge.string
		let makeBoolean = core.bridge.boolean

		// A List's items, read by a loop picked by the item's kind. Each leaf
		// loop repeats the leaf's branch in `buildIn`, and the two must agree.
		// See "List loops" in packages/runtime/src/boundary/DEVELOPMENT.md.
		function runIn(
			item: Descriptor,
		): (source: Array<unknown>, at: Path) => Array<EssenceValue> {
			let shown = item.shown
			// Only a shape whose items do not walk reads through here.
			let read = compileIn(item) as Plain<EssenceValue>

			if (item.kind === "integer") {
				return (source, at) => {
					let count = source.length
					// The answer's length. `Array.from({ length })` would fill it
					// through an iterator, which this walk avoids.
					// oxlint-disable-next-line unicorn/no-new-array -- the answer's length
					let items: Array<EssenceValue> = new Array(count)

					for (let position = 0; position < count; position++) {
						let held = source[position]

						if (typeof held === "bigint") {
							items[position] = makeInteger(held)
						} else if (
							typeof held === "number" &&
							Number.isSafeInteger(held)
						) {
							items[position] = makeInteger(held)
						} else {
							throw mismatch(held, shown, at, position)
						}
					}

					return items
				}
			}

			if (item.kind === "string") {
				return (source, at) => {
					let count = source.length
					// oxlint-disable-next-line unicorn/no-new-array -- the length, as above
					let items: Array<EssenceValue> = new Array(count)

					for (let position = 0; position < count; position++) {
						let held = source[position]

						if (typeof held !== "string") {
							throw mismatch(held, shown, at, position)
						}

						items[position] = makeString(held.normalize("NFC"))
					}

					return items
				}
			}

			if (item.kind === "boolean") {
				return (source, at) => {
					let count = source.length
					// oxlint-disable-next-line unicorn/no-new-array -- the length, as above
					let items: Array<EssenceValue> = new Array(count)

					for (let position = 0; position < count; position++) {
						let held = source[position]

						if (typeof held !== "boolean") {
							throw mismatch(held, shown, at, position)
						}

						items[position] = makeBoolean(held)
					}

					return items
				}
			}

			// Every other kind through its own converter.
			return (source, at) => {
				let count = source.length
				// oxlint-disable-next-line unicorn/no-new-array -- the length, as above
				let items: Array<EssenceValue> = new Array(count)

				for (let position = 0; position < count; position++) {
					items[position] = read(source[position], at, position)
				}

				return items
			}
		}

		function walkingList(read: Inbound, shown: string): Inbound {
			let makeList = core.bridge.list

			return walker(function* (value, at, step): Walk<EssenceValue> {
				if (!Array.isArray(value)) {
					throw mismatch(value, shown, at, step)
				}

				let inside: Path = { at, step }
				let count = value.length
				// oxlint-disable-next-line unicorn/no-new-array -- the answer's length
				let items: Array<EssenceValue> = new Array(count)

				for (let position = 0; position < count; position++) {
					let held = value[position]

					items[position] = (
						read.walks === true
							? yield read(held, inside, position)
							: read(held, inside, position)
					) as EssenceValue
				}

				return makeList(items)
			})
		}

		return {
			in(expected) {
				let shown = expected.shown
				let of = (expected as Extract<Descriptor, { kind: "list" }>).of
				let read = compileIn(of)

				if (read.walks === true) {
					return walkingList(read, shown)
				}

				let items = runIn(of)
				let makeList = core.bridge.list

				return (value, at, step) => {
					if (!Array.isArray(value)) {
						throw mismatch(value, shown, at, step)
					}

					// `bridge.list` copies its Array. A bridged constructor that
					// took ownership would let a host's own call share a run with
					// Essence.
					return makeList(items(value, { at, step }))
				}
			},
			out(expected) {
				let item = compileOut(
					(expected as Extract<Descriptor, { kind: "list" }>).of,
				)

				if (item.walks === true) {
					return walker(function* (value, at, step): Walk<unknown> {
						return hasTag(value, typeKey, "List")
							? yield* walkItems(value as object, at, step, item)
							: yield* walkJS(value, at, step, expected)
					})
				}

				return (value, at, step) =>
					hasTag(value, typeKey, "List")
						? itemsOf(
								value as object,
								at,
								step,
								item as Plain<unknown>,
							)
						: settledJS(value, at, step, expected)
			},
			walk: (value, at, step, expected) =>
				walkItems(value, at, step, core.out(listItemOf(expected))),
		}
	},
}

// A List's items, the front run backwards and then the back run, into an
// Array of this side's own. As in the runtime, the counts are fixed before the
// walk, since run Arrays are shared.
function itemsOf(
	value: object,
	at: Path | null,
	step: Step,
	item: Plain<unknown>,
): Array<unknown> {
	let list = value as ListBox
	let back = backRunSeenBy(list)
	let backCount = list.length ?? back.length
	let front = list.front
	let frontCount = front === undefined ? 0 : (list.frontLen ?? front.length)
	let total = frontCount + backCount
	// oxlint-disable-next-line unicorn/no-new-array -- the answer's length
	let items: Array<unknown> = new Array(total)
	let inside: Path = { at, step }

	for (let position = 0; position < total; position++) {
		items[position] = item(
			position < frontCount
				? front![frontCount - 1 - position]
				: back[position - frontCount],
			inside,
			position,
		)
	}

	return items
}

// The walking twin of `itemsOf`, for a shape whose items walk. See "Walking a
// recursive Type" in packages/runtime/src/boundary/DEVELOPMENT.md.
function* walkItems(
	value: object,
	at: Path | null,
	step: Step,
	item: Outbound,
): Walk<Array<unknown>> {
	let list = value as ListBox
	let back = backRunSeenBy(list)
	let backCount = list.length ?? back.length
	let front = list.front
	let frontCount = front === undefined ? 0 : (list.frontLen ?? front.length)
	let total = frontCount + backCount
	// oxlint-disable-next-line unicorn/no-new-array -- the answer's length
	let items: Array<unknown> = new Array(total)
	let inside: Path = { at, step }

	for (let position = 0; position < total; position++) {
		let held =
			position < frontCount
				? front![frontCount - 1 - position]
				: back[position - frontCount]

		items[position] =
			item.walks === true
				? yield item(held, inside, position)
				: item(held, inside, position)
	}

	return items
}

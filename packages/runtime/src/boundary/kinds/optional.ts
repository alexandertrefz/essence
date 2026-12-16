// Optionals across the boundary, spelled by absence: `undefined` or `null` is
// `#Empty`, and anything else is the item. See "Reading a Union" in
// packages/runtime/src/boundary/DEVELOPMENT.md.

import type { Kind } from "../core"
import type { Descriptor, EssenceValue } from "../descriptor"
import { EssenceMarshalError } from "../errors"
import {
	type Inbound,
	OPTIONAL_EMPTY,
	OPTIONAL_VALUE,
	type Walk,
	walker,
} from "../rules"
import {
	admitsAbsence,
	hasTag,
	isOptionalValue,
	nestedOptional,
	optionalItemOf,
	reachedInside,
} from "../shapes"

export const optionalKind: Kind = {
	name: "optional",
	install(core) {
		let { typeKey, compileIn, compileOut, mismatch, settledJS, walkJS } =
			core
		let makeCase = core.bridge.case

		function walkingOptional(item: Inbound, shown: string): Inbound {
			return walker(function* (value, at, step): Walk<EssenceValue> {
				if (value === undefined || value === null) {
					return makeCase(OPTIONAL_EMPTY)
				}

				try {
					return makeCase(OPTIONAL_VALUE, {
						item: (item.walks === true
							? yield item(value, at, step)
							: item(value, at, step)) as EssenceValue,
					})
				} catch (thrown) {
					if (!(thrown instanceof EssenceMarshalError)) {
						throw thrown
					}

					if (reachedInside(thrown, at, step)) {
						throw thrown
					}

					throw mismatch(value, shown, at, step)
				}
			})
		}

		return {
			in(described) {
				let expected = described as Extract<
					Descriptor,
					{ kind: "optional" }
				>
				let shown = expected.shown

				// `#Value(#Empty)` and `#Empty` would both be `undefined`, so
				// the shape compiles to a refusal, as in `walkJS`.
				if (admitsAbsence(expected.of)) {
					return (_value, at, step) => {
						throw nestedOptional(at, step)
					}
				}

				let rule = compileIn(expected.of)

				if (rule.walks === true) {
					return walkingOptional(rule, shown)
				}

				let item = rule

				return (value, at, step) => {
					if (value === undefined || value === null) {
						return makeCase(OPTIONAL_EMPTY)
					}

					try {
						return makeCase(OPTIONAL_VALUE, {
							item: item(value, at, step),
						})
					} catch (thrown) {
						if (!(thrown instanceof EssenceMarshalError)) {
							throw thrown
						}

						if (reachedInside(thrown, at, step)) {
							throw thrown
						}

						throw mismatch(value, shown, at, step)
					}
				}
			},
			out(described) {
				let expected = described as Extract<
					Descriptor,
					{ kind: "optional" }
				>
				let item = compileOut(expected.of)

				// The walk the value directs reads an Optional as this does.
				if (item.walks === true) {
					return walker((value, at, step) =>
						walkJS(value, at, step, expected),
					)
				}

				// Transparent: no Case in the answer, and no path segment.
				return (value, at, step) => {
					if (hasTag(value, typeKey, OPTIONAL_VALUE)) {
						let held = (value as { item: unknown }).item

						// `#Value(#Empty)` and `#Empty` would both be
						// `undefined`, so the pair is refused.
						if (isOptionalValue(held, typeKey)) {
							throw nestedOptional(at, step)
						}

						return item(held, at, step)
					}

					if (hasTag(value, typeKey, OPTIONAL_EMPTY)) {
						return undefined
					}

					return settledJS(value, at, step, expected)
				}
			},
			*walk(value, at, step, expected, tag) {
				if (tag === OPTIONAL_EMPTY) {
					return undefined
				}

				let item = (value as { item: unknown }).item

				if (isOptionalValue(item, typeKey)) {
					throw nestedOptional(at, step)
				}

				let read = core.out(
					expected === null ? null : optionalItemOf(expected),
				)

				return read.walks === true
					? yield read(item, at, step)
					: read(item, at, step)
			},
		}
	},
}

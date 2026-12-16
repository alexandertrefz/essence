// Rationals across the boundary: an `EssenceRational` out, and one, a bigint
// or a finite number in.

import type { Kind } from "../core"
import { EssenceRational } from "../rational"
import { answered } from "../rules"
import { hasTag } from "../shapes"

type Parts = { numerator: bigint; denominator: bigint }

export const rationalKind: Kind = {
	name: "rational",
	install(core) {
		let { typeKey, mismatch, settledJS } = core

		return {
			in(expected) {
				let shown = expected.shown
				let makeRational = core.bridge.rational

				return (value, at, step) => {
					if (value instanceof EssenceRational) {
						return makeRational(value.numerator, value.denominator)
					}

					if (typeof value === "bigint") {
						return makeRational(value, 1n)
					}

					if (typeof value === "number" && Number.isFinite(value)) {
						let exact = EssenceRational.fromNumber(value)

						return makeRational(exact.numerator, exact.denominator)
					}

					throw mismatch(value, shown, at, step)
				}
			},
			out: (expected) => (value, at, step) => {
				if (!hasTag(value, typeKey, "Rational")) {
					return settledJS(value, at, step, expected)
				}

				let parts = value as Parts

				return new EssenceRational(parts.numerator, parts.denominator)
			},
			walk: (value) =>
				answered(
					new EssenceRational(
						(value as Parts).numerator,
						(value as Parts).denominator,
					),
				),
			describe: (value) =>
				value instanceof EssenceRational
					? `the Rational ${value.toString()}`
					: null,
		}
	},
}

import {
	NANOSECONDS_PER_DAY,
	dateText,
	floorDivide,
	readDateTime,
	timeText,
} from "./calendar"
import { createInteger, type IntegerType } from "./Integer"
import { createEmpty, createValue, type OptionalType } from "./Optional"
import type { RecordType } from "./Record"
import { createString, type StringType } from "./String"
import { distinctRecord, typeKeySymbol } from "./type"

// The `Instant` Namespace, written in Essence in `Time.es` but for the epoch
// and its ISO 8601 forms. An Instant is a distinct Record holding nanoseconds
// since the Unix epoch. See "Namespace modules" in DEVELOPMENT.md.

export type InstantType = RecordType & { nanoseconds: IntegerType }

export function createInstant(nanoseconds: bigint): InstantType {
	return distinctRecord(["Instant"], {
		[typeKeySymbol]: "Record",
		nanoseconds: createInteger(nanoseconds),
	}) as InstantType
}

export const Epoch: InstantType = /* @__PURE__ */ createInstant(0n)

// `2026-12-15T09:30:00Z`, in UTC.
export function toString(self: InstantType): StringType {
	let nanoseconds = BigInt(self.nanoseconds.value)
	let days = floorDivide(nanoseconds, NANOSECONDS_PER_DAY)

	return createString(
		`${dateText(days)}T${timeText(nanoseconds - days * NANOSECONDS_PER_DAY)}Z`,
	)
}

// `2026-12-15T09:30:00Z`, or the date and time and an offset from UTC
// such as `+01:00`. Any other text answers empty.
export function parse(text: StringType): OptionalType<InstantType> {
	let match = /^(.*T.*?)(Z|[+-]\d{2}:\d{2})$/.exec(text.value)
	let wall = match === null ? null : readDateTime(match[1])

	if (match === null || wall === null) {
		return createEmpty()
	}

	let offset = 0n

	if (match[2] !== "Z") {
		let hours = BigInt(match[2].slice(1, 3))
		let minutes = BigInt(match[2].slice(4, 6))

		if (hours > 23n || minutes > 59n) {
			return createEmpty()
		}

		offset = (hours * 60n + minutes) * 60_000_000_000n
		offset = match[2].startsWith("-") ? -offset : offset
	}

	return createValue(createInstant(wall - offset))
}

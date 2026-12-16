import {
	NANOSECONDS_PER_DAY,
	NANOSECONDS_PER_SECOND,
	dateText,
	floorDivide,
	readDateTime,
	timeText,
} from "./calendar"
import { createDate, type DateType } from "./Date"
import { createInstant, type InstantType } from "./Instant"
import { createInteger, type IntegerType } from "./Integer"
import { createEmpty, createValue, type OptionalType } from "./Optional"
import type { RecordType } from "./Record"
import { createString, type StringType } from "./String"
import { createTime, type TimeType } from "./Time"
import { distinctRecord, typeKeySymbol } from "./type"
import { offsetSeconds, type ZoneType } from "./Zone"

// The `DateTime` Namespace, written in Essence in `Time.es` but for its
// calendar arithmetic and zone conversion. A DateTime is a distinct Record
// holding the wall clock's nanoseconds since 1970-01-01T00:00, as UTC would
// count them. See "Namespace modules" in DEVELOPMENT.md.

export type DateTimeType = RecordType & { nanoseconds: IntegerType }

export function createDateTime(nanoseconds: bigint): DateTimeType {
	return distinctRecord(["DateTime"], {
		[typeKeySymbol]: "Record",
		nanoseconds: createInteger(nanoseconds),
	}) as DateTimeType
}

function nanosecondsOf(self: DateTimeType): bigint {
	return BigInt(self.nanoseconds.value)
}

export function parse(text: StringType): OptionalType<DateTimeType> {
	let nanoseconds = readDateTime(text.value)

	return nanoseconds === null
		? createEmpty()
		: createValue(createDateTime(nanoseconds))
}

export function toString(self: DateTimeType): StringType {
	let nanoseconds = nanosecondsOf(self)
	let days = floorDivide(nanoseconds, NANOSECONDS_PER_DAY)

	return createString(
		`${dateText(days)}T${timeText(nanoseconds - days * NANOSECONDS_PER_DAY)}`,
	)
}

export function date(self: DateTimeType): DateType {
	return createDate(floorDivide(nanosecondsOf(self), NANOSECONDS_PER_DAY))
}

export function time(self: DateTimeType): TimeType {
	let nanoseconds = nanosecondsOf(self)

	return createTime(
		nanoseconds -
			floorDivide(nanoseconds, NANOSECONDS_PER_DAY) * NANOSECONDS_PER_DAY,
	)
}

// A wall-clock time names one Instant, two where the clocks were turned
// back, or none where they were turned forward. Two answer the earlier. In
// a gap the offset from before it applies, which lands as far past the gap
// as the time was into it. Temporal calls this choice "compatible".
export function instant(self: DateTimeType, zone: ZoneType): InstantType {
	let identifier = zone.identifier.value
	let wall = nanosecondsOf(self)
	let before = offsetSeconds(identifier, wall - NANOSECONDS_PER_DAY)
	let after = offsetSeconds(identifier, wall + NANOSECONDS_PER_DAY)
	let candidates = [before, after]
		.map((offset) => wall - offset * NANOSECONDS_PER_SECOND)
		.filter(
			(candidate) =>
				wall -
					offsetSeconds(identifier, candidate) *
						NANOSECONDS_PER_SECOND ===
				candidate,
		)
		.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))

	return createInstant(
		candidates[0] ?? wall - before * NANOSECONDS_PER_SECOND,
	)
}

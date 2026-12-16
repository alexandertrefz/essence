import {
	NANOSECONDS_PER_DAY,
	NANOSECONDS_PER_HOUR,
	NANOSECONDS_PER_MINUTE,
	NANOSECONDS_PER_SECOND,
	floorModulo,
	readTime,
	timeText,
} from "./calendar"
import type { DurationType } from "./Duration"
import { createInteger, type IntegerType } from "./Integer"
import { createEmpty, createValue, type OptionalType } from "./Optional"
import type { RecordType } from "./Record"
import { createString, type StringType } from "./String"
import { distinctRecord, typeKeySymbol } from "./type"

// The `Time` Namespace, written in Essence in `Time.es` but for its clock
// arithmetic. A Time is a distinct Record holding the nanoseconds since
// midnight, below one day's. See "Namespace modules" in DEVELOPMENT.md.

export type TimeType = RecordType & { nanoseconds: IntegerType }

export function createTime(nanoseconds: bigint): TimeType {
	return distinctRecord(["Time"], {
		[typeKeySymbol]: "Record",
		nanoseconds: createInteger(nanoseconds),
	}) as TimeType
}

function nanosecondsOf(self: TimeType): bigint {
	return BigInt(self.nanoseconds.value)
}

export const Midnight: TimeType = /* @__PURE__ */ createTime(0n)

// An hour past 23, or a minute or second past 59, answers empty.
export function of(
	hour: IntegerType,
	minute: IntegerType,
	second: IntegerType,
): OptionalType<TimeType> {
	let hours = BigInt(hour.value)
	let minutes = BigInt(minute.value)
	let seconds = BigInt(second.value)

	if (
		hours < 0n ||
		hours > 23n ||
		minutes < 0n ||
		minutes > 59n ||
		seconds < 0n ||
		seconds > 59n
	) {
		return createEmpty()
	}

	return createValue(
		createTime(
			hours * NANOSECONDS_PER_HOUR +
				minutes * NANOSECONDS_PER_MINUTE +
				seconds * NANOSECONDS_PER_SECOND,
		),
	)
}

export function parse(text: StringType): OptionalType<TimeType> {
	let nanoseconds = readTime(text.value)

	return nanoseconds === null
		? createEmpty()
		: createValue(createTime(nanoseconds))
}

export function toString(self: TimeType): StringType {
	return createString(timeText(nanosecondsOf(self)))
}

// The clock runs round past midnight, either way.
export function add(self: TimeType, duration: DurationType): TimeType {
	return createTime(
		floorModulo(
			nanosecondsOf(self) + BigInt(duration.nanoseconds.value),
			NANOSECONDS_PER_DAY,
		),
	)
}

export function hour(self: TimeType): IntegerType {
	return createInteger(nanosecondsOf(self) / NANOSECONDS_PER_HOUR)
}

export function minute(self: TimeType): IntegerType {
	return createInteger((nanosecondsOf(self) / NANOSECONDS_PER_MINUTE) % 60n)
}

export function second(self: TimeType): IntegerType {
	return createInteger((nanosecondsOf(self) / NANOSECONDS_PER_SECOND) % 60n)
}

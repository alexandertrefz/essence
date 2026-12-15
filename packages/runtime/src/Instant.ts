import { secondsText } from "./Duration"
import { createInteger, type IntegerType } from "./Integer"
import type { RecordType } from "./Record"
import { createString, type StringType } from "./String"
import { distinctRecord, typeKeySymbol } from "./type"

// The `Instant` Namespace, written in Essence in `Time.es` but for the epoch
// and its ISO 8601 form. An Instant is a distinct Record holding nanoseconds
// since the Unix epoch. See "Namespace modules" in DEVELOPMENT.md.

export type InstantType = RecordType & { nanoseconds: IntegerType }

const NANOSECONDS_PER_DAY = 86_400_000_000_000n

export function createInstant(nanoseconds: bigint): InstantType {
	return distinctRecord(["Instant"], {
		[typeKeySymbol]: "Record",
		nanoseconds: createInteger(nanoseconds),
	}) as InstantType
}

export const Epoch: InstantType = /* @__PURE__ */ createInstant(0n)

// `2026-12-15T09:30:00Z`, in UTC. The date is counted from the day number
// in bigints, so no year is out of range.
export function toString(self: InstantType): StringType {
	let nanoseconds = BigInt(self.nanoseconds.value)
	let days = floorDivide(nanoseconds, NANOSECONDS_PER_DAY)
	let inDay = nanoseconds - days * NANOSECONDS_PER_DAY
	let [year, month, day] = civilDate(days)
	let hours = inDay / 3_600_000_000_000n
	let minutes = (inDay / 60_000_000_000n) % 60n
	let seconds = secondsText(inDay % 60_000_000_000n)
	let yearText =
		year >= 0n && year <= 9999n
			? `${year}`.padStart(4, "0")
			: `${year < 0n ? "-" : "+"}${`${year < 0n ? -year : year}`.padStart(6, "0")}`

	// The whole seconds take two digits, as the hours and minutes do.
	let secondsPadded = seconds.replace(/^\d+/, (whole) =>
		whole.padStart(2, "0"),
	)

	return createString(
		`${yearText}-${two(month)}-${two(day)}T${two(hours)}:${two(minutes)}:${secondsPadded}Z`,
	)
}

function two(value: bigint): string {
	return `${value}`.padStart(2, "0")
}

function floorDivide(dividend: bigint, divisor: bigint): bigint {
	let quotient = dividend / divisor

	return quotient * divisor > dividend ? quotient - 1n : quotient
}

// The proleptic Gregorian date of a day counted from 1970-01-01, after Howard
// Hinnant's `civil_from_days`.
function civilDate(days: bigint): [bigint, bigint, bigint] {
	let shifted = days + 719_468n
	let era = floorDivide(shifted, 146_097n)
	let dayOfEra = shifted - era * 146_097n
	let yearOfEra =
		(dayOfEra -
			dayOfEra / 1_460n +
			dayOfEra / 36_524n -
			dayOfEra / 146_096n) /
		365n
	let dayOfYear =
		dayOfEra - (365n * yearOfEra + yearOfEra / 4n - yearOfEra / 100n)
	let monthIndex = (5n * dayOfYear + 2n) / 153n
	let day = dayOfYear - (153n * monthIndex + 2n) / 5n + 1n
	let month = monthIndex < 10n ? monthIndex + 3n : monthIndex - 9n
	let year = yearOfEra + era * 400n + (month <= 2n ? 1n : 0n)

	return [year, month, day]
}

import { createInteger, type IntegerType } from "./Integer"
import type { RecordType } from "./Record"
import { createString, type StringType } from "./String"
import { distinctRecord, typeKeySymbol } from "./type"

// The `Duration` Namespace, written in Essence in `Time.es` but for its ISO 8601
// form. A Duration is a distinct Record holding its nanoseconds.
// See "Namespace modules" in DEVELOPMENT.md.

export type DurationType = RecordType & { nanoseconds: IntegerType }

const NANOSECONDS_PER_SECOND = 1_000_000_000n

export function createDuration(nanoseconds: bigint): DurationType {
	return distinctRecord(["Duration"], {
		[typeKeySymbol]: "Record",
		nanoseconds: createInteger(nanoseconds),
	}) as DurationType
}

// `PT1H30M`, `PT1.5S`, `-PT2S`: each of hours, minutes and seconds where it is
// not zero, and `PT0S` for a zero length.
export function toString(self: DurationType): StringType {
	let nanoseconds = BigInt(self.nanoseconds.value)
	let sign = nanoseconds < 0n ? "-" : ""
	let left = nanoseconds < 0n ? -nanoseconds : nanoseconds
	let hours = left / (3600n * NANOSECONDS_PER_SECOND)

	left -= hours * 3600n * NANOSECONDS_PER_SECOND

	let minutes = left / (60n * NANOSECONDS_PER_SECOND)

	left -= minutes * 60n * NANOSECONDS_PER_SECOND

	let parts = [
		hours === 0n ? "" : `${hours}H`,
		minutes === 0n ? "" : `${minutes}M`,
		left === 0n ? "" : `${secondsText(left)}S`,
	].join("")

	return createString(`${sign}PT${parts === "" ? "0S" : parts}`)
}

// Whole seconds, and the fraction with its trailing zeros dropped.
export function secondsText(nanoseconds: bigint): string {
	let whole = nanoseconds / NANOSECONDS_PER_SECOND
	let fraction = (nanoseconds % NANOSECONDS_PER_SECOND)
		.toString()
		.padStart(9, "0")
		.replace(/0+$/, "")

	return fraction === "" ? `${whole}` : `${whole}.${fraction}`
}

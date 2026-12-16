import { NANOSECONDS_PER_SECOND, floorDivide } from "./calendar"
import { createDuration, type DurationType } from "./Duration"
import type { InstantType } from "./Instant"
import { createEmpty, createValue, type OptionalType } from "./Optional"
import type { RecordType } from "./Record"
import { createString, type StringType } from "./String"
import { distinctRecord, typeKeySymbol } from "./type"

// The `Zone` Namespace, written in Essence in `Time.es` but for reading the
// host's zone database through `Intl`. A Zone is a distinct Record holding
// its IANA identifier. See "Namespace modules" in DEVELOPMENT.md.

export type ZoneType = RecordType & { identifier: StringType }

export function createZone(identifier: string): ZoneType {
	return distinctRecord(["Zone"], {
		[typeKeySymbol]: "Record",
		identifier: createString(identifier),
	}) as ZoneType
}

export const Utc: ZoneType = /* @__PURE__ */ createZone("UTC")

// A formatter per identifier, since building one is the costly part.
const formatters = new Map<string, Intl.DateTimeFormat>()

function formatterFor(identifier: string): Intl.DateTimeFormat {
	let formatter = formatters.get(identifier)

	if (formatter === undefined) {
		formatter = new Intl.DateTimeFormat("en-US", {
			timeZone: identifier,
			hourCycle: "h23",
			era: "short",
			year: "numeric",
			month: "numeric",
			day: "numeric",
			hour: "numeric",
			minute: "numeric",
			second: "numeric",
		})
		formatters.set(identifier, formatter)
	}

	return formatter
}

// The identifier as the host's database spells it, so `europe/berlin` and
// `Europe/Berlin` name one Zone. Text the database does not know answers
// empty.
export function named(identifier: StringType): OptionalType<ZoneType> {
	try {
		let canonical = formatterFor(identifier.value).resolvedOptions()
			.timeZone

		return createValue(createZone(canonical))
	} catch {
		return createEmpty()
	}
}

// `Intl` reads the milliseconds a JavaScript `Date` holds, which run out
// near the year 275760. Zones moved their clocks only within years 1 to
// 9999, so an Instant outside them reads the offset at the nearer end.
const EARLIEST_MILLISECONDS = -62_135_596_800_000
const LATEST_MILLISECONDS = 253_402_300_799_000

// The wall clock's lead over UTC at an Instant, in whole seconds.
export function offsetSeconds(identifier: string, nanoseconds: bigint): bigint {
	if (identifier === "UTC") {
		return 0n
	}

	let milliseconds = Number(floorDivide(nanoseconds, 1_000_000n))
	let clamped = Math.min(
		Math.max(milliseconds, EARLIEST_MILLISECONDS),
		LATEST_MILLISECONDS,
	)
	let utcSeconds = Math.floor(clamped / 1000)
	let parts: Record<string, string> = {}

	for (let part of formatterFor(identifier).formatToParts(
		utcSeconds * 1000,
	)) {
		parts[part.type] = part.value
	}

	let year = Number(parts.year)
	let wallYear = parts.era === "BC" || parts.era === "B" ? 1 - year : year
	let wall = Date.UTC(
		wallYear,
		Number(parts.month) - 1,
		Number(parts.day),
		Number(parts.hour),
		Number(parts.minute),
		Number(parts.second),
	)

	// `Date.UTC` reads a two-digit year as 1900 and up.
	if (wallYear >= 0 && wallYear < 100) {
		let date = new Date(wall)

		date.setUTCFullYear(wallYear)
		wall = date.getTime()
	}

	return BigInt(wall / 1000 - utcSeconds)
}

// How far the zone's wall clock is ahead of UTC at the Instant. A zone west
// of Greenwich answers a negative length.
export function offset(self: ZoneType, instant: InstantType): DurationType {
	let seconds = offsetSeconds(
		self.identifier.value,
		BigInt(instant.nanoseconds.value),
	)

	return createDuration(seconds * NANOSECONDS_PER_SECOND)
}

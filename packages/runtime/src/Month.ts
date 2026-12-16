import { typeKeySymbol } from "./type"

// A builtin Choice. Its `number` Method is written in Essence in `Time.es`.
// See "Builtin Choices" in DEVELOPMENT.md.
export const monthNames = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
] as const

export type MonthType = {
	[typeKeySymbol]: `Month#${(typeof monthNames)[number]}`
}

// The Month of its number, 1 for January.
export function monthOf(number: bigint): MonthType {
	return { [typeKeySymbol]: `Month#${monthNames[Number(number) - 1]}` }
}

// The number of a Month, 1 for January.
export function monthNumber(month: MonthType): bigint {
	let name = month[typeKeySymbol].slice("Month#".length)

	return BigInt(monthNames.indexOf(name as (typeof monthNames)[number]) + 1)
}

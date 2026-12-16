import { typeKeySymbol } from "./type"

// A builtin Choice. Its `number` Method is written in Essence in `Time.es`.
// See "Builtin Choices" in DEVELOPMENT.md.
export const weekdayNames = [
	"Monday",
	"Tuesday",
	"Wednesday",
	"Thursday",
	"Friday",
	"Saturday",
	"Sunday",
] as const

export type WeekdayType = {
	[typeKeySymbol]: `Weekday#${(typeof weekdayNames)[number]}`
}

// The Weekday of its ISO 8601 number, 1 for Monday.
export function weekdayOf(number: bigint): WeekdayType {
	return { [typeKeySymbol]: `Weekday#${weekdayNames[Number(number) - 1]}` }
}

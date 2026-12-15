import { typeKeySymbol } from "./type"

// A builtin Choice. Every Method on it is written in Essence in `Time.es`.
// See "Builtin Choices" in DEVELOPMENT.md.
export type NanosecondsType = { [typeKeySymbol]: "TimeUnit#Nanoseconds" }
export type MicrosecondsType = { [typeKeySymbol]: "TimeUnit#Microseconds" }
export type MillisecondsType = { [typeKeySymbol]: "TimeUnit#Milliseconds" }
export type SecondsType = { [typeKeySymbol]: "TimeUnit#Seconds" }
export type MinutesType = { [typeKeySymbol]: "TimeUnit#Minutes" }
export type HoursType = { [typeKeySymbol]: "TimeUnit#Hours" }
export type TimeUnitType =
	| NanosecondsType
	| MicrosecondsType
	| MillisecondsType
	| SecondsType
	| MinutesType
	| HoursType

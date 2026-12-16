import { typeKeySymbol } from "./type"

// A builtin Choice, the unit a `Date` is moved and measured in.
// See "Builtin Choices" in DEVELOPMENT.md.
export type CalendarUnitType = {
	[typeKeySymbol]: `CalendarUnit#${"Days" | "Weeks" | "Months" | "Years"}`
}

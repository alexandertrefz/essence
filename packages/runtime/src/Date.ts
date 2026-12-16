import {
	addMonths,
	civilDate,
	dateText,
	daysFromCivil,
	daysInMonth,
	floorModulo,
	monthsBetween,
	readDate,
} from "./calendar"
import type { CalendarUnitType } from "./CalendarUnit"
import { createInteger, type IntegerType } from "./Integer"
import { monthNumber, monthOf, type MonthType } from "./Month"
import { createEmpty, createValue, type OptionalType } from "./Optional"
import type { RecordType } from "./Record"
import { createString, type StringType } from "./String"
import { distinctRecord, typeKeySymbol } from "./type"
import { weekdayOf, type WeekdayType } from "./Weekday"

// The `Date` Namespace, written in Essence in `Time.es` but for the calendar
// arithmetic. A Date is a distinct Record holding its day, counted from
// 1970-01-01. See "Namespace modules" in DEVELOPMENT.md.

export type DateType = RecordType & { days: IntegerType }

export function createDate(days: bigint): DateType {
	return distinctRecord(["Date"], {
		[typeKeySymbol]: "Record",
		days: createInteger(days),
	}) as DateType
}

function daysOf(self: DateType): bigint {
	return BigInt(self.days.value)
}

// A day the month does not have answers empty, as does a day below 1.
export function of(
	year: IntegerType,
	month: MonthType,
	day: IntegerType,
): OptionalType<DateType> {
	let yearValue = BigInt(year.value)
	let monthValue = monthNumber(month)
	let dayValue = BigInt(day.value)

	if (dayValue < 1n || dayValue > daysInMonth(yearValue, monthValue)) {
		return createEmpty()
	}

	return createValue(
		createDate(daysFromCivil(yearValue, monthValue, dayValue)),
	)
}

export function parse(text: StringType): OptionalType<DateType> {
	let days = readDate(text.value)

	return days === null ? createEmpty() : createValue(createDate(days))
}

export function toString(self: DateType): StringType {
	return createString(dateText(daysOf(self)))
}

// Days and weeks move by a fixed count of days. Months and years hold the
// day to the last one of the month they land in.
export function add(
	self: DateType,
	count: IntegerType,
	unit: CalendarUnitType,
): DateType {
	let days = daysOf(self)
	let amount = BigInt(count.value)

	switch (unit[typeKeySymbol]) {
		case "CalendarUnit#Days":
			return createDate(days + amount)
		case "CalendarUnit#Weeks":
			return createDate(days + amount * 7n)
		case "CalendarUnit#Months":
			return createDate(addMonths(days, amount))
		case "CalendarUnit#Years":
			return createDate(addMonths(days, amount * 12n))
	}
}

// Whole units only, counted towards zero, so the answer is negative when the
// other Date is the earlier one.
export function until(
	self: DateType,
	other: DateType,
	unit: CalendarUnitType,
): IntegerType {
	let from = daysOf(self)
	let to = daysOf(other)

	switch (unit[typeKeySymbol]) {
		case "CalendarUnit#Days":
			return createInteger(to - from)
		case "CalendarUnit#Weeks":
			return createInteger((to - from) / 7n)
		case "CalendarUnit#Months":
			return createInteger(monthsBetween(from, to))
		case "CalendarUnit#Years":
			return createInteger(monthsBetween(from, to) / 12n)
	}
}

export function year(self: DateType): IntegerType {
	return createInteger(civilDate(daysOf(self))[0])
}

export function month(self: DateType): MonthType {
	return monthOf(civilDate(daysOf(self))[1])
}

export function day(self: DateType): IntegerType {
	return createInteger(civilDate(daysOf(self))[2])
}

// 1970-01-01 was a Thursday, the fourth day of an ISO 8601 week.
export function weekday(self: DateType): WeekdayType {
	return weekdayOf(floorModulo(daysOf(self) + 3n, 7n) + 1n)
}

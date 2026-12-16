// The proleptic Gregorian calendar the `Date`, `Time`, `DateTime` and
// `Instant` natives share. Every count is a bigint, so no year is out of
// range. Days are counted from 1970-01-01, and nanoseconds from its midnight.

export const NANOSECONDS_PER_SECOND = 1_000_000_000n
export const NANOSECONDS_PER_MINUTE = 60n * NANOSECONDS_PER_SECOND
export const NANOSECONDS_PER_HOUR = 60n * NANOSECONDS_PER_MINUTE
export const NANOSECONDS_PER_DAY = 24n * NANOSECONDS_PER_HOUR

export function floorDivide(dividend: bigint, divisor: bigint): bigint {
	let quotient = dividend / divisor

	return quotient * divisor > dividend ? quotient - 1n : quotient
}

// The remainder that keeps the divisor's sign, so a time of day before the
// epoch still counts forward from its midnight.
export function floorModulo(dividend: bigint, divisor: bigint): bigint {
	return dividend - floorDivide(dividend, divisor) * divisor
}

// The date of a day counted from 1970-01-01, after Howard Hinnant's
// `civil_from_days`. The month counts from 1.
export function civilDate(days: bigint): [bigint, bigint, bigint] {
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

// The day counted from 1970-01-01 of a date, after Howard Hinnant's
// `days_from_civil`. The date must exist.
export function daysFromCivil(
	year: bigint,
	month: bigint,
	day: bigint,
): bigint {
	let shiftedYear = month <= 2n ? year - 1n : year
	let era = floorDivide(shiftedYear, 400n)
	let yearOfEra = shiftedYear - era * 400n
	let dayOfYear =
		(153n * (month > 2n ? month - 3n : month + 9n) + 2n) / 5n + day - 1n
	let dayOfEra =
		yearOfEra * 365n + yearOfEra / 4n - yearOfEra / 100n + dayOfYear

	return era * 146_097n + dayOfEra - 719_468n
}

export function isLeapYear(year: bigint): boolean {
	return year % 4n === 0n && (year % 100n !== 0n || year % 400n === 0n)
}

export function daysInMonth(year: bigint, month: bigint): bigint {
	if (month === 2n) {
		return isLeapYear(year) ? 29n : 28n
	}

	return month === 4n || month === 6n || month === 9n || month === 11n
		? 30n
		: 31n
}

// The date a number of months on. Its day is held to the last of the month
// it lands in, so a month after 31 January is 28 or 29 February.
export function addMonths(days: bigint, months: bigint): bigint {
	let [year, month, day] = civilDate(days)
	let index = year * 12n + (month - 1n) + months
	let newYear = floorDivide(index, 12n)
	let newMonth = index - newYear * 12n + 1n
	let lastDay = daysInMonth(newYear, newMonth)

	return daysFromCivil(newYear, newMonth, day < lastDay ? day : lastDay)
}

// The whole months from one day to another, counted towards zero. A month
// counts once adding it does not pass the other day.
export function monthsBetween(from: bigint, to: bigint): bigint {
	let [fromYear, fromMonth] = civilDate(from)
	let [toYear, toMonth] = civilDate(to)
	let months = (toYear - fromYear) * 12n + (toMonth - fromMonth)

	if (months > 0n && addMonths(from, months) > to) {
		return months - 1n
	}

	if (months < 0n && addMonths(from, months) < to) {
		return months + 1n
	}

	return months
}

export function two(value: bigint): string {
	return `${value}`.padStart(2, "0")
}

// Four digits for the years 0 to 9999, and a sign with six digits outside
// them, as ISO 8601's extended years are written.
export function yearText(year: bigint): string {
	if (year >= 0n && year <= 9999n) {
		return `${year}`.padStart(4, "0")
	}

	let digits = `${year < 0n ? -year : year}`.padStart(6, "0")

	return `${year < 0n ? "-" : "+"}${digits}`
}

export function dateText(days: bigint): string {
	let [year, month, day] = civilDate(days)

	return `${yearText(year)}-${two(month)}-${two(day)}`
}

// `09:30:00`, with the seconds' fraction only where it is not zero.
export function timeText(nanoseconds: bigint): string {
	let hours = nanoseconds / NANOSECONDS_PER_HOUR
	let minutes = (nanoseconds / NANOSECONDS_PER_MINUTE) % 60n
	let inMinute = nanoseconds % NANOSECONDS_PER_MINUTE
	let whole = inMinute / NANOSECONDS_PER_SECOND
	let fraction = (inMinute % NANOSECONDS_PER_SECOND)
		.toString()
		.padStart(9, "0")
		.replace(/0+$/, "")

	return `${two(hours)}:${two(minutes)}:${two(whole)}${fraction === "" ? "" : `.${fraction}`}`
}

// The day of a written date, or null when the text is no date or names a
// day the month does not have. A year is four digits, or a sign and six.
export function readDate(text: string): bigint | null {
	let match = /^(\d{4}|[+-]\d{6})-(\d{2})-(\d{2})$/.exec(text)

	if (match === null || match[1] === "-000000") {
		return null
	}

	let year = BigInt(match[1])
	let month = BigInt(match[2])
	let day = BigInt(match[3])

	if (
		month < 1n ||
		month > 12n ||
		day < 1n ||
		day > daysInMonth(year, month)
	) {
		return null
	}

	return daysFromCivil(year, month, day)
}

// The nanoseconds since midnight of a written time, or null when the text
// is no time. The seconds and their fraction can be left out.
export function readTime(text: string): bigint | null {
	let match = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?$/.exec(text)

	if (match === null) {
		return null
	}

	let hours = BigInt(match[1])
	let minutes = BigInt(match[2])
	let seconds = BigInt(match[3] ?? "0")
	let fraction = BigInt((match[4] ?? "").padEnd(9, "0"))

	if (hours > 23n || minutes > 59n || seconds > 59n) {
		return null
	}

	return (
		hours * NANOSECONDS_PER_HOUR +
		minutes * NANOSECONDS_PER_MINUTE +
		seconds * NANOSECONDS_PER_SECOND +
		fraction
	)
}

// The wall-clock nanoseconds of a written date and time, joined by `T`.
export function readDateTime(text: string): bigint | null {
	let separator = text.indexOf("T")

	if (separator === -1) {
		return null
	}

	let days = readDate(text.slice(0, separator))
	let time = readTime(text.slice(separator + 1))

	return days === null || time === null
		? null
		: days * NANOSECONDS_PER_DAY + time
}

import type { Drawing } from "./spinner"
import type { LiveRegion } from "./terminal"
import type { Palette } from "./theme"

// The rows of a list that is drawn while it fills, and that its report then takes
// the place of without a line moving.
export class LiveRows {
	private region: LiveRegion
	private palette: Palette
	// The lines of the report that left the region, which are on the screen for good.
	private printed: Array<string> = []

	constructor(region: LiveRegion, palette: Palette) {
		this.region = region
		this.palette = palette
	}

	// How many of the report's lines are on the screen already.
	get count(): number {
		return this.printed.length
	}

	// The rows that fit on the screen over `foot`. Where there are more, those at
	// the top leave the region once they are final, and the report goes on after
	// them. `isFinal` is asked for a row only once those before it are final.
	draw({
		heading,
		foot,
		length,
		row,
		isFinal,
	}: {
		heading: Array<string>
		foot: Array<string>
		length: number
		row: (position: number) => string
		isFinal: (position: number) => boolean
	}): Drawing {
		let region = this.region
		let left = heading.slice(this.printed.length)
		let space = Math.max(1, region.room - region.rowsOf([...left, ...foot]))
		let next = Math.max(0, this.printed.length - heading.length)
		let above: Array<string> = []

		while (length - next > space && isFinal(next)) {
			above.push(row(next))
			next += 1
		}

		let rows: Array<string> = []

		for (
			let position = next;
			position < Math.min(length, next + space);
			position += 1
		) {
			rows.push(row(position))
		}

		// A row wider than the window takes more than one line of it.
		while (region.rowsOf(rows) > space && isFinal(next)) {
			above.push(rows.shift() as string)
			next += 1
		}

		if (region.rowsOf(rows) > space || length - next > rows.length) {
			while (rows.length > 0 && region.rowsOf(rows) >= space) {
				rows.pop()
			}

			rows.push(
				`    ${this.palette.chrome(
					`… ${length - next - rows.length} more`,
				)}`,
			)
		}

		if (above.length > 0) {
			above.unshift(...left)
			left = []
			this.printed.push(...above)
		}

		return { above, lines: [...left, ...rows, ...foot] }
	}
}

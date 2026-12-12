import type { common } from "@essence-lang/interfaces"

// Compared by value, since nothing guarantees two equal Positions are one
// object.
export function samePosition(
	left: common.Position,
	right: common.Position,
): boolean {
	return (
		sameStart(left, right) &&
		left.end.line === right.end.line &&
		left.end.column === right.end.column
	)
}

export function sameStart(
	left: common.Position,
	right: common.Position,
): boolean {
	return (
		left.start.line === right.start.line &&
		left.start.column === right.start.column
	)
}

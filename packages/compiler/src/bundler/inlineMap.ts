import type { RawSourceMap } from "source-map"

// A source map written into the last line of the bundle it belongs to.

export const inlineMapPrefix =
	"//# sourceMappingURL=data:application/json;base64,"

// The map, and where its comment starts. Null for a bundle without one.
export function readInlineMap(
	code: string,
): { start: number; raw: RawSourceMap } | null {
	let start = code.lastIndexOf(inlineMapPrefix)

	if (start === -1) {
		return null
	}

	let encoded = code.slice(start + inlineMapPrefix.length).trimEnd()

	return {
		start,
		raw: JSON.parse(
			Buffer.from(encoded, "base64").toString("utf-8"),
		) as RawSourceMap,
	}
}

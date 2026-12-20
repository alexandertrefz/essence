import { demangleName } from "../rewriter/names"
import { readInlineMap } from "./inlineMap"

// A JavaScript stack out of a bundle, read as Essence. Frames without a mapping
// are the runtime's and the standard library's, and are left out.

// Line and column count from 1, as a Position does. A function without a name has
// none here either.
export type EssenceFrame = {
	name: string | null
	file: string
	line: number
	column: number
}

// `at name (place)` or `at place`. Node writes a place as a URL, Bun as a path.
const framePattern = /^\s+at (?:async )?(?:(.+) \()?(.+):(\d+):(\d+)\)?$/

const functionHead = /^\s*(?:async )?function\b/

// Reads the stacks of one bundle. `fileName` ends the path it was imported from.
export async function stackReader(
	code: string,
	fileName: string,
): Promise<(stack: string) => Array<EssenceFrame>> {
	let map = readInlineMap(code)

	if (map === null) {
		return () => []
	}

	// Loaded on first use, since most runs throw nothing.
	let { SourceMapConsumer } = await import("source-map")
	let consumer = new SourceMapConsumer(map.raw)
	let columns = new Map<number, Array<number>>()

	consumer.eachMapping(({ generatedLine, generatedColumn, originalLine }) => {
		if (originalLine === null) {
			return
		}

		let known = columns.get(generatedLine) ?? []

		known.push(generatedColumn)
		columns.set(generatedLine, known)
	})

	// The last mapped place of the line at or before the column, since a mapping
	// ends behind its name.
	let originalOf = (line: number, column: number) => {
		let mapped = columns.get(line)?.findLast((each) => each <= column)

		return mapped === undefined
			? null
			: consumer.originalPositionFor({ line, column: mapped })
	}

	let generated = code.slice(0, map.start).split("\n")

	return (stack) => {
		let frames = stack.split("\n").flatMap((text) => {
			let [, name = "", place = "", line, column] =
				framePattern.exec(text) ?? []

			if (!place.replaceAll("\\", "/").endsWith(fileName)) {
				return []
			}

			// Node runs out of stack at the head of a function, which is no call.
			if (functionHead.test(generated[Number(line) - 1] ?? "")) {
				return []
			}

			return [
				{
					name: functionNameOf(name),
					original: originalOf(Number(line), Number(column) - 1),
				},
			]
		})

		return presented(frames)
	}
}

type ReadFrame = {
	name: string | null
	original: {
		source: string | null
		line: number | null
		column: number | null
	} | null
}

function presented(frames: Array<ReadFrame>): Array<EssenceFrame> {
	let shown: Array<EssenceFrame> = []

	for (let [index, { name, original }] of frames.entries()) {
		if (original === null || original.source === null) {
			continue
		}

		// A nameless frame right on top of one of the same file is a `match`, and
		// takes its caller's name. The debugger reads a stack the same way.
		let caller = frames[index + 1]
		let isMatch =
			name === null && caller?.original?.source === original.source
		let frame = {
			name: isMatch ? (caller?.name ?? null) : name,
			file: original.source,
			line: original.line ?? 1,
			column: (original.column ?? 0) + 1,
		}
		let last = shown.at(-1)

		// The caller of a `match` and a recursion both repeat a function. A
		// recursion repeats the line too, and is said once.
		if (
			last !== undefined &&
			last.name === frame.name &&
			last.file === frame.file &&
			last.line === frame.line
		) {
			continue
		}

		shown.push(frame)
	}

	return shown
}

// An engine may write `Object.run [as run]` for `run`, and `<anonymous>` for a
// function without a name.
function functionNameOf(written: string): string | null {
	let name = written.replace(/ \[as .*\]$/, "").replace(/^.*\./, "")

	return name === "" || name === "<anonymous>" ? null : demangleName(name)
}

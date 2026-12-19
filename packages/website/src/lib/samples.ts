/*
 * The Essence samples on a documentation page, read one way for both readers:
 * the Shiki transformer in `astro.config.ts` and `tests/docsExamples.spec.ts`.
 *
 * A sample may open with one marker line, for the gate rather than the reader:
 *
 *   // fragment       the block is shown and never compiled, such as a
 *                    signature;
 *   // file: Name.es  the block is one file of several, which the blocks beside
 *                    it import by that name.
 *
 * A `js` block that opens with `// file: name.js` is a JavaScript file the
 * samples import with `from javascript`. It is written beside them and shown
 * as it stands.
 *
 * The published page hides the line and captions a named file. A `// …` comment
 * ending a `terminal::print` line stays, since it shows the output.
 *
 * Most samples are programs whose frame says nothing: host imports and the
 * `implementation` block. The page folds that frame. A fence opened with
 * ```` ```essence whole ```` starts with it shown, for a program a reader is
 * told to save or that the text cites by line.
 *
 * Nothing here imports Astro or Shiki, so the root `tsc` program can check it
 * on a fresh clone.
 */

export const FRAGMENT_MARKER = "// fragment"

const FILE_MARKER = /^\/\/ file: (\S+\.es)$/

/** What a block's first line says about it, and the block without that line. */
export interface SampleMarker {
	/** The source as a reader sees it and the formatter holds it. */
	code: string
	fragment: boolean
	/** The file name sibling blocks import this one by. */
	file: string | undefined
}

export interface Sample extends SampleMarker {
	/** The page line the opening fence is on, counted from 1. */
	line: number
	/**
	 * What the program prints, one entry per `terminal::print(…)` or
	 * `Terminal.inspect(…)` line that ends in a `// …` comment, in source order.
	 */
	expected: Array<string>
}

export function readSampleMarker(code: string): SampleMarker {
	let newline = code.indexOf("\n")
	let firstLine = (newline === -1 ? code : code.slice(0, newline)).trim()
	let rest = newline === -1 ? "" : code.slice(newline + 1)

	if (firstLine === FRAGMENT_MARKER) {
		return { code: rest, fragment: true, file: undefined }
	}

	let named = FILE_MARKER.exec(firstLine)

	if (named !== null) {
		return { code: rest, fragment: false, file: named[1] }
	}

	return { code, fragment: false, file: undefined }
}

/** How many lines of a program are its frame, before and after the body. */
export interface ProgramFrame {
	head: number
	tail: number
}

const HOST_IMPORTS = /^import \{\n(?:\tfrom host \{[^}]*\}\n)+\}\n\n/

const IMPLEMENTATION = "implementation {\n"

/**
 * The frame of a program that is one `implementation` block, with nothing but
 * host imports above it. Any other import or section is part of what a sample
 * shows, so a program with one has no frame to fold.
 */
export function programFrame(code: string): ProgramFrame | undefined {
	let imports = HOST_IMPORTS.exec(code)?.[0] ?? ""
	let program = code.slice(imports.length).trimEnd()

	if (!program.startsWith(IMPLEMENTATION) || !program.endsWith("\n}")) {
		return undefined
	}

	let body = program.slice(IMPLEMENTATION.length, -"\n}".length).split("\n")

	// A line at the margin is another section or the rest of a String, and
	// neither can lose an indent.
	if (body.some((line) => line !== "" && !line.startsWith("\t"))) {
		return undefined
	}

	return { head: imports.split("\n").length, tail: 1 }
}

// The pages open every Essence fence at a line's start.
const ESSENCE_FENCE = /```essence[^\n]*\n([\s\S]*?)```/g

const EXPECTED_OUTPUT =
	/(?:terminal::print|Terminal\.inspect)\(.*\)\s*\/\/ (.*)$/

// A JavaScript block that opens with `// file: name.js` is a file the Essence
// samples beside it import with `from javascript`.
const JAVASCRIPT_FENCE = /```js[^\n]*\n\/\/ file: (\S+\.js)\n([\s\S]*?)```/g

/** The named JavaScript files on a page, by file name. */
export function javascriptFiles(page: string): Map<string, string> {
	return new Map(
		[...page.matchAll(JAVASCRIPT_FENCE)].map((match) => [
			match[1] as string,
			match[2] as string,
		]),
	)
}

export function essenceSamples(page: string): Array<Sample> {
	return [...page.matchAll(ESSENCE_FENCE)].map((match) => {
		let marker = readSampleMarker(match[1] as string)

		return {
			...marker,
			line: page.slice(0, match.index).split("\n").length,
			expected: marker.code
				.split("\n")
				.map((line) => EXPECTED_OUTPUT.exec(line)?.[1]?.trim())
				.filter((text) => text !== undefined),
		}
	})
}

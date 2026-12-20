import { readFileSync } from "node:fs"

import type { RawSourceMap } from "source-map"
import { SourceMapConsumer } from "source-map"

import { realPath } from "./clientPaths"

// The bundle's map, asked where a source line landed in the bundle and where
// a bundle position came from. `.es` lines are 1-based and columns 0-based, as
// the source-map library has them; generated positions are CDP's, 0-based.

export type GeneratedPosition = {
	line: number
	column: number
}

export type OriginalPosition = {
	source: string
	line: number
	column: number
}

export class BundleMap {
	private consumer: SourceMapConsumer
	readonly sources: Array<string>
	private knownColumns: Map<number, Array<number>> | null = null

	constructor(raw: RawSourceMap) {
		this.consumer = new SourceMapConsumer(raw)
		this.sources = [...raw.sources]
	}

	// Null when the bundle has no map beside it. Such a session still runs,
	// but binds no breakpoints and maps no frames.
	static load(bundlePath: string): BundleMap | null {
		try {
			return new BundleMap(
				JSON.parse(
					readFileSync(`${bundlePath}.map`, "utf-8"),
				) as RawSourceMap,
			)
		} catch {
			return null
		}
	}

	// The map a script carries in its own text. Null where it has none, or one that
	// names no Essence.
	static inline(sourceMapUrl: string): BundleMap | null {
		let [, data] = /^data:application\/json[^,]*;base64,(.*)$/s.exec(
			sourceMapUrl,
		) ?? [null, null]

		if (data == null) {
			return null
		}

		try {
			let raw = JSON.parse(
				Buffer.from(data, "base64").toString("utf-8"),
			) as RawSourceMap

			return raw.sources.some((source) => source?.endsWith(".es"))
				? new BundleMap(raw)
				: null
		} catch {
			return null
		}
	}

	// The map's sources are absolute paths, and a client may reach a file through
	// a symlink, so the real paths are compared.
	sourceFor(clientPath: string): string | null {
		let real = realPath(clientPath)

		return this.sources.find((source) => realPath(source) === real) ?? null
	}

	generatedPositionFor(
		source: string,
		line: number,
	): GeneratedPosition | null {
		// `LEAST_UPPER_BOUND` slides a breakpoint on a blank or comment line
		// to the next statement; `GREATEST_LOWER_BOUND` catches a line after
		// the last one.
		for (let bias of [
			SourceMapConsumer.LEAST_UPPER_BOUND,
			SourceMapConsumer.GREATEST_LOWER_BOUND,
		]) {
			let position = this.consumer.generatedPositionFor({
				source,
				line,
				column: 0,
				bias,
			})

			if (position.line !== null) {
				return {
					line: position.line - 1,
					column: position.column ?? 0,
				}
			}
		}

		return null
	}

	// The compiler's own maps end a mapping behind its name, and V8 says that a
	// `return` is left there. So the last place of the line that has one counts.
	originalPositionFor(position: GeneratedPosition): OriginalPosition | null {
		let line = position.line + 1
		let original = this.consumer.originalPositionFor({
			line,
			column: position.column,
		})

		if (original.source === null) {
			let column = this.mappedColumns
				.get(position.line)
				?.findLast((each) => each <= position.column)

			if (column !== undefined) {
				original = this.consumer.originalPositionFor({ line, column })
			}
		}

		if (original.source === null || original.line === null) {
			return null
		}

		return {
			source: original.source,
			line: original.line,
			column: original.column ?? 0,
		}
	}

	// Where a mapping to a source starts, by the generated line.
	private get mappedColumns(): Map<number, Array<number>> {
		if (this.knownColumns === null) {
			let columns = new Map<number, Array<number>>()

			this.eachMapping(({ source, generatedLine, generatedColumn }) => {
				if (source !== null) {
					let known = columns.get(generatedLine) ?? []

					known.push(generatedColumn)
					columns.set(generatedLine, known)
				}
			})
			this.knownColumns = columns
		}

		return this.knownColumns
	}

	// The Essence text of a source, which the compiler puts into the map.
	sourceText(source: string): string | null {
		return this.consumer.sourceContentFor(source, true) ?? null
	}

	// Every mapping of the bundle, with 0-based generated lines, from which
	// stepping derives its blackboxed ranges.
	eachMapping(
		visit: (mapping: {
			generatedLine: number
			generatedColumn: number
			source: string | null
			originalLine: number | null
			name: string | null
		}) => void,
	): void {
		this.consumer.eachMapping((mapping) => {
			visit({
				generatedLine: mapping.generatedLine - 1,
				generatedColumn: mapping.generatedColumn,
				// The library names the source of one that maps to nothing `.`.
				source: mapping.originalLine === null ? null : mapping.source,
				originalLine: mapping.originalLine,
				name: mapping.name ?? null,
			})
		})
	}
}

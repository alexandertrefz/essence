import { generate } from "@essence-lang/escodegen"
import type * as estree from "estree"

// The text of a rewritten Module, and its source map where one is asked for.

const generateFormat = {
	indent: {
		style: "\t",
		base: 0,
		adjustMultilineComment: false,
	},
	newline: "\n",
	space: " ",
	quotes: "double",
}

// The Essence text of every Module a `loc.source` can name, keyed by
// canonical path. See "Source maps" in DEVELOPMENT.md.
export type SourceMapOptions = {
	sourceTexts: ReadonlyMap<string, string>
}

// The shape `sourceMapWithCode` answers with. The escodegen fork's
// declarations omit this mode and this shape, so the call is cast.
type GeneratedWithSourceMap = {
	code: string
	map: {
		toJSON(): {
			version: number
			sources: Array<string>
			names: Array<string>
			mappings: string
			file?: string
			sourcesContent?: Array<string | null>
		}
	}
}

export function generateProgram(
	program: estree.Program,
	sourceMap?: SourceMapOptions,
): string {
	if (sourceMap === undefined) {
		return generate(program, { format: generateFormat })
	}

	let { code, map } = generate(program, {
		format: generateFormat,
		sourceMap: true,
		sourceMapWithCode: true,
	} as never) as unknown as GeneratedWithSourceMap

	let json = map.toJSON()

	json.sourcesContent = json.sources.map(
		(source) => sourceMap.sourceTexts.get(source) ?? null,
	)

	return `${code}\n${sourceMapComment(json)}`
}

// The map rides inside the module's text, since esbuild composes an inline
// map a plugin serves. See "Source maps" in DEVELOPMENT.md.
function sourceMapComment(map: object): string {
	let encoded = Buffer.from(JSON.stringify(map)).toString("base64")

	return `//# sourceMappingURL=data:application/json;base64,${encoded}`
}

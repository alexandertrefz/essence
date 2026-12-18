import { readFileSync } from "node:fs"

import { plugin } from "bun"

// Preloaded into a command that a spec starts, to make the toolchain throw at one place.
// It changes a source file as Bun loads it, so the command itself has no way in.

// Where `ESSENCE_SPEC_CRASH` can ask for a throw: a file, the text it goes after, and
// what is written there.
const places: Record<string, { file: string; after: string; code: string }> = {
	// Only where a source holds this name, so that a session can be mended.
	generate: {
		file: "compiler/src/embed/emit.ts",
		after: 'return runStage("generate", () => {',
		code: `if (request.modules.some((each) => each.sourceText.includes("crashHere"))) {
			throw new TypeError("no such kind", { cause: new Error("the cause") })
		}`,
	},
	enrich: {
		file: "compiler/src/enricher/enrich.ts",
		after: "diagnostics: Diagnostics,\n): Array<NodeType> => {\n\ttry {",
		code: 'throw new TypeError("no such kind")',
	},
	validate: {
		file: "compiler/src/analysis.ts",
		after: "earlier: Array<common.Diagnostic>,\n): Array<common.Diagnostic> {\n\ttry {",
		code: 'throw new TypeError("no such kind")',
	},
	mutant: {
		file: "cli/src/pipeline.ts",
		after: "let programs = front.programs\n",
		code: 'if (request.mutation !== undefined) throw new TypeError("no such kind")',
	},
	format: {
		file: "formatter/src/index.ts",
		after: "\toptions: { filePath?: string; verify?: boolean },\n): FormatResult {",
		code: 'throw new TypeError("no such kind")',
	},
	command: {
		file: "cli/src/compile.ts",
		after: "let started = performance.now()",
		code: '; throw new TypeError("no such kind")',
	},
	rejection: {
		file: "cli/src/compile.ts",
		after: "let started = performance.now()",
		code: `
			setTimeout(() => Promise.reject(new TypeError("no such kind")))
			await new Promise(() => {})`,
	},
	workerEnds: {
		file: "cli/src/worker.ts",
		after: 'if (message.type !== "compile") {\n\t\t\treturn\n\t\t}',
		code: 'if (message.request.inputFileName === "Crash.es") process.exit(7)',
	},
	workerThrows: {
		file: "cli/src/worker.ts",
		after: 'if (message.type !== "compile") {\n\t\t\treturn\n\t\t}',
		code: 'if (message.request.inputFileName === "Crash.es") throw new TypeError("no such kind")',
	},
}

function escaped(text: string): RegExp {
	return new RegExp(`/${RegExp.escape(text)}$`)
}

function patched(file: string, after: string, text: string): string {
	let source = readFileSync(file, "utf8")

	if (source.split(after).length !== 2) {
		throw new Error(`${file} does not hold this once: ${after}`)
	}

	return source.replace(after, () => text)
}

plugin({
	name: "crashing",
	setup(build) {
		let place = places[process.env.ESSENCE_SPEC_CRASH ?? ""]

		// A worker is a program of its own, which loads no preload by itself.
		build.onLoad({ filter: escaped("cli/src/pool.ts") }, ({ path }) => ({
			contents: patched(
				path,
				"new Worker(workerURL)",
				`new Worker(workerURL, { preload: ${JSON.stringify([import.meta.path])} } as never)`,
			),
			loader: "ts",
		}))

		if (place !== undefined) {
			build.onLoad({ filter: escaped(place.file) }, ({ path }) => ({
				contents: patched(
					path,
					place.after,
					`${place.after} ${place.code}\n`,
				),
				loader: "ts",
			}))
		}
	},
})

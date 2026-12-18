import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import * as path from "node:path"

import { writeAtomic } from "@essence-lang/compiler/cache"
import { modeKey } from "@essence-lang/compiler/compileMode"
import { defaultOptimiserOptions } from "@essence-lang/compiler/optimiser"

import { bundleCacheDirectory, prune } from "./cache"
import type { CompileRequest } from "./pipeline"

// The last size of each output, so that a build can say how much one grew or shrank.
// See "The sizes of outputs" in DEVELOPMENT.md.

// Outputs, not builds: every build of an output rewrites its one file.
export const KEPT_SIZES = 2048

// A change that misses either bound is noise. The share keeps an edit of a large bundle
// quiet, and the bytes keep an edit of a small one quiet.
const NOTABLE_BYTES = 1000
const NOTABLE_SHARE = 0.01

function isNotable(change: number, last: number): boolean {
	let size = Math.abs(change)

	return size >= NOTABLE_BYTES && size >= last * NOTABLE_SHARE
}

function sizesDirectory(): string | null {
	let directory = bundleCacheDirectory()

	return directory === null ? null : path.join(directory, "sizes")
}

// Names the output and the flags that change its size, so a `--minify` build is
// compared with the last one. The toolchain is left out, since a change from an
// upgrade is worth seeing.
function sizeKey(request: CompileRequest, output: string): string {
	return createHash("sha256")
		.update(
			JSON.stringify([
				output,
				request.minify,
				request.sourcemap && (request.sourcemapMode ?? "linked"),
				request.embed === true,
				modeKey(request),
				request.optimisation ?? defaultOptimiserOptions,
			]),
		)
		.digest("hex")
}

async function readSize(file: string): Promise<number | null> {
	try {
		let { bytes } = JSON.parse(await readFile(file, "utf8")) as {
			bytes?: unknown
		}

		return typeof bytes === "number" && Number.isFinite(bytes)
			? bytes
			: null
	} catch {
		// No file, or not one of ours. Either way there is nothing to compare with.
		return null
	}
}

// Answers how many bytes an output that was just written grew by, below zero where
// it shrank, or `null` where that is not worth reporting. It never throws, since a
// build does not depend on it.
export async function recordOutputSize(
	request: CompileRequest,
	bytes: number,
): Promise<number | null> {
	let directory = sizesDirectory()

	// A bundle in the cache is scratch work, and a mutant is not the program.
	if (
		directory === null ||
		request.outputFileName === null ||
		request.mutation !== undefined
	) {
		return null
	}

	let output = path.resolve(request.outputFileName)
	let file = path.join(directory, `${sizeKey(request, output)}.json`)
	let last = await readSize(file)
	let change = last === null ? 0 : bytes - last
	let notable = last !== null && isNotable(change, last)
	// INVARIANT: the size moves only when a change is reported. So small changes add
	// up or cancel out, and the reported ones sum to the real change.
	let remembered = last === null || notable ? bytes : last

	try {
		// Replaced as a whole, so of two builds at once the last one counts.
		await writeAtomic(file, JSON.stringify({ output, bytes: remembered }), {
			replace: true,
		})

		if (last === null) {
			await prune(directory, file, {
				extension: ".json",
				kept: KEPT_SIZES,
			})
		}
	} catch {
		// A size that was not kept only costs the next comparison.
	}

	return notable ? change : null
}

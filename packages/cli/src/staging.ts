import { mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"

import {
	stagingDirectoryIn,
	sweepStagingDirectories,
} from "@essence-lang/compiler/testing"

// A directory for the bundles of one run, named for its process. A run a signal ended
// may not reach the code that removes its directory, so every run first sweeps
// the ones whose process has stopped.
export async function createStagingDirectory(prefix: string): Promise<string> {
	await sweepStagingDirectories(tmpdir(), prefix)

	let staging = stagingDirectoryIn(tmpdir(), prefix)

	await mkdir(staging)

	return staging
}

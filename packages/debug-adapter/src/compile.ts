import { stopBundler, writeOutputs } from "@essence-lang/compiler/bundler"
import { internalError } from "@essence-lang/compiler/diagnostics"
import { compileToOutputs } from "@essence-lang/compiler/embed"
import { unoptimisedOptions } from "@essence-lang/compiler/optimiser"
import type { common } from "@essence-lang/interfaces"

// How a launch gets its bundle. The host hands in a compile. `essence dap`
// injects the CLI's pipeline, with its bundle cache. `bin/esdap` and the VS Code
// extension inject `compileInProcess`, which needs no CLI.

export type CompileDiagnostic = {
	file: string
	severity: string
	message: string
	code: string | null
	line: number | null
	column: number | null
}

export type CompileResult = {
	ok: boolean
	// Absolute path of the emitted bundle, with its `.map` beside it. Null
	// exactly when `ok` is false.
	bundlePath: string | null
	diagnostics: Array<CompileDiagnostic>
}

// A session stepping through a test sets `tests`, to keep the `tests { … }`
// block a build drops.
type CompileOptions = {
	tests?: boolean
	// Maps the standard library's bodies, so a session can step into them.
	mapsLibrary?: boolean
}

export type CompileFunction = (
	programPath: string,
	outputFile: string,
	options?: CompileOptions,
) => Promise<CompileResult>

function reported(
	file: string,
	diagnostic: common.Diagnostic,
): CompileDiagnostic {
	return {
		file,
		severity: diagnostic.severity,
		message: diagnostic.message,
		code: diagnostic.code ?? null,
		line: diagnostic.position?.start.line ?? null,
		column: diagnostic.position?.start.column ?? null,
	}
}

// Compiles as `essence build --sourcemap --no-optimise` does, in this process.
// The Optimiser is off, since its passes drop Statements and bindings a
// debugger stops on.
export async function compileInProcess(
	programPath: string,
	outputFile: string,
	options: CompileOptions = {},
): Promise<CompileResult> {
	try {
		let compiled = await compileToOutputs(programPath, {
			outputFileName: outputFile,
			optimisation: unoptimisedOptions,
			tests: options.tests,
			mapsLibrary: options.mapsLibrary,
			debuggable: true,
			// The program runs on the standard host. A test hands in the
			// capabilities a Module defines itself, so nothing is missing there.
			capabilities: options.tests === true ? undefined : "standard",
		})

		await writeOutputs(compiled.outputs)

		return {
			ok: compiled.outputs.length > 0,
			bundlePath: compiled.outputs.length > 0 ? outputFile : null,
			diagnostics: compiled.diagnosticGroups.flatMap((group) =>
				group.diagnostics.map((diagnostic) =>
					reported(group.filePath, diagnostic),
				),
			),
		}
	} catch (error) {
		// Reported as a Diagnostic, so a compiler that throws fails the launch
		// rather than the adapter.
		return {
			ok: false,
			bundlePath: null,
			diagnostics: [reported(programPath, internalError(error))],
		}
	} finally {
		// A session compiles once, and esbuild's service would hold its memory
		// for as long as the session runs.
		await stopBundler()
	}
}

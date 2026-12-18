import {
	defaultConfiguration,
	findProjectFile,
	type ProjectConfiguration,
} from "@essence-lang/compiler/configuration"

import manifest from "../package.json" with { type: "json" }
import type { OptionValues } from "./args"
import { type Capabilities, detectCapabilities } from "./capabilities"
import { DEFAULT_PROGRAM_NAME } from "./commands"
import { locationTarget } from "./editor"
import type { HelpContext } from "./help"
import type { ReportContext } from "./report"
import { createTerminal, type Terminal } from "./terminal"
import { createPalette, createTheme, type Palette, type Theme } from "./theme"

// Imported from package.json, so `esc --version` matches what was published and
// a wrong path fails the build.
export const version: string = manifest.version

// Where the issues of the project are, from the same place.
export const issuesPage: string = manifest.bugs

// Everything a command needs besides its arguments: where to write, how to style
// it and how loud to be. Resolved once, so a run agrees about colour.
export type CLIContext = {
	terminal: Terminal
	capabilities: Capabilities
	theme: Theme
	palette: Palette
	options: OptionValues
	// The project's settings, read once per invocation, so `test` and the compile
	// under it read the same file. See `resolveProjectOptions`.
	configuration: ProjectConfiguration
	report: ReportContext
	help: HelpContext
	version: string
	programName: string
	// The command line as typed, which a crash report quotes.
	argv: Array<string>
}

// Looked up only where the overview asks, and never parsed, so a broken file can
// not get in the way of the help. Neither can a working directory that was removed.
function governingProjectFile(): string | null {
	try {
		return findProjectFile(process.cwd())
	} catch {
		return null
	}
}

export function createContext(
	options: OptionValues,
	programName: string = DEFAULT_PROGRAM_NAME,
	terminal: Terminal = createTerminal(),
	configuration: ProjectConfiguration = defaultConfiguration(),
	argv: Array<string> = [],
): CLIContext {
	let capabilities = detectCapabilities(
		{
			// A JSON document is never coloured, so `--json` beats `--color`.
			color: options.json ? "never" : options.color,
			pager: !options.noPager && !options.json,
		},
		{
			stdin: process.stdin,
			stdout: terminal.stdout,
			stderr: terminal.stderr,
		},
	)
	let theme = createTheme(
		capabilities.colorLevel > 0,
		capabilities.unicode,
		capabilities.inverse,
	)
	let palette = createPalette(theme)

	return {
		terminal,
		capabilities,
		theme,
		palette,
		options,
		configuration,
		version,
		programName,
		argv,
		report: {
			terminal,
			theme,
			palette,
			hyperlinks: capabilities.hyperlinks,
			locationTarget: locationTarget(),
			verbose: options.verbose,
			quiet: options.quiet,
			diagnostics: options.diagnostics,
		},
		help: {
			palette,
			width: terminal.width,
			version,
			programName,
			get projectFile() {
				return governingProjectFile()
			},
		},
	}
}

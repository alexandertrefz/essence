import { glob, readFile, stat } from "node:fs/promises"
import * as path from "node:path"

import { essenceTreeUnder } from "@essence-lang/compiler/configuration"
import { containsErrors, Diagnostics } from "@essence-lang/compiler/diagnostics"
import {
	canonicalPath,
	isStdlibDocument,
	isStdlibWalk,
	parseDocument,
} from "@essence-lang/compiler/documents"
import {
	countTests,
	hasDocumentationExamples,
} from "@essence-lang/compiler/parser/examples"

import { UsageError } from "./args"
import { type CommandSpec, DEFAULT_PROGRAM_NAME } from "./commands"
import { isGlob } from "./inputs"

// `esc build` compiles the files it is given. `essence test` walks a project with
// the Compiler's `essenceTreeUnder`, the walk the Formatter shares.

// A `.tests.es` file holds imports and a `tests` block for the Module it is
// named after. It is kept by name, so one that does not parse still reports.
const TESTS_SUFFIX = ".tests.es"

// A file without a `tests` block holds tests if a `///` block has an `@example`.
// Finding the text only rules a file in for parsing.
const EXAMPLE_TAG = "@example"

// A contract run finds goals only in a file that writes this word. Under
// `--contracts` finding it keeps the file without a parse.
const NAMESPACE_KEYWORD = "namespace"

export function namesTests(filePath: string): boolean {
	return path.basename(filePath).endsWith(TESTS_SUFFIX)
}

async function isDirectory(target: string): Promise<boolean> {
	try {
		return (await stat(target)).isDirectory()
	} catch {
		return false
	}
}

// A named file is kept even when it cannot be read or parsed, so the compile
// says why. A walked file is kept only when it plainly holds tests.
async function keepsFile(
	filePath: string,
	named: boolean,
	// Whether the run tests Namespace declarations too. It widens what a walk keeps,
	// since a file with goals has tests without a `tests` block.
	contracts: boolean,
): Promise<boolean> {
	if (namesTests(filePath)) {
		return true
	}

	let sourceText: string

	try {
		sourceText = await readFile(filePath, "utf8")
	} catch {
		return named
	}

	// Under `--contracts` the text scan decides: nearly every implementation file
	// declares a Namespace, and parsing them all here would precede the compile's
	// own parse. A file that declares nothing yields no goals.
	if (contracts && sourceText.includes(NAMESPACE_KEYWORD)) {
		return true
	}

	// Without the word `tests` a file cannot open the section, so a walked file is
	// answered without a parse. With it, `tests` may be a Constant's name, so it
	// is parsed.
	if (
		!named &&
		!sourceText.includes("tests") &&
		!sourceText.includes(EXAMPLE_TAG)
	) {
		return false
	}

	let parsed = parseDocument(sourceText, filePath)

	return (
		parsed.program.tests !== null ||
		// An `@example` in a `///` block is a test of the file it is written in.
		hasDocumentationExamples(parsed.program) ||
		(named && containsErrors(parsed.diagnostics))
	)
}

type SearchOptions = {
	programName?: string
	workingDirectory?: string
	// Where a walk with nothing typed starts: the project file's directory, or the
	// working directory without one. It moves only the walk, since a typed path means
	// what the shell's directory says.
	root?: string | null
	// The project's `exclude`. It narrows only the walk: a file named on the command
	// line was asked about by name.
	exclude?: Array<string>
}

// The files and directories that a command line names, with its globs expanded.
// Typed patterns are read against `workingDirectory` rather than `process.cwd()`,
// so specs and nested runs can say where.
async function typedPaths(
	patterns: Array<string>,
	command: CommandSpec,
	{
		programName = DEFAULT_PROGRAM_NAME,
		workingDirectory = process.cwd(),
		root = null,
	}: SearchOptions,
): Promise<Array<string>> {
	if (patterns.length === 0) {
		return [root ?? workingDirectory]
	}

	let typed: Array<string> = []

	for (let pattern of patterns) {
		if (!(await isGlob(pattern, workingDirectory))) {
			typed.push(path.resolve(workingDirectory, pattern))

			continue
		}

		let matches: Array<string> = []

		for await (let match of glob(pattern, { cwd: workingDirectory })) {
			matches.push(path.resolve(workingDirectory, match))
		}

		if (matches.length === 0) {
			throw new UsageError(
				`No files match "${pattern}".`,
				command,
				`Check the pattern, or run ${programName} ${command.name} ` +
					"with no arguments to find every test.",
				{ places: [{ kind: "file", text: pattern }] },
			)
		}

		typed.push(...matches.sort())
	}

	return typed
}

export type TestSearch = {
	// Every file `essence test` will compile.
	tests: Array<string>
	// Where a test could be found later on: the files that were looked at, and the
	// directories a new one may appear in.
	files: Array<string>
	directories: Array<string>
	// The directories the search started in.
	roots: Array<string>
}

type Sources = Omit<TestSearch, "tests"> & {
	// The files that were typed rather than walked to.
	named: Set<string>
	isWhole: boolean
}

// Nothing typed means the project, a directory means every source under it, and
// anything else is a named file or glob.
async function findSources(
	patterns: Array<string>,
	command: CommandSpec,
	options: SearchOptions,
	givesUp?: () => boolean,
): Promise<Sources> {
	// Compared by their real paths, since a directory may be typed through a link.
	let exclude = (options.exclude ?? []).map(canonicalPath)
	let walked = new Set<string>()
	let named = new Set<string>()
	let directories = new Set<string>()
	let roots: Array<string> = []
	let isWhole = true

	for (let typed of await typedPaths(patterns, command, options)) {
		if (!(await isDirectory(typed))) {
			named.add(canonicalPath(typed))

			continue
		}

		let root = canonicalPath(typed)
		let tree = await essenceTreeUnder(root, exclude, givesUp)
		// A project walk never keeps a standard library source, but a walk started
		// inside the library keeps its `@example` tests.
		let allowStdlib = isStdlibWalk(typed)

		for (let filePath of tree.files) {
			if (allowStdlib || !isStdlibDocument(filePath)) {
				walked.add(canonicalPath(filePath))
			}
		}

		roots.push(root)
		isWhole &&= tree.isWhole

		// The walk follows no link, so they are as canonical as the first one.
		for (let directory of tree.directories) {
			directories.add(directory)
		}
	}

	return {
		files: [...new Set([...named, ...walked])].sort(),
		named,
		directories: [...directories],
		roots,
		isWhole,
	}
}

export async function searchForTestFiles(
	patterns: Array<string>,
	command: CommandSpec,
	options: SearchOptions & {
		// Whether this run tests declarations. See `keepsFile`.
		contracts?: boolean
		// Whether a file is known to hold tests, so that it need not be read here.
		holdsTests?: (file: string) => boolean
	} = {},
): Promise<TestSearch> {
	let { contracts = false, holdsTests = () => false } = options
	let { files, named, directories, roots } = await findSources(
		patterns,
		command,
		options,
	)
	// Every candidate is checked at once, since each is an independent read. The
	// answers keep the sorted candidates' order.
	let answers = await Promise.all(
		files.map(
			(file) =>
				holdsTests(file) || keepsFile(file, named.has(file), contracts),
		),
	)

	return {
		tests: files.filter((_, index) => answers[index] === true),
		files,
		directories,
		roots,
	}
}

// What `essence test` would find in a project, counted without compiling it.
export type TestSurvey = {
	root: string
	sources: Array<string>
	// Whether the walk saw the whole project.
	isWhole: boolean
	// Null where the count gave up.
	tests: {
		files: number
		count: number
		// The files with tests that have a syntax error, so none of theirs count.
		unparsed: Array<string>
	} | null
}

// Walks the project and asks of each file what a run asks. `givesUp` bounds a
// directory that turns out to be huge.
export async function surveyTests(
	command: CommandSpec,
	options: SearchOptions & { root: string },
	givesUp: () => boolean = () => false,
): Promise<TestSurvey> {
	let found = await findSources([], command, options, givesUp)
	let [root = options.root] = found.roots
	let tests = { files: 0, count: 0, unparsed: [] as Array<string> }

	for (let file of found.files) {
		if (givesUp()) {
			return {
				root,
				sources: found.files,
				isWhole: found.isWhole,
				tests: null,
			}
		}

		if (!(await keepsFile(file, false, false))) {
			continue
		}

		let count = await testsIn(file)

		if (count === null) {
			tests.unparsed.push(file)
		}

		if (count !== 0) {
			tests.files += 1
			tests.count += count ?? 0
		}
	}

	return {
		root,
		sources: found.files,
		isWhole: found.isWhole,
		tests: found.isWhole ? tests : null,
	}
}

// Null where a run could not compile the file.
async function testsIn(filePath: string): Promise<number | null> {
	let source: string

	try {
		source = await readFile(filePath, "utf8")
	} catch {
		return null
	}

	let { program, diagnostics } = parseDocument(source, filePath)
	let ofExamples = new Diagnostics()
	let count = countTests(program, source, ofExamples)

	return containsErrors(diagnostics) || ofExamples.containsErrors()
		? null
		: count
}

export async function discoverTestFiles(
	...search: Parameters<typeof searchForTestFiles>
): Promise<Array<string>> {
	return (await searchForTestFiles(...search)).tests
}

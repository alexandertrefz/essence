import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { optimiserPassNames } from "@essence-lang/compiler/optimiser"
import { run as format } from "@essence-lang/formatter/cli"

import { EXIT_SUCCESS, EXIT_USAGE } from "../actions"
import { type CommandSpec, commands, shells } from "../commands"
import {
	completionScript,
	completionsFor,
	installation,
	renderInstallation,
} from "../completions"
import { run } from "../index"
import { QUESTION } from "../start"
import { createPalette, createTheme } from "../theme"
import { capture, onTerminal, type Screen, within } from "./harness"

const binary = fileURLToPath(import.meta.resolve("../../bin/essence"))

const CODES = ["missing-return", "missing-value", "unused-name"]

// Every way out of a quoted text that the shells know, and a file that each would make.
const HOSTILE =
	'it\'s $(touch PWNED) `touch PWNED` "${x}" !! \\ ; & | * ~ #x {a,b}=<c>'

const SOURCE = `implementation {
	constant one = 1
}

tests {
	suite "totals" {
		test "sums a column" {
			expect one::is(1)
		}
		test "fails" tagged slow, network {
			expect one::is(2)
		}
		test "row {a}" across [{ a = 1 }, { a = 2 }] ({ a }: { a: Integer }) {
			expect a::isNot(3)
		}
	}
	suite "hostile" {
		test ${JSON.stringify(HOSTILE).replace(/[{}]/g, "\\$&").replaceAll("\\\\{", "\\{")} {
			expect one::is(1)
		}
	}
	suite "in: parts" {
		test "a=b" {
			expect one::is(1)
		}
	}
	test "- dashed" {
		expect one::is(1)
	}
	test "~root" {
		expect one::is(1)
	}
	test "line\\nbreak" {
		expect one::is(1)
	}
	test "escape \\u{1B}[2J" {
		expect one::is(1)
	}
}
`

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "essence-complete-")))
const project = path.join(root, "project")
// The path of the program has a space and a quote in it.
const program = path.join(root, "bin of 'x'", "essence")

// Nothing of the person who runs the suite: neither the caches nor the files that a
// shell reads at its start.
const environment = {
	HOME: path.join(root, "home"),
	ZDOTDIR: path.join(root, "home"),
	ESSENCE_CLI_CACHE: path.join(root, "cache"),
	ESSENCE_RESULTS_CACHE: path.join(root, "results"),
	PS1: "READY ",
	HISTFILE: "",
	LC_ALL: process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8",
	PATH: `${path.dirname(process.execPath)}:${process.env.PATH}`,
}

function scriptFile(shell: string): string {
	return path.join(root, `script.${shell}`)
}

function ask(
	argv: Array<string>,
	cwd: string,
	env: Record<string, string> = {},
): { out: string; err: string; code: number } {
	let { exitCode, stderr, stdout } = Bun.spawnSync(
		[process.execPath, binary, QUESTION, ...argv],
		{ cwd, env: { ...process.env, ...environment, ...env } },
	)

	return { out: String(stdout), err: String(stderr), code: exitCode }
}

beforeAll(() => {
	mkdirSync(path.join(project, "src", "my folder"), { recursive: true })
	mkdirSync(path.join(project, "inner"))
	mkdirSync(environment.HOME)
	mkdirSync(path.dirname(program))
	writeFileSync(path.join(project, "essence.json"), "{}")
	writeFileSync(path.join(project, "inner", "essence.json"), "{}")
	writeFileSync(path.join(project, "src", "App.es"), SOURCE)
	writeFileSync(path.join(project, "src", "notes.txt"), "")
	writeFileSync(
		path.join(project, "src", "my folder", "It's $(touch PWNED).es"),
		"implementation {\n\tconstant one = 1\n}\n",
	)

	// Says what the shell hands to it, and passes on only the questions.
	writeFileSync(
		program,
		`#!/bin/sh
if [ "$1" = ${QUESTION} ]; then exec '${process.execPath}' '${binary}' "$@"; fi
printf 'ARGS'; printf '<%s>' "$@"; echo END
`,
	)
	chmodSync(program, 0o755)

	for (let shell of shells) {
		writeFileSync(
			scriptFile(shell),
			completionScript(shell, completionsFor(program, CODES)),
		)
	}

	let { exitCode } = Bun.spawnSync([process.execPath, binary, "test"], {
		cwd: project,
		env: { ...process.env, ...environment },
	})

	// One test fails, so no result of this file is in the cache.
	expect(exitCode).toBe(1)
})

afterAll(() => {
	rmSync(root, { recursive: true, force: true })
})

describe("the question of a completion script", () => {
	it("answers with the tests of the project, also from a folder in it", () => {
		for (let directory of [project, path.join(project, "src")]) {
			expect(ask(["tests"], directory)).toEqual({
				out: [
					"totals/sums a column",
					"totals/fails",
					"totals/row {a}",
					`hostile/${HOSTILE}`,
					"in: parts/a=b",
					"- dashed",
					"~root",
					"",
				].join("\n"),
				err: "",
				code: 0,
			})
		}
	})

	it("finds a name inside its suites where no whole one fits", () => {
		expect(ask(["tests", "totals/s"], project).out).toBe(
			"totals/sums a column\n",
		)
		expect(ask(["tests", "su"], project).out).toBe("sums a column\n")
		expect(ask(["tests", "nothing"], project).out).toBe("")
	})

	it("names each row for --exact, and the tags", () => {
		expect(ask(["exact-tests", "totals/row"], project).out).toBe(
			"totals/row {a}/0\ntotals/row {a}/1\n",
		)
		expect(ask(["tags"], project).out).toBe("network\nslow\n")
	})

	it("answers nothing for another project, or for nothing it knows", () => {
		let other = path.join(root, "elsewhere")

		mkdirSync(other, { recursive: true })
		writeFileSync(path.join(other, "essence.json"), "{ broken")

		for (let [argv, directory, env] of [
			[["tests"], other, {}],
			[["tests"], path.join(project, "inner"), {}],
			[["tests"], root, {}],
			[["tests"], project, { ESSENCE_RESULTS_CACHE: "off" }],
			[["unknown"], project, {}],
			[[], project, {}],
		] as Array<[Array<string>, string, Record<string, string>]>) {
			expect(ask(argv, directory, env)).toEqual({
				out: "",
				err: "",
				code: 0,
			})
		}
	})

	it("says nothing about a file that it can not read", () => {
		let names = path.join(root, "damaged", "names")

		mkdirSync(names, { recursive: true })

		for (let name of readdirSync(path.join(root, "results", "names"))) {
			writeFileSync(path.join(names, name), '{"format":')
		}

		expect(
			ask(["tests"], project, {
				ESSENCE_RESULTS_CACHE: path.dirname(names),
			}),
		).toEqual({ out: "", err: "", code: 0 })
	})

	it("keeps the names of a file that no longer compiles, and forgets a deleted one", () => {
		let directory = path.join(root, "changing")
		let file = (name: string) => path.join(directory, name)
		let source = (name: string) =>
			`tests {\n\ttest "${name}" {\n\t\texpect true\n\t}\n}\n`
		let test = (...argv: Array<string>) =>
			Bun.spawnSync([process.execPath, binary, "test", ...argv], {
				cwd: directory,
				env: { ...process.env, ...environment },
			})
		let names = () =>
			ask(["tests"], directory).out.trim().split("\n").sort()

		mkdirSync(directory)
		writeFileSync(file("essence.json"), "{}")
		writeFileSync(file("One.es"), source("one"))
		writeFileSync(file("Two.es"), source("two"))
		test()
		expect(names()).toEqual(["one", "two"])

		// A filter leaves tests out of the run, and not out of the names.
		test("-f", "one")
		expect(names()).toEqual(["one", "two"])

		writeFileSync(file("One.es"), source("uno"))
		test("One.es")
		expect(names()).toEqual(["two", "uno"])

		writeFileSync(file("One.es"), "tests {")
		test()
		expect(names()).toEqual(["two", "uno"])

		rmSync(file("Two.es"))
		expect(names()).toEqual(["uno"])
	})
})

// #region The shells

// Types into a session, and answers what the shell then runs.
type Type = (keys: string) => Promise<Array<string>>

const interactive: Record<string, Array<string>> = {
	zsh: ["zsh", "-f", "-i"],
	bash: ["bash", "--norc", "--noprofile", "-i"],
	fish: ["fish", "--no-config", "-i"],
}

async function inShell(
	shell: string,
	body: (type: Type, screen: Screen) => Promise<void>,
	setUp = "",
): Promise<void> {
	await onTerminal(
		interactive[shell]!,
		{ rows: 100, columns: 120, cwd: project, env: environment },
		async (screen) => {
			let load = `eval "$(cat '${scriptFile(shell)}')"`

			await screen.until("READY ")
			// Twice, since a file that a shell reads can be read again.
			screen.type(
				`${setUp}PATH="${path.dirname(program)}:$PATH"; ${load}; ${load}; echo LOA""DED\r`,
			)
			await screen.until("LOADED")
			await screen.until("READY ")

			await body(async (keys) => {
				let start = screen.text().length

				screen.type(`${keys}\r`)
				await screen.when(() =>
					/ARGS[^]*END/.test(screen.text().slice(start)),
				)

				let [, shown = ""] =
					/ARGS([^]*)END/.exec(screen.text().slice(start)) ?? []

				await screen.until("END")
				await screen.until("READY ")

				return shown.slice(1, -1).split("><")
			}, screen)
		},
	)
}

const installed = {
	zsh: Bun.which("zsh") !== null,
	bash: Bun.which("bash") !== null,
}

for (let shell of ["zsh", "bash"] as const) {
	describe.skipIf(!installed[shell])(`completing in ${shell}`, () => {
		it("completes commands, options, values, files and codes", () =>
			inShell(
				shell,
				async (type) => {
					for (let [keys, expected] of [
						[
							"essence ex\tmissing-r\t",
							["explain", "missing-return"],
						],
						["esc fo\t", ["format"]],
						["esc fm\t", ["fmt"]],
						["essence help wa\t", ["help", "watch"]],
						["essence w --cl\t", ["w", "--clear"]],
						[
							"essence test --color al\t",
							["test", "--color", "always"],
						],
						[
							"essence test --color=ne\t",
							["test", "--color=never"],
						],
						[
							"essence dump --stage typ\t",
							["dump", "--stage", "typed"],
						],
						[
							"essence build --without-optimisation unb\t",
							[
								"build",
								"--without-optimisation",
								"unbox-conditions",
							],
						],
						["essence check sr\tA\t", ["check", "src/App.es"]],
						// Without a command, a file is built.
						[
							"essence sr\tA\t --mini\t",
							["src/App.es", "--minify"],
						],
						["essence completions fi\t", ["completions", "fish"]],
						["essence test --tag sl\t", ["test", "--tag", "slow"]],
						["esfmt --dif\tsr\tA\t", ["--diff", "src/App.es"]],
						[
							"esc test -wf totals/f\t",
							["test", "-wf", "totals/fails"],
						],
					] as Array<[string, Array<string>]>) {
						expect([keys, await type(keys)]).toEqual([
							keys,
							expected,
						])
					}
				},
				`esc() { "${program}" "$@"; }; esfmt() { "${program}" "$@"; }; `,
			))

		it("offers nothing where nothing fits", () =>
			inShell(shell, async (type) => {
				for (let [keys, expected] of [
					// Typed already, and contradicted.
					["essence build --minify --mini\t", "--mini"],
					["essence build --minify --no-mini\t", "--no-mini"],
					// A count, and a place after the only argument.
					["essence build --jobs sr\t", "sr"],
					["essence explain missing-return miss\t", "miss"],
					["essence init sr\t", "sr"],
					["essence lsp --he\t", "--he"],
					["essence src/no\t", "src/no"],
					// What follows -- is not for essence, so it gets plain files.
					["essence run a.es -- --mini\t", "--mini"],
				] as Array<[string, string]>) {
					expect([keys, (await type(keys)).at(-1)]).toEqual([
						keys,
						expected,
					])
				}

				expect(
					(await type("essence run a.es -- src/no\t")).at(-1),
				).toBe("src/notes.txt")
				expect(
					await type(
						"essence build --tag a --without-optimisation x --without-o\ty",
					),
				).toContain("--without-optimisation")
			}))

		it("hands over a hostile name as it is, in every quotation", () =>
			inShell(shell, async (type) => {
				let whole = `hostile/${HOSTILE}`

				for (let [keys, value] of [
					["essence test -f ho\t", whole],
					['essence test -f "ho\t', whole],
					["essence test -f 'ho\t", whole],
					["essence test --filter=ho\t", `--filter=${whole}`],
					["essence test -f hostile/it\\'s\\ \\$\t", whole],
					["essence test -f in:\t", "in: parts/a=b"],
					["essence test -f in:\\ parts/a=\t", "in: parts/a=b"],
					['essence test -f "in: parts/a=\t', "in: parts/a=b"],
					["essence test -f \\~\t", "~root"],
					["essence test --filter=-\t", "--filter=- dashed"],
					["essence test --exact -f in\t", "in: parts/a=b"],
					[
						"essence check src/my\tIt\t",
						"src/my folder/It's $(touch PWNED).es",
					],
					[
						'essence check "src/my folder/It\t',
						"src/my folder/It's $(touch PWNED).es",
					],
				] as Array<[string, string]>) {
					expect([keys, (await type(keys)).at(-1)]).toEqual([
						keys,
						value,
					])
				}

				expect(existsSync(path.join(project, "PWNED"))).toBe(false)
			}))

		it("shows a list without control characters", () =>
			inShell(shell, async (_, screen) => {
				let start = screen.text().length

				screen.type("essence test -f \t\t")
				await screen.when(() => {
					let shown = screen.text().slice(start)

					return shown.includes("hostile") && shown.includes("column")
				})

				let shown = screen.text().slice(start)

				expect(shown).not.toContain("\x1b[2J")
				expect(shown).not.toContain("escape")
				expect(shown).not.toContain("break")
				expect(existsSync(path.join(project, "PWNED"))).toBe(false)
			}))

		it("says what each option is for", () =>
			inShell(shell, async (_, screen) => {
				screen.type("essence format --\t\t")
				await screen.until("Name the files that are not formatted")
			}))

		it("works under strict options, and leaves them as they are", async () => {
			let options =
				shell === "bash"
					? "set -uf; shopt -s failglob nullglob nocasematch; "
					: "setopt nounset noglob shwordsplit ksharrays noshortloops; "
			let state = shell === "bash" ? "set -o; shopt" : "setopt"

			await inShell(
				shell,
				async (type) => {
					expect(await type("essence check sr\tA\t")).toEqual([
						"check",
						"src/App.es",
					])
					expect(await type("essence test -f totals/f\t")).toEqual([
						"test",
						"-f",
						"totals/fails",
					])
					expect(
						await type(
							`essence "$( [ "$before" = "$(${state})" ] && echo same)"`,
						),
					).toEqual(["same"])
				},
				`${options}before="$(${state})"; `,
			)
		})
	})
}

describe.skipIf(!installed.zsh)("the script for zsh as a file", () => {
	it("is found in a folder of fpath, under the name _essence", async () => {
		let functions = path.join(root, "functions")

		mkdirSync(functions)
		writeFileSync(
			path.join(functions, "_essence"),
			readFileSync(scriptFile("zsh")),
		)

		await onTerminal(
			interactive.zsh!,
			{ cwd: project, env: environment },
			async (screen) => {
				await screen.until("READY ")
				screen.type(
					`PATH="${path.dirname(program)}:$PATH"; fpath=('${functions}' $fpath); autoload -Uz compinit; compinit -i -D; echo LOA""DED\r`,
				)
				await screen.until("LOADED")
				await screen.until("READY ")
				// The first press loads the file, and has to complete as well.
				screen.type("essence ex\tmissing-r\t\r")
				await screen.until("ARGS<explain><missing-return>END")
			},
		)
	})
})

// #endregion

// #region The table

function bash(script: string): string {
	let { exitCode, stderr, stdout } = Bun.spawnSync(
		["bash", "--norc", "--noprofile", "-c", script],
		{ cwd: project, env: { ...process.env, ...environment } },
	)

	expect([exitCode, String(stderr)]).toEqual([0, ""])

	return String(stdout)
}

// What the script for bash offers after each line.
function offeredInBash(lines: Array<string>, script = scriptFile("bash")) {
	return bash(
		`. '${script}'
while IFS= read -r line; do
	COMP_LINE=$line COMP_POINT=\${#line} COMP_TYPE=37
	_essence essence
	echo "\${COMPREPLY[*]}"
done <<'LINES'
${lines.join("\n")}
LINES`,
	)
		.split("\n")
		.slice(0, -1)
		.map((line) => line.split(/ +/).filter((word) => word !== ""))
}

describe("the completions of the table", () => {
	// A command that another change could add, with all that a command can have.
	let table: Array<CommandSpec> = [
		...commands,
		{
			name: "invented",
			aliases: ["inv"],
			group: "Setup",
			summary: "Do: [this] and 'that' \\ for $HOME",
			description: [],
			usage: [],
			examples: [],
			options: [
				{
					name: "shape",
					short: "s",
					type: "string",
					placeholder: "round|square",
					summary: "The `shape`",
				},
				{
					name: "into",
					type: "string",
					placeholder: "file",
					summary: "Where to write",
				},
				{ name: "secret", type: "boolean", summary: "", hidden: true },
			],
			words: [
				{ after: [], choices: ["clean"] },
				{
					after: ["clean"],
					choices: ["cli", "results"],
					multiple: true,
				},
			],
		},
	]
	let completions = completionsFor(program, CODES, table)
	let script = path.join(root, "table.bash")

	it("name everything in every script, and nothing that is hidden", () => {
		for (let shell of shells) {
			let text = completionScript(shell, completions)

			for (let { aliases, name, options } of completions.commands) {
				for (let word of [
					name,
					...aliases,
					...options.map((option) => option.name),
				]) {
					expect(text).toContain(word)
				}
			}

			expect(text).not.toContain("secret")
			expect(text).not.toContain("{program}")
			expect(
				text.split("\n").filter((line) => line.includes(QUESTION))
					.length,
			).toBe(1)
		}
	})

	it("are valid in every shell that is installed", () => {
		for (let shell of shells) {
			let file = path.join(root, `table.${shell}`)

			writeFileSync(file, completionScript(shell, completions))

			if (Bun.which(shell) !== null) {
				let { exitCode, stderr } = Bun.spawnSync([shell, "-n", file])

				expect([exitCode, String(stderr)]).toEqual([0, ""])
			}
		}
	})

	it.skipIf(!installed.bash)("offer every option of every command", () => {
		writeFileSync(script, completionScript("bash", completions))

		let named = completions.commands.flatMap(({ aliases, name, options }) =>
			[name, ...aliases].map((word) => ({ word, options })),
		)
		let offered = offeredInBash(
			named.map(({ word }) => `essence ${word} --`),
			script,
		)

		expect(offered).toEqual(
			named.map(({ options }) => options.map(({ name }) => `--${name}`)),
		)
	})

	it.skipIf(!installed.bash)("offer the values and the words", () => {
		writeFileSync(script, completionScript("bash", completions))

		for (let [line, expected] of [
			["essence invented --shape ", ["round", "square"]],
			["essence inv -s ", ["round", "square"]],
			["essence invented --into src/n", ["src/notes.txt"]],
			["essence invented ", ["clean"]],
			["essence invented clean ", ["cli", "results"]],
			["essence invented clean cli ", ["results"]],
			["essence invented other ", []],
			["essence explain ", CODES],
			["essence completions ", [...shells]],
			["essence build --without-optimisation ", [...optimiserPassNames]],
			["A=1 essence --color ", ["auto", "always", "never"]],
			["essence check > sr", ["src/"]],
		] as Array<[string, Array<string>]>) {
			expect([line, offeredInBash([line], script)[0]]).toEqual([
				line,
				expected,
			])
		}
	})

	it.skipIf(!installed.zsh)("hand zsh every option of every command", () => {
		let names = completions.commands.map(({ name }) => name)
		let { stderr, stdout } = Bun.spawnSync(
			[
				"zsh",
				"-f",
				"-c",
				`compdef() { }
. '${path.join(root, "table.zsh")}'
_message() { }
_arguments() { print -rl -- "$@"; return 1 }
for name in ${names.join(" ")}; do
	print -r -- "command $name"
	words=(essence $name --) CURRENT=3 service=essence
	_essence
done
true`,
			],
			{ cwd: project, env: { ...process.env, ...environment } },
		)
		let parts = String(stdout)
			.split(/^command .*\n/m)
			.slice(1)

		expect(String(stderr)).toBe("")
		expect(
			parts.map((part) => [
				...new Set(
					[...part.matchAll(/^(?:\([^)]*\))?\*?--([a-z-]+)/gm)].map(
						([, name]) => name,
					),
				),
			]),
		).toEqual(
			completions.commands.map(({ options }) =>
				options.map(({ name }) => name),
			),
		)
	})

	it("offer esfmt only what it takes", async () => {
		let { options } = completions.standalone.find(
			(each) => each.program === "esfmt",
		)!.command

		expect(options.length).toBeGreaterThan(4)

		for (let { name, short, value } of options) {
			for (let spelling of [
				`--${name}`,
				...(short === null ? [] : [`-${short}`]),
			]) {
				// The help ends the parse, and so stands for all that is not refused.
				let { code } = await capture(() =>
					format([
						spelling,
						...(value === null ? [] : ["a.es"]),
						"--help",
					]),
				)

				expect([spelling, code]).toEqual([spelling, EXIT_SUCCESS])
			}
		}
	})

	it("know what every argument and every value is", () => {
		// What nobody but the user knows.
		let free = new Set(["count", "hex"])

		for (let { name, options, takes, usage, words } of commands) {
			let argument = usage
				.join(" ")
				.replace(/\[?-- .*$/, "")
				.replace(/\[?--[a-z-]+ <[^>]*>\]?/g, "")
				.match(/<[^>]*>|\[(?!options)[^\]]*\]/g)

			expect([name, takes !== undefined || words !== undefined]).toEqual([
				name,
				argument !== null,
			])

			if (takes?.kind === "sources") {
				expect([name, takes.many === true]).toEqual([
					name,
					argument!.some((each) => each.includes("...")),
				])
			}

			for (let option of options.filter(
				({ type }) => type === "string",
			)) {
				let { value } = completions.commands
					.find((command) => command.name === name)!
					.options.find((each) => each.name === option.name)!

				expect([
					option.name,
					value?.choices.kind === "nothing",
				]).toEqual([option.name, free.has(option.placeholder ?? "")])
			}
		}
	})
})

// #endregion

describe("essence completions", () => {
	it("prints the script and nothing else, also in a broken project", async () => {
		let broken = path.join(root, "broken")

		mkdirSync(broken)
		writeFileSync(path.join(broken, "essence.json"), "{ nonsense: ")

		await within(broken, async () => {
			for (let shell of shells) {
				let { code, err, out } = await capture(() =>
					run(["completions", shell], "essence"),
				)

				expect([code, err]).toEqual([EXIT_SUCCESS, ""])
				expect(out).toContain("missing-return")
				expect(out).not.toContain("\x1b")
				expect(out.split("\n")[0]).toMatch(/^#/)
			}
		})
	})

	it("says how to install them without a shell, or for an unknown one", async () => {
		let none = await capture(() => run(["completions"], "essence"))
		let unknown = await capture(() =>
			run(["completions", "fihs"], "essence"),
		)

		for (let { code, err, out } of [none, unknown]) {
			expect([code, out]).toEqual([EXIT_USAGE, ""])

			for (let { file, line } of Object.values(installation("essence"))) {
				expect(err).toContain(file)
				expect(err).toContain(line)
			}
		}

		expect(none.err).toContain("completions needs the name of a shell.")
		expect(unknown.err).toContain("Run:   essence completions fish")
	})

	it("puts the reader's own shell first", () => {
		let palette = createPalette(createTheme(false, true))
		let filesFor = (shell: string, platform = "linux") =>
			renderInstallation(
				{ palette, programName: "esc" },
				{ shell, platform },
			).match(/~\S+/g)

		expect(filesFor("/bin/bash")?.[0]).toBe("~/.bashrc")
		expect(filesFor("/bin/bash", "darwin")?.[0]).toBe("~/.bash_profile")
		expect(filesFor("/opt/homebrew/bin/fish")?.[0]).toEndWith("config.fish")
		expect(filesFor("/bin/tcsh")).toEqual(filesFor(""))
	})

	it("writes the same lines in its manual", () => {
		let { examples } = commands.find(({ name }) => name === "completions")!

		expect(
			examples.map(({ command }) =>
				command.replace("{program}", "essence"),
			),
		).toEqual(
			Object.values(installation("essence")).map(({ line }) => line),
		)
	})
})

describe("the installation on the website", () => {
	it("has the line for each shell", () => {
		let page = readFileSync(
			path.resolve(
				import.meta.dirname,
				"../../../website/src/content/docs/getting-started/installation.mdx",
			),
			"utf8",
		).replaceAll("\\|", "|")

		for (let { line } of Object.values(installation("essence"))) {
			expect(page).toContain(line)
		}
	})
})

import { afterAll, describe, expect, it } from "bun:test"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { spawnAndWait } from "@essence-lang/fixtures/spawn"

import { onTerminal, withFiles } from "./harness"

// What becomes of a watching command whose terminal is gone, as after its window was
// closed. Every wait is for the end of a process.

const binary = fileURLToPath(import.meta.resolve("../../bin/essence"))
const harness = fileURLToPath(import.meta.resolve("./harness"))
const endWithRunner = fileURLToPath(import.meta.resolve("./endWithRunner"))
const caches = mkdtempSync(path.join(tmpdir(), "essence-closed-"))

afterAll(() => {
	rmSync(caches, { recursive: true, force: true })
})

// Both end by themselves, so that nothing outlives a failed spec for long.
const WAIT = `const { existsSync } = process.getBuiltinModule("node:fs")
export function spin() {
	console.log("it runs")
	let until = Date.now() + 60_000
	while (Date.now() < until) {}
	return 1
}
export function stay() {
	console.log("it runs")
	setTimeout(() => {}, 60_000)
	return 1
}
`
const importing = (name: string): string =>
	`import {\n\tfrom javascript "./wait.js" {\n\t\t${name}() -> Integer\n\t}\n}\n\n`
const testing = (value: string): string =>
	`tests {\n\ttest "holds" {\n\t\texpect ${value}::is(1)\n\t}\n}\n`

// Runs a command under a shell that leads the terminal, and says the id of the command.
// The terminal is taken from its other processes once the leader is gone, as it is when
// a person closes the window of their shell.
const UNDER_SHELL = `sh -c 'echo "id $$."; exec "$@"' sh "$@"`
const idIn = (text: string): number => Number(/id (\d+)\./.exec(text)?.[1])

// Resolves once no process has the id. A process that was killed is gone a moment after
// the signal.
async function gone(id: number): Promise<void> {
	while (true) {
		try {
			process.kill(id, 0)
		} catch {
			return
		}

		await new Promise((resolve) => setTimeout(resolve, 10))
	}
}

describe("a session whose terminal is closed", () => {
	for (let [name, flags, source, keys, reached] of [
		["`watch`", ["watch", "Main.es"], testing("1"), "", "quit"],
		[
			"`watch --execute` with its program",
			["watch", "-e", "Main.es"],
			`${importing("stay")}implementation {\n\tconstant _ = stay()\n}\n`,
			"",
			"it runs",
		],
		["`test --watch`", ["test", "--watch"], testing("1"), "", "quit"],
		[
			"`test --watch` while a line is typed",
			["test", "--watch"],
			testing("1"),
			"t",
			"name contains",
		],
		[
			"`test --watch` while a test keeps the thread busy",
			["test", "--watch"],
			`${importing("spin")}${testing("spin()")}`,
			"",
			"it runs",
		],
	] as Array<[string, Array<string>, string, string, string]>) {
		for (let [where, redirection] of [
			["", ""],
			[", with stderr in a file", " 2> log.txt"],
		] as const) {
			// A line is only typed where one can be drawn.
			if (keys !== "" && redirection !== "") {
				continue
			}

			it(`ends in ${name}${where}`, async () => {
				let temporary = mkdtempSync(path.join(caches, "temporary-"))

				await withFiles(
					{
						"essence.json": "{}\n",
						"Main.es": source,
						"wait.js": WAIT,
					},
					(directory) =>
						onTerminal(
							[
								"/bin/sh",
								"-c",
								`${UNDER_SHELL}${redirection}; :`,
								"sh",
								process.execPath,
								binary,
								...flags,
							],
							{
								cwd: directory,
								env: {
									ESSENCE_CLI_CACHE: path.join(
										caches,
										"bundles",
									),
									ESSENCE_RESULTS_CACHE: "off",
									TMPDIR: temporary,
								},
							},
							async ({ close, text, type, when }) => {
								let shown = async () =>
									text() +
									(redirection === ""
										? ""
										: await Bun.file(
												path.join(directory, "log.txt"),
											)
												.text()
												.catch(() => ""))
								let until = async (wanted: string) => {
									while (!(await shown()).includes(wanted)) {
										await new Promise((resolve) =>
											setTimeout(resolve, 10),
										)
									}
								}

								if (keys !== "") {
									await when(() => text().includes("quit"))
									type(keys)
								}

								await until(reached)
								close()
								await gone(idIn(text()))
							},
						),
				)

				// What ends a busy process leaves its staging to the next session.
				if (!source.includes("spin")) {
					expect(
						readdirSync(temporary).filter((each) =>
							each.startsWith("essence-test-watch-"),
						),
					).toEqual([])
				}
			})
		}
	}

	// SIGHUP reaches only the job in the foreground.
	it("is told so by its input too", async () => {
		await withFiles(
			{
				"read.ts": `import { readKeys } from ${JSON.stringify(
					path.resolve(import.meta.dirname, "../keyInput"),
				)}
process.on("SIGHUP", () => {})
let input = readKeys({ capabilities: { keys: true } } as never, {
	quit() {}, press() {}, suspend() {}, resume() {},
	hangUp() { input.end(); process.exit(7) },
})
process.stdout.write("reads")
setTimeout(() => {}, 60_000)
`,
			},
			(directory) =>
				onTerminal(
					[process.execPath, path.join(directory, "read.ts")],
					{ cwd: directory },
					async ({ close, exitCode, until }) => {
						await until("reads")
						close()
						expect(await exitCode).toBe(7)
					},
				),
		)
	})
})

describe("a session that nothing else keeps alive", () => {
	// Without its timer the process ends at once, or under a top-level \`await\` keeps a
	// core busy, since Bun then has nothing to sleep on.
	it("sleeps between two looks at the files", async () => {
		await withFiles({ "Main.es": "one" }, async (directory) => {
			let { code, stdout } = await spawnAndWait([
				process.execPath,
				"--eval",
				`import { writeFileSync } from "node:fs"
import { createSourceWatcher } from ${JSON.stringify(
					path.resolve(import.meta.dirname, "../watcher"),
				)}
let file = ${JSON.stringify(path.join(directory, "Main.es"))}
let watcher = createSourceWatcher({
	debounce: 1,
	poll: 20,
	watchDirectory: () => ({ close() {}, on() {} }),
	onChange: () => { process.stdout.write("seen"); watcher.close() },
	onError: () => {},
})
void watcher.watch([file]).then(() => writeFileSync(file, "another"))`,
			])

			expect({ code, stdout }).toEqual({ code: 0, stdout: "seen" })
		})
	})
})

describe("the specs of a session", () => {
	const files = { "essence.json": "{}\n", "Main.es": testing("1") }
	const environment = {
		ESSENCE_CLI_CACHE: path.join(caches, "bundles"),
		ESSENCE_RESULTS_CACHE: "off",
	}

	it("leave no process behind when one fails under a shell", async () => {
		await withFiles(files, async (directory) => {
			let id = 0
			let failed = onTerminal(
				[
					"/bin/sh",
					"-c",
					`${UNDER_SHELL} 2> log.txt; :`,
					"sh",
					process.execPath,
					"--eval",
					// The end of its terminal is not what ends it.
					'process.on("SIGHUP", () => {}); console.log("it runs"); setTimeout(() => {}, 60_000)',
				],
				{ cwd: directory },
				async ({ text, until }) => {
					await until("it runs")
					id = idIn(text())

					throw new Error("the spec fails")
				},
			)

			await expect(failed).rejects.toThrow("the spec fails")
			await gone(id)
		})
	})

	for (let [name, script] of [
		[
			"on a terminal",
			`let { onTerminal } = await import(${JSON.stringify(harness)})
await onTerminal(["/bin/sh", "-c", ${JSON.stringify(`${UNDER_SHELL}; :`)}, "sh", ...command], { cwd, env }, async ({ text, when }) => {
	await when(() => text().includes("quit"))
	process.stdout.write(/id \\d+\\./.exec(text())[0])
	await new Promise((resolve) => setTimeout(resolve, 60_000))
})`,
		],
		[
			"on pipes",
			`let child = Bun.spawn([command[0], "--preload", ${JSON.stringify(endWithRunner)}, ...command.slice(1)], { cwd, env: { ...process.env, ...env }, stdin: "pipe", stdout: "pipe", stderr: "ignore" })
let text = ""
for await (let chunk of child.stdout) {
	text += new TextDecoder().decode(chunk)
	if (text.includes("watching for changes")) break
}
process.stdout.write("id " + child.pid + ".")
await new Promise((resolve) => setTimeout(resolve, 60_000))`,
		],
	] as const) {
		it(`leave no session ${name} behind when they are killed`, async () => {
			await withFiles(files, async (directory) => {
				let runner = Bun.spawn(
					[
						process.execPath,
						"--eval",
						`let command = ${JSON.stringify([
							process.execPath,
							binary,
							"test",
							"--watch",
						])}
let cwd = ${JSON.stringify(directory)}
let env = ${JSON.stringify(environment)}
${script}`,
					],
					{
						cwd: directory,
						stdin: "ignore",
						stdout: "pipe",
						stderr: "pipe",
					},
				)
				let text = ""

				try {
					for await (let chunk of runner.stdout) {
						text += new TextDecoder().decode(chunk)

						if (/id \d+\./.test(text)) {
							break
						}
					}
				} finally {
					runner.kill("SIGKILL")
				}

				expect(text).toMatch(/id \d+\./)
				await gone(idIn(text))
			})
		})
	}
})

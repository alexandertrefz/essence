import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test"
import { watch } from "node:fs"
import {
	chmod,
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	stat,
	symlink,
	writeFile,
} from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import { fileURLToPath } from "node:url"

import { EXIT_FAILURE, EXIT_SUCCESS, EXIT_USAGE, run } from "../cli"
import { WIDTH } from "../index"

const MESSY = "implementation {\n    constant a = 1\n}\n"
const FORMATTED = "implementation {\n\tconstant a = 1\n}\n"
const BROKEN = "implementation {\n\tconstant = = =\n}\n"

const executable = fileURLToPath(import.meta.resolve("../../bin/esfmt"))

// `run` writes to the process's streams. Each call is wrapped to keep the test
// output clean and to let a test read what was written.
async function runCaptured(
	argv: Array<string>,
	options?: { programName?: string },
): Promise<{ code: number; stdout: string; stderr: string }> {
	let stdout = ""
	let stderr = ""

	let stdoutSpy = spyOn(process.stdout, "write").mockImplementation(
		(chunk) => {
			stdout += chunk

			return true
		},
	)
	let stderrSpy = spyOn(process.stderr, "write").mockImplementation(
		(chunk) => {
			stderr += chunk

			return true
		},
	)

	try {
		return { code: await run(argv, options), stdout, stderr }
	} finally {
		stdoutSpy.mockRestore()
		stderrSpy.mockRestore()
	}
}

describe("cli", () => {
	let directory: string

	beforeEach(async () => {
		directory = await mkdtemp(path.join(os.tmpdir(), "esfmt-"))
	})

	afterEach(async () => {
		await rm(directory, { recursive: true, force: true })
	})

	let file = async (name: string, source: string): Promise<string> => {
		let filePath = path.join(directory, name)

		await mkdir(path.dirname(filePath), { recursive: true })
		await writeFile(filePath, source, "utf8")

		return filePath
	}

	describe("usage", () => {
		it("prints usage on --help and succeeds", async () => {
			let { code, stdout } = await runCaptured(["--help"])

			expect(code).toBe(EXIT_SUCCESS)
			expect(stdout).toContain("esfmt — the Essence source formatter.")
		})

		it("rejects an unknown option", async () => {
			let { code, stderr } = await runCaptured(["--frobnicate"])

			expect(code).toBe(EXIT_USAGE)
			expect(stderr).toContain("Unknown option '--frobnicate'.")
			expect(stderr).toContain("esfmt <files…>")
		})

		it("answers --help rather than rejecting what follows it", async () => {
			let { code, stdout } = await runCaptured(["--help", "--frobnicate"])

			expect(code).toBe(EXIT_SUCCESS)
			expect(stdout).toContain("esfmt — the Essence source formatter.")
		})

		it("rejects an unknown option written before --help", async () => {
			let { code, stderr } = await runCaptured(["--frobnicate", "--help"])

			expect(code).toBe(EXIT_USAGE)
			expect(stderr).toContain("Unknown option '--frobnicate'.")
		})

		it("rejects a run with nothing to do", async () => {
			let { code } = await runCaptured([])

			expect(code).toBe(EXIT_USAGE)
		})

		it("rejects --stdin alongside file arguments", async () => {
			let { code } = await runCaptured(["--stdin", "File.es"])

			expect(code).toBe(EXIT_USAGE)
		})

		it("rejects --stdin-filepath without --stdin", async () => {
			let { code, stderr } = await runCaptured([
				"--stdin-filepath",
				"File.es",
			])

			expect(code).toBe(EXIT_USAGE)
			expect(stderr).toContain("--stdin")
		})

		it("rejects --stdin-filepath without a path", async () => {
			let { code, stderr } = await runCaptured(["--stdin-filepath"])

			expect(code).toBe(EXIT_USAGE)
			expect(stderr).toContain("'--stdin-filepath' needs a path.")
		})

		it("takes everything past -- as a file", async () => {
			let messy = await file("Messy.es", MESSY)
			let { code } = await runCaptured(["--", messy])

			expect(code).toBe(EXIT_SUCCESS)
			expect(await readFile(messy, "utf8")).toBe(FORMATTED)
		})

		it("takes an option's spelling past -- as a file rather than an option", async () => {
			let { code, stderr } = await runCaptured(["--", "--check"])

			expect(code).toBe(EXIT_FAILURE)
			expect(stderr).toContain("No such file: --check")
		})

		it("keeps reading options written before --", async () => {
			let messy = await file("Messy.es", MESSY)
			let { code } = await runCaptured(["--check", "--", messy])

			expect(code).toBe(EXIT_FAILURE)
			expect(await readFile(messy, "utf8")).toBe(MESSY)
		})
	})

	describe("program name", () => {
		it("names the tool esfmt when no name is given", async () => {
			let { stdout } = await runCaptured(["--help"])

			expect(stdout).toContain("esfmt — the Essence source formatter.")
			expect(stdout).toContain("print esfmt's version")
		})

		it("renders the name it was invoked as in the usage screen", async () => {
			let { code, stdout } = await runCaptured(["--help"], {
				programName: "essence format",
			})

			expect(code).toBe(EXIT_SUCCESS)
			expect(stdout).toContain(
				"essence format — the Essence source formatter.",
			)
			expect(stdout).toContain("essence format --check <files…>")
			expect(stdout).toContain("print essence format's version")
			expect(stdout).not.toContain("esfmt")
		})

		it("renders the name it was invoked as when an argument is refused", async () => {
			let { code, stderr } = await runCaptured(["--frobnicate"], {
				programName: "essence format",
			})

			expect(code).toBe(EXIT_USAGE)
			expect(stderr).toContain("Unknown option '--frobnicate'.")
			expect(stderr).toContain("essence format <files…>")
			expect(stderr).not.toContain("esfmt")
		})

		it("renders the name it was invoked as with nothing to do", async () => {
			let { code, stderr } = await runCaptured([], {
				programName: "essence format",
			})

			expect(code).toBe(EXIT_USAGE)
			expect(stderr).toContain(
				"essence format — the Essence source formatter.",
			)
			expect(stderr).not.toContain("esfmt")
		})

		it("lays every description out at one column, whatever the name", async () => {
			let { stdout } = await runCaptured(["--help"], {
				programName: "essence format",
			})

			let described = stdout
				.split("\n")
				.filter((line) => line.includes("format each file in place"))

			expect(described).toEqual([
				"  essence format <files…>    format each file in place",
			])
		})

		// The screen says Essence is laid out to `WIDTH` columns, so the screen
		// fits them too, under every name, since the name moves the column.
		for (let programName of [undefined, "essence format"]) {
			it(`keeps the usage screen inside ${WIDTH} columns as ${programName ?? "esfmt"}`, async () => {
				let { stdout } = await runCaptured(
					["--help"],
					programName === undefined ? undefined : { programName },
				)

				let tooWide = stdout
					.split("\n")
					.filter((line) => [...line].length > WIDTH)

				expect(tooWide).toEqual([])
			})
		}
	})

	describe("--version", () => {
		it("prints the package's own version", async () => {
			let packageJson = JSON.parse(
				await readFile(
					new URL("../../package.json", import.meta.url),
					"utf8",
				),
			) as { version: string }

			let { code, stdout } = await runCaptured(["--version"])

			expect(code).toBe(EXIT_SUCCESS)
			expect(stdout).toBe(packageJson.version + "\n")
		})
	})

	describe("formatting files", () => {
		it("fails when nothing matched", async () => {
			let { code, stderr } = await runCaptured([
				path.join(directory, "*.es"),
			])

			expect(code).toBe(EXIT_USAGE)
			expect(stderr).toContain("No files matched.")
		})

		it("fails on an unreadable path", async () => {
			let { code, stderr } = await runCaptured([
				path.join(directory, "Missing.es"),
			])

			expect(code).toBe(EXIT_FAILURE)
			expect(stderr).toContain("error[file-not-found]")
		})

		it("rewrites a messy file in place", async () => {
			let messy = await file("Messy.es", MESSY)
			let { code } = await runCaptured([messy])

			expect(code).toBe(EXIT_SUCCESS)
			expect(await readFile(messy, "utf8")).toBe(FORMATTED)
		})

		it("leaves an already formatted file alone", async () => {
			let formatted = await file("Formatted.es", FORMATTED)
			let { code, stdout } = await runCaptured([formatted])

			expect(code).toBe(EXIT_SUCCESS)
			expect(stdout).toBe(
				`  FORMAT SUCCESSFUL  ${formatted} already formatted\n`,
			)
			expect(await readFile(formatted, "utf8")).toBe(FORMATTED)
		})

		it("refuses a file with syntax errors and keeps its bytes", async () => {
			let broken = await file("Broken.es", BROKEN)
			let { code, stderr } = await runCaptured([broken])

			expect(code).toBe(EXIT_FAILURE)
			expect(stderr).toContain("error[syntax-error]: Expected")
			expect(stderr).toContain("╰── here")
			expect(await readFile(broken, "utf8")).toBe(BROKEN)
		})
	})

	describe("writing over a source", () => {
		it("keeps the permissions of the file, and leaves nothing beside it", async () => {
			let messy = await file("Messy.es", MESSY)

			await chmod(messy, 0o750)
			await runCaptured([messy])

			expect((await stat(messy)).mode & 0o777).toBe(0o750)
			expect(await readdir(directory)).toEqual(["Messy.es"])
		})

		it("writes through a link, which stays one", async () => {
			let messy = await file("Messy.es", MESSY)
			let link = path.join(directory, "Link.es")

			await symlink(messy, link)
			await runCaptured([link])

			expect((await lstat(link)).isSymbolicLink()).toBe(true)
			expect(await readFile(messy, "utf8")).toBe(FORMATTED)
		})

		// A superuser may write any file, so there is nothing to refuse.
		it.skipIf(process.getuid?.() === 0)(
			"leaves a file it may not write as it was",
			async () => {
				let messy = await file("Messy.es", MESSY)

				await chmod(messy, 0o444)

				let { code, stderr } = await runCaptured([messy])

				expect(code).toBe(EXIT_FAILURE)
				expect(stderr).toContain("error[unwritable-file]: Not allowed")
				expect(stderr).toContain("could not be written")
				expect(await readFile(messy, "utf8")).toBe(MESSY)
				expect(await readdir(directory)).toEqual(["Messy.es"])
			},
		)

		it("leaves whole files alone when it is interrupted", async () => {
			let names = Array.from(
				{ length: 400 },
				(_, each) => `File${each}.es`,
			)

			for (let name of names) {
				await file(name, MESSY)
			}

			let hasWritten = Promise.withResolvers<void>()
			let watcher = watch(directory, () => hasWritten.resolve())
			let child = Bun.spawn([process.execPath, executable, directory], {
				stdout: "ignore",
				stderr: "ignore",
			})

			try {
				await Promise.race([hasWritten.promise, child.exited])
				child.kill("SIGINT")
				await child.exited
			} finally {
				child.kill("SIGKILL")
				watcher.close()
			}

			let left = await readdir(directory)
			let texts = await Promise.all(
				left.map((name) =>
					readFile(path.join(directory, name), "utf8"),
				),
			)

			// However far it came, no file is in between, and none was added.
			expect(left.sort()).toEqual(names.sort())
			expect(
				texts.filter((text) => text !== MESSY && text !== FORMATTED),
			).toEqual([])
			expect(child.signalCode).toBe("SIGINT")
		})
	})

	describe("--check", () => {
		it("names an unformatted file without writing to it", async () => {
			let messy = await file("Messy.es", MESSY)
			let { code, stdout, stderr } = await runCaptured(["--check", messy])

			expect(code).toBe(EXIT_FAILURE)
			expect(stdout).toBe("")
			expect(stderr).toBe(
				`  FORMAT CHECK FAILED  ${messy} would change · 1 line re-indented\n`,
			)
			expect(await readFile(messy, "utf8")).toBe(MESSY)
		})

		it("passes a formatted file", async () => {
			let formatted = await file("Formatted.es", FORMATTED)
			let { code } = await runCaptured(["--check", formatted])

			expect(code).toBe(EXIT_SUCCESS)
		})
	})

	describe("directories", () => {
		it("formats every .es file under a directory, and nothing else", async () => {
			let shallow = await file("Shallow.es", MESSY)
			let nested = await file(path.join("deep", "Nested.es"), MESSY)
			let other = await file("notes.txt", "not essence\n")

			let { code, stdout } = await runCaptured([directory])

			expect(code).toBe(EXIT_SUCCESS)
			expect(stdout).toContain("FORMAT SUCCESSFUL  2 files formatted")
			expect(await readFile(shallow, "utf8")).toBe(FORMATTED)
			expect(await readFile(nested, "utf8")).toBe(FORMATTED)
			expect(await readFile(other, "utf8")).toBe("not essence\n")
		})

		it("takes a named file as it is, whatever its extension", async () => {
			let odd = await file("Odd.essence", MESSY)
			let { code } = await runCaptured([odd])

			expect(code).toBe(EXIT_SUCCESS)
			expect(await readFile(odd, "utf8")).toBe(FORMATTED)
		})
	})

	describe("skipped and excluded paths", () => {
		let previous = process.cwd()

		// The project file is found from the working directory, so these run
		// inside the project.
		beforeEach(async () => {
			await file("essence.json", '{ "exclude": ["broken"] }\n')
			await file(path.join(".git", "Object.es"), MESSY)
			await file(path.join("node_modules", "Package.es"), MESSY)
			await file(path.join("broken", "Corpus.es"), MESSY)
			await file("Ordinary.es", MESSY)

			previous = process.cwd()
			process.chdir(directory)
		})

		afterEach(() => {
			process.chdir(previous)
		})

		it("leaves skipped directories and the project's exclude out of a directory", async () => {
			let { code, stdout, stderr } = await runCaptured(["--check", "."])

			expect(code).toBe(EXIT_FAILURE)
			expect(stdout).toBe("")
			expect(stderr).toBe(
				"  FORMAT CHECK FAILED  Ordinary.es would change · 1 line re-indented\n",
			)
		})

		it("leaves skipped directories and the project's exclude out of a glob", async () => {
			let { code, stdout, stderr } = await runCaptured([
				"--check",
				"**/*.es",
			])

			expect(code).toBe(EXIT_FAILURE)
			expect(stdout).toBe("")
			expect(stderr).toBe(
				"  FORMAT CHECK FAILED  Ordinary.es would change · 1 line re-indented\n",
			)
		})

		it("formats a skipped or excluded file it is handed by name", async () => {
			let installed = path.join("node_modules", "Package.es")
			let excluded = path.join("broken", "Corpus.es")
			let { code } = await runCaptured([installed, excluded])

			expect(code).toBe(EXIT_SUCCESS)
			expect(await readFile(installed, "utf8")).toBe(FORMATTED)
			expect(await readFile(excluded, "utf8")).toBe(FORMATTED)
		})
	})
})

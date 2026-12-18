import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"
import { pathToFileURL } from "node:url"

import { repositoryFiles } from "@essence-lang/fixtures/repository"
import { spawnAndWait } from "@essence-lang/fixtures/spawn"

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, "../../..")
const SKIP_SCRIPT = path.join(
	REPOSITORY_ROOT,
	"packages/website/scripts/skipDeploy.sh",
)

type NetlifyConfiguration = {
	build?: { ignore?: unknown; environment?: { BUN_VERSION?: unknown } }
}

let configuration = Bun.TOML.parse(
	readFileSync(path.join(REPOSITORY_ROOT, "netlify.toml"), "utf8"),
) as NetlifyConfiguration

// Netlify installs the Bun `BUN_VERSION` names, so the site is built by
// the Bun that development and CI run only while it matches `.bun-version`.
describe("the Netlify deploy", () => {
	it("builds with the Bun `.bun-version` pins", () => {
		let pinned = readFileSync(
			path.join(REPOSITORY_ROOT, ".bun-version"),
			"utf8",
		).trim()

		expect(configuration.build?.environment?.BUN_VERSION).toBe(pinned)
	})

	it("asks the skip script whether to build", () => {
		expect(configuration.build?.ignore).toBe(
			"bash ./packages/website/scripts/skipDeploy.sh",
		)
	})
})

function skipInputs(): Array<string> {
	let list = /^INPUTS=\(\n(.*?)^\)/ms.exec(readFileSync(SKIP_SCRIPT, "utf8"))

	return (list?.[1] ?? "")
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "")
}

function isCovered(file: string, inputs: Array<string>): boolean {
	return inputs.some(
		(input) => file === input || file.startsWith(`${input}/`),
	)
}

// Every file of the repository the site's sources name, followed through the
// files they name in turn. A sample in a fence names nothing.
async function filesTheSiteReads(): Promise<Set<string>> {
	let queue = (await repositoryFiles(REPOSITORY_ROOT)).filter(
		(file) =>
			file.startsWith("packages/website/src/") ||
			file === "packages/website/astro.config.ts",
	)
	let read = new Set<string>()

	for (let file of queue) {
		if (read.has(file)) {
			continue
		}

		read.add(file)

		if (!/\.(astro|mdx?|ts)$/.test(file)) {
			continue
		}

		let source = path.join(REPOSITORY_ROOT, file)
		let code = readFileSync(source, "utf8").replace(/^```.*?^```/gms, "")

		for (let [, specifier] of code.matchAll(
			/"((?:\.\.?|@essence-lang)\/[^"\s]+)"/g,
		)) {
			let found: string

			try {
				found = Bun.resolveSync(specifier, path.dirname(source))
			} catch {
				continue
			}

			queue.push(path.relative(REPOSITORY_ROOT, found))
		}
	}

	return read
}

describe("the files a deploy depends on", () => {
	it("are all there", () => {
		let inputs = skipInputs()

		expect(inputs).not.toBeEmpty()
		expect(
			inputs.filter(
				(input) => !existsSync(path.join(REPOSITORY_ROOT, input)),
			),
		).toEqual([])
	})

	it("hold every file the site reads", async () => {
		let inputs = skipInputs()
		let read = [...(await filesTheSiteReads())]

		// One from another package, so a walk that finds none fails here.
		expect(read).toContain("packages/cli/src/commands.ts")
		expect(read.filter((file) => !isCovered(file, inputs))).toEqual([])
	})
})

describe("skipping a deploy", () => {
	let folder: string
	let origin: string
	let commits: { live: string; docs: string }

	async function git(...command: Array<string>): Promise<string> {
		let run = await spawnAndWait(
			["git", "-c", "user.name=a", "-c", "user.email=a@b.c", ...command],
			{
				cwd: origin,
				env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" },
			},
		)

		expect(run.code, run.stderr).toBe(0)

		return run.stdout.trim()
	}

	async function commit(file: string, contents: string): Promise<string> {
		let target = path.join(origin, file)

		mkdirSync(path.dirname(target), { recursive: true })
		writeFileSync(target, contents)
		await git("add", "-A")
		await git("commit", "--quiet", "-m", file)

		return git("rev-parse", "HEAD")
	}

	// A clone as Netlify makes one, of a single branch and with no more history
	// than `depth`. The live site is a file, so no test reaches the network.
	async function skips(
		branch: string,
		options: { pullRequest: boolean; live?: string; depth?: number },
	): Promise<boolean> {
		let clone = mkdtempSync(path.join(folder, "clone-"))
		let live = path.join(clone, "commit.txt")

		await git(
			"clone",
			"--quiet",
			"--single-branch",
			`--branch=${branch}`,
			...(options.depth === undefined
				? []
				: [`--depth=${options.depth}`]),
			pathToFileURL(origin).href,
			path.join(clone, "site"),
		)

		if (options.live !== undefined) {
			writeFileSync(live, options.live)
		}

		let run = await spawnAndWait(["bash", SKIP_SCRIPT], {
			cwd: path.join(clone, "site"),
			env: {
				...process.env,
				GIT_CONFIG_GLOBAL: "/dev/null",
				COMMIT_REF: await git("rev-parse", branch),
				PULL_REQUEST: String(options.pullRequest),
				LIVE_COMMIT_URL: pathToFileURL(live).href,
			},
		})

		expect(run.stdout).toStartWith(run.code === 0 ? "Skipping" : "Building")

		return run.code === 0
	}

	beforeAll(async () => {
		folder = mkdtempSync(path.join(tmpdir(), "essence-deploy-"))
		origin = path.join(folder, "origin")
		mkdirSync(origin)
		await git("init", "--quiet", "--initial-branch=master")

		let page = "packages/website/src/page.mdx"
		let live = await commit(page, "one")
		await commit("packages/compiler/src/a.ts", "one")

		await git("branch", "compiler-only")
		await git("switch", "--quiet", "-c", "behind", live)
		await commit("packages/compiler/src/b.ts", "one")

		await git("switch", "--quiet", "-c", "page", "compiler-only")
		await commit(page, "three")

		await git("switch", "--quiet", "master")
		let docs = await commit(page, "two")

		await git("branch", "docs")
		await commit(page, "one")

		commits = { live, docs }
	})

	afterAll(() => {
		rmSync(folder, { recursive: true, force: true })
	})

	it("builds a pull request only when it changes the site", async () => {
		expect(await skips("page", { pullRequest: true })).toBe(false)
		expect(await skips("compiler-only", { pullRequest: true })).toBe(true)
	})

	it("ignores what master changed after a pull request left it", async () => {
		expect(await skips("behind", { pullRequest: true })).toBe(true)
	})

	it("reads the history a shallow clone leaves out", async () => {
		expect(await skips("behind", { pullRequest: true, depth: 1 })).toBe(
			true,
		)
		expect(await skips("page", { pullRequest: true, depth: 1 })).toBe(false)
		expect(
			await skips("compiler-only", {
				pullRequest: false,
				live: commits.live,
				depth: 1,
			}),
		).toBe(true)
	})

	it("compares production with the live commit", async () => {
		expect(
			await skips("compiler-only", {
				pullRequest: false,
				live: commits.live,
			}),
		).toBe(true)
		expect(
			await skips("docs", { pullRequest: false, live: commits.live }),
		).toBe(false)
		expect(
			await skips("master", { pullRequest: false, live: commits.docs }),
		).toBe(false)
	})

	it("builds production when the live commit is missing or unknown", async () => {
		for (let live of [undefined, "", "<html>", "0".repeat(40)]) {
			expect(
				await skips("compiler-only", { pullRequest: false, live }),
			).toBe(false)
		}
	})
})

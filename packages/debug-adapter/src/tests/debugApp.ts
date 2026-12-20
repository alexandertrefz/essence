import { type ChildProcess, spawn } from "node:child_process"
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"

import { STDLIB_DIRECTORY } from "@essence-lang/standard-library"

import { CdpConnection } from "../cdp"
import { findTarget } from "../endpoint"

// Apps that run Essence for themselves, for the specs that attach to one. A Vite
// dev server serves a page in a real Chrome, or runs its modules under Node.

const REPOSITORY = path.resolve(import.meta.dirname, "../../../..")

// Chrome as the CI's runner and a Mac have it.
export const chromeExecutable =
	[
		process.env["CHROME_PATH"],
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		"/usr/bin/google-chrome",
		"/usr/bin/chromium",
	].find((candidate) => candidate !== undefined && existsSync(candidate)) ??
	null

// A directory that resolves the repository's packages.
export function appDirectory(files: Record<string, string>): string {
	let directory = realpathSync(
		mkdtempSync(path.join(tmpdir(), "essence-app-spec-")),
	)

	for (let [name, text] of Object.entries(files)) {
		let file = path.join(directory, name)

		mkdirSync(path.dirname(file), { recursive: true })
		writeFileSync(file, text)
	}

	symlinkSync(
		path.join(REPOSITORY, "node_modules"),
		path.join(directory, "node_modules"),
	)

	return directory
}

// The address an inspector prints as it starts to listen.
function inspectorOf(child: ChildProcess): Promise<URL> {
	return new Promise((resolve, reject) => {
		let printed = ""

		child.stderr!.on("data", (chunk: Buffer) => {
			printed += chunk.toString()

			let found = /listening on (ws:\/\/\S+)/.exec(printed)

			if (found !== null) {
				resolve(new URL(found[1]!))
			}
		})
		child.on("error", reject)
		child.on("exit", () =>
			reject(new Error(`It ended before it listened:\n${printed}`)),
		)
	})
}

async function stopped(child: ChildProcess): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null) {
		return
	}

	let exited = new Promise((resolve) => child.once("exit", resolve))

	child.kill("SIGKILL")
	await exited
}

export type Browser = Awaited<ReturnType<typeof startChrome>>

export async function startChrome() {
	let profile = mkdtempSync(path.join(tmpdir(), "essence-chrome-spec-"))
	let child = spawn(
		chromeExecutable!,
		[
			"--headless=new",
			"--remote-debugging-port=0",
			`--user-data-dir=${profile}`,
			"--no-first-run",
			"--no-default-browser-check",
			// The CI's runner lets no process make a sandbox.
			...(process.platform === "linux" ? ["--no-sandbox"] : []),
			"about:blank",
		],
		{ stdio: ["ignore", "ignore", "pipe"] },
	)
	let port = Number((await inspectorOf(child)).port)

	return {
		port,
		// A page, with the connection that a JavaScript debugger would have.
		open: async (url: string) => {
			let { id, webSocketDebuggerUrl } = (await (
				await fetch(
					`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`,
					{ method: "PUT" },
				)
			).json()) as { id: string; webSocketDebuggerUrl: string }

			return {
				cdp: await CdpConnection.connect(webSocketDebuggerUrl),
				close: () => fetch(`http://127.0.0.1:${port}/json/close/${id}`),
			}
		},
		stop: async () => {
			await stopped(child)
			rmSync(profile, {
				recursive: true,
				force: true,
				// Chrome's helpers write to it a moment longer.
				maxRetries: 10,
				retryDelay: 100,
			})
		},
	}
}

// Node runs no TypeScript without extensions, so the plugin is bundled. It reads
// the library and the runtime beside itself, as the extension's bundles do.
export async function bundledPlugin(): Promise<string> {
	let directory = realpathSync(
		mkdtempSync(path.join(tmpdir(), "essence-plugin-spec-")),
	)
	let built = await Bun.build({
		entrypoints: [
			path.join(REPOSITORY, "packages/client/src/vite-plugin.ts"),
		],
		target: "node",
		external: ["vite", "esbuild"],
		outdir: directory,
		naming: "plugin.mjs",
	})

	if (!built.success) {
		throw new AggregateError(built.logs, "The plugin did not bundle.")
	}

	cpSync(STDLIB_DIRECTORY, path.join(directory, "standard-library"), {
		recursive: true,
	})
	cpSync(
		path.join(REPOSITORY, "packages/runtime/src"),
		path.join(directory, "runtime"),
		{ recursive: true },
	)
	symlinkSync(
		path.join(REPOSITORY, "node_modules"),
		path.join(directory, "node_modules"),
	)

	return directory
}

// A Vite server that Node runs, with the exports of one module under
// `globalThis.app`.
export async function startNodeServer(
	plugin: string,
	root: string,
	entry: string,
	// What else the server runs, as JavaScript.
	extra: Array<string> = [],
) {
	let server = path.join(plugin, "server.mjs")

	writeFileSync(
		server,
		[
			'import { createServer } from "vite"',
			'import { essence } from "./plugin.mjs"',
			"const [, , root, entry] = process.argv",
			"const server = await createServer({",
			'	root, configFile: false, logLevel: "error",',
			"	plugins: [essence({ declarations: false })],",
			"	server: { middlewareMode: true, watch: null, ws: false },",
			"	optimizeDeps: { noDiscovery: true, include: [] },",
			"})",
			"globalThis.app = await server.ssrLoadModule(entry)",
			"setInterval(() => {}, 1000)",
			...extra,
		].join("\n"),
	)

	let child = spawn("node", ["--inspect=127.0.0.1:0", server, root, entry], {
		stdio: ["ignore", "ignore", "pipe"],
	})
	let { port } = await inspectorOf(child)
	let { webSocketUrl } = await findTarget({
		port: Number(port),
		address: "127.0.0.1",
		url: null,
	})

	return {
		port: Number(port),
		cdp: await CdpConnection.connect(webSocketUrl),
		stop: () => stopped(child),
	}
}

// Asks the app until it answers something that counts.
export async function eventually(
	cdp: CdpConnection,
	expression: string,
): Promise<unknown> {
	let deadline = Date.now() + 20_000

	while (true) {
		let answer = await evaluated(cdp, expression).catch(() => undefined)

		if (answer) {
			return answer
		}

		if (Date.now() > deadline) {
			throw new Error(`'${expression}' never held.`)
		}

		await new Promise((resolve) => setTimeout(resolve, 20))
	}
}

export async function evaluated(
	cdp: CdpConnection,
	expression: string,
): Promise<unknown> {
	let { result, exceptionDetails } = await cdp.send<{
		result: { value?: unknown; description?: string }
		exceptionDetails?: { exception?: { description?: string } }
	}>("Runtime.evaluate", {
		expression,
		returnByValue: true,
		awaitPromise: true,
	})

	if (exceptionDetails !== undefined) {
		throw new Error(exceptionDetails.exception?.description)
	}

	return result.value
}

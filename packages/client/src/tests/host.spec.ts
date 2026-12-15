import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"

import { EssenceCompileError } from "../compile-error"
import { type HostCapabilities, type HostRequest, loadModule } from "../index"

// A JavaScript host hands a Module its capabilities through `loadModule`. See
// "Capabilities" in packages/client/DEVELOPMENT.md.

let cacheDirectory = ""

beforeAll(() => {
	cacheDirectory = realpathSync.native(
		mkdtempSync(path.join(tmpdir(), "essence-client-host-")),
	)
})

afterAll(() => {
	rmSync(cacheDirectory, { recursive: true, force: true })
})

const entry = path.join(import.meta.dirname, "files", "Capabilities.es")

type Exported = {
	greet: (name: string) => unknown
	heard: () => string | undefined
	later: (name: string) => Promise<string>
	roll: () => bigint
	status: (url: string) => Promise<string>
}

async function loaded(host?: HostCapabilities): Promise<Exported> {
	let module = await loadModule(entry, { cacheDirectory, host })

	return module.exports as unknown as Exported
}

// A terminal that keeps what it is handed, and reads `input`.
function recording(input?: string) {
	let written: Array<[string, string]> = []
	let terminal = {
		write: (text: string, stream: "Output" | "Error") => {
			written.push([text, stream])
		},
		readLine: () => input,
		readAll: () => input ?? "",
	}

	return { written, terminal }
}

function everything(terminal: HostCapabilities["terminal"]): HostCapabilities {
	return {
		terminal,
		timer: "standard",
		random: "standard",
		http: "standard",
	}
}

describe("A host's own capabilities", () => {
	it("lists what the graph performs with", async () => {
		let module = await loadModule(entry, { cacheDirectory })

		expect(module.capabilities).toEqual([
			"http",
			"random",
			"terminal",
			"timer",
		])
	})

	it("writes and reads through the host's terminal", async () => {
		let { written, terminal } = recording("typed")
		let exported = await loaded(everything(terminal))

		exported.greet("Ada")

		expect(written).toEqual([
			["Hello, Ada!\n", "Output"],
			["done", "Error"],
		])
		expect(exported.heard()).toBe("typed")
	})

	it("waits through the host's timer, at every start", async () => {
		let slept: Array<bigint> = []
		let exported = await loaded({
			...everything("standard"),
			timer: {
				sleep: async (milliseconds) => {
					slept.push(milliseconds)
				},
			},
		})

		expect(await exported.later("Bo")).toBe("late Bo")
		expect(slept).toEqual([5n])
	})

	it("draws the same values from one seed", async () => {
		let first = await loaded({
			...everything("standard"),
			random: { seed: "fixed" },
		})
		let second = await loaded({
			...everything("standard"),
			random: { seed: "fixed" },
		})

		expect(first.roll()).toBe(second.roll())
	})

	it("sends through the host's http, a Result answering", async () => {
		let requests: Array<HostRequest> = []
		let exported = await loaded({
			...everything("standard"),
			http: {
				send: async (request) => {
					requests.push(request)

					return {
						$case: "Result#Value",
						item: { status: 200n, headers: new Map(), body: "hi" },
					}
				},
			},
		})

		expect(await exported.status("https://example.com")).toBe("200 hi")
		expect(requests).toEqual([
			{
				url: "https://example.com",
				method: "Get",
				headers: new Map(),
				body: undefined,
				redirects: "Follow",
			},
		])
	})

	it("hands the Module a failure the host's http answers", async () => {
		let exported = await loaded({
			...everything("standard"),
			http: {
				send: () => ({
					$case: "Result#Failure",
					reason: { $case: "Unreachable", reason: "offline" },
				}),
			},
		})

		expect(await exported.status("https://example.com")).toBe(
			'Unreachable("offline")',
		)
	})

	// Each bundle file is one instance per process, so another host gets a
	// copy of its own.
	it("keeps two hosts of one Module apart", async () => {
		let one = recording()
		let two = recording()
		let first = await loaded(everything(one.terminal))
		let second = await loaded(everything(two.terminal))

		second.greet("Cy")
		first.greet("Di")

		expect(one.written.map(([text]) => text)).toEqual([
			"Hello, Di!\n",
			"done",
		])
		expect(two.written.map(([text]) => text)).toEqual([
			"Hello, Cy!\n",
			"done",
		])
	})

	it("shares one instance between loads handing in one host", async () => {
		let { terminal } = recording()
		let host = everything(terminal)
		let first = await loadModule(entry, { cacheDirectory, host })
		let second = await loadModule(entry, { cacheDirectory, host })

		expect(second.bridge.typeKey).toBe(first.bridge.typeKey)
	})

	it("refuses a capability the Module names and the host leaves out", async () => {
		let refused = await loadModule(entry, {
			cacheDirectory,
			host: { terminal: "standard" },
		}).catch((error: unknown) => error)

		expect(refused).toBeInstanceOf(EssenceCompileError)
		expect(
			(refused as EssenceCompileError).diagnosticGroups.flatMap((group) =>
				group.diagnostics.map((diagnostic) => [
					diagnostic.code,
					diagnostic.message,
				]),
			),
		).toEqual([
			["missing-capability", "The host hands in no 'http'"],
			["missing-capability", "The host hands in no 'random'"],
			["missing-capability", "The host hands in no 'timer'"],
		])
	})

	it("refuses a name the host does not offer, before compiling", async () => {
		expect(
			loaded({ terminl: "standard" } as unknown as HostCapabilities),
		).rejects.toThrow(
			"The host offers no 'terminl'. It offers 'http', 'random', 'terminal', 'timer'.",
		)
	})

	it("refuses a capability of the wrong shape where it is installed", async () => {
		expect(
			loaded({
				...everything("standard"),
				random: { seed: 7 } as unknown as { seed: string },
			}),
		).rejects.toThrow('host.random takes "standard" or { seed: string }.')
		expect(
			loaded(everything({ write: "loud" } as unknown as "standard")),
		).rejects.toThrow("host.terminal")
	})
})

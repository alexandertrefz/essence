import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs"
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
		await expect(
			loaded({ terminl: "standard" } as unknown as HostCapabilities),
		).rejects.toThrow(
			"The host offers no 'terminl'. It offers 'clock', 'files', 'http', 'random', 'terminal', 'timer'.",
		)
	})

	it("refuses a capability of the wrong shape where it is installed", async () => {
		await expect(
			loaded({
				...everything("standard"),
				random: { seed: 7 } as unknown as { seed: string },
			}),
		).rejects.toThrow('host.random takes "standard" or { seed: string }.')
		await expect(
			loaded(everything({ write: "loud" } as unknown as "standard")),
		).rejects.toThrow("host.terminal")
	})

	// Installed before the bundle's Module bodies run, so a top-level Constant
	// performs with the host's own too.
	it("hands the host's capabilities to what runs as the Module loads", async () => {
		let atLoad = path.join(import.meta.dirname, "files", "AtLoad.es")
		let load = async () => {
			let { written, terminal } = recording()
			let module = await loadModule(atLoad, {
				cacheDirectory,
				host: { terminal, random: { seed: "fixed" } },
			})

			return { written, lucky: module.exports.lucky }
		}
		let first = await load()
		let second = await load()

		expect(first.written).toEqual([["loaded\n", "Output"]])
		expect(second.written).toEqual([["loaded\n", "Output"]])
		expect(second.lucky).toBe(first.lucky)
	})

	it("reads the time through the host's clock", async () => {
		let clocked = path.join(import.meta.dirname, "files", "Clocked.es")
		let module = await loadModule(clocked, {
			cacheDirectory,
			host: { clock: { now: () => ({ nanoseconds: 1_500_000_000n }) } },
		})
		let exports = module.exports as unknown as {
			stamp: () => string
			moment: () => { nanoseconds: bigint }
		}

		expect(exports.stamp()).toBe("1970-01-01T00:00:01.5Z")
		expect(exports.moment()).toEqual({ nanoseconds: 1_500_000_000n })
	})

	it("reads the zone through the host's clock, and UTC without one", async () => {
		let clocked = path.join(import.meta.dirname, "files", "Clocked.es")
		let load = async (zone?: () => { identifier: string }) => {
			let module = await loadModule(clocked, {
				cacheDirectory,
				host: { clock: { now: () => ({ nanoseconds: 0n }), zone } },
			})

			return (module.exports as unknown as { local: () => string }).local
		}

		expect((await load(() => ({ identifier: "Asia/Tokyo" })))()).toBe(
			"1970-01-01T09:00:00",
		)
		expect((await load())()).toBe("1970-01-01T00:00:00")
		expect(await load(() => ({ identifier: "Atlantis/Capital" }))).toThrow(
			'host.clock.zone answered "Atlantis/Capital", which is no zone identifier the host knows.',
		)
	})

	it("reads the host's own clock as the standard one", async () => {
		let clocked = path.join(import.meta.dirname, "files", "Clocked.es")
		let module = await loadModule(clocked, {
			cacheDirectory,
			host: { clock: "standard" },
		})
		let before = BigInt(Date.now()) * 1_000_000n
		let { nanoseconds } = (
			module.exports as unknown as {
				moment: () => { nanoseconds: bigint }
			}
		).moment()

		expect(nanoseconds).toBeGreaterThanOrEqual(before)
		expect(nanoseconds).toBeLessThanOrEqual(BigInt(Date.now()) * 1_000_000n)
	})
	it("reads and writes through the host's files", async () => {
		let stored = new Map([["box/a.txt", "one"]])
		let answered = <Value>(item: Value) =>
			({ $case: "Result#Value", item }) as const
		let module = await loadModule(filed, {
			cacheDirectory,
			host: {
				files: {
					readText: async (at) => {
						let text = stored.get(at)

						return text === undefined
							? {
									$case: "Result#Failure",
									reason: { $case: "NotFound", path: at },
								}
							: answered(text)
					},
					writeText: (text, at) => {
						stored.set(at, text)

						return answered({})
					},
					append: () => answered({}),
					exists: (at) => stored.has(at),
					list: () =>
						answered(
							[...stored.keys()].map((key) => path.basename(key)),
						),
					remove: () => answered({}),
				},
			},
		})

		expect(await copied(module, "box/a.txt", "box/b.txt", "box")).toBe(
			'Value("one") Value({}) a.txt,b.txt true',
		)
		expect(stored.get("box/b.txt")).toBe("one")
		expect(await copied(module, "box/c.txt", "box/d.txt", "box")).toBe(
			'Failure(NotFound("box/c.txt")) Value({}) a.txt,b.txt,d.txt true',
		)
	})

	it("reads and writes the host's own files as the standard ones", async () => {
		let folder = path.join(cacheDirectory, "filed")
		let module = await loadModule(filed, {
			cacheDirectory,
			host: { files: "standard" },
		})

		mkdirSync(folder)
		writeFileSync(path.join(folder, "a.txt"), "one")

		expect(
			await copied(
				module,
				path.join(folder, "a.txt"),
				path.join(folder, "deeper", "b.txt"),
				folder,
			),
		).toBe('Value("one") Value({}) a.txt,deeper true')
		expect(readFileSync(path.join(folder, "deeper", "b.txt"), "utf8")).toBe(
			"one",
		)
	})
})

const filed = path.join(import.meta.dirname, "files", "Filed.es")

function copied(
	module: { exports: unknown },
	from: string,
	to: string,
	listing: string,
): Promise<string> {
	return (
		module.exports as {
			copy: (from: string, to: string, listing: string) => Promise<string>
		}
	).copy(from, to, listing)
}

describe("A capability the Module defines", () => {
	const defined = path.join(import.meta.dirname, "files", "Defined.es")

	type Remembering = {
		remember: (name: string) => string
		fetched: (key: string) => Promise<string>
	}

	function store(memory: Map<string, string>) {
		return {
			read: (key: string) => memory.get(key),
			write: (key: string, value: string) => {
				memory.set(key, value)
			},
			fetch: async (key: string) => `fetched ${key}`,
		}
	}

	it("is built out of the object the host hands in", async () => {
		let memory = new Map<string, string>()
		let module = await loadModule(defined, {
			cacheDirectory,
			host: { storage: store(memory) },
		})
		let exported = module.exports as unknown as Remembering

		expect(module.capabilities).toEqual(["storage"])
		expect(exported.remember("Ada")).toBe("Ada")
		expect(memory.get("last")).toBe("Ada")
		expect(await exported.fetched("a")).toBe("fetched a")
	})

	it("is missing where no host is given", async () => {
		let refused = await loadModule(defined, { cacheDirectory }).catch(
			(error: unknown) => error,
		)

		expect(refused).toBeInstanceOf(EssenceCompileError)
		expect(
			(refused as EssenceCompileError).diagnosticGroups.flatMap((group) =>
				group.diagnostics.map((diagnostic) => diagnostic.code),
			),
		).toEqual(["missing-capability"])
	})

	it("refuses an object of the wrong shape where it is built", async () => {
		await expect(
			loadModule(defined, {
				cacheDirectory,
				host: { storage: { read: () => undefined } },
			}),
		).rejects.toThrow("host.storage → .write")
	})

	it("offers its name beside the host's own", async () => {
		await expect(
			loadModule(defined, {
				cacheDirectory,
				host: { storage: store(new Map()), storge: {} },
			}),
		).rejects.toThrow(
			"The host offers no 'storge'. It offers 'clock', 'files', 'http', 'random', 'storage', 'terminal', 'timer'.",
		)
	})
})

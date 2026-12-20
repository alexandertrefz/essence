import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
} from "bun:test"
import { rmSync, writeFileSync } from "node:fs"
import * as path from "node:path"

import { essence } from "@essence-lang/client/vite-plugin"
import { createServer, type ViteDevServer } from "vite"

import { CdpConnection } from "../cdp"
import {
	appDirectory,
	type Browser,
	bundledPlugin,
	chromeExecutable,
	evaluated,
	eventually,
	startChrome,
	startNodeServer,
} from "./debugApp"
import { debugApp, type DebuggedProgram } from "./debugProgram"

const shop = (price: number, head: Array<string> = []) =>
	[
		"implementation {",
		...head,
		`	constant price = ${price}`,
		"	choice Size { Small, Large }",
		"	function priced(_ count: Integer, in size: Size) -> Integer {",
		"		constant total = price::multiply(with count)",
		"		<- total // priced",
		"	}",
		"}",
		"",
		"export {",
		"	Size",
		"	price",
		"	priced",
		"}",
		"",
	].join("\n")

const game = [
	"import {",
	'	from "./Shop.es" { Size priced }',
	"}",
	"",
	"implementation {",
	"	constant fee = 1",
	"	function order(_ count: Integer) -> Integer {",
	"		constant size: Size = #Large",
	"		constant cost = priced(count, in size) // call",
	"		constant whole = cost::add(fee)",
	"		<- whole // order",
	"	}",
	"}",
	"",
	"export {",
	"	order",
	"}",
	"",
].join("\n")

const files = { "src/Game.es": game, "src/Shop.es": shop(5) }

describe.skipIf(chromeExecutable === null)("A page in Chrome", () => {
	let browser: Browser
	let directory: string
	let server: ViteDevServer
	let page: Awaited<ReturnType<Browser["open"]>>
	let program: DebuggedProgram | null = null

	beforeAll(async () => {
		browser = await startChrome()
	}, 60_000)

	afterAll(async () => {
		await browser?.stop()
	})

	beforeEach(async () => {
		directory = appDirectory({
			...files,
			"index.html": '<script type="module" src="/src/main.js"></script>',
			// The page keeps what it was given first beside what came last.
			"src/main.js": [
				'import * as first from "./Game.es"',
				"window.first = first",
				"window.app = first",
				"window.updates = 0",
				"function ticked() {",
				"	window.ticks = (window.ticks ?? 0) + 1",
				"}",
				"window.ticked = ticked",
				'import.meta.hot?.accept("./Game.es", (module) => {',
				"	window.app = module",
				"	window.updates += 1",
				"})",
			].join("\n"),
		})
		server = await createServer({
			root: directory,
			configFile: false,
			logLevel: "silent",
			plugins: [essence({ declarations: false })],
			// The specs report each change themselves.
			server: {
				port: 0,
				host: "127.0.0.1",
				watch: null,
				fs: { strict: false },
			},
			optimizeDeps: { noDiscovery: true, include: [] },
		})
		await server.listen()

		let { port } = server.httpServer!.address() as { port: number }

		page = await browser.open(`http://127.0.0.1:${port}/`)
		await eventually(page.cdp, "window.app !== undefined")
	}, 60_000)

	afterEach(async () => {
		await program?.stop()
		program = null
		page.cdp.close()
		await page.close()
		await server.close()
		rmSync(directory, { recursive: true, force: true })
	})

	let attach = async () => {
		let { port } = server.httpServer!.address() as { port: number }

		program = await debugApp(directory, files, {
			port: browser.port,
			url: `:${port}/`,
		})

		return program
	}
	// The answer comes once the page goes on, so nobody waits for it here.
	let call = (text: string) => {
		let answer = evaluated(page.cdp, text)

		answer.catch(() => {})

		return answer
	}
	let calling = (text: string) => async () => {
		void call(text)
	}

	it("stops in a module, with its names, its lines and its values", async () => {
		let { breakpoints, lineOf, ready, next, frames, scopes, evaluate } =
			await attach()

		expect(
			await breakpoints(
				[{ line: lineOf("// priced", "src/Shop.es") }],
				"src/Shop.es",
			),
		).toMatchObject([
			{ verified: true, line: lineOf("// priced", "src/Shop.es") },
		])
		await ready()
		expect(await next(calling("app.order(3)"))).toBe("breakpoint")
		expect(
			(await frames()).map(({ name, line, source }) => [
				name,
				line,
				source?.path,
			]),
		).toEqual([
			[
				"priced",
				lineOf("// priced", "src/Shop.es"),
				path.join(directory, "src/Shop.es"),
			],
			[
				"order",
				lineOf("// call", "src/Game.es"),
				path.join(directory, "src/Game.es"),
			],
		])

		let rows = await scopes()

		expect(rows["Local"]).toEqual([
			"count = 3",
			"size = Size#Large",
			"total = 15",
		])
		expect(rows["Module"]).toContain("price = 5")
		expect(rows["Module"]!.join("\n")).not.toContain("$")
		expect(await evaluate("total")).toBe("15")
		expect(await evaluate("total::add(price)")).toBe("20")
		expect(await evaluate("size::is(#Large)")).toBe("true")
		expect(await evaluate("priced(2, in Size#Small)")).toBe("10")
	}, 60_000)

	it("steps from one module into the other and back", async () => {
		let { client, breakpoints, lineOf, ready, next, place } = await attach()
		let call = lineOf("// call", "src/Game.es")

		await breakpoints([{ line: call }], "src/Game.es")
		await ready()
		await next(calling("app.order(3)"))
		expect(await next(() => client.stepInRequest({ threadId: 1 }))).toBe(
			"step",
		)
		expect(await place()).toBe(
			`priced:${lineOf("constant total", "src/Shop.es")}`,
		)
		expect(await next(() => client.stepOutRequest({ threadId: 1 }))).toBe(
			"step",
		)
		expect(await place()).toBe(`order:${call + 1}`)
		expect(await next(() => client.nextRequest({ threadId: 1 }))).toBe(
			"step",
		)
		expect(await place()).toBe(`order:${call + 2}`)
		// Nothing of this call is left to stop in, so the next one does.
		await client.continueRequest({ threadId: 1 })
		expect(await next(calling("app.order(4)"))).toBe("breakpoint")
	}, 60_000)

	it("offers the call into the other module as one to enter", async () => {
		let { client, breakpoints, lineOf, ready, next, frames, place } =
			await attach()

		await breakpoints(
			[{ line: lineOf("// call", "src/Game.es") }],
			"src/Game.es",
		)
		await ready()
		await next(calling("app.order(3)"))

		let { targets } = (
			await client.stepInTargetsRequest({
				frameId: (await frames())[0]!.id,
			})
		).body

		expect(targets.map(({ label }) => label)).toEqual(["priced()"])
		expect(
			await next(() =>
				client.stepInRequest({
					threadId: 1,
					targetId: targets[0]!.id,
				}),
			),
		).toBe("step")
		expect(await place()).toBe(
			`priced:${lineOf("constant total", "src/Shop.es")}`,
		)
	}, 60_000)

	it("moves a breakpoint into an edited module, and reads both copies", async () => {
		let { client, breakpoints, ready, next, frames, evaluate } =
			await attach()
		let shopPath = path.join(directory, "src/Shop.es")
		let oldLine = 6
		let edited = shop(70, ["	// A line more.", "	// And another."])

		await ready()
		writeFileSync(shopPath, edited)

		let changed = client.waitForEvent("breakpoint")

		// The editor sends the breakpoint at its new line once the file is saved,
		// which the page may not have loaded yet.
		await breakpoints([{ line: oldLine + 2 }], "src/Shop.es")
		server.watcher.emit("change", shopPath)
		await eventually(page.cdp, "window.updates === 1")
		expect((await changed).body.breakpoint).toMatchObject({
			verified: true,
			line: oldLine + 2,
		})
		expect(await next(calling("app.order(3)"))).toBe("breakpoint")
		expect((await frames())[0]!.line).toBe(oldLine + 2)
		expect(await evaluate("price")).toBe("70")
		expect(await evaluate("total::add(price)")).toBe("280")
		await client.continueRequest({ threadId: 1 })

		await breakpoints([{ line: oldLine }], "src/Shop.es")
		expect(await next(calling("first.order(3)"))).toBe("breakpoint")
		expect(await evaluate("price")).toBe("5")
		expect(await evaluate("total::add(price)")).toBe("20")
	}, 60_000)

	it("keeps its breakpoints and their rules when the page loads anew", async () => {
		let { client, breakpoints, lineOf, ready, next, evaluate, outputs } =
			await attach()

		await breakpoints(
			[
				{
					line: lineOf("constant fee", "src/Game.es"),
				},
				{
					line: lineOf("// call", "src/Game.es"),
					logMessage: "{count::add(fee)} of them",
				},
				{
					line: lineOf("// order", "src/Game.es"),
					condition: "whole::isGreaterThan(20)",
				},
			],
			"src/Game.es",
		)
		await ready()
		// The top of a module is only passed while the page loads.
		expect(
			await next(async () => {
				void page.cdp.send("Page.reload").catch(() => {})
			}),
		).toBe("breakpoint")
		expect(await evaluate("1::add(1)")).toBe("2")
		await client.continueRequest({ threadId: 1 })
		await eventually(page.cdp, "window.app !== undefined")

		expect(await evaluated(page.cdp, "Number(app.order(3))")).toBe(16)
		expect(await next(calling("app.order(4)"))).toBe("breakpoint")
		expect(await evaluate("whole")).toBe("21")
		expect(
			outputs
				.map(({ output }) => output)
				.filter((text) => text.includes("of them")),
		).toEqual(["4 of them\n", "5 of them\n"])
	}, 60_000)

	// VS Code's JavaScript debugger may be attached to the same page.
	it("leaves what another debugger does to that one", async () => {
		let { client, breakpoints, lineOf, ready, next } = await attach()
		let stops: Array<string> = []

		client.on("stopped", ({ body }) => stops.push(body.reason))
		await breakpoints(
			[{ line: lineOf("// order", "src/Game.es") }],
			"src/Game.es",
		)
		await ready()
		await page.cdp.send("Debugger.enable")

		let paused = new Promise<void>((resolve) =>
			page.cdp.on("Debugger.paused", () => resolve()),
		)

		void call("(() => { debugger; return 1 })()")
		await paused
		// A round trip of each, so a stop would have been told of by now.
		await page.cdp.send("Runtime.evaluate", { expression: "1" })
		await client.threadsRequest()
		expect(stops).toEqual([])

		// Asked to pause, it shows where the page stands.
		expect(await next(() => client.pauseRequest({ threadId: 1 }))).toBe(
			"pause",
		)

		let continued = client.waitForEvent("continued")

		await page.cdp.send("Debugger.resume")
		await continued

		expect(await next(calling("app.order(3)"))).toBe("breakpoint")
	}, 60_000)

	it("lets the page go on when it detaches", async () => {
		let { client, breakpoints, lineOf, ready, next } = await attach()

		await breakpoints(
			[{ line: lineOf("// order", "src/Game.es") }],
			"src/Game.es",
		)
		await ready()

		let answer: Promise<unknown>

		await next(async () => {
			answer = call("Number(app.order(3))")
		})
		await client.disconnectRequest({})
		expect(await answer!).toBe(16)
		expect(await evaluated(page.cdp, "Number(app.order(4))")).toBe(21)
	}, 60_000)

	it("ends with the page", async () => {
		let { client, ready } = await attach()

		await ready()

		let ended = client.waitForEvent("terminated")

		await page.close()
		await ended
	}, 60_000)
})

describe("A dev server that Node runs", () => {
	let plugin: string
	let directory: string
	let app: Awaited<ReturnType<typeof startNodeServer>>
	let program: DebuggedProgram | null = null

	beforeAll(async () => {
		plugin = await bundledPlugin()
		directory = appDirectory(files)
		app = await startNodeServer(plugin, directory, "/src/Game.es")
		await eventually(app.cdp, "globalThis.app !== undefined")
	}, 60_000)

	afterEach(async () => {
		await program?.stop()
		program = null
	})

	afterAll(async () => {
		app?.cdp.close()
		await app?.stop()

		for (let each of [plugin, directory]) {
			rmSync(each, { recursive: true, force: true })
		}
	})

	it("stops in a module it runs, with its names and its values", async () => {
		program = await debugApp(directory, files, { port: app.port })

		let { client, breakpoints, lineOf, ready, next } = program
		let { frames, scopes, evaluate, place } = program

		await breakpoints(
			[{ line: lineOf("// call", "src/Game.es") }],
			"src/Game.es",
		)
		await ready()
		expect(
			await next(async () => {
				// Node answers no client while it runs what one of them asked for,
				// so the call comes from the server itself.
				await evaluated(app.cdp, "void setTimeout(() => app.order(3))")
			}),
		).toBe("breakpoint")
		expect((await frames()).map(({ name }) => name)).toEqual(["order"])

		let rows = await scopes()

		expect(rows["Local"]).toEqual(["count = 3", "size = Size#Large"])
		expect(rows["Module"]).toContain("fee = 1")
		expect(Object.values(rows).flat().join("\n")).not.toMatch(/\$|__vite/)
		expect(await evaluate("count::add(fee)")).toBe("4")
		expect(await evaluate("priced(2, in size)")).toBe("10")
		expect(await next(() => client.stepInRequest({ threadId: 1 }))).toBe(
			"step",
		)
		expect(await place()).toBe(
			`priced:${lineOf("constant total", "src/Shop.es")}`,
		)
		expect(await evaluate("price")).toBe("5")
	}, 60_000)

	it("goes on when the debugger has gone", async () => {
		expect(await evaluated(app.cdp, "Number(app.order(3))")).toBe(16)
	}, 60_000)
})

describe("Attaching", () => {
	it("says what is missing", async () => {
		await expect(debugApp("/", {}, {})).rejects.toThrow("names no 'port'")
	}, 60_000)

	it("connects to nothing but what it is given", async () => {
		await expect(
			CdpConnection.connect("ws://127.0.0.1:1/"),
		).rejects.toThrow("could not connect")
	})
})

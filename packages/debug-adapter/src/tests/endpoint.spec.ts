import { afterEach, describe, expect, it } from "bun:test"

import { chosenTarget, findTarget } from "../endpoint"

const page = (url: string, name: string) => ({
	type: "page",
	url,
	webSocketDebuggerUrl: `ws://${name}`,
})

describe("What a debugger attaches to", () => {
	it("is the one program of a Node process", () => {
		expect(
			chosenTarget(
				[
					{
						type: "node",
						url: "file:///app/server.mjs",
						webSocketDebuggerUrl: "ws://node",
					},
				],
				null,
			),
		).toEqual({ webSocketUrl: "ws://node", isPage: false })
	})

	it("is the first page that is not the browser's own", () => {
		let targets = [
			page("chrome://newtab/", "tab"),
			page("devtools://devtools/bundled/inspector.html", "tools"),
			{ ...page("http://localhost:5173/", "worker"), type: "worker" },
			page("http://localhost:5173/", "app"),
			page("http://localhost:4000/", "other"),
		]

		expect(chosenTarget(targets, null)).toEqual({
			webSocketUrl: "ws://app",
			isPage: true,
		})
		expect(chosenTarget(targets, ":4000")).toEqual({
			webSocketUrl: "ws://other",
			isPage: true,
		})
		expect(chosenTarget(targets, ":9999")).toBeNull()
	})
})

describe("Looking for it", () => {
	let server: ReturnType<typeof Bun.serve> | null = null

	afterEach(async () => {
		await server?.stop(true)
		server = null
	})

	let listing = (answer: () => unknown) => {
		server = Bun.serve({
			port: 0,
			hostname: "127.0.0.1",
			fetch: () => Response.json(answer()),
		})

		return { port: server.port!, address: "127.0.0.1", url: null }
	}

	it("waits for a page that is still to open", async () => {
		let asked = 0
		let endpoint = listing(() => {
			asked += 1

			return asked < 3 ? [] : [page("http://localhost:5173/", "app")]
		})

		expect(await findTarget(endpoint)).toEqual({
			webSocketUrl: "ws://app",
			isPage: true,
		})
		expect(asked).toBe(3)
	})

	it("says how to start the app where nothing listens", async () => {
		let endpoint = listing(() => [])

		await server!.stop(true)

		await expect(findTarget(endpoint, 0)).rejects.toThrow(
			`'--inspect=${endpoint.port}'`,
		)
	})

	it("says that the browser shows no such page", async () => {
		let endpoint = listing(() => [page("http://localhost:1/", "app")])

		await expect(
			findTarget({ ...endpoint, url: ":5173" }, 0),
		).rejects.toThrow("no page with ':5173' in its address")
	})
})

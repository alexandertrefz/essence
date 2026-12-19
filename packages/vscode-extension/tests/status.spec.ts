import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import { createStub } from "./vscodeStub.js"

const stub = createStub()

mock.module("vscode", () => stub.module)

// Imported after the mock, which a static import would evaluate before.
const { createStatus, describeTally, findProjectFile } =
	await import("../status.js")

const root = mkdtempSync(path.join(tmpdir(), "essence-status-"))

afterAll(() => {
	rmSync(root, { recursive: true, force: true })
})

function entry(id: string) {
	return stub.statusItems.find((item) => item.id === id)!
}

describe("the status entries", () => {
	beforeEach(() => {
		stub.reset()
	})

	it("show for Essence files only, each under a name of its own", () => {
		createStatus()

		expect(
			stub.statusItems.map(({ name, selector }) => ({ name, selector })),
		).toEqual(
			[
				"Essence Language Server",
				"Essence Project File",
				"Essence Tests",
			].map((name) => ({ name, selector: { language: "essence" } })),
		)
	})

	it("say what the server does and offer to restart it", () => {
		let status = createStatus()
		let server = entry("essence.server")

		status.setServer({ text: "starting", detail: "bundled", busy: true })
		expect(server).toMatchObject({
			text: "starting",
			detail: "bundled",
			busy: true,
			severity: 0,
			command: { command: "essence.restartServer" },
		})

		status.setServer({ text: "stopped", detail: "bundled", failed: true })
		expect(server).toMatchObject({ busy: false, severity: 2 })
	})

	it("count the tests and offer the failed ones again", () => {
		let status = createStatus()
		let tests = entry("essence.tests")

		expect(tests).toMatchObject({ text: "No tests", severity: 0 })

		status.setTests({ passed: 4, failed: 1, skipped: 0 })
		expect(tests).toMatchObject({
			text: "1 failed, 4 passed",
			severity: 1,
			command: { command: "essence.test.runFailed" },
		})

		status.setTests({ passed: 5, failed: 0, skipped: 2 })
		expect(tests).toMatchObject({
			text: "5 passed, 2 skipped",
			severity: 0,
			command: { command: "essence.test.showOutput" },
		})
	})

	it("name the project file of the open file and follow the editor", () => {
		let project = path.join(root, "shop")
		let inside = path.join(project, "src", "Cart.es")

		mkdirSync(path.dirname(inside), { recursive: true })
		writeFileSync(path.join(project, "essence.json"), "{}")

		createStatus()
		stub.activate(stub.editor(inside))

		let file = entry("essence.project")

		expect(file.text).toBe(path.join(project, "essence.json"))
		expect(file.command).toMatchObject({ command: "vscode.open" })

		stub.activate(stub.editor(path.join(root, "Alone.es")))
		expect(file).toMatchObject({
			text: "No essence.json",
			detail: "The default settings apply",
			command: undefined,
		})
	})

	it("go with the extension", () => {
		createStatus().dispose()

		expect(stub.statusItems.map((item) => item.disposals)).toEqual([
			1, 1, 1,
		])
	})
})

describe("findProjectFile", () => {
	it("takes the nearest one, however far up", () => {
		let exists = (...files: Array<string>) => {
			return (candidate: string) => files.includes(candidate)
		}

		expect(
			findProjectFile(
				"/repo/shop/src/Cart.es",
				exists("/repo/essence.json", "/repo/shop/essence.json"),
			),
		).toBe("/repo/shop/essence.json")
		expect(
			findProjectFile(
				"/repo/shop/src/Cart.es",
				exists("/repo/essence.json"),
			),
		).toBe("/repo/essence.json")
		expect(findProjectFile("/repo/shop/Cart.es", exists())).toBeUndefined()
	})
})

describe("describeTally", () => {
	it("puts the failures first and leaves out what is zero", () => {
		expect(describeTally({ passed: 3, failed: 2, skipped: 1 })).toBe(
			"2 failed, 3 passed, 1 skipped",
		)
		expect(describeTally({ passed: 0, failed: 0, skipped: 0 })).toBe(
			"No tests",
		)
	})
})

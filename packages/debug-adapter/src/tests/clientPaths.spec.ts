import { afterAll, describe, expect, it } from "bun:test"
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"

import { ClientPaths } from "../clientPaths"

describe("ClientPaths", () => {
	let root = realpathSync(mkdtempSync(path.join(tmpdir(), "essence-paths-")))
	let at = (...parts: Array<string>) => path.join(root, ...parts)

	mkdirSync(at("real", "src"), { recursive: true })
	writeFileSync(at("real", "Main.es"), "")
	writeFileSync(at("real", "src", "Other.es"), "")
	symlinkSync(at("real"), at("link"))

	afterAll(() => rmSync(root, { recursive: true, force: true }))

	it("spells a file it was never told of as its project is spelled", () => {
		let paths = new ClientPaths()

		paths.learn(at("link", "Main.es"))

		expect(paths.spell(at("real", "Main.es"))).toBe(at("link", "Main.es"))
		expect(paths.spell(at("real", "src", "Other.es"))).toBe(
			at("link", "src", "Other.es"),
		)
	})

	it("keeps the spelling a file was named by", () => {
		let paths = new ClientPaths()

		paths.learn(at("link", "Main.es"))
		paths.learn(at("real", "src", "Other.es"))

		expect(paths.spell(at("real", "src", "Other.es"))).toBe(
			at("real", "src", "Other.es"),
		)
	})

	it("leaves every path alone where no symlink is involved", () => {
		let paths = new ClientPaths()

		paths.learn(at("real", "Main.es"))

		expect(paths.spell(at("real", "src", "Other.es"))).toBe(
			at("real", "src", "Other.es"),
		)
		expect(paths.spell("/gone/App.es")).toBe("/gone/App.es")
	})
})

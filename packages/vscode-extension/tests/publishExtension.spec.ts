import { describe, expect, it } from "bun:test"

import manifest from "../package.json"
import { publishSteps } from "../publishExtension.js"

const steps = publishSteps(manifest)

describe("bun run publish", () => {
	it("checks both logins before it uploads to either registry", () => {
		let firstUpload = steps.findIndex((step) => step[1] === "publish")

		expect(
			steps
				.slice(0, firstUpload)
				.filter((step) => step[1] === "verify-pat"),
		).toEqual([
			["vsce", "verify-pat", "essence"],
			["ovsx", "verify-pat", "essence"],
		])
	})

	// Packaged once, so the registries can not differ, and by `package`, whose
	// `--no-dependencies` keeps the repository out of the file.
	it("sends the one packaged file to both registries", () => {
		let vsix = `essence-language-${manifest.version}.vsix`

		expect(steps.slice(2)).toEqual([
			["bun", "run", "package", "--out", vsix],
			["vsce", "publish", "--packagePath", vsix, "--skip-duplicate"],
			["ovsx", "publish", vsix, "--skip-duplicate"],
		])
		expect(manifest.scripts.package).toContain("--no-dependencies")
	})

	it("is what the manifest runs", () => {
		expect(manifest.scripts.publish).toBe("bun publishExtension.js")
	})
})

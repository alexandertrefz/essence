import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import * as path from "node:path"

import { renderDiagnostics } from "@essence-lang/compiler/diagnostics/render"
import { compileToMemory } from "@essence-lang/compiler/embed"
import { meaningHintKinds } from "@essence-lang/language-server/meaningHints"
import {
	semanticTokenModifiers,
	semanticTokenTypes,
} from "@essence-lang/language-server/semanticTokens"

import manifest from "../package.json"
import { contextOf, replayOf } from "../testModel.js"

// Nothing type-checks the manifest, and a mistake in it fails silently in VS
// Code, so its contract is pinned here.
describe("the debugger contribution", () => {
	const debuggers = manifest.contributes.debuggers

	it("declares Essence breakpoints", () => {
		expect(manifest.contributes.breakpoints).toEqual([
			{ language: "essence" },
		])
	})

	it("contributes one debugger, for the language", () => {
		expect(debuggers).toHaveLength(1)
		expect(debuggers[0]!.type).toBe("essence")
		expect(debuggers[0]!.languages).toEqual(["essence"])
	})

	it("requires exactly the program attribute", () => {
		expect(debuggers[0]!.configurationAttributes.launch.required).toEqual([
			"program",
		])
	})

	it("requires a port to attach to", () => {
		expect(debuggers[0]!.configurationAttributes.attach.required).toEqual([
			"port",
		])
	})

	// A starter configuration missing a required attribute would need repair
	// before first use.
	it("writes complete starter configurations", () => {
		for (let configuration of debuggers[0]!.initialConfigurations) {
			expect(configuration.type).toBe("essence")
			expect(configuration.request).toBe("launch")
			expect(typeof configuration.program).toBe("string")
		}

		for (let snippet of debuggers[0]!.configurationSnippets) {
			expect(snippet.body.type).toBe("essence")

			let { required } =
				debuggers[0]!.configurationAttributes[
					snippet.body.request as "launch" | "attach"
				]

			for (let attribute of required) {
				expect(snippet.body).toHaveProperty(attribute)
			}
		}
	})

	// VS Code derives the activation events from the contributions, and the
	// manifest linter warns about any spelled out.
	it("relies on the generated activation events", () => {
		expect(manifest).not.toHaveProperty("activationEvents")
	})

	// Each setting names an executable to spawn, so untrusted workspaces
	// cannot set them to a program they ship.
	it("restricts every executable-path setting", () => {
		let restricted =
			manifest.capabilities.untrustedWorkspaces.restrictedConfigurations

		expect(restricted).toEqual([
			"essence.server.path",
			"essence.cli.path",
			"essence.bun.path",
			"essence.node.path",
		])
	})

	// The settings are read off `extension.js`, where a runtime's setting is
	// named after the runtime, so each `findRuntime` call has to name one.
	it("declares every setting `extension.js` reads", () => {
		let properties: Record<string, unknown> =
			manifest.contributes.configuration.properties
		let source = readFileSync(
			path.join(import.meta.dirname, "..", "extension.js"),
			"utf8",
		)
		let named = (argument: string) =>
			/^"[^"]+"$/.test(argument) ? argument.slice(1, -1) : `<${argument}>`
		let read = [
			...new Set([
				...[...source.matchAll(/settings\(\)\.get\("([^"]+)"\)/g)].map(
					(match) => `essence.${match[1]}`,
				),
				...[
					...source.matchAll(/(?<!function )findRuntime\(([^)]*)\)/g),
				].map((match) => `essence.${named(match[1]!)}.path`),
			]),
		]

		// Finding the path settings shows the reading reaches the reads.
		expect(read).toEqual(
			expect.arrayContaining([
				"essence.bun.path",
				"essence.cli.path",
				"essence.node.path",
				"essence.server.path",
			]),
		)
		expect(
			read.filter((setting) => properties[setting] === undefined),
		).toEqual([])
	})
})

describe("the walkthrough", () => {
	const [walkthrough] = manifest.contributes.walkthroughs
	const directory = path.join(import.meta.dirname, "..")

	// A button works before anything else activated the extension, and VS Code
	// activates it for a contributed command only.
	it("gives every step a button whose command is contributed", () => {
		let contributed = manifest.contributes.commands.map(
			({ command }) => command,
		)

		for (let step of walkthrough!.steps) {
			let command = `essence.walkthrough.${step.id}`

			expect(contributed).toContain(command)
			expect(step.description).toContain(`](command:${command})`)
			expect(step.completionEvents).toEqual([`onCommand:${command}`])
			// VS Code shows a backtick in a description as it is.
			expect(step.description).not.toContain("`")
		}
	})

	it("shows the sample it writes, which passes its own test", async () => {
		let sample = readFileSync(
			path.join(directory, "walkthrough", "hello.es"),
			"utf8",
		)
		let fenced = (page: string) =>
			/```\n(.*?)```/s.exec(
				readFileSync(
					path.join(directory, "walkthrough", `${page}.md`),
					"utf8",
				),
			)![1]!

		expect(sample).toBe(`${fenced("program")}\n${fenced("test")}`)

		let compiled = await compileToMemory(
			path.join(directory, "walkthrough", "hello.es"),
			{ tests: true },
		)

		expect(compiled.diagnostics).toEqual([])
		expect(compiled.code).not.toBe("")
	})
})

describe("the task contribution", () => {
	const [matcher] = manifest.contributes.problemMatchers

	// The matcher reads the report a person reads, so a change to its header
	// would empty the Problems panel without a word.
	it("finds the code, the message and the place in a real report", async () => {
		let broken =
			'implementation {\n\tconstant answer: Integer = "text"\n}\n'
		let { diagnostics } = await compileToMemory("/repo/src/Broken.es", {
			host: {
				readFile: (filePath) =>
					filePath === "/repo/src/Broken.es" ? broken : undefined,
			},
		})
		let [header, place] = renderDiagnostics(
			diagnostics,
			broken,
			"src/Broken.es",
			{ color: false },
		).split("\n")
		let [first, second] = matcher!.pattern

		expect(new RegExp(first!.regexp).exec(header!)?.slice(1)).toEqual([
			"error",
			"assignment-type-mismatch",
			"This value does not fit the declared Type of Constant 'answer'",
		])
		expect(new RegExp(second!.regexp).exec(place!)?.slice(1)).toEqual([
			"src/Broken.es",
			"2",
			"29",
		])
	})

	it("offers the commands the provider knows", () => {
		let [definition] = manifest.contributes.taskDefinitions

		expect(definition!.type).toBe("essence")
		expect(definition!.properties.command.enum).toEqual([
			"check",
			"build",
			"test",
		])
	})
})

// The live session runs a project's code as it is typed, so the setting that
// switches it off is part of the contract.
describe("the test session contribution", () => {
	it("offers the setting that switches the live session off", () => {
		let properties = manifest.contributes.configuration.properties

		expect(properties["essence.tests.enabled"]).toMatchObject({
			type: "boolean",
			default: true,
		})
	})

	it("keeps the lens commands out of the palette", () => {
		// A lens command such as `essence.test.run` needs the ids its lens
		// carries, which the palette cannot pass. Only commands without
		// arguments are offered.
		let hidden = manifest.contributes.menus.commandPalette
			.filter(({ when }) => when === "false")
			.map(({ command }) => command)

		expect(
			manifest.contributes.commands
				.map((command) => command.command)
				.filter((command) => !hidden.includes(command)),
		).toEqual([
			"essence.restartServer",
			"essence.run",
			"essence.debug",
			"essence.showCompiled",
			"essence.newModule",
			"essence.test.runFailed",
			"essence.test.showOutput",
			"essence.test.findMutants",
		])
	})

	// `contextOf` gives a message the value these ask about.
	it("offers what a failure can be answered with, and only there", () => {
		for (let menu of [
			"testing/message/content",
			"testing/message/context",
		] as const) {
			let offered = new Map(
				manifest.contributes.menus[menu].map(({ command, when }) => [
					command,
					when,
				]),
			)

			expect(offered.get("essence.test.acceptSnapshot")).toBe(
				"testMessage == essence.snapshot",
			)

			let property = /^testMessage =~ \/(.*)\/$/.exec(
				offered.get("essence.test.rerunWithSeed")!,
			)![1]!
			let failure = (cases: number) =>
				contextOf({
					snapshot: false,
					replay: { seed: "00ff", cases },
				})!

			expect(failure(100)).toMatch(new RegExp(property))
			expect(replayOf(failure(40))).toEqual({ seed: "00ff", cases: 40 })
			expect("essence.snapshot").not.toMatch(new RegExp(property))
		}
	})

	it("offers a new module under File › New File…", () => {
		expect(manifest.contributes.menus["file/newFile"]).toEqual([
			{ command: "essence.newModule" },
		])
	})

	// The title carries the prefix, so a `category` would read as
	// "Test: Essence: …".
	it("names every palette command the same way", () => {
		let inFailureView = manifest.contributes.menus[
			"testing/message/content"
		].map(({ command }) => command)

		for (let command of manifest.contributes.commands) {
			if (inFailureView.includes(command.command)) {
				continue
			}

			expect(command.title.startsWith("Essence: ")).toBe(true)
			expect(command).not.toHaveProperty("category")
		}
	})

	// Whether the live session runs and how often are settings, which the
	// Server reads from the client.
	it("offers the settings that say whether it runs and how often", () => {
		let properties: Record<string, unknown> =
			manifest.contributes.configuration.properties

		expect(properties["essence.tests.debounce"]).toMatchObject({
			type: "number",
			default: 450,
		})
		// Off by default: an instrumented bundle differs from a build's and
		// does more work on every keystroke.
		expect(properties["essence.tests.coverage"]).toMatchObject({
			type: "boolean",
			default: false,
		})
		// Which tags a run skips belongs to the project, so it lives in the
		// `essence.json` the terminal reads too.
		expect(properties).not.toHaveProperty("essence.tests.skipTags")
	})

	// The project file is JSON with comments, described by the generated
	// Schema for completion and hover. The client's document selector also
	// sends it to the Server, which reports mistakes on the file.
	describe("the project file contribution", () => {
		it("reads essence.json as JSON with comments", () => {
			expect(manifest.contributes.languages).toContainEqual({
				id: "jsonc",
				filenames: ["essence.json"],
			})
		})

		it("validates it against the generated Schema", () => {
			expect(manifest.contributes.jsonValidation).toEqual([
				{
					fileMatch: ["essence.json"],
					url: "./schemas/essence.schema.json",
				},
			])
		})
	})
})

describe("the semantic token contribution", () => {
	// A selector naming what the server never sends colours nothing.
	it("styles types and modifiers the server sends", () => {
		let modifiers = new Set<string>(semanticTokenModifiers)
		let types = new Set<string>(semanticTokenTypes)

		for (let { scopes } of manifest.contributes.semanticTokenScopes) {
			for (let selector of Object.keys(scopes)) {
				let [type, ...named] = selector.split(".")

				expect(types.has(type!), selector).toBe(true)
				expect(
					named.filter((name) => !modifiers.has(name)),
					selector,
				).toEqual([])
			}
		}

		for (let { id } of manifest.contributes.semanticTokenModifiers) {
			expect(modifiers.has(id), id).toBe(true)
		}
	})

	it("gives a capability one colour, whatever stands there", () => {
		let [{ scopes }] = manifest.contributes.semanticTokenScopes

		expect(
			Object.entries(scopes)
				.filter(([selector]) => selector.endsWith(".capability"))
				.map(([selector, names]) => [selector, names]),
		).toEqual(
			["variable", "parameter", "property", "method"].map((type) => [
				`${type}.capability`,
				["keyword.other.unit.capability.essence"],
			]),
		)
	})
})

describe("the inlay hint settings", () => {
	it("has a switch for every kind the server draws for meaning, each on", () => {
		let { properties } = manifest.contributes.configuration as {
			properties: Record<string, { default: unknown }>
		}

		expect(
			Object.entries(properties)
				.filter(([name]) => name.startsWith("essence.inlayHints."))
				.map(([name, { default: initial }]) => [name, initial]),
		).toEqual(
			["enabled", ...meaningHintKinds].map((name) => [
				`essence.inlayHints.${name}`,
				true,
			]),
		)
	})
})

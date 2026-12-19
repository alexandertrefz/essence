import { afterEach, describe, expect, it } from "bun:test"
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"

import { fixturePath } from "@essence-lang/fixtures"
import { DebugClient } from "@vscode/debugadapter-testsupport"
import { SourceMapGenerator } from "source-map"

import { adapterCapabilities } from "../session"

const adapterBinary = path.resolve(
	import.meta.dirname,
	"..",
	"..",
	"bin",
	"esdap",
)

// A session compiles with the real CLI and runs under a real Node, so the
// timeout allows for the cold start of both.
async function startedClient(): Promise<DebugClient> {
	let client = new DebugClient("bun", adapterBinary, "essence")

	client.defaultTimeout = 30_000

	await client.start()
	await client.initializeRequest({
		adapterID: "essence",
		linesStartAt1: true,
		columnsStartAt1: true,
		pathFormat: "path",
	})

	return client
}

// `DebugClient` spawns `bun bin/esdap` and speaks DAP over stdio, as a
// `DebugAdapterExecutable` does.
describe("the DAP handshake", () => {
	let client: DebugClient | null = null

	afterEach(async () => {
		await client?.stop()
		client = null
	})

	it("answers initialize with the adapter's capabilities", async () => {
		client = new DebugClient("bun", adapterBinary, "essence")

		await client.start()

		let response = await client.initializeRequest({
			adapterID: "essence",
			linesStartAt1: true,
			columnsStartAt1: true,
			pathFormat: "path",
		})

		expect(response.body?.supportsConfigurationDoneRequest).toBe(true)
		expect(response.body?.supportsExceptionInfoRequest).toBe(true)
		expect(
			response.body?.exceptionBreakpointFilters?.map(
				(filter) => filter.filter,
			),
		).toEqual(["uncaught", "caught"])
	})

	it("promises over the wire exactly what the module promises", () => {
		expect(adapterCapabilities.supportsConfigurationDoneRequest).toBe(true)
		expect(
			adapterCapabilities.exceptionBreakpointFilters?.find(
				(filter) => filter.filter === "uncaught",
			)?.default,
		).toBe(true)
	})
})

describe("a debug session", () => {
	let client: DebugClient | null = null

	afterEach(async () => {
		await client?.stop()
		client = null
	})

	it("compiles a program, runs it and reports its output", async () => {
		client = await startedClient()

		let output: Array<string> = []

		client.on("output", (event) => {
			if (event.body.category === "stdout") {
				output.push(event.body.output)
			}
		})

		await Promise.all([
			client.launch({
				program: fixturePath("HelloWorld.es"),
			} as never),
			client.configurationSequence(),
			client.waitForEvent("terminated"),
		])

		let joined = output.join("")

		expect(joined).toContain("Greetee can not be empty!")
		expect(joined).toContain("Hello, World.")
		expect(joined).toContain("Hello, Universe!")
	}, 60_000)

	it("binds a breakpoint on a source line and stops on it", async () => {
		client = await startedClient()

		let programPath = fixturePath("HelloWorld.es")
		let initialized = client.waitForEvent("initialized")
		let launched = client.launch({ program: programPath } as never)

		await initialized

		// Line 8 is `variable message = …`, the first statement of `greet`.
		let breakpointResponse = await client.setBreakpointsRequest({
			source: { path: programPath },
			breakpoints: [{ line: 8 }],
		})

		expect(breakpointResponse.body.breakpoints[0]!.verified).toBe(true)
		expect(breakpointResponse.body.breakpoints[0]!.line).toBe(8)

		// Subscribed before `configurationDone`, since the stop follows the
		// resume at once and an event with no listener is lost.
		let stopped = client.waitForEvent("stopped")

		await client.configurationDoneRequest()
		await launched

		expect((await stopped).body.reason).toBe("breakpoint")

		// The stack shows the author's function, line and file, not a bundle
		// position.
		let stack = await client.stackTraceRequest({ threadId: 1 })
		let top = stack.body.stackFrames[0]!

		expect(top.name).toBe("greet")
		expect(top.source?.path).toBe(programPath)
		expect(top.line).toBe(8)

		// The paused `greet("")` shows its Parameter as a quoted String.
		let scopes = await client.scopesRequest({ frameId: top.id })
		let local = scopes.body.scopes.find((scope) => scope.name === "Local")

		expect(local).toBeDefined()

		let variables = await client.variablesRequest({
			variablesReference: local!.variablesReference,
		})
		let greetee = variables.body.variables.find(
			(variable) => variable.name === "greetee",
		)

		expect(greetee?.value).toBe('""')

		// The console evaluates JavaScript, but an Essence value it answers
		// renders as one.
		let evaluated = await client.evaluateRequest({
			expression: "greetee",
			frameId: top.id,
			context: "watch",
		})

		expect(evaluated.body.result).toBe('""')

		// One step over `variable message = …` lands on the `if` on line 10,
		// stepping over the interpolation glue between them.
		let steppedStop = client.waitForEvent("stopped")

		await client.nextRequest({ threadId: 1 })
		expect((await steppedStop).body.reason).toBe("step")

		let steppedStack = await client.stackTraceRequest({ threadId: 1 })

		expect(steppedStack.body.stackFrames[0]!.name).toBe("greet")
		expect(steppedStack.body.stackFrames[0]!.line).toBe(10)

		// `greet` runs three times, so the breakpoint is cleared before the
		// continue that runs to the end.
		await client.setBreakpointsRequest({
			source: { path: programPath },
			breakpoints: [],
		})

		await Promise.all([
			client.continueRequest({ threadId: 1 }),
			client.waitForEvent("terminated"),
		])
	}, 60_000)

	// The compiler names every source by its real path. The client knows only the
	// path it opened.
	it("stops in a project opened through a symlink, in the client's spelling", async () => {
		client = await startedClient()

		let root = realpathSync(
			mkdtempSync(path.join(tmpdir(), "essence-dap-spec-")),
		)

		mkdirSync(path.join(root, "real"))
		copyFileSync(
			fixturePath("HelloWorld.es"),
			path.join(root, "real", "HelloWorld.es"),
		)
		symlinkSync(path.join(root, "real"), path.join(root, "link"))

		let programPath = path.join(root, "link", "HelloWorld.es")

		try {
			let initialized = client.waitForEvent("initialized")
			let launched = client.launch({ program: programPath } as never)

			await initialized

			let response = await client.setBreakpointsRequest({
				source: { path: programPath },
				breakpoints: [{ line: 8 }],
			})

			expect(response.body.breakpoints[0]!.verified).toBe(true)

			let stopped = client.waitForEvent("stopped")

			await client.configurationDoneRequest()
			await launched
			await stopped

			let stack = await client.stackTraceRequest({ threadId: 1 })

			expect(stack.body.stackFrames[0]!.source?.path).toBe(programPath)
		} finally {
			rmSync(root, { recursive: true, force: true })
		}
	}, 60_000)

	// The bundle binds these as `$user_$type` and `$user_Object`, beside the
	// compiler's own `$type` and the global `Object`.
	it("evaluates a name the compiler also uses as the author's binding", async () => {
		client = await startedClient()

		let directory = realpathSync(
			mkdtempSync(path.join(tmpdir(), "essence-dap-spec-")),
		)
		let programPath = path.join(directory, "Owned.es")

		writeFileSync(
			programPath,
			"implementation {\n" +
				"\n" +
				"\tfunction shown(_ amount: Integer) -> String {\n" +
				'\t\tconstant $type = "mine"\n' +
				"\t\tconstant Object = amount::add(1)\n" +
				"\n" +
				'\t\tTerminal.inspect("paused")\n' +
				"\n" +
				'\t\t<- "{$type} {Object}"\n' +
				"\t}\n" +
				"\n" +
				"\tTerminal.inspect(shown(41))\n" +
				"}\n",
		)

		try {
			let initialized = client.waitForEvent("initialized")
			let launched = client.launch({ program: programPath } as never)

			await initialized

			// Line 7 is `Terminal.inspect("paused")`, after both bindings.
			await client.setBreakpointsRequest({
				source: { path: programPath },
				breakpoints: [{ line: 7 }],
			})

			let stopped = client.waitForEvent("stopped")

			await client.configurationDoneRequest()
			await launched
			await stopped

			let stack = await client.stackTraceRequest({ threadId: 1 })
			let evaluated = async (expression: string) =>
				(
					await client!.evaluateRequest({
						expression,
						frameId: stack.body.stackFrames[0]!.id,
						context: "repl",
					})
				).body.result

			expect(await evaluated("Object")).toBe("42")
			expect(await evaluated("$type")).toBe('"mine"')

			await Promise.all([
				client.continueRequest({ threadId: 1 }),
				client.waitForEvent("terminated"),
			])
		} finally {
			rmSync(directory, { recursive: true, force: true })
		}
	}, 60_000)

	it("stops on entry at the first line the author wrote", async () => {
		client = await startedClient()

		let programPath = fixturePath("HelloWorld.es")
		let initialized = client.waitForEvent("initialized")
		let launched = client.launch({
			program: programPath,
			stopOnEntry: true,
		} as never)

		await initialized

		let stopped = client.waitForEvent("stopped")

		await client.configurationDoneRequest()
		await launched

		expect((await stopped).body.reason).toBe("entry")

		// Line 21 is `terminal::print(greet(""))`, the program's first
		// statement. The entry pause in runtime glue is never shown.
		let stack = await client.stackTraceRequest({ threadId: 1 })

		expect(stack.body.stackFrames[0]!.line).toBe(21)
		expect(stack.body.stackFrames[0]!.name).toBe("HelloWorld.es")

		await Promise.all([
			client.continueRequest({ threadId: 1 }),
			client.waitForEvent("terminated"),
		])
	}, 60_000)

	// Three List boxes sharing one Array: `start`, whose Array grew past it;
	// `held`, with a reversed front run; and `grown`, which views the whole
	// Array. Each must show its own items.
	it("shows a List by the items it views, however it holds them", async () => {
		client = await startedClient()

		// The real path, as in `prepareBundle`: the macOS temporary directory
		// is a symlink, and the map names files by their real paths.
		let directory = realpathSync(
			mkdtempSync(path.join(tmpdir(), "essence-dap-spec-")),
		)
		let programPath = path.join(directory, "Shared.es")

		writeFileSync(
			programPath,
			"implementation {\n" +
				"\n" +
				"\tfunction grow(_ start: List<Integer>) -> Integer {\n" +
				"\t\tvariable held = start::append(1)\n" +
				"\t\tvariable grown = held::append(2)\n" +
				"\n" +
				"\t\theld = held::prepend(0)\n" +
				"\n" +
				'\t\tTerminal.inspect("paused")\n' +
				"\n" +
				"\t\t<- grown::length()\n" +
				"\t}\n" +
				"\n" +
				'\tTerminal.inspect("{grow([])}")\n' +
				"}\n",
		)

		try {
			let initialized = client.waitForEvent("initialized")
			let launched = client.launch({ program: programPath } as never)

			await initialized

			// Line 9 is `Terminal.inspect("paused")`, after all three bindings
			// have their final values.
			await client.setBreakpointsRequest({
				source: { path: programPath },
				breakpoints: [{ line: 9 }],
			})

			let stopped = client.waitForEvent("stopped")

			await client.configurationDoneRequest()
			await launched
			await stopped

			let stack = await client.stackTraceRequest({ threadId: 1 })
			let scopes = await client.scopesRequest({
				frameId: stack.body.stackFrames[0]!.id,
			})
			let local = scopes.body.scopes.find(
				(scope) => scope.name === "Local",
			)!
			let variables = (
				await client.variablesRequest({
					variablesReference: local.variablesReference,
				})
			).body.variables
			let shown = (name: string) =>
				variables.find((variable) => variable.name === name)!

			expect(shown("start").value).toBe("[]")
			expect(shown("held").value).toBe("[ 0, 1 ]")
			expect(shown("grown").value).toBe("[ 1, 2 ]")

			// Expanding the row answers the same items, one per row.
			let items = (
				await client.variablesRequest({
					variablesReference: shown("held").variablesReference,
				})
			).body.variables

			expect(items.map((item) => item.value)).toEqual(["0", "1"])

			await Promise.all([
				client.continueRequest({ threadId: 1 }),
				client.waitForEvent("terminated"),
			])
		} finally {
			rmSync(directory, { recursive: true, force: true })
		}
	}, 60_000)

	// Four Dictionary boxes of one chain at different generations. `ages`
	// still holds 39 where the store holds 40, `older` is the tip, and `fewer`
	// holds a tombstone. Each must show its own entries.
	it("shows a Dictionary by the entries it views, not its slots", async () => {
		client = await startedClient()

		let directory = realpathSync(
			mkdtempSync(path.join(tmpdir(), "essence-dap-entries-")),
		)
		let programPath = path.join(directory, "Ages.es")

		writeFileSync(
			programPath,
			"implementation {\n" +
				"\n" +
				"\tfunction shape(_ ages: Dictionary<String, Integer>) -> Integer {\n" +
				'\t\tconstant held = ages::set("sam", to 25)\n' +
				'\t\tconstant older = held::set("alex", to 40)\n' +
				'\t\tconstant fewer = held::remove(at "sam")\n' +
				"\n" +
				'\t\tTerminal.inspect("paused")\n' +
				"\n" +
				"\t\t<- older::length()::add(fewer::length())\n" +
				"\t}\n" +
				"\n" +
				'\tTerminal.inspect("{shape(["alex" = 39])}")\n' +
				'\tTerminal.inspect("{shape(["ada" = 1])}")\n' +
				"}\n",
		)

		try {
			let initialized = client.waitForEvent("initialized")
			let launched = client.launch({ program: programPath } as never)

			await initialized

			// Line 8 is `Terminal.inspect("paused")`, after all four bindings
			// have their values.
			await client.setBreakpointsRequest({
				source: { path: programPath },
				breakpoints: [{ line: 8 }],
			})

			let stopped = client.waitForEvent("stopped")

			await client.configurationDoneRequest()
			await launched
			await stopped

			let stack = await client.stackTraceRequest({ threadId: 1 })
			let scopes = await client.scopesRequest({
				frameId: stack.body.stackFrames[0]!.id,
			})
			let local = scopes.body.scopes.find(
				(scope) => scope.name === "Local",
			)!
			let variables = (
				await client.variablesRequest({
					variablesReference: local.variablesReference,
				})
			).body.variables
			let shown = (name: string) =>
				variables.find((variable) => variable.name === name)!

			expect(shown("ages").value).toBe('[ "alex" = 39 ]')
			expect(shown("held").value).toBe('[ "alex" = 39, "sam" = 25 ]')
			expect(shown("older").value).toBe('[ "alex" = 40, "sam" = 25 ]')
			expect(shown("fewer").value).toBe('[ "alex" = 39 ]')

			// Expanding the row answers the same entries in insertion order,
			// each a `{ key, value }` Record, rather than the box's fields.
			let entries = (
				await client.variablesRequest({
					variablesReference: shown("older").variablesReference,
				})
			).body.variables

			expect(entries.map((entry) => entry.value)).toEqual([
				'{ key = "alex", value = 40 }',
				'{ key = "sam", value = 25 }',
			])

			// An entry opens onto the live key and value.
			let entry = (
				await client.variablesRequest({
					variablesReference: entries[0]!.variablesReference,
				})
			).body.variables

			expect(entry.map((member) => [member.name, member.value])).toEqual([
				["key", '"alex"'],
				["value", "40"],
			])

			// The entry Records are released on resume. At the next pause the
			// row must still expand, into that pause's entries.
			let stoppedAgain = client.waitForEvent("stopped")

			await client.continueRequest({ threadId: 1 })
			await stoppedAgain

			let secondStack = await client.stackTraceRequest({ threadId: 1 })
			let secondScopes = await client.scopesRequest({
				frameId: secondStack.body.stackFrames[0]!.id,
			})
			let secondLocal = secondScopes.body.scopes.find(
				(scope) => scope.name === "Local",
			)!
			let secondVariables = (
				await client.variablesRequest({
					variablesReference: secondLocal.variablesReference,
				})
			).body.variables
			let secondOlder = secondVariables.find(
				(variable) => variable.name === "older",
			)!

			expect(secondOlder.value).toBe(
				'[ "ada" = 1, "sam" = 25, "alex" = 40 ]',
			)

			let secondEntries = (
				await client.variablesRequest({
					variablesReference: secondOlder.variablesReference,
				})
			).body.variables

			expect(secondEntries.map((each) => each.value)).toEqual([
				'{ key = "ada", value = 1 }',
				'{ key = "sam", value = 25 }',
				'{ key = "alex", value = 40 }',
			])

			await Promise.all([
				client.continueRequest({ threadId: 1 }),
				client.waitForEvent("terminated"),
			])
		} finally {
			rmSync(directory, { recursive: true, force: true })
		}
	}, 60_000)

	// A launch of a test runs a runner beside the bundle, while breakpoints
	// still bind in the bundle.
	it("debugs a test out of a file's tests section", async () => {
		client = await startedClient()

		let directory = realpathSync(
			mkdtempSync(path.join(tmpdir(), "essence-dap-tests-")),
		)
		let programPath = path.join(directory, "Rules.es")

		writeFileSync(
			programPath,
			"implementation {\n" +
				"\tfunction double(_ value: Integer) -> Integer {\n" +
				"\t\t<- value::multiply(with 2)\n" +
				"\t}\n" +
				"}\n" +
				"\n" +
				"tests {\n" +
				'\ttest "doubles" {\n' +
				"\t\tconstant doubled = double(21)\n" +
				"\n" +
				"\t\texpect doubled::is(42)\n" +
				"\t}\n" +
				"}\n",
		)

		let output: Array<string> = []

		client.on("output", (event) => {
			if (event.body.category === "stdout") {
				output.push(event.body.output)
			}
		})

		try {
			let initialized = client.waitForEvent("initialized")
			// The empty Array is every test of the file, as a "Debug" on the
			// section asks for.
			let launched = client.launch({
				program: programPath,
				tests: [],
			} as never)

			await initialized

			// Line 9 is `constant doubled = double(21)` in the test's body,
			// compiled only because the launch names tests.
			let bound = await client.setBreakpointsRequest({
				source: { path: programPath },
				breakpoints: [{ line: 9 }],
			})

			expect(bound.body.breakpoints[0]!.verified).toBe(true)

			let stopped = client.waitForEvent("stopped")

			await client.configurationDoneRequest()
			await launched

			expect((await stopped).body.reason).toBe("breakpoint")

			let stack = await client.stackTraceRequest({ threadId: 1 })

			expect(stack.body.stackFrames[0]!.line).toBe(9)

			await Promise.all([
				client.continueRequest({ threadId: 1 }),
				client.waitForEvent("terminated"),
			])

			expect(output.join("")).toContain("✓ doubles")
		} finally {
			rmSync(directory, { recursive: true, force: true })
		}
	}, 60_000)

	// Launched as a hand-built `artifact`, since a valid Essence program has no
	// reliable uncaught throw. A stack overflow leaves V8 no stack to pause on.
	it("pauses on an uncaught throw at the mapped line", async () => {
		client = await startedClient()

		let directory = mkdtempSync(path.join(tmpdir(), "essence-dap-spec-"))
		let artifactPath = path.join(directory, "boom.js")
		let sourcePath = path.join(directory, "Boom.es")

		writeFileSync(
			artifactPath,
			'function detonate() {\n\tthrow new Error("boom");\n}\ndetonate();\n//# sourceMappingURL=boom.js.map\n',
		)

		let generator = new SourceMapGenerator({ file: "boom.js" })

		for (let line = 1; line <= 4; line++) {
			generator.addMapping({
				generated: { line, column: 0 },
				original: { line, column: 0 },
				source: sourcePath,
			})
		}

		writeFileSync(`${artifactPath}.map`, generator.toString())

		try {
			let initialized = client.waitForEvent("initialized")
			let launched = client.launch({ artifact: artifactPath } as never)

			await initialized

			let stopped = client.waitForEvent("stopped")

			await client.configurationDoneRequest()
			await launched

			expect((await stopped).body.reason).toBe("exception")

			let info = await client.customRequest("exceptionInfo", {
				threadId: 1,
			})

			expect(info.body.exceptionId).toBe("Error")
			expect(info.body.description).toBe("Error: boom")

			let stack = await client.stackTraceRequest({ threadId: 1 })

			expect(stack.body.stackFrames[0]!.name).toBe("detonate")
			expect(stack.body.stackFrames[0]!.source?.path).toBe(sourcePath)
			expect(stack.body.stackFrames[0]!.line).toBe(2)
		} finally {
			rmSync(directory, { recursive: true, force: true })
		}
	}, 60_000)

	// The extension starts the adapter on VS Code's executable under this
	// variable, which is not the program's to inherit.
	it("keeps ELECTRON_RUN_AS_NODE out of the program's environment", async () => {
		client = new DebugClient("bun", adapterBinary, "essence", {
			env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
		})
		client.defaultTimeout = 30_000

		await client.start()
		await client.initializeRequest()

		let directory = mkdtempSync(path.join(tmpdir(), "essence-dap-spec-"))
		let artifactPath = path.join(directory, "environment.js")
		let output: Array<string> = []

		writeFileSync(
			artifactPath,
			'console.log("ELECTRON_RUN_AS_NODE" in process.env, process.env.ASKED)\n',
		)
		client.on("output", (event) => output.push(event.body.output))

		try {
			await Promise.all([
				client.launch({
					artifact: artifactPath,
					env: { ASKED: "yes" },
				} as never),
				client.configurationSequence(),
				client.waitForEvent("terminated"),
			])

			expect(output.join("")).toBe("false yes\n")
		} finally {
			rmSync(directory, { recursive: true, force: true })
		}
	}, 60_000)

	it("fails the launch of a program that does not compile", async () => {
		client = await startedClient()

		let directory = mkdtempSync(path.join(tmpdir(), "essence-dap-spec-"))
		let brokenPath = path.join(directory, "Broken.es")

		writeFileSync(
			brokenPath,
			'implementation {\n\tconstant answer: Integer = "text"\n}\n',
		)

		try {
			let failure = await client
				.launch({ program: brokenPath } as never)
				.then(
					() => null,
					(error: unknown) => error,
				)

			expect(String(failure)).toContain("did not compile")
		} finally {
			rmSync(directory, { recursive: true, force: true })
		}
	}, 60_000)
})

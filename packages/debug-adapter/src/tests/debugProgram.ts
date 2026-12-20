import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"

import { DebugClient } from "@vscode/debugadapter-testsupport"
import type { DebugProtocol } from "@vscode/debugprotocol"

// A program of several files under the real adapter, for a spec about what a
// client sees. Lines are named by a text on them rather than by number.

const adapterBinary = path.resolve(
	import.meta.dirname,
	"..",
	"..",
	"bin",
	"esdap",
)

export type DebuggedProgram = Awaited<ReturnType<typeof debugProgram>>

// `Main.es` is launched and held before its first statement, so a spec sets its
// breakpoints and then calls `run`.
export async function debugProgram(
	files: Record<string, string>,
	launch: object = {},
) {
	let directory = realpathSync(
		mkdtempSync(path.join(tmpdir(), "essence-dap-spec-")),
	)

	for (let [name, text] of Object.entries(files)) {
		writeFileSync(path.join(directory, name), text)
	}

	return session(directory, files, "launch", {
		program: path.join(directory, "Main.es"),
		...launch,
	})
}

// An app that runs already, with its `.es` files in `directory`. A spec sets its
// breakpoints and then calls `ready`.
export function debugApp(
	directory: string,
	files: Record<string, string>,
	attach: object,
) {
	return session(directory, files, "attach", attach)
}

async function session(
	directory: string,
	files: Record<string, string>,
	request: "launch" | "attach",
	configuration: object,
) {
	let client = new DebugClient("bun", adapterBinary, "essence")
	let output: Array<DebugProtocol.OutputEvent["body"]> = []

	client.defaultTimeout = 30_000
	client.on("output", (event) => output.push(event.body))

	await client.start()
	await client.initializeRequest({
		adapterID: "essence",
		linesStartAt1: true,
		columnsStartAt1: true,
		pathFormat: "path",
	})

	let initialized = client.waitForEvent("initialized")

	initialized.catch(() => {})

	let started =
		request === "launch"
			? client.launch(configuration as never)
			: client.attachRequest(configuration as never)

	// A program that does not compile says why on the way to failing.
	await Promise.race([
		initialized,
		started.catch((error: Error) => {
			throw new Error(
				`${error.message}\n${output.map((each) => each.output).join("")}`,
			)
		}),
	])

	let pathOf = (file: string) => path.join(directory, file)
	let lineOf = (text: string, file = "Main.es") => {
		let index = files[file]!.split("\n").findIndex((line) =>
			line.includes(text),
		)

		if (index === -1) {
			throw new Error(`No line of ${file} holds '${text}'.`)
		}

		return index + 1
	}

	// The next pause or the program's end, which an event that comes before
	// anybody listens would hide.
	let next = async (go: () => Promise<unknown>) => {
		let stopped = client
			.waitForEvent("stopped")
			.then((event) => event.body.reason as string)
		let ended = client.waitForEvent("terminated").then(() => "ended")

		// The one that never comes is rejected once the client stops.
		stopped.catch(() => {})
		ended.catch(() => {})
		await go()

		return Promise.race([stopped, ended])
	}
	let frames = async () =>
		(await client.stackTraceRequest({ threadId: 1 })).body.stackFrames

	return {
		client,
		pathOf,
		lineOf,
		frames,
		breakpoints: async (
			breakpoints: Array<DebugProtocol.SourceBreakpoint>,
			file = "Main.es",
		) =>
			(
				await client.setBreakpointsRequest({
					source: { path: pathOf(file) },
					breakpoints,
				})
			).body.breakpoints,
		run: () =>
			next(async () => {
				await client.configurationDoneRequest()
				await started
			}),
		ready: async () => {
			await client.configurationDoneRequest()
			await started
		},
		next,
		resume: () => next(() => client.continueRequest({ threadId: 1 })),
		// Where the program stands, as `name:line`.
		place: async () => {
			let [top] = await frames()

			return `${top!.name}:${top!.line}`
		},
		evaluate: async (expression: string) =>
			(
				await client.evaluateRequest({
					expression,
					frameId: (await frames())[0]!.id,
					context: "watch",
				})
			).body.result,
		// The rows of each scope of the top frame, as `name = value`.
		scopes: async () => {
			let { scopes } = (
				await client.scopesRequest({ frameId: (await frames())[0]!.id })
			).body
			let rows: Record<string, Array<string>> = {}

			for (let { name, variablesReference } of scopes) {
				let { variables } = (
					await client.variablesRequest({ variablesReference })
				).body

				rows[name] = variables.map(
					(variable) => `${variable.name} = ${variable.value}`,
				)
			}

			return rows
		},
		output: (category: string) =>
			output
				.filter((each) => each.category === category)
				.map((each) => each.output)
				.join(""),
		outputs: output,
		stop: async () => {
			await client.stop()

			if (request === "launch") {
				rmSync(directory, { recursive: true, force: true })
			}
		},
	}
}

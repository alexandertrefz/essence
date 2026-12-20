import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import * as vscode from "vscode"
// Native ESM resolution needs the `.js`, since vscode-languageclient ships no
// `exports` map.
import {
	LanguageClient,
	LSPErrorCodes,
	State,
	TransportKind,
} from "vscode-languageclient/node.js"

import { createCompiledView } from "./compiledView.js"
import { createImportTransfer } from "./importTransfer.js"
import {
	describeEnvironment,
	describeServer,
	resolveCli,
	resolveDebugAdapter,
	resolveRuntime,
	resolveServer,
} from "./launch.js"
import { createMutantView } from "./mutants.js"
import { openNewModule } from "./newModule.js"
import { revealForRename } from "./renameAt.js"
import { createStatus } from "./status.js"
import { createTaskProvider, runCommand, taskType } from "./tasks.js"
import { createTestView } from "./testView.js"
import { createWalkthrough } from "./walkthrough.js"

let client
// The Test Explorer, the gutter marks and the test output channel. Created
// once on activation, it outlives a client and is reset on a restart.
// The documents beside the source that show what it compiles to.
let compiledView
let testView
// The `essence/testRun` subscription, which belongs to the client it was made
// on and is made again for each new client.
let testListener
// The `onDidChangeState` subscription, disposed with its client so a dead
// client stops driving the status.
let stateListener
let outputChannel
// The entries of the `{ }` area. Created once on activation.
let status
let currentServer = null
// A failure outranks the "stopped" state that follows it when the client
// stops after refusing to initialise. Cleared by the next start.
let failure = null

function settings() {
	return vscode.workspace.getConfiguration("essence")
}

function workspaceRoot() {
	return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
}

// Runs the login shell, bounded to five seconds, since a hanging shell is why
// VS Code gave up. Resolves to its stdout, or to nothing on any failure.
function runLoginShell(shell, args) {
	return new Promise((resolve) => {
		let output = ""
		let settled = false
		let finish = (answer) => {
			if (!settled) {
				settled = true
				resolve(answer)
			}
		}
		let child

		try {
			child = spawn(shell, args, {
				stdio: ["ignore", "pipe", "ignore"],
				env: process.env,
			})
		} catch {
			finish(undefined)

			return
		}

		let timer = setTimeout(() => {
			outputChannel.appendLine(
				`The login shell '${shell}' did not answer within 5 seconds; giving up on it.`,
			)
			child.kill()
			finish(undefined)
		}, 5000)

		child.stdout.on("data", (chunk) => {
			output += chunk.toString()
		})
		child.on("error", () => {
			clearTimeout(timer)
			finish(undefined)
		})
		child.on("close", () => {
			clearTimeout(timer)
			finish(output)
		})
	})
}

function listDirectory(directory) {
	try {
		return fs.readdirSync(directory)
	} catch {
		return []
	}
}

// Everything `launch.js` is handed about the machine, shared so the Language
// Server and the debugger look in the same places.
function runtimeContext(settingName) {
	return {
		settingName,
		env: process.env,
		home: os.homedir(),
		platform: process.platform,
		shell: process.env.SHELL,
		exists: fs.existsSync,
		list: listDirectory,
		run: runLoginShell,
	}
}

// Each runtime has its own setting, such as `essence.bun.path`.
function findRuntime(name) {
	let settingName = `essence.${name}.path`

	return resolveRuntime(
		name,
		settings().get(`${name}.path`),
		runtimeContext(settingName),
	)
}

// Reports how a runtime was found or not. One found off `PATH` without the
// setting is reported too, since the next tool may not look as hard.
function reportRuntimeLookup(name, resolution) {
	if (resolution.error === undefined) {
		if (resolution.source !== "PATH" && resolution.source !== "setting") {
			outputChannel.appendLine(
				`Found '${name}' at '${resolution.path}' through its ${resolution.source}; it is not on the PATH the extension host started with.`,
			)

			for (let line of describeEnvironment(runtimeContext())) {
				outputChannel.appendLine(line)
			}
		}

		return
	}

	if (resolution.searched?.length > 0) {
		outputChannel.appendLine(
			`Looked for '${name}' in: ${resolution.searched.join(", ")}`,
		)
	}

	for (let line of describeEnvironment(runtimeContext())) {
		outputChannel.appendLine(line)
	}
}

function serverOptions(server) {
	if (server.kind === "module") {
		return { module: server.path, transport: TransportKind.stdio }
	}

	return { command: server.command, args: [server.path, "--stdio"] }
}

const statusByState = {
	[State.Starting]: { text: "Language Server starting", busy: true },
	[State.Running]: { text: "Language Server running" },
	[State.Stopped]: { text: "Language Server stopped", failed: true },
}

function setStatus(state) {
	status.setServer({
		...state,
		detail: serverDetail(),
	})
}

// Which server it is, in a few words. The output channel has the whole path of a
// bundled one and what runs it.
function serverDetail() {
	if (currentServer === null) {
		return "None found"
	}

	if (currentServer.configured) {
		return currentServer.path
	}

	return currentServer.fellBack
		? "Bundled, since the configured one could not run"
		: "Bundled"
}

function setFailure(text) {
	failure = text

	setStatus({ text, failed: true })
}

function setStatusFromState(state) {
	let next = statusByState[state]

	if (next === undefined) {
		return
	}

	if (state === State.Stopped && failure !== null) {
		setStatus({ text: failure, failed: true })

		return
	}

	setStatus(next)
}

// The message also goes to the output channel, and the button leads there. A
// notification soon goes, and the detail is rarely on its first line.
async function reportFailure(message) {
	outputChannel.appendLine(message)

	let choice = await vscode.window.showErrorMessage(
		`Essence: ${message}`,
		"Show Output",
	)

	if (choice === "Show Output") {
		outputChannel.show(true)
	}
}

async function reportFallback(message) {
	outputChannel.appendLine(message)

	let choice = await vscode.window.showWarningMessage(
		`Essence: ${message}`,
		"Show Output",
	)

	if (choice === "Show Output") {
		outputChannel.show(true)
	}
}

// One attempt at one server, answering whether it runs. A failure is reported
// here; the caller decides whether to try another server.
async function launch(server) {
	currentServer = server

	outputChannel.appendLine(`Starting the ${describeServer(server)}.`)

	stateListener?.dispose()

	// Whether `initializationFailedHandler` reported the failure. `start()`
	// rejects after it too, and must not add spawn advice on top.
	let reportedByHandler = false

	client = new LanguageClient(
		"essence",
		"Essence Language Server",
		serverOptions(server),
		{
			documentSelector: [
				{ scheme: "file", language: "essence" },
				// Never-saved documents too: the server keys documents by URI
				// and never reads one from disk.
				{ scheme: "untitled", language: "essence" },
				// The project file, which the server only reads, so a bad
				// setting is reported while it is typed rather than on save.
				{
					scheme: "file",
					language: "jsonc",
					pattern: "**/essence.json",
				},
			],
			outputChannel,
			// Shows the Server's message while it loads the standard library.
			progressOnInitialization: true,
			initializationFailedHandler: (error) => {
				reportedByHandler = true

				// Where a standard library that could not be loaded is
				// reported; its message names the directory searched. `false`,
				// since a second attempt would fail the same way.
				setFailure("Language Server could not initialise")
				reportFailure(error?.message ?? String(error))

				return false
			},
		},
	)

	stateListener = client.onDidChangeState((event) =>
		setStatusFromState(event.newState),
	)

	try {
		await client.start()

		// Subscribed after the start, since a client refuses it before.
		// The first batch may already be in flight, so the view is fed
		// rather than asked.
		testListener?.dispose()
		testListener = client.onNotification("essence/testRun", (payload) => {
			testView?.handle(payload)
		})

		// A new Server knows the setting only, and the button may say otherwise.
		if (testView?.live() !== null) {
			setLiveTests(testView?.live())
		}

		compiledView?.refresh()

		return true
	} catch (error) {
		if (reportedByHandler) {
			return false
		}

		let message = error instanceof Error ? error.message : String(error)

		setFailure("Language Server failed to start")
		outputChannel.appendLine(
			`could not start the ${describeServer(server)} — ${message}`,
		)

		return false
	}
}

async function startClient(context) {
	failure = null
	currentServer = null

	// A new Server re-runs everything it finds, so the view starts empty.
	testView?.reset()

	let resolution = await resolveServer(settings().get("server.path"), {
		workspaceRoot: workspaceRoot(),
		extensionPath: context.extensionPath,
		home: os.homedir(),
		exists: fs.existsSync,
		resolveBun: async () => {
			let bun = await findRuntime("bun")

			reportRuntimeLookup("bun", bun)

			return bun
		},
	})

	if (resolution.error !== undefined) {
		// The configured server cannot run, so the bundled one does, with a
		// warning: a silently stale server would confuse someone developing
		// the compiler.
		if (resolution.fallback !== undefined) {
			reportFallback(
				`${resolution.error} Running the bundled Language Server instead.`,
			)

			await launch({ ...resolution.fallback, fellBack: true })

			return
		}

		setFailure("No Language Server to run")
		reportFailure(resolution.error)

		return
	}

	if (resolution.kind === "command") {
		outputChannel.appendLine(
			`Using '${resolution.command}' (${resolution.runtimeSource}) to run it.`,
		)
	}

	if (await launch(resolution)) {
		return
	}

	// A configured server that resolved but would not start falls back to the
	// bundled one. A bundle that fails to fork has nowhere left to go.
	if (resolution.configured) {
		let bundledPath = path.join(
			context.extensionPath,
			"server",
			"server.js",
		)

		if (fs.existsSync(bundledPath) && resolution.path !== bundledPath) {
			reportFallback(
				`The configured Language Server did not start (see above). Running the bundled Language Server instead.`,
			)

			failure = null

			await launch({
				kind: "module",
				path: bundledPath,
				configured: false,
				fellBack: true,
			})

			return
		}
	}

	reportFailure(
		`could not start the ${describeServer(resolution)}. ` +
			(resolution.configured
				? "That server is what 'essence.server.path' names; clear the setting to fall back to the bundled server — rebuild it with 'bun run build' in packages/vscode-extension."
				: "Rebuild the bundled server with 'bun run build' in packages/vscode-extension, or point 'essence.server.path' at a checkout's 'packages/language-server/bin/esls'."),
	)
}

// Tells the server what the continuous-run button says. A server that starts
// later is told once it runs.
function setLiveTests(live) {
	if (client?.state === State.Running) {
		void client.sendNotification("essence/setLiveTests", { live })
	}
}

// Asks the server for something VS Code does not ask for itself. Undefined where
// nothing can be said: no server runs, or the file moved on before the answer.
async function ask(method, params) {
	if (client?.state !== State.Running) {
		return undefined
	}

	try {
		return (await client.sendRequest(method, params)) ?? undefined
	} catch (error) {
		if (
			error?.code === LSPErrorCodes.ContentModified ||
			error?.code === LSPErrorCodes.RequestCancelled
		) {
			return undefined
		}

		outputChannel.appendLine(
			`The Language Server could not answer '${method}': ${error instanceof Error ? error.message : String(error)}`,
		)

		throw error
	}
}

async function compiledStage(uri, stage) {
	try {
		return await ask("essence/compiledStage", { uri, stage })
	} catch {
		return { problem: "failed" }
	}
}

async function stopClient() {
	stateListener?.dispose()
	stateListener = undefined
	testListener?.dispose()
	testListener = undefined

	if (client === undefined) {
		return
	}

	let stopping = client

	client = undefined

	// A client whose start failed throws on `stop()`, and a restart begins by
	// stopping it. The failure is logged so the restart goes on.
	try {
		await stopping.stop()
	} catch (error) {
		outputChannel.appendLine(
			`Stopping the Language Server failed: ${error instanceof Error ? error.message : String(error)}`,
		)
	}
}

// Every start and stop runs on this chain, never concurrently. See "Restarting
// the server" in DEVELOPMENT.md.
let lifecycle = Promise.resolve()

// The `catch` keeps the chain usable: a rejected link would skip every step
// queued behind it.
function queue(work) {
	lifecycle = lifecycle.then(work).catch((error) => {
		outputChannel.appendLine(
			`Starting or stopping the Language Server failed: ${error instanceof Error ? error.message : String(error)}`,
		)
	})

	return lifecycle
}

function programContext(context) {
	return {
		workspaceRoot: workspaceRoot(),
		extensionPath: context.extensionPath,
		home: os.homedir(),
		exists: fs.existsSync,
	}
}

// What it takes to start a program `launch.js` chose, or nothing where it cannot
// run, which is reported here. A bundle runs on the extension host's own
// executable as plain Node, through `ELECTRON_RUN_AS_NODE`, so it needs nothing
// installed. A CLI run from source needs Bun.
async function executableOf(program) {
	if (program.error !== undefined) {
		reportFailure(program.error)

		return undefined
	}

	if (program.kind === "module") {
		return {
			command: process.execPath,
			args: program.args,
			env: { ELECTRON_RUN_AS_NODE: "1" },
			runtime: "VS Code's own Node",
		}
	}

	let bun = await findRuntime("bun")

	reportRuntimeLookup("bun", bun)

	if (bun.error !== undefined) {
		reportFailure(
			`the ${program.description} needs Bun to run, but ${bun.error} Set 'essence.bun.path', or point 'essence.cli.path' at a built bundle.`,
		)

		return undefined
	}

	return {
		command: bun.path,
		args: program.args,
		env: {},
		runtime: `'${bun.path}'`,
	}
}

async function createDebugAdapter(context) {
	let adapter = resolveDebugAdapter(
		settings().get("cli.path"),
		programContext(context),
	)
	let executable = await executableOf(adapter)

	if (executable === undefined) {
		return undefined
	}

	outputChannel.appendLine(
		`Debugging through the ${adapter.description}, run on ${executable.runtime}.`,
	)

	return new vscode.DebugAdapterExecutable(
		executable.command,
		executable.args,
		{ env: { ...process.env, ...executable.env } },
	)
}

// What the Run and Debug buttons over a file start, through the debugger either
// way. A run opens the Debug Console, where the program prints.
async function startFile(noDebug) {
	let [launch] = provideDynamicConfigurations()

	if (launch === undefined) {
		reportFailure("open an Essence file to run it.")

		return
	}

	await vscode.debug.startDebugging(
		vscode.workspace.getWorkspaceFolder(vscode.Uri.file(launch.program)),
		noDebug
			? {
					...launch,
					name: launch.name.replace("Debug", "Run"),
					internalConsoleOptions: "openOnSessionStart",
				}
			: launch,
		{ noDebug },
	)
}

// What the Run and Debug view offers before any launch.json exists: the same
// configuration F5 builds from an empty one.
function provideDynamicConfigurations() {
	let editor = vscode.window.activeTextEditor

	if (
		editor === undefined ||
		editor.document.languageId !== "essence" ||
		editor.document.uri.scheme !== "file"
	) {
		return []
	}

	return [
		{
			type: "essence",
			request: "launch",
			name: `Debug ${path.basename(editor.document.uri.fsPath)}`,
			program: editor.document.uri.fsPath,
		},
	]
}

// F5 without a launch.json sends an empty object, which becomes a launch of the
// active editor's file. VS Code drops a configuration that has no type before it
// substitutes variables, so this has to answer in the step ahead of that.
function fillDebugConfiguration(config) {
	if (
		config.type !== undefined ||
		config.request !== undefined ||
		config.name !== undefined
	) {
		return config
	}

	let [launch] = provideDynamicConfigurations()

	if (launch === undefined) {
		reportFailure(
			"open an Essence file to debug it, or add an 'essence' configuration to launch.json.",
		)

		return undefined
	}

	return { ...launch, noDebug: config.noDebug }
}

// Checks a configuration and completes it; the Debug Adapter compiles and
// drives the program.
async function completeDebugConfiguration(folder, config) {
	if (config.request === "attach") {
		if (typeof config.port !== "number") {
			reportFailure("'port' must name the port the app listens on.")

			return undefined
		}

		return config
	}

	// A source launch is checked here, before a session starts. A precompiled
	// `artifact` is left to the Adapter.
	if (typeof config.artifact !== "string") {
		if (
			typeof config.program !== "string" ||
			!config.program.endsWith(".es")
		) {
			reportFailure("'program' must name a '.es' source file to debug.")

			return undefined
		}

		if (!fs.existsSync(config.program)) {
			reportFailure(`'${config.program}' does not exist.`)

			return undefined
		}
	}

	if (config.cwd === undefined && folder !== undefined) {
		config.cwd = folder.uri.fsPath
	}

	// The program runs on Node, which the Adapter would spawn as `node` off a
	// `PATH` that may lack it. Found here instead, unless the configuration
	// names its own `runtimeExecutable`.
	if (config.runtimeExecutable === undefined) {
		let node = await findRuntime("node")

		reportRuntimeLookup("node", node)

		if (node.error === undefined) {
			config.runtimeExecutable = node.path
		}
	}

	return config
}

export async function activate(context) {
	// One channel for the client's traffic and for the extension's own report
	// of what it started and why a start failed.
	outputChannel = vscode.window.createOutputChannel("Essence")

	status = createStatus()

	// Built before the client, since the session's first `essence/testRun`
	// follows `initialized` at once.
	testView = createTestView({
		onTally: status.setTests,
		onLive: setLiveTests,
		testCoverage: (params) => ask("essence/testCoverage", params),
		// The Server answers with the cycle the results will arrive under. No
		// running client answers null, which the view reports as nothing ran.
		runTests: async (selection) => {
			if (client === undefined) {
				return null
			}

			try {
				return await client.sendRequest("essence/runTests", selection)
			} catch (error) {
				outputChannel.appendLine(
					`Asking the Language Server to run tests failed: ${error instanceof Error ? error.message : String(error)}`,
				)

				return null
			}
		},
	})

	compiledView = createCompiledView({ ask: compiledStage })

	let cliExecutable = () =>
		executableOf(
			resolveCli(settings().get("cli.path"), programContext(context)),
		)
	let mutants = createMutantView({
		resolveCli: cliExecutable,
		log: (text) => outputChannel.append(text),
	})
	let walkthrough = createWalkthrough({
		extensionPath: context.extensionPath,
		runCli: (folder, command) => runCommand(cliExecutable, folder, command),
		runTests: (filePath) => testView.runIds([], [filePath]),
		startFile,
	})

	context.subscriptions.push(
		outputChannel,
		status,
		testView,
		compiledView,
		mutants,
		createImportTransfer({ ask }),
		// Decorations belong to an editor, not a document, so a newly visible
		// editor is drawn on.
		vscode.window.onDidChangeVisibleTextEditors((editors) => {
			for (let editor of editors) {
				testView?.drawEditor(editor)
			}
		}),
		vscode.commands.registerCommand("essence.restartServer", () =>
			queue(async () => {
				await stopClient()
				await startClient(context)
			}),
		),
		vscode.commands.registerCommand("essence.showCompiled", (stage) =>
			compiledView.show(stage),
		),
		vscode.commands.registerCommand("essence.run", () => startFile(true)),
		vscode.commands.registerCommand("essence.debug", () =>
			startFile(false),
		),
		vscode.tasks.registerTaskProvider(
			taskType,
			createTaskProvider(cliExecutable),
		),
		...Object.entries(walkthrough).map(([step, act]) =>
			vscode.commands.registerCommand(`essence.walkthrough.${step}`, act),
		),
		vscode.commands.registerCommand("essence.newModule", () =>
			openNewModule(context.extensionPath),
		),
		// The Run lens over a `test` or `suite` sends the ids it carries back
		// to the server, which owns the run. The lens commands stay out of
		// `contributes.commands`, since the palette has no ids to pass.
		vscode.commands.registerCommand("essence.test.run", async (item) => {
			if (item === undefined) {
				return
			}

			await testView?.runIds(item.ids ?? [], [item.filePath])
		}),
		// The "Accept snapshot" lens and the failure view's button: the same run,
		// recording what it finds.
		// Sources come back as a workspace edit, so an unsaved buffer is
		// edited rather than overwritten.
		vscode.commands.registerCommand(
			"essence.test.acceptSnapshot",
			async (item) => {
				// A message can outlive its test, and then names none.
				if (item?.filePath === undefined && item?.test === undefined) {
					return
				}

				// The failure view hands over its message and the test.
				await (item.test === undefined
					? testView?.acceptSnapshots(item.ids ?? [], [item.filePath])
					: testView?.acceptSnapshots(
							[item.test.id],
							[item.test.uri.fsPath],
						))
			},
		),
		vscode.commands.registerCommand(
			"essence.test.rerunWithSeed",
			async (item) => {
				await testView?.rerunWithSeed(item?.test, item?.message)
			},
		),
		vscode.commands.registerCommand("essence.test.findMutants", () =>
			mutants.find(),
		),
		// Runs the failed tests by id rather than their whole files.
		vscode.commands.registerCommand("essence.test.runFailed", async () => {
			await testView?.runFailed()
		}),
		vscode.commands.registerCommand("essence.test.showOutput", () => {
			testView?.show()
		}),
		// The "Debug" lens, through the Test Explorer like "Run". It starts
		// an `essence` debug session over a bundle compiled with the tests.
		vscode.commands.registerCommand("essence.test.debug", async (item) => {
			if (item === undefined) {
				return
			}

			await testView?.debugIds(item.ids ?? [], [item.filePath])
		}),
		// What an extraction carries. The editor applies the action's edits
		// before its command, so the derived name already stands at the
		// Position. Not in the palette, which has no Position to pass.
		vscode.commands.registerCommand("essence.renameAt", (uri, position) =>
			revealForRename(uri, position),
		),
		vscode.debug.registerDebugConfigurationProvider("essence", {
			resolveDebugConfiguration: (_folder, config) =>
				fillDebugConfiguration(config),
			resolveDebugConfigurationWithSubstitutedVariables: (
				folder,
				config,
			) => completeDebugConfiguration(folder, config),
		}),
		vscode.debug.registerDebugConfigurationProvider(
			"essence",
			{ provideDebugConfigurations: provideDynamicConfigurations },
			vscode.DebugConfigurationProviderTriggerKind.Dynamic,
		),
		vscode.debug.registerDebugAdapterDescriptorFactory("essence", {
			createDebugAdapterDescriptor: () => createDebugAdapter(context),
		}),
		// A restart drops diagnostics for a moment, so it is offered, not
		// forced. vscode-languageclient applies `essence.trace.server` itself.
		vscode.workspace.onDidChangeConfiguration(async (event) => {
			if (
				!event.affectsConfiguration("essence.server.path") &&
				!event.affectsConfiguration("essence.bun.path")
			) {
				return
			}

			let choice = await vscode.window.showInformationMessage(
				"Essence: the Language Server's settings changed. Restart it to use them?",
				"Restart",
			)

			if (choice === "Restart") {
				await vscode.commands.executeCommand("essence.restartServer")
			}
		}),
	)

	await queue(() => startClient(context))
}

export async function deactivate() {
	await queue(stopClient)
}

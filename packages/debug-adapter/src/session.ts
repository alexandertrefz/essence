import type { ChildProcess } from "node:child_process"
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"
import { pathToFileURL } from "node:url"

import {
	BreakpointEvent,
	CapabilitiesEvent,
	ContinuedEvent,
	DebugSession,
	ExitedEvent,
	Handles,
	InitializedEvent,
	OutputEvent,
	Scope,
	StoppedEvent,
	TerminatedEvent,
	Thread,
} from "@vscode/debugadapter"
import type { DebugProtocol } from "@vscode/debugprotocol"

import { Bundle, type CallTarget } from "./bundle"
import { CdpConnection } from "./cdp"
import { ClientBreakpoints, type Program } from "./clientBreakpoints"
import { ClientPaths } from "./clientPaths"
import type { CompileDiagnostic, CompileFunction } from "./compile"
import type { BreakpointReport } from "./conditions"
import { Door, DEBUGGER_GLOBAL } from "./door"
import { findTarget } from "./endpoint"
import { type Evaluation, Evaluator, failureOf } from "./evaluation"
import { type CdpCallFrame, type PresentedFrame, presentFrames } from "./frames"
import { launchProgram } from "./launcher"
import { BundleMap, type GeneratedPosition } from "./maps"
import { isSingleWord } from "./names"
import {
	type DescribedValue,
	DESCRIBE_BATCH_SOURCE,
	DICTIONARY_ENTRIES_SOURCE,
	LIST_ITEMS_SOURCE,
} from "./render"
import { type Script, type ScriptPlace, Scripts } from "./scripts"
import { blackboxPositions } from "./stepping"
import { testRunnerSource } from "./testRunner"
import {
	fallbackDisplay,
	presentScopeVariableName,
	type RemoteObject,
	scopeTitle,
	toCallArgument,
} from "./variables"

// Exported, so a spec can read what the adapter promises without starting
// one.
export const adapterCapabilities: DebugProtocol.Capabilities = {
	supportsConfigurationDoneRequest: true,
	supportsExceptionInfoRequest: true,
	supportsEvaluateForHovers: true,
	supportsDelayedStackTraceLoading: true,
	supportsTerminateRequest: true,
	supportsFunctionBreakpoints: true,
	supportsBreakpointLocationsRequest: true,
	supportsStepInTargetsRequest: true,
	supportsConditionalBreakpoints: true,
	supportsHitConditionalBreakpoints: true,
	supportsLogPoints: true,
	supportsCompletionsRequest: true,
	completionTriggerCharacters: [".", ":", "#"],
	exceptionBreakpointFilters: [
		{
			filter: "uncaught",
			label: "Uncaught Exceptions",
			default: true,
		},
		{
			filter: "caught",
			label: "Caught Exceptions",
			default: false,
		},
	],
}

// The object group of every handle the Variables view mints in the debuggee,
// released on each pause and resume. See "Releasing handles" in
// DEVELOPMENT.md.
const VARIABLE_OBJECT_GROUP = "essence-variables"

export type AdapterOptions = {
	// `essence dap` injects the CLI's pipeline, every other host
	// `compileInProcess`. Without one, a launch needs a precompiled `artifact`.
	compile?: CompileFunction
}

type EssenceLaunchArguments = DebugProtocol.LaunchRequestArguments & {
	program?: string
	// A precompiled bundle with its `.map` beside it, debugged without
	// compiling.
	artifact?: string
	args?: Array<string>
	cwd?: string
	env?: Record<string, string>
	stopOnEntry?: boolean
	// Steps over the standard library, as over the runtime.
	justMyCode?: boolean
	keepArtifacts?: boolean
	glueFrames?: "hide" | "subtle"
	runtimeExecutable?: string
	// The structural ids of the tests to debug, where an empty Array means
	// every test. When present, `program` is compiled with its `tests { … }`
	// block and a runner runs those tests instead of the Program.
	tests?: Array<string>
}

// The bundle runs on one thread, and DAP still speaks in thread ids.
const MAIN_THREAD_ID = 1

type EssenceAttachArguments = DebugProtocol.AttachRequestArguments & {
	// Where the app listens for a debugger.
	port?: number
	address?: string
	// A part of the page's address, where the browser shows several.
	url?: string
	glueFrames?: "hide" | "subtle"
}

type Debuggee = Program & {
	// Null for an app the session did not start.
	child: ChildProcess | null
	breakpoints: ClientBreakpoints
	scratchDirectory: string | null
	keepArtifacts: boolean
}

type ServedScript = {
	scriptId: string
	hash: string
	sourceMapURL?: string
}

type PausedParameters = {
	reason: string
	callFrames: Array<CdpCallFrame>
	hitBreakpoints?: Array<string>
	data?: unknown
}

// What a `variablesReference` stands for: a scope's bindings, an object's own
// members, or a List or Dictionary, whose view the debuggee is asked for.
type VariableContainer =
	| { kind: "members" | "list" | "dictionary"; objectId: string }
	// `place` is where the frame stands, which says what a binding is called.
	| { kind: "scope"; objectId: string; place: ScriptPlace | null }

export class EssenceDebugSession extends DebugSession {
	protected compile: CompileFunction | null
	protected debuggee: Debuggee | null = null
	protected clientPaths = new ClientPaths()
	protected lastPause: PausedParameters | null = null
	protected presentedFrames: Array<PresentedFrame> = []
	protected glueFramesMode: "hide" | "subtle" = "hide"
	protected stopOnEntry = false
	protected terminatedSent = false
	protected pauseOnExceptionsState: "none" | "uncaught" | "all" = "uncaught"

	constructor(options: AdapterOptions = {}) {
		super()

		this.compile = options.compile ?? null

		// CDP is 0-based on both axes. The base class converts to whatever
		// the client declared in `initialize`.
		this.setDebuggerLinesStartAt1(false)
		this.setDebuggerColumnsStartAt1(false)
	}

	protected override initializeRequest(
		response: DebugProtocol.InitializeResponse,
	): void {
		response.body = { ...adapterCapabilities }

		this.sendResponse(response)
	}

	protected override async launchRequest(
		response: DebugProtocol.LaunchResponse,
		args: EssenceLaunchArguments,
	): Promise<void> {
		// "Run Without Debugging" arrives as `noDebug`. The program still
		// runs under the adapter, but the client sends no breakpoints and
		// exceptions and `stopOnEntry` pause nothing.
		this.stopOnEntry = args.stopOnEntry === true && args.noDebug !== true
		this.glueFramesMode = args.glueFrames === "subtle" ? "subtle" : "hide"

		if (args.noDebug === true) {
			this.pauseOnExceptionsState = "none"
		}

		if (args.program !== undefined) {
			this.clientPaths.learn(args.program)
		}

		let prepared = await this.prepareBundle(args)

		if (prepared.error !== undefined) {
			this.sendErrorResponse(response, 1001, prepared.error)

			return
		}

		let { bundlePath, entryPath, scratchDirectory } = prepared
		let sourcePath = args.program ?? args.artifact ?? bundlePath!

		try {
			let launched = await launchProgram({
				runtime: args.runtimeExecutable ?? "node",
				// A launch that names tests runs the runner beside the
				// bundle; breakpoints still address the bundle.
				entryPath: entryPath ?? bundlePath!,
				programArguments: args.args ?? [],
				cwd: args.cwd ?? path.dirname(sourcePath),
				env: { ...programEnvironment(), ...args.env },
				onStdout: (text) =>
					this.sendEvent(new OutputEvent(text, "stdout")),
				onStderr: (text) =>
					this.sendEvent(new OutputEvent(text, "stderr")),
			})

			let map = BundleMap.load(bundlePath!)
			let bundle = map === null ? null : Bundle.load(bundlePath!, map)

			let cdp = await CdpConnection.connect(launched.webSocketUrl)
			let program: Program = {
				cdp,
				door: new Door(cdp),
				scripts: new Scripts([
					{
						id: null,
						address: { url: pathToFileURL(bundlePath!).href },
						map,
						bundle,
						evaluator:
							map === null ||
							bundle === null ||
							args.artifact !== undefined ||
							args.program === undefined
								? null
								: new Evaluator({
										entryPath: args.program,
										map,
										bundle,
										tests: args.tests !== undefined,
									}),
					},
				]),
			}

			this.debuggee = {
				...program,
				child: launched.child,
				breakpoints: this.breakpointsOf(program, () =>
					program.scripts.hasMap
						? "this file is not part of the launched program"
						: "the compiled bundle carries no source map",
				),
				scratchDirectory,
				keepArtifacts: args.keepArtifacts === true,
			}
		} catch (error) {
			this.removeScratchDirectory(scratchDirectory, args)
			this.sendErrorResponse(
				response,
				1002,
				error instanceof Error ? error.message : String(error),
			)

			return
		}

		let { child, cdp, door } = this.debuggee

		// Wired before anything runs. `ExitedEvent` carries the code and
		// `TerminatedEvent` ends the session, each sent exactly once.
		child!.on("exit", (code, signal) => {
			this.removeScratchDirectory(
				this.debuggee?.scratchDirectory ?? null,
				args,
			)
			this.sendTerminated(code ?? (signal === null ? 0 : 1))
		})

		cdp.on<PausedParameters>("Debugger.paused", (params) =>
			this.onPaused(params),
		)

		// Node keeps a finished program alive while an inspector is attached.
		// The destroyed context is the program's end, so disconnecting lets
		// the child exit with its real code.
		cdp.on("Runtime.executionContextDestroyed", () => {
			cdp.close()
		})

		// Everything the bundle's map does not cover is blackboxed, so V8
		// steps over the prelude and runtime itself. See "Stepping" in
		// DEVELOPMENT.md.
		cdp.on<{ scriptId: string; url: string }>(
			"Debugger.scriptParsed",
			({ scriptId, url }) => {
				let script = this.debuggee?.scripts.withUrl(url)

				if (script != null) {
					script.id = scriptId
					this.blackbox(script)
				}
			},
		)

		// `--inspect-brk` holds the program before its first statement. The
		// pause after `Runtime.runIfWaitingForDebugger` is awaited here and
		// never shown; the client sets its breakpoints during it.
		let entryPause = new Promise<void>((resolve) => {
			let seen = false

			cdp.on("Debugger.paused", () => {
				if (!seen) {
					seen = true
					resolve()
				}
			})
		})

		await cdp.send("Runtime.enable")
		await cdp.send("Debugger.enable")
		await cdp.send("Debugger.setPauseOnExceptions", {
			state: this.pauseOnExceptionsState,
		})

		this.listenForReports(cdp)
		await cdp.send("Runtime.runIfWaitingForDebugger")
		await entryPause
		await door.install()

		this.sendEvent(new InitializedEvent())
		this.sendResponse(response)
	}

	private breakpointsOf(
		program: Program,
		missingFile: () => string,
	): ClientBreakpoints {
		return new ClientBreakpoints(program, {
			evaluated: (text, place, use) => this.evaluated(text, place, use),
			spell: (source) => this.clientPaths.spell(source),
			missingFile,
		})
	}

	private listenForReports(cdp: CdpConnection): void {
		cdp.on<{ name: string; payload: string }>(
			"Runtime.bindingCalled",
			({ name, payload }) => {
				if (name === DEBUGGER_GLOBAL) {
					this.reportBreakpoint(JSON.parse(payload))
				}
			},
		)
	}

	// Set once the client has gone, which it may while the app is looked for.
	private isOver = false

	protected override async attachRequest(
		response: DebugProtocol.AttachResponse,
		// A client leaves them out where the configuration says nothing.
		{ port, address, url, glueFrames }: EssenceAttachArguments = {},
	): Promise<void> {
		this.glueFramesMode = glueFrames === "subtle" ? "subtle" : "hide"

		if (typeof port !== "number") {
			this.sendErrorResponse(
				response,
				1001,
				"the attach configuration names no 'port'.",
			)

			return
		}

		try {
			let app = await findTarget({
				port,
				address: address ?? "127.0.0.1",
				url: url ?? null,
			})
			let cdp = await CdpConnection.connect(app.webSocketUrl)

			if (this.isOver) {
				cdp.close()

				return
			}

			let program: Program = {
				cdp,
				door: new Door(cdp, app.isPage),
				scripts: new Scripts(),
			}

			this.debuggee = {
				...program,
				child: null,
				breakpoints: this.breakpointsOf(
					program,
					() => "the app has loaded no module made from this file",
				),
				scratchDirectory: null,
				keepArtifacts: false,
			}
			this.entryPauseSeen = true
			await this.listenToApp(program)
		} catch (error) {
			this.sendErrorResponse(
				response,
				1002,
				error instanceof Error ? error.message : String(error),
			)

			return
		}

		// The JavaScript debugger stops on exceptions, and V8 has one setting for
		// all that are attached.
		this.sendEvent(
			new CapabilitiesEvent({ exceptionBreakpointFilters: [] }),
		)
		this.sendEvent(new InitializedEvent())
		this.sendResponse(response)
	}

	private async listenToApp({ cdp, door }: Program): Promise<void> {
		cdp.onClose(() => {
			if (this.debuggee?.cdp === cdp) {
				this.debuggee = null
				this.sendEvent(new TerminatedEvent())
			}
		})
		cdp.on<PausedParameters>("Debugger.paused", (params) =>
			this.onAppPaused(params),
		)
		cdp.on("Debugger.resumed", () => this.onAppResumed())
		cdp.on<ServedScript>("Debugger.scriptParsed", (served) => {
			// Told of on the way out, after the session has let the app go.
			if (this.debuggee === null) {
				return
			}

			let map = BundleMap.inline(served.sourceMapURL ?? "")

			if (map === null) {
				this.passOver(served)

				return
			}

			let taken = this.takeIn(served, map)

			this.arriving.add(taken)
			void taken.finally(() => this.arriving.delete(taken))
		})
		// The page is loading anew.
		cdp.on("Runtime.executionContextsCleared", () => {
			this.debuggee?.scripts.clear()
		})
		this.listenForReports(cdp)

		await cdp.send("Runtime.enable")
		// Every script the app has read so far is told of before this is answered.
		await cdp.send("Debugger.enable")
		await door.install()
		await Promise.all(this.arriving)
	}

	// V8 skips every script that is not Essence, so a step that leaves Essence ends
	// where the app comes back to it.
	private passOver({ scriptId }: ServedScript): void {
		this.debuggee?.cdp
			.send("Debugger.setBlackboxedRanges", {
				scriptId,
				positions: [{ lineNumber: 0, columnNumber: 0 }],
			})
			.catch(() => {})
	}

	// The Essence scripts the app has read whose text is still to come.
	private arriving = new Set<Promise<void>>()

	private async takeIn(
		{ scriptId, hash }: ServedScript,
		map: BundleMap,
	): Promise<void> {
		let { cdp, scripts, breakpoints } = this.debuggee!

		try {
			let { scriptSource } = await cdp.send<{ scriptSource: string }>(
				"Debugger.getScriptSource",
				{ scriptId },
			)
			let script = scripts.addServed(
				{ id: scriptId, hash },
				scriptSource,
				map,
			)

			this.blackbox(script)

			for (let breakpoint of await breakpoints.addScript(script)) {
				this.sendEvent(new BreakpointEvent("changed", breakpoint))
			}
		} catch {
			// The page left while it was asked.
		}
	}

	// A pause that another debugger of the app asked for, or a `debugger`
	// Statement in its JavaScript. The client hears nothing of it.
	private foreignPause: PausedParameters | null = null

	// Counts the pauses and resumes, since a pause may have to wait.
	private turns = 0

	// Set from a pause request to the pause it earns.
	private pauseAsked = false

	private onAppPaused(params: PausedParameters): void {
		let turn = ++this.turns

		// A breakpoint at the top of a Module is hit right after it was read.
		void Promise.allSettled(this.arriving).then(() => {
			if (turn !== this.turns) {
				return
			}

			let [top] = params.callFrames
			let isStep =
				this.pendingStep !== null &&
				top !== undefined &&
				this.debuggee?.scripts.withId(top.location.scriptId) != null

			if (
				isStep ||
				this.pauseAsked ||
				(params.hitBreakpoints?.length ?? 0) > 0
			) {
				this.onPaused(params)
			} else if (params.reason === "Break on start") {
				this.debuggee?.cdp.send("Debugger.resume").catch(() => {})
			} else {
				this.foreignPause = params
			}
		})
	}

	// Another debugger may resume what this one shows.
	private onAppResumed(): void {
		this.turns += 1
		this.foreignPause = null

		if (this.lastPause !== null) {
			this.forgetPause()
			this.sendEvent(new ContinuedEvent(MAIN_THREAD_ID, true))
		}
	}

	// Tells V8 what to step over.
	private blackbox({ id, map }: Script): void {
		let positions = map === null ? [] : blackboxPositions(map)

		if (positions.length > 0) {
			this.debuggee?.cdp
				.send("Debugger.setBlackboxedRanges", {
					scriptId: id,
					positions,
				})
				.catch(() => {})
		}
	}

	// The entry pause is the adapter's own, and `configurationDone` decides
	// what becomes of it, so `onPaused` does not report it.
	private entryPauseSeen = false

	// The manual step, alive between a step request and the stop it earns.
	// See "Stepping" in DEVELOPMENT.md.
	private pendingStep: {
		kind: "next" | "stepIn" | "stepOut"
		origin: { source: string; line: number } | null
		budget: number
		// Set while a step runs to the call it was asked to enter.
		target?: { places: Array<GeneratedPosition>; depth: number }
		// Set while it climbs out of a call that was not the chosen one.
		returns?: boolean
	} | null = null

	// The breakpoints on the first statement of each file, gone with the first
	// pause. Null once the program has stopped on entry, or is not to.
	private entryBreakpoints: Array<string> | null = null

	// The breakpoints that catch the chosen call, gone with the step.
	private targetBreakpoints: Array<string> = []

	private onPaused(params: PausedParameters): void {
		if (!this.entryPauseSeen) {
			this.entryPauseSeen = true
			this.lastPause = params

			return
		}

		if (this.continuesToTarget(params)) {
			return
		}

		let isEntry =
			this.entryBreakpoints !== null &&
			(params.hitBreakpoints?.length ?? 0) > 0

		for (let breakpointId of this.entryBreakpoints ?? []) {
			this.debuggee?.cdp
				.send("Debugger.removeBreakpoint", { breakpointId })
				.catch(() => {})
		}

		this.entryBreakpoints = null

		// The client knows nothing of the breakpoints a step sets for itself.
		let hits = (params.hitBreakpoints ?? []).filter(
			(identifier) => !this.targetBreakpoints.includes(identifier),
		)

		this.removeTargetBreakpoints()
		this.lastPause = params
		this.variableHandles.reset()
		this.releaseVariableObjects()

		let reason =
			params.reason === "exception"
				? "exception"
				: isEntry
					? "entry"
					: hits.length === 0
						? this.pauseAsked
							? "pause"
							: "step"
						: hits.some(
									(identifier) =>
										this.debuggee?.breakpoints.isFunctions(
											identifier,
										) !== true,
							  )
							? "breakpoint"
							: "function breakpoint"

		this.pauseAsked = false

		if (reason !== "step" || this.pendingStep === null) {
			this.pendingStep = null
			this.sendEvent(new StoppedEvent(reason, MAIN_THREAD_ID))

			return
		}

		let step = this.pendingStep
		let top = params.callFrames[0]
		let original = this.debuggee?.scripts.originalOf(top) ?? null

		if (step.budget > 0) {
			step.budget -= 1

			if (original === null) {
				// Unmapped code. A step-in keeps going forward; a next or
				// step-out climbs back out of the glue it landed in.
				this.debuggee?.cdp
					.send(
						step.kind === "stepIn"
							? "Debugger.stepInto"
							: "Debugger.stepOut",
					)
					.catch(() => {})

				return
			}

			if (
				step.kind === "next" &&
				step.origin !== null &&
				original.source === step.origin.source &&
				original.line === step.origin.line
			) {
				this.debuggee?.cdp.send("Debugger.stepOver").catch(() => {})

				return
			}
		}

		this.pendingStep = null
		this.sendEvent(new StoppedEvent("step", MAIN_THREAD_ID))
	}

	private beginStep(kind: "next" | "stepIn" | "stepOut"): void {
		let top = this.lastPause?.callFrames[0]
		let origin = this.debuggee?.scripts.originalOf(top) ?? null

		this.pendingStep = {
			kind,
			origin:
				origin === null
					? null
					: { source: origin.source, line: origin.line },
			budget: 50,
		}
		this.lastPause = null
		this.presentedFrames = []
	}

	protected override async nextRequest(
		response: DebugProtocol.NextResponse,
	): Promise<void> {
		this.beginStep("next")
		await this.debuggee?.cdp.send("Debugger.stepOver").catch(() => {})
		this.sendResponse(response)
	}

	protected override async stepInRequest(
		response: DebugProtocol.StepInResponse,
		args: DebugProtocol.StepInArguments,
	): Promise<void> {
		let target =
			args.targetId === undefined
				? undefined
				: this.callTargets[args.targetId]

		if (target === undefined) {
			this.beginStep("stepIn")
			await this.debuggee?.cdp.send("Debugger.stepInto").catch(() => {})
		} else {
			await this.stepIntoTarget(target)
		}

		this.sendResponse(response)
	}

	// The calls offered at this pause. A target's id is its index here.
	private callTargets: Array<CallTarget> = []

	protected override stepInTargetsRequest(
		response: DebugProtocol.StepInTargetsResponse,
		args: DebugProtocol.StepInTargetsArguments,
	): void {
		let frame = this.presentedFrames[args.frameId]
		let raw =
			frame === undefined
				? undefined
				: this.lastPause?.callFrames[frame.callFrameIndex]

		// Only the top frame has calls still to come. One further down is in the
		// middle of one.
		let place =
			raw === undefined || frame?.callFrameIndex !== 0
				? null
				: (this.debuggee?.scripts.placeOf(raw) ?? null)

		this.callTargets =
			place?.script.bundle?.callTargets(place.position) ?? []

		response.body = {
			targets: this.callTargets.map(
				({ call: { label, position } }, id) => ({
					id,
					label,
					line: position.start.line,
					column: position.start.column,
					endLine: position.end.line,
					endColumn: position.end.column,
				}),
			),
		}
		this.sendResponse(response)
	}

	// What the client asked of the paused frame and has no answer to yet.
	private inspections = new Set<Promise<void>>()

	private async inspecting(answer: Promise<void>): Promise<void> {
		this.inspections.add(answer)

		try {
			await answer
		} finally {
			this.inspections.delete(answer)
		}
	}

	// Runs on until the chosen call enters its function. The step over the line
	// goes along with it, so a call that is never made ends on the next line.
	private async stepIntoTarget(target: CallTarget): Promise<void> {
		let { callFrames } = this.lastPause!
		let { scriptId } = callFrames[0]!.location
		let entries = target.entries.map((position) => ({ scriptId, position }))

		// Begun before the breakpoints are placed, so no question about the frame
		// comes in between. See "Choosing a call" in DEVELOPMENT.md.
		this.beginStep("next")
		this.pendingStep!.target = {
			places: target.places,
			depth: callFrames.length,
		}
		await Promise.allSettled(this.inspections)

		if (target.value !== null) {
			let entry = await this.entryOfValue(
				target.value,
				callFrames[0]!.callFrameId,
			)

			entries.push(...(entry === null ? [] : [entry]))
		}

		for (let { scriptId, position } of entries) {
			await this.debuggee?.cdp
				.send<{ breakpointId: string }>("Debugger.setBreakpoint", {
					location: {
						scriptId,
						lineNumber: position.line,
						columnNumber: position.column,
					},
				})
				.then(({ breakpointId }) =>
					this.targetBreakpoints.push(breakpointId),
				)
				// One of the client's own stands there and stops as well.
				.catch(() => {})
		}

		await this.debuggee?.cdp.send("Debugger.stepOver").catch(() => {})
	}

	private async entryOfValue(
		name: string,
		callFrameId: string,
	): Promise<{ scriptId: string; position: GeneratedPosition } | null> {
		let { cdp, scripts } = this.debuggee!

		try {
			let { result } = await cdp.send<{ result: RemoteObject }>(
				"Debugger.evaluateOnCallFrame",
				{ callFrameId, expression: name },
			)
			let { internalProperties } = await cdp.send<{
				internalProperties?: Array<{
					name: string
					value?: {
						value?: {
							scriptId: string
							lineNumber: number
							columnNumber: number
						}
					}
				}>
			}>("Runtime.getProperties", {
				objectId: result.objectId,
				ownProperties: true,
			})
			let place = internalProperties?.find(
				(each) => each.name === "[[FunctionLocation]]",
			)?.value?.value

			if (place === undefined) {
				return null
			}

			let { scriptId, lineNumber, columnNumber } = place
			let position = scripts.withId(scriptId)?.bundle?.entryOfFunctionAt({
				line: lineNumber,
				column: columnNumber,
			})

			return position == null ? null : { scriptId, position }
		} catch {
			return null
		}
	}

	// Whether a pause is only on the way to the chosen call. Another call may
	// enter the same function first, as the inner one of `f(f(1))` does.
	private continuesToTarget(params: PausedParameters): boolean {
		let step = this.pendingStep
		let target = step?.target
		let isOwn = (params.hitBreakpoints ?? []).some((identifier) =>
			this.targetBreakpoints.includes(identifier),
		)

		if (step === null || target === undefined) {
			return false
		}

		if (isOwn) {
			let caller = params.callFrames.at(-target.depth)?.location
			let isChosen = target.places.some(
				({ line, column }) =>
					caller?.lineNumber === line &&
					caller.columnNumber === column,
			)

			if (isChosen || step.budget === 0) {
				// Inside the call now, where a Function literal may stand on the
				// line the step began on. A step in ends there all the same.
				step.kind = "stepIn"

				return false
			}

			step.budget -= 1
			step.returns = true
			this.debuggee?.cdp.send("Debugger.stepOut").catch(() => {})

			return true
		}

		// Back from such a call, in the statement the step began in.
		if (
			(params.hitBreakpoints?.length ?? 0) === 0 &&
			params.reason !== "exception" &&
			params.callFrames.length === target.depth &&
			step.budget > 0 &&
			step.returns === true
		) {
			step.returns = false
			step.budget -= 1
			this.debuggee?.cdp.send("Debugger.stepOver").catch(() => {})

			return true
		}

		return false
	}

	private removeTargetBreakpoints(): void {
		for (let breakpointId of this.targetBreakpoints) {
			this.debuggee?.cdp
				.send("Debugger.removeBreakpoint", { breakpointId })
				.catch(() => {})
		}

		this.targetBreakpoints = []
	}

	protected override async stepOutRequest(
		response: DebugProtocol.StepOutResponse,
	): Promise<void> {
		this.beginStep("stepOut")
		await this.debuggee?.cdp.send("Debugger.stepOut").catch(() => {})
		this.sendResponse(response)
	}

	protected override async configurationDoneRequest(
		response: DebugProtocol.ConfigurationDoneResponse,
	): Promise<void> {
		if (this.debuggee?.child === null) {
			// For a server that was started to wait.
			await this.debuggee.cdp.send("Runtime.runIfWaitingForDebugger")
		} else if (this.debuggee !== null) {
			if (this.stopOnEntry) {
				await this.placeEntryBreakpoints()
			}

			await this.resumeDebuggee()
		}

		this.sendResponse(response)
	}

	// The pause at the start sits in runtime glue, so the program runs on to the
	// first statement the author wrote.
	private async placeEntryBreakpoints(): Promise<void> {
		let { scripts, cdp } = this.debuggee!
		let entries = [...scripts].flatMap(({ address, bundle }) =>
			(bundle?.entryStatements() ?? []).map((entry) => ({
				address,
				...entry,
			})),
		)

		this.entryBreakpoints = []

		for (let { address, line, column } of entries) {
			await cdp
				.send<{ breakpointId: string }>("Debugger.setBreakpointByUrl", {
					...address,
					lineNumber: line,
					columnNumber: column,
				})
				.then(({ breakpointId }) =>
					this.entryBreakpoints?.push(breakpointId),
				)
				// One of the client's own stands there and stops as well.
				.catch(() => {})
		}
	}

	protected override async continueRequest(
		response: DebugProtocol.ContinueResponse,
	): Promise<void> {
		await this.resumeDebuggee()
		response.body = { allThreadsContinued: true }
		this.sendResponse(response)
	}

	protected override async pauseRequest(
		response: DebugProtocol.PauseResponse,
	): Promise<void> {
		let foreign = this.foreignPause

		this.pauseAsked = true
		this.sendResponse(response)

		if (foreign === null) {
			await this.debuggee?.cdp.send("Debugger.pause").catch(() => {})
		} else {
			// The app stands already, where something else stopped it.
			this.foreignPause = null
			this.onPaused(foreign)
		}
	}

	protected override async setBreakPointsRequest(
		response: DebugProtocol.SetBreakpointsResponse,
		args: DebugProtocol.SetBreakpointsArguments,
	): Promise<void> {
		let requested = args.breakpoints ?? []

		if (args.source.path !== undefined) {
			this.clientPaths.learn(args.source.path)
		}

		response.body = {
			breakpoints:
				this.debuggee === null
					? requested.map(({ line }) => ({
							verified: false,
							line,
							message: "no program is running yet",
						}))
					: await this.debuggee.breakpoints.setLines(
							args.source.path ?? "",
							requested,
						),
		}
		this.sendResponse(response)
	}

	protected override async setFunctionBreakPointsRequest(
		response: DebugProtocol.SetFunctionBreakpointsResponse,
		args: DebugProtocol.SetFunctionBreakpointsArguments,
	): Promise<void> {
		response.body = {
			breakpoints:
				(await this.debuggee?.breakpoints.setFunctions(
					args.breakpoints,
				)) ?? args.breakpoints.map(() => ({ verified: false })),
		}
		this.sendResponse(response)
	}

	protected override breakpointLocationsRequest(
		response: DebugProtocol.BreakpointLocationsResponse,
		args: DebugProtocol.BreakpointLocationsArguments,
	): void {
		let [newest] =
			this.debuggee?.scripts.madeFrom(args.source.path ?? "") ?? []
		let statements =
			newest?.script.bundle?.statementsIn(
				newest.source,
				args.line,
				args.endLine ?? args.line,
			) ?? []

		response.body = {
			breakpoints: statements.map(({ original: { line, column } }) => ({
				line,
				column: column + 1,
			})),
		}
		this.sendResponse(response)
	}

	// What a breakpoint logged, or why it could not decide, with the place it
	// stands at for the client to link.
	private reportBreakpoint({ key, text, error }: BreakpointReport): void {
		let place = this.debuggee?.breakpoints.placeOfReport(key) ?? null
		let event: DebugProtocol.OutputEvent = new OutputEvent(
			text === undefined
				? `The breakpoint could not be checked and does not stop: ${failureOf(error!)}\n`
				: `${text}\n`,
			text === undefined ? "stderr" : "console",
		)

		if (place !== null) {
			event.body.source = {
				name: path.basename(place.source),
				path: this.clientPaths.spell(place.source),
			}
			event.body.line = place.line
		}

		this.sendEvent(event)
	}

	protected override setExceptionBreakPointsRequest(
		response: DebugProtocol.SetExceptionBreakpointsResponse,
		args: DebugProtocol.SetExceptionBreakpointsArguments,
	): void {
		this.pauseOnExceptionsState = args.filters.includes("caught")
			? "all"
			: args.filters.includes("uncaught")
				? "uncaught"
				: "none"

		if (this.debuggee !== null && this.debuggee.child !== null) {
			this.debuggee.cdp
				.send("Debugger.setPauseOnExceptions", {
					state: this.pauseOnExceptionsState,
				})
				.catch(() => {})
		}

		this.sendResponse(response)
	}

	protected override threadsRequest(
		response: DebugProtocol.ThreadsResponse,
	): void {
		response.body = { threads: [new Thread(MAIN_THREAD_ID, "main")] }
		this.sendResponse(response)
	}

	protected override stackTraceRequest(
		response: DebugProtocol.StackTraceResponse,
		args: DebugProtocol.StackTraceArguments,
	): void {
		let debuggee = this.debuggee
		let pause = this.lastPause

		if (debuggee === null || pause === null) {
			response.body = { stackFrames: [], totalFrames: 0 }
			this.sendResponse(response)

			return
		}

		// Kept per stop: a frame's DAP id is its index here, which `scopes`
		// resolves back to the raw CDP frame.
		this.presentedFrames = presentFrames(
			pause.callFrames,
			(frame) => debuggee.scripts.withId(frame.location.scriptId),
			this.glueFramesMode,
		)

		let start = args.startFrame ?? 0
		let count =
			args.levels === undefined || args.levels === 0
				? this.presentedFrames.length
				: args.levels

		response.body = {
			stackFrames: this.presentedFrames
				.slice(start, start + count)
				.map((frame, offset) => {
					let stackFrame: DebugProtocol.StackFrame = {
						id: start + offset,
						name: frame.name,
						line: frame.source?.line ?? 0,
						// The map's columns are 0-based, the client's 1-based.
						column:
							frame.source === null ? 0 : frame.source.column + 1,
					}

					if (frame.source !== null) {
						stackFrame.source = {
							name: path.basename(frame.source.source),
							path: this.clientPaths.spell(frame.source.source),
						}
					}

					if (frame.kind !== "user") {
						stackFrame.presentationHint = "subtle"
					}

					return stackFrame
				}),
			totalFrames: this.presentedFrames.length,
		}
		this.sendResponse(response)
	}

	private variableHandles = new Handles<VariableContainer>()

	protected override scopesRequest(
		response: DebugProtocol.ScopesResponse,
		args: DebugProtocol.ScopesArguments,
	): void {
		let frame = this.presentedFrames[args.frameId]
		let raw =
			frame === undefined
				? undefined
				: this.lastPause?.callFrames[frame.callFrameIndex]

		let place =
			raw === undefined
				? null
				: (this.debuggee?.scripts.placeOf(raw) ?? null)

		response.body = {
			scopes: (raw?.scopeChain ?? []).flatMap((scope) => {
				let title = scopeTitle(scope, place?.script.bundle ?? null)
				let { objectId } = scope.object

				return title === null || objectId === undefined
					? []
					: [
							new Scope(
								title,
								this.variableHandles.create({
									kind: "scope",
									objectId,
									place,
								}),
								false,
							),
						]
			}),
		}
		this.sendResponse(response)
	}

	protected override async variablesRequest(
		response: DebugProtocol.VariablesResponse,
		args: DebugProtocol.VariablesArguments,
	): Promise<void> {
		await this.inspecting(this.answerVariables(response, args))
	}

	private async answerVariables(
		response: DebugProtocol.VariablesResponse,
		args: DebugProtocol.VariablesArguments,
	): Promise<void> {
		let container = this.variableHandles.get(args.variablesReference)
		let debuggee = this.debuggee

		if (container === undefined || debuggee === null) {
			response.body = { variables: [] }
			this.sendResponse(response)

			return
		}

		let entries: Array<{ name: string; value: RemoteObject }>

		if (container.kind === "scope") {
			let { place } = container

			entries = (await this.ownProperties(container.objectId)).flatMap(
				(entry) => {
					let compiled =
						place === null || place.script.bundle === null
							? entry.name
							: place.script.bundle.compiledNameAt(
									entry.name,
									place.position,
								)
					let name =
						compiled === null
							? null
							: presentScopeVariableName(compiled)

					return name === null ? [] : [{ ...entry, name }]
				},
			)
		} else if (container.kind === "members") {
			// The tag's `Symbol($type)` row is left out, since the display
			// already shows the tag.
			entries = (await this.ownProperties(container.objectId)).filter(
				(entry) => !entry.name.startsWith("Symbol("),
			)
		} else {
			// A List or Dictionary shares its Arrays or store with its chain,
			// so the debuggee is asked for the box's view instead of its
			// properties. A box that does not answer expands to nothing.
			let items = await this.viewedItems(
				container.objectId,
				container.kind === "list"
					? LIST_ITEMS_SOURCE
					: DICTIONARY_ENTRIES_SOURCE,
			)

			if (items === null) {
				entries = []
			} else {
				entries = (await this.ownProperties(items)).filter((entry) =>
					/^\d+$/.test(entry.name),
				)

				// The Array was built for this expansion and the items have
				// their own handles now, so the Array is released.
				await this.releaseObject(items)
			}
		}

		let described = await this.describeValues(container.objectId, entries)

		response.body = {
			variables: entries.map((entry, index) => {
				let description =
					described[index] ??
					({ display: null, kind: "leaf" } as DescribedValue)
				let reference = 0

				if (entry.value.objectId !== undefined) {
					if (
						description.kind === "list" ||
						description.kind === "dictionary"
					) {
						reference = this.variableHandles.create({
							kind: description.kind,
							objectId: entry.value.objectId,
						})
					} else if (
						description.kind === "record" ||
						description.kind === "plain"
					) {
						reference = this.variableHandles.create({
							kind: "members",
							objectId: entry.value.objectId,
						})
					}
				}

				return {
					name: entry.name,
					value: description.display ?? fallbackDisplay(entry.value),
					variablesReference: reference,
				}
			}),
		}
		this.sendResponse(response)
	}

	private async ownProperties(
		objectId: string,
	): Promise<Array<{ name: string; value: RemoteObject }>> {
		let debuggee = this.debuggee

		if (debuggee === null) {
			return []
		}

		try {
			let result = await debuggee.cdp.send<{
				result: Array<{ name: string; value?: RemoteObject }>
			}>("Runtime.getProperties", {
				objectId,
				ownProperties: true,
			})

			return result.result.flatMap((entry) =>
				entry.value === undefined
					? []
					: [{ name: entry.name, value: entry.value }],
			)
		} catch {
			return []
		}
	}

	// The box, passed to itself as the argument, answers a new Array of what
	// its view holds. The Array stays in the debuggee, so each item is the
	// live value its row expands.
	private async viewedItems(
		objectId: string,
		source: string,
	): Promise<string | null> {
		let debuggee = this.debuggee

		if (debuggee === null) {
			return null
		}

		try {
			let result = await debuggee.cdp.send<{ result: RemoteObject }>(
				"Runtime.callFunctionOn",
				{
					objectId,
					functionDeclaration: source,
					arguments: [{ objectId }],
					objectGroup: VARIABLE_OBJECT_GROUP,
				},
			)

			return result.result.objectId ?? null
		} catch {
			return null
		}
	}

	// Releases what the Variables view holds in the debuggee, on each pause
	// and resume. See "Releasing handles" in DEVELOPMENT.md.
	private releaseVariableObjects(): void {
		this.debuggee?.cdp
			.send("Runtime.releaseObjectGroup", {
				objectGroup: VARIABLE_OBJECT_GROUP,
			})
			.catch(() => {
				// A debuggee that has minted nothing yet, or a session
				// closing. There is nothing to release either way.
			})
	}

	private async releaseObject(objectId: string): Promise<void> {
		let debuggee = this.debuggee

		if (debuggee === null) {
			return
		}

		try {
			await debuggee.cdp.send("Runtime.releaseObject", { objectId })
		} catch {
			// A handle the debuggee has already dropped, or a session
			// closing. There is nothing to release either way.
		}
	}

	// One round trip per container. A scope object sometimes refuses to be a
	// call target, so the first member that is an object stands in. A failed
	// batch falls back to default descriptions.
	private async describeValues(
		targetObjectId: string,
		entries: Array<{ name: string; value: RemoteObject }>,
	): Promise<Array<DescribedValue>> {
		let debuggee = this.debuggee

		if (debuggee === null || entries.length === 0) {
			return []
		}

		let targets = [
			targetObjectId,
			...entries.flatMap((entry) =>
				entry.value.objectId === undefined
					? []
					: [entry.value.objectId],
			),
		]

		for (let target of targets.slice(0, 2)) {
			try {
				let result = await debuggee.cdp.send<{
					result: { value?: string }
				}>("Runtime.callFunctionOn", {
					objectId: target,
					functionDeclaration: DESCRIBE_BATCH_SOURCE,
					arguments: entries.map((entry) =>
						toCallArgument(entry.value),
					),
					returnByValue: true,
				})

				if (typeof result.result.value === "string") {
					return JSON.parse(
						result.result.value,
					) as Array<DescribedValue>
				}
			} catch {
				// Fall through to the next target, then to defaults.
			}
		}

		return entries.map(() => ({ display: null, kind: "leaf" }))
	}

	protected override exceptionInfoRequest(
		response: DebugProtocol.ExceptionInfoResponse,
	): void {
		let pause = this.lastPause
		let data =
			pause?.reason === "exception"
				? (pause.data as RemoteObject | undefined)
				: undefined
		let description = data?.description ?? "An exception was thrown."

		// A thrown Error's `description` is its message followed by V8's
		// stack of bundle positions. Only the message is kept; the stack shown
		// is the session's mapped one.
		response.body = {
			exceptionId: data?.className ?? "Error",
			description: description.split("\n")[0]!,
			breakMode:
				this.pauseOnExceptionsState === "all" ? "always" : "unhandled",
			details: {
				message: description.split("\n")[0]!,
				stackTrace:
					pause === undefined || pause === null
						? undefined
						: presentFrames(
								pause.callFrames,
								(frame) =>
									this.debuggee?.scripts.withId(
										frame.location.scriptId,
									) ?? null,
								this.glueFramesMode,
							)
								.map((frame) =>
									frame.source === null
										? `at ${frame.name}`
										: `at ${frame.name} (${this.clientPaths.spell(frame.source.source)}:${frame.source.line})`,
								)
								.join("\n"),
			},
		}
		this.sendResponse(response)
	}

	protected override async evaluateRequest(
		response: DebugProtocol.EvaluateResponse,
		args: DebugProtocol.EvaluateArguments,
	): Promise<void> {
		try {
			await this.inspecting(this.answerEvaluation(response, args))
		} catch {
			// Compiling takes a while, and the frame is gone once the program is
			// continued in the meantime.
			this.sendProblem(
				response,
				1006,
				"The program went on before this was evaluated.",
			)
		}
	}

	private async answerEvaluation(
		response: DebugProtocol.EvaluateResponse,
		args: DebugProtocol.EvaluateArguments,
	): Promise<void> {
		let debuggee = this.debuggee
		let frame =
			args.frameId !== undefined
				? this.presentedFrames[args.frameId]
				: this.presentedFrames[0]
		let callFrameId =
			frame === undefined
				? this.lastPause?.callFrames[0]?.callFrameId
				: this.lastPause?.callFrames[frame.callFrameIndex]?.callFrameId

		if (debuggee === null || callFrameId === undefined) {
			this.sendErrorResponse(
				response,
				1003,
				"evaluation needs a paused program.",
			)

			return
		}

		let place = debuggee.scripts.placeOf(
			this.lastPause!.callFrames[frame?.callFrameIndex ?? 0]!,
		)
		let pause = this.lastPause
		let evaluated = await this.evaluated(args.expression, place, "shown")

		if (this.lastPause !== pause) {
			throw new Error("The frame is gone.")
		}

		if ("problem" in evaluated) {
			this.sendProblem(response, 1005, evaluated.problem)

			return
		}

		let result = await debuggee.cdp.send<{
			result: RemoteObject
			exceptionDetails?: {
				text?: string
				exception?: RemoteObject
			}
		}>("Debugger.evaluateOnCallFrame", {
			callFrameId,
			expression:
				"name" in evaluated
					? evaluated.name
					: `${DEBUGGER_GLOBAL}.start(${evaluated.make})(${evaluated.arguments.join(", ")})`,
		})

		if (result.exceptionDetails !== undefined) {
			this.sendProblem(
				response,
				1004,
				failureOf(
					result.exceptionDetails.exception?.description ??
						result.exceptionDetails.text ??
						"The expression failed.",
				),
			)

			return
		}

		let value = result.result
		let described =
			value.objectId === undefined
				? undefined
				: (
						await this.describeValues(value.objectId, [
							{ name: "result", value },
						])
					)[0]
		let reference = 0

		if (value.objectId !== undefined && described !== undefined) {
			if (described.kind === "list" || described.kind === "dictionary") {
				reference = this.variableHandles.create({
					kind: described.kind,
					objectId: value.objectId,
				})
			} else if (
				described.kind === "record" ||
				described.kind === "plain"
			) {
				reference = this.variableHandles.create({
					kind: "members",
					objectId: value.objectId,
				})
			}
		}

		response.body = {
			result: described?.display ?? fallbackDisplay(value),
			variablesReference: reference,
		}
		this.sendResponse(response)
	}

	protected override async completionsRequest(
		response: DebugProtocol.CompletionsResponse,
		args: DebugProtocol.CompletionsArguments,
	): Promise<void> {
		let frame = this.presentedFrames[args.frameId ?? 0]
		let raw = this.lastPause?.callFrames[frame?.callFrameIndex ?? 0]
		// The text may have several lines, of which the request names one.
		let before = args.text
			.split("\n")
			.slice(0, this.convertClientLineToDebugger(args.line ?? 1))
		let offset =
			before.join("\n").length +
			(before.length === 0 ? 0 : 1) +
			this.convertClientColumnToDebugger(args.column)

		let place =
			raw === undefined
				? null
				: (this.debuggee?.scripts.placeOf(raw) ?? null)
		// A half-written expression is no reason for a message.
		let targets = await (
			place?.script.evaluator?.completions(
				args.text,
				offset,
				place.position,
			) ?? Promise.resolve([])
		).catch(() => [])

		response.body = {
			targets: targets.map(({ start, ...target }) => ({
				...target,
				start: this.convertDebuggerColumnToClient(
					start! -
						offset +
						this.convertClientColumnToDebugger(args.column),
				),
			})),
		}
		this.sendResponse(response)
	}

	// Essence as JavaScript for a place of a script.
	private async evaluated(
		text: string,
		place: ScriptPlace | null,
		use: "condition" | "shown",
	): Promise<{ name: string } | Evaluation | { problem: string }> {
		if (place === null) {
			return { problem: "This frame is not Essence." }
		}

		let {
			script: { bundle, evaluator },
			position,
		} = place
		let word = text.trim()
		let name =
			(use === "shown" || evaluator === null) && isSingleWord(word)
				? (bundle?.generatedName(word, position) ?? null)
				: null

		if (name !== null) {
			return { name }
		}

		return (
			(await evaluator?.evaluation(text, position)) ?? {
				problem:
					"Only names can be evaluated in a bundle that was built before the session.",
			}
		)
	}

	// The text goes in as a variable, since a client reads braces in a format as
	// places to fill. Without the `_`, the response would leave it out as private.
	private sendProblem(
		response: DebugProtocol.Response,
		id: number,
		message: string,
	): void {
		this.sendErrorResponse(response, id, "{_message}", {
			_message: message,
		})
	}

	protected override terminateRequest(
		response: DebugProtocol.TerminateResponse,
	): void {
		this.teardown()
		this.sendResponse(response)
	}

	protected override disconnectRequest(
		response: DebugProtocol.DisconnectResponse,
	): void {
		this.teardown()
		this.sendResponse(response)
	}

	private forgetPause(): void {
		this.lastPause = null
		this.presentedFrames = []
		this.variableHandles.reset()
		this.releaseVariableObjects()
	}

	private async resumeDebuggee(): Promise<void> {
		this.forgetPause()
		await this.debuggee?.cdp.send("Debugger.resume").catch(() => {
			// A resume can race the program's exit, which the exit path
			// reports.
		})
	}

	private sendTerminated(exitCode: number): void {
		if (this.terminatedSent) {
			return
		}

		this.terminatedSent = true
		this.sendEvent(new ExitedEvent(exitCode))
		this.sendEvent(new TerminatedEvent())
	}

	// The named `artifact` as it is, or the program compiled into a scratch
	// directory that lives as long as the session. `keepArtifacts` keeps it
	// and names it. `entryPath`, when given, is a test runner beside the bundle.
	private async prepareBundle(args: EssenceLaunchArguments): Promise<{
		bundlePath?: string
		entryPath?: string
		scratchDirectory: string | null
		error?: string
	}> {
		if (typeof args.artifact === "string") {
			return {
				bundlePath: realpathSync(path.resolve(args.artifact)),
				scratchDirectory: null,
			}
		}

		if (typeof args.program !== "string") {
			return {
				scratchDirectory: null,
				error: "the launch configuration names neither a 'program' nor an 'artifact'.",
			}
		}

		if (this.compile === null) {
			return {
				scratchDirectory: null,
				error:
					"this adapter was started without a compiler — " +
					"launch a precompiled bundle via 'artifact', or start the adapter through 'essence dap'.",
			}
		}

		// On macOS the temporary directory is a symlink, and Node registers
		// the script under its real path, which a breakpoint's URL must match.
		let scratchDirectory = realpathSync(
			mkdtempSync(path.join(tmpdir(), "essence-dap-")),
		)
		// A test bundle is `.mjs`, so the runner's `import` reads it as a
		// module.
		let tests = Array.isArray(args.tests)
		let outputFile = path.join(
			scratchDirectory,
			`${path.basename(args.program, ".es")}${tests ? ".tests.mjs" : ".js"}`,
		)
		let compiled = await this.compile(args.program, outputFile, {
			tests,
			mapsLibrary: args.justMyCode !== true,
		})

		if (!compiled.ok || compiled.bundlePath === null) {
			for (let diagnostic of compiled.diagnostics) {
				this.sendEvent(
					new OutputEvent(
						`${renderDiagnostic(diagnostic)}\n`,
						"stderr",
					),
				)
			}

			this.removeScratchDirectory(scratchDirectory, args)

			return {
				scratchDirectory: null,
				error: `'${path.basename(args.program)}' did not compile — see the session output.`,
			}
		}

		if (args.keepArtifacts === true) {
			this.sendEvent(
				new OutputEvent(
					`Compiled to ${compiled.bundlePath}\n`,
					"console",
				),
			)
		}

		if (!tests) {
			return { bundlePath: compiled.bundlePath, scratchDirectory }
		}

		// The runner imports the bundle by name, so they are siblings. A
		// separate file keeps the bundle the exact file its map describes.
		let entryPath = path.join(scratchDirectory, "run-tests.mjs")

		writeFileSync(
			entryPath,
			testRunnerSource(path.basename(compiled.bundlePath), args.tests!),
		)

		return { bundlePath: compiled.bundlePath, entryPath, scratchDirectory }
	}

	private removeScratchDirectory(
		scratchDirectory: string | null,
		args: EssenceLaunchArguments,
	): void {
		if (scratchDirectory === null || args.keepArtifacts === true) {
			return
		}

		rmSync(scratchDirectory, { recursive: true, force: true })

		if (this.debuggee !== null) {
			this.debuggee.scratchDirectory = null
		}
	}

	private teardown(): void {
		let debuggee = this.debuggee

		this.isOver = true

		if (debuggee === null) {
			return
		}

		let { child } = debuggee

		// The app goes on without the debugger.
		if (child === null && this.lastPause !== null) {
			debuggee.cdp.send("Debugger.resume").catch(() => {})
		}

		this.debuggee = null
		debuggee.cdp.close()

		if (child !== null && child.exitCode === null) {
			child.kill()

			// A program that ignores SIGTERM is killed after two seconds. The
			// timer is unreferenced so it does not hold a clean exit open.
			let escalation = setTimeout(() => {
				if (child.exitCode === null) {
					child.kill("SIGKILL")
				}
			}, 2_000)

			escalation.unref()
		}

		if (!debuggee.keepArtifacts && debuggee.scratchDirectory !== null) {
			rmSync(debuggee.scratchDirectory, {
				recursive: true,
				force: true,
			})
		}
	}
}

// The environment the program inherits. The VS Code extension runs the adapter
// on the editor's own executable, and this variable is what makes that one act
// as Node. It is the adapter's alone: an Electron app the program starts would
// come up as Node too.
function programEnvironment(): Record<string, string | undefined> {
	let { ELECTRON_RUN_AS_NODE: _, ...environment } = process.env

	return environment
}

function renderDiagnostic(diagnostic: CompileDiagnostic): string {
	let place =
		diagnostic.line === null
			? diagnostic.file
			: `${diagnostic.file}:${diagnostic.line}:${diagnostic.column ?? 1}`
	let code = diagnostic.code === null ? "" : ` [${diagnostic.code}]`

	return `${place} — ${diagnostic.message}${code}`
}

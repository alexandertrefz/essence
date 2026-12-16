import type { EssenceValue, RuntimeBridge } from "./bridge"

// The capabilities a JavaScript host hands a Module, as `from host { … }`
// names them, and their install. It needs no compiler, so a bundled app runs
// it too. See "Capabilities" in DEVELOPMENT.md.

// What a Module's `terminal` does. `stream` names the Case of `Stream`. What
// `write` returns is dropped.
export type HostTerminal = {
	write: (text: string, stream: "Output" | "Error") => unknown
	readLine: () => string | undefined
	readAll: () => string
}

// Answers when the wait is over. It is called at every start of the wait.
export type HostTimer = {
	sleep: (milliseconds: bigint) => PromiseLike<unknown> | void
}

// An `Instant` as it crosses: nanoseconds since the Unix epoch.
export type HostInstant = { nanoseconds: bigint | number }

// Answers the current time at every reading.
export type HostClock = {
	now: () => HostInstant
}

// An `Http.Request` as it crosses out.
export type HostRequest = {
	url: string
	method: "Get" | "Post" | "Put" | "Patch" | "Delete" | "Head" | "Options"
	headers: Map<string, string>
	body: string | undefined
	redirects: "Follow" | "Manual" | "Refuse"
}

// An `Http.Response` as it crosses in. The header keys are lowercase.
export type HostResponse = {
	status: bigint | number
	headers: Map<string, string>
	body: string
}

// An `HttpFailure`. The tag may also be written whole, as
// `"HttpFailure#Unreachable"`.
export type HostHttpFailure =
	| { $case: "InvalidUrl"; url: string }
	| { $case: "Unreachable"; reason: string }
	| { $case: "InvalidBody"; reason: string }

export type HostHttpAnswer =
	| { $case: "Result#Value"; item: HostResponse }
	| { $case: "Result#Failure"; reason: HostHttpFailure }

// Answers the request's `Result`. It is called at every start of the request.
export type HostHttp = {
	send: (request: HostRequest) => PromiseLike<HostHttpAnswer> | HostHttpAnswer
}

// A `FileFailure`. The tag may also be written whole, as
// `"FileFailure#NotFound"`.
export type HostFileFailure =
	| { $case: "NotFound"; path: string }
	| { $case: "NotPermitted"; path: string }
	| { $case: "Failed"; path: string; reason: string }

export type HostFileAnswer<Value> =
	| { $case: "Result#Value"; item: Value }
	| { $case: "Result#Failure"; reason: HostFileFailure }

type Answering<Value> = PromiseLike<Value> | Value

// Each answers at every start of the work. A path crosses as it was written.
export type HostFiles = {
	readText: (path: string) => Answering<HostFileAnswer<string>>
	writeText: (text: string, path: string) => Answering<HostFileAnswer<{}>>
	append: (text: string, path: string) => Answering<HostFileAnswer<{}>>
	exists: (path: string) => Answering<boolean>
	list: (directory: string) => Answering<HostFileAnswer<Array<string>>>
	remove: (path: string) => Answering<HostFileAnswer<{}>>
}

// Every name `HostCapabilities` takes, sorted. The compiler's
// `capabilityNames` lists the same, and a test holds the two together.
export const hostCapabilityNames: ReadonlyArray<string> = [
	"clock",
	"files",
	"http",
	"random",
	"terminal",
	"timer",
]

// `"standard"` keeps the host's own. A seed makes the draws repeat.
export type HostCapabilities = {
	clock?: "standard" | HostClock
	files?: "standard" | HostFiles
	terminal?: "standard" | HostTerminal
	timer?: "standard" | HostTimer
	http?: "standard" | HostHttp
	random?: "standard" | { seed: string }
}

// Builds what the host wrote against each capability's Type and installs it.
// A capability left out, or `"standard"`, stays the host's own.
export function installCapabilities(
	bridge: RuntimeBridge,
	host: HostCapabilities,
	offered: ReadonlyArray<string>,
	build: (name: string, given: unknown) => EssenceValue,
): void {
	refuseUnoffered(Object.keys(host), offered)

	// The graph names no capability, so there is nothing to install.
	if (bridge.installHost === undefined) {
		return
	}

	let built: Record<string, EssenceValue> = {}

	for (let [name, given] of Object.entries(host)) {
		if (given === undefined || given === "standard") {
			continue
		}

		built[name] =
			name === "random"
				? seededRandomness(bridge, given)
				: build(name, given)
	}

	bridge.installHost(built)
}

// A misspelt name would read as one left out, so it is refused.
export function refuseUnoffered(
	names: ReadonlyArray<string>,
	offered: ReadonlyArray<string>,
): void {
	for (let name of names) {
		if (!offered.includes(name)) {
			throw new TypeError(
				`The host offers no '${name}'. It offers ${offered.map((each) => `'${each}'`).join(", ")}.`,
			)
		}
	}
}

function seededRandomness(bridge: RuntimeBridge, given: unknown): EssenceValue {
	let seed = (given as { seed?: unknown } | null)?.seed

	if (typeof seed !== "string") {
		throw new TypeError('host.random takes "standard" or { seed: string }.')
	}

	return bridge.seededRandomness!(bridge.string(seed))
}

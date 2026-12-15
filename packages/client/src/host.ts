import { copyFile } from "node:fs/promises"
import * as path from "node:path"

import {
	capabilityTypeOf,
	type DeclaredType,
	describe,
} from "@essence-lang/compiler/embed"

import type { EssenceValue, RuntimeBridge } from "./bridge"
import type { Marshaller } from "./descriptor"

// The capabilities a JavaScript host hands a Module, as `from host { … }`
// names them. See "Capabilities" in DEVELOPMENT.md.

// What a Module's `terminal` does. `stream` names the Case of `Stream`.
export type HostTerminal = {
	write: (text: string, stream: "Output" | "Error") => unknown
	readLine: () => string | undefined
	readAll: () => string
}

// Answers when the wait is over. It is called at every start of the wait.
export type HostTimer = {
	sleep: (milliseconds: bigint) => unknown
}

// Answers a `Result` of a response or an `HttpFailure`, as a boundary value
// spells them. It is called at every start of the request.
export type HostHttp = {
	send: (request: Record<string, unknown>) => unknown
}

// `"standard"` keeps the host's own. A seed makes the draws repeat.
export type HostCapabilities = {
	terminal?: "standard" | HostTerminal
	timer?: "standard" | HostTimer
	http?: "standard" | HostHttp
	random?: "standard" | { seed: string }
}

const OFFERED = ["http", "random", "terminal", "timer"]

// The names a host hands in, checked before anything compiles, since a
// misspelt one would read as one left out.
export function handedCapabilities(
	host: HostCapabilities | undefined,
): Array<string> | undefined {
	if (host === undefined) {
		return undefined
	}

	let names = Object.keys(host).filter(
		(name) => host[name as keyof HostCapabilities] !== undefined,
	)

	for (let name of names) {
		if (!OFFERED.includes(name)) {
			throw new TypeError(
				`The host offers no '${name}'. It offers ${OFFERED.map((each) => `'${each}'`).join(", ")}.`,
			)
		}
	}

	return names
}

// Each capability's Type as a declared Type, so the bridge carries the Future
// door a `timer` or an `http` callback is built through.
export function capabilityTypes(
	names: ReadonlyArray<string>,
	entryPath: string,
): Array<DeclaredType> {
	return names.flatMap((name) => {
		let type = capabilityTypeOf(name)

		return type === null
			? []
			: [{ name, of: describe(type, { entryPath }) }]
	})
}

// Builds what the host wrote against each capability's Type and installs it.
// A capability left out, or `"standard"`, stays the host's own.
export function installHost(
	bridge: RuntimeBridge,
	marshaller: Marshaller,
	host: HostCapabilities,
): void {
	// The graph names no capability, so there is nothing to install.
	if (bridge.installHost === undefined) {
		return
	}

	let built: Record<string, EssenceValue> = {}

	for (let [name, given] of Object.entries(host)) {
		if (given === undefined || given === "standard") {
			continue
		}

		if (name === "random") {
			built.random = seededRandomness(bridge, given)

			continue
		}

		built[name] = marshaller.fromJS(
			given,
			capabilityTypeOf(name)!,
			`host.${name}`,
		)
	}

	bridge.installHost(built)
}

function seededRandomness(bridge: RuntimeBridge, given: unknown): EssenceValue {
	let seed = (given as { seed?: unknown } | null)?.seed

	if (typeof seed !== "string") {
		throw new TypeError('host.random takes "standard" or { seed: string }.')
	}

	return bridge.seededRandomness!(bridge.string(seed))
}

// A bundle file is evaluated once per process, so each host gets an instance
// of its own. The first is the file itself, and each later one a copy beside
// it. A host is told apart by identity, so loads handing in one object share
// one instance.
const instances = new Map<string, Array<{ host: unknown; file: string }>>()

export async function instanceFor(
	file: string,
	host: HostCapabilities | undefined,
): Promise<{ file: string; fresh: boolean }> {
	let known = instances.get(file) ?? []
	let found = known.find((instance) => instance.host === host)

	instances.set(file, known)

	if (found !== undefined) {
		return { file: found.file, fresh: false }
	}

	let extension = path.extname(file)
	let chosen =
		known.length === 0
			? file
			: `${file.slice(0, -extension.length)}.${known.length}${extension}`

	if (chosen !== file) {
		await copyFile(file, chosen)
	}

	known.push({ host, file: chosen })

	return { file: chosen, fresh: true }
}

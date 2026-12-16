import { readFile } from "node:fs/promises"
import * as path from "node:path"
import { pathToFileURL } from "node:url"

import {
	bind,
	createInterpreter,
	type Interpreter,
	type ModuleBindings,
} from "@essence-lang/runtime/boundary/interpreter"

import { type RuntimeBridge, runtimeBridgeOf } from "./bridge"
import type { ModuleDescriptor } from "./descriptor"
import {
	type HostCapabilities,
	hostCapabilityNames,
	installCapabilities,
	refuseUnoffered,
} from "./install-host"
import { importHanded, instanceFor } from "./instances"

// Loads a Module compiled already, a bundle and the Descriptor beside it, with
// no compiler in reach. `esc build --embed` writes the pair. Nothing here may
// import the compiler at run time, and `prebuilt.spec.ts` checks that.

// The Descriptor beside `app.js` is `app.descriptor.json`. The CLI's
// `descriptorFileName` states the same rule, and a test loads a pair it built.
const DESCRIPTOR_EXTENSION = ".descriptor.json"

export function descriptorPath(bundlePath: string): string {
	// `extname` reads the base name alone, so a dot in a directory name is not
	// an extension.
	let extension = path.extname(bundlePath)

	return `${bundlePath.slice(
		0,
		bundlePath.length - extension.length,
	)}${DESCRIPTOR_EXTENSION}`
}

export type PrebuiltModule = ModuleBindings & {
	// This bundle's Type key and value constructors. The Type key is a Symbol
	// minted when the bundle is evaluated, so its Functions accept only values
	// built through this bridge.
	bridge: RuntimeBridge
	// The interpreter bound to that bridge, for a host that marshals values of
	// its own.
	interpreter: Interpreter
	// The Descriptor as read from disk.
	descriptor: ModuleDescriptor
}

// `signal` is the host's stop, as on `LoadOptions`. It becomes the root of
// every run this binding starts. `host` names the capabilities the Module
// performs with, as on `LoadOptions`. Given, it names every capability the
// bundle's Modules bind, if only as `"standard"`.
export type PrebuiltOptions = {
	signal?: AbortSignal
	host?: HostCapabilities
}

export async function loadPrebuilt(
	bundlePath: string,
	sidecarPath: string = descriptorPath(bundlePath),
	options: PrebuiltOptions = {},
): Promise<PrebuiltModule> {
	let descriptor = await readDescriptor(sidecarPath)
	let host = options.host

	if (host === undefined && (descriptor.defines ?? []).length > 0) {
		throw new TypeError(
			`The bundle's Modules define ${quoted(descriptor.defines!)}, which only a host hands in. Pass each in 'host'.`,
		)
	}

	let namespace =
		host === undefined
			? await importOnce(bundlePath)
			: await importWithHost(bundlePath, descriptor, host)
	let bridge = runtimeBridgeOf(namespace)

	return {
		...bind(namespace, descriptor, { bridge, signal: options.signal }),
		bridge,
		interpreter: createInterpreter(bridge, descriptor, {
			signal: options.signal,
		}),
		descriptor,
	}
}

// A URL, because a Windows path is not a specifier. The host's Module cache
// keys off it, so two loads of one bundle evaluate its Program once.
async function importOnce(
	bundlePath: string,
): Promise<Record<string, unknown>> {
	return (await import(pathToFileURL(bundlePath).href)) as Record<
		string,
		unknown
	>
}

// An instance of the bundle of its own, handed the host's capabilities before
// any Module body runs. Each is built against the Type the Descriptor
// records, as `loadModule` builds it against the compiler's.
async function importWithHost(
	bundlePath: string,
	descriptor: ModuleDescriptor,
	host: HostCapabilities,
): Promise<Record<string, unknown>> {
	let defines = descriptor.defines ?? []
	let named = [...Object.keys(descriptor.capabilities ?? {}), ...defines]
	let handed = Object.keys(host).filter((name) => host[name] !== undefined)

	refuseUnoffered(handed, [...hostCapabilityNames, ...defines].sort())

	let missing = named.filter((name) => !handed.includes(name))

	if (missing.length > 0) {
		throw new TypeError(
			`The bundle's Modules bind ${quoted(missing)} from the host, and the host leaves ${missing.length === 1 ? "it" : "them"} out. Hand each in, or "standard" to keep the host's own.`,
		)
	}

	// A capability the Modules never bind has nothing to be installed into.
	let used: HostCapabilities = Object.fromEntries(
		Object.entries(host).filter(([name]) => named.includes(name)),
	)
	let instance = await instanceFor(bundlePath, host)

	return importHanded(instance.file, (bridge) => {
		let interpreter = createInterpreter(bridge, descriptor)

		installCapabilities(bridge, used, named, (name, given) =>
			interpreter.fromJS(
				given,
				descriptor.capabilities![name]!,
				`host.${name}`,
			),
		)
	})
}

function quoted(names: ReadonlyArray<string>): string {
	return names.map((name) => `'${name}'`).join(", ")
}

// The binding walks the Descriptor without checking it, so a file that is not
// one is refused here, where its name is still known.
async function readDescriptor(sidecarPath: string): Promise<ModuleDescriptor> {
	let read = JSON.parse(
		await readFile(sidecarPath, "utf8"),
	) as ModuleDescriptor

	if (
		read === null ||
		typeof read !== "object" ||
		typeof read.exports !== "object"
	) {
		throw new Error(
			`'${sidecarPath}' is not a Module Descriptor — it has no 'exports'.`,
		)
	}

	return read
}

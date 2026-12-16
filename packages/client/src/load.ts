import { containsErrors } from "@essence-lang/compiler/diagnostics"
import {
	BRIDGE_KEY,
	carriesDictionary,
	carriesFuture,
	compileToMemory,
	linkToMemory,
	withRuntimeBridge,
} from "@essence-lang/compiler/embed"
import {
	canonicalPath,
	type ExportSurface,
	type ModuleHost,
} from "@essence-lang/compiler/modules"
import type { OptimiserOptions } from "@essence-lang/compiler/optimiser"
import { bind } from "@essence-lang/runtime/boundary/interpreter"

import { type RuntimeBridge, runtimeBridgeOf } from "./bridge"
import { bundlePath, cacheBundle, cachedBundle, cacheDirectory } from "./cache"
import {
	capabilityTypes,
	handedCapabilities,
	installHost,
	refuseUnhanded,
} from "./capabilities"
import { EssenceCompileError } from "./compile-error"
import {
	createMarshaller,
	describeModule,
	describeTypes,
	type Marshaller,
} from "./descriptor"
import type { HostCapabilities } from "./install-host"
import { importHanded, instanceFor } from "./instances"

// Essence from JavaScript in one call: a path to a `.es` file goes in, and its
// exports come back compiled, bundled and imported.

export type LoadOptions = {
	// Where the sources are read from. The default reads disk, and a host
	// holding unsaved text answers out of memory.
	sources?: ModuleHost
	// The capabilities the Module may perform with. Left out, it has the
	// host's own. Given, a capability it names and this leaves out is
	// `missing-capability`. See "Capabilities" in DEVELOPMENT.md.
	host?: HostCapabilities
	optimisation?: OptimiserOptions
	// Overrides both the default location and `ESSENCE_CLIENT_CACHE`.
	cacheDirectory?: string
	// The host's stop. Every run the boundary starts, such as a call answering
	// a `Future`, belongs under it. It reaches the binding, not the compile, so
	// it does not change the bundle or its hash.
	signal?: AbortSignal
}

export type EssenceModule = {
	// The canonical path, which everything about this Module is keyed by.
	entryPath: string
	// What the Module exports, as the compiler established it: each export's
	// Type, what it was declared as, and where.
	surface: ExportSurface
	// Every `.es` source of the Module's graph, sorted by canonical path. A
	// host that reloads on a change watches all of them, as `watchModule` does.
	files: Array<string>
	// The Module as JavaScript. A constant is a JavaScript value, a Function a
	// JavaScript Function taking and answering such values, and a Namespace an
	// object of those.
	exports: Readonly<Record<string, unknown>>
	// The bundle's own bindings under the names the author wrote, with no
	// marshalling. Values here are runtime values: an Integer is `{ value: 12n }`
	// behind a Symbol, not `12`.
	raw: Readonly<Record<string, unknown>>
	// This bundle's Type key and value constructors. The Type key is a Symbol
	// minted when the bundle is evaluated, so its Functions accept only values
	// built through this bridge.
	bridge: RuntimeBridge
	// The boundary bound to that bridge and this entry, for a host that calls
	// through `raw`.
	marshaller: Marshaller
	// The capabilities the graph's Modules name in `from host { … }`, sorted.
	capabilities: Array<string>
}

export async function loadModule(
	entryPath: string,
	options: LoadOptions = {},
): Promise<EssenceModule> {
	let attempt = await attemptLoad(entryPath, options)

	if (attempt.module === null) {
		throw attempt.error
	}

	return attempt.module
}

// One load as `watchModule` sees it. A failed load still lists the sources it
// read, and the hash tells an edit from a save that changed nothing.
export type LoadAttempt = {
	module: EssenceModule | null
	error: EssenceCompileError | null
	files: Array<string>
	bundleHash: string
}

export async function attemptLoad(
	entryPath: string,
	options: LoadOptions = {},
): Promise<LoadAttempt> {
	let entry = canonicalPath(entryPath)
	let directory = options.cacheDirectory ?? cacheDirectory()
	let embedding = {
		host: options.sources,
		capabilities: handedCapabilities(options.host),
		optimisation: options.optimisation,
		// The bundle carries the runtime bridge, which its sources do not
		// say. The key keeps its hash apart from a plain bundle's.
		emitterKey: BRIDGE_KEY,
		embed: true,
	}

	// Linking alone yields the hash, so a bundle already on disk skips the
	// rest of the pipeline.
	let linked = linkToMemory(entry, embedding)

	// Before anything is emitted, since a misspelt name would read as left out.
	refuseUnhanded(options.host, linked.capabilities)

	if (!containsErrors(linked.diagnostics)) {
		let cached = await cachedBundle(directory, linked.bundleHash)

		if (cached !== null) {
			return {
				module: await importModule(
					{ entry, surface: linked.surface, files: linked.files },
					cached,
					linked.capabilities,
					options,
				),
				error: null,
				files: linked.files,
				bundleHash: linked.bundleHash,
			}
		}
	}

	let compiled = await compileToMemory(entry, {
		...embedding,
		// Whether the bridge carries the Dictionary and Future doors is
		// asked of the Module's Descriptors, so it follows from the sources.
		// A load that finds its bundle cached never asks.
		transformSources: (sources) => {
			// A host's own capability crosses the boundary too.
			let described = describeModule(linked.surface, entry)
			let declared = [
				...describeTypes(linked.surface, entry),
				...capabilityTypes(linked.capabilities, entry),
			]

			return withRuntimeBridge(sources, {
				dictionary: carriesDictionary(described, declared),
				future: carriesFuture(described, declared),
				host: linked.capabilities.length > 0,
			})
		},
		// The source map spells the `.es` sources relative to the bundle's
		// directory. The hash is not known yet, so the file name is a placeholder.
		outputFileName: bundlePath(directory, "bundle"),
	})

	// Warnings are not a refusal.
	if (containsErrors(compiled.diagnostics)) {
		return {
			module: null,
			error: new EssenceCompileError(entry, compiled.diagnosticGroups),
			files: compiled.files,
			bundleHash: compiled.bundleHash,
		}
	}

	return {
		module: await importModule(
			{ entry, surface: compiled.surface, files: compiled.files },
			await cacheBundle(directory, compiled.bundleHash, compiled.code),
			compiled.capabilities,
			options,
		),
		error: null,
		files: compiled.files,
		bundleHash: compiled.bundleHash,
	}
}

// A URL, because a Windows path is not a specifier. The host's Module cache
// keys off it, so a second load of unchanged sources evaluates nothing again.
// A load handing in another host gets an instance of its own.
async function importModule(
	{ entry, surface, files }: GraphFacts,
	bundle: string,
	capabilities: Array<string>,
	options: LoadOptions,
): Promise<EssenceModule> {
	let signal = options.signal
	let instance = await instanceFor(bundle, options.host)
	// One Descriptor for both the binding and the Marshaller, so they answer
	// alike.
	let descriptor = describeModule(surface, entry)
	let marshallerOf = (bridge: RuntimeBridge) =>
		createMarshaller(bridge, {
			entryPath: entry,
			module: descriptor,
			signal,
		})
	let host = options.host
	// Installed as the bundle is first evaluated, before any Module body runs.
	let namespace = await importHanded(
		instance.file,
		host === undefined
			? undefined
			: (bridge) =>
					installHost(
						bridge,
						marshallerOf(bridge),
						host,
						capabilities,
					),
	)
	let bridge = runtimeBridgeOf(namespace)
	let marshaller = marshallerOf(bridge)
	let { exports, raw } = bind(namespace, descriptor, { bridge, signal })

	return {
		entryPath: entry,
		surface,
		files,
		exports,
		raw,
		bridge,
		marshaller,
		capabilities,
	}
}

// What linking established about the entry and its graph.
type GraphFacts = {
	entry: string
	surface: ExportSurface
	files: Array<string>
}

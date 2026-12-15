import { copyFile } from "node:fs/promises"
import * as path from "node:path"

import {
	capabilityNames,
	capabilityTypeOf,
	type DeclaredType,
	describe,
} from "@essence-lang/compiler/embed"

import type { RuntimeBridge } from "./bridge"
import type { Marshaller } from "./descriptor"
import {
	type HostCapabilities,
	installCapabilities,
	refuseUnoffered,
} from "./install-host"

// What `loadModule` needs to hand a Module the host's capabilities. See
// "Capabilities" in DEVELOPMENT.md.

// The names a host hands in, checked before anything compiles.
export function handedCapabilities(
	host: HostCapabilities | undefined,
): Array<string> | undefined {
	if (host === undefined) {
		return undefined
	}

	let names = Object.keys(host).filter(
		(name) => host[name as keyof HostCapabilities] !== undefined,
	)

	refuseUnoffered(names, capabilityNames)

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
export function installHost(
	bridge: RuntimeBridge,
	marshaller: Marshaller,
	host: HostCapabilities,
): void {
	installCapabilities(bridge, host, capabilityNames, (name, given) =>
		marshaller.fromJS(given, capabilityTypeOf(name)!, `host.${name}`),
	)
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

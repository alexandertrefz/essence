import {
	capabilityNames,
	capabilityTypeOf,
	type DeclaredType,
	describeCapabilities,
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
	return Object.entries(describeCapabilities(names, { entryPath })).map(
		([name, of]) => ({ name, of }),
	)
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

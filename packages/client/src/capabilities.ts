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

// The names a host hands in, which the compile checks the graph against. No
// host is the standard one. Any name may be one the graph defines, so a name
// is refused only once the graph is read, by `refuseUnhanded`.
export function handedCapabilities(
	host: HostCapabilities | undefined,
): Array<string> | "standard" {
	if (host === undefined) {
		return "standard"
	}

	return Object.keys(host).filter((name) => host[name] !== undefined)
}

// Each name the host hands in must be the host's own, or one the graph
// defines. A misspelt one would otherwise read as left out.
export function refuseUnhanded(
	host: HostCapabilities | undefined,
	needs: ReadonlyArray<string>,
): void {
	if (host !== undefined) {
		refuseUnoffered(
			handedCapabilities(host) as Array<string>,
			offeredBy(needs),
		)
	}
}

// The host's own names, and those the graph defines.
function offeredBy(needs: ReadonlyArray<string>): Array<string> {
	return [...new Set([...capabilityNames, ...needs])].sort()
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
	needs: ReadonlyArray<string>,
): void {
	installCapabilities(bridge, host, offeredBy(needs), (name, given) =>
		marshaller.fromJS(given, capabilityTypeOf(name)!, `host.${name}`),
	)
}

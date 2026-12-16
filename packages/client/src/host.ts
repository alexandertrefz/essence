import type { HostCapabilities } from "./install-host"

// The capabilities a bundled app hands its Modules. A bundler plugin serves a
// module of its own here, built for the app's build. See "Capabilities" in
// DEVELOPMENT.md.

export type {
	HostCapabilities,
	HostClock,
	HostFileAnswer,
	HostFileFailure,
	HostFiles,
	HostHttp,
	HostHttpAnswer,
	HostHttpFailure,
	HostInstant,
	HostRequest,
	HostResponse,
	HostTerminal,
	HostTimer,
	HostZone,
} from "./install-host"

// Installs the capabilities for every Module of the build, once and for good.
// Outside a plugin's build nothing could install them, so it refuses.
export function installHost(_host: HostCapabilities): void {
	throw new Error(
		"'installHost' from '@essence-lang/client/host' works inside a build of " +
			"the Vite, esbuild or Bun plugin. 'loadModule' takes the capabilities " +
			"as its 'host' option.",
	)
}

import { realpathSync } from "node:fs"
import { copyFile } from "node:fs/promises"
import * as path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import type { RuntimeBridge } from "./bridge"
import type { HostCapabilities } from "./install-host"

// How a bundle gets a host of its own and is handed it before its Modules run.
// It needs no compiler, so `loadPrebuilt` uses it as `loadModule` does. See
// "Capabilities" in DEVELOPMENT.md.

// The name of the hook an embedded bundle calls as it is evaluated. The
// compiler's `HOST_HOOK` emits the call, and a test holds the two together.
export const HOST_HOOK = "essence.installHost"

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

type Install = (bridge: RuntimeBridge) => void

// The hook a bundle calls with its URL and bridge, shared by every copy of
// this package in the process. It holds the installs waiting, by real path.
function waitingInstalls(): Map<string, Install> {
	let global = globalThis as Record<symbol, unknown>
	let key = Symbol.for(HOST_HOOK)
	let hook = global[key] as { waiting: Map<string, Install> } | undefined

	if (hook === undefined) {
		let waiting = new Map<string, Install>()

		hook = Object.assign(
			(url: string, bridge: RuntimeBridge) => {
				let file = realpathSync(fileURLToPath(url))
				let install = waiting.get(file)

				waiting.delete(file)
				install?.(bridge)
			},
			{ waiting },
		)
		global[key] = hook
	}

	return hook.waiting
}

// Imports a bundle, handing `install` its bridge before any Module body runs.
// A bundle evaluated already is not evaluated again, so it calls nothing.
export async function importHanded(
	file: string,
	install: Install | undefined,
): Promise<Record<string, unknown>> {
	let waiting = waitingInstalls()
	let real = realpathSync(file)

	if (install !== undefined) {
		waiting.set(real, install)
	}

	try {
		return (await import(pathToFileURL(file).href)) as Record<
			string,
			unknown
		>
	} finally {
		waiting.delete(real)
	}
}

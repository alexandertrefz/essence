import { createHash, type Hash } from "node:crypto"

import { toolchainKey } from "../cache/index"
import { type OptimiserOptions, optimiserOptionsKey } from "../optimiser/index"

type BundleHashParts = {
	entryPath: string
	// Each Module's path and text, which a parsed graph answers too, so a caller can
	// hash before linking.
	modules: ReadonlyMap<
		string,
		{
			readonly sourceText: string
			// The JavaScript files the Module imports from, by path.
			readonly javascript?: ReadonlyMap<string, string>
		}
	>
	optimisation: OptimiserOptions
	// What the host puts into the bundle beyond the sources. A `transformSources`
	// Function can not be hashed, so the host names it here.
	emitterKey: string
	// Defaulted, so a call site can not forget it. A parameter only so the spec
	// can prove it takes part.
	toolchain?: string
}

// What the bundle was compiled from and by, as a cache key. Modules are sorted
// by path, so the key does not depend on the order a graph lists them in. See
// "Bundle hashes" in DEVELOPMENT.md.
export function hashGraph(parts: BundleHashParts): string {
	let hash = createHash("sha256")

	mix(hash, "essence-embed-3")
	mix(hash, parts.toolchain ?? toolchainKey())
	mix(hash, parts.emitterKey)
	mix(hash, parts.entryPath)
	mix(hash, optimiserOptionsKey(parts.optimisation))

	for (let filePath of [...parts.modules.keys()].sort()) {
		let module = parts.modules.get(filePath)!

		mix(hash, filePath)
		mix(hash, module.sourceText)

		for (let [javascriptPath, text] of [
			...(module.javascript ?? new Map<string, string>()),
		].sort(([left], [right]) => left.localeCompare(right))) {
			mix(hash, javascriptPath)
			mix(hash, text)
		}
	}

	return hash.digest("hex")
}

// Length-prefixed, so no two sequences of parts spell the same bytes.
function mix(hash: Hash, text: string): void {
	hash.update(`${text.length}:${text}`)
}

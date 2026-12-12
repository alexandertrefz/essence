// How the rewriter names the Modules it emits, and the shape it hands them
// over in. The bundler and the embedding plugins resolve these names, so they
// read them here rather than defining them.

// The scheme every emitted Module specifier wears. The specifier is a token
// the bundler claims, not a path, since every Module comes from memory.
// See "How esbuild reads a bundle" in packages/compiler/src/bundler/DEVELOPMENT.md.
export const MODULE_SCHEME = "essence:"

// The synthetic Module that holds the shared standard library prelude. No
// source Module can be spelled like it, since those spellings end in `.es`.
export const PRELUDE_SPECIFIER = `${MODULE_SCHEME}$prelude`

// One Module's specifier, built from the spelling of its path.
export function moduleSpecifier(spelling: string): string {
	return `${MODULE_SCHEME}${spelling}`
}

// A whole bundle's rewritten JavaScript, keyed by the specifier the emitted
// imports name each Module by. `moduleSourcePlugin` serves it from memory.
export type ModuleSources = {
	entry: string
	sources: ReadonlyMap<string, string>
}

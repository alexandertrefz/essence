// The Rewriter turns a simplified Program into JavaScript. This barrel is
// the phase's name; `./rewrite` is the phase itself.
export { DEBUG_SPECIFIER } from "./debugging"
export type { SourceMapOptions } from "./generate"
export {
	BUNDLE_TARGET,
	type EmitTarget,
	emitTargetKey,
	type ModuleInput,
	namespaceMemberName,
	rewriteModules,
	rewriteProgram,
	RUNTIME_PACKAGE,
} from "./rewrite"
export { emittedIdentity, standaloneRewriting } from "./rewriting"
export {
	checkEssenceMethodsAreDeclared,
	type EssenceMember,
	essenceMemberBands,
	type EssenceMemberReferences,
	essenceMethodReferences,
	orderEssenceMembers,
	type PreludeReach,
	type PreludeTables,
	reachableEssenceMethods,
} from "./preludeReach"
export { escapeName } from "./names"
export type { Prelude } from "./prelude"

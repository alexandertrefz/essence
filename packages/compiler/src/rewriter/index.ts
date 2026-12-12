// The Rewriter turns a simplified Program into JavaScript. This barrel is
// the phase's name; `./rewrite` is the phase itself.
export {
	BUNDLE_TARGET,
	checkEssenceMethodsAreDeclared,
	type EmitTarget,
	emitTargetKey,
	emittedIdentity,
	type EssenceMember,
	essenceMemberBands,
	type EssenceMemberReferences,
	essenceMethodReferences,
	type ModuleInput,
	namespaceMemberName,
	orderEssenceMembers,
	type PreludeReach,
	type PreludeTables,
	reachableEssenceMethods,
	rewriteModules,
	rewriteProgram,
	RUNTIME_PACKAGE,
	type SourceMapOptions,
} from "./rewrite"
export { escapeName } from "./names"
export type { Prelude } from "./prelude"

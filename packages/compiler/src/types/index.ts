// The `@essence-lang/compiler/types` subpath, for packages outside the
// Compiler. The Compiler's own stages import the module they need.

export { matchesType } from "./algebra"
export {
	argumentPairingInverse,
	bindNamespaceTarget,
	filterMostSpecificByTarget,
	pairArguments,
	phantomMismatchOf,
	phantomParametersOf,
	type PhantomPositions,
} from "./inference"
export { applyGenericBindings, type GenericBindings } from "./substitution"
export {
	flattenUnionMembers,
	genericNamesMentioned,
	isFunctionRefusedAsValue,
	isMergedLevel,
	isTypeRecord,
	typeContainsError,
	typeContainsRefinement,
	typeContainsUnknown,
} from "./walks"

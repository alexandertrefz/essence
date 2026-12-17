// The `@essence-lang/compiler/types` subpath, for packages outside the
// Compiler. The Compiler's own stages import the module they need.

export {
	applyGenericBindings,
	type GenericBindings,
	matchesType,
} from "./algebra"
export {
	argumentPairingInverse,
	bindNamespaceTarget,
	filterMostSpecificByTarget,
	pairArguments,
	phantomMismatchOf,
	phantomParametersOf,
	type PhantomPositions,
} from "./inference"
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

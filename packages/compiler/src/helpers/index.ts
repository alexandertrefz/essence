// The `@essence-lang/compiler/helpers` subpath, for packages outside the
// Compiler. The Compiler's own stages import the module they need, so a file's
// imports say which concern it depends on.

export {
	computeConformanceMethodMap,
	type ConformanceCheckResult,
	conformanceKey,
	type ConformanceMethodMap,
	derivedEnumerableNamespaceName,
	derivedEquatableNamespaceName,
	derivedPrintableNamespaceName,
	missingRequirements,
	providedBodyFulfils,
	providedMethodProtocol,
	writtenRequirementFulfils,
} from "./conformance"
export {
	caseDefaults,
	openArgumentHoles,
	parameterDefaults,
	recordDefaultMembers,
	recordDefaultNesting,
} from "./defaults"
export {
	choiceIdentity,
	countOf,
	describeArgumentCount,
	describeParameter,
	describeSignature,
	describeType,
	displayChoiceName,
	displayedRefinementArguments,
	displayGenericName,
	displayProtocolName,
	lastRequiredParameterIndex,
	programSpelling,
	requiredParameterCount,
	spellMatcher,
	withArticle,
} from "./describe"
export { mixedRationalSpellings } from "./mixedRational"
export { samePosition, sameStart } from "./positions"
export {
	conformanceParameterName,
	isSynthesizedName,
	overloadIndexOf,
	overloadName,
	parameterInternalName,
	withoutOverloadSuffix,
} from "./names"
export {
	memberExpression,
	stripPosition,
	stripPositionFromArray,
} from "./nodes"
export {
	type PatternBinding,
	patternBindings,
	type PatternStep,
	refutablePatternMembers,
} from "./patterns"
export { bodyDefinitelyReturns } from "./returns"
export { holeHoldsAnEscape } from "./stringHoles"
export { closestMatch, editDistance } from "./suggest"
export {
	actsOnTerminal,
	characterAt,
	codePointName,
	printableText,
	printsAsItself,
	spelledCharacter,
} from "./terminalText"
export {
	answersForBase,
	applyGenericBindings,
	type ArgumentMatchResult,
	type ArgumentMismatchDetail,
	type ArgumentPairing,
	argumentPairingInverse,
	borrowedGenericName,
	buildUnion,
	canonicalPredicateConjuncts,
	closePendingRefinementCopies,
	createFreshenedChoiceInference,
	createFreshenedInference,
	createInferenceContext,
	filterMostSpecificByTarget,
	flattenUnionMembers,
	type GenericBindings,
	type GenericInferenceContext,
	genericNamesMentioned,
	impliedConjunctKeys,
	isFunctionRefusedAsValue,
	isMergedLevel,
	isPartialOf,
	isUnitType,
	type MatchableArgument,
	matchArguments,
	matchesType,
	bindNamespaceTarget,
	matchesTypeWithBindings,
	mentionsUnsolvedTypeParameter,
	mergedRecordType,
	mergeUnionMembers,
	missingRecordMembers,
	namespaceAnswersForBase,
	type NamespaceTarget,
	negatedPredicateConjunct,
	openPendingRefinementCopies,
	pairArguments,
	pendingRefinementCopiesOf,
	phantomMismatchOf,
	phantomParametersOf,
	type PhantomPositions,
	predicateConjunctKey,
	provenConjuncts,
	refinableBaseTag,
	refinementWithTypeArguments,
	resolveUnknownSlots,
	typeContainsError,
	typeContainsRefinement,
	typeContainsUnknown,
	typeMentionsGeneric,
	unfreshenBindings,
	unionMembersKeepingNames,
	withoutRecordNames,
} from "./types"

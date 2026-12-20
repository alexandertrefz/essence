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
	enumerableMethodName,
	enumerableProtocolName,
	missingRequirements,
	printableProtocolName,
	protocolSelfBindings,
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
export { composedIdentity, composedParts } from "./composedIdentity"
export {
	choiceIdentity,
	applyProtocolType,
	composeProtocolTypes,
	countOf,
	describeArgumentCount,
	describeArity,
	describeParameter,
	describeSignature,
	describeType,
	displayChoiceName,
	displayGenericName,
	displayProtocolName,
	lastRequiredParameterIndex,
	type ParameterRange,
	printSignature,
	printSignatureSummary,
	programSpelling,
	requiredParameterCount,
	spellMatcher,
	type ProtocolSpelling,
	spellProtocol,
	withArticle,
} from "./describe"
export { applicationOf } from "./appliedProtocols"
export { mixedRationalSpellings } from "./mixedRational"
export { spellWrittenBound, spellWrittenType } from "./spellWritten"
export { samePosition, sameStart } from "./positions"
export {
	conformanceParameterName,
	isSynthesizedName,
	overloadIndexOf,
	overloadName,
	parameterInternalName,
	withoutOverloadSuffix,
	writtenName,
} from "./names"
export {
	memberExpression,
	stripPosition,
	stripPositionFromArray,
} from "./nodes"
export {
	caseBinderBindings,
	destructuringBindings,
	everyBinding,
	isRefutablePattern,
	listPatternBindings,
	matcherBindings,
	nestedPatterns,
	nestedListPatterns,
	patternsHeldBy,
	type PatternBinding,
	patternBindings,
	type PatternStep,
	refutablePatternMembers,
} from "./patterns"
export {
	itemStep,
	type ListLength,
	listItemType,
	listPatternLength,
	listPatternSteps,
	type ListStep,
	listStepOf,
	listStepType,
	restStep,
	takesEveryList,
} from "./listSteps"
export { heldArguments } from "./lazyParameters"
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

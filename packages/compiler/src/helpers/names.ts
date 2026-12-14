import type { common, parser } from "@essence-lang/interfaces"

// The hidden trailing Parameter a Protocol-bounded Type Parameter adds to an
// emitted Function, which a call inside it forwards as its own witness. The
// Enricher, Simplifier, Validator and native-table generator must agree on it.
// The Lexer reads `_` as a Symbol, so no written Identifier collides with it.
// A bounded associated Type's, as `C.Item`'s, is `C__Item__conformance`, which
// is no Parameter but a read off `C__conformance` (`projectionWitness`).
export function conformanceParameterName(genericName: string): string {
	return `${genericName.replaceAll(".", "__")}__conformance`
}

// The key a witness holds a bounded associated Type's witness under, as
// `$Item`. No Method name holds a `$`.
export function associatedWitnessKey(member: string): string {
	return `$${member}`
}

// For a bounded associated Type's witness name, the witness Parameter it is
// read off and the keys it is read by. Null for a witness Parameter's own.
export function projectionWitness(
	name: string,
): { base: string; keys: Array<string> } | null {
	let parts = name.split("__")

	if (parts.length <= 2 || parts.at(-1) !== "conformance") {
		return null
	}

	return {
		base: conformanceParameterName(parts[0]!),
		keys: parts.slice(1, -1).map(associatedWitnessKey),
	}
}

// The Namespace a bounded Type Parameter's Methods resolve through, shown in a
// report by the Type Parameter's own name, as in `C::holds`.
export function shownConformanceName(
	namespace: common.NamespaceType,
): string | null {
	let target = namespace.targetType

	return target?.type === "GenericUse" &&
		namespace.name === conformanceParameterName(target.name)
		? target.name
		: null
}

// The suffix the Simplifier mangles an Overload's name with. No other module
// spells it, so every reader and writer of an overloaded name comes here.
const OVERLOAD_SUFFIX = "__overload$"
const OVERLOAD_SUFFIX_PATTERN = /__overload\$\d+$/

// The emitted name of the Overload at `index`, counting from zero.
export function overloadName(name: string, index: number): string {
	return `${name}${OVERLOAD_SUFFIX}${index + 1}`
}

// The Overload a mangled name names, counting from zero, or null for a name
// without the suffix, as a Method with one Overload emits.
export function overloadIndexOf(name: string): number | null {
	let suffix = name.indexOf(OVERLOAD_SUFFIX)

	if (suffix === -1) {
		return null
	}

	let index = Number(name.slice(suffix + OVERLOAD_SUFFIX.length))

	return Number.isInteger(index) && index > 0 ? index - 1 : null
}

// The name as written, with any overload suffix taken off.
export function withoutOverloadSuffix(name: string): string {
	return name.replace(OVERLOAD_SUFFIX_PATTERN, "")
}

// A name no source can write, derived from a Position, such as the Constant a
// Pattern or a `require` holds its value in. `_` is a Symbol to the Lexer and
// `$` keeps it apart from `_self`. A Position rather than a counter, so the body
// read twice for return inference mints the same name.
export function synthesizedName(
	kind: string,
	position: common.Position,
): string {
	return `$${kind}_${position.start.line}_${position.start.column}`
}

// Whether `synthesizedName` made the name, whatever its kind. The hover and the
// debug adapter both ask here.
export function isSynthesizedName(name: string): boolean {
	return /^\$[a-z]+_\d+_\d+$/.test(name)
}

// The one name a Parameter's body reads it under, or null where the internal
// name is a Pattern. A caller describing a Parameter falls back to its label.
export function parameterInternalName(
	parameter: parser.ParameterNode,
): parser.IdentifierNode | null {
	return parameter.internalName?.nodeType === "Identifier"
		? parameter.internalName
		: null
}

// A name a Program wrote with a leading `_`, which says it is unused on
// purpose, kept apart from the compiler's own `_self` and `_new`. No Essence
// name starts `$_`, since a `_` ends a word. Applied where a written name
// enters the simplified tree. See "Escaped names" in
// packages/compiler/src/rewriter/DEVELOPMENT.md.
export function writtenName(name: string): string {
	return name.length > 1 && name.startsWith("_") ? `$${name}` : name
}

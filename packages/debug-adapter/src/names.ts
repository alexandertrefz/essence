// Which names of a frame are the author's, and which the compiler's.
// `demangleName` of the compiler reads an emitted name back.

import { isSynthesizedName } from "@essence-lang/compiler/helpers"
import { stdlibMethodPrefix } from "@essence-lang/compiler/rewriter/names"

// The Constant a `require` holds its subject in, as the Enricher names it.
const requireSubjectPrefix = "$assertion_"

// Whether the Lexer reads `text` as one word, such as `ok?`, `new`, `with`
// or `_unused`. It holds no whitespace, Symbol or sigil but a leading `_`,
// and starts with no digit.
const singleWord =
	/^_?[^0-9 \t\r\n\uFEFF"§(){}[\]<>|/@,.:=\-~_#][^ \t\r\n\uFEFF"§(){}[\]<>|/@,.:=\-~_#]*$/

export function isSingleWord(text: string): boolean {
	return singleWord.test(text)
}

// Whether a binding is the compiler's own rather than the author's, which the
// Variables view leaves out of a scope.
export function isCompilerBinding(name: string): boolean {
	return (
		name === "$type" ||
		name === "$helpers" ||
		name === "$_" ||
		// A binding the Enricher named, such as the one a Pattern reads its
		// members off, `$pattern_6_12`. The names the Pattern binds are the
		// author's and stay. A `require` subject stays too, since no other
		// binding holds that value.
		(isSynthesizedName(name) && !name.startsWith(requireSubjectPrefix)) ||
		name.startsWith(stdlibMethodPrefix) ||
		name.endsWith("__conformance")
	)
}

import { runtimeNamespaceNames } from "@essence-lang/runtime"
// How emitted code spells an Essence name. It imports nothing from the
// pipeline, so a host such as the debug adapter loads it without the Rewriter.

import { withoutOverloadSuffix, writtenName } from "../helpers/names"

// The key a set of standard library members holds one member under.
export function stdlibMemberKey(
	namespaceName: string,
	memberName: string,
): string {
	return `${namespaceName} ${memberName}`
}

// The keys of the members `membersOf` picks from each Namespace.
export function stdlibMemberKeys<Namespace extends { name: string }>(
	namespaces: Array<Namespace>,
	membersOf: (namespace: Namespace) => Array<string>,
): Set<string> {
	return new Set(
		namespaces.flatMap((namespace) =>
			membersOf(namespace).map((member) =>
				stdlibMemberKey(namespace.name, member),
			),
		),
	)
}

// The registered symbol a debuggable program keeps its runtime and names under,
// for a debugger that may come at any time.
export const DEBUG_STORE = "essence.debugging"

// What a debuggable Module calls its own names. A hot reload leaves the old copy
// of a Module running, and each copy reads its own.
export const SCOPE_NAME = "$scope"

// The words a strict-mode JavaScript module can not bind. Essence allows
// many of them as names, even its own keywords as a Parameter's internal name.
export const reservedJavaScriptWords = new Set([
	"break",
	"case",
	"catch",
	"class",
	"const",
	"continue",
	"debugger",
	"default",
	"delete",
	"do",
	"else",
	"enum",
	"export",
	"extends",
	"false",
	"finally",
	"for",
	"function",
	"if",
	"import",
	"in",
	"instanceof",
	"new",
	"null",
	"return",
	"super",
	"switch",
	"this",
	"throw",
	"true",
	"try",
	"typeof",
	"var",
	"void",
	"while",
	"with",
	"yield",
	"let",
	"static",
	"implements",
	"interface",
	"package",
	"private",
	"protected",
	"public",
	"await",
	"arguments",
	"eval",
])

// The names emitted code binds or reads for its own use: runtime imports,
// module aliases and globals such as `Object`. A Program may bind them too, so
// `escapeName` mangles the user's. See "Escaped names" in DEVELOPMENT.md.
export const compilerOwnedNames = new Set([
	...runtimeNamespaceNames,
	"$_",
	"$type",
	"$helpers",
	"$host",
	"$local",
	// What hands a debuggable Module's names to the debugger.
	"$debug",
	SCOPE_NAME,
	// The test runtime and the names a `tests` section binds.
	"$testing",
	"$context",
	"$tests",
	// The coverage counter of an instrumented Module.
	"$cover",
	// The `Future` module alias, and the context a completing body runs
	// under, which every `start` and `complete` inside it reads.
	"$future",
	"$ctx",
	"Object",
	// A counted walk past the safe range converts its start with `BigInt`.
	"BigInt",
])

// A JavaScript IdentifierName as the specification spells it, so a name
// JavaScript accepts, accents included, is emitted as it is.
const javaScriptIdentifierName =
	/^[$_\p{ID_Start}][$\u200C\u200D\p{ID_Continue}]*$/u

export function isJavaScriptIdentifierName(name: string): boolean {
	return javaScriptIdentifierName.test(name)
}

// The injective spelling of a name JavaScript can not spell or the compiler
// owns. See "Escaped names" in DEVELOPMENT.md.
export const mangledNamePrefix = "$user_"
const keptMangledCharacter = /^[A-Za-z0-9$]$/

export function mangleName(name: string): string {
	let mangled = mangledNamePrefix

	for (let character of name) {
		mangled += keptMangledCharacter.test(character)
			? character
			: `_${character.codePointAt(0)!.toString(16)}_`
	}

	return mangled
}

// One Essence name as emitted code binds and reads it. Not for member
// positions, which `memberKey` spells. Exported so a host's bindings agree. See
// "Escaped names" in DEVELOPMENT.md.
export function escapeName(name: string): string {
	if (compilerOwnedNames.has(name) || !isJavaScriptIdentifierName(name)) {
		return mangleName(name)
	}

	return reservedJavaScriptWords.has(name) ? `_${name}` : name
}

// An import or export entry's name and the name it binds or publishes, as
// emitted code spells them.
export function entryNames(entry: {
	name: string
	alias: string | null
}): [string, string] {
	return [
		escapeName(writtenName(entry.name)),
		escapeName(writtenName(entry.alias ?? entry.name)),
	]
}

// A standard library Method is `$es_<Namespace>_<member>`. A Protocol's provided
// Method is `$es_<Protocol>__<member>` or `$es_<Protocol>_<n>__<member>`.
export const stdlibMethodPrefix = "$es_"
const providedMethod = /^([^_]+)(?:_\d+)?__(.+)$/

// Mangling keeps `[A-Za-z0-9$]` and writes any other character as `_<hex>_`. No
// Essence identifier holds a `_` past its first character.
function demangleUserName(mangled: string): string {
	return mangled
		.slice(mangledNamePrefix.length)
		.replace(/_([0-9a-f]+)_/g, (_, hex: string) =>
			String.fromCodePoint(Number.parseInt(hex, 16)),
		)
}

// One emitted name as the author spelled it. Each rule mirrors an injective one
// of the Rewriter, so reading it back is exact.
// - A name written with a leading `_` is emitted with a `$` in front, `$_x`.
// - A reserved word is prefixed with `_`, and an overload ends `__overload$N`.
//   The suffix is appended to an escaped name, so it comes off first.
export function demangleName(name: string): string {
	let base = withoutOverloadSuffix(name)

	if (base.startsWith(stdlibMethodPrefix)) {
		let rest = base.slice(stdlibMethodPrefix.length)
		let provided = providedMethod.exec(rest)

		if (provided !== null) {
			return `${provided[1]}.${provided[2]}`
		}

		let separator = rest.indexOf("_")

		if (separator > 0) {
			return `${rest.slice(0, separator)}.${rest.slice(separator + 1)}`
		}

		return rest
	}

	if (base.startsWith(mangledNamePrefix)) {
		return demangleUserName(base)
	}

	if (base.startsWith("$_") && base.length > 2) {
		return base.slice(1)
	}

	// A `_new` in a frame is the user's `new`, while `_self` is the compiler's
	// receiver.
	if (base.startsWith("_") && reservedJavaScriptWords.has(base.slice(1))) {
		return base.slice(1)
	}

	return base
}

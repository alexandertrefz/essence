import { libraryNames } from "@essence-lang/compiler/enricher/builtins"
import type { common } from "@essence-lang/interfaces"

import pages from "./libraryPages.json" with { type: "json" }

// Links from a Hover to the website's reference of the standard library. See
// "Links to the website" in DEVELOPMENT.md.

const LIBRARY = "https://essencelang.org/docs/library"

// Where the website documents each declaration of the library, by its name, as
// `list` or `list#NonEmptyList`. The website's generator writes the file.
const pageOf = new Map<string, string>(Object.entries(pages))

// A Method or a static of a library Namespace. Its heading on the page carries
// its name.
export function libraryMemberLink(
	namespace: common.NamespaceType,
	member: string,
): string | null {
	let library = libraryNamespace(namespace)
	let declared = library?.methods[member] ?? library?.properties[member]

	// A user's Namespace may take a library name. Only the library's own holds
	// the library's own Types.
	if (
		library === null ||
		declared === undefined ||
		declared !== (namespace.methods[member] ?? namespace.properties[member])
	) {
		return null
	}

	let page = pageOf.get(library.name)
	let separator =
		declared.kind === "SimpleMethod" || declared.kind === "OverloadedMethod"
			? "::"
			: "."

	return page === undefined
		? null
		: linkTo(
				`${library.name}${separator}${member}`,
				`${page.split("#")[0]}#${member}`,
			)
}

// A Namespace, or `loop`, the library's one Function outside a Namespace.
export function libraryValueLink(
	name: string,
	type: common.Type,
): string | null {
	if (type.kind !== "Namespace") {
		return libraryNames().members[name] === type
			? linkToDeclaration(name)
			: null
	}

	let library = libraryNamespace(type)

	return library !== null &&
		holdsSame(library.methods, type.methods) &&
		holdsSame(library.properties, type.properties)
		? linkToDeclaration(library.name)
		: null
}

export function libraryProtocolLink(
	protocol: common.ProtocolType | undefined,
): string | null {
	return protocol !== undefined &&
		libraryNames().protocols[protocol.name] === protocol
		? linkToDeclaration(protocol.name)
		: null
}

function libraryNamespace(
	namespace: common.NamespaceType,
): common.NamespaceType | null {
	let type = libraryNames().members[namespace.declaredName ?? namespace.name]

	return type?.kind === "Namespace" ? type : null
}

function holdsSame(
	library: Record<string, unknown>,
	other: Record<string, unknown>,
): boolean {
	let names = Object.keys(library)

	return (
		names.length === Object.keys(other).length &&
		names.every((name) => library[name] === other[name])
	)
}

function linkToDeclaration(name: string): string | null {
	let page = pageOf.get(name)

	return page === undefined ? null : linkTo(name, page)
}

function linkTo(name: string, page: string): string {
	return `[\`${name}\` on essencelang.org](${LIBRARY}/${page})`
}

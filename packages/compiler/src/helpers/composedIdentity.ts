// A bound of several Protocols, `<Item is Printable, is Equatable>`, is one
// composed Protocol. Its identity is its parts' identities, sorted, behind a
// mark no Module path starts with. See "Several bounds" in
// packages/compiler/src/enricher/DEVELOPMENT.md. This imports nothing, so the
// Type algebra can read an identity too.
const COMPOSED_MARK = "&"
const PART_SEPARATOR = "\u001f"

export function composedIdentity(parts: Array<string>): string {
	return COMPOSED_MARK + [...parts].sort().join(PART_SEPARATOR)
}

// A composed Protocol's parts, or `null` for any other identity.
export function composedParts(identity: string): Array<string> | null {
	return identity.startsWith(COMPOSED_MARK)
		? identity.slice(COMPOSED_MARK.length).split(PART_SEPARATOR)
		: null
}

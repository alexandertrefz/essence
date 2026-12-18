import type { common } from "@essence-lang/interfaces"

// Where the site explains each Diagnostic, one heading per code.
const REFERENCE_PAGE = "https://essencelang.org/docs/reference/diagnostics"

// The codes only the experimental test modes report: benchmarks, contracts and
// mutation runs. The site documents none of those modes, so it has no heading
// for them.
const EXPERIMENTAL_PREFIXES = ["benchmark-", "contract-", "mutation-"]

export const experimentalCodes: ReadonlySet<string> =
	new Set<common.DiagnosticCode>([
		"ungeneratable-contract",
		// The typed record literal `Type ~> { … }` is left undocumented while it
		// goes unchecked, so its code is too.
		"record-annotation-not-record",
	])

export function isExperimentalCode(code: string): boolean {
	return (
		experimentalCodes.has(code) ||
		EXPERIMENTAL_PREFIXES.some((prefix) => code.startsWith(prefix))
	)
}

// The section that explains a code, or `null` for one the site leaves out. A
// website spec holds the two together.
export function referencePage(code: common.DiagnosticCode): URL | null {
	return isExperimentalCode(code) ? null : new URL(`#${code}`, REFERENCE_PAGE)
}

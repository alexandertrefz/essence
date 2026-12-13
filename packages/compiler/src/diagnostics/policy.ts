import type { common } from "@essence-lang/interfaces"

// How a project weighs its warnings: each code's level, and whether every
// warning left counts as an Error. An Error is never weighed down. See
// "Warning levels" in packages/compiler/DEVELOPMENT.md.

export const severityLevels = ["off", "warning", "error"] as const

export type SeverityLevel = (typeof severityLevels)[number]

export type DiagnosticPolicy = {
	denyWarnings: boolean
	severity: Partial<Record<common.DiagnosticCode, SeverityLevel>>
}

export const defaultPolicy: DiagnosticPolicy = {
	denyWarnings: false,
	severity: {},
}

// The warnings a source can draw, which a project may weigh. The project
// file's own warnings are about the file holding the levels, so they stay, and
// a bundler warning comes after every source was judged.
export const configurableWarnings: ReadonlyArray<common.DiagnosticCode> = [
	"ambiguous-nesting-level",
	"cyclic-side-effects",
	"define-without-cases",
	"dispatch-overlap",
	"empty-dictionary-overlap",
	"empty-list-overlap",
	"fallback-never-used",
	"misnamed-documentation-parameter",
	"missing-documentation-separator",
	"needless-complete",
	"needless-start",
	"nested-example",
	"redundant-interpolation-to-string",
	"redundant-key-check",
	"similar-tags",
	"type-argument-overlap",
	"undocumented-parameter",
	"unknown-documentation-parameter",
	"unreachable-case",
	"unused-allow",
	"unused-import",
	"unused-name",
	"unused-result",
	"value-comment-outside-tests",
]

// The Diagnostics as the policy weighs them. A warning turned off is left out,
// and one raised says why it now refuses the Program.
export function underPolicy(
	diagnostics: Array<common.Diagnostic>,
	policy: DiagnosticPolicy,
): Array<common.Diagnostic> {
	if (!policy.denyWarnings && Object.keys(policy.severity).length === 0) {
		return diagnostics
	}

	return diagnostics.flatMap((diagnostic) => {
		if (diagnostic.severity !== "warning") {
			return [diagnostic]
		}

		let level = policy.severity[diagnostic.code] ?? "warning"

		if (level === "off") {
			return []
		}

		if (level === "error") {
			return [
				raised(
					diagnostic,
					`essence.json raises '${diagnostic.code}' to an Error.`,
				),
			]
		}

		return policy.denyWarnings
			? [
					raised(
						diagnostic,
						"Warnings are denied, so this one counts as an Error.",
					),
				]
			: [diagnostic]
	})
}

function raised(
	diagnostic: common.Diagnostic,
	note: string,
): common.Diagnostic {
	return {
		...diagnostic,
		severity: "error",
		notes: [...diagnostic.notes, note],
	}
}

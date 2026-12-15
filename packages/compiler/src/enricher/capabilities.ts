import type { enricher, parser } from "@essence-lang/interfaces"

import { primary, reportError, secondary } from "../diagnostics/index"
import { closestMatch } from "../helpers/suggest"
import { suggestionData } from "./spelling"

// `from host { terminal }`: each name is a capability the host hands in, bound
// for the whole Module. See "Capabilities" in DEVELOPMENT.md.

// Each name the host offers, with the Type of the capability it binds.
const capabilityTypes: Record<string, string> = {
	terminal: "Terminal",
}

// The identities of the capability Types, which `storedCapabilities.ts` keeps
// out of values.
export const capabilityTypeNames: ReadonlySet<string> = new Set(
	Object.values(capabilityTypes),
)

// Whether a name is one `from host { … }` can bind.
export function isCapabilityName(name: string): boolean {
	return Object.hasOwn(capabilityTypes, name)
}

export function bindHostImports(
	program: parser.Program,
	scope: enricher.Scope,
): void {
	for (let group of program.imports?.host ?? []) {
		for (let entry of group.entries) {
			bindHostImport(entry.name, scope)
		}
	}
}

function bindHostImport(name: parser.IdentifierNode, scope: enricher.Scope) {
	let typeName = capabilityTypes[name.content]
	let type = typeName === undefined ? null : scope.types[typeName]

	if (type === undefined || type === null) {
		reportUnknownCapability(name)

		return
	}

	if (scope.members[name.content] != null) {
		let first = scope.declarations[name.content] ?? null

		reportError(
			`'${name.content}' is already declared here`,
			name.position,
			{
				code: "duplicate-import",
				labels: [
					primary(
						name.position,
						`this binds '${name.content}' a second time`,
					),
					...(first === null
						? []
						: [secondary(first, "first declared here")]),
				],
				notes: [
					"A host name binds a name in this Module exactly as a declaration does, so two of them can not share one.",
				],
				helps: [`Name '${name.content}' once.`],
			},
		)

		return
	}

	scope.members[name.content] = type
	scope.declarations[name.content] = name.position
	scope.constants.add(name.content)
	scope.hostNames ??= new Set()
	scope.hostNames.add(name.content)
}

function reportUnknownCapability(name: parser.IdentifierNode): void {
	let offered = Object.keys(capabilityTypes)
	let suggestion = closestMatch(name.content, offered)

	reportError(`The host offers no '${name.content}'`, name.position, {
		code: "unknown-capability",
		labels: [primary(name.position, "no capability of this name")],
		notes: [
			`The host offers ${offered.map((each) => `'${each}'`).join(", ")}.`,
		],
		helps: suggestion === null ? [] : [`Did you mean '${suggestion}'?`],
		...suggestionData(suggestion),
	})
}

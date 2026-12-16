import type { common, enricher, parser } from "@essence-lang/interfaces"

import { primary, reportError, secondary } from "../diagnostics/index"
import { closestMatch } from "../helpers/suggest"
import { loadStdlib } from "../stdlib/load"
import { suggestionData } from "./spelling"
import { hostNamespacePrefix } from "./travellingNamespaces"

// `from host { terminal }`: each name is a capability the host hands in, bound
// for the whole Module. See "Capabilities" in DEVELOPMENT.md.

// Each name the host offers, with the Type of the capability it binds and the
// library Module declaring it. A Prelude Type names no Module. A `standard`
// is the export of the Type's runtime module that the host's own is, where
// `Host.ts` holds only a double.
const capabilityTypes: Record<
	string,
	{ type: string; module?: string; standard?: string }
> = {
	clock: { type: "Clock", module: "time" },
	files: { type: "Files", module: "files", standard: "standardFiles" },
	http: { type: "Http", module: "http", standard: "standardHttp" },
	random: { type: "Randomness", module: "randomness" },
	terminal: { type: "Terminal" },
	timer: { type: "Timer", module: "async" },
}

// The names `from host { … }` can bind, sorted, with each one's Type, as an
// editor offers them.
export const capabilityNames: ReadonlyArray<string> =
	Object.keys(capabilityTypes).sort()

export function capabilityTypeName(name: string): string | null {
	return Object.hasOwn(capabilityTypes, name)
		? capabilityTypes[name]!.type
		: null
}

// The runtime module and export of a host name's own capability, where it is
// kept out of `Host.ts`. So a bundle links that module only where a Program
// names the capability.
export function standardCapabilityOf(name: string): [string, string] | null {
	let declared = Object.hasOwn(capabilityTypes, name)
		? capabilityTypes[name]!
		: null

	return declared?.standard === undefined
		? null
		: [declared.type, declared.standard]
}

// The identities of the capability Types, which `storedCapabilities.ts` keeps
// out of values. Only a distinct one is found there, so a Randomness, which a
// seed also builds, may be stored.
export const capabilityTypeNames: ReadonlySet<string> = new Set(
	Object.values(capabilityTypes).map((each) => each.type),
)

// What a host name binds: its capability Type, and the Namespace of a Type a
// library Module declares. Both are read off that Module's exports, so a
// Module need not import the Type to hold the capability and call its Methods.
export function capabilityOf(
	name: string,
	scope: Pick<enricher.Scope, "types"> & { parent?: enricher.Scope | null },
): { type: common.Type; namespace: common.NamespaceType | null } | null {
	let declared = Object.hasOwn(capabilityTypes, name)
		? capabilityTypes[name]!
		: null

	if (declared === null) {
		return null
	}

	// A test's Scope declares no Types of its own, so the walk reaches the
	// Program's.
	if (declared.module === undefined) {
		for (
			let current: typeof scope | null = scope;
			current !== null;
			current = current.parent ?? null
		) {
			let type = current.types[declared.type]

			if (type !== undefined) {
				return { type, namespace: null }
			}
		}

		return null
	}

	let surface = loadStdlib().libraryModules[declared.module]?.surface
	let type = surface?.types[declared.type]
	let namespace = surface?.values[declared.type]

	return type === undefined
		? null
		: {
				type,
				namespace: namespace?.type === "Namespace" ? namespace : null,
			}
}

// A capability's Type read off the library alone, as a JavaScript host
// building one is told it.
export function capabilityTypeOf(name: string): common.Type | null {
	return capabilityOf(name, { types: loadStdlib().types })?.type ?? null
}

// Whether a name is one `from host { … }` can bind.
export function isCapabilityName(name: string): boolean {
	return Object.hasOwn(capabilityTypes, name)
}

// The capability Namespaces a Scope holds under their hidden keys.
export function hostNamespacesOf(
	scope: enricher.Scope,
): Array<common.NamespaceType> {
	return Object.entries(scope.members).flatMap(([key, value]) =>
		key.startsWith(hostNamespacePrefix) && value.type === "Namespace"
			? [value]
			: [],
	)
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
	let capability = capabilityOf(name.content, scope)

	if (capability === null) {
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

	scope.members[name.content] = capability.type
	scope.declarations[name.content] = name.position

	// Listed under a hidden key, and emitted by its own name as a library
	// conformance is. See "Capabilities" in DEVELOPMENT.md.
	if (capability.namespace !== null) {
		scope.members[hostNamespacePrefix + capability.namespace.name] = {
			...capability.namespace,
			libraryConformance: true,
		}
	}
	scope.constants.add(name.content)
	scope.hostNames ??= new Set()
	scope.hostNames.add(name.content)
}

export function reportUnknownCapability(name: parser.IdentifierNode): void {
	let offered = [...capabilityNames]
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

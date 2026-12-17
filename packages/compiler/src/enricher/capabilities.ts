import type { common, enricher, parser } from "@essence-lang/interfaces"

import { type Diagnostics, primary, secondary } from "../diagnostics/index"
import { closestMatch } from "../helpers/suggest"
import { loadStdlib } from "../stdlib/load"
import { type Enrichment } from "./enrichment"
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
	scope: Pick<enricher.Scope, "types" | "hostTypes"> & {
		parent?: enricher.Scope | null
	},
): { type: common.Type; namespace: common.NamespaceType | null } | null {
	let declared = Object.hasOwn(capabilityTypes, name)
		? capabilityTypes[name]!
		: null

	if (declared === null) {
		return definedCapabilityOf(name, scope)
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
				namespace: namespace?.kind === "Namespace" ? namespace : null,
			}
}

// A capability the Module defined, whose Namespace it reaches as it reaches
// any Type's.
function definedCapabilityOf(
	name: string,
	scope: Pick<enricher.Scope, "hostTypes"> & {
		parent?: enricher.Scope | null
	},
): { type: common.Type; namespace: null } | null {
	for (
		let current: typeof scope | null = scope;
		current !== null;
		current = current.parent ?? null
	) {
		let type = current.hostTypes?.[name]

		if (type !== undefined) {
			return { type, namespace: null }
		}
	}

	return null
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
		key.startsWith(hostNamespacePrefix) && value.kind === "Namespace"
			? [value]
			: [],
	)
}

// The host's own capabilities. An entry that writes its Type is bound once the
// Module's declarations are hoisted, by `bindDefinedCapabilities`.
export function bindHostImports(
	program: parser.Program,
	enrichment: Enrichment,
): void {
	for (let group of program.imports?.host ?? []) {
		for (let entry of group.entries) {
			if (entry.type === null) {
				bindHostImport(entry.name, enrichment)
			}
		}
	}
}

// Exported for an entry that wrongly writes a Type for the host's own name,
// which is bound as the host's own all the same.
export function bindHostImport(
	name: parser.IdentifierNode,
	enrichment: Enrichment,
): void {
	let capability = capabilityOf(name.content, enrichment.scope)

	if (capability === null) {
		reportUnknownCapability(name, enrichment.diagnostics)

		return
	}

	bindHostName(name, capability.type, capability.namespace, enrichment)
}

// Binds one host name for the whole Module, unless a name of the Module
// already has it.
export function bindHostName(
	name: parser.IdentifierNode,
	type: common.Type,
	namespace: common.NamespaceType | null,
	enrichment: Enrichment,
): boolean {
	let { scope } = enrichment

	if (scope.members[name.content] != null) {
		let first = scope.declarations[name.content] ?? null

		enrichment.diagnostics.reportError(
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

		return false
	}

	scope.members[name.content] = type
	scope.declarations[name.content] = name.position

	// Listed under a hidden key, and emitted by its own name as a library
	// conformance is. See "Capabilities" in DEVELOPMENT.md.
	if (namespace !== null) {
		scope.members[hostNamespacePrefix + namespace.name] = {
			...namespace,
			libraryConformance: true,
		}
	}
	scope.constants.add(name.content)
	scope.hostNames ??= new Set()
	scope.hostNames.add(name.content)

	return true
}

// `where` says whether the name stands in `from host { … }`, where a Type
// written after it would define the capability.
export function reportUnknownCapability(
	name: parser.IdentifierNode,
	diagnostics: Diagnostics,
	where: "host" | "test" = "host",
): void {
	let offered = [...capabilityNames]
	let suggestion = closestMatch(name.content, offered)

	diagnostics.reportError(
		`The host offers no '${name.content}'`,
		name.position,
		{
			code: "unknown-capability",
			labels: [primary(name.position, "no capability of this name")],
			notes: [
				`The host offers ${offered.map((each) => `'${each}'`).join(", ")}.`,
			],
			helps:
				suggestion === null
					? where === "test"
						? []
						: [
								`A capability the JavaScript host defines writes its Type, as in '${name.content}: KeyValueStore'.`,
							]
					: [`Did you mean '${suggestion}'?`],
			...suggestionData(suggestion),
		},
	)
}

import type { common, parser } from "@essence-lang/interfaces"

import { collectDiagnostics, primary, reportError } from "../diagnostics/index"
import { isCapabilityName } from "../enricher/capabilities"
import type { Module } from "../modules/graph"

// The capabilities a graph performs with, and the host that hands them in. See
// "Capabilities" in DEVELOPMENT.md.

// Every `from host { … }` entry of the Modules naming a capability, by file.
// A `defined` one is a capability the JavaScript host defines, against the
// Type the entry wrote.
function hostEntries(modules: Iterable<Module>): Array<{
	filePath: string
	name: parser.IdentifierNode
	defined: boolean
}> {
	return [...modules].flatMap((module) =>
		(module.program.imports?.host ?? []).flatMap((group) =>
			group.entries
				.filter(
					(entry) =>
						isCapabilityName(entry.name.content) ===
						(entry.type === null),
				)
				.map((entry) => ({
					filePath: module.filePath,
					name: entry.name,
					defined: entry.type !== null,
				})),
		),
	)
}

// The names the Modules bind from the host, sorted.
export function capabilityNeeds(modules: Iterable<Module>): Array<string> {
	return [
		...new Set(hostEntries(modules).map((entry) => entry.name.content)),
	].sort()
}

// The names among `names` a Module defines, rather than the host's own.
export function definedCapabilityNames(
	names: ReadonlyArray<string>,
): Array<string> {
	return names.filter((name) => !isCapabilityName(name))
}

// What a host hands in: the names it gives, or `"standard"` for the standard
// host. That one has all of its own capabilities, and none the JavaScript host
// defines.
export type ProvidedCapabilities = ReadonlyArray<string> | "standard"

// A `missing-capability` at each entry naming what the host left out, by
// file. Absent `provided` checks nothing.
export function missingCapabilities(
	modules: Iterable<Module>,
	provided: ProvidedCapabilities | undefined,
): Map<string, Array<common.Diagnostic>> {
	let missing = new Map<string, Array<common.Diagnostic>>()

	if (provided === undefined) {
		return missing
	}

	for (let { filePath, name, defined } of hostEntries(modules)) {
		if (
			provided === "standard" ? !defined : provided.includes(name.content)
		) {
			continue
		}

		let diagnostics = missing.get(filePath) ?? []

		missing.set(filePath, diagnostics)
		diagnostics.push(
			...collectDiagnostics(() =>
				reportMissingCapability(name, defined, provided),
			).diagnostics,
		)
	}

	return missing
}

function reportMissingCapability(
	name: parser.IdentifierNode,
	defined: boolean,
	provided: ProvidedCapabilities,
): void {
	let handed = provided === "standard" ? [] : [...provided].sort()

	reportError(`The host hands in no '${name.content}'`, name.position, {
		code: "missing-capability",
		labels: [
			primary(
				name.position,
				`this Module performs with '${name.content}'`,
			),
		],
		notes: [
			provided === "standard"
				? `'${name.content}' is a capability the JavaScript host defines, and this host is the standard one.`
				: handed.length === 0
					? "The host hands in no capabilities."
					: `The host hands in ${handed.map((each) => `'${each}'`).join(", ")}.`,
		],
		helps: [
			provided === "standard"
				? `A JavaScript host hands it in, as 'loadModule(entry, { host: { ${name.content} } })' does.`
				: defined
					? `Hand in '${name.content}' with the host.`
					: `Hand in '${name.content}' with the host, or "standard" for the host's own.`,
		],
	})
}

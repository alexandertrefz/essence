import type { common, parser } from "@essence-lang/interfaces"

import {
	collectDiagnosticsInto,
	primary,
	reportError,
} from "../diagnostics/index"
import { isCapabilityName } from "../enricher/capabilities"
import type { Module, ModuleGraph } from "../modules/graph"

// The capabilities a graph performs with, and the host that hands them in. See
// "Capabilities" in DEVELOPMENT.md.

// Every `from host { … }` entry of the Modules naming a capability, by file.
function hostEntries(
	modules: Iterable<Module>,
): Array<{ filePath: string; name: parser.IdentifierNode }> {
	return [...modules].flatMap((module) =>
		(module.program.imports?.host ?? []).flatMap((group) =>
			group.entries
				.filter((entry) => isCapabilityName(entry.name.content))
				.map((entry) => ({
					filePath: module.filePath,
					name: entry.name,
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

// A `missing-capability` at each entry naming what the host left out, by
// file. Absent `provided` stands for the standard host, which has them all.
export function missingCapabilities(
	graph: ModuleGraph,
	provided: ReadonlyArray<string> | undefined,
): Map<string, Array<common.Diagnostic>> {
	let missing = new Map<string, Array<common.Diagnostic>>()

	if (provided === undefined) {
		return missing
	}

	for (let { filePath, name } of hostEntries(graph.modules.values())) {
		if (provided.includes(name.content)) {
			continue
		}

		let diagnostics = missing.get(filePath) ?? []

		missing.set(filePath, diagnostics)
		collectDiagnosticsInto(diagnostics, () =>
			reportMissingCapability(name, provided),
		)
	}

	return missing
}

function reportMissingCapability(
	name: parser.IdentifierNode,
	provided: ReadonlyArray<string>,
): void {
	let handed = [...provided].filter(isCapabilityName).sort()

	reportError(`The host hands in no '${name.content}'`, name.position, {
		code: "missing-capability",
		labels: [
			primary(
				name.position,
				`this Module performs with '${name.content}'`,
			),
		],
		notes: [
			handed.length === 0
				? "The host hands in no capabilities."
				: `The host hands in ${handed.map((each) => `'${each}'`).join(", ")}.`,
		],
		helps: [
			`Hand in '${name.content}' with the host, or "standard" for the host's own.`,
		],
	})
}

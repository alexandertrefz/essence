import type { common } from "@essence-lang/interfaces"

import { escapeName } from "./names"
import { providedMethodExports, providedMethodImports } from "./providedMethods"

// What a Module of a graph imports that no import entry of its own names. It
// is the provided Methods and travelling conformances its emitted code reads,
// grouped by the Module that declares each.
// See "Travelling conformances in a graph" in DEVELOPMENT.md.
export function graphImports(
	names: ReadonlySet<string>,
	module: { filePath: string; program: common.typedSimple.Program },
	homes: ReadonlyMap<string, string>,
): Map<string, Array<string>> {
	let imports = providedMethodImports(names, module.filePath, homes)

	for (let entry of module.program.travelling ?? []) {
		let local = escapeName(entry.name)

		if (names.has(local)) {
			imports.set(entry.modulePath, [
				...(imports.get(entry.modulePath) ?? []),
				local,
			])
		}
	}

	return imports
}

// What each declaring Module exports for `graphImports`, as pairs of its own
// name and the published one. A conformance is published under every name
// another Module imports it by. Each such name holds the declared name, so two
// of a Module's Namespaces never share one.
export function graphExports(
	homes: ReadonlyMap<string, string>,
	modules: Array<{ program: common.typedSimple.Program }>,
	imported: Array<ReadonlyMap<string, Array<string>>>,
): Map<string, Array<[string, string]>> {
	let exported = new Map<string, Array<[string, string]>>()

	for (let [home, names] of providedMethodExports(homes, imported)) {
		exported.set(
			home,
			names.map((name) => [name, name]),
		)
	}

	for (let [index, { program }] of modules.entries()) {
		let names = new Set([...imported[index]!.values()].flat())

		for (let entry of program.travelling ?? []) {
			let local = escapeName(entry.name)
			let pairs = exported.get(entry.modulePath) ?? []

			if (
				names.has(local) &&
				!pairs.some(([, published]) => published === local)
			) {
				exported.set(entry.modulePath, [
					...pairs,
					[escapeName(entry.declaredName), local],
				])
			}
		}
	}

	return exported
}

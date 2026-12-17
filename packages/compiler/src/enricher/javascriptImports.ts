import * as path from "node:path"

import type { common, enricher, parser } from "@essence-lang/interfaces"

import { type Diagnostics, primary, secondary } from "../diagnostics/index"
import {
	javascriptBindingOf,
	javascriptEntriesOf,
} from "../parser/javascriptFunctions"
import { type Enrichment } from "./enrichment"
import { modulePathOf } from "./scope"

// `from javascript "./slug.js" { … }`: each entry is a Function the compiler
// wrote, whose body calls a hidden binding. See "JavaScript imports" in
// DEVELOPMENT.md.

// Bound once the declarations are hoisted, off the Function each entry became,
// so its Types are resolved once. The binding takes every Argument by
// position, since the Function's own signature holds the labels and defaults.
export function bindJavaScriptImports(
	program: parser.Program,
	enrichment: Enrichment,
): void {
	let { scope } = enrichment

	let groups = program.imports?.javascript ?? []

	if (groups.length === 0) {
		return
	}

	refuseRepeatedEntries(groups, enrichment.diagnostics)

	let kept = new Set(javascriptEntriesOf(program))
	let modulePath = modulePathOf(scope)

	scope.javascriptImports = groups.map((group) => ({
		source:
			modulePath === null
				? group.source.path
				: path.resolve(path.dirname(modulePath), group.source.path),
		entries: group.entries.flatMap((entry) => {
			let declared = scope.members[entry.name.content]

			if (!kept.has(entry) || declared?.kind !== "Function") {
				return []
			}

			let binding = javascriptBindingOf(entry.name.content)
			let type: common.FunctionType = {
				kind: "Function",
				generics: [],
				parameterTypes: declared.parameterTypes.map((parameter) => ({
					type: parameter.type,
					name: null,
				})),
				returnType: declared.returnType,
			}

			scope.members[binding] = type
			scope.constants.add(binding)

			return [{ name: entry.name.content, binding, type }]
		}),
	}))
}

// Two entries of one name would be one export bound twice. The first is the
// one that became a Function.
function refuseRepeatedEntries(
	groups: Array<parser.JavaScriptGroupNode>,
	diagnostics: Diagnostics,
): void {
	let first = new Map<string, common.Position>()

	for (let entry of groups.flatMap((group) => group.entries)) {
		let name = entry.name.content
		let earlier = first.get(name)

		if (earlier === undefined) {
			first.set(name, entry.name.position)

			continue
		}

		diagnostics.reportError(
			`'${name}' is already declared here`,
			entry.name.position,
			{
				code: "duplicate-import",
				labels: [
					primary(
						entry.name.position,
						`this binds '${name}' a second time`,
					),
					secondary(earlier, "first declared here"),
				],
				notes: [
					"An entry binds a name in this Module exactly as a declaration does, so two of them can not share one.",
				],
				helps: ["Remove one of the two entries."],
			},
		)
	}
}

// The typed Program's field, left off where the Module imports none.
export function javascriptImportsOf(scope: enricher.Scope): {
	javascriptImports?: Array<common.typed.JavaScriptImport>
} {
	return scope.javascriptImports === undefined
		? {}
		: { javascriptImports: scope.javascriptImports }
}

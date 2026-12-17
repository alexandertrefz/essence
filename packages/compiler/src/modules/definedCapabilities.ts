import type { common } from "@essence-lang/interfaces"

import { Diagnostics, primary } from "../diagnostics/index"
import { printType } from "../printType"
import { matchesType } from "../types/algebra"
import type { LinkedModule } from "./link"

// A capability the JavaScript host defines is one value for the whole graph,
// so every Module defining it must write the same Type. See "Capabilities" in
// packages/compiler/src/enricher/DEVELOPMENT.md.

// Each later definition that disagrees with the first is reported in its own
// Module, at its entry.
export function reportDisagreeingCapabilities(
	modules: Iterable<LinkedModule>,
): void {
	let first = new Map<string, { type: common.Type; fileName: string }>()

	for (let linked of modules) {
		let defined = linked.program.definedCapabilities ?? {}

		for (let [name, type] of Object.entries(defined)) {
			let earlier = first.get(name)

			if (earlier === undefined) {
				first.set(name, {
					type,
					fileName: linked.module.filePath.split("/").pop()!,
				})

				continue
			}

			if (sameType(earlier.type, type)) {
				continue
			}

			let entry = hostEntryNamed(linked, name)

			if (entry !== null) {
				let disagreement = new Diagnostics()

				reportDisagreement(name, entry, type, earlier, disagreement)
				linked.diagnostics.push(...disagreement.reported)
			}
		}
	}
}

function sameType(left: common.Type, right: common.Type): boolean {
	return matchesType(left, right) && matchesType(right, left)
}

function hostEntryNamed(
	linked: LinkedModule,
	name: string,
): common.Position | null {
	for (let group of linked.module.program.imports?.host ?? []) {
		for (let entry of group.entries) {
			if (entry.name.content === name && entry.type !== null) {
				return entry.type.position
			}
		}
	}

	return null
}

function reportDisagreement(
	name: string,
	position: common.Position,
	type: common.Type,
	earlier: { type: common.Type; fileName: string },
	diagnostics: Diagnostics,
): void {
	diagnostics.reportError(
		`'${name}' is defined with another Type in ${earlier.fileName}`,
		position,
		{
			code: "capability-type-mismatch",
			labels: [primary(position, `this is ${printType(type)}`)],
			notes: [
				`${earlier.fileName} defines '${name}' as ${printType(earlier.type)}. The host hands in one '${name}' for every Module.`,
			],
			helps: [
				`Write the same Type in both, or give one of the capabilities another name.`,
			],
		},
	)
}

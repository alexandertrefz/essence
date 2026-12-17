import type { common, enricher, parser } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import { spellType } from "../helpers/describe"
import { bindHostImport, bindHostName, isCapabilityName } from "./capabilities"
import { type Enrichment } from "./enrichment"
import { resolveType } from "./resolvers"
import { spellingIn } from "./spelling"

// `from host { storage: KeyValueStore }`: a capability the JavaScript host
// defines, against a Record Type the Module wrote. See "Capabilities" in
// DEVELOPMENT.md.

// Bound once the Module's declarations are hoisted, so the Type may be one the
// Module declares further down.
export function bindDefinedCapabilities(
	program: parser.Program,
	enrichment: Enrichment,
): void {
	for (let group of program.imports?.host ?? []) {
		for (let entry of group.entries) {
			if (entry.type !== null) {
				bindDefinedCapability(entry.name, entry.type, enrichment)
			}
		}
	}
}

function bindDefinedCapability(
	name: parser.IdentifierNode,
	written: parser.TypeDeclarationNode,
	enrichment: Enrichment,
): void {
	let { scope } = enrichment

	// Each refused entry still binds its name, so its reads report nothing more.
	if (isCapabilityName(name.content)) {
		reportStandardTypeWritten(name, written, enrichment.diagnostics)
		bindHostImport(name, enrichment)

		return
	}

	let type = resolveType(written, enrichment)

	if (!isRecordOfMembers(type)) {
		if (type.kind !== "Unknown") {
			reportNotRecord(name, written, type, enrichment)
		}

		bindHostName(name, type, null, enrichment)

		return
	}

	if (bindHostName(name, type, null, enrichment)) {
		scope.hostTypes ??= {}
		scope.hostTypes[name.content] = type
	}
}

// The typed Program's field, left off where the Module defines none.
export function definedCapabilitiesOf(scope: enricher.Scope): {
	definedCapabilities?: Record<string, common.Type>
} {
	return scope.hostTypes === undefined
		? {}
		: { definedCapabilities: { ...scope.hostTypes } }
}

// A distinct Record, a named one or one written out.
function isRecordOfMembers(type: common.Type): boolean {
	let current = type

	while (current.kind === "Refinement") {
		current = current.base
	}

	return current.kind === "Record"
}

function reportStandardTypeWritten(
	name: parser.IdentifierNode,
	written: parser.TypeDeclarationNode,
	diagnostics: Diagnostics,
): void {
	diagnostics.reportError(
		`The host's own '${name.content}' takes no written Type`,
		written.position,
		{
			code: "capability-type-written",
			labels: [
				primary(written.position, "a Type the host already decides"),
			],
			notes: [
				`'${name.content}' is one of the host's own capabilities, whose Type the language fixes.`,
			],
			helps: [
				`Write '${name.content}' alone, or give a capability of your own another name.`,
			],
		},
	)
}

function reportNotRecord(
	name: parser.IdentifierNode,
	written: parser.TypeDeclarationNode,
	type: common.Type,
	enrichment: Enrichment,
): void {
	enrichment.diagnostics.reportError(
		`The capability '${name.content}' must be a Record`,
		written.position,
		{
			code: "capability-not-record",
			labels: [
				primary(
					written.position,
					`this is ${spellType(type, spellingIn(enrichment.scope))}`,
				),
			],
			notes: [
				"A capability is a Record whose members the JavaScript host fills, most often with Functions.",
			],
			helps: ["Declare a Record Type for it, and write that Type here."],
		},
	)
}

import type { common, enricher, parser } from "@essence-lang/interfaces"

import { primary, reportError } from "../diagnostics/index"
import { spellType } from "../helpers/describe"
import { bindHostImport, bindHostName, isCapabilityName } from "./capabilities"
import { resolveType } from "./resolvers"
import { spellingIn } from "./spelling"

// `from host { storage: KeyValueStore }`: a capability the JavaScript host
// defines, against a Record Type the Module wrote. See "Capabilities" in
// DEVELOPMENT.md.

// Bound once the Module's declarations are hoisted, so the Type may be one the
// Module declares further down.
export function bindDefinedCapabilities(
	program: parser.Program,
	scope: enricher.Scope,
): void {
	for (let group of program.imports?.host ?? []) {
		for (let entry of group.entries) {
			if (entry.type !== null) {
				bindDefinedCapability(entry.name, entry.type, scope)
			}
		}
	}
}

function bindDefinedCapability(
	name: parser.IdentifierNode,
	written: parser.TypeDeclarationNode,
	scope: enricher.Scope,
): void {
	// Each refused entry still binds its name, so its reads report nothing more.
	if (isCapabilityName(name.content)) {
		reportStandardTypeWritten(name, written)
		bindHostImport(name, scope)

		return
	}

	let type = resolveType(written, scope)

	if (!isRecordOfMembers(type)) {
		if (type.kind !== "Unknown") {
			reportNotRecord(name, written, type, scope)
		}

		bindHostName(name, type, null, scope)

		return
	}

	if (bindHostName(name, type, null, scope)) {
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
): void {
	reportError(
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
	scope: enricher.Scope,
): void {
	reportError(
		`The capability '${name.content}' must be a Record`,
		written.position,
		{
			code: "capability-not-record",
			labels: [
				primary(
					written.position,
					`this is ${spellType(type, spellingIn(scope))}`,
				),
			],
			notes: [
				"A capability is a Record whose members the JavaScript host fills, most often with Functions.",
			],
			helps: ["Declare a Record Type for it, and write that Type here."],
		},
	)
}

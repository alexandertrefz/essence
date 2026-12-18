import type { common, parser } from "@essence-lang/interfaces"

import type { Enrichment } from "../enricher/enrichment"
import type { HoistPass } from "../enricher/index"
import {
	findTypeInScope,
	referencedTypeNames,
	resolveType,
} from "../enricher/resolvers"
import { typeContainsError } from "../types/walks"

// The top-level Constant whose name is written at `position`, or null where a
// Pattern or another kind of declaration holds that name.
export function constantStatementAt(
	program: parser.Program,
	position: common.Position,
): parser.ConstantDeclarationStatementNode | null {
	for (let node of program.implementation.nodes) {
		if (
			node.nodeType === "ConstantDeclarationStatement" &&
			node.name.position === position
		) {
			return node
		}
	}

	return null
}

// Reads into `into` the written Type of each Constant it lacks, once the
// annotation resolves in the Module's top-level `scope`. In the `"final"` pass
// one that does not resolve is read as an Error, which its
// Module reports. Answers whether any was read.
// See "Constants across a cycle" in DEVELOPMENT.md.
export function readWrittenConstantTypes(
	statements: Iterable<parser.ConstantDeclarationStatementNode>,
	enrichment: Enrichment,
	into: Map<string, common.Type>,
	pass: HoistPass,
): boolean {
	let read = false

	for (let node of statements) {
		let annotation = node.type

		if (
			annotation === null ||
			node.name.nodeType !== "Identifier" ||
			into.has(node.name.content)
		) {
			continue
		}

		let type = writtenType(annotation, enrichment)

		if (type === "throws" || (type === null && pass === "hoisting")) {
			continue
		}

		into.set(node.name.content, type ?? { kind: "Error" })
		read = true
	}

	return read
}

// The annotation's Type, or null where it resolves with an Error. A name not
// in Scope yet answers null without resolving, since spelling its
// `unknown-type` remedy is costly. A throw leaves the Constant to wait for its
// Statement.
function writtenType(
	annotation: parser.TypeDeclarationNode,
	enrichment: Enrichment,
): common.Type | null | "throws" {
	if (
		referencedTypeNames(annotation).some(
			(name) => findTypeInScope(name.content, enrichment.scope) === null,
		)
	) {
		return null
	}

	try {
		let trial = enrichment.trial()
		let result = resolveType(annotation, trial)

		return trial.diagnostics.containsErrors() || typeContainsError(result)
			? null
			: result
	} catch {
		return "throws"
	}
}

import type { common, enricher } from "@essence-lang/interfaces"

import { declaredCases } from "../helpers/describe"
import { solveConformance } from "./conformanceSolving"
import { type Enrichment } from "./enrichment"
import { providedNamespaceAnswers } from "./providedBodies"
import { knownProtocol } from "./resolvers"

// The provided Methods an exported Namespace offers a JavaScript host, each
// as `Namespace.member(…)` would call it. See "Provided Methods" in
// packages/compiler/src/embed/DEVELOPMENT.md.
export function exposedMethods(
	namespace: common.NamespaceType,
	enrichment: Enrichment,
	position: common.Position,
): Array<common.ExposedMethod> {
	let { scope } = enrichment

	if (namespace.targetType === null) {
		return []
	}

	let exposed: Array<common.ExposedMethod> = []

	for (let name of providedNames(namespace, scope)) {
		let answers = providedNamespaceAnswers(namespace, name, scope)
		let provided = answers.length === 1 ? answers[0]! : null

		if (provided === null || provided.type.kind !== "SimpleMethod") {
			continue
		}

		let self = provided.type.generics.find(
			(generic) => generic.name === "Self",
		)

		if (self?.constraint === undefined || self.constraint === null) {
			continue
		}

		let solved = solveConformance(
			self.defaultType ?? namespace.targetType,
			self.constraint,
			enrichment,
			position,
			namespace.name,
		)

		// A conformance with `where` conditions does not solve here, since its
		// witness takes theirs and the Type Parameters are open.
		if (!solved.ok) {
			continue
		}

		exposed.push({
			name,
			providedBy: provided.providedBy,
			type: {
				...provided.type,
				generics: provided.type.generics.filter(
					(generic) => generic !== self,
				),
			},
			conformance: {
				genericName: "Self",
				protocolName: self.constraint,
				source: solved.source,
			},
		})
	}

	return exposed
}

// The names the Namespace's Protocols provide and it does not declare. A name
// two Protocols provide, neither extending the other, is left out, since a
// call must pick one.
function providedNames(
	namespace: common.NamespaceType,
	scope: enricher.Scope,
): Array<string> {
	let writers = new Map<string, Set<string>>()
	let cases = caseNames(namespace, scope)

	for (let identity of namespace.conformsTo ?? []) {
		let provided = knownProtocol(identity, scope)?.providedMethods ?? {}

		for (let [name, writer] of Object.entries(provided)) {
			if (
				!Object.hasOwn(namespace.methods, name) &&
				!Object.hasOwn(namespace.properties, name) &&
				!cases.has(name)
			) {
				writers.set(name, (writers.get(name) ?? new Set()).add(writer))
			}
		}
	}

	return [...writers]
		.filter(([, written]) => {
			let answering = [...written].filter(
				(writer) =>
					![...written].some(
						(other) =>
							other !== writer &&
							knownProtocol(other, scope)?.conformsTo?.includes(
								writer,
							) === true,
					),
			)

			return answering.length === 1
		})
		.map(([name]) => name)
}

// The Cases of the Choice the Namespace shares its name with, generic or not.
// A host finds each Case's constructor on the Namespace under the Case's name,
// and a declared Case wins over a provided Method.
function caseNames(
	namespace: common.NamespaceType,
	scope: enricher.Scope,
): Set<string> {
	let choice = scope.types[namespace.name]
	let cases =
		choice === undefined ? null : declaredCases(choice, namespace.name)

	return new Set((cases ?? []).map((declared) => declared.name))
}

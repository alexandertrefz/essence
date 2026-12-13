import type { common, parser } from "@essence-lang/interfaces"

import { buildUnion } from "../types/algebra"

// A Boolean Method of a Choice that answers by Case alone is a Case test, such
// as `Optional::hasValue`. A condition calling it proves which Cases the value
// can be. See "Case tests" in DEVELOPMENT.md.

// The Cases a Method answers `true` for. Its whole body must be one Match on
// `@` that names every Case once, each answering a written Boolean, as in
// `<- match @ -> Boolean { case #Value { <- true } case #Empty { <- false } }`.
// Null for any other body.
export function caseTestOf(
	definition: parser.FunctionDefinitionNode,
	targetType: common.Type,
): Array<string> | null {
	let caseNames = choiceCaseNames(targetType)

	if (
		caseNames === null ||
		definition.parameters.length !== 0 ||
		definition.body.length !== 1
	) {
		return null
	}

	let statement = definition.body[0]!

	if (
		statement.nodeType !== "ReturnStatement" ||
		statement.expression.nodeType !== "Match" ||
		statement.expression.value.nodeType !== "Self"
	) {
		return null
	}

	let named = new Set<string>()
	let answeringTrue: Array<string> = []

	for (let handler of statement.expression.handlers) {
		let names = namedCasesOf(handler.matcher)
		let answer = writtenAnswerOf(handler.body)

		if (names === null || handler.guard !== null || answer === null) {
			return null
		}

		for (let name of names) {
			if (named.has(name) || !caseNames.includes(name)) {
				return null
			}

			named.add(name)

			if (answer) {
				answeringTrue.push(name)
			}
		}
	}

	return named.size === caseNames.length ? answeringTrue : null
}

// The Cases a Matcher names, each bare of a binder, as `#Value` or
// `#Red | #Yellow`. Null for any other Matcher.
function namedCasesOf(matcher: parser.MatcherNode): Array<string> | null {
	let alternatives =
		matcher.nodeType === "OrMatcher" ? matcher.alternatives : [matcher]
	let names: Array<string> = []

	for (let alternative of alternatives) {
		if (
			alternative.nodeType !== "CaseMatcher" ||
			alternative.binding !== null
		) {
			return null
		}

		names.push(alternative.caseName.content)
	}

	return names
}

// The one written Boolean a Handler answers, or null.
function writtenAnswerOf(
	body: Array<parser.ImplementationNode>,
): boolean | null {
	let statement = body.length === 1 ? body[0]! : null

	return statement?.nodeType === "ReturnStatement" &&
		statement.expression.nodeType === "BooleanValue"
		? statement.expression.value
		: null
}

// The names of a Choice's Cases, where the Type is wholly the Cases of one
// Choice, or null.
export function choiceCaseNames(type: common.Type): Array<string> | null {
	let cases = choiceCasesOf(type)

	return cases === null ? null : cases.map((member) => member.name)
}

// A Choice, or a Case of one, as its Cases. Null for anything else, a Union
// mixing two Choices among it.
function choiceCasesOf(type: common.Type): Array<common.CaseType> | null {
	if (type.type === "Case") {
		return [type]
	}

	if (type.type !== "Union") {
		return null
	}

	let cases: Array<common.CaseType> = []

	for (let member of type.types) {
		if (
			member.type !== "Case" ||
			(cases.length > 0 && member.choice !== cases[0]!.choice)
		) {
			return null
		}

		cases.push(member)
	}

	return cases.length === 0 ? null : cases
}

// The value's Type narrowed to the Cases named: the one Case, whose payload
// members it then reads, or a Union of several. Null where it narrows nothing
// or to no Case at all, which a contradiction proves.
export function narrowedToCases(
	receiverType: common.Type,
	caseNames: ReadonlySet<string>,
): common.Type | null {
	let cases = choiceCasesOf(receiverType)

	if (cases === null) {
		return null
	}

	let kept = cases.filter((member) => caseNames.has(member.name))

	if (kept.length === 0 || kept.length === cases.length) {
		return null
	}

	return kept.length === 1 ? kept[0]! : buildUnion(kept)
}

import type { common, parser } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import { describeType } from "../helpers/describe"
import { eraseRefinements } from "../helpers/eraseRefinements"
import {
	caseBinderBindings,
	checksValueBelow,
	listPatternBindings,
	patternBindings,
	valuePatternBindings,
} from "../helpers/patterns"
import { closestMatch } from "../helpers/suggest"
import { isOpaque, memberView } from "../types/distinct"
import { flattenUnionMembers, typeContainsError } from "../types/walks"
import { suggestionData } from "./spelling"

// Whether the validator refuses a Match whole, as `match-on-non-union`. Its
// value is no Union and it names no values of an Integer or a String. Nor does
// any Matcher check a value below its top, as `{ light = #Red }` does. The
// validator asks the same of the typed Matchers.
// See "Pattern trees" in packages/compiler/src/validator/DEVELOPMENT.md.
export function isOneShapeMatch(
	node: parser.MatchNode,
	valueType: common.Type,
): boolean {
	let erased = eraseRefinements(valueType)
	let namesValues =
		(erased.kind === "Integer" || erased.kind === "String") &&
		node.handlers.some(({ matcher }) =>
			(matcher.nodeType === "OrMatcher"
				? matcher.alternatives
				: [matcher]
			).some((alternative) => alternative.nodeType === "LiteralMatcher"),
		)

	return (
		valueType.kind !== "Union" &&
		!namesValues &&
		!node.handlers.some((handler) => checksValueBelow(handler.matcher))
	)
}

// Whether a Matcher's bare member names nothing an arm of the value carries,
// as `carried` says. A member written with its Type or its value is a test. It
// is not reported in a Match `isOneShapeMatch` answers, which is refused whole.
export function isUnknownMember(
	member: parser.PatternMemberNode,
	carried: common.Type,
	valueType: common.Type,
	oneShape: boolean,
	// The members the Pattern stands under, none for a Case's payload.
	path: Array<string>,
	diagnostics: Diagnostics,
): boolean {
	// A bare Case resolves against the member's Type, so it needs the member
	// declared as a bare binding does.
	let bare =
		member.kind === "Value"
			? (member.value.nodeType === "OrPattern"
					? member.value.alternatives
					: [member.value]
				).some(
					(value) =>
						value.nodeType === "CaseMatcher" &&
						value.choice === null,
				)
			: member.type === null
	let unknown =
		bare &&
		carried.kind === "Unknown" &&
		valueType.kind !== "Unknown" &&
		!typeContainsError(valueType)

	if (unknown && !oneShape) {
		reportUnknownPatternMember(member.name, valueType, path, diagnostics)
	}

	return unknown
}

// A Pattern naming a member no arm of the value carries, reported as
// `reportUnknownMember` reports it for a Lookup.
function reportUnknownPatternMember(
	name: parser.IdentifierNode,
	valueType: common.Type,
	path: Array<string>,
	diagnostics: Diagnostics,
): void {
	// A typed member is a test only a Record or a Case can pass. Under a
	// one-member Case's payload it reads the Pattern as the one member's value
	// instead, so no Type is offered there.
	let shorthand =
		path.length === 0 &&
		valueType.kind === "Case" &&
		Object.keys(valueType.members).length === 1
	let testable =
		!shorthand &&
		armsOf(valueType).some(
			(arm) => arm.kind === "Record" || arm.kind === "Case",
		)
	let memberNames = [
		...new Set(
			armsOf(valueType).flatMap((arm) =>
				arm.kind === "Record" || arm.kind === "Case"
					? Object.keys(arm.members)
					: [],
			),
		),
	]
	let suggestion = closestMatch(name.content, memberNames)

	diagnostics.reportError(
		`'${describeType(valueType)}' has no member '${name.content}'`,
		name.position,
		{
			code: "unknown-member",
			labels: [primary(name.position, "no such member")],
			notes:
				memberNames.length === 0
					? [`'${describeType(valueType)}' has no members.`]
					: [
							`'${describeType(valueType)}' has ${memberNames
								.map((member) => `'${member}'`)
								.join(", ")}.`,
						],
			helps: [
				...(suggestion === null
					? []
					: [`Did you mean '${suggestion}'?`]),
				...(testable
					? [
							`${suggestion === null ? "Write" : "Or write"} its Type, as in '${name.content}: …', to test for a member the Type leaves out.`,
						]
					: []),
			],
			...suggestionData(suggestion),
		},
	)
}

// A distinct Record's arm is its Record, whose members a Pattern names.
function armsOf(type: common.Type): Array<common.Type> {
	return (type.kind === "Union" ? flattenUnionMembers(type) : [type]).map(
		memberView,
	)
}

// Whether a one-member Case's payload Pattern misspells a payload member, as
// `#Circle({ radus })` does. The member's value carries none of the names, and
// a bare one is in neither, so both readings refuse it. The payload is the
// likelier meaning where the value has no members, or where only the payload
// holds a near miss. See "Matcher Patterns" in DEVELOPMENT.md.
export function misspellsPayloadMember(
	pattern: parser.PatternNode,
	payload: common.CaseType,
	value: common.Type,
): boolean {
	// An opaque value hides its members, so the Pattern reads it and is refused
	// for reaching inside rather than for a misspelling.
	if (armsOf(value).some(isOpaque)) {
		return false
	}

	let members = Object.entries(pattern.members)
	let misspelt = members
		.filter(
			([name, member]) =>
				member.kind === "Type" &&
				member.type === null &&
				!carries(payload, name),
		)
		.map(([name]) => name)

	if (
		misspelt.length === 0 ||
		members.some(([name]) => carries(value, name))
	) {
		return false
	}

	return (
		memberNamesOf(value) === null ||
		misspelt.some(
			(name) =>
				closestMatch(name, memberNamesOf(payload) ?? []) !== null &&
				closestMatch(name, memberNamesOf(value) ?? []) === null,
		)
	)
}

// The members a value's Record and Case arms declare, or null where it has no
// such arm.
function memberNamesOf(type: common.Type): Array<string> | null {
	let arms = armsOf(type).filter(
		(arm) => arm.kind === "Record" || arm.kind === "Case",
	)

	return arms.length === 0
		? null
		: arms.flatMap((arm) =>
				arm.kind === "Record" || arm.kind === "Case"
					? Object.keys(arm.members)
					: [],
			)
}

function carries(type: common.Type, name: string): boolean {
	return armsOf(type).some(
		(arm) =>
			(arm.kind === "Record" || arm.kind === "Case") &&
			Object.hasOwn(arm.members, name),
	)
}

// Each name a Case Matcher binds where its Case is not resolved, as the Error
// Type. The Case was reported, or the value is an Error, so reading one of
// them in the body is no second mistake.
export function unresolvedCaseBindings(binder: parser.CaseBinderNode): Array<{
	name: parser.IdentifierNode
	member: parser.IdentifierNode | null
	path: Array<string>
	stepPositions: Array<common.Position>
	type: common.Type
}> {
	let bindings =
		binder.nodeType === "Pattern"
			? patternBindings(binder)
			: binder.nodeType === "ListPattern"
				? listPatternBindings(binder)
				: binder.nodeType === "Identifier"
					? [{ name: binder, member: null, path: [], steps: [] }]
					: binder.nodeType === "CaseMatcher"
						? caseBinderBindings(binder)
						: binder.nodeType === "OrPattern"
							? valuePatternBindings(binder)
							: []

	return bindings.map((binding) => ({
		name: binding.name,
		member: binding.member,
		path: binding.path,
		stepPositions: binding.steps.map((step) => step.name.position),
		type: { kind: "Error" },
	}))
}

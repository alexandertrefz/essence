import type { common } from "@essence-lang/interfaces"

import { type Diagnostics, primary, secondary } from "../diagnostics/index"
import {
	describeType,
	type Spelling,
	spellChoiceName,
	spellMatcher,
	spellType,
	withArticle,
} from "../helpers/describe"
import { flattenUnionMembers } from "../types/walks"
import {
	acceptsAllAtRuntime,
	type ApplicationCrossing,
	crossingApplication,
	type DispatchSite,
	ITEM_STEPS,
	type NestedCrossing,
	nestedCrossing,
} from "./runtimeOverlap"

type MatchHandler = common.typed.MatchNode["handlers"][number]

// A Handler and the Type its Matcher tests at runtime.
export type TestedHandler = { handler: MatchHandler; matcher: common.Type }

// A Case of one application that a Case of another application takes, every
// value of it or only some. Only a member the later Case takes as written is
// one it misses. One Diagnostic per Handler, whose Help names every Case the
// earlier one takes. See "Runtime overlap" in DEVELOPMENT.md.
export function reportApplicationOverlap(
	{ handler, matcher }: TestedHandler,
	{ handler: earlierHandler, matcher: earlierMatcher }: TestedHandler,
	reaching: Array<common.Type>,
	memberTypes: Array<common.Type>,
	spell: Spelling,
	diagnostics: Diagnostics,
): Array<common.Type> {
	let crossings = reaching.flatMap((memberType) =>
		crossingApplication(matcher, memberType) === null
			? (crossingApplication(earlierMatcher, memberType) ?? [])
			: [],
	)
	// A Case that crosses whole names the overlap best.
	let first =
		crossings.find((crossing) =>
			acceptsAllAtRuntime(crossing.matcher, crossing.member),
		) ?? crossings[0]

	if (first === undefined) {
		return []
	}

	let member = spellType(first.member, spell)
	let whole = acceptsAllAtRuntime(first.matcher, first.member)
	let matchers = spelledMatchers(crossings, memberTypes, spell)

	diagnostics.reportWarning(
		whole
			? `This Case never sees ${member}`
			: `This Case never sees some ${member} values`,
		handler.matcherPosition,
		{
			code: "type-argument-overlap",
			labels: [
				primary(
					handler.matcherPosition,
					whole
						? `${member} fits the Case above too`
						: `some ${member} values fit the Case above too`,
				),
				secondary(
					earlierHandler.matcherPosition,
					"this Case runs first",
				),
			],
			notes: [
				"Cases are tried in order, and the first one that fits wins.",
				crossingNote(first, whole, spell),
			],
			// A Case Matcher takes every application of its Case, so the
			// crossing values meet a Case that is right for all of them.
			helps: [
				matchers === null
					? oneApplicationHelp(first, "matched value", spell)
					: `Write ${quoted(matchers)} above the Case that runs first, so one Case answers for ${matchers.length === 1 ? "it" : "each"} in every application.`,
			],
		},
	)

	return crossings.map((crossing) => crossing.member)
}

// The same overlap between two branches of a dispatched Method. Only some
// values cross, since a branch that takes every value of another is
// `erased-case-conflict`. A crossing inside a member leaves no Case for a
// Match to write, so its Help asks for one application.
export function reportDispatchApplicationOverlap(
	node: common.typed.MethodInvocationNode,
	site: DispatchSite,
	branches: { earlier: common.Type; later: common.Type },
	{ path, crossings }: NestedCrossing,
	memberTypes: Array<common.Type>,
	spell: Spelling,
	diagnostics: Diagnostics,
): void {
	let [crossing] = crossings
	let member = spellType(branches.later, spell)
	let matchers =
		path.length === 0
			? spelledMatchers(crossings, memberTypes, spell)
			: null

	diagnostics.reportWarning(
		`The branch for ${member} never sees some of its values`,
		node.member.position,
		{
			code: "type-argument-overlap",
			labels: [
				primary(
					node.member.position,
					`some ${member} values fit ${spellType(branches.earlier, spell)} too, and that branch is tried first`,
				),
				secondary(
					site.position,
					`this is ${withArticle(describeType(site.type))}`,
				),
			],
			notes: [
				`A branch is picked by the ${site.noun}'s Type at runtime, and the first one that fits wins.`,
				crossingNote(crossing, false, spell),
			],
			helps: [
				matchers === null
					? oneApplicationHelp(crossing, site.noun, spell)
					: `Match the ${site.noun}: write ${quoted(matchers)} first, then a Case for each application that calls the Method.`,
			],
		},
	)
}

// The same crossing at a member of a Record or a Case. No Matcher can name a
// Case there, so the Help binds the member in one Case and matches it there.
export function reportNestedApplicationOverlap(
	{ handler, matcher }: TestedHandler,
	{ handler: earlierHandler, matcher: earlierMatcher }: TestedHandler,
	reaching: Array<common.Type>,
	memberTypes: Array<common.Type>,
	spell: Spelling,
	diagnostics: Diagnostics,
): Array<common.Type> {
	for (let memberType of reaching) {
		let nested = nestedCrossing(earlierMatcher, matcher, memberType)

		if (nested === null) {
			continue
		}

		let { path, crossings } = nested
		let first =
			crossings.find((crossing) =>
				acceptsAllAtRuntime(crossing.matcher, crossing.member),
			) ?? crossings[0]
		// A container holding only crossing Cases crosses with them, and no
		// Case can be written for it, so its Type has to change.
		let container = containerAlong(path)
		let values =
			container === null
				? `${spellType(memberType, spell)} values whose ${path.join(".")} is ${spellType(first.member, spell)}`
				: `some ${spellType(memberType, spell)} values`

		diagnostics.reportWarning(
			`This Case never sees ${values}`,
			handler.matcherPosition,
			{
				code: "type-argument-overlap",
				labels: [
					primary(
						handler.matcherPosition,
						`${values} fit the Case above too`,
					),
					secondary(
						earlierHandler.matcherPosition,
						"this Case runs first",
					),
				],
				notes: [
					"Cases are tried in order, and the first one that fits wins.",
					crossingNote(
						first,
						acceptsAllAtRuntime(first.matcher, first.member),
						spell,
					),
					...(container === null
						? []
						: [
								`A ${container} is placed by the ${container === "List" ? "items" : "entries"} it holds, so one holding only such Cases fits both Cases.`,
							]),
				],
				helps: [
					container === null
						? bindingHelp(
								memberType,
								path,
								crossings,
								memberTypes,
								spell,
							)
						: oneApplicationHelp(first, "matched value", spell),
				],
			},
		)

		return [memberType]
	}

	return []
}

// The first container a crossing path passes through the items of, or null.
function containerAlong(path: Array<string>): "List" | "Dictionary" | null {
	let step = path.find((name) => ITEM_STEPS.includes(name))

	if (step === undefined) {
		return null
	}

	return step === "[item]" ? "List" : "Dictionary"
}

// One Case binding the member the crossing is at, through `as` Patterns down
// a path of Records, whose Match answers for the crossing Cases first. A path
// through anything else binds its first step, whose Match reports again.
function bindingHelp(
	memberType: common.Type,
	path: Array<string>,
	crossings: Array<ApplicationCrossing>,
	memberTypes: Array<common.Type>,
	spell: Spelling,
): string {
	let held = typesAlong(memberType, path)
	let bound = held === null ? path.slice(0, 1) : path
	let inner = bound.reduceRight(
		(pattern, step) =>
			pattern === "" ? step : `${step} as { ${pattern} }`,
		"",
	)
	let owner =
		memberType.kind === "Case"
			? spellMatcher(memberType, spell, memberTypes)
			: null
	let pattern =
		memberType.kind === "Case"
			? owner === null
				? null
				: `${owner}({ ${inner} })`
			: `{ ${inner} }`
	let step = bound[bound.length - 1]

	if (pattern === null) {
		return `Bind '${step}' in one Case in place of these Cases, and match it there.`
	}

	let binding = `Bind '${step}' in one 'case ${pattern}' in place of these Cases`
	let matchers =
		held === null ? null : spelledMatchers(crossings, held, spell)

	return matchers === null
		? `${binding}, and match it there.`
		: `${binding}, and match it there with ${quoted(matchers)} first.`
}

// The Types the member at the end of `path` can hold, where every step before
// the last goes into a Record, or null.
function typesAlong(
	memberType: common.Type,
	path: Array<string>,
): Array<common.Type> | null {
	let [step, ...rest] = path
	let held =
		(memberType.kind === "Record" || memberType.kind === "Case") &&
		step !== undefined &&
		Object.hasOwn(memberType.members, step)
			? memberType.members[step]
			: null

	if (held === null) {
		return null
	}

	let arms = held.kind === "Union" ? flattenUnionMembers(held) : [held]

	if (rest.length === 0) {
		return arms
	}

	let records = arms.filter((arm) => arm.kind === "Record")

	if (records.length !== arms.length) {
		return null
	}

	let deeper = records.map((record) => typesAlong(record, rest))

	return deeper.every((types) => types !== null)
		? deeper.flatMap((types) => types ?? [])
		: null
}

function crossingNote(
	crossing: ApplicationCrossing,
	whole: boolean,
	spell: Spelling,
): string {
	return `Type Arguments do not survive to runtime, so ${spellType(crossing.member, spell)} is told from ${spellType(crossing.matcher, spell)} by its payload alone, and ${whole ? "its payload holds nothing that tells them apart" : "some payloads hold nothing that tells them apart"}.`
}

// The Case Matchers for the crossing Cases, one for every application, or
// null where the reader can write one of them no Matcher.
function spelledMatchers(
	crossings: Array<ApplicationCrossing>,
	memberTypes: Array<common.Type>,
	spell: Spelling,
): Array<string> | null {
	let spelled: Array<string> = []

	for (let crossing of crossings) {
		let matcher = spellMatcher(crossing.member, spell, memberTypes)

		if (matcher === null) {
			return null
		}

		if (!spelled.includes(matcher)) {
			spelled.push(matcher)
		}
	}

	return spelled
}

function quoted(matchers: Array<string>): string {
	let cases = matchers.map((matcher) => `'case ${matcher}'`)

	return cases.length === 1
		? cases[0]
		: `${cases.slice(0, -1).join(", ")} and ${cases[cases.length - 1]}`
}

function oneApplicationHelp(
	crossing: ApplicationCrossing,
	what: string,
	spell: Spelling,
): string {
	return `Write the ${what}'s Type as one application of '${spellChoiceName(crossing.member, spell)}'.`
}

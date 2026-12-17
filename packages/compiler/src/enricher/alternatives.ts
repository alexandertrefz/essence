import type { common } from "@essence-lang/interfaces"

import { type Diagnostics, primary, secondary } from "../diagnostics/index"
import { describeType, withArticle } from "../helpers/describe"
import { matchesType } from "../types/algebra"
import { typeContainsError } from "../types/walks"
import type { MatcherBinding } from "./caseValues"
import type { ResolvedAlternative } from "./matchers"

// The names a Handler's alternatives bind, read by its Guard and its body.
// See "Alternatives" in DEVELOPMENT.md.

// Every name some alternative binds, each as the first alternative binding it
// binds it. Every alternative binds the same names at the same Types, and one
// that does not is reported. A name some alternative lacks is a hole, so a
// body reading it is not told again.
export function joinAlternativeBindings(
	alternatives: Array<ResolvedAlternative>,
	diagnostics: Diagnostics,
): Array<MatcherBinding> {
	let joined = new Map<string, MatcherBinding>()

	for (let alternative of alternatives) {
		for (let binding of alternative.bindings) {
			let earlier = joined.get(binding.name.content)

			if (earlier === undefined) {
				joined.set(binding.name.content, binding)
			} else if (!sameType(earlier.type, binding.type)) {
				reportOtherType(binding, earlier, diagnostics)
			}
		}
	}

	for (let alternative of alternatives) {
		for (let [name, binding] of joined) {
			if (
				!alternative.bindings.some((own) => own.name.content === name)
			) {
				reportMissingName(alternative, binding, diagnostics)
				joined.set(name, { ...binding, type: { kind: "Error" } })
			}
		}
	}

	return [...joined.values()]
}

// Whether every alternative reads each name off the same path, so one Guard,
// read off those paths, serves them all.
export function readsAlike(alternatives: Array<ResolvedAlternative>): boolean {
	return readApart(alternatives).length === 0
}

// Each binding a later alternative reads off another path than the first
// alternative reads that name off, with the first's binding.
function readApart(
	alternatives: Array<ResolvedAlternative>,
): Array<{ binding: MatcherBinding; first: MatcherBinding }> {
	let [first, ...rest] = alternatives

	return rest.flatMap((alternative) =>
		alternative.bindings.flatMap((binding) => {
			let own = first!.bindings.find(
				(candidate) => candidate.name.content === binding.name.content,
			)

			return own === undefined ||
				(own.path.length === binding.path.length &&
					own.path.every(
						(step, index) => step === binding.path[index],
					))
				? []
				: [{ binding, first: own }]
		}),
	)
}

// A `require` binds its names for the rest of the test, so it has no arm to
// read each alternative's paths in.
export function refuseReadsApart(
	alternatives: Array<ResolvedAlternative>,
	diagnostics: Diagnostics,
): void {
	for (let { binding, first } of readApart(alternatives)) {
		let name = binding.name.content

		diagnostics.reportError(
			`'${name}' stands elsewhere in this alternative`,
			binding.name.position,
			{
				code: "alternative-binding-mismatch",
				labels: [
					primary(
						binding.name.position,
						`this reads '${binding.path.join(".") || "@"}'`,
					),
					secondary(
						first.name.position,
						`this reads '${first.path.join(".") || "@"}'`,
					),
				],
				notes: [
					"A 'require' binds its names for the rest of the test, each read off one place in the value, whichever alternative matched.",
				],
				helps: [
					"Take the value apart with a 'match' instead, whose arm reads each alternative's own places.",
				],
			},
		)
	}
}

function sameType(left: common.Type, right: common.Type): boolean {
	return (
		typeContainsError(left) ||
		typeContainsError(right) ||
		(matchesType(left, right) && matchesType(right, left))
	)
}

const readWhicheverMatched =
	"The arm's Guard and body read a name whichever alternative matched, so every alternative binds it, at one Type."

function reportMissingName(
	alternative: ResolvedAlternative,
	binding: MatcherBinding,
	diagnostics: Diagnostics,
): void {
	let name = binding.name.content

	diagnostics.reportError(
		`This alternative does not bind '${name}'`,
		alternative.position,
		{
			code: "alternative-binding-mismatch",
			labels: [
				primary(alternative.position, `this binds no '${name}'`),
				secondary(binding.name.position, `'${name}' is bound here`),
			],
			notes: [readWhicheverMatched],
			helps: [
				`Bind '${name}' in this alternative too, or in none of them.`,
			],
		},
	)
}

function reportOtherType(
	binding: MatcherBinding,
	earlier: MatcherBinding,
	diagnostics: Diagnostics,
): void {
	let name = binding.name.content

	diagnostics.reportError(
		`'${name}' has another Type in this alternative`,
		binding.name.position,
		{
			code: "alternative-binding-mismatch",
			labels: [
				primary(
					binding.name.position,
					`this is ${withArticle(describeType(binding.type))}`,
				),
				secondary(
					earlier.name.position,
					`this is ${withArticle(describeType(earlier.type))}`,
				),
			],
			notes: [readWhicheverMatched],
			helps: [
				`Give '${name}' one Type in every alternative, or write the alternatives as Cases of their own.`,
			],
		},
	)
}

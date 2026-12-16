// Unions across the boundary. Going in, the first arm in declaration order that
// admits the value takes it. Coming out, the value's tag finds its arm. See
// "Reading a Union" in packages/runtime/src/boundary/DEVELOPMENT.md.

import { bareCaseCollision } from "../bareCases"
import type { Kind } from "../core"
import type { Descriptor, EssenceValue } from "../descriptor"
import { EssenceMarshalError } from "../errors"
import { unfolded } from "../recursion"
import {
	type Inbound,
	type Outbound,
	type Path,
	type Plain,
	plainRules,
	type Step,
	type Walk,
	walker,
} from "../rules"
import {
	admitsAbsence,
	ambiguousBareCase,
	nestedOptional,
	optionalItemOf,
	reachedInside,
} from "../shapes"

type UnionDescriptor = Extract<Descriptor, { kind: "union" }>

type UnionPlan = {
	shown: string
	rules: Array<Inbound>
	families: Array<Set<string> | null>
	named: Map<string, string> | null
	tagged: Map<string, number> | null
}

export const unionKind: Kind = {
	name: "union",
	install(core) {
		let { typeKey, compileIn, compileOut, mismatch, settledJS, walkJS } =
			core
		let makeCase = core.bridge.case

		function* walkUnion(
			value: unknown,
			at: Path | null,
			step: Step,
			plan: UnionPlan,
		): Walk<EssenceValue> {
			let { rules, families, named, tagged } = plan
			let family = familyOf(value)

			if (named !== null && family === "string") {
				let tag = named.get(value as string)

				if (tag !== undefined) {
					return makeCase(tag)
				}
			}

			if (tagged !== null && family === "object") {
				let spelled = (value as Record<string, unknown>).$case

				if (typeof spelled === "string") {
					let position = tagged.get(spelled)

					if (position !== undefined) {
						let read = rules[position]!

						return (
							read.walks === true
								? yield read(value, at, step)
								: read(value, at, step)
						) as EssenceValue
					}
				}
			}

			let refused: Array<EssenceMarshalError> | null = null

			for (let position = 0; position < rules.length; position++) {
				let admits = families[position]!

				if (admits !== null && !admits.has(family)) {
					continue
				}

				let read = rules[position]!

				try {
					return (
						read.walks === true
							? yield read(value, at, step)
							: read(value, at, step)
					) as EssenceValue
				} catch (thrown) {
					if (!(thrown instanceof EssenceMarshalError)) {
						throw thrown
					}

					refused ??= []
					refused.push(thrown)
				}
			}

			if (refused !== null) {
				let reached = refused.filter((failure) =>
					reachedInside(failure, at, step),
				)

				if (reached.length === 1) {
					throw reached[0]
				}
			}

			throw mismatch(value, plan.shown, at, step)
		}

		// The reader of the Case the value's tag names, or `undefined`.
		function armOf(
			arms: Map<string, Outbound>,
			value: unknown,
		): Outbound | undefined {
			if (typeof value !== "object" || value === null) {
				return undefined
			}

			let tag = (value as Record<symbol, unknown>)[typeKey]

			return typeof tag === "string" ? arms.get(tag) : undefined
		}

		// Every Case a Union offers, by tag, in the order `caseFor` reads them, so
		// the first under a tag is the arm `walkJS` would find. `Optional`'s Cases are
		// left to `walkJS`, which spells them by absence.
		function collectCases(
			descriptor: Descriptor,
			found: Map<string, Outbound>,
		): void {
			descriptor = unfolded(descriptor)

			switch (descriptor.kind) {
				case "case":
					if (!descriptor.optional && !found.has(descriptor.tag)) {
						found.set(descriptor.tag, compileOut(descriptor))
					}

					break
				case "union":
					for (let arm of descriptor.arms) {
						collectCases(arm, found)
					}

					break
				default:
					break
			}
		}

		// The walk a value directs, settled at once, for a plain reader that met an

		return {
			in(described) {
				let expected = described as UnionDescriptor
				let shown = expected.shown

				// Two shapes are refused before any arm is compiled. See
				// "Reading a Union" in
				// packages/runtime/src/boundary/DEVELOPMENT.md.
				let item = optionalItemOf(expected)

				if (item !== null && admitsAbsence(item)) {
					return (_value, at, step) => {
						throw nestedOptional(at, step)
					}
				}

				let collision = bareCaseCollision(expected)

				if (collision !== null) {
					return (_value, at, step) => {
						throw ambiguousBareCase(shown, collision, at, step)
					}
				}

				let rules = expected.arms.map((arm) => compileIn(arm))
				let count = rules.length
				// The kinds each arm could take, a table for bare Cases and a
				// table for `$case` tags. None of them changes an answer. See
				// "Reading a Union" in
				// packages/runtime/src/boundary/DEVELOPMENT.md.
				let families = expected.arms.map((arm) => familiesOf(arm))

				let named = bareCaseTable(expected)

				let tagged = caseArmTable(expected)
				let arms = plainRules(rules)

				if (arms === null) {
					let union: UnionPlan = {
						shown,
						rules,
						families,
						named,
						tagged,
					}

					return walker((value, at, step) =>
						walkUnion(value, at, step, union),
					)
				}

				// The first arm in declaration order that admits the value
				// takes it.
				return (value, at, step) => {
					let family = familyOf(value)

					if (named !== null && family === "string") {
						let tag = named.get(value as string)

						if (tag !== undefined) {
							return makeCase(tag)
						}
					}

					if (tagged !== null && family === "object") {
						let spelled = (value as Record<string, unknown>).$case

						if (typeof spelled === "string") {
							let position = tagged.get(spelled)

							if (position !== undefined) {
								return arms[position]!(value, at, step)
							}
						}
					}

					// Built on the first refusal, so the usual success allocates
					// nothing.
					let refused: Array<EssenceMarshalError> | null = null

					for (let position = 0; position < count; position++) {
						let admits = families[position]!

						if (admits !== null && !admits.has(family)) {
							continue
						}

						try {
							return arms[position]!(value, at, step)
						} catch (thrown) {
							if (!(thrown instanceof EssenceMarshalError)) {
								throw thrown
							}

							if (refused === null) {
								refused = []
							}

							refused.push(thrown)
						}
					}

					if (refused !== null) {
						let reached = refused.filter((failure) =>
							reachedInside(failure, at, step),
						)

						if (reached.length === 1) {
							throw reached[0]
						}
					}

					throw mismatch(value, shown, at, step)
				}
			},
			out(described) {
				let expected = described as UnionDescriptor

				// Refused as the way in refuses it, so a host is never handed a
				// value it could not hand back.
				let collision = bareCaseCollision(expected)

				if (collision !== null) {
					return (_value, at, step) => {
						throw ambiguousBareCase(
							expected.shown,
							collision,
							at,
							step,
						)
					}
				}

				// One reader per Case the Union offers, by tag. Every other arm
				// goes through `walkJS`.
				let arms = new Map<string, Outbound>()

				collectCases(expected, arms)

				// Any arm that walks, a Case or not, puts its levels on this walk.
				if (
					expected.arms.some((arm) => compileOut(arm).walks === true)
				) {
					return walker(function* (value, at, step): Walk<unknown> {
						let arm = armOf(arms, value)

						if (arm === undefined) {
							return yield* walkJS(value, at, step, expected)
						}

						return arm.walks === true
							? yield arm(value, at, step)
							: arm(value, at, step)
					})
				}

				return (value, at, step) => {
					let arm = armOf(arms, value) as Plain<unknown> | undefined

					return arm === undefined
						? settledJS(value, at, step, expected)
						: arm(value, at, step)
				}
			},
		}
	},
}

// The `typeof` kinds a reader might take, or `null` where it must be tried. A
// bare Case names `object` too, so its arm refuses a `$case` object in its own
// words.
// A value's kind for `familiesOf`: its `typeof`, with an Array, a `Map` and
// `null` set apart from other objects.
function familyOf(value: unknown): string {
	if (value === null) {
		return "null"
	}

	if (Array.isArray(value)) {
		return "array"
	}

	return value instanceof Map ? "map" : typeof value
}

function familiesOf(descriptor: Descriptor): Set<string> | null {
	switch (descriptor.kind) {
		case "integer":
			return new Set(["bigint", "number"])
		case "rational":
			return new Set(["bigint", "number", "object"])
		case "string":
			return new Set(["string"])
		case "boolean":
			return new Set(["boolean"])
		case "list":
			return new Set(["array"])
		// A Dictionary spelled as an object is tried, for its own refusal.
		case "dictionary":
			return new Set(["map", "object"])
		case "record":
			return new Set(["object"])
		case "case":
			return descriptor.optional
				? null
				: descriptor.unitChoice
					? new Set(["string", "object"])
					: new Set(["object"])
		case "optional": {
			let inner = familiesOf(descriptor.of)

			if (inner === null) {
				return null
			}

			return new Set([...inner, "undefined", "null"])
		}
		case "union": {
			let found = new Set<string>()

			for (let arm of descriptor.arms) {
				let inner = familiesOf(arm)

				if (inner === null) {
					return null
				}

				for (let family of inner) {
					found.add(family)
				}
			}

			return found
		}
		case "function":
			return new Set(["function"])
		case "recursive":
			return familiesOf(unfolded(descriptor))
		// These take no value, but are tried, so their own refusal is reported.
		// A `back` is tried too, since its body can hold it again.
		case "future":
		case "started":
		case "refused":
		case "back":
			return null
	}
}

// Both spellings of every Case of a Union of bare Cases, by tag, through nested
// Unions. `null` where the Union holds anything else.
function bareCaseTable(descriptor: Descriptor): Map<string, string> | null {
	let table = new Map<string, string>()

	return collectBareCaseTable(descriptor, table) ? table : null
}

function collectBareCaseTable(
	descriptor: Descriptor,
	table: Map<string, string>,
): boolean {
	descriptor = unfolded(descriptor)

	switch (descriptor.kind) {
		case "case":
			if (!descriptor.unitChoice) {
				return false
			}

			table.set(descriptor.name, descriptor.tag)
			table.set(`${descriptor.choice}#${descriptor.name}`, descriptor.tag)

			return true
		case "union":
			return descriptor.arms.every((arm) =>
				collectBareCaseTable(arm, table),
			)
		default:
			return false
	}
}

// The arm each `$case` spelling names in a Union of Cases alone, or `null`. Any
// other arm might take a `$case` object before the tag's arm does. A tag written
// twice keeps its first arm, as the search would.
function caseArmTable(descriptor: {
	arms: Array<Descriptor>
}): Map<string, number> | null {
	let table = new Map<string, number>()

	for (let [position, given] of descriptor.arms.entries()) {
		let arm = given.kind === "back" ? given : unfolded(given)

		if (arm.kind !== "case" || arm.optional) {
			return null
		}

		if (arm.unitChoice) {
			continue
		}

		for (let spelling of [arm.name, `${arm.choice}#${arm.name}`]) {
			if (!table.has(spelling)) {
				table.set(spelling, position)
			}
		}
	}

	return table.size === 0 ? null : table
}

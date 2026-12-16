// The plumbing every boundary rule runs on: where a value sits, a rule's two
// forms, and the stack a walk runs on. See "Walking a recursive Type" in
// DEVELOPMENT.md.

import type { Descriptor, EssenceValue } from "./descriptor"

// The tags of the runtime's own `Optional`, which no Module path qualifies, so
// they are the same in every bundle. A Descriptor carries every other tag.
export const OPTIONAL_VALUE = "Optional#Value"
export const OPTIONAL_EMPTY = "Optional#Empty"

// Where a value sits, for an Error to name, as in `argument 2 → .items[0].width`.
// A converter gets the place it is inside and one step, `(value, at, step)`.
// The chain is spelled only when an Error is thrown, and only a container links
// a place of its own.
export type Path = { at: Path | null; step: Step }

// A member name or a List position, as `.width` and `[3]`. At the root, the
// caller's name for the value.
export type Step = string | number

export function spell(at: Path | null, step: Step): string {
	if (at === null) {
		return step as string
	}

	let trail = accessor(step)
	let place = at

	while (place.at !== null) {
		trail = accessor(place.step) + trail
		place = place.at
	}

	let root = place.step as string

	return root === "" ? trail : `${root} → ${trail}`
}

function accessor(step: Step): string {
	return typeof step === "number" ? `[${step}]` : `.${step}`
}

// A new root inside a callback, for its Arguments and its answer, so a refusal
// reads `argument 2 → return value → .width`.
export function within(at: string, what: string): string {
	return `${at} → ${what}`
}

export type EssenceFunction = (...args: Array<EssenceValue>) => EssenceValue

// A Dictionary entry as the bridge hands it over and takes it back, the shape a
// `Map` iterates and its constructor reads.
export type Entry = [EssenceValue, EssenceValue]

// One Descriptor node's rule, compiled, for each direction. A rule is plain,
// or a walker where its shape reaches a recursive Type. See "Walking a
// recursive Type" in DEVELOPMENT.md.
export type Rule<Answer> = Plain<Answer> | Walker<Answer>

export type Plain<Answer> = ((
	value: unknown,
	at: Path | null,
	step: Step,
) => Answer) & {
	walks?: undefined
}

export type Walker<Answer> = ((
	value: unknown,
	at: Path | null,
	step: Step,
) => Walk<Answer>) & { walks: true }

// A walker's run. It yields the walk of each part that walks too, and is sent
// back that part's answer by `driven`.
export type Walk<Answer> = Generator<Walk<unknown>, Answer, unknown>

export type Inbound = Rule<EssenceValue>

export type Outbound = Rule<unknown>

export function walker<Answer>(
	walk: (value: unknown, at: Path | null, step: Step) => Walk<Answer>,
): Walker<Answer> {
	let marked = walk as Walker<Answer>

	marked.walks = true

	return marked
}

// A rule's answer: a plain rule's at once, and a walker's from a stack of its
// own.
export function apply<Answer>(
	rule: Rule<Answer>,
	value: unknown,
	at: Path | null,
	step: Step,
): Answer {
	return rule.walks === true
		? driven(rule(value, at, step))
		: rule(value, at, step)
}

// Runs a walk and every walk it yields from one stack, so no depth of value
// deepens the engine's. A refusal is thrown into the walk that yielded the
// part, so a Union's trial catches it as a plain call would.
export function driven<Answer>(root: Walk<Answer>): Answer {
	let walks: Array<Walk<unknown>> = [root]
	let sent: unknown = undefined
	let failed = false
	let failure: unknown = undefined

	for (;;) {
		let top = walks.at(-1)!
		let next: IteratorResult<Walk<unknown>, unknown>

		try {
			next = failed ? top.throw(failure) : top.next(sent)
			failed = false
		} catch (thrown) {
			walks.pop()

			if (walks.length === 0) {
				throw thrown
			}

			failed = true
			failure = thrown

			continue
		}

		if (next.done === true) {
			walks.pop()

			if (walks.length === 0) {
				return next.value as Answer
			}

			sent = next.value

			continue
		}

		walks.push(next.value)
	}
}

// A plain answer as a walk, for a walker whose part turned out plain.
// oxlint-disable-next-line require-yield -- a walk that yields nothing
export function* answered<Answer>(answer: Answer): Walk<Answer> {
	return answer
}

// A lazy Parameter's reader. The host's value is already evaluated, so the
// Function the Module reads it through only hands it back.
export function heldIn(read: Inbound): Inbound {
	return (value, at, step) => {
		let held = apply(read, value, at, step)

		return (() => held) as unknown as EssenceValue
	}
}

// A callback declared to answer `{}` has nothing in its answer to read, so
// what a JavaScript Function that only acts returns is dropped. A Promise is
// still refused, since it is work the Module would never wait for.
export function answeringNothing(
	compileIn: (expected: Descriptor) => Inbound,
	expected: Descriptor,
): Inbound {
	let read = compileIn(expected)

	if (
		expected.kind !== "record" ||
		Object.keys(expected.members).length > 0
	) {
		return read
	}

	return (value, at, step) =>
		apply(read, value instanceof Promise ? value : {}, at, step)
}

// Releases a link that was never made, so a release needs no `null` test.
export function nothing(): void {}

// The rules as plain ones, or `null` where one walks, which makes the shape
// holding them walk too.
export function plainRules<Answer>(
	rules: Array<Rule<Answer>>,
): Array<Plain<Answer>> | null {
	return rules.some((rule) => rule.walks === true)
		? null
		: (rules as Array<Plain<Answer>>)
}

// A recursive Type's rule, compiled on the first value it meets, since its body
// holds a `back` node of it again. It hands back the body's own walk, so a
// level of the value costs one walk.
export function recursiveRule<Answer>(
	compile: () => Rule<Answer>,
): Walker<Answer> {
	let body: Rule<Answer> | null = null

	return walker((value, at, step) => {
		let rule = (body ??= compile())

		return rule.walks === true
			? rule(value, at, step)
			: answered(rule(value, at, step))
	})
}

// The compiled readers of a Record's or payload's members, by name and in
// declared order. See `compiledMembers`.
export type Members = {
	names: Array<string>
	readers: Array<Outbound>
	named: Map<string, Outbound>
	// Whether a declared member's reader walks.
	walks: boolean
}

// What a signature settles about a call: its labels, the readers for each
// Parameter and the answer, and each Argument's name in an Error. It is
// compiled once per signature, by `compiledCall`.

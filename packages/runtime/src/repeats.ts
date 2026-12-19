// A value can hold one part in many places, and a walk over it meets that part
// once per place. Where each level holds the next one twice, that doubles the
// work at every level. So a long walk remembers what it meets, in stretches.
// See "Parts met again" in DEVELOPMENT.md.

// How long a walk goes on, and what it remembers meanwhile: nothing where `met`
// is `null`. `length` is the steps of the last stretch that remembered nothing.
type Stretch = {
	length: number
	steps: number
	met: Map<any, any> | null
}

// Most walks end within the first stretch, so it is one shared instance.
export const firstStretch: Stretch = { length: 1024, steps: 1024, met: null }

// The stretches that remember are so much shorter than the others, since most
// large values repeat nothing.
const stretchesPerMemory = 16

// The two kinds of stretch take turns, and those that remember nothing double.
// One that remembers is in the end long enough for all that a value holds.
export function stretchAfter({ length, met }: Stretch): Stretch {
	return met === null
		? { length, steps: length / stretchesPerMemory, met: new Map() }
		: { length: length * 2, steps: length * 2, met: null }
}

// What meeting a pair again adds to the steps left, so that a stretch goes on
// for as long as remembering saves work.
export const stepsPerRepeat = 4

// What was compared with what: a value with another one, or with a Type. Two
// partners of one value stand in a Set.
export type Met = Map<unknown, unknown>

// Whether the two were met before, remembering them where they were not. A walk
// finishes one pair before it meets that pair again, and any difference ends
// it, so a pair met before needs no second look.
export function metBefore(met: Met, first: unknown, second: unknown): boolean {
	let known = met.get(first)

	if (known === undefined) {
		met.set(first, second)

		return false
	}

	if (known === second) {
		return true
	}

	if (!(known instanceof Set)) {
		met.set(first, new Set([known, second]))

		return false
	}

	if (known.has(second)) {
		return true
	}

	known.add(second)

	return false
}

// One of several tries, of which a later one may follow. What was met in a try
// that failed may not have been walked to its end, so it says nothing.
export type Attempt = { failed: boolean }

// What a walk with tries in it remembers for each pair: its answer, or the try
// it was met in.
export type Answers = Map<unknown, Map<unknown, boolean | Attempt>>

export function answerFor(
	answers: Answers,
	first: unknown,
	second: unknown,
): boolean | undefined {
	let known = answers.get(first)?.get(second)

	if (typeof known !== "object") {
		return known
	}

	return known.failed ? undefined : true
}

export function remember(
	answers: Answers,
	first: unknown,
	second: unknown,
	answer: boolean | Attempt,
): void {
	let known = answers.get(first)

	if (known === undefined) {
		known = new Map()
		answers.set(first, known)
	}

	known.set(second, answer)
}

// What a pair met now is remembered under. Outside every try a difference ends
// the walk, so there the pair is simply the same.
export function attemptIn(
	tries: { attempt: Attempt | null } | undefined,
): true | Attempt {
	return tries === undefined ? true : (tries.attempt ??= { failed: false })
}

// Ends the running try, before the next one begins.
export function endAttempt(
	tries: { attempt: Attempt | null },
	failed: boolean,
): void {
	if (tries.attempt !== null) {
		tries.attempt.failed = failed
		tries.attempt = null
	}
}

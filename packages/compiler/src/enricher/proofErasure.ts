// While a dead fallback is re-probed with the caller's proof erased, written
// values stand for their base Types. An Argument answers its Type without the
// refinement, and a written receiver proves nothing about itself. See "Dead
// fallbacks" in DEVELOPMENT.md.

let erasing = false

export function proofsErased(): boolean {
	return erasing
}

export function erasingProofs<Result>(work: () => Result): Result {
	let outer = erasing

	erasing = true

	try {
		return work()
	} finally {
		erasing = outer
	}
}

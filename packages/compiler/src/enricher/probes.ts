import type { HeldLiteralReports } from "./contextualParameters"
import type { Enrichment } from "./enrichment"

// A probe asks a question, such as whether a call's candidate fits, and
// whoever asked may drop the answer. See "Probes" in DEVELOPMENT.md.

// How many probes enclose the work running now.
let depth = 0

// Read by `payloadOf`, which keeps a construction's payload readings apart per
// depth.
export function probeDepth(): number {
	return depth
}

// Runs `work` as a probe, one level deeper than the work around it.
export function speculatively<Result>(work: () => Result): Result {
	depth++

	try {
		return work()
	} finally {
		depth--
	}
}

// Runs `work` as a question only: what it reported is dropped.
export function silently<Result>(
	enrichment: Enrichment,
	work: (trial: Enrichment) => Result,
): Result {
	return speculatively(() => work(enrichment.trial()))
}

// The candidates of one `::` call, each probed apart, with what their literals
// reported held. Every path through the call settles it once, and the held
// reports are released then.
export class CandidateProbes {
	constructor(private readonly literalReports: HeldLiteralReports) {}

	probe<Result>(work: () => Result): Result {
		return speculatively(() => this.literalReports.during(work))
	}

	// A candidate won, and reads its literals again: the held reports are
	// dropped.
	won(): void {
		this.literalReports.release(false)
	}

	// None won: the held reports stand.
	refused(): void {
		this.literalReports.release(true)
	}

	// Leaves the call to a resolution that probes it afresh: the held reports
	// stand.
	handOff(): void {
		this.literalReports.release(true)
	}

	// Leaves the call to dispatch branches, which read the literals again: the
	// held reports are dropped.
	dispatched(): void {
		this.literalReports.release(false)
	}
}

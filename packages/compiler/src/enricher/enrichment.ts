import type { enricher } from "@essence-lang/interfaces"

import { Diagnostics } from "../diagnostics"
import type { UntypedReadCause } from "../helpers/untypedProperties"
import type { Widening } from "../types/widening"
import type { Annotations } from "./annotations"

// How an Enrichment reads, beyond its Scope. A mode changes for the work
// beneath one call, by deriving an Enrichment, as `within` changes the Scope.
type ReadingModes = Pick<
	Enrichment,
	| "widening"
	| "proofsErased"
	| "inferringReturnType"
	| "captureBoundary"
	| "refusedCall"
	| "whatIf"
	| "hoisting"
	| "untypedCauses"
	| "typingHoistedValue"
>

const plainReading: ReadingModes = {
	widening: "all",
	proofsErased: false,
	inferringReturnType: false,
	captureBoundary: null,
	refusedCall: false,
	whatIf: false,
	hoisting: false,
	untypedCauses: null,
	typingHoistedValue: false,
}

// What the enricher reads a Node in: the Scope its names resolve in, the
// collector its Diagnostics land in, and the modes it reads under. It also
// carries the annotations the language server asks for. See "Diagnostics" in
// packages/compiler/DEVELOPMENT.md.
export class Enrichment {
	// Where an Integer widens to a Rational: anywhere, or only as a whole
	// Argument. A probe marks the positions it widened at, so a reading never
	// turns widening off. See "Integers where a Rational is declared" in
	// DEVELOPMENT.md.
	readonly widening: Exclude<Widening, "none">
	// Whether written values stand for their base Types, as they do while a
	// dead fallback is probed again with the caller's proof erased. See "Dead
	// fallbacks" in DEVELOPMENT.md.
	readonly proofsErased: boolean
	// Whether a body is read only for its return Type, by an inference pass
	// whose reading is dropped. See "Return Type inference from a body" in
	// DEVELOPMENT.md.
	readonly inferringReturnType: boolean
	// The Scope the innermost Function literal being enriched stands in. A
	// name resolving there or above it is captured.
	readonly captureBoundary: enricher.Scope | null
	// Whether this reads an Argument of a call that resolved to nothing. A
	// Function literal, a member path or a Case construction there takes no
	// Types it was not given, and is silent about it. See "Refused calls" in
	// DEVELOPMENT.md.
	readonly refusedCall: boolean
	// Whether this reads a what-if that a Help or a lint asks, such as the
	// call again without its fallback. A Help or lint met inside one asks no
	// what-if of its own, since the report it would refine is dropped.
	readonly whatIf: boolean
	// Whether this resolves a declaration for the hoist, where a name the
	// in-order enrichment finds may still be missing. See "Hoisting" in
	// DEVELOPMENT.md.
	readonly hoisting: boolean
	// Where a static Property's value is typed at a read, why each untyped
	// Property read inside it failed. See "Static Properties while hoisting"
	// in DEVELOPMENT.md.
	readonly untypedCauses: Set<UntypedReadCause> | null
	// Whether this types a static Property's value while the hoist resolves
	// its Namespace. A read there that can not type an untyped Property
	// throws, so the value counts as unresolved.
	readonly typingHoistedValue: boolean

	constructor(
		readonly scope: enricher.Scope,
		readonly diagnostics: Diagnostics,
		readonly annotations: Annotations | null,
		modes: ReadingModes = plainReading,
	) {
		this.widening = modes.widening
		this.proofsErased = modes.proofsErased
		this.inferringReturnType = modes.inferringReturnType
		this.captureBoundary = modes.captureBoundary
		this.refusedCall = modes.refusedCall
		this.whatIf = modes.whatIf
		this.hoisting = modes.hoisting
		this.untypedCauses = modes.untypedCauses
		this.typingHoistedValue = modes.typingHoistedValue
	}

	// Whether another Enrichment reads under the same modes, so a reading made
	// in one reads the same in the other. `untypedCauses` only collects, and
	// under `typingHoistedValue` a read that would differ throws instead, so
	// neither tells two readings apart.
	readsLike(other: Enrichment): boolean {
		return (
			this.widening === other.widening &&
			this.proofsErased === other.proofsErased &&
			this.inferringReturnType === other.inferringReturnType &&
			this.captureBoundary === other.captureBoundary &&
			this.refusedCall === other.refusedCall &&
			this.whatIf === other.whatIf &&
			this.hoisting === other.hoisting
		)
	}

	// The same collectors and modes, reading names in another Scope.
	within(scope: enricher.Scope): Enrichment {
		return scope === this.scope
			? this
			: new Enrichment(scope, this.diagnostics, this.annotations, this)
	}

	// The same Scope and modes, with a collector of its own. The caller keeps
	// what the trial collected, or drops it. Its annotations are the caller's,
	// since a later resolution of the same Node replaces them.
	trial(): Enrichment {
		return new Enrichment(
			this.scope,
			new Diagnostics(),
			this.annotations,
			this,
		)
	}

	// Widens an Argument as a whole and nothing written inside one. A dispatch
	// converts a whole Argument per branch, but it has no per-branch copy of a
	// written List's items.
	withWholeWidening(): Enrichment {
		return this.reading({ widening: "whole" })
	}

	// Reads written values as their base Types. See `proofsErased`.
	erasingProofs(): Enrichment {
		return this.reading({ proofsErased: true })
	}

	// Reads a body only for its return Type. See `inferringReturnType`.
	forReturnTypeInference(): Enrichment {
		return this.reading({ inferringReturnType: true })
	}

	// Reads the body of a Function literal that stands in this Scope.
	insideLiteral(): Enrichment {
		return this.reading({ captureBoundary: this.scope })
	}

	// Reads a refused call's Arguments. See `refusedCall`.
	forRefusedCall(): Enrichment {
		return this.refusedCall ? this : this.reading({ refusedCall: true })
	}

	// Reads what stands in no refused call's Argument: a call's own
	// Arguments, or a Function literal's body.
	outsideRefusedCall(): Enrichment {
		return this.refusedCall ? this.reading({ refusedCall: false }) : this
	}

	// Reads a what-if a Help or a lint asks. See `whatIf`.
	asWhatIf(): Enrichment {
		return this.whatIf ? this : this.reading({ whatIf: true })
	}

	// Resolves declarations for the hoist. See `hoisting`.
	whileHoisting(): Enrichment {
		return this.hoisting ? this : this.reading({ hoisting: true })
	}

	// Types a Property's value at a read, noting in `causes` why the untyped
	// Properties it reads failed.
	notingUntypedCauses(causes: Set<UntypedReadCause>): Enrichment {
		return this.reading({ untypedCauses: causes })
	}

	// Types a static Property's value while hoisting. See
	// `typingHoistedValue`.
	forHoistedValue(): Enrichment {
		return this.reading({ typingHoistedValue: true })
	}

	private reading(changes: Partial<ReadingModes>): Enrichment {
		return new Enrichment(this.scope, this.diagnostics, this.annotations, {
			widening: this.widening,
			proofsErased: this.proofsErased,
			inferringReturnType: this.inferringReturnType,
			captureBoundary: this.captureBoundary,
			refusedCall: this.refusedCall,
			whatIf: this.whatIf,
			hoisting: this.hoisting,
			untypedCauses: this.untypedCauses,
			typingHoistedValue: this.typingHoistedValue,
			...changes,
		})
	}
}

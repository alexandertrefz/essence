import type { common } from "@essence-lang/interfaces"

// What a reading throws where it meets what the hoist has not resolved yet.
// That may be a refinement whose predicate is unread, or a Protocol still to
// hoist. The rounds retry its reader. Not an `Error`, so `toString` gives
// crash reports text. See "Pending refinement copies" in
// packages/compiler/src/enricher/DEVELOPMENT.md.
export class NotHoistedYet {
	name = "NotHoistedYet"
	message: string
	// The refinement whose unread predicate was asked for, which is how
	// the fill tells which predicate waits on which.
	refinement: common.RefinementType | null

	constructor(
		message: string,
		refinement: common.RefinementType | null = null,
	) {
		this.message = message
		this.refinement = refinement
	}

	toString(): string {
		return this.message
	}
}

// The copies taken of each predicate while it was unread. This is the hoist's
// bookkeeping, so it stays out of the Type, where a walk would meet it.
const pendingCopies = new WeakMap<
	common.RefinementPredicate,
	Array<common.RefinementType>
>()

// How the hoist fills each predicate still unread, while its rounds run.
const fills = new WeakMap<common.RefinementPredicate, () => void>()

// Lets a reader that meets the predicate unread fill it there and then. Null
// takes the fill away once the rounds end.
export function fillWhenRead(
	predicate: common.RefinementPredicate,
	fill: (() => void) | null,
): void {
	if (fill === null) {
		fills.delete(predicate)
	} else {
		fills.set(predicate, fill)
	}
}

// The conjuncts of a predicate a reader met unread. The hoist fills it on the
// spot where it can be read now. Otherwise this throws `NotHoistedYet`, and
// the rounds run the reader again once the predicate is filled. Past the hoist
// every predicate is read, so the throw reaching a compile is a Compiler bug.
export function pendingConjuncts(
	refinement: common.RefinementType,
): Array<common.PredicateConjunct> {
	let { predicate } = refinement

	fills.get(predicate)?.()

	if (predicate.conjuncts === null) {
		throw new NotHoistedYet(
			`the predicate of refinement '${refinement.name}' was read before it resolved`,
			refinement,
		)
	}

	return predicate.conjuncts
}

// Every copy of a refinement goes through here. A copy shares its source's
// predicate, so the fill completes both. A copy taken while the predicate is
// unread is listed against it, so where it never resolves each copy turns
// into its own base.
export function trackedRefinementCopy(
	copy: common.RefinementType,
): common.RefinementType {
	let { predicate } = copy

	if (predicate.conjuncts === null) {
		let copies = pendingCopies.get(predicate)

		if (copies === undefined) {
			pendingCopies.set(predicate, [copy])
		} else {
			copies.push(copy)
		}
	}

	return copy
}

// The copies taken of a predicate while it was unread. It forgets them, since
// the hoist fills or abandons a predicate once.
export function takePendingCopies(
	predicate: common.RefinementPredicate,
): Array<common.RefinementType> {
	let copies = pendingCopies.get(predicate) ?? []

	pendingCopies.delete(predicate)

	return copies
}

// The applied spelling stamped onto an instantiation, such as
// `NonEmptyList<String>`.
export function refinementWithTypeArguments(
	refinement: common.RefinementType,
	typeArguments: Array<common.Type>,
): common.RefinementType {
	return trackedRefinementCopy({ ...refinement, typeArguments })
}

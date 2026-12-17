import type { common } from "@essence-lang/interfaces"

import { installRefinementHoist } from "../types/pendingRefinements"

// The copies taken of a refinement whose predicate is unread, by the object
// each was copied from. It lives only while a hoist is open. See "Pending
// refinement copies" in DEVELOPMENT.md.
let pendingRefinementCopies = new Map<
	common.RefinementType,
	Array<common.RefinementType>
>()

// Hoists nest, so the registry is opened by counting, and only the outermost
// close clears it.
let openHoists = 0

// What a declaration throws when it reads something not hoisted yet, the only
// throw the rounds retry. Not an `Error`, so `toString` gives crash reports text.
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

export function openPendingRefinementCopies(): void {
	if (openHoists === 0) {
		installRefinementHoist({
			copied(source, copy) {
				let copies = pendingRefinementCopies.get(source)

				if (copies === undefined) {
					pendingRefinementCopies.set(source, [copy])
				} else {
					copies.push(copy)
				}
			},
			refused(refinement, message) {
				return new NotHoistedYet(message, refinement)
			},
		})
	}

	openHoists += 1
}

// Whether a hoist is resolving declarations, when a name may still be missing
// that the in-order enrichment finds.
export function insideHoist(): boolean {
	return openHoists > 0
}

export function closePendingRefinementCopies(): void {
	openHoists -= 1

	if (openHoists === 0) {
		pendingRefinementCopies.clear()
		installRefinementHoist(null)
	}
}

// Runs `work` with the registry open, and closes it however `work` ends, so a
// throw can not leave it open.
export function withPendingRefinementCopies<Result>(
	work: () => Result,
): Result {
	openPendingRefinementCopies()

	try {
		return work()
	} finally {
		closePendingRefinementCopies()
	}
}

// Every copy taken of this refinement, copies of copies included. Each
// registered copy is a fresh object, so the walk needs no visited set.
export function pendingRefinementCopiesOf(
	refinement: common.RefinementType,
): Array<common.RefinementType> {
	let copies: Array<common.RefinementType> = []
	let sources: Array<common.RefinementType> = [refinement]

	while (sources.length > 0) {
		let source = sources.pop() as common.RefinementType

		for (let copy of pendingRefinementCopies.get(source) ?? []) {
			copies.push(copy)
			sources.push(copy)
		}
	}

	return copies
}

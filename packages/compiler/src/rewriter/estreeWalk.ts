// One walk over emitted JavaScript for the passes that read or patch it after
// emission. It reads every field, so a new node shape needs no listing.

// One object of the tree, read field by field.
export type EstreeRecord = Record<string, unknown>

// What a visit answers. `skip` leaves the node's fields unwalked, and `stop`
// ends the whole walk. Anything else walks on into the fields.
export type EstreeStep = "skip" | "stop" | undefined

// The node, and the array or object holding it under `key`, so a visit can
// replace the node in place. The root has neither.
export type EstreeVisit = (
	node: EstreeRecord,
	container: EstreeRecord | Array<unknown> | null,
	key: string | number | null,
) => EstreeStep | void

// Visits every object under `root`, a parent before its fields, in field
// order. Under `sharedOnce` a node held by two parents is visited once. It
// answers whether a visit stopped the walk.
export function walkEstree(
	root: unknown,
	visit: EstreeVisit,
	{ sharedOnce = false }: { sharedOnce?: boolean } = {},
): boolean {
	let seen = sharedOnce ? new Set<object>() : null
	let stopped = false

	let walk = (
		value: unknown,
		container: EstreeRecord | Array<unknown> | null,
		key: string | number | null,
	): void => {
		if (stopped || value === null || typeof value !== "object") {
			return
		}

		if (Array.isArray(value)) {
			for (let at = 0; at < value.length && !stopped; at++) {
				walk(value[at], value, at)
			}

			return
		}

		if (seen !== null) {
			if (seen.has(value)) {
				return
			}

			seen.add(value)
		}

		let record = value as EstreeRecord
		let step = visit(record, container, key)

		if (step === "stop") {
			stopped = true

			return
		}

		if (step === "skip") {
			return
		}

		for (let [field, child] of Object.entries(record)) {
			if (stopped) {
				return
			}

			walk(child, record, field)
		}
	}

	walk(root, null, null)

	return stopped
}

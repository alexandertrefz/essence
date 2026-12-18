import { countOf } from "@essence-lang/compiler/helpers"

import { alignLines } from "./alignment"

// What formatting did to a source, in words. The result means the same and keeps
// every comment, which `format` checks, so this only has to say where it moved.

export function describeChanges(
	before: string,
	after: string,
	filePath?: string,
): Array<string> {
	let left = before.split("\n")
	let right = after.split("\n")
	let reindented = 0
	let changed = 0

	for (let pair of alignLines(left, right, filePath).pairs) {
		let was = pair.before === null ? null : left[pair.before]!
		let is = pair.after === null ? null : right[pair.after]!

		if (was === is) {
			continue
		}

		changed += 1

		if (was !== null && is !== null && was.trimStart() === is.trimStart()) {
			reindented += 1
		}
	}

	// Only where nothing but the indentation changed is that all there is to say.
	return changed === reindented
		? [`${countOf(reindented, "line")} re-indented`]
		: [`${countOf(changed, "line")} changed`]
}

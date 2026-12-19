import type { common } from "@essence-lang/interfaces"

import { contains, isAtOrBefore, samePosition } from "./positions"
import {
	type Declaration,
	type ProgramIndex,
	type Scope,
	scopeAt,
} from "./rename"

// The names whose values an Editor shows in the text while the debugger is
// paused. See "Inline Values" in DEVELOPMENT.md.

type InlineValue = {
	position: common.Position
	// What the Editor asks the debugger for, as the author wrote it.
	name: string
}

const valueKinds = new Set<Declaration["kind"]>([
	"constant",
	"variable",
	"parameter",
	"import",
])

// `stoppedAt` is where the paused frame stands. `range` is what the Editor has
// on the screen.
export function findInlineValues(
	{ index, scopes }: Pick<ProgramIndex, "index" | "scopes">,
	range: common.Position,
	stoppedAt: common.Cursor,
): Array<InlineValue> {
	let scope = scopeAt(scopes, stoppedAt)
	let found = new Map<string, InlineValue>()

	for (let { name, position, declaration } of index) {
		let { start } = position
		let { builtin, definition, isCapability, kind } = declaration
		let isDefinition =
			definition !== null && samePosition(position, definition)

		if (
			builtin ||
			// A capability is the same at every pause, and has no value to read.
			isCapability === true ||
			!valueKinds.has(kind) ||
			start.line > stoppedAt.line ||
			!contains(range, start) ||
			meaningAt(name, scope, stoppedAt) !== declaration
		) {
			continue
		}

		// A read in another function says nothing of this pause. The definition
		// does, wherever it stands.
		let isInReach = scopes.every(
			(each) =>
				each.range === null ||
				!contains(each.range, start) ||
				contains(each.range, stoppedAt),
		)
		let key = `${start.line}:${name}`

		if ((isDefinition || isInReach) && !found.has(key)) {
			found.set(key, { position, name })
		}
	}

	// The index has a value before the name it is bound to.
	return [...found.values()].sort(
		(left, right) =>
			left.position.start.line - right.position.start.line ||
			left.position.start.column - right.position.start.column,
	)
}

// What a name means at a place. A Constant is visible behind its declaration,
// and until then its name means one further out.
function meaningAt(
	name: string,
	scope: Scope,
	cursor: common.Cursor,
): Declaration | null {
	for (let each: Scope | null = scope; each !== null; each = each.parent) {
		let declaration = each.values.get(name)

		if (
			declaration !== undefined &&
			(declaration.visibleFrom === null ||
				isAtOrBefore(declaration.visibleFrom, cursor))
		) {
			return declaration
		}
	}

	return null
}

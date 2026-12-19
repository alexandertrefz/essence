import * as acorn from "acorn"

import { bindingOf, type Reference, scopesOf } from "./scopes"

// JavaScript a person typed into the debugger, over the names they see. The
// bundle may call those something else.

// The expression with every free name written as `replace` says. Null where the
// text is no JavaScript expression.
export function rewriteNames(
	text: string,
	replace: (name: string, reference: Reference) => string | null,
): string | null {
	let program: acorn.Program

	try {
		// The parentheses make `{ a: 1 }` a value. The line break ends a comment.
		program = acorn.parse(`(${text}\n)`, {
			ecmaVersion: "latest",
			preserveParens: true,
		})
	} catch {
		return null
	}

	let [statement] = program.body

	// `a) + (b` closes the first one early.
	if (
		statement?.type !== "ExpressionStatement" ||
		statement.expression.type !== "ParenthesizedExpression"
	) {
		return null
	}

	let rewritten = ""
	let last = 1

	for (let reference of scopesOf(program).references) {
		let { name, start, end, scope, parent } = reference
		let replacement =
			bindingOf(name, scope) === undefined
				? replace(name, reference)
				: null

		if (replacement === null) {
			continue
		}

		// `{ count }` names a member as well as a value.
		let isShorthand = parent.type === "Property" && parent.shorthand

		rewritten += `${text.slice(last - 1, start - 1)}${
			isShorthand ? `${name}: ` : ""
		}${replacement}`
		last = end
	}

	return rewritten + text.slice(last - 1)
}

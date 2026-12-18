// A Match Handler's checks below its top: member Types and List counts, each
// read down its spine. See "Handler tests" in DEVELOPMENT.md.

import type { common } from "@essence-lang/interfaces"
import type * as estree from "estree"

import { listStepOf } from "../helpers/listSteps"
import {
	callIsValueOfType,
	memberRead,
	numberLiteral,
	rewriteExpression,
} from "./rewrite"
import type { Rewriting } from "./rewriting"

// A read down a dotted spine from the matched value. A List Pattern's step
// reads an item or the rest, and the empty spine is the value itself.
export function spineRead(
	value: estree.Expression,
	spine: string,
): estree.Expression {
	if (spine === "") {
		return value
	}

	return spine.split(".").reduce((base, step) => {
		let listStep = listStepOf(step)

		return listStep === null
			? memberRead(base, step)
			: listStepRead(base, listStep)
	}, value)
}

// A List Pattern's read of an item or the rest.
// See "List Patterns" in DEVELOPMENT.md.
export function listStepRead(
	list: estree.Expression,
	step: common.ListStep,
): estree.CallExpression {
	return {
		type: "CallExpression",
		optional: false,
		callee: memberRead(
			{ type: "Identifier", name: "$helpers" },
			step.kind === "item" ? "listItem" : "listRest",
		),
		arguments:
			step.kind === "item"
				? [list, numberLiteral(step.index)]
				: [list, numberLiteral(step.from), numberLiteral(step.to)],
	}
}

// Whether the List at a spine holds as many items as its Pattern asks for.
function listLengthTest(
	list: estree.Expression,
	length: common.ListLength,
): estree.BinaryExpression {
	return {
		type: "BinaryExpression",
		operator: length.open ? ">=" : "===",
		left: {
			type: "CallExpression",
			optional: false,
			callee: memberRead(
				{ type: "Identifier", name: "$helpers" },
				"listCount",
			),
			arguments: [list],
		},
		right: { type: "Literal", value: length.count },
	}
}

// How deep a spine reaches. A Type check at a spine comes before the count
// of its items, and both come before anything read below it.
function spineRank(spine: string, check: "type" | "count"): number {
	let depth = spine === "" ? 0 : spine.split(".").length

	return depth * 2 + (check === "count" ? 1 : 0)
}

// A Handler's member requirements and List counts, each where its reads are
// safe: shallower spines first, and a spine's Type before its count.
export function requirementChecks(
	handler: common.typedSimple.MatchHandler,
	value: estree.Identifier,
	rewriting: Rewriting,
): Array<estree.Expression> {
	let checks: Array<{ rank: number; check: () => estree.Expression }> = []

	if (handler.memberTests !== null) {
		let tests = handler.memberTests

		for (let path of Object.keys(tests)) {
			checks.push({
				rank: spineRank(path, "type"),
				check: () => rewriteExpression(tests[path]!, rewriting),
			})
		}
	} else if (handler.memberTypes !== null) {
		let types = handler.memberTypes

		for (let path of Object.keys(types)) {
			checks.push({
				rank: spineRank(path, "type"),
				check: () =>
					callIsValueOfType(
						spineRead(value, path),
						types[path]!,
						rewriting,
					),
			})
		}
	}

	for (let [path, length] of Object.entries(handler.listLengths ?? {})) {
		checks.push({
			rank: spineRank(path, "count"),
			check: () => listLengthTest(spineRead(value, path), length),
		})
	}

	return checks
		.sort((left, right) => left.rank - right.rank)
		.map(({ check }) => check())
}

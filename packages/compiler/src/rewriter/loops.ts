// The walks `inline-loops` marked, written out as JavaScript loops, and the
// Lists `build-lists-in-place` marked. See "Inlined loops" in DEVELOPMENT.md.

import type { common } from "@essence-lang/interfaces"
import type * as estree from "estree"

import { walkEstree } from "./estreeWalk"
import {
	answerStatements,
	breakOut,
	calledWrapper,
	decimalDigits,
	exitBox,
	heldAsBigInt,
	type LoopAnswer,
	memberRead,
	numberLiteral,
	placedResult,
	type PlacedTarget,
	redirectedStatements,
	type RedirectTarget,
	type ReturnRedirect,
	rewriteExpression,
	rewriteIdentifier,
	SAFE_INTEGER,
	typeKeyRead,
	unboxedInteger,
	valueRead,
} from "./rewrite"
import { renderIdentity, type Rewriting, withNamespaceScope } from "./rewriting"

// A walk written out: the Statements that run it, and the Expression that
// reads what it settled on.
type InlinedWalk = {
	statements: Array<estree.Statement>
	answer: estree.Expression
}

// A walk in an Expression position, as one arrow called at once.
export function inlineLoopExpression(
	node: common.typedSimple.InlineLoopNode,
	rewriting: Rewriting,
): estree.Expression {
	let walk = inlinedLoop(node, rewriting)

	return calledWrapper(
		{
			type: "ArrowFunctionExpression",
			expression: false,
			params: [],
			body: loopBlock([
				...walk.statements,
				{ type: "ReturnStatement", argument: walk.answer },
			]),
		},
		[],
	)
}

// A walk in a Statement position, in a block, its answer written where the
// position says.
export function inlineLoopStatement(
	node: common.typedSimple.InlineLoopStatementNode,
	redirect: ReturnRedirect | null,
	held: PlacedTarget | null,
	rewriting: Rewriting,
): estree.Statement {
	let result = placedResult(node, redirect, held)
	let walk = inlinedLoop(node, rewriting)

	return loopBlock([
		...walk.statements,
		// The answer is the name the walk settled in, with no node behind it,
		// so a writer reads its value.
		...answerStatements(
			result,
			{ node: null, value: () => walk.answer },
			redirect,
		),
	])
}

function inlinedLoop(
	loop: common.typedSimple.InlineLoop,
	rewriting: Rewriting,
): InlinedWalk {
	switch (loop.driver.kind) {
		case "condition":
			return conditionWalk(loop, loop.driver, rewriting)
		case "counted":
			return countedWalk(loop, loop.driver, rewriting)
		case "general":
			return generalWalk(loop, loop.driver, rewriting)
		case "fold":
			return foldWalk(loop, loop.driver, rewriting)
		// These two build an Array already.
		case "map":
			return mapWalk(loop.name, loop.driver, rewriting)
		case "keep":
			return keepWalk(loop.name, loop.driver, rewriting)
	}
}

// `loop(startingWith:while:_)`, checking the predicate before each step, so a
// predicate false on the seed answers the seed. `until` asks the other way.
function conditionWalk(
	loop: common.typedSimple.InlineLoop,
	driver: Extract<common.typedSimple.InlineLoopDriver, { kind: "condition" }>,
	rewriting: Rewriting,
): InlinedWalk {
	let prefix = loop.name
	let state = `${prefix}_state`
	let built = builtArray(loop)
	let accumulator = loop.build?.parameter ?? null
	// The predicate and the step share the State, so both decide whether it
	// is carried raw.
	let carried =
		built === null
			? carriedInteger(state, null, 0, [driver.predicate, driver.step])
			: null
	// The seed before the bodies, so pooled constants are collected in source
	// order.
	let seed =
		built === null
			? loopDeclaration(
					"let",
					state,
					rewriteExpression(driver.seed, rewriting),
				)
			: loopDeclaration(
					"const",
					built,
					ownedItems(driver.seed, rewriting),
				)
	let check = inlinedCallback(
		driver.predicate,
		[loopIdentifier(state)],
		`${prefix}_check`,
		{
			kind: "answer",
			write: (answer, redirect) => [
				{
					type: "IfStatement",
					// `while` leaves on false, `until` on true.
					test: driver.until
						? rawAnswer(answer, rewriting)
						: negatedAnswer(rawAnswer(answer, rewriting)),
					consequent: loopBreak(prefix),
					alternate: null,
				},
				...breakOut(redirect),
			],
		},
		rewriting,
		{
			carried,
			dropped: accumulator,
		},
	)
	let step = inlinedCallback(
		driver.step,
		[loopIdentifier(state)],
		`${prefix}_body`,
		built === null
			? { kind: "temporary", name: state }
			: builtTarget(built, rewriting),
		rewriting,
		{
			carried,
			dropped: accumulator,
		},
	)
	let statements: Array<estree.Statement> = [
		seed,
		labelled(prefix, {
			type: "WhileStatement",
			test: { type: "Literal", value: true },
			body: loopBlock([check, step]),
		}),
	]

	return {
		statements,
		answer:
			built === null
				? carriedAnswer(state, heldRaw(carried, statements))
				: createdList(loopIdentifier(built)),
	}
}

// `loop(from:through:startingWith:_)` and `loop(from:downTo:startingWith:_)`
// as a `for` over the bounds. See "Counted walks" in DEVELOPMENT.md.
function countedWalk(
	loop: common.typedSimple.InlineLoop,
	driver: Extract<common.typedSimple.InlineLoopDriver, { kind: "counted" }>,
	rewriting: Rewriting,
): InlinedWalk {
	let prefix = loop.name
	let from = `${prefix}_from`
	let to = `${prefix}_to`
	let bound = `${prefix}_bound`
	let escaped = `${prefix}_big`
	let delta = `${prefix}_delta`
	let index = `${prefix}_index`
	let held = `${prefix}_held`
	let state = `${prefix}_state`
	// With both bounds written as safe Integers, no bigint machinery is
	// emitted at all.
	let mayEscape = !(safeBound(driver.from) && safeBound(driver.through))
	let built = builtArray(loop)
	// The State is the second Argument, after the counter, and each may be
	// carried raw on its own.
	let carried =
		built === null ? carriedInteger(state, null, 1, [driver.step]) : null
	// The bounds and the seed in call order, before the body.
	let bounds = [
		loopDeclaration(
			"const",
			from,
			valueRead(rewriteExpression(driver.from, rewriting)),
		),
		loopDeclaration(
			"const",
			to,
			valueRead(rewriteExpression(driver.through, rewriting)),
		),
		built === null
			? loopDeclaration(
					"let",
					state,
					rewriteExpression(driver.seed, rewriting),
				)
			: loopDeclaration(
					"const",
					built,
					ownedItems(driver.seed, rewriting),
				),
	]
	let body = inlinedCallback(
		driver.step,
		// The counter as an Integer, which `inlinedCallback` unboxes where
		// the body only reads its value.
		[createdInteger(loopIdentifier(index)), loopIdentifier(state)],
		`${prefix}_body`,
		built === null
			? { kind: "temporary", name: state }
			: builtTarget(built, rewriting),
		rewriting,
		{
			unboxable: mayEscape
				? {
						read: held,
						binding: [canonicalCounter(held, index, escaped)],
					}
				: { read: index, binding: [] },
			carried,
			dropped: loop.build?.parameter ?? null,
		},
	)

	let statements: Array<estree.Statement> = [
		...bounds,
		// Counting down clamps its end to the start, so the first turn always
		// runs. Counting up tests its end directly.
		...(driver.descending
			? [
					loopDeclaration("const", bound, {
						type: "ConditionalExpression",
						test: {
							type: "BinaryExpression",
							operator: "<=",
							left: loopIdentifier(to),
							right: loopIdentifier(from),
						},
						consequent: loopIdentifier(to),
						alternate: loopIdentifier(from),
					}),
				]
			: []),
		// A bound held as a bigint, which the canonical invariant makes the
		// same as one outside the safe range, sends the counter to bigint.
		...(mayEscape
			? [
					loopDeclaration("const", escaped, {
						type: "LogicalExpression",
						operator: "||",
						left: heldAsBigInt(loopIdentifier(from)),
						right: heldAsBigInt(loopIdentifier(to)),
					}),
				]
			: []),
		loopDeclaration(
			"const",
			delta,
			mayEscape
				? {
						type: "ConditionalExpression",
						test: loopIdentifier(escaped),
						consequent: countLiteral(driver.descending ? -1n : 1n),
						alternate: steppedBy(driver.descending),
					}
				: steppedBy(driver.descending),
		),
		{
			type: "ForStatement",
			// A bigint walk converts a number start once, since a number
			// stepped by a bigint throws.
			init: loopDeclaration(
				"let",
				index,
				mayEscape
					? {
							type: "ConditionalExpression",
							test: loopIdentifier(escaped),
							consequent: {
								type: "CallExpression",
								optional: false,
								callee: loopIdentifier("BigInt"),
								arguments: [loopIdentifier(from)],
							},
							alternate: loopIdentifier(from),
						}
					: loopIdentifier(from),
			),
			// Up to the end, or down to the clamp. The comparison is exact
			// across number and bigint.
			test: driver.descending
				? {
						type: "BinaryExpression",
						operator: ">=",
						left: loopIdentifier(index),
						right: loopIdentifier(bound),
					}
				: {
						type: "BinaryExpression",
						operator: "<=",
						left: loopIdentifier(index),
						right: loopIdentifier(to),
					},
			update: {
				type: "AssignmentExpression",
				operator: "+=",
				left: loopIdentifier(index),
				right: loopIdentifier(delta),
			},
			body: loopBlock([body]),
		},
	]

	return {
		statements,
		answer:
			built === null
				? carriedAnswer(state, heldRaw(carried, statements))
				: createdList(loopIdentifier(built)),
	}
}

// `loop(startingWith:step:)`, whose body answers a `Step` each turn: `#Done`
// stops with its value and `#Continue` carries the next State.
function generalWalk(
	loop: common.typedSimple.InlineLoop,
	driver: Extract<common.typedSimple.InlineLoopDriver, { kind: "general" }>,
	rewriting: Rewriting,
): InlinedWalk {
	let prefix = loop.name
	let state = `${prefix}_state`
	let answer = `${prefix}_answer`
	let stops = false
	let built = builtArray(loop)
	let carried =
		built === null ? carriedInteger(state, answer, 0, [driver.step]) : null
	let seed =
		built === null
			? loopDeclaration(
					"let",
					state,
					rewriteExpression(driver.seed, rewriting),
				)
			: loopDeclaration(
					"const",
					built,
					ownedItems(driver.seed, rewriting),
				)
	let stop = () => {
		stops = true
	}
	let body = inlinedCallback(
		driver.step,
		[loopIdentifier(state)],
		`${prefix}_body`,
		built === null
			? steppedTarget(prefix, state, answer, stop, rewriting)
			: steppedBuiltTarget(prefix, built, answer, stop, rewriting),
		rewriting,
		{
			carried,
			dropped: loop.build?.parameter ?? null,
		},
	)
	let walk: estree.Statement = {
		type: "WhileStatement",
		test: { type: "Literal", value: true },
		body: loopBlock([body]),
	}
	let statements: Array<estree.Statement> = [
		seed,
		loopDeclaration("let", answer, null),
		// Labelled only where a `#Done` leaves through it. Without one the
		// walk never ends, as the driver's would not.
		stops ? labelled(prefix, walk) : walk,
	]

	// The answer is the slot a `#Done` writes, never the State, so the exit
	// boxes nothing; a raw State is boxed where `#Done` writes it.
	heldRaw(carried, statements)

	return {
		statements,
		answer: loopIdentifier(answer),
	}
}

// `List.reduce`, both entries. The early-stopping one walks in a labelled
// block and answers the accumulator after it unless a `#Done` left first.
function foldWalk(
	loop: common.typedSimple.InlineLoop,
	driver: Extract<common.typedSimple.InlineLoopDriver, { kind: "fold" }>,
	rewriting: Rewriting,
): InlinedWalk {
	let prefix = loop.name
	let items = `${prefix}_items`
	let count = `${prefix}_count`
	let position = `${prefix}_position`
	let state = `${prefix}_state`
	let answer = `${prefix}_answer`
	let stops = false
	// Apart from `items`, since a fold seeded with its own receiver holds the
	// walked and the built Array at once.
	let built = builtArray(loop)
	let carried =
		built === null
			? carriedInteger(state, driver.stepped ? answer : null, 0, [
					driver.step,
				])
			: null
	let stop = () => {
		stops = true
	}
	let target: RedirectTarget =
		built === null
			? driver.stepped
				? steppedTarget(prefix, state, answer, stop, rewriting)
				: { kind: "temporary", name: state }
			: driver.stepped
				? steppedBuiltTarget(prefix, built, answer, stop, rewriting)
				: builtTarget(built, rewriting)
	// The receiver, then the seed, in call order. The count is read with the
	// receiver, so a seed that appends to the receiver does not lengthen the
	// walk.
	let held = [
		...heldItems(items, count, rewriteExpression(driver.items, rewriting)),
		built === null
			? loopDeclaration(
					"let",
					state,
					rewriteExpression(driver.seed, rewriting),
				)
			: loopDeclaration(
					"const",
					built,
					ownedItems(driver.seed, rewriting),
				),
	]
	let body = inlinedCallback(
		driver.step,
		[loopIdentifier(state), itemAt(items, position)],
		`${prefix}_body`,
		target,
		rewriting,
		{
			carried,
			dropped: loop.build?.parameter ?? null,
		},
	)
	let walk = itemsWalk(count, position, [body])

	if (!driver.stepped) {
		let statements = [...held, walk]

		return {
			statements,
			answer:
				built === null
					? carriedAnswer(state, heldRaw(carried, statements))
					: createdList(loopIdentifier(built)),
		}
	}

	// Asked of the seed and the walk, where the State is written.
	let raw = built === null ? heldRaw(carried, [...held, walk]) : false
	let tail = [
		walk,
		loopAssignment(
			answer,
			built === null
				? carriedAnswer(state, raw)
				: createdList(loopIdentifier(built)),
		),
	]

	return {
		statements: [
			...held,
			loopDeclaration("let", answer, null),
			...(stops ? [labelled(prefix, loopBlock(tail))] : tail),
		],
		answer: loopIdentifier(answer),
	}
}

// `List.map`: an Array built beside the walk and wrapped once at the end.
function mapWalk(
	prefix: string,
	driver: Extract<common.typedSimple.InlineLoopDriver, { kind: "map" }>,
	rewriting: Rewriting,
): InlinedWalk {
	let items = `${prefix}_items`
	let count = `${prefix}_count`
	let position = `${prefix}_position`
	let mapped = `${prefix}_mapped`
	let held = heldItems(
		items,
		count,
		rewriteExpression(driver.items, rewriting),
	)
	let body = inlinedCallback(
		driver.transform,
		[itemAt(items, position)],
		`${prefix}_body`,
		{
			kind: "answer",
			write: (answer, redirect) => [
				pushed(mapped, answer.value()),
				...breakOut(redirect),
			],
		},
		rewriting,
	)

	return {
		statements: [
			...held,
			loopDeclaration("const", mapped, {
				type: "ArrayExpression",
				elements: [],
			}),
			itemsWalk(count, position, [body]),
		],
		answer: createdList(loopIdentifier(mapped)),
	}
}

// `List.everyItem`: the same walk, keeping each item the check accepts. The
// item is bound, since both the check and the push read it.
function keepWalk(
	prefix: string,
	driver: Extract<common.typedSimple.InlineLoopDriver, { kind: "keep" }>,
	rewriting: Rewriting,
): InlinedWalk {
	let items = `${prefix}_items`
	let count = `${prefix}_count`
	let position = `${prefix}_position`
	let item = `${prefix}_item`
	let kept = `${prefix}_kept`
	let held = heldItems(
		items,
		count,
		rewriteExpression(driver.items, rewriting),
	)
	let body = inlinedCallback(
		driver.check,
		[loopIdentifier(item)],
		`${prefix}_body`,
		{
			kind: "answer",
			write: (answer, redirect) => [
				{
					type: "IfStatement",
					test: rawAnswer(answer, rewriting),
					consequent: pushed(kept, loopIdentifier(item)),
					alternate: null,
				},
				...breakOut(redirect),
			],
		},
		rewriting,
	)

	return {
		statements: [
			...held,
			loopDeclaration("const", kept, {
				type: "ArrayExpression",
				elements: [],
			}),
			itemsWalk(count, position, [
				loopDeclaration("const", item, itemAt(items, position)),
				body,
			]),
		],
		answer: createdList(loopIdentifier(kept)),
	}
}

// The Array a walk building its List in place pushes into, or null. See
// "Lists built in place" in DEVELOPMENT.md.
function builtArray(loop: common.typedSimple.InlineLoop): string | null {
	return loop.build === undefined ? null : `${loop.name}_built`
}

// The Array the walk starts with: a literal seed's own, or a copy of any
// other seed. See "Lists built in place" in DEVELOPMENT.md.
function ownedItems(
	seed: common.typedSimple.ExpressionNode,
	rewriting: Rewriting,
): estree.Expression {
	let literal = listLiteral(seed)

	if (literal !== null) {
		return {
			type: "ArrayExpression",
			elements: literal.map((value) =>
				rewriteExpression(value, rewriting),
			),
		}
	}

	return {
		type: "CallExpression",
		optional: false,
		callee: memberRead(loopIdentifier("List"), "ownItemsOf"),
		arguments: [rewriteExpression(seed, rewriting)],
	}
}

// The items a List Literal wrote, in either of its spellings, or null.
function listLiteral(
	node: common.typedSimple.ExpressionNode,
): Array<common.typedSimple.ExpressionNode> | null {
	if (node.nodeType === "ListValue") {
		return node.values
	}

	return node.nodeType === "Intrinsic" && node.kind === "direct-list"
		? node.values
		: null
}

// A whole List's items pushed onto an Array the caller owns.
function pushedItemsOf(
	list: estree.Expression,
	into: estree.Expression,
): estree.CallExpression {
	return {
		type: "CallExpression",
		optional: false,
		callee: memberRead(loopIdentifier("List"), "pushItemsOf"),
		arguments: [list, into],
	}
}

// A building walk's answer, written as its pushes. The Array is the State,
// so there is nothing to assign.
function builtTarget(built: string, rewriting: Rewriting): RedirectTarget {
	return {
		kind: "answer",
		write: (written, redirect) => [
			...builtAdditions(built, written.node, rewriting),
			...breakOut(redirect),
		],
	}
}

// The same for a body answering a `Step`. `#Done` boxes the Array once, or
// finishes with a value of its own.
function steppedBuiltTarget(
	prefix: string,
	built: string,
	answer: string,
	stop: () => void,
	rewriting: Rewriting,
): RedirectTarget {
	return {
		kind: "answer",
		write: (written, redirect) => {
			let step = stepConstruction(written.node)

			// `build-lists-in-place` declines a body whose `Step` is not
			// visible, since it would replace the State whole.
			if (step === null) {
				throw new Error(
					"Internal Compiler Error: a walk that builds its List in place answered with a Step the Compiler can not see being built.",
				)
			}

			if (!step.done) {
				return [
					...builtAdditions(built, step.value, rewriting),
					...breakOut(redirect),
				]
			}

			stop()

			if (!isListBuild(step.value)) {
				return [
					loopAssignment(
						answer,
						rewriteExpression(step.value, rewriting),
					),
					loopBreak(prefix),
				]
			}

			return [
				...builtAdditions(built, step.value, rewriting),
				loopAssignment(answer, createdList(loopIdentifier(built))),
				loopBreak(prefix),
			]
		},
	}
}

// One turn's additions as pushes, in order. A whole List written as a
// literal pushes its items directly.
function builtAdditions(
	built: string,
	node: common.typedSimple.ExpressionNode | null,
	rewriting: Rewriting,
): Array<estree.Statement> {
	if (node === null || !isListBuild(node)) {
		throw new Error(
			"Internal Compiler Error: a walk that builds its List in place answered with something other than a build.",
		)
	}

	return node.additions.flatMap((addition): Array<estree.Statement> => {
		if (!addition.contentsOf) {
			return [pushed(built, rewriteExpression(addition.value, rewriting))]
		}

		let literal = listLiteral(addition.value)

		if (literal === null) {
			return [
				{
					type: "ExpressionStatement",
					expression: pushedItemsOf(
						rewriteExpression(addition.value, rewriting),
						loopIdentifier(built),
					),
				},
			]
		}

		return literal.length === 0
			? []
			: [
					pushed(
						built,
						...literal.map((value) =>
							rewriteExpression(value, rewriting),
						),
					),
				]
	})
}

function isListBuild(
	node: common.typedSimple.ExpressionNode,
): node is common.typedSimple.ListBuildNode {
	return node.nodeType === "Intrinsic" && node.kind === "list-build"
}

// A body that binds one value and pushes it pushes the value directly. See
// "Lists built in place" in DEVELOPMENT.md.
function pushedWhereBound(
	body: Array<estree.Statement>,
): Array<estree.Statement> {
	let [binding, push] = body

	if (body.length !== 2 || binding === undefined || push === undefined) {
		return body
	}

	if (
		binding.type !== "VariableDeclaration" ||
		binding.declarations.length !== 1 ||
		push.type !== "ExpressionStatement" ||
		push.expression.type !== "CallExpression" ||
		push.expression.arguments.length !== 1 ||
		// Only the walk's own Array and its `push` move ahead of the Argument.
		push.expression.callee.type !== "MemberExpression" ||
		push.expression.callee.object.type !== "Identifier"
	) {
		return body
	}

	let bound = binding.declarations[0]!
	let argument = push.expression.arguments[0]!
	let init = bound.init ?? null

	if (
		init === null ||
		bound.id.type !== "Identifier" ||
		argument.type !== "Identifier" ||
		argument.name !== bound.id.name
	) {
		return body
	}

	return [
		{
			...push,
			expression: { ...push.expression, arguments: [init] },
		},
	]
}

// Whether a name is mentioned anywhere in the emitted body, which an elided
// List accumulator must not be.
function mentionsIdentifier(root: unknown, name: string): boolean {
	// Once per node, since a shared node would be walked once per path.
	return walkEstree(
		root,
		(node) => (isNamed(node, name) ? "stop" : undefined),
		{ sharedOnce: true },
	)
}

// A `Step` answer: `#Continue` assigns the State, `#Done` assigns the answer
// and breaks the walk. See "Step answers" in DEVELOPMENT.md.
function steppedTarget(
	prefix: string,
	state: string,
	answer: string,
	stop: () => void,
	rewriting: Rewriting,
): RedirectTarget {
	return {
		kind: "answer",
		write: (written, redirect) => {
			let step = stepConstruction(written.node)

			if (step !== null) {
				if (!step.done) {
					return [
						loopAssignment(
							state,
							rewriteExpression(step.value, rewriting),
						),
						...breakOut(redirect),
					]
				}

				stop()

				return [
					loopAssignment(
						answer,
						rewriteExpression(step.value, rewriting),
					),
					loopBreak(prefix),
				]
			}

			stop()

			// A block of its own, so two such answers in one body do not share
			// the held name.
			let held = `${prefix}_step`

			return [
				loopBlock([
					loopDeclaration("const", held, written.value()),
					{
						type: "IfStatement",
						test: {
							type: "BinaryExpression",
							operator: "===",
							left: typeKeyRead(loopIdentifier(held)),
							right: {
								type: "Literal",
								value: renderIdentity(doneTag, rewriting),
							},
						},
						consequent: loopBlock([
							loopAssignment(
								answer,
								memberRead(loopIdentifier(held), "value"),
							),
							loopBreak(prefix),
						]),
						alternate: null,
					},
					loopAssignment(
						state,
						memberRead(loopIdentifier(held), "state"),
					),
				]),
				...breakOut(redirect),
			]
		},
	}
}

// The builtin `Step`'s Cases: `#Done(x)` carries `value` and `#Continue(x)`
// carries `state`.
const doneTag = "Step#Done"
const continueTag = "Step#Continue"

// A `Step` the Compiler can see being built, as a `CaseValue` or as the
// `direct-case` `collapse-construction` makes of one, or null.
function stepConstruction(
	node: common.typedSimple.ExpressionNode | null,
): { done: boolean; value: common.typedSimple.ExpressionNode } | null {
	if (node === null) {
		return null
	}

	if (node.nodeType === "CaseValue") {
		return node.value !== null && node.value.nodeType === "RecordValue"
			? stepPayload(node.tag, node.value.members)
			: null
	}

	if (
		node.nodeType === "Intrinsic" &&
		node.kind === "direct-case" &&
		node.payload === null
	) {
		return stepPayload(node.tag, node.members)
	}

	return null
}

// A `Step` payload's one member. A payload with any other member is refused,
// since dropping the Case would drop that member's evaluation.
function stepPayload(
	tag: string,
	members: Record<string, common.typedSimple.ExpressionNode>,
): { done: boolean; value: common.typedSimple.ExpressionNode } | null {
	let names = Object.keys(members)

	if (names.length !== 1) {
		return null
	}

	let done = members["value"]
	let carried = members["state"]

	if (tag === doneTag && done !== undefined) {
		return { done: true, value: done }
	}

	if (tag === continueTag && carried !== undefined) {
		return { done: false, value: carried }
	}

	return null
}

// What a body reads in place of `<first Parameter>.value`, and the binding
// that name needs, emitted only where the swap is taken.
type UnboxedArgument = {
	read: string
	binding: Array<estree.Statement>
}

// One callback's body where the call to it was, its Parameters bound as
// `const`s. See "Callbacks" in DEVELOPMENT.md.
function inlinedCallback(
	callback: common.typedSimple.InlineLoopCallback,
	args: Array<estree.Expression>,
	label: string,
	result: RedirectTarget,
	rewriting: Rewriting,
	{
		unboxable = null,
		carried = null,
		dropped = null,
	}: {
		unboxable?: UnboxedArgument | null
		carried?: CarriedState | null
		dropped?: number | null
	} = {},
): estree.Statement {
	let broke = false
	let body = withNamespaceScope(
		(rewriting) => [
			...callback.parameters.flatMap(
				(parameter, index): Array<estree.Statement> =>
					index === dropped
						? []
						: [
								{
									type: "VariableDeclaration",
									kind: "const",
									declarations: [
										{
											type: "VariableDeclarator",
											id: rewriteIdentifier(parameter),
											init: args[index]!,
										},
									],
								},
							],
			),
			...redirectedStatements(
				callback.body,
				{
					result,
					label,
					// The body is the block, so its last answer needs no `break`.
					isTail: true,
					broke: () => {
						broke = true
					},
				},
				rewriting,
			),
		],
		rewriting,
	)
	let first = callback.parameters[0]
	// One `const` fewer where the accumulator's was elided.
	let bound = callback.parameters.length - (dropped === null ? 0 : 1)
	// The body's own Statements, taken before any swap reshapes `body`.
	let statements = body.slice(bound)

	// The accumulator of a List built in place is not bound, so a surviving
	// mention is a compiler bug.
	if (dropped !== null) {
		let accumulator = callback.parameters[dropped]

		if (
			accumulator !== undefined &&
			mentionsIdentifier(statements, rewriteIdentifier(accumulator).name)
		) {
			throw new Error(
				`Internal Compiler Error: the accumulator '${accumulator.name}' of a walk that builds its List in place is still mentioned by the emitted body — every mention should have been a build.`,
			)
		}
	}

	// The State is swapped by the walk, which may hand it to two bodies.
	if (carried !== null) {
		let held = callback.parameters[carried.parameter]

		if (held !== undefined) {
			carried.bodies.push({
				parameter: rewriteIdentifier(held).name,
				statements,
			})
		}
	}

	// The counter's Integer is never built where the body only reads its
	// value. See "Unboxed counters and States" in DEVELOPMENT.md.
	if (unboxable !== null && first !== undefined) {
		let name = rewriteIdentifier(first).name

		if (!mentionsBeyondValue(statements, name)) {
			replaceValueReads(statements, name, unboxable.read)
			body = [
				...unboxable.binding,
				...body.slice(1, bound),
				...statements,
			]
		}
	}

	// Last, on the Statements as they will be emitted.
	if (dropped !== null) {
		body = pushedWhereBound(body)
	}

	return broke ? labelled(label, loopBlock(body)) : loopBlock(body)
}

// A walk's State that may be held raw. `bodies` holds each receiving
// callback's Parameter name and Statements; `answer` is a `Step` walk's answer
// slot. See "Unboxed counters and States" in DEVELOPMENT.md.
type CarriedState = {
	name: string
	answer: string | null
	parameter: number
	bodies: Array<{ parameter: string; statements: Array<estree.Statement> }>
}

// A State that may be held raw, or null. Its Type must be exactly Integer in
// every receiving body.
function carriedInteger(
	name: string,
	answer: string | null,
	parameter: number,
	callbacks: Array<common.typedSimple.InlineLoopCallback>,
): CarriedState | null {
	return callbacks.every(
		(callback) => callback.parameters[parameter]?.type.kind === "Integer",
	)
		? { name, answer, parameter, bodies: [] }
		: null
}

// Decides and performs the State swap, answering whether the State is held
// raw. See "Unboxed counters and States" in DEVELOPMENT.md.
function heldRaw(
	state: CarriedState | null,
	statements: Array<estree.Statement>,
): boolean {
	if (state === null) {
		return false
	}

	let slots =
		state.answer === null ? [state.name] : [state.name, state.answer]

	for (let body of state.bodies) {
		if (mentionsBeyondValue(body.statements, body.parameter, slots)) {
			return false
		}
	}

	if (
		mentionsBeyondWrites(
			statements,
			state.name,
			state.bodies.map((body) => body.parameter),
		)
	) {
		return false
	}

	unboxWrites(statements, state.name)

	for (let body of state.bodies) {
		if (state.answer !== null) {
			boxedAnswers(body.statements, state.answer, body.parameter)
		}

		replaceValueReads(body.statements, body.parameter, body.parameter)
	}

	return true
}

// How a walk answers with its State: boxed once with `createInteger` where
// it was held raw.
function carriedAnswer(state: string, raw: boolean): estree.Expression {
	return raw ? exitBox(loopIdentifier(state)) : loopIdentifier(state)
}

// Unboxes every write of a name: its declaration and its plain assignments.
function unboxWrites(root: unknown, name: string): void {
	walkEstree(root, (node) => {
		let written = writtenValue(node, name)

		if (written !== null) {
			node[written] = unboxedInteger(node[written] as estree.Expression)
		}
	})
}

// The key holding the value a node writes to a name, or null. A compound
// assignment is never unboxed.
function writtenValue(
	record: Record<string, unknown>,
	name: string,
): "init" | "right" | null {
	let type = record["type"]

	if (type === "VariableDeclarator") {
		return isNamed(record["id"], name) && record["init"] !== null
			? "init"
			: null
	}

	return type === "AssignmentExpression" &&
		record["operator"] === "=" &&
		isNamed(record["left"], name)
		? "right"
		: null
}

function isNamed(node: unknown, name: string): boolean {
	if (node === null || typeof node !== "object") {
		return false
	}

	let record = node as Record<string, unknown>

	return record["type"] === "Identifier" && record["name"] === name
}

// Whether a name is mentioned anywhere other than as `<name>.value`, keys
// included. `slots` admits the name written whole into one of the walk's slots.
function mentionsBeyondValue(
	root: unknown,
	name: string,
	slots: ReadonlyArray<string> = [],
): boolean {
	return walkEstree(root, (node) => {
		if (isValueRead(node, name)) {
			return "skip"
		}

		if (
			isNamed(node["right"], name) &&
			slots.some((slot) => writtenValue(node, slot) === "right")
		) {
			return "skip"
		}

		if (isNamed(node, name)) {
			return "stop"
		}

		return undefined
	})
}

// Whether the slot is mentioned other than in the writes `unboxWrites`
// rewrites and the `const` binding a body's Parameter to it.
function mentionsBeyondWrites(
	root: unknown,
	name: string,
	parameters: ReadonlyArray<string>,
): boolean {
	let mentions = (subtree: unknown): boolean =>
		walkEstree(subtree, (node) => {
			let written = writtenValue(node, name)

			// Only the written value; the write itself is `unboxWrites`'s.
			if (written !== null) {
				return mentions(node[written]) ? "stop" : "skip"
			}

			if (
				node["type"] === "VariableDeclarator" &&
				isNamed(node["init"], name) &&
				parameters.some((parameter) => isNamed(node["id"], parameter))
			) {
				return "skip"
			}

			if (isNamed(node, name)) {
				return "stop"
			}

			return undefined
		})

	return mentions(root)
}

// Boxes `<- #Done(carried)` where it writes the answer slot, which holds
// Integers. It runs once per walk.
function boxedAnswers(root: unknown, answer: string, name: string): void {
	walkEstree(root, (node) => {
		if (
			writtenValue(node, answer) === "right" &&
			isNamed(node["right"], name)
		) {
			node["right"] = createdInteger(node["right"] as estree.Expression)

			return "skip"
		}

		return undefined
	})
}

// Replaces every `<name>.value` with a read of `held`, in place, from the
// parent node.
function replaceValueReads(root: unknown, name: string, held: string): void {
	walkEstree(root, (node, container, key) => {
		if (container !== null && key !== null && isValueRead(node, name)) {
			;(container as Record<string | number, unknown>)[key] =
				loopIdentifier(held)

			return "skip"
		}

		return undefined
	})
}

function isValueRead(node: unknown, name: string): boolean {
	if (node === null || typeof node !== "object") {
		return false
	}

	let record = node as Record<string, unknown>
	let object = record["object"] as Record<string, unknown> | undefined
	let property = record["property"] as Record<string, unknown> | undefined

	return (
		record["type"] === "MemberExpression" &&
		record["computed"] === false &&
		record["optional"] !== true &&
		object?.["type"] === "Identifier" &&
		object["name"] === name &&
		property?.["type"] === "Identifier" &&
		property["name"] === "value"
	)
}

// A List walk's items and their count, read once. See "List walks" in
// DEVELOPMENT.md.
function heldItems(
	items: string,
	count: string,
	expression: estree.Expression,
): Array<estree.VariableDeclaration> {
	return [
		loopDeclaration("const", items, materialisedRead(expression)),
		loopDeclaration(
			"const",
			count,
			memberRead(loopIdentifier(items), "length"),
		),
	]
}

// A `for` over the positions of a List's Array, up to the count `heldItems`
// read.
function itemsWalk(
	count: string,
	position: string,
	body: Array<estree.Statement>,
): estree.Statement {
	return {
		type: "ForStatement",
		init: loopDeclaration("let", position, { type: "Literal", value: 0 }),
		test: {
			type: "BinaryExpression",
			operator: "<",
			left: loopIdentifier(position),
			right: loopIdentifier(count),
		},
		update: {
			type: "UpdateExpression",
			operator: "++",
			prefix: false,
			argument: loopIdentifier(position),
		},
		body: loopBlock(body),
	}
}

function itemAt(items: string, position: string): estree.MemberExpression {
	return {
		type: "MemberExpression",
		optional: false,
		computed: true,
		object: loopIdentifier(items),
		property: loopIdentifier(position),
	}
}

// The raw boolean a predicate's answer decides by. A Boolean built from a
// JavaScript test answers that test.
function rawAnswer(
	answer: LoopAnswer,
	rewriting: Rewriting,
): estree.Expression {
	let node = answer.node

	return node !== null &&
		node.nodeType === "Intrinsic" &&
		node.kind === "essence-boolean"
		? rewriteExpression(node.value, rewriting)
		: valueRead(answer.value())
}

function negatedAnswer(test: estree.Expression): estree.Expression {
	return {
		type: "UnaryExpression",
		operator: "!",
		prefix: true,
		argument: test,
	}
}

// A literal constructor, read off the runtime Namespace import.
export function createdInteger(value: estree.Expression): estree.Expression {
	return {
		type: "CallExpression",
		optional: false,
		callee: memberRead(loopIdentifier("Integer"), "createInteger"),
		arguments: [value],
	}
}

// Whether a bound is an Integer Literal held as a number, read through a
// pooled reference. Anything else is decided at run time.
function safeBound(node: common.typedSimple.ExpressionNode): boolean {
	if (node.nodeType === "Intrinsic" && node.kind === "pooled-reference") {
		return safeBound(node.value)
	}

	if (node.nodeType !== "IntegerValue") {
		return false
	}

	let held = BigInt(decimalDigits(node.value))

	return held >= -BigInt(SAFE_INTEGER) && held <= BigInt(SAFE_INTEGER)
}

// One step of a number counter, up or down by one.
function steppedBy(descending: boolean): estree.Expression {
	return numberLiteral(descending ? -1 : 1)
}

// One step of a bigint counter.
function countLiteral(value: bigint): estree.BigIntLiteral {
	return { type: "Literal", bigint: value.toString(), value }
}

// The turn's counter in its canonical representation, for an unboxed body.
// See "Counted walks" in DEVELOPMENT.md.
function canonicalCounter(
	held: string,
	index: string,
	escaped: string,
): estree.Statement {
	return loopDeclaration("const", held, {
		type: "ConditionalExpression",
		test: loopIdentifier(escaped),
		consequent: {
			type: "CallExpression",
			optional: false,
			callee: memberRead(loopIdentifier("Integer"), "canonical"),
			arguments: [loopIdentifier(index)],
		},
		alternate: loopIdentifier(index),
	})
}

function createdList(value: estree.Expression): estree.Expression {
	return {
		type: "CallExpression",
		optional: false,
		callee: memberRead(loopIdentifier("List"), "createList"),
		arguments: [value],
	}
}

// The one Array a List's items live in, through the runtime's
// `List.materialise`.
function materialisedRead(list: estree.Expression): estree.Expression {
	return {
		type: "CallExpression",
		optional: false,
		callee: memberRead(loopIdentifier("List"), "materialise"),
		arguments: [list],
	}
}

function pushed(
	array: string,
	...values: Array<estree.Expression>
): estree.Statement {
	return {
		type: "ExpressionStatement",
		expression: {
			type: "CallExpression",
			optional: false,
			callee: memberRead(loopIdentifier(array), "push"),
			arguments: values,
		},
	}
}

// A name an inlined loop binds, emitted as it is. It comes from the loop's
// prefix, which contains `_`.
export function loopIdentifier(name: string): estree.Identifier {
	return { type: "Identifier", name }
}

export function loopDeclaration(
	kind: "let" | "const",
	name: string,
	init: estree.Expression | null,
): estree.VariableDeclaration {
	return {
		type: "VariableDeclaration",
		kind,
		declarations: [
			{
				type: "VariableDeclarator",
				id: loopIdentifier(name),
				init,
			},
		],
	}
}

export function loopAssignment(
	name: string,
	value: estree.Expression,
): estree.Statement {
	return {
		type: "ExpressionStatement",
		expression: {
			type: "AssignmentExpression",
			operator: "=",
			left: loopIdentifier(name),
			right: value,
		},
	}
}

function loopBreak(label: string): estree.Statement {
	return { type: "BreakStatement", label: loopIdentifier(label) }
}

function labelled(label: string, body: estree.Statement): estree.Statement {
	return { type: "LabeledStatement", label: loopIdentifier(label), body }
}

function loopBlock(body: Array<estree.Statement>): estree.BlockStatement {
	return { type: "BlockStatement", body }
}

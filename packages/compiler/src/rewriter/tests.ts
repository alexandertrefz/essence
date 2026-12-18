// A Program's tests section, emitted as the entry points a test runner calls.
// See "Test bodies" in DEVELOPMENT.md.

import type { common } from "@essence-lang/interfaces"
import type * as estree from "estree"

import { writtenName } from "../helpers/names"
import { escapeName } from "./names"
import { hoistedCoverageCounter } from "./providedMethods"
import {
	calledWrapper,
	contextIdentifier,
	futureModule,
	handlerTest,
	holdsAwait,
	memberKey,
	memberRead,
	numberLiteral,
	rewriteBlockStatement,
	rewriteCompletingBlock,
	rewriteExpression,
	rewriteStatements,
	selfIdentifier,
	valueRead,
	withStatementLocation,
} from "./rewrite"
import { renderIdentity, type Rewriting, withNamespaceScope } from "./rewriting"

// The test runtime's import name and the name of a test's context, both in
// `compilerOwnedNames`.
export const TESTING_MODULE = "$testing"
const TEST_CONTEXT = "$context"

// What a bundle exports so a runner reaches every Module's tests. It comes
// from inside the bundle, whose runtime owns its values' Type key.
const TEST_ENTRY_POINTS = "$tests"

function testingModule(): estree.Identifier {
	return { type: "Identifier", name: TESTING_MODULE }
}

function testContext(): estree.Identifier {
	return { type: "Identifier", name: TEST_CONTEXT }
}

function testingCall(
	name: string,
	args: Array<estree.Expression>,
): estree.CallExpression {
	return {
		type: "CallExpression",
		optional: false,
		callee: memberRead(testingModule(), name),
		arguments: args,
	}
}

// A test body's `printed`, asked of the running test where it is read.
export function printedRead(): estree.CallExpression {
	return testingCall("printed", [testContext()])
}

// The `tests` block as one call registering the Module's manifest. Its `run`
// evaluates the setup a selected test sees afresh, then that test.
export function rewriteTestsSection(
	section: common.typedSimple.TestsSectionNode,
	rewriting: Rewriting,
): Array<estree.Statement> {
	return [
		{
			type: "ExpressionStatement",
			expression: testingCall("register", [
				{
					type: "ObjectExpression",
					properties: [
						property("module", literalOrNull(section.module)),
						property("spans", testSpans(section.spans)),
						property("tests", testManifest(section.tests)),
						property("run", sectionRun(section, rewriting)),
					],
				},
			]),
		},
	]
}

// The section as a Function of the per-test context, `async` exactly where
// something inside it waits.
function sectionRun(
	section: common.typedSimple.TestsSectionNode,
	rewriting: Rewriting,
): estree.ArrowFunctionExpression {
	let run: estree.ArrowFunctionExpression = {
		type: "ArrowFunctionExpression",
		expression: false,
		params: [testContext()],
		body: {
			type: "BlockStatement",
			body: withNamespaceScope(
				(rewriting) => rewriteTestsNodes(section.nodes, rewriting),
				rewriting,
			),
		},
	}

	if (holdsAwait(run.body)) {
		run.async = true
	}

	return run
}

// One Scope's run of Nodes. A suite gets a block of its own, so its Constants
// stay inside it and may shadow the section's.
function rewriteTestsNodes(
	nodes: Array<common.typedSimple.TestsNode>,
	rewriting: Rewriting,
): Array<estree.Statement> {
	return nodes.flatMap((node) => {
		if (node.nodeType === "TestEntry") {
			// In Argument order, so pooled constants are numbered in that order.
			let name = testName(node.name, rewriting)
			let body = testBody(node.body, rewriting)

			return withStatementLocation(
				[
					{
						type: "ExpressionStatement",
						// A benchmark is the same call through `benchmark`, whose
						// runtime times the body.
						expression: awaitedRegistration(
							testingCall(
								node.benchmark ? "benchmark" : "entry",
								[
									testContext(),
									numberLiteral(node.index),
									name,
									hosted(node.host, body, rewriting),
								],
							),
							body,
						),
					},
				],
				node.position,
				rewriting,
			)
		}

		if (node.nodeType === "TestRows") {
			let rowName: estree.Expression =
				node.name === null
					? { type: "Literal", value: null }
					: rowClosure(node.binding, [
							...node.bindings.flatMap((binding) =>
								rewriteStatements(binding, rewriting),
							),
							{
								type: "ReturnStatement",
								argument: rewriteExpression(
									node.name,
									rewriting,
								),
							},
						])
			let rowBody = rowClosure(node.binding, [
				...node.bindings.flatMap((binding) =>
					rewriteStatements(binding, rewriting),
				),
				...rewriteBlockStatement(node.body, rewriting).body,
			])
			let rows: estree.Expression = {
				type: "ArrayExpression",
				elements: node.rows.map((row) =>
					rewriteExpression(row, rewriting),
				),
			}

			return withStatementLocation(
				[
					{
						type: "ExpressionStatement",
						// Benchmark rows go through `benchmarkRows`.
						expression: awaitedRegistration(
							testingCall(
								node.benchmark ? "benchmarkRows" : "rows",
								[
									testContext(),
									numberLiteral(node.first),
									rows,
									rowName,
									hosted(node.host, rowBody, rewriting),
								],
							),
							rowBody,
						),
					},
				],
				node.position,
				rewriting,
			)
		}

		if (node.nodeType === "TestProperties") {
			return withStatementLocation(
				[
					{
						type: "ExpressionStatement",
						expression: testingCall("properties", [
							testContext(),
							numberLiteral(node.index),
							node.name === null
								? { type: "Literal", value: null }
								: rewriteExpression(node.name, rewriting),
							{
								type: "ArrayExpression",
								elements: node.parameters.map((parameter) => ({
									type: "ObjectExpression",
									properties: [
										property("name", {
											type: "Literal",
											value: parameter.name,
										}),
										property(
											"generator",
											testGenerator(
												parameter.generator,
												rewriting,
											),
										),
									],
								})),
							},
							hosted(
								node.host,
								{
									type: "ArrowFunctionExpression",
									expression: false,
									params: node.parameters.map(
										(parameter) => ({
											type: "Identifier",
											name: escapeName(
												writtenName(parameter.name),
											),
										}),
									),
									body: rewriteBlockStatement(
										node.body,
										rewriting,
									),
								},
								rewriting,
							),
						]),
					},
				],
				node.position,
				rewriting,
			)
		}

		if (node.nodeType === "TestScope") {
			// A call rather than a block, so the runtime can skip a suite the
			// running test is not in.
			let held: estree.ArrowFunctionExpression = {
				type: "ArrowFunctionExpression",
				expression: false,
				params: [],
				body: {
					type: "BlockStatement",
					body: withNamespaceScope(
						(rewriting) => rewriteTestsNodes(node.nodes, rewriting),
						rewriting,
					),
				},
			}

			return [
				{
					type: "ExpressionStatement",
					expression: awaitedRegistration(
						testingCall("scope", [
							testContext(),
							numberLiteral(node.first),
							numberLiteral(node.last),
							hosted(node.host, held, rewriting),
						]),
						held,
					),
				},
			]
		}

		return rewriteStatements(node, rewriting)
	})
}

// A generator as plain data, but for the leaves that carry an Expression,
// which become closures of the one name they bind.
function testGenerator(
	generator: common.typedSimple.TestGenerator,
	rewriting: Rewriting,
): estree.Expression {
	let properties: Array<estree.Property> = [
		property("kind", { type: "Literal", value: generator.kind }),
	]

	switch (generator.kind) {
		case "list":
			properties.push(
				property("item", testGenerator(generator.item, rewriting)),
			)

			break
		case "dictionary":
			properties.push(
				property("key", testGenerator(generator.key, rewriting)),
				property("value", testGenerator(generator.value, rewriting)),
			)

			// The key witness every drawn Dictionary is built through, where
			// one was resolved.
			if (generator.keyConformance !== undefined) {
				properties.push(
					property(
						"keyConformance",
						rewriteExpression(generator.keyConformance, rewriting),
					),
				)
			}

			break
		case "record":
			properties.push(
				property(
					"members",
					testGeneratorMembers(generator.members, rewriting),
				),
			)

			break
		case "case":
			properties.push(
				// Through `renderIdentity`, as `createCase` stamps it.
				property("tag", {
					type: "Literal",
					value: renderIdentity(generator.tag, rewriting),
				}),
				property(
					"members",
					testGeneratorMembers(generator.members, rewriting),
				),
			)

			break
		case "union":
			properties.push(
				property("members", {
					type: "ArrayExpression",
					elements: generator.members.map((member) =>
						testGenerator(member, rewriting),
					),
				}),
			)

			break
		case "recursive":
			properties.push(
				property("name", { type: "Literal", value: generator.name }),
				property("body", testGenerator(generator.body, rewriting)),
			)

			break
		case "recurse":
			properties.push(
				property("name", { type: "Literal", value: generator.name }),
			)

			break
		case "refined":
			properties.push(
				property("name", { type: "Literal", value: generator.name }),
				property("base", testGenerator(generator.base, rewriting)),
				property("checks", {
					type: "ArrayExpression",
					elements: generator.checks.map((check) =>
						generatorClosure(generator.binding, check, rewriting),
					),
				}),
				property("narrowing", testNarrowing(generator.narrowing)),
			)

			break
		case "generated":
			properties.push(
				property("name", { type: "Literal", value: generator.name }),
				property(
					"generate",
					generatorClosure(
						generator.binding,
						generator.call,
						rewriting,
					),
				),
				// Always emitted: without a written `shrink`, the Protocol's
				// provided one answers an empty List.
				property(
					"shrink",
					generatorClosure(
						generator.shrinkBinding,
						generator.shrink,
						rewriting,
					),
				),
			)

			break
		default:
			break
	}

	return { type: "ObjectExpression", properties }
}

function testGeneratorMembers(
	members: Array<common.typedSimple.TestGeneratorMember>,
	rewriting: Rewriting,
): estree.ArrayExpression {
	return {
		type: "ArrayExpression",
		elements: members.map((member) => ({
			type: "ObjectExpression",
			properties: [
				property("name", { type: "Literal", value: member.name }),
				property(
					"generator",
					testGenerator(member.generator, rewriting),
				),
			],
		})),
	}
}

function testNarrowing(
	narrowing: common.typedSimple.TestNarrowing,
): estree.ObjectExpression {
	let properties: Array<estree.Property> = []

	for (let [name, value] of Object.entries(narrowing)) {
		properties.push(
			property(
				name,
				Array.isArray(value)
					? {
							type: "ArrayExpression",
							elements: value.map((entry) => ({
								type: "Literal" as const,
								value: entry,
							})),
						}
					: { type: "Literal", value },
			),
		)
	}

	return { type: "ObjectExpression", properties }
}

function generatorClosure(
	binding: string,
	value: common.typedSimple.ExpressionNode,
	rewriting: Rewriting,
): estree.Expression {
	return {
		type: "ArrowFunctionExpression",
		expression: true,
		params: [
			{ type: "Identifier", name: escapeName(writtenName(binding)) },
		],
		body: rewriteExpression(value, rewriting),
	}
}

// A Function of the row, for a table test's name or body, so only the
// running row is evaluated.
function rowClosure(
	binding: string,
	body: Array<estree.Statement>,
): estree.ArrowFunctionExpression {
	return {
		type: "ArrowFunctionExpression",
		expression: false,
		params: [
			{ type: "Identifier", name: escapeName(writtenName(binding)) },
		],
		body: { type: "BlockStatement", body },
	}
}

// An item's interpolated name, or `null` for a plain one in the manifest.
function testName(
	name: common.typedSimple.ExpressionNode | null,
	rewriting: Rewriting,
): estree.Expression {
	return name === null
		? { type: "Literal", value: null }
		: rewriteExpression(name, rewriting)
}

// A test's or a suite's Function run under the capabilities its `with` gave,
// through `withHost`. The values are read at each call, and the wrapper takes
// the Parameters, so the Function it hands on closes over them. Registration
// still asks the inner Function whether it waits.
function hosted(
	host: Array<common.typedSimple.TestHostBinding>,
	run: estree.ArrowFunctionExpression,
	rewriting: Rewriting,
): estree.ArrowFunctionExpression {
	if (host.length === 0) {
		return run
	}

	let params = run.params

	run.params = []

	return {
		type: "ArrowFunctionExpression",
		expression: true,
		params,
		body: {
			type: "CallExpression",
			optional: false,
			callee: memberRead(
				{ type: "Identifier", name: "$host" },
				"withHost",
			),
			arguments: [
				{
					type: "ObjectExpression",
					properties: host.map((binding) =>
						property(
							binding.name,
							rewriteExpression(binding.value, rewriting),
						),
					),
				},
				run,
			],
		},
	}
}

// A test body with a context of its own, aborted when the body settles,
// where the body uses one. See "Test bodies" in DEVELOPMENT.md.
function testBody(
	body: Array<common.typedSimple.ImplementationNode>,
	rewriting: Rewriting,
): estree.ArrowFunctionExpression {
	let { block, taken } = rewriteCompletingBlock(body, rewriting)

	if (!taken) {
		return {
			type: "ArrowFunctionExpression",
			expression: false,
			params: [],
			body: block,
		}
	}

	return {
		type: "ArrowFunctionExpression",
		expression: false,
		params: [],
		body: {
			type: "BlockStatement",
			body: [
				{
					type: "VariableDeclaration",
					kind: "let",
					declarations: [
						{
							type: "VariableDeclarator",
							id: contextIdentifier(),
							init: {
								type: "CallExpression",
								optional: false,
								callee: memberRead(futureModule(), "root"),
								arguments: [],
							},
						},
					],
				},
				{
					type: "TryStatement",
					block,
					finalizer: {
						type: "BlockStatement",
						body: [
							{
								type: "ExpressionStatement",
								expression: {
									type: "CallExpression",
									optional: false,
									callee: memberRead(
										memberRead(
											contextIdentifier(),
											"controller",
										),
										"abort",
									),
									arguments: [],
								},
							},
						],
					},
				},
			],
		},
	}
}

// A registration call, made `async` and awaited only where the Function it
// registers awaits. See "Test bodies" in DEVELOPMENT.md.
function awaitedRegistration(
	call: estree.CallExpression,
	handed: estree.ArrowFunctionExpression,
): estree.Expression {
	if (!holdsAwait(handed.body)) {
		return call
	}

	handed.async = true

	return { type: "AwaitExpression", argument: call }
}

// The span table, indexed by point id, so a reader of an event needs no
// compiler.
function testSpans(
	spans: Array<common.typedSimple.TestSpan>,
): estree.ArrayExpression {
	return {
		type: "ArrayExpression",
		elements: spans.map((span) => ({
			type: "ObjectExpression",
			properties: [
				property("start", cursorObject(span.position.start)),
				property("end", cursorObject(span.position.end)),
				property("source", { type: "Literal", value: span.source }),
			],
		})),
	}
}

function testManifest(
	tests: Array<common.typedSimple.TestManifestEntry>,
): estree.ArrayExpression {
	return {
		type: "ArrayExpression",
		elements: tests.map((entry) => ({
			type: "ObjectExpression",
			properties: [
				property("id", { type: "Literal", value: entry.id }),
				property("name", { type: "Literal", value: entry.name }),
				property("interpolated", {
					type: "Literal",
					value: entry.interpolated,
				}),
				property("row", {
					type: "Literal",
					value: entry.row,
				}),
				property("suitePath", {
					type: "ArrayExpression",
					elements: entry.suitePath.map((step) => ({
						type: "Literal" as const,
						value: step,
					})),
				}),
				property("tags", {
					type: "ArrayExpression",
					elements: entry.tags.map((tag) => ({
						type: "Literal" as const,
						value: tag,
					})),
				}),
				property("focused", { type: "Literal", value: entry.focused }),
				property("skipped", literalOrNull(entry.skipped)),
				property("benchmark", {
					type: "Literal",
					value: entry.benchmark,
				}),
				property("cases", { type: "Literal", value: entry.cases }),
				property("key", { type: "Literal", value: entry.key }),
				property("position", rangeObject(entry.position)),
				property("keywordPosition", rangeObject(entry.keywordPosition)),
			],
		})),
	}
}

function rangeObject(position: common.Position): estree.ObjectExpression {
	return {
		type: "ObjectExpression",
		properties: [
			property("start", cursorObject(position.start)),
			property("end", cursorObject(position.end)),
		],
	}
}

function cursorObject(cursor: common.Cursor): estree.ObjectExpression {
	return {
		type: "ObjectExpression",
		properties: [
			property("line", numberLiteral(cursor.line)),
			property("column", numberLiteral(cursor.column)),
		],
	}
}

function literalOrNull(value: string | null): estree.Expression {
	return { type: "Literal", value }
}

function property(name: string, value: estree.Expression): estree.Property {
	return {
		type: "Property",
		kind: "init",
		method: false,
		shorthand: false,
		computed: false,
		key: memberKey(name),
		value,
	}
}

// The test entry points the entry Module exports whenever any Module of the
// graph declared a test.
export function testEntryPointsExport(): estree.ExportNamedDeclaration {
	return {
		type: "ExportNamedDeclaration",
		declaration: {
			type: "VariableDeclaration",
			kind: "const",
			declarations: [
				{
					type: "VariableDeclarator",
					id: { type: "Identifier", name: TEST_ENTRY_POINTS },
					init: memberRead(testingModule(), "entryPoints"),
				},
			],
		},
		specifiers: [],
		attributes: [],
	}
}

// The name of a Module's coverage counter, a closure over the Module's own
// counts that every counter in the body calls.
const COVERAGE_COUNTER = "$cover"

function coverageCounter(): estree.Identifier {
	return { type: "Identifier", name: COVERAGE_COUNTER }
}

// Binds the counter by registering the Module's table of points, which says
// what each counter means. It stands above every instrumented Statement. A
// Module that declares provided Methods hoists it, as they do.
export function coverageHead(
	section: common.typedSimple.CoverageSectionNode,
	modulePath: string | null,
	hoisted: boolean = false,
): Array<estree.Statement> {
	let counters = testingCall("counters", [
		{
			type: "ObjectExpression",
			properties: [
				property("module", literalOrNull(modulePath)),
				property("points", coveragePoints(section.points)),
				property("choices", coverageChoices(section.choices)),
			],
		},
	])

	return hoisted
		? hoistedCoverageCounter(COVERAGE_COUNTER, counters)
		: [
				{
					type: "VariableDeclaration",
					kind: "const",
					declarations: [
						{
							type: "VariableDeclarator",
							id: coverageCounter(),
							init: counters,
						},
					],
				},
			]
}

function coveragePoints(
	points: Array<common.typedSimple.CoveragePoint>,
): estree.ArrayExpression {
	return {
		type: "ArrayExpression",
		elements: points.map((point) => ({
			type: "ObjectExpression",
			properties: [
				property("kind", { type: "Literal", value: point.kind }),
				property("label", { type: "Literal", value: point.label }),
				property("scope", { type: "Literal", value: point.scope }),
				property("position", rangeObject(point.position)),
				property("refinement", {
					type: "Literal",
					value: point.refinement,
				}),
				property("tag", literalOrNull(point.tag)),
			],
		})),
	}
}

function coverageChoices(
	choices: Array<common.typedSimple.CoverageChoice>,
): estree.ArrayExpression {
	return {
		type: "ArrayExpression",
		elements: choices.map((choice) => ({
			type: "ObjectExpression",
			properties: [
				property("name", { type: "Literal", value: choice.name }),
				property("cases", {
					type: "ArrayExpression",
					elements: choice.cases.map((tag) => ({
						type: "Literal" as const,
						value: tag,
					})),
				}),
				property("position", rangeObject(choice.position)),
			],
		})),
	}
}

// One counter: alone, around a value it passes through, or, where it `leads`,
// counting before the value is built.
export function rewriteCoverageCounter(
	node: common.typedSimple.CoverageCounterNode,
	rewriting: Rewriting,
): estree.Expression {
	let count = (
		args: Array<estree.Expression>,
	): estree.SimpleCallExpression => ({
		type: "CallExpression",
		optional: false,
		callee: coverageCounter(),
		arguments: args,
	})
	let point = numberLiteral(node.point)

	if (node.value === null) {
		return count([point])
	}

	let value = rewriteExpression(node.value, rewriting)

	return node.leads
		? { type: "SequenceExpression", expressions: [count([point]), value] }
		: count([point, value])
}

// An instrumented point, answering the value it recorded. A `probe` records
// into the test's buffer rather than the next assertion's.
export function rewriteTestTrace(
	node: common.typedSimple.TestTraceNode,
	rewriting: Rewriting,
): estree.Expression {
	return testingCall(node.kind === "probe" ? "probe" : "trace", [
		testContext(),
		numberLiteral(node.point),
		rewriteExpression(node.value, rewriting),
	])
}

// One call for either form. A failed `require` unwinds the test through the
// runtime, since a `return` inside a Match's wrapper would only end the wrapper.
export function rewriteTestAssertion(
	node: common.typedSimple.TestAssertionStatementNode,
	rewriting: Rewriting,
): estree.Statement {
	// A snapshot hands the runtime the rendered text, its slot and what the
	// slot holds now; only the run knows the stored snapshot.
	if (node.snapshot !== null) {
		return {
			type: "ExpressionStatement",
			expression: testingCall("snapshotted", [
				testContext(),
				numberLiteral(node.point),
				{ type: "Literal", value: node.form },
				{
					type: "ObjectExpression",
					properties: [
						property("name", literalOrNull(node.snapshot.name)),
						property(
							"recorded",
							literalOrNull(node.snapshot.recorded),
						),
						property("slot", numberLiteral(node.snapshot.slot)),
					],
				},
				rewriteExpression(node.value, rewriting),
			]),
		}
	}

	return {
		type: "ExpressionStatement",
		expression: testingCall(
			{ expect: "expected", require: "required", constant: "taken" }[
				node.form
			],
			[
				testContext(),
				numberLiteral(node.point),
				assertionTest(node, rewriting),
				assertionComparison(node.comparison),
			],
		),
	}
}

// `constant MATCHER = EXPR else { … }`: the block runs where the Matcher's
// test fails. A compiled test reads `_self`, bound in a block as a lowered
// `match` binds it. See "Refutable constants" in
// packages/compiler/src/enricher/DEVELOPMENT.md.
export function rewriteRefutableConstant(
	node: common.typedSimple.RefutableConstantStatementNode,
	rewriting: Rewriting,
): estree.Statement {
	let value = rewriteExpression(node.value, rewriting)
	let handlers = node.alternatives ?? [node.matcher]
	let ifDeclined = (read: estree.Identifier): estree.IfStatement => ({
		type: "IfStatement",
		test: {
			type: "UnaryExpression",
			operator: "!",
			prefix: true,
			argument: anyHandlerTest(handlers, read, rewriting),
		},
		consequent: rewriteBlockStatement(node.otherwise, rewriting),
		alternate: null,
	})

	if (value.type === "Identifier" && !handlers.some(isCompiledHandler)) {
		return ifDeclined(value)
	}

	return {
		type: "BlockStatement",
		body: [
			{
				type: "VariableDeclaration",
				kind: "const",
				declarations: [
					{
						type: "VariableDeclarator",
						id: selfIdentifier(),
						init: value,
					},
				],
			},
			ifDeclined(selfIdentifier()),
		],
	}
}

// What has to hold, as a raw JavaScript boolean: a Matcher's Handler test, or
// a Boolean's `value`.
function assertionTest(
	node: Pick<
		common.typedSimple.TestAssertionStatementNode,
		"value" | "matcher" | "alternatives"
	>,
	rewriting: Rewriting,
): estree.Expression {
	let value = rewriteExpression(node.value, rewriting)

	if (node.matcher === null) {
		return valueRead(value)
	}

	let handlers = node.alternatives ?? [node.matcher]
	let anyTest = (read: estree.Identifier): estree.Expression =>
		anyHandlerTest(handlers, read, rewriting)

	// The test reads the value more than once, so it must be a name. A
	// compiled Matcher reads `_self`, so it, or a value that is no name, is
	// bound by an arrow.
	if (value.type === "Identifier" && !handlers.some(isCompiledHandler)) {
		return anyTest(value)
	}

	return calledWrapper(
		{
			type: "ArrowFunctionExpression",
			expression: true,
			params: [selfIdentifier()],
			body: anyTest(selfIdentifier()),
		},
		[value],
	)
}

// Alternatives pass where any of their tests does.
function anyHandlerTest(
	handlers: Array<common.typedSimple.MatchHandler>,
	read: estree.Identifier,
	rewriting: Rewriting,
): estree.Expression {
	return handlers
		.map((handler) => handlerTest(handler, read, null, rewriting))
		.reduce((left, right) => ({
			type: "LogicalExpression",
			operator: "||",
			left,
			right,
		}))
}

// Whether `compile-type-tests` wrote this Handler's checks, which read
// `_self`.
function isCompiledHandler(handler: common.typedSimple.MatchHandler): boolean {
	return handler.typeTest !== null || handler.memberTests !== null
}

function assertionComparison(
	comparison: common.typedSimple.TestComparison | null,
): estree.Expression {
	if (comparison === null) {
		return { type: "Literal", value: null }
	}

	return {
		type: "ObjectExpression",
		properties: [
			property("kind", { type: "Literal", value: comparison.kind }),
			property("left", numberLiteral(comparison.left)),
			property("right", numberLiteral(comparison.right)),
		],
	}
}

import type { common, enricher, parser } from "@essence-lang/interfaces"

import type { CompileMode } from "../compileMode"
import { Diagnostics, primary, secondary } from "../diagnostics/index"
import { boundNames } from "../helpers/patterns"
import { bindLibraryImports } from "../modules/link"
import { exampleSuite, exampleTestsOf } from "../parser/examples"
import { withJavaScriptFunctions } from "../parser/javascriptFunctions"
import { VALUE_COMMENT } from "../parser/valueComments"
import { nameTemplate } from "../testing/identity"
import { underConformanceOracle } from "../types/existentialAdmission"
import { forEachTypedChild, type TypedNode } from "../visitor/index"
import { Annotations } from "./annotations"
import {
	builtinConformances,
	builtinMembers,
	builtinProtocols,
	builtinTypes,
	libraryNames,
} from "./builtins"
import { bindHostImports } from "./capabilities"
import { CONTRACT_SUITE, contractSuite } from "./contracts"
import {
	bindDefinedCapabilities,
	definedCapabilitiesOf,
} from "./definedCapabilities"
import {
	enrichExpression,
	enrichNode,
	enrichOverloadedFunctionStatement,
	type HoistedTypes,
} from "./enrichers"
import { Enrichment } from "./enrichment"
import { conformanceOracle } from "./existentials"
import { hoistDeclarations, type HoistPass } from "./hoist"
import { bindJavaScriptImports, javascriptImportsOf } from "./javascriptImports"
import { handsTerminal, printedRefusal, printingScope } from "./printed"
import { enrichTestProperties } from "./propertyTests"
import {
	childScope,
	modulePathOf,
	protocolRegistryFor,
	scopeMap,
} from "./scope"
import { enrichTestHost } from "./testHost"
import {
	mergedModifiers,
	noModifiers,
	refuseDuplicateNames,
	refuseReservedSuite,
	refuseTableDefaults,
	resolveTestModifiers,
	type TestModifiers,
} from "./tests"
import { enrichTestTable } from "./testTables"
import { enrichInTurns, type LateNames } from "./turns"
import { convertAdmittedValues } from "./widenings"

// Names to leave out of the top level Scope, per table. A standard library
// source edited as a document declares names the builtin tables already hold,
// and would otherwise redeclare each of them.
export type ShadowedBuiltins = {
	members: Set<string>
	types: Set<string>
	protocols: Set<string>
}

const withoutShadowed = <Value>(
	table: Record<string, Value>,
	names: Set<string> | undefined,
): Record<string, Value> =>
	names === undefined || names.size === 0
		? table
		: Object.fromEntries(
				Object.entries(table).filter(([name]) => !names.has(name)),
			)

export type TopLevelScopeOptions = {
	shadowedBuiltins?: ShadowedBuiltins
	modulePath?: string
	unimportedNamespaces?: () => Array<enricher.UnimportedNamespace>
	// What the parser abandoned in this Program. See
	// `Scope.abandonedDeclarations`.
	recovery?: parser.Recovery
}

// How far a dropped Declaration silences reads of its name. A hoistable one
// (`isHoistable`) at a section's top level covers the file. Any other covers
// its block from its own position on, so a syntax error hides no other mistake.
function abandonedDeclaration(
	record: parser.AbandonedDeclaration,
): enricher.AbandonedDeclaration {
	return {
		name: record.name,
		position: record.position,
		enclosing: record.enclosing,
		hoists: record.hoistable && record.atSectionLevel,
	}
}

// The Scope a Program's top level is enriched in. The builtins and the
// Program's declarations share one table per kind, so a declaration over a
// builtin is a duplicate. Linking seeds imports between the two, so
// `getAllNamespacesInScope` answers builtins, imports, then locals.
export function topLevelScope(
	options: TopLevelScopeOptions = {},
): enricher.Scope {
	let shadowed = options.shadowedBuiltins
	// A library source compiled alone sees every other library file's names,
	// as the library's own load does, not only the Prelude's.
	let builtins =
		shadowed === undefined
			? {
					members: builtinMembers(),
					types: builtinTypes(),
					protocols: builtinProtocols(),
				}
			: libraryNames()
	let members: Record<string, common.Type> = scopeMap(
		withoutShadowed(builtins.members, shadowed?.members),
	)
	let protocols = scopeMap(
		withoutShadowed(builtins.protocols, shadowed?.protocols),
	)

	return {
		parent: null,
		modulePath: options.modulePath,
		unimportedNamespaces: options.unimportedNamespaces,
		// The emitted Module may `await` at its top level, so `complete`
		// needs no declaration here.
		completing: "top-level",
		members,
		// Taken while `members` holds only the builtins, since the
		// Program's declarations join the same table later.
		preludeNames: new Set(Object.keys(members)),
		// A library source sees every library Namespace by name already.
		...(shadowed === undefined
			? { libraryConformances: builtinConformances() }
			: {}),
		// Only a standard library source compiled alone shadows builtins.
		...(shadowed === undefined ? {} : { standardLibrarySource: true }),
		abandonedDeclarations:
			options.recovery === undefined ||
			options.recovery.declarations.length === 0
				? undefined
				: options.recovery.declarations.map(abandonedDeclaration),
		// A builtin is sourceless, so it has no declaration Position.
		declarations: scopeMap(),
		constants: new Set(Object.keys(members)),
		// Present only on the Scope a Program's own Constants are recorded
		// in; every child Scope leaves it off.
		constantValues: scopeMap(),
		types: scopeMap(withoutShadowed(builtins.types, shadowed?.types)),
		protocols,
		preludeProtocols: new Set(Object.keys(protocols)),
		protocolRegistry: protocolRegistryFor(protocols),
		programTop: true,
		...(shadowed === undefined ? {} : { libraryDocument: true as const }),
	}
}

// Enriches one Program. The `CompileMode` decides whether its `tests { … }`
// block and its contract goals are read.
export const enrich = (
	written: parser.Program,
	options: CompileMode & {
		shadowedBuiltins?: ShadowedBuiltins
		// Set by the language server, for Hover over a written Type.
		annotations?: boolean
		// The Module's canonical path, which its Choices take their identity
		// from (`choiceIdentity`). Without it, Choices are identified by name.
		// The builtins keep their unqualified identity either way.
		modulePath?: string
		// The Module a test's identity names where the Scope names none, as
		// for a standard library file.
		testsPath?: string
		// The source text, from which a test compile reads `@example` blocks.
		source?: string
	} = {},
): {
	program: common.typed.Program
	diagnostics: Array<common.Diagnostic>
	annotations: Array<common.TypeAnnotation>
} => {
	// A graph's Modules have their JavaScript Functions already.
	let program = withJavaScriptFunctions(written)
	let scope = topLevelScope({ ...options, recovery: program.recovery })
	let enrichment = new Enrichment(
		scope,
		new Diagnostics(),
		options.annotations === true ? new Annotations() : null,
	)

	bindLibraryImports(program, enrichment)
	bindHostImports(program, enrichment)

	// Conformances are asked of the Program's own Scope.
	let enriched = underConformanceOracle(
		conformanceOracle(enrichment),
		(): common.typed.Program => {
			let typed: common.typed.Program = {
				nodeType: "Program",
				imports: null,
				implementation: enrichImplementation(
					program.implementation,
					enrichment,
					hoistWithDefinedCapabilities(program, enrichment),
				),
				// After the implementation, in the Scope it filled: a test names
				// what the file declares.
				tests: testsSectionOf(
					program,
					enrichment,
					options,
					options.source,
					options.testsPath,
				),
				exports: null,
				...definedCapabilitiesOf(scope),
				...javascriptImportsOf(scope),
				position: program.position,
			}

			convertAdmittedValues(typed, enrichment)

			return typed
		},
	)

	return {
		program: enriched,
		diagnostics: [...enrichment.diagnostics.reported],
		annotations: enrichment.annotations?.collected() ?? [],
	}
}

// A value comment outside the tests section, where no test records a value.
// It is a Warning, and only a compile of the tests reports it; to a build it is
// an ordinary Comment.
function reportStrayValueComments(
	stray: Array<common.Position>,
	diagnostics: Diagnostics,
): void {
	for (let position of stray) {
		diagnostics.reportWarning(
			"This value comment is answered by nothing",
			position,
			{
				code: "value-comment-outside-tests",
				labels: [
					primary(position, "no test records the value of this line"),
				],
				notes: [
					`A '${VALUE_COMMENT}' asks for the value of the Statement it ends, and the points that record one are handed out while a 'tests { … }' block is compiled. Everywhere else it is an ordinary Comment.`,
				],
				helps: [
					`Ask it of a Statement inside the 'tests { … }' block, or write '//' for a Comment that asks nothing.`,
				],
			},
		)
	}
}

// The one place the mode flag is read. Null for a compile that did not ask
// for tests, or for a file with none. Only the parser's Program says whether a
// file has tests.
function testsSectionOf(
	program: parser.Program,
	enrichment: Enrichment,
	// The whole mode, since a contract run runs the written tests too.
	mode: CompileMode,
	source: string | undefined,
	testsPath?: string,
): common.typed.TestsSectionNode | null {
	if (mode.tests !== true) {
		return null
	}

	// A value comment asks for a value only inside the tests block.
	let span = program.tests?.position ?? null
	let insideTests = (position: common.Position): boolean =>
		span !== null &&
		position.start.line >= span.start.line &&
		position.start.line <= span.end.line
	let valueComments = program.valueComments ?? []
	let inside = valueComments.filter(insideTests)

	reportStrayValueComments(
		valueComments.filter((position) => !insideTests(position)),
		enrichment.diagnostics,
	)

	// The `@example` blocks join the written tests in one enrichment, so a
	// file's tests come out as one manifest.
	let examples = exampleTestsOf(program, source, enrichment.diagnostics)

	if (
		program.tests === null &&
		examples.length === 0 &&
		mode.contracts !== true
	) {
		return null
	}

	let position = program.tests?.position ?? program.implementation.position
	let written = program.tests?.nodes ?? []
	// A written suite under a synthesized suite's name is refused, and the
	// synthesis dropped, so the collision is reported once.
	let examplesTaken =
		examples.length > 0 &&
		refuseReservedSuite(
			written,
			"examples",
			"this file's '@example' blocks",
			enrichment.diagnostics,
		)
	let enriched = enrichTestsSection(
		{
			nodeType: "TestsSection",
			// The examples come last, so the written tests keep their
			// indices.
			nodes:
				examples.length === 0 || examplesTaken
					? written
					: [...written, exampleSuite(examples, position)],
			position,
		},
		enrichment,
		testsPath,
	)
	let tests =
		inside.length === 0 ? enriched : { ...enriched, valueComments: inside }

	if (mode.contracts !== true) {
		return tests
	}

	if (
		refuseReservedSuite(
			written,
			CONTRACT_SUITE,
			"the goals this run's declarations promise",
			enrichment.diagnostics,
		)
	) {
		return tests
	}

	// After the written tests, in the implementation's Scope rather than the
	// section's. Appended, so every written item keeps its manifest index.
	let contractsSuite = contractSuite(
		program,
		enrichment,
		position,
		modulePathOf(enrichment.scope) ?? testsPath ?? null,
	)

	if (contractsSuite === null) {
		return program.tests === null && examples.length === 0 ? null : tests
	}

	return { ...tests, nodes: [...tests.nodes, contractsSuite] }
}

// One Program and the Scope its top level is enriched in. Each Module of a
// group has a Scope of its own, so a name is visible only where imported.
export type EnrichedProgramInput = {
	program: parser.Program
	scope: enricher.Scope
	// The Module's own text, which only a test compile reads.
	source?: string
}

// The mode covers every Program of the group.
export type EnrichProgramsOptions = CompileMode & {
	// Called before every hoist round and once after the last, to seed the
	// imports a cycle of Modules can bind only once their declarations hoist.
	// `true` means something new was bound, which keeps the rounds going.
	// The `"final"` pass is the last chance to bind a hoisted name before the
	// bodies.
	seedRound?: (pass: HoistPass) => boolean
	// The names a Module of a cycle reads before another Module declares
	// them. Left out, each Program is enriched whole, one after another.
	lateNames?: LateNames
	// The one input whose written annotations a Hover wants.
	annotationsFor?: number
}

// Enriches a group of Programs with one hoist over all of them, collecting
// Diagnostics per Program. See "Hoisting" in DEVELOPMENT.md. Annotations are
// collected around the whole run, since the hoist resolves the written Types,
// and filtered to the Module asked about.
export const enrichPrograms = (
	inputs: Array<EnrichedProgramInput>,
	options: EnrichProgramsOptions = {},
): Array<{
	program: common.typed.Program
	diagnostics: Array<common.Diagnostic>
	annotations: Array<common.TypeAnnotation>
}> => {
	let asked = options.annotationsFor
	let annotations = asked === undefined ? null : new Annotations()

	return enrichProgramsInner(inputs, options, annotations).map(
		(entry, index) => ({
			...entry,
			annotations:
				annotations === null || index !== asked
					? []
					: annotations.collected(
							inputs[asked]?.scope.modulePath ?? null,
						),
		}),
	)
}

const enrichProgramsInner = (
	inputs: Array<EnrichedProgramInput>,
	options: EnrichProgramsOptions,
	annotations: Annotations | null,
): Array<{
	program: common.typed.Program
	diagnostics: Array<common.Diagnostic>
}> => {
	// Every Program's annotations land together, and are filtered once the
	// run ends.
	let enrichments = inputs.map(
		(input) => new Enrichment(input.scope, new Diagnostics(), annotations),
	)
	// The hoist reads every Program at once, so what it reports is kept per
	// Node and replayed into the Node's own Program.
	let hoistDiagnostics = new Map<
		parser.ImplementationNode,
		Array<Diagnostics>
	>()

	let hoistedTypes = hoistDeclarations(
		inputs.map((input, index) => ({
			nodes: input.program.implementation.nodes,
			enrichment: enrichments[index]!,
		})),
		(node, diagnostics) => {
			hoistDiagnostics.set(node, [
				...(hoistDiagnostics.get(node) ?? []),
				diagnostics,
			])
		},
		options.seedRound,
	)

	let enriched = inputs.map((input, index) => {
		let enrichment = enrichments[index]!
		// Each turn asks its conformances of the Module's own Scope.
		let within = <Result>(work: () => Result): Result =>
			underConformanceOracle(conformanceOracle(enrichment), work)

		for (let node of input.program.implementation.nodes) {
			for (let held of hoistDiagnostics.get(node) ?? []) {
				enrichment.diagnostics.keep(held)
			}
		}

		within(() => {
			bindDefinedCapabilities(input.program, enrichment)
			bindJavaScriptImports(input.program, enrichment)
		})

		return {
			...input,
			enrichment,
			within,
			nodes: [] as Array<common.typed.ImplementationNode>,
			tests: null as common.typed.TestsSectionNode | null,
		}
	})

	enrichInTurns(
		enriched.map((entry) => ({
			nodes: entry.program.implementation.nodes,
			step: (node) => {
				entry.nodes.push(
					...entry.within(() =>
						enrichTopLevelNode(
							node,
							entry.enrichment,
							hoistedTypes,
						),
					),
				)
			},
			finish: () => {
				entry.tests = entry.within(() =>
					testsSectionOf(
						entry.program,
						entry.enrichment,
						options,
						entry.source,
					),
				)
			},
		})),
		options.lateNames,
	)

	return enriched.map((entry) => {
		let program: common.typed.Program = {
			nodeType: "Program",
			imports: null,
			implementation: {
				nodeType: "ImplementationSection",
				nodes: entry.nodes,
				position: entry.program.implementation.position,
			},
			tests: entry.tests,
			exports: null,
			...definedCapabilitiesOf(entry.scope),
			...javascriptImportsOf(entry.scope),
			position: entry.program.position,
		}

		entry.within(() => convertAdmittedValues(program, entry.enrichment))

		return {
			program,
			diagnostics: [...entry.enrichment.diagnostics.reported],
		}
	})
}

// A lone Program's hoist, or a tests section's. It reports straight into the
// Program's own collector.
function hoistAlone(
	nodes: Array<parser.ImplementationNode>,
	enrichment: Enrichment,
): HoistedTypes {
	return hoistDeclarations([{ nodes, enrichment }], (_node, diagnostics) =>
		enrichment.diagnostics.keep(diagnostics),
	)
}

// A lone Program's hoist, then the capabilities it defines, whose Types the
// hoist bound.
function hoistWithDefinedCapabilities(
	program: parser.Program,
	enrichment: Enrichment,
): HoistedTypes {
	let hoistedTypes = hoistAlone(program.implementation.nodes, enrichment)

	bindDefinedCapabilities(program, enrichment)
	bindJavaScriptImports(program, enrichment)

	return hoistedTypes
}

// A lone Program's implementation, over what `hoistWithDefinedCapabilities`
// hoisted.
const enrichImplementation = (
	implementation: parser.ImplementationSectionNode,
	enrichment: Enrichment,
	hoistedTypes: HoistedTypes,
): common.typed.ImplementationSectionNode => {
	return {
		nodeType: "ImplementationSection",
		nodes: implementation.nodes.flatMap((node) =>
			enrichTopLevelNode(node, enrichment, hoistedTypes),
		),
		position: implementation.position,
	}
}

// An `overload function` block becomes one top-level Function per bodied
// entry, named `<name>__overload$N` for its slot.
const enrichTopLevelNode = (
	node: parser.ImplementationNode,
	enrichment: Enrichment,
	hoistedTypes: HoistedTypes,
): Array<common.typed.ImplementationNode> =>
	guarded(
		node.position,
		() =>
			node.nodeType === "OverloadedFunctionStatement"
				? enrichOverloadedFunctionStatement(
						node,
						enrichment,
						hoistedTypes.get(node),
					)
				: enrichNode(node, enrichment, hoistedTypes),
		enrichment.diagnostics,
	)

// A throw here is a compiler bug. It is reported as an `internal-error`, so
// one broken Statement does not stop the rest of the Program.
const guarded = <NodeType>(
	position: common.Position,
	enrich: () => Array<NodeType>,
	diagnostics: Diagnostics,
): Array<NodeType> => {
	try {
		return enrich()
	} catch (error) {
		diagnostics.reportInternalError(error, position)

		return []
	}
}

// Where an item of a tests section sits: the path its identity is built from,
// and the Modifiers of the suites covering it.
type TestsContext = {
	suitePath: Array<string>
	covering: TestModifiers
	// What every identity in the section spells as its Module.
	modulePath: string | null
	// Whether a suite around hands in its own terminal, which leaves
	// `printed` nothing to read.
	terminalHanded: boolean
}

// The `tests { … }` block, enriched only where the compile asked for it. In
// a child Scope of the top level it sees every declaration. Its helpers stay
// out of the implementation's reach, and a reused name shadows.
export const enrichTestsSection = (
	section: parser.TestsSectionNode,
	enrichment: Enrichment,
	// See `enrich`'s own `testsPath`.
	testsPath?: string,
): common.typed.TestsSectionNode => {
	let { scope } = enrichment

	return {
		nodeType: "TestsSection",
		// No barrier: the runner awaits each test, so the setup and a plain
		// test may `complete`. `enrichTest` bars the forms that can not wait.
		nodes: enrichTestsNodes(
			section.nodes,
			enrichment.within(childScope(scope)),
			{
				suitePath: [],
				covering: noModifiers,
				modulePath: modulePathOf(scope) ?? testsPath ?? null,
				terminalHanded: false,
			},
		),
		position: section.position,
	}
}

const enrichTestsNodes = (
	nodes: Array<parser.TestsNode>,
	enrichment: Enrichment,
	context: TestsContext,
): Array<common.typed.TestsNode> => {
	refuseDuplicateNames(nodes, enrichment.diagnostics)

	// Only the ordinary Statements hoist, since a test or a suite declares no
	// name.
	let hoistedTypes = hoistAlone(nodes.filter(isStatementOfTests), enrichment)

	return nodes.flatMap((node) =>
		guarded<common.typed.TestsNode>(
			node.position,
			() => {
				if (node.nodeType === "Test") {
					return [enrichTest(node, enrichment, context)]
				}

				if (node.nodeType === "Suite") {
					return [enrichSuite(node, enrichment, context)]
				}

				if (node.nodeType === "OverloadedFunctionStatement") {
					return enrichOverloadedFunctionStatement(
						node,
						enrichment,
						hoistedTypes.get(node),
					)
				}

				return enrichNode(node, enrichment, hoistedTypes)
			},
			enrichment.diagnostics,
		),
	)
}

function isStatementOfTests(
	node: parser.TestsNode,
): node is parser.ImplementationNode {
	return node.nodeType !== "Test" && node.nodeType !== "Suite"
}

// Whether the test's name reads the row the table binds, through any name a
// Pattern Parameter binds. If so, a widened row Type must stay Printable.
function nameReadsTheRow(
	name: parser.StringValueNode | parser.InterpolatedStringValueNode,
	table: parser.TestTableNode,
): boolean {
	if (name.nodeType !== "InterpolatedStringValue") {
		return false
	}

	let parameter = table.parameters[0]?.internalName
	let bound =
		parameter === undefined || parameter === null
			? []
			: boundNames(parameter)

	return name.segments.some(
		(segment) =>
			segment.kind === "expression" &&
			segment.expression.nodeType === "Identifier" &&
			bound.includes(segment.expression.content),
	)
}

const enrichTest = (
	node: parser.TestNode,
	enrichment: Enrichment,
	context: TestsContext,
): common.typed.TestNode => {
	let { scope } = enrichment

	let modifiers = mergedModifiers(
		resolveTestModifiers(node.modifiers, "test", enrichment.diagnostics),
		context.covering,
	)
	// A Scope per test, so tests share only the setup. A benchmark or a
	// property test runs its body many times, measured or replayed, so it can
	// not `complete`; the setup above it can.
	let bodyScope = childScope(scope)

	if (node.form === "benchmark" || node.properties !== null) {
		bodyScope.completing = null
		bodyScope.completingBarrier =
			node.form === "benchmark" ? "benchmark-body" : "property-body"
	}
	// Before the name and the body, which both read the row.
	let table =
		node.table === null
			? null
			: enrichTestTable(
					node.table,
					enrichment,
					bodyScope,
					modifiers.skipped !== null,
					nameReadsTheRow(node.name, node.table),
				)

	if (node.table !== null) {
		refuseTableDefaults(node.table, enrichment.diagnostics)
	}
	// Never together with a table.
	let properties =
		node.properties === null
			? null
			: enrichTestProperties(node.properties, enrichment, bodyScope)

	if (table !== null && properties !== null) {
		refuseBothTestForms(node, enrichment.diagnostics)
	}

	if (node.form === "benchmark" && properties !== null) {
		refuseGeneratedBenchmark(node, enrichment.diagnostics)
	}

	// Read where the test stands, since the host has it before the body runs.
	let host = enrichTestHost(node.host, enrichment)
	let printing = printingScope(
		bodyScope,
		printedRefusal(node, context.terminalHanded),
	)
	let body = node.body.flatMap((child) =>
		guarded(
			child.position,
			() => enrichNode(child, enrichment.within(printing)),
			enrichment.diagnostics,
		),
	)

	if (table !== null) {
		refuseSnapshots(body, "table", enrichment.diagnostics)
	}

	if (properties !== null) {
		refuseSnapshots(body, "property", enrichment.diagnostics)
	}

	return {
		nodeType: "Test",
		form: node.form,
		identity: {
			modulePath: context.modulePath,
			suitePath: context.suitePath,
			name: nameTemplate(node.name),
		},
		// Only a table test's name reads the body's Scope. A property differs
		// every case, so its name can not read it.
		name: enrichTestName(
			node.name,
			enrichment.within(nameScope(table === null ? scope : bodyScope)),
		),
		tags: modifiers.tags,
		skipped: modifiers.skipped,
		focused: modifiers.focused,
		table,
		properties,
		cases: null,
		host,
		body,
		keywordPosition: node.keywordPosition,
		position: node.position,
	}
}

// A test name is rendered before the run, so `--filter` matches what a reader
// sees. So it can not `complete` anything.
const nameScope = (scope: enricher.Scope): enricher.Scope =>
	childScope(scope, {
		completing: null,
		completingBarrier: "test-name",
	})

const enrichSuite = (
	node: parser.SuiteNode,
	enrichment: Enrichment,
	context: TestsContext,
): common.typed.SuiteNode => {
	let { scope } = enrichment

	let modifiers = mergedModifiers(
		resolveTestModifiers(node.modifiers, "suite", enrichment.diagnostics),
		context.covering,
	)
	let name = nameTemplate(node.name)
	// A suite is a Scope too: what it declares is setup for its own tests.
	let bodyScope = childScope(scope)

	return {
		nodeType: "Suite",
		identity: {
			modulePath: context.modulePath,
			suitePath: context.suitePath,
			name,
		},
		name: enrichTestName(node.name, enrichment.within(nameScope(scope))),
		tags: modifiers.tags,
		skipped: modifiers.skipped,
		focused: modifiers.focused,
		// Read outside the suite, since it covers the suite's own setup.
		host: enrichTestHost(node.host, enrichment),
		nodes: enrichTestsNodes(node.nodes, enrichment.within(bodyScope), {
			suitePath: [...context.suitePath, name],
			covering: modifiers,
			modulePath: context.modulePath,
			terminalHanded: context.terminalHanded || handsTerminal(node.host),
		}),
		keywordPosition: node.keywordPosition,
		position: node.position,
	}
}

// `across` and `for any` each say what the body runs for, so a test may
// write only one.
const refuseBothTestForms = (
	node: parser.TestNode,
	diagnostics: Diagnostics,
): void => {
	if (node.table === null || node.properties === null) {
		return
	}

	diagnostics.reportError(
		"A test runs written rows or generated values, not both",
		node.properties.keywordPosition,
		{
			code: "contradictory-test-forms",
			labels: [
				primary(
					node.properties.keywordPosition,
					"this generates a value for every case",
				),
				secondary(node.table.keywordPosition, "and this runs the rows"),
			],
			notes: [
				"A table test runs its body once per row a reader wrote; a property test runs it once per value the runner made up. One body can not do both.",
			],
			helps: [
				"Keep one of them, or write two tests — one over the rows and one over the generated values.",
			],
		},
	)
}

// A benchmark compares runs that do the same work, which generated values do
// not. The properties are still enriched, so the tree stays whole for an
// editor.
const refuseGeneratedBenchmark = (
	node: parser.TestNode,
	diagnostics: Diagnostics,
): void => {
	if (node.properties === null) {
		return
	}

	diagnostics.reportError(
		"A benchmark times written work, not generated values",
		node.properties.keywordPosition,
		{
			code: "benchmark-for-any",
			labels: [
				primary(
					node.properties.keywordPosition,
					"this asks for a value the runner makes up",
				),
				secondary(node.keywordPosition, "and this asks for a timing"),
			],
			notes: [
				"A measurement is comparable only where every run does the same work, and a generated value changes the work every case.",
			],
			helps: [
				"Write the inputs: a constant above the benchmark, or the rows to measure — across [ … ].",
			],
		},
	)
}

// Every row of a table test runs one body, so an inline snapshot there would
// have one slot for many values. A named one is stored per row
// (`snapshotted`). A property test may record no snapshot at all.
const refuseSnapshots = (
	nodes: Array<common.typed.ImplementationNode>,
	form: "table" | "property",
	diagnostics: Diagnostics,
): void => {
	let visit = (node: TypedNode): void => {
		let snapshot =
			node.nodeType === "ExpectStatement" ||
			node.nodeType === "RequireStatement"
				? node.snapshot
				: null

		if (
			snapshot !== null &&
			(form === "property" || snapshot.name === null)
		) {
			diagnostics.reportError(
				form === "property"
					? "A property test can not record a snapshot"
					: "A snapshot in a table test has to be named",
				snapshot.position,
				form === "property"
					? {
							code: "snapshot-in-property",
							labels: [
								primary(
									snapshot.position,
									"every case would record here",
								),
							],
							notes: [
								"A property test runs its body once per generated value, so a snapshot written here records a different value every case and only the last of them could ever match.",
							],
							helps: [
								"Assert what holds for every value instead — 'expect …' — and snapshot a value a test WROTE, in a test of its own.",
							],
						}
					: {
							code: "inline-snapshot-in-table",
							labels: [
								primary(
									snapshot.position,
									"this records into the source, and every row would record here",
								),
							],
							notes: [
								"Every row of a table test runs this body, so a snapshot written here holds one value per row — and an inline snapshot is one slot of one line.",
							],
							helps: [
								"Name it: 'matches snapshot from \"…\"'. Each row records an entry of its own, numbered by the row it ran for.",
							],
						},
			)
		}

		forEachTypedChild(node, visit)
	}

	for (let node of nodes) {
		visit(node)
	}
}

// The cast holds: a name is a String Literal or an interpolated one, and
// enriching either answers a Node of the same kind.
const enrichTestName = (
	node: parser.StringValueNode | parser.InterpolatedStringValueNode,
	enrichment: Enrichment,
): common.typed.StringValueNode | common.typed.InterpolatedStringValueNode => {
	return enrichExpression(node, enrichment) as
		| common.typed.StringValueNode
		| common.typed.InterpolatedStringValueNode
}

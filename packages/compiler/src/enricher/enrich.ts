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
import { NotHoistedYet, takePendingCopies } from "../types/pendingRefinements"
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
	typedProvidedReads,
} from "./enrichers"
import { Enrichment } from "./enrichment"
import { conformanceOracle } from "./existentials"
import { bindJavaScriptImports, javascriptImportsOf } from "./javascriptImports"
import { forgetNamespaceTargets } from "./namespacesInScope"
import {
	derivePredicateAliases,
	deriveProvidedPredicateAliases,
} from "./predicateAliases"
import { handsTerminal, printedRefusal, printingScope } from "./printed"
import { enrichTestProperties } from "./propertyTests"
import { resolveProtocolDeclarationStatementType } from "./protocolDeclarations"
import {
	addGroups,
	bindHoistedType,
	finishGroups,
	type RecursiveGroup,
	recursiveGroup,
	type RecursiveGroups,
	recursiveGroups,
	releaseStalledGroups,
	resolvingScope,
} from "./recursiveTypes"
import { hoistRefusedDeclarations, typeNamesMentionedBy } from "./refusedHoists"
import {
	referencedTypeNames,
	resolveChoiceDeclarationStatementType,
	resolveFunctionSignatureType,
	resolveOverloadedFunctionStatementType,
} from "./resolvers"
import {
	bindProtocol,
	bindType,
	bindDeclaredValue,
	childScope,
	countTypeDeclaration,
	invalidateScopeMemos,
	modulePathOf,
	protocolRegistryFor,
	registerProtocol,
	scopeMap,
	unbindType,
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
import {
	type HoistRound,
	pendingRefinementIn,
	refinementPredicateScope,
	resolveNamespaceDefinitionStatementType,
	resolveRefinementConjuncts,
	resolveTypeAliasStatementSkeleton,
	resolveTypeAliasStatementType,
	settleConformanceClauses,
} from "./typeDeclarations"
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

// A pass of the hoist: one of the rounds, or the final pass after them. The
// final pass reports what is still unbound or unread, since no later one comes.
export type HoistPass = "round" | "final"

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

// A Program's Nodes and the Enrichment they hoist in. Each Module has its own
// Scope, so a group's Modules see only what they import from each other.
type HoistUnit = {
	nodes: Array<parser.ImplementationNode>
	enrichment: Enrichment
}

type HoistableStatementNode =
	| parser.TypeAliasStatementNode
	| parser.ChoiceDeclarationStatementNode
	| parser.FunctionStatementNode
	| parser.OverloadedFunctionStatementNode
	| parser.NamespaceDefinitionStatementNode
	| parser.ProtocolDeclarationStatementNode

function isHoistable(
	node: parser.ImplementationNode,
): node is HoistableStatementNode {
	return (
		node.nodeType === "TypeAliasStatement" ||
		node.nodeType === "ChoiceDeclarationStatement" ||
		node.nodeType === "FunctionStatement" ||
		node.nodeType === "OverloadedFunctionStatement" ||
		node.nodeType === "NamespaceDefinitionStatement" ||
		node.nodeType === "ProtocolDeclarationStatement"
	)
}

export type HoistableTypeNode =
	| parser.TypeAliasStatementNode
	| parser.ChoiceDeclarationStatementNode

// A refined Alias whose predicate has not been read yet. `refinement` is the
// object registered in Scope, inside the wrapper for a generic Alias, which
// the fill writes into in place.
type PendingPredicate = {
	node: parser.TypeAliasStatementNode
	enrichment: Enrichment
	refinement: common.RefinementType
}

// A reading that checks a value against a refinement still unread waits,
// and is retried once a pass settles something. In the final call the readings
// still waiting wait on each other, and each cycle among them is reported.
function fillPendingPredicates(
	pending: Array<PendingPredicate>,
	sink: HoistDiagnosticSink,
	hoistedTypes: HoistedTypes,
	pass: HoistPass,
	unread?: (conjunct: common.PredicateConjunct) => boolean,
): void {
	for (;;) {
		let unsettled = pending.length
		let waiting = readPendingPredicates(
			pending,
			sink,
			hoistedTypes,
			pass,
			unread,
		)

		if (waiting.size === 0) {
			return
		}

		if (pending.length === unsettled) {
			if (pass === "round") {
				return
			}

			reportPredicateCycle(pending, waiting, sink, hoistedTypes)
		}
	}
}

// One attempt at reading each pending predicate, dropping each one that
// resolves and writing its conjuncts into the Alias and every pending copy.
// Answers the readings that wait, each with the refinement it waits on. See
// "Pending predicates during the hoist" in DEVELOPMENT.md.
function readPendingPredicates(
	pending: Array<PendingPredicate>,
	sink: HoistDiagnosticSink,
	hoistedTypes: HoistedTypes,
	pass: HoistPass,
	unread?: (conjunct: common.PredicateConjunct) => boolean,
): Map<PendingPredicate, common.RefinementType | null> {
	let waiting = new Map<PendingPredicate, common.RefinementType | null>()

	for (let index = pending.length - 1; index >= 0; index--) {
		let entry = pending[index]
		let { node, refinement } = entry
		let trial = entry.enrichment.trial()
		let result: Array<common.PredicateConjunct> | null

		try {
			result =
				node.predicate === null
					? null
					: resolveRefinementConjuncts(
							node.predicate,
							refinement.base,
							// Rebuilt per attempt, so a Namespace hoisted since is
							// in Scope.
							trial.within(refinementPredicateScope(node, trial)),
						)
		} catch (error) {
			if (!(error instanceof NotHoistedYet)) {
				throw error
			}

			waiting.set(entry, error.refinement)

			continue
		}

		if (
			pass === "round" &&
			(trial.diagnostics.containsErrors() || result === null)
		) {
			continue
		}

		// Conjuncts are written once, so a leaf naming an unread alias
		// waits for a later round.
		if (
			pass === "round" &&
			result !== null &&
			result.some(unread ?? (() => false))
		) {
			continue
		}

		if (result === null) {
			// A distinct Type keeps its hoisted Type, so no in-order reading
			// reports the clause. Its reasons are reported here instead.
			if (refinement.distinct !== undefined) {
				sink(node, trial.diagnostics)
			}

			abandonPendingPredicate(entry, hoistedTypes)
		} else {
			sink(node, trial.diagnostics)
			refinement.predicate.conjuncts = result
			takePendingCopies(refinement.predicate)

			// A written receiver skips a pending Alias, so the answers worked
			// out before this fill are dropped.
			countTypeDeclaration()
		}

		pending.splice(index, 1)
	}

	return waiting
}

// Each copy is poisoned to its own instantiated base, so a signature keeps
// what it applied the Alias to. The in-order enrichment reports the Alias.
function abandonPendingPredicate(
	{ node, enrichment, refinement }: PendingPredicate,
	hoistedTypes: HoistedTypes,
): void {
	let { predicate } = refinement
	let copies = takePendingCopies(predicate)

	// A distinct Type is still its own without the clause, so its values are
	// still built only by its constructor.
	if (refinement.distinct !== undefined) {
		// Every copy shares the predicate.
		predicate.conjuncts = []

		return
	}

	poisonRefinementToBase(refinement)

	for (let copy of copies) {
		poisonRefinementToBase(copy)
	}

	hoistedTypes.delete(node)
	unbindType(enrichment.scope, node.name.content)
}

// Every reading still waiting waits on another, so a walk from one comes
// back round. That cycle is reported and abandoned, and what waited on it is
// read in the next pass.
function reportPredicateCycle(
	pending: Array<PendingPredicate>,
	waiting: Map<PendingPredicate, common.RefinementType | null>,
	sink: HoistDiagnosticSink,
	hoistedTypes: HoistedTypes,
): void {
	let path: Array<PendingPredicate> = []
	let next: PendingPredicate | undefined = pending[pending.length - 1]

	while (next !== undefined && !path.includes(next)) {
		path.push(next)

		// What a reading waits on may be a copy, which shares the Alias'
		// predicate.
		let awaited: common.RefinementPredicate | null =
			waiting.get(next)?.predicate ?? null

		next =
			awaited === null
				? undefined
				: pending.find(
						(entry) => entry.refinement.predicate === awaited,
					)
	}

	// A wait leading off the list is a compiler bug. The entry is abandoned
	// unreported, and the in-order enrichment reports the unread predicate.
	let cycle = next === undefined ? [] : path.slice(path.indexOf(next))

	// Reported in the order the Aliases hoisted in.
	for (let entry of [...cycle].sort(
		(left, right) => pending.indexOf(left) - pending.indexOf(right),
	)) {
		let at = cycle.indexOf(entry)
		let names = [...cycle.slice(at), ...cycle.slice(0, at)].map(
			(member) => member.node.name.content,
		)
		let name = entry.node.name.content
		let awaited = names[1] ?? name
		let position = (entry.node.predicate ?? entry.node).position
		let sentence = `'${name}' depends on '${awaited}'`

		for (let step of [...names.slice(2), name]) {
			sentence += `, which depends on '${step}'`
		}

		let diagnostics = new Diagnostics()

		diagnostics.reportError(
			names.length === 1
				? `The predicate of '${name}' depends on itself`
				: `The predicate of '${name}' depends on itself through '${awaited}'`,
			position,
			{
				code: "recursive-type-declaration",
				labels: [
					primary(
						position,
						`reading this checks a value against '${awaited}'`,
					),
				],
				notes: [
					...(names.length === 1 ? [] : [`${sentence} again.`]),
					"Reading a predicate typechecks it, so one that checks a value against its own refinement, directly or through others, can never be read.",
				],
				helps: [
					"Break the cycle, so that no predicate checks a value against a refinement that depends on it.",
				],
			},
		)

		sink(entry.node, diagnostics)
	}

	for (let entry of next === undefined ? path.slice(-1) : cycle) {
		abandonPendingPredicate(entry, hoistedTypes)
		pending.splice(pending.indexOf(entry), 1)
	}
}

// Turns a Refinement into its base in place, since signatures hold it by
// reference. The base's fields are copied, so a child such as a List's item
// Type stays shared. A generic Alias' wrapper then stands over the plain base.
function poisonRefinementToBase(refinement: common.RefinementType): void {
	let record = refinement as unknown as Record<string, unknown>
	let base = refinement.base as unknown as Record<string, unknown>

	for (let key of Object.keys(record)) {
		delete record[key]
	}

	Object.assign(record, base)

	// Method resolution may have indexed the object as a refinement.
	forgetNamespaceTargets()
}

// A declaration waiting for a round, with the Enrichment it reads in. A round
// spans every unit, so the Enrichment travels with the Node.
export type PendingDeclaration = {
	node: HoistableStatementNode
	enrichment: Enrichment
}

// Where the hoist's own Diagnostics go: the collector a declaration was read
// in, with the Node it belongs to. Each declaration is read in a trial, since a
// round may keep it back. A group hands what it kept to each Program in its
// Nodes' order.
export type HoistDiagnosticSink = (
	node: parser.ImplementationNode,
	diagnostics: Diagnostics,
) => void

// The graph the cycle search runs on: each declared Type name and the names
// it mentions. A name the Scope already holds is no node, and of two
// declarations of one name only the first. Each edge keeps the first
// Identifier that spells it, for the Diagnostic.
function typeDeclarationGraph(
	nodes: Array<HoistableTypeNode>,
	scope: enricher.Scope,
): {
	declarations: Map<string, HoistableTypeNode>
	edges: Map<string, Map<string, parser.IdentifierNode>>
} {
	let declarations = new Map<string, HoistableTypeNode>()

	for (let node of nodes) {
		if (
			scope.types[node.name.content] == null &&
			!declarations.has(node.name.content)
		) {
			declarations.set(node.name.content, node)
		}
	}

	let edges = new Map<string, Map<string, parser.IdentifierNode>>()

	for (let [name, node] of declarations) {
		let mentioned = new Map<string, parser.IdentifierNode>()

		for (let reference of typeNamesMentionedBy(node)) {
			if (
				declarations.has(reference.content) &&
				!mentioned.has(reference.content)
			) {
				mentioned.set(reference.content, reference)
			}
		}

		edges.set(name, mentioned)
	}

	return { declarations, edges }
}

// The shortest way from `start` back to itself through `members`, as the
// names it passes; empty where `start` names itself. Asked only about a known
// cycle member.
function cyclePathThrough(
	start: string,
	members: Set<string>,
	edges: Map<string, Map<string, parser.IdentifierNode>>,
): Array<string> {
	let previous = new Map<string, string>()
	let queue = [start]

	while (queue.length > 0) {
		let current = queue.shift()!

		for (let target of edges.get(current)?.keys() ?? []) {
			if (!members.has(target)) {
				continue
			}

			if (target === start) {
				let path: Array<string> = []

				for (
					let step = current;
					step !== start;
					step = previous.get(step)!
				) {
					path.unshift(step)
				}

				return path
			}

			if (!previous.has(target)) {
				previous.set(target, current)
				queue.push(target)
			}
		}
	}

	return []
}

// Tarjan's strongly connected components over the declaration graph, linear
// because it runs on every compile. A lone declaration is a cycle only when
// it names itself.
function recursiveTypeDeclarationGroups(
	nodes: Array<HoistableTypeNode>,
	scope: enricher.Scope,
): Array<{
	members: Array<HoistableTypeNode>
	edges: Map<string, Map<string, parser.IdentifierNode>>
}> {
	let { declarations, edges } = typeDeclarationGraph(nodes, scope)
	let indices = new Map<string, number>()
	let lowLinks = new Map<string, number>()
	let stack: Array<string> = []
	let onStack = new Set<string>()
	let groups: Array<Array<string>> = []
	let nextIndex = 0

	let visit = (name: string): void => {
		indices.set(name, nextIndex)
		lowLinks.set(name, nextIndex)
		nextIndex += 1
		stack.push(name)
		onStack.add(name)

		for (let target of edges.get(name)?.keys() ?? []) {
			if (!indices.has(target)) {
				visit(target)
				lowLinks.set(
					name,
					Math.min(lowLinks.get(name)!, lowLinks.get(target)!),
				)
			} else if (onStack.has(target)) {
				lowLinks.set(
					name,
					Math.min(lowLinks.get(name)!, indices.get(target)!),
				)
			}
		}

		if (lowLinks.get(name) !== indices.get(name)) {
			return
		}

		let group: Array<string> = []

		for (;;) {
			let member = stack.pop()!

			onStack.delete(member)
			group.push(member)

			if (member === name) {
				break
			}
		}

		if (group.length > 1 || edges.get(name)?.has(name) === true) {
			groups.push(group)
		}
	}

	for (let name of declarations.keys()) {
		if (!indices.has(name)) {
			visit(name)
		}
	}

	// Members and groups are put back into declaration order, so the
	// Diagnostics read down the file.
	let order = new Map(nodes.map((node, index) => [node, index]))
	let indexOf = (node: HoistableTypeNode) => order.get(node)!

	return groups
		.map((group) => ({
			members: group
				.map((name) => declarations.get(name)!)
				.sort((left, right) => indexOf(left) - indexOf(right)),
			edges,
		}))
		.sort(
			(left, right) =>
				indexOf(left.members[0]) - indexOf(right.members[0]),
		)
}

// Every cycle of Type declarations. A cycle through a Type Parameter's default
// is reported once per member and handed back for the hoist to seed as an
// Error. Any other cycle is a recursive Type, resolved as a group. See
// "Recursive declarations" in DEVELOPMENT.md.
function reportRecursiveTypeDeclarations(
	nodes: Array<HoistableTypeNode>,
	scope: enricher.Scope,
	sink: HoistDiagnosticSink,
): { refused: Array<HoistableTypeNode>; groups: Array<RecursiveGroup> } {
	let recursiveNodes: Array<HoistableTypeNode> = []
	let groups: Array<RecursiveGroup> = []

	for (let group of recursiveTypeDeclarationGroups(nodes, scope)) {
		let members = new Set(group.members.map((node) => node.name.content))
		let refusal = cycleRefusal(group.members, members)

		if (refusal === null) {
			groups.push(recursiveGroup(group.members, scope))

			continue
		}

		for (let node of group.members) {
			let name = node.name.content
			// An empty path is a declaration that names itself. Either way the
			// next name is one this declaration mentions, so its edge exists.
			let through = cyclePathThrough(name, members, group.edges)
			let reference = group.edges
				.get(name)!
				.get(through.length === 0 ? name : through[0])!
			let kind =
				node.nodeType === "ChoiceDeclarationStatement"
					? "Choice"
					: "Type"
			let notes = [refusal.note]

			if (through.length > 0) {
				let path = [name, ...through, name]
				let sentence = `'${path[0]}' names '${path[1]}'`

				for (let step = 2; step < path.length; step += 1) {
					sentence += `, which names '${path[step]}'`
				}

				notes.unshift(`${sentence} again.`)
			}

			let diagnostics = new Diagnostics()

			diagnostics.reportError(
				through.length === 0
					? `${kind} '${name}' names itself`
					: `${kind} '${name}' names itself through '${through[0]}'`,
				reference.position,
				{
					code: "recursive-type-declaration",
					labels: [
						primary(
							reference.position,
							through.length === 0
								? "this names the declaration being made"
								: `this names '${through[0]}'`,
						),
					],
					notes,
					helps: [refusal.help],
				},
			)

			sink(node, diagnostics)
			recursiveNodes.push(node)
		}
	}

	return { refused: recursiveNodes, groups }
}

// Why a cycle of declarations can not be a recursive Type, or null where it
// can. A default resolves before its declaration, and a refinement or a
// distinct Type is no member of a recursive Type yet.
function cycleRefusal(
	nodes: Array<HoistableTypeNode>,
	names: Set<string>,
): { note: string; help: string } | null {
	if (nodes.some((node) => defaultNamesAny(node, names))) {
		return {
			note: "A Type Parameter's default is resolved before the declaration it belongs to, so a default that leads back to it would never finish resolving.",
			help: "Break the cycle in the default, where a Type Parameter's default names the declaration.",
		}
	}

	let special = nodes.find(
		(node) =>
			node.nodeType === "TypeAliasStatement" &&
			(node.predicate !== null || node.distinct === true),
	)

	if (special === undefined) {
		return null
	}

	let what =
		special.nodeType === "TypeAliasStatement" && special.predicate !== null
			? "a refinement"
			: "a distinct Type"

	return {
		note: `'${special.name.content}' is ${what}, and ${what} can not be part of a recursive Type yet.`,
		help: `Declare '${special.name.content}' outside the cycle, or break the cycle.`,
	}
}

// Whether a Type Parameter's default of the declaration names one of `names`.
function defaultNamesAny(node: HoistableTypeNode, names: Set<string>): boolean {
	return node.generics.some(
		(generic) =>
			generic.defaultType !== null &&
			referencedTypeNames(generic.defaultType).some((reference) =>
				names.has(reference.content),
			),
	)
}

// A cycle through a Type Parameter's default leaves the rounds, each member
// seeded as an Error, once per Scope. The seed bypasses `declareTypeInScope`,
// which would report a duplicate. Any other cycle joins `groups`, each member
// resolved against back edges.
function findRecursiveDeclarations(
	units: Array<HoistUnit>,
	pendingNodes: Array<PendingDeclaration>,
	groups: RecursiveGroups,
	sink: HoistDiagnosticSink,
): Array<{ node: HoistableTypeNode; enrichment: Enrichment }> {
	let recursiveNodes: Array<{
		node: HoistableTypeNode
		enrichment: Enrichment
	}> = []
	let enrichmentOf = new Map(
		pendingNodes.map((pending) => [pending.node, pending.enrichment]),
	)

	for (let scope of new Set(units.map((unit) => unit.enrichment.scope))) {
		let scopedTypeNodes = pendingNodes
			.filter((pending) => pending.enrichment.scope === scope)
			.map((pending) => pending.node)
			.filter(
				(node): node is HoistableTypeNode =>
					node.nodeType === "TypeAliasStatement" ||
					node.nodeType === "ChoiceDeclarationStatement",
			)

		let found = reportRecursiveTypeDeclarations(
			scopedTypeNodes,
			scope,
			sink,
		)

		for (let node of found.refused) {
			recursiveNodes.push({ node, enrichment: enrichmentOf.get(node)! })
			bindType(scope, node.name.content, { kind: "Error" })
		}

		addGroups(groups, found.groups)
	}

	return recursiveNodes
}

// Every Protocol that extends itself, directly or through others, reported
// before the rounds and handed back so the hoist resolves it to its own
// surface. See "Recursive declarations" in DEVELOPMENT.md.
function reportRecursiveProtocolDeclarations(
	nodes: Array<parser.ProtocolDeclarationStatementNode>,
	scope: enricher.Scope,
	sink: HoistDiagnosticSink,
): Set<parser.ProtocolDeclarationStatementNode> {
	let declarations = new Map<
		string,
		parser.ProtocolDeclarationStatementNode
	>()

	for (let node of nodes) {
		if (
			scope.protocols[node.name.content] == null &&
			!declarations.has(node.name.content)
		) {
			declarations.set(node.name.content, node)
		}
	}

	// The shortest way from a Protocol back to itself, as the names it
	// passes; empty where it extends itself.
	let pathBackTo = (start: string): Array<string> | null => {
		let previous = new Map<string, string>()
		let queue = [start]

		while (queue.length > 0) {
			let current = queue.shift()!

			for (let clause of declarations.get(current)?.conformsTo ?? []) {
				let target = clause.protocol.content

				if (!declarations.has(target)) {
					continue
				}

				if (target === start) {
					let path: Array<string> = []

					for (
						let step = current;
						step !== start;
						step = previous.get(step)!
					) {
						path.unshift(step)
					}

					return path
				}

				if (!previous.has(target)) {
					previous.set(target, current)
					queue.push(target)
				}
			}
		}

		return null
	}

	let recursive = new Set<parser.ProtocolDeclarationStatementNode>()

	for (let [name, node] of declarations) {
		let through = pathBackTo(name)

		if (through === null) {
			continue
		}

		let reference = node.conformsTo.find(
			(clause) =>
				clause.protocol.content ===
				(through.length === 0 ? name : through[0]),
		)!.protocol
		let notes = [
			"A Protocol's surface is its own Methods together with every ancestor's, so one that extends itself would never finish resolving.",
		]

		if (through.length > 0) {
			let path = [name, ...through, name]
			let sentence = `'${path[0]}' extends '${path[1]}'`

			for (let step = 2; step < path.length; step += 1) {
				sentence += `, which extends '${path[step]}'`
			}

			notes.unshift(`${sentence} again.`)
		}

		let diagnostics = new Diagnostics()

		diagnostics.reportError(
			through.length === 0
				? `Protocol '${name}' extends itself`
				: `Protocol '${name}' extends itself through '${through[0]}'`,
			reference.position,
			{
				code: "recursive-protocol",
				labels: [
					primary(
						reference.position,
						through.length === 0
							? "this names the Protocol being declared"
							: `this leads back to '${name}'`,
					),
				],
				notes,
				helps: ["Break the cycle — drop one of the extensions."],
			},
		)

		sink(node, diagnostics)
		recursive.add(node)
	}

	return recursive
}

function pendingProtocolNames(
	pendingNodes: Array<PendingDeclaration>,
): Map<enricher.Scope, Set<string>> {
	let pendingProtocols = new Map<enricher.Scope, Set<string>>()

	for (let { node, enrichment } of pendingNodes) {
		if (node.nodeType !== "ProtocolDeclarationStatement") {
			continue
		}

		let names = pendingProtocols.get(enrichment.scope)

		if (names === undefined) {
			pendingProtocols.set(enrichment.scope, new Set([node.name.content]))
		} else {
			names.add(node.name.content)
		}
	}

	return pendingProtocols
}

// Puts the hoistable declarations' Types into Scope before the in-order
// enrichment, with the registry of pending refinement copies open. See
// "Hoisting" in DEVELOPMENT.md.
function hoistDeclarations(
	units: Array<HoistUnit>,
	sink: HoistDiagnosticSink,
	seedRound?: (pass: HoistPass) => boolean,
): HoistedTypes {
	return hoistInRounds(
		units.map((unit) => ({
			...unit,
			enrichment: unit.enrichment.whileHoisting(),
		})),
		sink,
		seedRound,
	)
}

// Each round hoists what it can resolve, until every declaration is hoisted or
// a round makes no progress.
function hoistInRounds(
	units: Array<HoistUnit>,
	sink: HoistDiagnosticSink,
	seedRound: ((pass: HoistPass) => boolean) | undefined,
): HoistedTypes {
	let hoistedTypes: HoistedTypes = new Map()
	let pendingPredicates: Array<PendingPredicate> = []
	let pendingNodes: Array<PendingDeclaration> = units.flatMap((unit) =>
		unit.nodes
			.filter(isHoistable)
			.map((node) => ({ node, enrichment: unit.enrichment })),
	)

	// A refused cycle leaves the rounds, and any other is resolved against
	// back edges. See `findRecursiveDeclarations`.
	let groups = recursiveGroups()
	let recursiveNodes = findRecursiveDeclarations(
		units,
		pendingNodes,
		groups,
		sink,
	)

	if (recursiveNodes.length > 0) {
		let recursive = new Set<parser.ImplementationNode>(
			recursiveNodes.map((entry) => entry.node),
		)

		pendingNodes = pendingNodes.filter(
			(pending) => !recursive.has(pending.node),
		)
	}

	// Protocol extension cycles, per Scope. They stay in the rounds.
	let cyclicProtocols = new Set<parser.ProtocolDeclarationStatementNode>()

	for (let scope of new Set(units.map((unit) => unit.enrichment.scope))) {
		let scopedProtocolNodes = pendingNodes
			.filter((pending) => pending.enrichment.scope === scope)
			.map((pending) => pending.node)
			.filter(
				(node): node is parser.ProtocolDeclarationStatementNode =>
					node.nodeType === "ProtocolDeclarationStatement",
			)

		for (let node of reportRecursiveProtocolDeclarations(
			scopedProtocolNodes,
			scope,
			sink,
		)) {
			cyclicProtocols.add(node)
		}
	}

	// The Namespaces and Protocols whose Methods could not all be read as
	// predicate aliases yet, because a body named something still to come.
	// Each is read again once `hoistGeneration` moves, and before the final
	// fill.
	let hoistGeneration = 0
	let unreadAliases: Array<{
		blocks: (conjunct: common.PredicateConjunct) => boolean
		reread: () => boolean
		attemptedAt: number
	}> = []
	// The final pass reads every entry again, even one tried this generation.
	let rereadAliases = (pass: HoistPass): void => {
		unreadAliases = unreadAliases.filter((entry) => {
			if (pass === "round" && entry.attemptedAt === hoistGeneration) {
				return true
			}

			entry.attemptedAt = hoistGeneration

			return !entry.reread()
		})
	}
	// Whether a leaf could still be read further. An unread Namespace blocks
	// the leaves naming it. An unread Protocol blocks those naming one of its
	// Methods, since a conformer's leaf names its own Namespace.
	let unreadLeaf = (conjunct: common.PredicateConjunct): boolean =>
		unreadAliases.some((entry) => entry.blocks(conjunct))
	// Set for the round after one that made no progress, which settles. See
	// "Static Properties while hoisting" in DEVELOPMENT.md.
	let settling: ReadonlySet<string | null> | null = null
	let unsettled = new Set<common.NamespaceType>()

	while (pendingNodes.length > 0) {
		// Seeded first, so an import the previous round made bindable is in
		// Scope while this round resolves.
		let seeded = seedRound?.("round") ?? false

		if (seeded) {
			hoistGeneration++
		}

		// Filled before the declarations, so whatever reads conjuncts in
		// this round finds them written in.
		rereadAliases("round")

		let unfilled = pendingPredicates.length

		fillPendingPredicates(
			pendingPredicates,
			sink,
			hoistedTypes,
			"round",
			unreadLeaf,
		)

		// A filled predicate counts as progress even if nothing hoists.
		let filled = pendingPredicates.length < unfilled

		if (filled) {
			hoistGeneration++
		}

		let remainingNodes: Array<PendingDeclaration> = []
		// The Protocols still pending, per Scope. A Namespace conforming to
		// one throws `NotHoistedYet`, since it must reach Scope with its bounds.
		let pendingProtocols = pendingProtocolNames(pendingNodes)

		for (let pending of pendingNodes) {
			let { node, enrichment } = pending
			let { scope } = enrichment
			// Only the resolution reads the back edges. The result binds in
			// the declaration's own Scope.
			let resolving = resolvingScope(groups, node, scope)
			// Read in a collector of its own, since an Error keeps the
			// declaration back for a later round.
			let trial = enrichment.trial()
			let result: common.Type | common.ProtocolType

			try {
				result = hoistedTypeOf(
					node,
					trial,
					resolving,
					{
						pendingProtocols:
							pendingProtocols.get(scope) ?? new Set(),
						settling,
						unsettled,
					},
					cyclicProtocols,
				)
			} catch (error) {
				// Only `NotHoistedYet` is retried. Any other throw is a
				// compiler bug, reported against the declaration.
				if (error instanceof NotHoistedYet) {
					remainingNodes.push(pending)
				} else {
					let refusal = new Diagnostics()

					refusal.reportInternalError(error, node.position)
					sink(node, refusal)
				}

				continue
			}

			let name = node.name.content
			let kind = bindingKind(node)
			let taken = isTaken(scope, kind, name)

			// Only an Error keeps a declaration back. A kept resolution's
			// Warnings go to the sink now, since a hoisted Type is not resolved
			// again.
			if (!trial.diagnostics.containsErrors() && !taken) {
				sink(node, trial.diagnostics)

				if (kind === "protocol") {
					let protocol = result as common.ProtocolType

					bindProtocol(scope, name, protocol)
					registerProtocol(scope, protocol)
				} else if (kind === "type") {
					bindHoistedType(
						groups,
						node as HoistableTypeNode,
						scope,
						result as common.Type,
						sink,
					)
				} else {
					// A bodied static Property is enriched during the rounds,
					// so a hoisted value is counted as a Type is.
					bindDeclaredValue(scope, node.name, result as common.Type)
					countTypeDeclaration()
				}

				if (
					node.nodeType === "FunctionStatement" ||
					node.nodeType === "OverloadedFunctionStatement" ||
					node.nodeType === "NamespaceDefinitionStatement"
				) {
					scope.constants.add(node.name.content)
				}

				// The predicate aliases are read once the Namespace is in
				// Scope, since a body's calls on `@` may land on it. See
				// "Predicate aliases" in DEVELOPMENT.md.
				if (node.nodeType === "NamespaceDefinitionStatement") {
					let namespaceType = result as common.NamespaceType
					let reread = (): boolean =>
						sunk(node, enrichment, sink, (again) =>
							derivePredicateAliases(node, namespaceType, again),
						)

					hoistGeneration++

					if (!reread()) {
						unreadAliases.push({
							blocks: (conjunct) =>
								conjunct.namespaceName === node.name.content,
							reread,
							attemptedAt: hoistGeneration,
						})
					}
				} else if (node.nodeType === "ProtocolDeclarationStatement") {
					// The same for a Protocol's provided Methods.
					let protocolType = result as common.ProtocolType
					let reread = (): boolean =>
						sunk(node, enrichment, sink, (again) =>
							deriveProvidedPredicateAliases(
								node,
								protocolType,
								again,
							),
						)

					if (!reread()) {
						let names = new Set(Object.keys(protocolType.methods))

						unreadAliases.push({
							blocks: (conjunct) =>
								names.has(conjunct.methodName),
							reread,
							attemptedAt: hoistGeneration,
						})
					}
				}

				// A refined Alias joins the fill list with the object the fill
				// writes into, inside the wrapper for a generic Alias.
				if (node.nodeType === "TypeAliasStatement") {
					let refinement = pendingRefinementIn(result as common.Type)

					if (refinement !== null) {
						pendingPredicates.push({
							node,
							enrichment,
							refinement,
						})
					}
				}

				hoistedTypes.set(node, result)
			} else {
				remainingNodes.push(pending)
			}
		}

		// A stall may only wait on a group that a member never settles.
		let stuck =
			remainingNodes.length === pendingNodes.length &&
			!seeded &&
			!filled &&
			!releaseStalledGroups(groups)

		// The first round that makes no progress is followed by one that
		// settles, and a second ends the hoist.
		if (stuck && settling !== null) {
			break
		}

		settling = stuck
			? new Set(units.map((unit) => modulePathOf(unit.enrichment.scope)))
			: null

		pendingNodes = remainingNodes
	}

	// The last declarations to hoist were never offered to the seeding, and
	// an import naming one still has to bind before the bodies.
	seedRound?.("final")
	hoistRefusedDeclarations(pendingNodes, sink, hoistedTypes)

	// The final reading, after the seeding, since an answering Namespace may
	// arrive through an import. Nothing past hoisting meets `conjuncts: null`.
	rereadAliases("final")
	fillPendingPredicates(pendingPredicates, sink, hoistedTypes, "final")

	// After the final seeding, so a clause is dropped only where its Protocol
	// never arrives. The rounds solved against unsettled clauses, so every
	// Scope's memo is dropped.
	let settledAny = false

	for (let unit of units) {
		for (let node of unit.nodes) {
			let type = hoistedTypes.get(node)

			if (
				type?.kind === "Namespace" &&
				node.nodeType === "NamespaceDefinitionStatement" &&
				sunk(node, unit.enrichment, sink, (trial) =>
					settleConformanceClauses(type, node, trial, unsettled),
				)
			) {
				settledAny = true
			}
		}
	}

	if (settledAny) {
		for (let unit of units) {
			invalidateScopeMemos(unit.enrichment.scope)
		}
	}

	// Each recursive declaration is resolved once against the seeded Errors,
	// after the rounds so what else it names has hoisted. Its Diagnostics are
	// reported, so a typo inside a cycle still surfaces.
	finishGroups(groups, sink)

	for (let { node, enrichment } of recursiveNodes) {
		let result = sunk(node, enrichment, sink, (trial): common.Type => {
			// A throw here is a compiler bug, reported as one. The seeded
			// Error stays.
			try {
				return node.nodeType === "TypeAliasStatement"
					? resolveTypeAliasStatementType(node, trial)
					: resolveChoiceDeclarationStatementType(node, trial)
			} catch (error) {
				trial.diagnostics.reportInternalError(error, node.position)

				return { kind: "Error" }
			}
		})

		bindType(enrichment.scope, node.name.content, result)
		hoistedTypes.set(node, result)
	}

	// Where every declaration hoisted, a provided body whose `@` the
	// syntactic reading loses takes its reads from its typing. Each is typed
	// against the others' syntactic reads, which only ask for more.
	if (pendingNodes.length === 0) {
		let narrowed = units.flatMap((unit) =>
			unit.nodes.flatMap((node) => {
				let type = hoistedTypes.get(node)

				return node.nodeType === "ProtocolDeclarationStatement" &&
					type?.kind === "Protocol"
					? [
							{
								type,
								reads: typedProvidedReads(
									node,
									type,
									unit.enrichment,
								),
							},
						]
					: []
			}),
		)

		for (let { type, reads } of narrowed) {
			Object.assign(type.providedReads ?? {}, reads)
		}

		if (narrowed.some(({ reads }) => Object.keys(reads).length > 0)) {
			for (let scope of new Set(
				units.map((unit) => unit.enrichment.scope),
			)) {
				invalidateScopeMemos(scope)
			}
		}
	}

	return hoistedTypes
}

// The table of a Scope a hoisted declaration binds its name in.
function bindingKind(
	node: HoistableStatementNode,
): "type" | "protocol" | "value" {
	switch (node.nodeType) {
		case "TypeAliasStatement":
		case "ChoiceDeclarationStatement":
			return "type"
		case "ProtocolDeclarationStatement":
			return "protocol"
		default:
			return "value"
	}
}

// Whether the Scope already binds the name in that table, which the hoist
// never overwrites.
function isTaken(
	scope: enricher.Scope,
	kind: "type" | "protocol" | "value",
	name: string,
): boolean {
	let table =
		kind === "type"
			? scope.types
			: kind === "protocol"
				? scope.protocols
				: scope.members

	return table[name] != null
}

// One round's reading of a declaration. A refined Alias reads only its
// skeleton, since the fill reads the predicate later. See "Reading a refined
// Alias" in DEVELOPMENT.md.
function hoistedTypeOf(
	node: HoistableStatementNode,
	enrichment: Enrichment,
	// Where a Type declaration reads its names: its Scope with the back edges
	// of its recursive group, if any.
	resolving: enricher.Scope,
	round: HoistRound,
	// The Protocols whose extensions form a cycle.
	cyclic: ReadonlySet<parser.ProtocolDeclarationStatementNode>,
): common.Type | common.ProtocolType {
	switch (node.nodeType) {
		case "TypeAliasStatement":
			return resolveTypeAliasStatementSkeleton(
				node,
				enrichment.within(resolving),
			)
		case "ChoiceDeclarationStatement":
			return resolveChoiceDeclarationStatementType(
				node,
				enrichment.within(resolving),
			)
		case "FunctionStatement":
			return resolveFunctionSignatureType(node.value, enrichment)
		case "OverloadedFunctionStatement":
			return resolveOverloadedFunctionStatementType(node, enrichment)
		case "ProtocolDeclarationStatement":
			return resolveProtocolDeclarationStatementType(node, enrichment, {
				deferOnPendingProtocols: round.pendingProtocols,
				ignoreExtensions: cyclic.has(node),
			})
		case "NamespaceDefinitionStatement":
			return resolveNamespaceDefinitionStatementType(
				node,
				enrichment,
				round,
			)
	}
}

// Reads a declaration in a trial, whose collector goes to the sink with the
// declaration.
function sunk<Result>(
	node: parser.ImplementationNode,
	enrichment: Enrichment,
	sink: HoistDiagnosticSink,
	read: (trial: Enrichment) => Result,
): Result {
	let trial = enrichment.trial()
	let result = read(trial)

	sink(node, trial.diagnostics)

	return result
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

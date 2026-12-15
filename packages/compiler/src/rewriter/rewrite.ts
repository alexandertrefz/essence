import * as path from "node:path"

import { generate } from "@essence-lang/escodegen"
import type { common } from "@essence-lang/interfaces"
import { RUNTIME_DIRECTORY } from "@essence-lang/runtime"
import { runtimeNamespaceNames } from "@essence-lang/runtime"
import type * as estree from "estree"

import { unappliedIdentity } from "../helpers/appliedProtocols"
import {
	conditionallyStructuralNamespaces,
	derivedEnumerableNamespaceName,
	derivedEquatableNamespaceName,
	derivedPrintableNamespaceName,
	structurallyEquatableNamespaces,
} from "../helpers/conformance"
import { openArgumentHoles } from "../helpers/defaults"
import { displayProtocolName } from "../helpers/describe"
import { associatedWitnessKey, projectionWitness } from "../helpers/names"
import { finiteDescriptor } from "../types/recursive"
import { typeContainsRefinement, withoutRecordNames } from "../types/walks"
import {
	collectingConstantPool,
	constantPoolBand,
	type PooledConstant,
	pooledReference,
	withoutConstantPool,
} from "./constantPool"
import { rewriteDistinctRecord } from "./distinctRecords"
import {
	BUNDLE_TARGET,
	type EmitTarget,
	moduleSpelling,
	RUNTIME_PACKAGE,
	spelledFrom,
} from "./emitTarget"
import { walkEstree } from "./estreeWalk"
import { rewriteExistential } from "./existentials"
import { listStepRead, requirementChecks, spineRead } from "./handlerChecks"
import { heldBack } from "./lazyArguments"
import {
	createdInteger,
	inlineLoopExpression,
	inlineLoopStatement,
	loopAssignment,
	loopDeclaration,
	loopIdentifier,
} from "./loops"
import {
	PRELUDE_SPECIFIER,
	moduleSpecifier,
	type ModuleSources,
} from "./moduleSources"
import {
	compilerOwnedNames,
	entryNames,
	escapeName,
	isJavaScriptIdentifierName,
	mangleName,
} from "./names"
import {
	essenceMethodIdentifier,
	essenceMethodName,
	essencePropertyName,
	mergingNativeShimName,
	nativeShimName,
	type Prelude,
	type PreludeNamespace,
	protocolMemberIdentifier,
} from "./prelude"
import {
	checkEssenceMethodsAreDeclared,
	type EssenceMember,
	essenceMemberBands,
	preludeRoots,
	reachableEssenceMethods,
	referencedNames,
} from "./preludeReach"
import {
	graphProvidedMethods,
	protocolPreludeNamespaces,
	providedMethodDeclarations,
	type ProvidedMemberIdentifiers,
	providedMemberIdentifiers,
} from "./providedMethods"
import {
	coverageHead,
	rewriteCoverageCounter,
	rewriteRefutableConstant,
	rewriteTestAssertion,
	rewriteTestsSection,
	rewriteTestTrace,
	testEntryPointsExport,
	TESTING_MODULE,
} from "./tests"
import { graphExports, graphImports } from "./travelling"

export {
	BUNDLE_TARGET,
	type EmitTarget,
	emitTargetKey,
	RUNTIME_PACKAGE,
} from "./emitTarget"

// One Program in, the JavaScript text of one module out, the same text for
// the same Program. See "A lone Program and a graph" in DEVELOPMENT.md.
export function rewriteProgram(
	program: common.typedSimple.Program,
	// The standard library's prelude, optimised as the Program was.
	stdlibPrelude: Prelude,
): string {
	// The Program's own Protocol-provided Methods join the prelude, so one
	// const answers for every conformer.
	const stdlib = stdlibPrelude.namespaces
	const prelude = [...stdlib, ...protocolPreludeNamespaces([program], stdlib)]

	return withEmission(
		{
			spellings: new Map(),
			target: BUNDLE_TARGET,
			providedMembers: providedMemberIdentifiers(prelude),
			prelude: stdlibPrelude,
		},
		() => rewriteLoneProgram(program, prelude),
	)
}

function rewriteLoneProgram(
	program: common.typedSimple.Program,
	prelude: Array<PreludeNamespace>,
): string {
	// Reachability reads the typed Program. See "A lone Program and a graph"
	// in DEVELOPMENT.md.
	const freeFunctions = emission.prelude.freeFunctions
	// One pool for the whole file, shared by the prelude and the Program.
	const { value: rewritten, pool } = collectingConstantPool(() => {
		let implementation = rewriteImplementationSection(
			program.implementation,
		)
		// Tests share the pool and the reachability of the implementation.
		let tests =
			program.tests === null ? [] : rewriteTestsSection(program.tests)

		return {
			implementation,
			tests,
			essenceMembers: reachableEssenceMethods(
				prelude,
				preludeRoots(prelude, freeFunctions, [program]),
				freeFunctions,
			),
		}
	})
	const bands = essenceMemberBands(rewritten.essenceMembers)
	const constantPool = constantPoolBand(pool, rewritten.implementation)
	const essenceMembers = rewritten.essenceMembers

	const rewrittenProgram: estree.Program = {
		type: "Program",
		sourceType: "module",
		body: [
			// See "Module layout" in DEVELOPMENT.md.
			...runtimeImports(lonelyRuntimeNames(program)),
			...(program.coverage === null
				? []
				: coverageHead(program.coverage, null)),
			...bands.functions,
			...constantPool,
			...bands.values,
			...rewritten.implementation,
			...rewritten.tests,
			...(program.tests === null ? [] : [testEntryPointsExport()]),
		],
	}

	checkEssenceMethodsAreDeclared(
		rewrittenProgram,
		new Set(essenceMembers.keys()),
	)

	return generateProgram(rewrittenProgram)
}

const generateFormat = {
	indent: {
		style: "\t",
		base: 0,
		adjustMultilineComment: false,
	},
	newline: "\n",
	space: " ",
	quotes: "double",
}

// The Essence text of every Module a `loc.source` can name, keyed by
// canonical path. See "Source maps" in DEVELOPMENT.md.
export type SourceMapOptions = {
	sourceTexts: ReadonlyMap<string, string>
}

// The shape `sourceMapWithCode` answers with. The escodegen fork's
// declarations omit this mode and this shape, so the call is cast.
type GeneratedWithSourceMap = {
	code: string
	map: {
		toJSON(): {
			version: number
			sources: Array<string>
			names: Array<string>
			mappings: string
			file?: string
			sourcesContent?: Array<string | null>
		}
	}
}

function generateProgram(
	program: estree.Program,
	sourceMap?: SourceMapOptions,
): string {
	if (sourceMap === undefined) {
		return generate(program, { format: generateFormat })
	}

	let { code, map } = generate(program, {
		format: generateFormat,
		sourceMap: true,
		sourceMapWithCode: true,
	} as never) as unknown as GeneratedWithSourceMap

	let json = map.toJSON()

	json.sourcesContent = json.sources.map(
		(source) => sourceMap.sourceTexts.get(source) ?? null,
	)

	return `${code}\n${sourceMapComment(json)}`
}

// The map rides inside the module's text, since esbuild composes an inline
// map a plugin serves. See "Source maps" in DEVELOPMENT.md.
function sourceMapComment(map: object): string {
	let encoded = Buffer.from(JSON.stringify(map)).toString("base64")

	return `//# sourceMappingURL=data:application/json;base64,${encoded}`
}

// One Module of a bundle: its canonical path, which its Choices take their
// identity from, and its Program.
export type ModuleInput = {
	filePath: string
	program: common.typedSimple.Program
	// The Module's Essence source, read only for a source map.
	sourceText?: string
}

// A whole graph of Modules, emitted as one bundle's worth of JavaScript with
// a shared prelude Module. See "A lone Program and a graph" in DEVELOPMENT.md.
export function rewriteModules(
	modules: Array<ModuleInput>,
	entryPath: string,
	options: {
		// The standard library's prelude, optimised as the Modules were.
		prelude: Prelude
		sourcemap?: boolean
		emit?: EmitTarget
	},
): ModuleSources {
	let target = options.emit ?? BUNDLE_TARGET
	let spellingDirectory = spelledFrom(entryPath, target)
	let spellings = new Map(
		modules.map((module) => [
			module.filePath,
			moduleSpelling(spellingDirectory, module.filePath),
		]),
	)
	let sourceTexts: ReadonlyMap<string, string> | null =
		options.sourcemap === true
			? new Map(
					modules.flatMap((module) =>
						module.sourceText === undefined
							? []
							: [[module.filePath, module.sourceText] as const],
					),
				)
			: null

	// A Module declares its own Protocols' provided Methods, so the prelude
	// holds the standard library alone. See "Provided Methods in a graph" in
	// DEVELOPMENT.md.
	let prelude = options.prelude.namespaces
	let { protocols, providedMembers, homes } = graphProvidedMethods(
		modules,
		prelude,
	)

	return withEmission(
		{ spellings, target, providedMembers, prelude: options.prelude },
		() => {
			let freeFunctions = options.prelude.freeFunctions
			// A pool per Module, since a Module's names are not in scope in
			// another. It is built first, because its constants' reads decide the
			// Module's imports.
			let bodies = modules.map((module) => {
				let { value: body, pool } = collectingConstantPool(() =>
					withSourcePath(module.filePath, () => [
						...providedMethodDeclarations(
							protocols.get(module.filePath)!,
							providedMembers,
							withoutConstantPool,
						),
						...rewriteImplementationSection(
							module.program.implementation,
						),
						// Tests share the Module's pool.
						...(module.program.tests === null
							? []
							: rewriteTestsSection(module.program.tests)),
					]),
				)

				let band = constantPoolBand(pool, body)
				let imports = graphImports(
					referencedNames([body, band]),
					module,
					homes,
				)

				return { module, body, pool: band, imports }
			})
			let exported = graphExports(
				homes,
				modules,
				bodies.map(({ imports }) => imports),
			)

			let { value: essenceMembers, pool: preludePool } =
				collectingConstantPool(() =>
					reachableEssenceMethods(
						prelude,
						preludeRoots(
							prelude,
							freeFunctions,
							modules.map((module) => module.program),
						),
						freeFunctions,
						// A host's prelude holds the whole standard library. See
						// "Emit targets" in DEVELOPMENT.md.
						target.mode === "host" ? "whole" : "reached",
					),
				)

			let declared = new Set(essenceMembers.keys())
			// A provided Method is declared by one Module and imported by the rest.
			let reachable = new Set([...declared, ...homes.keys()])
			let sources = new Map<string, string>()
			let preludeProgram = preludeModule(essenceMembers, preludePool)

			checkEssenceMethodsAreDeclared(preludeProgram, declared)
			sources.set(PRELUDE_SPECIFIER, generateProgram(preludeProgram))

			// The entry exports the test entry points whenever any Module has
			// tests, because a bundle exports what its entry exports.
			let testRegistry = modules.some(
				(module) => module.program.tests !== null,
			)

			for (let { module, body, pool, imports } of bodies) {
				let provides = exported.get(module.filePath) ?? []
				let published = [
					...moduleExports(module.program, spellings),
					...(provides.length === 0 ? [] : [namedExport(provides)]),
					...(testRegistry && module.filePath === entryPath
						? [testEntryPointsExport()]
						: []),
				]
				// Built before `referencedNames`, because the coverage head names
				// `$testing`.
				let head =
					module.program.coverage === null
						? []
						: coverageHead(
								module.program.coverage,
								module.filePath,
								protocols.get(module.filePath)!.length > 0,
							)
				let names = referencedNames([body, pool, published, head])
				let preludeNames = [...essenceMembers.keys()].filter((name) =>
					names.has(name),
				)

				let moduleProgram: estree.Program = {
					type: "Program",
					sourceType: "module",
					body: [
						...runtimeImports(names),
						...(preludeNames.length === 0
							? []
							: [
									namedImport(
										preludeNames.map((name) => [
											name,
											name,
										]),
										PRELUDE_SPECIFIER,
									),
								]),
						...moduleImports(module.program, spellings),
						...[...imports].map(([home, imported]) =>
							namedImport(
								imported.map((name) => [name, name]),
								moduleSpecifier(spellings.get(home)!),
							),
						),
						// Above everything else, so a top-level Statement's counter
						// finds its name bound.
						...head,
						...pool,
						...body,
						...published,
					],
				}

				checkEssenceMethodsAreDeclared(moduleProgram, reachable)
				sources.set(
					moduleSpecifier(spellings.get(module.filePath)!),
					generateProgram(
						moduleProgram,
						sourceTexts === null ? undefined : { sourceTexts },
					),
				)
			}

			return {
				entry: moduleSpecifier(
					spellings.get(entryPath) ??
						moduleSpelling(spellingDirectory, entryPath),
				),
				sources,
			}
		},
	)
}

// The shared prelude as its own Module, exporting every const it holds.
// See "A lone Program and a graph" in DEVELOPMENT.md.
function preludeModule(
	members: Map<string, EssenceMember>,
	pool: Map<string, PooledConstant>,
): estree.Program {
	let bands = essenceMemberBands(members)
	let constantPool = constantPoolBand(pool)
	let names = [...members.keys()]

	return {
		type: "Program",
		sourceType: "module",
		body: [
			...runtimeImports(
				referencedNames([bands.functions, constantPool, bands.values]),
			),
			...bands.functions,
			...constantPool,
			...bands.values,
			...(names.length === 0
				? []
				: [namedExport(names.map((name) => [name, name]))]),
		],
	}
}

// The runtime modules emitted code reads under an alias of the compiler's own
// rather than as a builtin Namespace.
const runtimeModuleAliases = [
	["$_", "functions"],
	["$type", "type"],
	["$helpers", "internalHelpers"],
	// The test runtime, which only a test or coverage compile names.
	["$testing", "Testing"],
	// Also the `Future` Namespace's runtime module. `start` and `complete`
	// emit through this alias.
	["$future", "Future"],
	// The capabilities `from host { … }` binds, each read where it is used.
	["$host", "Host"],
] as const

// What a lone Program's head imports: every runtime module, and the test
// runtime when the Program has tests or coverage.
function lonelyRuntimeNames(program: common.typedSimple.Program): Set<string> {
	let names = allRuntimeNames()

	if (program.tests !== null || program.coverage !== null) {
		names.add(TESTING_MODULE)
	}

	return names
}

// Every runtime module but the test runtime, whose import would claim the
// Program has tests. See "Runtime imports" in DEVELOPMENT.md.
function allRuntimeNames(): Set<string> {
	return new Set([
		...runtimeNamespaceNames,
		...runtimeModuleAliases
			.map(([name]) => name)
			.filter((name) => name !== TESTING_MODULE),
	])
}

// The `import * as <Name>` head of one emitted module, for the runtime
// modules `names` mentions.
function runtimeImports(
	names: ReadonlySet<string>,
): Array<estree.ImportDeclaration> {
	let imports: Array<estree.ImportDeclaration> = []

	for (let name of runtimeNamespaceNames) {
		if (names.has(name)) {
			imports.push(internalImport([importNamespaceSpecifier(name)], name))
		}
	}

	for (let [name, fileName] of runtimeModuleAliases) {
		if (names.has(name)) {
			imports.push(
				internalImport([importNamespaceSpecifier(name)], fileName),
			)
		}
	}

	return imports
}

// What one Module imports from the others, grouped per Module in source
// order. A dependency that binds nothing still gets a bare `import "…"`, so it
// runs first. See "Module layout" in DEVELOPMENT.md.
function moduleImports(
	program: common.typedSimple.Program,
	spellings: ReadonlyMap<string, string>,
): Array<estree.ImportDeclaration> {
	let named = new Map<string, Array<[string, string]>>()
	let mentioned: Array<string> = []

	let mention = (specifier: string): void => {
		if (!named.has(specifier)) {
			named.set(specifier, [])
			mentioned.push(specifier)
		}
	}

	for (let entry of program.imports?.entries ?? []) {
		let specifier = specifierOf(entry.modulePath, spellings)

		if (specifier === null) {
			continue
		}

		mention(specifier)

		if (entry.runtime) {
			named.get(specifier)!.push(entryNames(entry))
		}
	}

	// A re-exported Module is a dependency too.
	for (let entry of program.exports?.entries ?? []) {
		let specifier = specifierOf(entry.modulePath, spellings)

		if (specifier !== null && !entry.runtime) {
			mention(specifier)
		}
	}

	return mentioned.map((specifier) =>
		namedImport(named.get(specifier)!, specifier),
	)
}

// What one Module publishes, under the names its export block gave. A
// re-export forwards straight from the Module it names, and an erased name
// publishes nothing.
function moduleExports(
	program: common.typedSimple.Program,
	spellings: ReadonlyMap<string, string>,
): Array<estree.ExportNamedDeclaration> {
	let local: Array<[string, string]> = []
	let forwarded = new Map<string, Array<[string, string]>>()

	for (let entry of program.exports?.entries ?? []) {
		if (!entry.runtime) {
			continue
		}

		let names = entryNames(entry)
		let specifier = specifierOf(entry.modulePath, spellings)

		if (specifier === null) {
			local.push(names)

			continue
		}

		let entries = forwarded.get(specifier)

		if (entries === undefined) {
			forwarded.set(specifier, [names])
		} else {
			entries.push(names)
		}
	}

	return [
		...(local.length === 0 ? [] : [namedExport(local)]),
		...[...forwarded].map(([specifier, names]) =>
			namedExport(names, specifier),
		),
	]
}

function specifierOf(
	modulePath: string | null,
	spellings: ReadonlyMap<string, string>,
): string | null {
	if (modulePath === null) {
		return null
	}

	let spelling = spellings.get(modulePath)

	return spelling === undefined ? null : moduleSpecifier(spelling)
}

function namedImport(
	names: Array<[string, string]>,
	specifier: string,
): estree.ImportDeclaration {
	return {
		type: "ImportDeclaration",
		specifiers: names.map(([imported, local]) => ({
			type: "ImportSpecifier",
			imported: { type: "Identifier", name: imported },
			local: { type: "Identifier", name: local },
		})),
		attributes: [],
		source: { type: "Literal", value: specifier },
	}
}

function namedExport(
	names: Array<[string, string]>,
	specifier?: string,
): estree.ExportNamedDeclaration {
	return {
		type: "ExportNamedDeclaration",
		declaration: null,
		specifiers: names.map(([local, exported]) => ({
			type: "ExportSpecifier",
			local: { type: "Identifier", name: local },
			exported: { type: "Identifier", name: exported },
		})),
		attributes: [],
		...(specifier === undefined
			? {}
			: { source: { type: "Literal" as const, value: specifier } }),
	}
}

// What is being emitted, for emission sites too deep to be handed it: the
// graph's Module spellings and their target. Empty and `bundle` outside
// `rewriteModules`.
type Emission = {
	spellings: ReadonlyMap<string, string>
	target: EmitTarget
	providedMembers: ProvidedMemberIdentifiers
	prelude: Prelude
}

let emission: Emission = {
	spellings: new Map(),
	target: BUNDLE_TARGET,
	providedMembers: new Map(),
	prelude: {
		namespaces: [],
		freeFunctions: [],
		nativeFreeFunctions: new Set(),
	},
}

// Restored in `finally`, so a throw out of one bundle can not leave the next
// rendering its tags against another graph.
function withEmission<Value>(next: Emission, emit: () => Value): Value {
	let outer = emission

	emission = next

	try {
		return emit()
	} finally {
		emission = outer
	}
}

// The canonical path of the Module being emitted, which a node's `loc`
// names. Null outside a Module's pass in `rewriteModules`, so nothing is mapped.
let currentSourcePath: string | null = null

function withSourcePath<Value>(
	sourcePath: string | null,
	emit: () => Value,
): Value {
	let previousSourcePath = currentSourcePath
	currentSourcePath = sourcePath

	try {
		return emit()
	} finally {
		currentSourcePath = previousSourcePath
	}
}

// Emits code the compiler writes of its own accord without a mapping.
export function unmapped<Value>(emit: () => Value): Value {
	return withSourcePath(null, emit)
}

// An Essence Position counts columns from 1, estree from 0. Undefined for a
// node with no Position or outside a Module's pass, which leaves it unmapped.
function locOf(
	position: common.Position | undefined,
): estree.SourceLocation | undefined {
	if (position === undefined || currentSourcePath === null) {
		return undefined
	}

	return {
		source: currentSourcePath,
		start: {
			line: position.start.line,
			column: position.start.column - 1,
		},
		end: {
			line: position.end.line,
			column: position.end.column - 1,
		},
	}
}

// One nominal identity as the emitted Modules spell it, with the declaring
// Module's path replaced by its spelling. See "Case tags and identities" in
// DEVELOPMENT.md.
export function renderIdentity(text: string): string {
	for (let [modulePath, spelling] of emission.spellings) {
		if (text.startsWith(`${modulePath}#`)) {
			return `${spelling}${text.slice(modulePath.length)}`
		}
	}

	return text
}

// `renderIdentity` for a caller with one identity and no graph, such as a
// host building a Case value. See "Case tags and identities" in
// DEVELOPMENT.md.
export function emittedIdentity(
	entryPath: string,
	identity: string,
	target: EmitTarget = BUNDLE_TARGET,
): string {
	let separator = identity.lastIndexOf("#")
	let modulePath = identity.slice(0, separator)

	if (separator === -1 || !path.isAbsolute(modulePath)) {
		return identity
	}

	return `${moduleSpelling(
		spelledFrom(entryPath, target),
		modulePath,
	)}${identity.slice(separator)}`
}

function rewriteImplementationSection(
	implementation: common.typedSimple.ImplementationSectionNode,
): Array<estree.ModuleDeclaration | estree.Statement> {
	// The outermost block a user Namespace can be declared in is a Scope like
	// every inner block.
	return withNamespaceScope(() =>
		implementation.nodes.flatMap((node) => rewriteStatements(node)),
	)
}

// #region Statements

// One Statement in, its emitted Statements out, each carrying the node's
// Position. An intrinsic Statement and a looped Function's turn emit several.
export function rewriteStatements(
	node: common.typedSimple.ImplementationNode,
): Array<estree.Statement> {
	let statements =
		node.nodeType === "IntrinsicStatement"
			? rewriteIntrinsicStatement(node)
			: node.nodeType === "TailCallStatement"
				? rewriteTailCallStatement(node)
				: [rewriteStatementByKind(node)]

	return withStatementLocation(statements, node.position)
}

export function withStatementLocation(
	statements: Array<estree.Statement>,
	position: common.Position | undefined,
): Array<estree.Statement> {
	let loc = locOf(position)

	if (loc !== undefined) {
		for (let statement of statements) {
			statement.loc = loc
		}
	}

	return statements
}

function rewriteStatementByKind(
	node: Exclude<
		common.typedSimple.ImplementationNode,
		| common.typedSimple.IntrinsicStatementNode
		| common.typedSimple.TailCallStatementNode
	>,
): estree.Statement {
	switch (node.nodeType) {
		case "VariableDeclarationStatement":
			return rewriteVariableDeclarationStatement(node)
		case "NamespaceDefinitionStatement":
			return rewriteNamespaceDefinitionStatement(node)
		case "TypeAliasStatement":
			return rewriteTypeAliasStatement(node)
		case "ProtocolDeclarationStatement":
			return rewriteProtocolDeclarationStatement(node)
		case "ConditionalStatement":
			return rewriteConditionalStatement(node)
		case "ReturnStatement":
			return rewriteReturnStatement(node)
		case "FunctionStatement":
			return rewriteFunctionStatement(node)
		case "TestAssertionStatement":
			return rewriteTestAssertion(node)
		case "RefutableConstantStatement":
			return rewriteRefutableConstant(node)
		default:
			return rewriteExpressionStatement(node)
	}
}

function rewriteVariableDeclarationStatement(
	node: common.typedSimple.VariableDeclarationStatementNode,
): estree.VariableDeclaration {
	return {
		type: "VariableDeclaration",
		declarations: [
			{
				type: "VariableDeclarator",
				id: rewriteIdentifier(node.name),
				init: rewriteExpression(node.value),
			},
		],
		kind: node.isConstant ? "const" : "let",
	}
}

function rewriteNamespaceDefinitionStatement(
	node: common.typedSimple.NamespaceDefinitionStatementNode,
): estree.ClassDeclaration {
	// Declared before the body, because a Namespace is in scope inside its own
	// Methods: `quadrupledValue` calling `@::doubledValue()` names this class.
	declareUserNamespace(node.name.name)

	return {
		type: "ClassDeclaration",
		id: {
			type: "Identifier",
			name: namespaceIdentifierName(node.name.name),
		},
		superClass: null,
		body: {
			type: "ClassBody",
			body: [
				...Object.entries(
					node.properties,
				).map<estree.PropertyDefinition>(([name, value]) => {
					return {
						type: "PropertyDefinition",
						key: memberKey(namespaceMemberName(name)),
						value: rewriteExpression(value),
						computed: false,
						static: true,
					}
				}),
				...Object.entries(node.methods).map<estree.MethodDefinition>(
					([name, method]) => {
						return {
							type: "MethodDefinition",
							key: memberKey(namespaceMemberName(name)),
							value: rewriteFunctionExpression(
								method.method.value,
							),
							kind: "method",
							computed: false,
							static: true,
						}
					},
				),
			],
		},
	}
}

// One bodied standard library Method as its own top-level const, named as
// the Simplifier mangled it:
//
//   const $es_Boolean_isNot = function (_self, other) { … }
//
// `builtins.spec.ts` fails a bodied Method that the runtime also exports.
export function rewriteEssenceMember(
	name: string,
	method: common.typedSimple.Method,
): estree.VariableDeclaration {
	return {
		type: "VariableDeclaration",
		kind: "const",
		declarations: [
			{
				type: "VariableDeclarator",
				id: { type: "Identifier", name },
				init: rewriteFunctionExpression(method.method.value),
			},
		],
	}
}

// The frame a native Method's default is evaluated in, as its own const:
//
//   const $es_String_trim = (_self, side = $type.createCase("Side#BothEnds")) =>
//       String.trim(_self, side)
//
// It passes every Parameter on, so the native's contract is unchanged. The
// callee is spelled by hand, since `namespaceMember` would answer with the shim.
export function rewriteNativeShim(
	namespaceName: string,
	shim: common.typedSimple.NativeShimNode,
): estree.VariableDeclaration {
	let native = memberRead(
		{ type: "Identifier", name: namespaceIdentifierName(namespaceName) },
		isBuiltinNamespaceReference(namespaceName)
			? shim.memberName
			: namespaceMemberName(shim.memberName),
	)

	let call: estree.CallExpression = {
		type: "CallExpression",
		optional: false,
		callee: native,
		arguments: shim.parameters.map((parameter) =>
			rewriteIdentifier(parameter.internalName),
		),
	}

	return {
		type: "VariableDeclaration",
		kind: "const",
		declarations: [
			{
				type: "VariableDeclarator",
				id: {
					type: "Identifier",
					name: essenceMethodIdentifier(
						namespaceName,
						shim.memberName,
					),
				},
				init: {
					type: "ArrowFunctionExpression",
					// A block only where a Record default is merged in first.
					expression: shim.prologue.length === 0,
					params: shim.parameters.map((parameter) =>
						rewriteParameter(parameter),
					),
					body:
						shim.prologue.length === 0
							? call
							: {
									type: "BlockStatement",
									body: [
										...shim.prologue.flatMap((statement) =>
											rewriteStatements(statement),
										),
										{
											type: "ReturnStatement",
											argument: call,
										},
									],
								},
				},
			},
		],
	}
}

// One standard library static Property with a value, as its own const in
// the value band. `static EMPTY: String = ""` becomes:
//
//   const $es_String_EMPTY = String.createString("")
export function rewriteEssenceProperty(
	namespaceName: string,
	memberName: string,
	value: common.typedSimple.ExpressionNode,
): estree.VariableDeclaration {
	return {
		type: "VariableDeclaration",
		kind: "const",
		declarations: [
			{
				type: "VariableDeclarator",
				id: {
					type: "Identifier",
					name: essenceMethodIdentifier(namespaceName, memberName),
				},
				init: rewriteExpression(value),
			},
		],
	}
}

function rewriteTypeAliasStatement(
	_node: common.typedSimple.TypeAliasStatementNode,
): estree.EmptyStatement {
	return { type: "EmptyStatement" }
}

function rewriteProtocolDeclarationStatement(
	_node: common.typedSimple.ProtocolDeclarationStatementNode,
): estree.EmptyStatement {
	return { type: "EmptyStatement" }
}

function rewriteConditionalStatement(
	node: common.typedSimple.ConditionalStatementNode,
): estree.IfStatement {
	let alternate: estree.Statement | null = null

	if (node.falseBody.length > 0) {
		if (
			node.falseBody.length === 1 &&
			node.falseBody[0].nodeType === "ConditionalStatement"
		) {
			let nested = node.falseBody[0]

			alternate = withStatementLocation(
				[rewriteConditionalStatement(nested)],
				nested.position,
			)[0]!
		} else {
			alternate = rewriteBlockStatement(node.falseBody)
		}
	}

	return {
		type: "IfStatement",
		test: conditionTest(node),
		consequent: rewriteBlockStatement(node.trueBody),
		alternate,
	}
}

// An Essence Boolean is an object, so the test reads its `value`, unless
// `unbox-conditions` left a raw JavaScript boolean.
function conditionTest(
	node: common.typedSimple.ConditionalStatementNode,
): estree.Expression {
	let condition = rewriteExpression(node.condition)

	return node.conditionIsRaw ? condition : valueRead(condition)
}

function rewriteReturnStatement(
	node: common.typedSimple.ReturnStatementNode,
): estree.ReturnStatement {
	return {
		type: "ReturnStatement",
		argument: rewriteExpression(node.expression),
	}
}

export function rewriteFunctionStatement(
	node: common.typedSimple.FunctionStatementNode,
): estree.FunctionDeclaration {
	return {
		type: "FunctionDeclaration",
		id: rewriteIdentifier(node.name),
		params: node.value.parameters.map((param) => rewriteParameter(param)),
		// A completing free Function answers with a Future, like a Method.
		body: completingBodyOf(node.value),
	}
}

// An Expression written for its effects. A call, an assignment or an `await`
// stands as it is. Any other value is bound in a block of its own. See
// "Discarded values" in DEVELOPMENT.md.
function discardedExpressionStatement(
	expression: estree.Expression,
): estree.Statement {
	// An `await` is a `complete` written for its effects; the wait is the
	// point.
	if (
		expression.type === "CallExpression" ||
		expression.type === "AssignmentExpression" ||
		expression.type === "AwaitExpression"
	) {
		return { type: "ExpressionStatement", expression }
	}

	return {
		type: "BlockStatement",
		body: [
			{
				type: "VariableDeclaration",
				kind: "let",
				declarations: [
					{
						type: "VariableDeclarator",
						id: { type: "Identifier", name: discardedValueName },
						init: expression,
					},
				],
			},
		],
	}
}

const discardedValueName = "$discarded_value"

// A Function the compiler wraps around what JavaScript can not say in an
// Expression position, called at once. When its body awaits, the wrapper is
// made `async` and its call awaited. See "Awaiting through wrappers" in
// DEVELOPMENT.md.
export function calledWrapper(
	callee: estree.FunctionExpression | estree.ArrowFunctionExpression,
	args: Array<estree.Expression>,
): estree.Expression {
	let call: estree.CallExpression = {
		type: "CallExpression",
		optional: false,
		callee,
		arguments: args,
	}

	if (!holdsAwait(callee.body)) {
		return call
	}

	callee.async = true

	return { type: "AwaitExpression", argument: call }
}

// Whether an `await` stands in this emitted JavaScript outside any Function
// of its own. It walks every field, so new node shapes need no listing.
export function holdsAwait(root: unknown): boolean {
	return walkEstree(root, (node) => {
		if (node["type"] === "AwaitExpression") {
			return "stop"
		}

		if (
			node["type"] === "FunctionExpression" ||
			node["type"] === "ArrowFunctionExpression" ||
			node["type"] === "FunctionDeclaration"
		) {
			return "skip"
		}

		return undefined
	})
}

function rewriteExpressionStatement(
	node:
		| common.typedSimple.ExpressionNode
		| common.typedSimple.VariableAssignmentStatementNode,
): estree.Statement {
	return discardedExpressionStatement(rewriteExpression(node))
}

// #endregion

// #region Expressions

export function rewriteExpression(
	node:
		| common.typedSimple.ExpressionNode
		| common.typedSimple.VariableAssignmentStatementNode,
): estree.Expression {
	let expression = rewriteExpressionByKind(node)
	let loc = locOf(node.position)

	if (loc !== undefined) {
		expression.loc = loc
	}

	return expression
}

function rewriteExpressionByKind(
	node:
		| common.typedSimple.ExpressionNode
		| common.typedSimple.VariableAssignmentStatementNode,
): estree.Expression {
	switch (node.nodeType) {
		case "VariableAssignmentStatement":
			return rewriteVariableAssignmentStatement(node)
		case "FunctionInvocation":
			return rewriteFunctionInvocation(node)
		case "MethodInvocation":
			return rewriteMethodInvocation(node)
		case "UnionMethodInvocation":
			return rewriteUnionMethodInvocation(node)
		case "Combination":
			return rewriteCombination(node)
		case "RecordValue":
			return rewriteRecordValue(node)
		case "StringValue":
			return rewriteStringValue(node)
		case "InterpolatedStringValue":
			return rewriteInterpolatedStringValue(node)
		case "IntegerValue":
			return rewriteIntegerValue(node)
		case "RationalValue":
			return rewriteRationalValue(node)
		case "BooleanValue":
			return rewriteBooleanValue(node)
		case "FunctionValue":
			return rewriteFunctionValue(node)
		case "LazyArgument":
			return heldBack(rewriteExpression(node.expression))
		case "ListValue":
			return rewriteListValue(node)
		case "DictionaryValue":
			return rewriteDictionaryValue(node)
		case "Lookup":
			return rewriteLookup(node)
		case "Identifier":
			return (
				projectionWitnessRead(node.name) ??
				(node.host === true
					? rewriteHostRead(node.name)
					: rewriteIdentifier(node))
			)
		case "Match":
			return rewriteMatch(node)
		case "Define":
			return rewriteDefine(node)
		case "ConformanceValue":
			return rewriteConformanceValue(node)
		case "ComposedConformance":
			return {
				type: "CallExpression",
				optional: false,
				callee: {
					type: "MemberExpression",
					optional: false,
					object: { type: "Identifier", name: "$type" },
					property: {
						type: "Identifier",
						name: "composedConformance",
					},
					computed: false,
				},
				arguments: node.parts.map(rewriteExpression),
			}
		case "CaseValue":
			return rewriteCaseValue(node)
		case "DistinctRecord":
			return rewriteDistinctRecord(node)
		case "TestTrace":
			return rewriteTestTrace(node)
		case "CoverageCounter":
			return rewriteCoverageCounter(node)
		case "Start":
			return rewriteStart(node)
		case "Complete":
			return rewriteComplete(node)
		case "Intrinsic":
			return rewriteIntrinsic(node)
		case "ExistentialValue":
		case "OpenedConformance":
		case "OpenedMethodInvocation":
			return rewriteExistential(node)
	}
}

// The Optimiser's intrinsics, each emitted as the JavaScript a runtime
// constructor or check would run, written out at the site.
function rewriteIntrinsic(
	node: common.typedSimple.IntrinsicNode,
): estree.Expression {
	switch (node.kind) {
		// The tag goes through `renderIdentity`, like every written tag. An
		// optional read answers `undefined` for a missing member, which is no
		// tag, so the test fails without throwing.
		case "tag-test":
			return {
				type: "BinaryExpression",
				operator: node.negated ? "!==" : "===",
				left: typeKeyRead(rewriteExpression(node.value), node.optional),
				right: { type: "Literal", value: renderIdentity(node.tag) },
			}
		// The general check, with the descriptor in an Expression position so
		// it can be pooled.
		case "type-test":
			return {
				type: "CallExpression",
				optional: false,
				callee: memberRead(
					{ type: "Identifier", name: "$type" },
					"isValueOfType",
				),
				arguments: [
					rewriteExpression(node.value),
					rewriteExpression(node.descriptor),
				],
			}
		case "type-descriptor":
			return typeDescriptorExpression(
				node.descriptor,
				"a pooled Type descriptor",
			)
		case "pooled-reference":
			return pooledReference(node)
		case "essence-boolean":
			return {
				type: "ConditionalExpression",
				test: rewriteExpression(node.value),
				consequent: memberRead(
					{ type: "Identifier", name: "Boolean" },
					"trueInstance",
				),
				alternate: memberRead(
					{ type: "Identifier", name: "Boolean" },
					"falseInstance",
				),
			}
		// The `.value` of an Essence Boolean, where a raw operand belongs.
		case "raw-boolean":
			return memberRead(rewriteExpression(node.value), "value")
		case "raw-boolean-op":
			// `&&` and `||` may skip their right-hand side, unlike the call
			// they replace. `lower-scalar-operations` builds one only where
			// skipping changes nothing.
			return node.other === null
				? {
						type: "UnaryExpression",
						operator: "!",
						prefix: true,
						argument: rewriteExpression(node.operand),
					}
				: {
						type: "LogicalExpression",
						operator: node.operator === "and" ? "&&" : "||",
						left: rewriteExpression(node.operand),
						right: rewriteExpression(node.other),
					}
		// JavaScript's `<`, `>`, `<=` and `>=` order a number against a bigint
		// exactly, so either representation of an Integer compares unguarded.
		case "raw-compare":
			return {
				type: "BinaryExpression",
				operator: node.operator,
				left: unboxedInteger(rewriteExpression(node.left)),
				right: unboxedInteger(rewriteExpression(node.right)),
			}
		case "raw-equals":
			return rawEquals(node)
		case "raw-arithmetic":
			return rawArithmetic(node)
		// Through `namespaceMember`, so a devirtualised Method is spelled as
		// its witness spelled it.
		case "direct-method":
			return namespaceMember(
				node.namespaceName,
				node.memberName,
				node.derivedDescriptor,
			)
		case "direct-record":
			return {
				type: "ObjectExpression",
				properties: [
					typeKeyProperty("Record"),
					...memberProperties(node.members),
				],
			}
		case "direct-case":
			return {
				type: "ObjectExpression",
				// The payload is spread first and the tag written over its
				// `"Record"` brand, as `createCase` does.
				properties: [
					...(node.payload === null
						? []
						: [
								{
									type: "SpreadElement" as const,
									argument: rewriteExpression(node.payload),
								},
							]),
					typeKeyProperty(renderIdentity(node.tag)),
					...memberProperties(node.members),
				],
			}
		case "spread-combination":
			// The spread of the left-hand Record carries the Type key.
			return node.rhs === null
				? {
						type: "ObjectExpression",
						properties: [
							{
								type: "SpreadElement",
								argument: rewriteExpression(node.lhs),
							},
							...memberProperties(node.members),
						],
					}
				: projectedCombination(node.lhs, node.rhs, node.rhsMembers)
		// `options.retries ?? 3`, one member of a rebuilt Record default. `??`
		// rather than `||`, since `false` and `0` are values.
		case "member-or-default":
			return {
				type: "LogicalExpression",
				operator: "??",
				left: memberPathRead(
					rewriteExpression(node.base),
					node.path,
					node.optional,
				),
				right: rewriteExpression(node.fallback),
			}
		case "dispatch-chain":
			return dispatchChain(node)
		// The hole a call leaves for a defaulted Parameter followed by another
		// Argument. The callee's parameter default consumes it.
		case "omitted-argument":
			return omittedArgument()
		// A walk in an Expression position, wrapped in an arrow to hold its
		// `while`. In a Statement position it is an intrinsic Statement instead.
		case "inline-loop":
			return inlineLoopExpression(node)
		// `build-lists-in-place` puts a build only where an inlined walk
		// writes its answer, which never reaches this switch.
		case "list-build":
			throw new Error(
				"Internal Compiler Error: a list build reached an ordinary Expression position — a build may only stand where an inlined walk writes its answer.",
			)
		case "direct-list":
			return {
				type: "ObjectExpression",
				properties: [
					typeKeyProperty("List"),
					{
						type: "Property",
						key: { type: "Identifier", name: "value" },
						value: {
							type: "ArrayExpression",
							elements: node.values.map((value) =>
								rewriteExpression(value),
							),
						},
						kind: "init",
						computed: false,
						method: false,
						shorthand: false,
					},
				],
			}
	}
}

// A Union dispatch decided in place, one conditional per tested case:
//
//   value[$type.typeKeySymbol] === "Shape#Circle"
//     ? Shapes.area(value)
//     : Shapes.area(value)
//
// A case without a test is the answer from there on. Only a tested last case
// falls through to `$type.noDispatchCaseMatched()`.
function dispatchChain(
	node: common.typedSimple.DispatchChainNode,
): estree.Expression {
	let chain: estree.Expression | null = null

	for (let index = node.cases.length - 1; index >= 0; index--) {
		let dispatchCase = node.cases[index]!
		let call = dispatchCaseCall(node, dispatchCase)

		chain =
			dispatchCase.test === null
				? call
				: {
						type: "ConditionalExpression",
						test: rewriteExpression(dispatchCase.test),
						consequent: call,
						alternate: chain ?? noDispatchCaseMatched(),
					}
	}

	let answer = chain ?? noDispatchCaseMatched()

	if (node.temporaries.length === 0) {
		return answer
	}

	// Values the branches read more than once become an arrow's Parameters,
	// evaluated once and in order, since no `let` fits an Expression position.
	return calledWrapper(
		{
			type: "ArrowFunctionExpression",
			expression: true,
			params: node.temporaries.map(
				(temporary): estree.Pattern => ({
					type: "Identifier",
					name: temporary.name,
				}),
			),
			body: answer,
		},
		node.temporaries.map((temporary) => rewriteExpression(temporary.value)),
	)
}

// One branch's call: the resolved Method, given the receiver, the shared
// Arguments with this branch's overrides, and this branch's witnesses.
function dispatchCaseCall(
	node: common.typedSimple.DispatchChainNode,
	dispatchCase: common.typedSimple.DispatchChainCase,
): estree.CallExpression {
	let values = [...node.arguments]

	for (let contextual of dispatchCase.contextualArguments) {
		values[contextual.index] = contextual.value
	}

	// Branches may leave out different Parameters, so each opens its own
	// holes, after the overrides.
	let written = values.map((value) => rewriteExpression(value))
	let receiver = rewriteExpression(node.receiver)
	let conformances = dispatchCase.conformanceArguments.map((value) =>
		rewriteExpression(value),
	)

	return {
		type: "CallExpression",
		optional: false,
		callee: namespaceMember(
			dispatchCase.namespaceName,
			dispatchCase.methodName,
			dispatchCase.derivedDescriptor,
			dispatchCase.omittedParameterIndices.length > 0,
			dispatchCase.providedBy,
			undefined,
			dispatchCase.derivedMembers,
		),
		arguments: openOmittedArguments(
			[receiver],
			written,
			dispatchCase.omittedParameterIndices,
			conformances,
		),
	}
}

// `void 0` rather than `undefined`, which a Program may bind:
// `constant undefined = 99` is legal Essence.
function omittedArgument(): estree.UnaryExpression {
	return {
		type: "UnaryExpression",
		operator: "void",
		prefix: true,
		argument: { type: "Literal", value: 0 },
	}
}

// The Simplifier's `expandOmittedArguments` for a dispatch branch, whose
// Argument list is only assembled here.
function openOmittedArguments(
	leading: Array<estree.Expression>,
	written: Array<estree.Expression>,
	omittedParameterIndices: Array<number>,
	trailing: Array<estree.Expression>,
): Array<estree.Expression> {
	return openArgumentHoles<estree.Expression>(
		leading,
		written,
		omittedParameterIndices,
		trailing,
		omittedArgument,
	)
}

function noDispatchCaseMatched(): estree.CallExpression {
	return {
		type: "CallExpression",
		optional: false,
		callee: memberRead(
			{ type: "Identifier", name: "$type" },
			"noDispatchCaseMatched",
		),
		arguments: [],
	}
}

// The runtime field a scalar wrapper holds its JavaScript value in.
export function valueRead(object: estree.Expression): estree.MemberExpression {
	return memberRead(object, "value")
}

// `Number.MAX_SAFE_INTEGER` as a literal, because emitted code imports the
// language's `Number` Namespace over the global.
export const SAFE_INTEGER = 9007199254740991

// Integers compare with `===`, which the canonical invariant makes exact.
// Strings go through the normalising runtime helper. See "Hybrid Integers" in
// DEVELOPMENT.md.
function rawEquals(node: common.typedSimple.RawEqualsNode): estree.Expression {
	if (node.scalar === "Integer") {
		return {
			type: "BinaryExpression",
			operator: node.negated ? "!==" : "===",
			left: unboxedInteger(rewriteExpression(node.left)),
			right: unboxedInteger(rewriteExpression(node.right)),
		}
	}

	let equals: estree.Expression = {
		type: "CallExpression",
		optional: false,
		callee: memberRead(
			{ type: "Identifier", name: "$helpers" },
			"stringEquals",
		),
		arguments: [
			rewriteExpression(node.left),
			rewriteExpression(node.right),
		],
	}

	return node.negated
		? {
				type: "UnaryExpression",
				operator: "!",
				prefix: true,
				argument: equals,
			}
		: equals
}

// `+`, `-` and `*` inline: both operands held as numbers and the answer in
// the safe range, or else the runtime's bigint path. See "Hybrid Integers" in
// DEVELOPMENT.md.
function rawArithmetic(
	node: common.typedSimple.RawArithmeticNode,
): estree.Expression {
	let left = rewriteExpression(node.left)
	let right = rewriteExpression(node.right)
	let escaped: estree.Expression = {
		type: "CallExpression",
		optional: false,
		callee: memberRead(
			{ type: "Identifier", name: "Integer" },
			escapedArithmetic[node.operator],
		),
		arguments: [unboxedInteger(left), unboxedInteger(right)],
	}

	// The guard reads each operand more than once, so an operand that can
	// not be repeated goes to the runtime whole.
	if (!isRepeatable(left) || !isRepeatable(right)) {
		return escaped
	}

	let leftValue = valueRead(left)
	let rightValue = valueRead(right)
	let answer: estree.Expression = {
		type: "BinaryExpression",
		operator: node.operator,
		left: leftValue,
		right: rightValue,
	}

	return {
		type: "ConditionalExpression",
		test: allOf([
			heldAsNumber(leftValue),
			heldAsNumber(rightValue),
			...withinSafeRange(answer),
		]),
		consequent: boxedInteger(answer),
		alternate: escaped,
	}
}

// An Integer around a value already known to be canonical, built as the
// runtime's constructor would build it.
function boxedInteger(value: estree.Expression): estree.ObjectExpression {
	return {
		type: "ObjectExpression",
		properties: [
			typeKeyProperty("Integer"),
			{
				type: "Property",
				key: { type: "Identifier", name: "value" },
				value,
				kind: "init",
				computed: false,
				method: false,
				shorthand: false,
			},
		],
	}
}

// The Integers walks build where they answer, by identity, so an enclosing
// walk can read the value without the box. See "Hybrid Integers" in
// DEVELOPMENT.md.
const exitBoxes = new WeakMap<estree.Expression, estree.Expression>()

export function exitBox(value: estree.Expression): estree.Expression {
	let box = createdInteger(value)

	exitBoxes.set(box, value)

	return box
}

// One Integer-valued Expression read for the value it holds, through both
// arms of a guarded arithmetic. See "Hybrid Integers" in DEVELOPMENT.md.
export function unboxedInteger(value: estree.Expression): estree.Expression {
	let held = exitBoxes.get(value)

	if (held !== undefined) {
		return held
	}

	if (value.type === "ConditionalExpression") {
		let guarded = boxedValue(value.consequent)

		if (guarded !== null) {
			return {
				type: "ConditionalExpression",
				test: value.test,
				consequent: guarded,
				alternate: valueRead(value.alternate),
			}
		}
	}

	return valueRead(value)
}

// The value inside an Integer object `boxedInteger` wrote, or null.
function boxedValue(node: estree.Expression): estree.Expression | null {
	if (node.type !== "ObjectExpression" || node.properties.length !== 2) {
		return null
	}

	let [tag, held] = node.properties

	if (
		tag?.type !== "Property" ||
		tag.value.type !== "Literal" ||
		tag.value.value !== "Integer" ||
		held?.type !== "Property" ||
		held.computed ||
		held.key.type !== "Identifier" ||
		held.key.name !== "value"
	) {
		return null
	}

	// `boxedInteger` wrote an Expression here, never a Pattern.
	return held.value as estree.Expression
}

// The runtime entry each operator escapes to, taking the two raw values.
const escapedArithmetic: Record<"+" | "-" | "*", string> = {
	"+": "sum",
	"-": "difference",
	"*": "product",
}

// Which representation an Integer's value is in, asked with `typeof`.
function heldAsNumber(value: estree.Expression): estree.Expression {
	return typeIs(value, "===")
}

export function heldAsBigInt(value: estree.Expression): estree.Expression {
	return typeIs(value, "!==")
}

function typeIs(
	value: estree.Expression,
	operator: "===" | "!==",
): estree.Expression {
	return {
		type: "BinaryExpression",
		operator,
		left: {
			type: "UnaryExpression",
			operator: "typeof",
			prefix: true,
			argument: value,
		},
		right: { type: "Literal", value: "number" },
	}
}

function withinSafeRange(
	value: estree.Expression,
): [estree.Expression, estree.Expression] {
	return [
		{
			type: "BinaryExpression",
			operator: ">=",
			left: value,
			right: numberLiteral(-SAFE_INTEGER),
		},
		{
			type: "BinaryExpression",
			operator: "<=",
			left: value,
			right: numberLiteral(SAFE_INTEGER),
		},
	]
}

// A number as a literal. The emitter refuses a negative literal, so a
// negative value is written as a negation.
export function numberLiteral(value: number): estree.Expression {
	return value < 0
		? {
				type: "UnaryExpression",
				operator: "-",
				prefix: true,
				argument: { type: "Literal", value: -value },
			}
		: { type: "Literal", value }
}

function allOf(tests: Array<estree.Expression>): estree.Expression {
	return tests.reduce((left, right) => ({
		type: "LogicalExpression",
		operator: "&&",
		left,
		right,
	}))
}

// Whether an emitted Expression may be written more than once. Emitted values
// have no accessors, so a literal, a name or member reads over one may.
function isRepeatable(node: estree.Expression): boolean {
	switch (node.type) {
		case "Identifier":
		case "Literal":
			return true
		case "MemberExpression":
			return (
				!node.computed &&
				!node.optional &&
				node.object.type !== "Super" &&
				isRepeatable(node.object)
			)
		default:
			return false
	}
}

// The hidden Type key every runtime value carries. It is a Symbol, so
// `Object.keys` does not see it.
function typeKey(): estree.MemberExpression {
	return memberRead({ type: "Identifier", name: "$type" }, "typeKeySymbol")
}

function typeKeyProperty(tag: string): estree.Property {
	return {
		type: "Property",
		key: typeKey(),
		value: { type: "Literal", value: tag },
		kind: "init",
		computed: true,
		method: false,
		shorthand: false,
	}
}

// The Type key read off a value. `optional` reads `?.[…]`, for a member an
// open Record Matcher names that may be missing; ESTree wraps it in a
// `ChainExpression`.
export function typeKeyRead(
	object: estree.Expression,
	optional = false,
): estree.Expression {
	let read: estree.MemberExpression = {
		type: "MemberExpression",
		optional,
		computed: true,
		object,
		property: typeKey(),
	}

	return optional ? { type: "ChainExpression", expression: read } : read
}

// Member names go through `memberKey`, like every emitted Record member.
function memberProperties(
	members: Record<string, common.typedSimple.ExpressionNode>,
): Array<estree.Property> {
	return Object.entries(members).map(([name, value]) => ({
		type: "Property",
		key: memberKey(name),
		value: rewriteExpression(value),
		kind: "init",
		computed: false,
		method: false,
		shorthand: false,
	}))
}

// A Case is its payload Record with the tag on the hidden Type key, so
// `@.left` reads the payload directly.
function rewriteCaseValue(
	node: common.typedSimple.CaseValueNode,
): estree.CallExpression {
	let args: Array<estree.Expression> = [
		{ type: "Literal", value: renderIdentity(node.tag) },
	]

	if (node.value !== null) {
		args.push(rewriteExpression(node.value))
	}

	return {
		type: "CallExpression",
		optional: false,
		callee: {
			type: "MemberExpression",
			optional: false,
			object: { type: "Identifier", name: "$type" },
			property: { type: "Identifier", name: "createCase" },
			computed: false,
		},
		arguments: args,
	}
}

// Whether this is an `Equatable` witness, fulfilling exactly `is` and
// `isNot`, of a Namespace on the structural lists in `helpers/conformance.ts`.
// A conditional one needs the conditional list: `boundConformance` keeps the
// brand wherever every condition is structural, which is right only for those
// Namespaces. A shadowing user Namespace never counts.
function isStructurallyEquatable(
	node: common.typedSimple.ConformanceValueNode,
): boolean {
	let named =
		node.conditions.length > 0
			? conditionallyStructuralNamespaces.has(node.namespaceName)
			: structurallyEquatableNamespaces.has(node.namespaceName)

	if (!named || isShadowingUserNamespace(node.namespaceName)) {
		return false
	}

	let fulfilled = new Set([
		...Object.keys(node.methodMap),
		...Object.keys(node.providedMethods ?? {}),
	])

	return fulfilled.size === 2 && fulfilled.has("is") && fulfilled.has("isNot")
}

// A witness key, spelled by `namespaceMemberName` like every read of one.
function witnessKey(methodName: string): estree.Identifier | estree.Literal {
	return memberKey(namespaceMemberName(methodName))
}

// A witness maps each Protocol Method's name onto the conformer's Method,
// as in `{ compare: Integer.compare, … }`.
function rewriteConformanceValue(
	node: common.typedSimple.ConformanceValueNode,
): estree.ObjectExpression | estree.CallExpression {
	if (node.providedWitnesses !== undefined) {
		return rewriteWitnessGroup(node, node.providedWitnesses)
	}

	let witness = rewriteWitnessMethods(node)
	let provided = Object.entries(node.providedMethods ?? {})

	if (provided.length === 0) {
		return witness
	}

	// Outside `boundConformance`: a provided const takes only `Self`'s
	// witness, while the conditions belong to the Methods the Namespace wrote.
	return {
		type: "CallExpression",
		optional: false,
		callee: {
			type: "MemberExpression",
			optional: false,
			object: { type: "Identifier", name: "$type" },
			property: { type: "Identifier", name: "providedConformance" },
			computed: false,
		},
		arguments: [
			witness,
			{
				type: "ObjectExpression",
				properties: provided.map(
					([memberName, protocolName]): estree.Property => ({
						type: "Property",
						key: witnessKey(memberName),
						value: {
							type: "Identifier",
							name: providedMemberIdentifier(
								protocolName,
								memberName,
							),
						},
						kind: "init",
						method: false,
						shorthand: false,
						computed: false,
					}),
				),
			},
		],
	}
}

// A conformer's witnesses, built in one call so each provided body names the
// witness it is curried with. Each condition is built once:
// `$type.providedConformances(methods, provided, conditions, curried, shared)`.
function rewriteWitnessGroup(
	node: common.typedSimple.ConformanceValueNode,
	others: Array<common.typedSimple.ConformanceValueNode>,
): estree.CallExpression {
	let group = [node, ...others]
	let conditions = [...node.conditions, ...(node.groupConditions ?? [])]

	return {
		type: "CallExpression",
		optional: false,
		callee: {
			type: "MemberExpression",
			optional: false,
			object: { type: "Identifier", name: "$type" },
			property: { type: "Identifier", name: "providedConformances" },
			computed: false,
		},
		arguments: [
			{
				type: "ArrayExpression",
				elements: group.map(witnessMethodMap),
			},
			{
				type: "ArrayExpression",
				elements: group.map(
					(member, index): estree.ObjectExpression => ({
						type: "ObjectExpression",
						properties: Object.entries(
							member.providedMethods ?? {},
						).map(
							([memberName, protocolName]): estree.Property => ({
								type: "Property",
								key: witnessKey(memberName),
								value: {
									type: "ArrayExpression",
									elements: [
										{
											type: "Identifier",
											name: providedMemberIdentifier(
												protocolName,
												memberName,
											),
										},
										{
											type: "Literal",
											value: curriedIndexOf(
												member,
												memberName,
												index,
											),
										},
									],
								},
								kind: "init",
								method: false,
								shorthand: false,
								computed: false,
							}),
						),
					}),
				),
			},
			...(conditions.length === 0
				? []
				: [
						{
							type: "ArrayExpression" as const,
							elements: conditions.map((condition) =>
								rewriteExpression(condition),
							),
						},
						{
							type: "ArrayExpression" as const,
							elements: group.map(
								(member, index): estree.ArrayExpression => ({
									type: "ArrayExpression",
									elements: (index === 0
										? node.conditions.map((_, at) => at)
										: (member.conditionIndices ?? [])
									).map((value) => ({
										type: "Literal",
										value,
									})),
								}),
							),
						},
					]),
			...(node.sharedConditions === undefined
				? []
				: [
						{
							type: "ArrayExpression" as const,
							elements: node.sharedConditions.map(
								(shared): estree.ArrayExpression => ({
									type: "ArrayExpression",
									elements: [
										{
											type: "Literal",
											value: shared.condition,
										},
										{
											type: "Literal",
											value: shared.witness,
										},
									],
								}),
							),
						},
					]),
		],
	}
}

// The witness a provided body is curried with, by its index in the group.
// `Object.hasOwn`, since a body named `toString` would read the prototype's.
function curriedIndexOf(
	member: common.typedSimple.ConformanceValueNode,
	memberName: string,
	own: number,
): number {
	return member.curriedWith !== undefined &&
		Object.hasOwn(member.curriedWith, memberName)
		? member.curriedWith[memberName]!
		: own
}

// The witness's own Methods, with the conditions curried on: everything
// but its provided bodies.
function rewriteWitnessMethods(
	node: common.typedSimple.ConformanceValueNode,
): estree.ObjectExpression | estree.CallExpression {
	let methodMap = witnessMethodMap(node)

	// A conditional witness is `$type.boundConformance(<map>, [<witnesses>])`,
	// which curries each condition on.
	if (node.conditions.length === 0) {
		return methodMap
	}

	return {
		type: "CallExpression",
		optional: false,
		callee: {
			type: "MemberExpression",
			optional: false,
			object: { type: "Identifier", name: "$type" },
			property: { type: "Identifier", name: "boundConformance" },
			computed: false,
		},
		arguments: [
			methodMap,
			{
				type: "ArrayExpression",
				elements: node.conditions.map((condition) =>
					rewriteExpression(condition),
				),
			},
		],
	}
}

// The witness's own Methods as the object literal that maps them, before
// any condition is curried on.
function witnessMethodMap(
	node: common.typedSimple.ConformanceValueNode,
): estree.ObjectExpression {
	let methodMap: estree.ObjectExpression = {
		type: "ObjectExpression",
		properties: Object.entries(node.methodMap).map(
			([protocolMethodName, namespaceMethodName]): estree.Property => ({
				type: "Property",
				key: witnessKey(protocolMethodName),
				value: namespaceMember(
					node.namespaceName,
					namespaceMethodName,
					node.derivedDescriptor,
					false,
					undefined,
					node.derivedCases,
					node.derivedMembers,
				),
				kind: "init",
				method: false,
				shorthand: false,
				computed: false,
			}),
		),
	}

	// Each bounded associated Type's witness, which a bounded body reads off
	// this one as `C__conformance.$Item`.
	for (let [member, witness] of Object.entries(
		node.associatedWitnesses ?? {},
	)) {
		methodMap.properties.push({
			type: "Property",
			key: memberKey(associatedWitnessKey(member)),
			value: rewriteExpression(witness),
			kind: "init",
			method: false,
			shorthand: false,
			computed: false,
		})
	}

	// The `structural` brand lets a Dictionary encode keys into one Map lookup,
	// as `encodeKey` does; without it every lookup scans with `is`. It rides on
	// the map so `providedConformance` and `boundConformance` carry it.
	if (isStructurallyEquatable(node)) {
		methodMap.properties.push({
			type: "Property",
			key: memberKey("structural"),
			value: { type: "Literal", value: true },
			kind: "init",
			method: false,
			shorthand: false,
			computed: false,
		})
	}

	return methodMap
}

function rewriteVariableAssignmentStatement(
	node: common.typedSimple.VariableAssignmentStatementNode,
): estree.AssignmentExpression {
	return {
		type: "AssignmentExpression",
		operator: "=",
		left: rewriteIdentifier(node.name),
		right: rewriteExpression(node.value),
	}
}

// A native free Function, read off the runtime `functions` module as
// `$_.<name>`.
function functionsModuleMember(name: string): estree.MemberExpression {
	return {
		type: "MemberExpression",
		optional: false,
		object: {
			type: "Identifier",
			name: "$_",
		},
		property: {
			type: "Identifier",
			name,
		},
		computed: false,
	}
}

function rewriteFunctionInvocation(
	node: common.typedSimple.FunctionInvocationNode,
): estree.CallExpression {
	// A native free Function's callee is a bare, already mangled Identifier.
	let callee: estree.Expression =
		node.name.nodeType === "Identifier" &&
		emission.prelude.nativeFreeFunctions.has(node.name.name)
			? functionsModuleMember(node.name.name)
			: calleeExpression(node)

	return {
		type: "CallExpression",
		optional: false,
		callee,
		arguments: node.arguments.map((arg) => rewriteArgument(arg)),
	}
}

// The callee of `Namespace.member(…)`. Only the call knows whether it left an
// Argument out, which decides between the native and its shim.
function calleeExpression(
	node: common.typedSimple.FunctionInvocationNode,
): estree.Expression {
	if (
		node.omitsArguments === true &&
		node.name.nodeType === "Lookup" &&
		node.name.base.nodeType === "Identifier" &&
		node.name.base.type.type === "Namespace"
	) {
		let callee = namespaceMember(
			node.name.base.name,
			node.name.member.name,
			undefined,
			true,
		)
		// Built outside `rewriteExpression`, so its `loc` is attached here, or
		// a debugger would step past the call.
		let loc = locOf(node.name.position)

		if (loc !== undefined) {
			callee.loc = loc
		}

		return callee
	}

	return rewriteExpression(node.name)
}

// The runtime helper each routed Record Method answers to. `isNot` is
// `Equatable`'s provided body, which reads the routed `is`.
const recordRoutingHelperNames: Record<string, string> = {
	is: "boundRecordIs",
	toString: "boundRecordToString",
}

// A runtime helper curried with the plan it follows, as in
// `$helpers.boundChoiceIs({ … })`.
function curriedHelper(name: string, plan: unknown): estree.CallExpression {
	return {
		type: "CallExpression",
		optional: false,
		callee: {
			type: "MemberExpression",
			optional: false,
			computed: false,
			object: { type: "Identifier", name: "$helpers" },
			property: { type: "Identifier", name },
		},
		arguments: [jsonExpression(plan)],
	}
}

// One reference to a Namespace member, for every emission site. See "Naming
// a Namespace member" in DEVELOPMENT.md.
function namespaceMember(
	namespaceName: string,
	memberName: string,
	derivedDescriptor?: common.DerivedEquatableDescriptor,
	// Set only where the call left an Argument out, which routes a native to
	// its shim.
	omitsArguments: boolean = false,
	// The Protocol that provided this Method, since a Namespace may share its
	// name.
	providedBy?: string,
	// The Case tags a derived `Enumerable::cases` is curried with.
	derivedCases?: Array<string>,
	// The declared member names a Record routes, in declaration order.
	derivedMembers?: Array<string>,
): estree.Expression {
	// Asked first, because every later question is asked by name.
	if (providedBy !== undefined) {
		return {
			type: "Identifier",
			name: providedMemberIdentifier(providedBy, memberName),
		}
	}

	// A Record routing members through their own conformances. The helper
	// is curried with the member names, and the member witnesses arrive as its
	// trailing Parameters.
	if (
		derivedMembers !== undefined &&
		namespaceName === "Record" &&
		!isShadowingUserNamespace(namespaceName)
	) {
		// A recursive Record's `is` follows a descriptor, curried on as a
		// generic Choice's is.
		if (derivedDescriptor !== undefined && memberName === "is") {
			return curriedHelper("boundRecordDescribed", derivedDescriptor)
		}

		return curriedHelper(
			recordRoutingHelperNames[memberName] ?? memberName,
			derivedMembers,
		)
	}

	// A Choice's derived equality names a Namespace that exists nowhere.
	if (namespaceName === derivedEquatableNamespaceName) {
		// A generic Choice's helper is curried with the descriptor its
		// payloads follow; the witnesses arrive as trailing Parameters.
		if (derivedDescriptor !== undefined) {
			return curriedHelper(
				memberName === "isNot" ? "boundChoiceIsNot" : "boundChoiceIs",
				derivedDescriptor,
			)
		}

		return {
			type: "MemberExpression",
			optional: false,
			computed: false,
			object: { type: "Identifier", name: "$helpers" },
			property: {
				type: "Identifier",
				name: memberName === "isNot" ? "choiceIsNot" : "choiceIs",
			},
		}
	}

	// Curried with the tags, since a static Method has no receiver.
	if (namespaceName === derivedEnumerableNamespaceName) {
		return curriedHelper("choiceCases", derivedCases ?? [])
	}

	// Every Case of such a Choice is payload-free, so the tag answers.
	if (namespaceName === derivedPrintableNamespaceName) {
		return {
			type: "MemberExpression",
			optional: false,
			computed: false,
			object: { type: "Identifier", name: "$helpers" },
			property: { type: "Identifier", name: "choiceName" },
		}
	}

	// A `$es_` const belongs to the standard library's Namespace, never to a
	// user Namespace that shadows its name.
	let essenceName = isShadowingUserNamespace(namespaceName)
		? null
		: (essenceMethodName(emission.prelude, namespaceName, memberName) ??
			essencePropertyName(emission.prelude, namespaceName, memberName))

	if (essenceName !== null) {
		return { type: "Identifier", name: essenceName }
	}

	// A call that left an Argument out needs the shim, and so does every call
	// of a native whose shim merges a Record default.
	if (!isShadowingUserNamespace(namespaceName)) {
		let shimName = omitsArguments
			? nativeShimName(emission.prelude, namespaceName, memberName)
			: mergingNativeShimName(emission.prelude, namespaceName, memberName)

		if (shimName !== null) {
			return { type: "Identifier", name: shimName }
		}
	}

	return memberRead(
		projectionWitnessRead(namespaceName) ?? {
			type: "Identifier",
			name: namespaceIdentifierName(namespaceName),
		},
		isBuiltinNamespaceReference(namespaceName)
			? memberName
			: namespaceMemberName(memberName),
	)
}

function rewriteMethodInvocation(
	node: common.typedSimple.MethodInvocationNode,
): estree.CallExpression {
	let callee = namespaceMember(
		node.base.name,
		node.member.name,
		node.derivedDescriptor,
		node.omitsArguments === true,
		node.providedBy,
		undefined,
		node.derivedMembers,
	)
	// The callee stands first in the emitted call, so without a `loc` a
	// debugger stepping in would find nothing mapped and step past the call.
	let loc = locOf(node.position)

	if (loc !== undefined) {
		callee.loc = loc
	}

	return {
		type: "CallExpression",
		optional: false,
		callee,
		arguments: node.arguments.map((arg) => rewriteArgument(arg)),
	}
}

// A dispatched Method Invocation, as `$type.dispatchMethod(receiver, [args…],
// [[descriptor, Namespace.method, [conformances…], [[index, argument], …]],
// …])`. It runs the first case whose descriptors accept the receiver and the
// Arguments it tests; the Enricher orders them most specific first.
function rewriteUnionMethodInvocation(
	node: common.typedSimple.UnionMethodInvocationNode,
): estree.CallExpression {
	return {
		type: "CallExpression",
		optional: false,
		callee: {
			type: "MemberExpression",
			optional: false,
			object: { type: "Identifier", name: "$type" },
			property: { type: "Identifier", name: "dispatchMethod" },
			computed: false,
		},
		arguments: [
			rewriteExpression(node.base),
			arrayOf(node.arguments.map((arg) => rewriteArgument(arg))),
			arrayOf(node.cases.map((each) => dispatchCaseElements(each))),
		],
	}
}

// One case of `dispatchMethod`: the receiver's descriptor, null where the
// receiver is no Union, the Method and its witnesses. Three more follow: the
// case's own Arguments, the Parameters it leaves out, and the member each
// split Argument is tested against. Each needs those before it, so only empty
// ones at the end are left off.
function dispatchCaseElements(
	dispatchCase: common.typedSimple.UnionMethodDispatchCase,
): estree.ArrayExpression {
	let trailing = [
		contextualArgumentOverrides(dispatchCase.contextualArguments),
		arrayOf(
			dispatchCase.omittedParameterIndices.map(
				(index): estree.Expression => ({
					type: "Literal",
					value: index,
				}),
			),
		),
		arrayOf(
			dispatchCase.argumentMembers.map(({ index, memberType }) =>
				arrayOf([
					{ type: "Literal", value: index },
					typeDescriptorExpression(
						memberType,
						"a Union dispatch case",
					),
				]),
			),
		),
	]

	while (trailing.at(-1)?.elements.length === 0) {
		trailing.pop()
	}

	return arrayOf([
		dispatchCase.memberType === null
			? { type: "Literal", value: null }
			: typeDescriptorExpression(
					dispatchCase.memberType,
					"a Union dispatch case",
				),
		namespaceMember(
			dispatchCase.namespaceName,
			dispatchCase.methodName,
			dispatchCase.derivedDescriptor,
			dispatchCase.omittedParameterIndices.length > 0,
			dispatchCase.providedBy,
			undefined,
			dispatchCase.derivedMembers,
		),
		arrayOf(
			dispatchCase.conformanceArguments.map((arg) =>
				rewriteArgument(arg),
			),
		),
		...trailing,
	])
}

function arrayOf(elements: Array<estree.Expression>): estree.ArrayExpression {
	return { type: "ArrayExpression", elements }
}

// A dispatch branch's own Arguments, as `[index, argument]` pairs. The index
// does not count the receiver.
function contextualArgumentOverrides(
	contextualArguments: common.typedSimple.UnionMethodDispatchCase["contextualArguments"],
): estree.ArrayExpression {
	return arrayOf(
		contextualArguments.map((contextualArgument) =>
			arrayOf([
				{ type: "Literal", value: contextualArgument.index },
				rewriteArgument(contextualArgument.argument),
			]),
		),
	)
}

// `{ base with … }` as written, for when `collapse-combinations` is off. See
// "Record and Dictionary updates" in DEVELOPMENT.md.
function rewriteCombination(
	node: common.typedSimple.CombinationNode,
): estree.Expression {
	// The base's Type, without its Refinement, decides which update this is,
	// as in `enrichCombination`.
	if (isDictionaryUpdate(node.lhs.type)) {
		return rewriteDictionaryCombination(node)
	}

	if (!isRecordLiteral(node.rhs) && node.rhs.type.type === "Record") {
		return projectedCombination(
			node.lhs,
			node.rhs,
			Object.keys(node.rhs.type.members),
		)
	}

	return {
		type: "CallExpression",
		optional: false,
		callee: {
			type: "MemberExpression",
			optional: false,
			computed: false,
			object: {
				type: "Identifier",
				name: "Object",
			},
			property: {
				type: "Identifier",
				name: "assign",
			},
		},
		arguments: [
			{
				type: "ObjectExpression",
				properties: [],
			},
			rewriteExpression(node.lhs),
			rewriteExpression(node.rhs),
		],
	}
}

// Whether a Combination with a base of this Type is a Dictionary update.
// `essenceMethodReferences` asks it too, so its edges follow these calls.
export function isDictionaryUpdate(lhsType: common.Type | undefined): boolean {
	let baseType = lhsType?.type === "Refinement" ? lhsType.base : lhsType

	return baseType?.type === "Dictionary"
}

// The Dictionary Methods an update is emitted as calls of. `merge`'s first
// entry is the one taking only `with`.
export const dictionaryMergeName = "merge__overload$1"
export const dictionarySetName = "set"

// A Dictionary update as calls: `set` over `set` for written entries, or
// `merge`. See "Record and Dictionary updates" in DEVELOPMENT.md.
function rewriteDictionaryCombination(
	node: common.typedSimple.CombinationNode,
): estree.Expression {
	// The base's key witness, rewritten per call so no two positions share a
	// node. `null` where the key Type is not yet decided.
	let witness = (): estree.Expression =>
		node.keyConformance === undefined
			? { type: "Literal", value: null }
			: rewriteExpression(node.keyConformance)

	if (node.rhs.nodeType !== "DictionaryValue") {
		return {
			type: "CallExpression",
			optional: false,
			callee: namespaceMember("Dictionary", dictionaryMergeName),
			arguments: [
				rewriteExpression(node.lhs),
				rewriteExpression(node.rhs),
				witness(),
			],
		}
	}

	let built = rewriteExpression(node.lhs)

	for (let entry of node.rhs.entries) {
		built = {
			type: "CallExpression",
			optional: false,
			callee: namespaceMember("Dictionary", dictionarySetName),
			arguments: [
				built,
				rewriteExpression(entry.key),
				rewriteExpression(entry.value),
				witness(),
			],
		}
	}

	return built
}

// A Record Literal, as a `RecordValue` or the `direct-record` that
// `collapse-construction` leaves.
function isRecordLiteral(node: common.typedSimple.ExpressionNode): boolean {
	return (
		node.nodeType === "RecordValue" ||
		(node.nodeType === "Intrinsic" && node.kind === "direct-record")
	)
}

// `{ base with update }` for a non-literal update: the base spread, then one
// read per member the update's Type declares. See "Record and Dictionary
// updates" in DEVELOPMENT.md.
function projectedCombination(
	lhs: common.typedSimple.ExpressionNode,
	rhs: common.typedSimple.ExpressionNode,
	rhsMembers: Array<string> | null,
): estree.Expression {
	if (rhsMembers === null) {
		throw new Error(
			"Internal Compiler Error: a Combination's right-hand side reached emission without the members its Type declares.",
		)
	}

	if (rhs.nodeType === "Identifier") {
		return combinedObject(
			rewriteExpression(lhs),
			rewriteIdentifier(rhs),
			rhsMembers,
		)
	}

	let lhsName: estree.Identifier = { type: "Identifier", name: "_lhs" }
	let rhsName: estree.Identifier = { type: "Identifier", name: "_rhs" }

	return calledWrapper(
		{
			type: "ArrowFunctionExpression",
			expression: true,
			params: [lhsName, rhsName],
			body: combinedObject(lhsName, rhsName, rhsMembers),
		},
		[rewriteExpression(lhs), rewriteExpression(rhs)],
	)
}

// `{ ...lhs, member: rhs.member, … }`, over operands that can be named twice.
// `memberKey` and `memberRead` quote a name like `ok?`.
function combinedObject(
	lhs: estree.Expression,
	rhs: estree.Expression,
	rhsMembers: Array<string>,
): estree.ObjectExpression {
	return {
		type: "ObjectExpression",
		properties: [
			{ type: "SpreadElement", argument: lhs },
			...rhsMembers.map(
				(name): estree.Property => ({
					type: "Property",
					key: memberKey(name),
					value: memberRead(rhs, name),
					kind: "init",
					computed: false,
					method: false,
					shorthand: false,
				}),
			),
		],
	}
}

function rewriteRecordValue(
	node: common.typedSimple.RecordValueNode,
): estree.CallExpression {
	return {
		type: "CallExpression",
		optional: false,
		callee: {
			type: "MemberExpression",
			optional: false,
			object: {
				type: "Identifier",
				name: "Record",
			},
			property: {
				type: "Identifier",
				name: "createRecord",
			},
			computed: false,
		},
		arguments: [
			{
				type: "ObjectExpression",
				properties: Object.entries(node.members).map<estree.Property>(
					([key, value]) => {
						return {
							type: "Property",
							key: memberKey(key),
							value: rewriteExpression(value),
							kind: "init",
							computed: false,
							method: false,
							shorthand: false,
						}
					},
				),
			},
		],
	}
}

function rewriteStringValue(
	node: common.typedSimple.StringValueNode,
): estree.CallExpression {
	return {
		type: "CallExpression",
		optional: false,
		callee: {
			type: "MemberExpression",
			optional: false,
			object: {
				type: "Identifier",
				name: "String",
			},
			property: {
				type: "Identifier",
				name: "createString",
			},
			computed: false,
		},
		arguments: [
			{
				type: "Literal",
				value: node.value,
			},
		],
	}
}

// What renders one hole: `<witness>.toString`, or the Method itself where
// `devirtualise-witnesses` resolved it.
function holeRenderer(
	witness: common.typedSimple.ExpressionNode,
): estree.Expression {
	if (witness.nodeType === "Intrinsic" && witness.kind === "direct-method") {
		return rewriteExpression(witness)
	}

	return memberRead(rewriteExpression(witness), "toString")
}

// An interpolated String as `String.createString(<concat>)`, joining text
// runs and `<witness>.toString(<hole>).value` with `+`. `segments` always
// starts with a text run, so the fold starts from a string.
function rewriteInterpolatedStringValue(
	node: common.typedSimple.InterpolatedStringValueNode,
): estree.CallExpression {
	let parts: Array<estree.Expression> = node.segments.map((segment) => {
		if (segment.kind === "text") {
			return { type: "Literal", value: segment.value }
		}

		return memberRead(
			{
				type: "CallExpression",
				optional: false,
				callee: holeRenderer(segment.witness),
				arguments: [rewriteExpression(segment.expression)],
			},
			"value",
		)
	})

	let concatenated = parts.reduce(
		(left, right): estree.Expression => ({
			type: "BinaryExpression",
			operator: "+",
			left,
			right,
		}),
	)

	return {
		type: "CallExpression",
		optional: false,
		callee: memberRead(
			{ type: "Identifier", name: "String" },
			"createString",
		),
		arguments: [concatenated],
	}
}

// The leading decimal digits, or `0`. The Lexer refuses any other number
// form, but `BigInt` would read `"0xFF"` as 255 and throw on `"FF"`.
export function decimalDigits(value: string): string {
	let digits = /^-?[0-9]+/.exec(value)?.[0]

	return digits === undefined ? "0" : digits
}

// The literal in its canonical representation, so `createInteger` has
// nothing to convert.
function rewriteIntegerValue(
	node: common.typedSimple.IntegerValueNode,
): estree.CallExpression {
	let value = decimalDigits(node.value)
	let held = BigInt(value)

	if (held >= -BigInt(SAFE_INTEGER) && held <= BigInt(SAFE_INTEGER)) {
		return {
			type: "CallExpression",
			optional: false,
			callee: memberRead(
				{ type: "Identifier", name: "Integer" },
				"createInteger",
			),
			arguments: [numberLiteral(Number(held))],
		}
	}

	return {
		type: "CallExpression",
		optional: false,
		callee: {
			type: "MemberExpression",
			optional: false,
			object: {
				type: "Identifier",
				name: "Integer",
			},
			property: {
				type: "Identifier",
				name: "createInteger",
			},
			computed: false,
		},
		arguments: [
			{
				type: "Literal",
				bigint: value,
				value: BigInt(value),
			},
		],
	}
}

function rewriteRationalValue(
	node: common.typedSimple.RationalValueNode,
): estree.CallExpression {
	let numerator = decimalDigits(node.numerator)
	let denominator = decimalDigits(node.denominator)

	return {
		type: "CallExpression",
		optional: false,
		callee: {
			type: "MemberExpression",
			optional: false,
			object: {
				type: "Identifier",
				name: "Rational",
			},
			property: {
				type: "Identifier",
				name: "createRational",
			},
			computed: false,
		},
		arguments: [
			{
				type: "Literal",
				bigint: numerator,
				value: BigInt(numerator),
			},
			{
				type: "Literal",
				bigint: denominator,
				value: BigInt(denominator),
			},
		],
	}
}

function rewriteBooleanValue(
	node: common.typedSimple.BooleanValueNode,
): estree.CallExpression {
	return {
		type: "CallExpression",
		optional: false,
		callee: {
			type: "MemberExpression",
			optional: false,
			object: {
				type: "Identifier",
				name: "Boolean",
			},
			property: {
				type: "Identifier",
				name: "createBoolean",
			},
			computed: false,
		},
		arguments: [
			{
				type: "Literal",
				value: node.value,
			},
		],
	}
}

function rewriteFunctionValue(
	node: common.typedSimple.FunctionValueNode,
): estree.FunctionExpression {
	return rewriteFunctionExpression(node.value)
}

function rewriteListValue(
	node: common.typedSimple.ListValueNode,
): estree.CallExpression {
	return {
		type: "CallExpression",
		optional: false,
		callee: {
			type: "MemberExpression",
			optional: false,
			object: {
				type: "Identifier",
				name: "List",
			},
			property: {
				type: "Identifier",
				name: "createList",
			},
			computed: false,
		},
		arguments: [
			{
				type: "ArrayExpression",
				elements: node.values.map((expr) => rewriteExpression(expr)),
			},
		],
	}
}

// A written Dictionary as its pairs and its key witness. The empty one
// passes `null`, since `createDictionary` reads the witness only per pair.
function rewriteDictionaryValue(
	node: common.typedSimple.DictionaryValueNode,
): estree.CallExpression {
	return {
		type: "CallExpression",
		optional: false,
		callee: memberRead(
			{ type: "Identifier", name: "Dictionary" },
			"createDictionary",
		),
		arguments: [
			{
				type: "ArrayExpression",
				elements: node.entries.map((entry) => ({
					type: "ArrayExpression",
					elements: [
						rewriteExpression(entry.key),
						rewriteExpression(entry.value),
					],
				})),
			},
			node.keyConformance === null
				? { type: "Literal", value: null }
				: rewriteExpression(node.keyConformance),
		],
	}
}

// A static Method, a static Property or a Record member. The base's Type,
// not its spelling, says which, since a local Record may be named like a
// Namespace.
function rewriteLookup(node: common.typedSimple.LookupNode): estree.Expression {
	// A List Pattern's binding reads an item or the rest, which no member holds.
	if (node.listStep !== undefined) {
		return listStepRead(rewriteExpression(node.base), node.listStep)
	}

	// A bounded Type Parameter's member reads its witness: `T.cases()` is
	// `T__conformance.cases()`.
	if (node.conformanceName !== undefined) {
		return memberRead(
			{ type: "Identifier", name: node.conformanceName },
			namespaceMemberName(node.member.name),
		)
	}

	// A derived `cases` is a member of no Namespace.
	if (node.derivedCases !== undefined) {
		return namespaceMember(
			derivedEnumerableNamespaceName,
			node.member.name,
			undefined,
			false,
			undefined,
			node.derivedCases,
		)
	}

	// A `cases` written in a Namespace of another name, reached through the
	// Choice.
	if (node.namespaceName !== undefined) {
		return namespaceMember(node.namespaceName, node.member.name)
	}

	// INVARIANT: an Identifier of a Namespace's Type is that Namespace's own
	// name. No Namespace is a value, so no other name can hold one.
	if (
		node.base.nodeType === "Identifier" &&
		node.base.type.type === "Namespace"
	) {
		return namespaceMember(
			node.base.name,
			node.member.name,
			undefined,
			false,
			node.providedBy,
		)
	}

	return memberRead(rewriteExpression(node.base), node.member.name)
}

// The builtin Namespaces, whose names are the module's `import * as <Name>`.
const runtimeNamespaceNameSet = new Set(runtimeNamespaceNames)

// A bounded associated Type's witness, read off its base's witness as
// `C__conformance.$Item`. Null for any other name.
function projectionWitnessRead(name: string): estree.Expression | null {
	let projection = projectionWitness(name)

	return projection === null
		? null
		: projection.keys.reduce<estree.Expression>(
				(object, key) => memberRead(object, key),
				{ type: "Identifier", name: projection.base },
			)
}

export function rewriteIdentifier(
	node: common.typedSimple.IdentifierNode,
): estree.Identifier {
	return {
		type: "Identifier",
		name: escapeName(node.name),
	}
}

// Whether a Namespace name is the builtin import rather than a user's class.
// See "Shadowed Namespaces" in DEVELOPMENT.md.
function isBuiltinNamespaceReference(namespaceName: string): boolean {
	return (
		runtimeNamespaceNameSet.has(namespaceName) &&
		!isShadowingUserNamespace(namespaceName)
	)
}

function namespaceIdentifierName(namespaceName: string): string {
	return isBuiltinNamespaceReference(namespaceName)
		? namespaceName
		: escapeName(namespaceName)
}

// The compiler-owned names a user Namespace took, one set per emitted block,
// innermost last. See "Shadowed Namespaces" in DEVELOPMENT.md.
let shadowingNamespaceScopes: Array<Set<string>> = [new Set()]

// Popped in `finally`, so a throw can not leave the stack deeper for the
// next Program.
export function withNamespaceScope<Value>(rewriteScope: () => Value): Value {
	shadowingNamespaceScopes.push(new Set())

	try {
		return rewriteScope()
	} finally {
		shadowingNamespaceScopes.pop()
	}
}

// A pooled value is declared at module scope, where no user Namespace has
// taken a name yet.
export function atModuleScope<Value>(emit: () => Value): Value {
	let previous = shadowingNamespaceScopes

	shadowingNamespaceScopes = [new Set()]

	try {
		return emit()
	} finally {
		shadowingNamespaceScopes = previous
	}
}

// Outside an emission the table is empty, and the first claimant's name
// is the only one there is.
function providedMemberIdentifier(
	identity: string,
	memberName: string,
): string {
	let writer = unappliedIdentity(identity)

	return (
		emission.providedMembers.get(writer)?.get(memberName) ??
		protocolMemberIdentifier(displayProtocolName(writer), memberName)
	)
}

function declareUserNamespace(namespaceName: string): void {
	if (compilerOwnedNames.has(namespaceName)) {
		shadowingNamespaceScopes.at(-1)!.add(namespaceName)
	}
}

function isShadowingUserNamespace(namespaceName: string): boolean {
	return shadowingNamespaceScopes.some((scope) => scope.has(namespaceName))
}

// A name in key or property position. A reserved word stays as it is, and a
// name JavaScript can not spell, such as `ok?`, becomes a string Literal.
export function memberKey(name: string): estree.Identifier | estree.Literal {
	return isJavaScriptIdentifierName(name)
		? { type: "Identifier", name }
		: { type: "Literal", value: name }
}

// A class refuses a static member named `prototype` and a field named
// `constructor`, so a user Namespace's member of either name is mangled.
// Exported so a host's reads agree.
const forbiddenClassMemberNames = new Set(["prototype", "constructor"])

export function namespaceMemberName(name: string): string {
	return forbiddenClassMemberNames.has(name) ? mangleName(name) : name
}

// One member read, bracketed where the key had to become a Literal.
// The standard capabilities whose module reaches the world, by host name: the
// runtime module and its export. `Host.ts` holds only a double for one, so a
// bundle links the module only where a Program names it. See "Capabilities"
// in packages/compiler/src/enricher/DEVELOPMENT.md.
const standardCapabilityFallbacks: Record<string, [string, string]> = {
	http: ["Http", "standardHttp"],
}

// `$host.terminal`, a live binding `withHost` swaps. A capability with a
// fallback reads `$host.http ?? Http.standardHttp`.
function rewriteHostRead(name: string): estree.Expression {
	let read = memberRead({ type: "Identifier", name: "$host" }, name)
	let fallback = standardCapabilityFallbacks[name]

	if (fallback === undefined) {
		return read
	}

	return {
		type: "LogicalExpression",
		operator: "??",
		left: read,
		right: memberRead(
			{ type: "Identifier", name: fallback[0] },
			fallback[1],
		),
	}
}

export function memberRead(
	object: estree.Expression,
	name: string,
): estree.MemberExpression {
	return {
		type: "MemberExpression",
		optional: false,
		object,
		property: memberKey(name),
		computed: !isJavaScriptIdentifierName(name),
	}
}

// `options?.server?.port`, a read into a Record-defaulted Argument. The first
// step is optional only where the whole Argument may be missing. One
// `ChainExpression` wraps the whole read, so `?.` short circuits all of it.
function memberPathRead(
	object: estree.Expression,
	path: ReadonlyArray<string>,
	optional: boolean,
): estree.Expression {
	let read = path.reduce<estree.Expression>(
		(base, name, step) => ({
			type: "MemberExpression",
			optional: step > 0 || optional,
			object: base,
			property: memberKey(name),
			computed: !isJavaScriptIdentifierName(name),
		}),
		object,
	)

	return optional || path.length > 1
		? {
				type: "ChainExpression",
				expression: read as estree.MemberExpression,
			}
		: read
}

export function callIsValueOfType(
	value: estree.Expression,
	matcher: common.Type,
): estree.CallExpression {
	return {
		type: "CallExpression",
		optional: false,
		callee: memberRead(
			{ type: "Identifier", name: "$type" },
			"isValueOfType",
		),
		arguments: [
			value,
			typeDescriptorExpression(matcher, "a Match Handler's Matcher"),
		],
	}
}

function callAnyIs(
	value: estree.Expression,
	literal: estree.Expression,
): estree.CallExpression {
	return {
		type: "CallExpression",
		optional: false,
		callee: memberRead({ type: "Identifier", name: "$helpers" }, "anyIs"),
		arguments: [value, literal],
	}
}

// One Handler's test. See "Handler tests" in DEVELOPMENT.md.
export function handlerTest(
	handler: common.typedSimple.MatchHandler,
	value: estree.Identifier,
	tagName: string | null,
): estree.Expression {
	let and = (
		left: estree.Expression,
		right: estree.Expression,
	): estree.Expression => ({
		type: "LogicalExpression",
		operator: "&&",
		left,
		right,
	})

	let test: estree.Expression
	let selfTagTest = selfTagTestOf(handler)

	if (handler.typeTest !== null) {
		test =
			tagName !== null && selfTagTest !== null
				? boundTagTest(tagName, selfTagTest)
				: rewriteExpression(handler.typeTest)
	} else if (handler.literal !== null) {
		test = callAnyIs(value, rewriteExpression(handler.literal))
	} else {
		test = callIsValueOfType(value, handler.matcher)
	}

	// The payload Pattern's member requirements and the counts of items, before
	// any comparison reads down a spine they establish.
	for (let check of requirementChecks(handler, value)) {
		test = and(test, check)
	}

	// Member comparisons, keyed by dotted spine, safe once the checks before
	// them passed.
	if (handler.memberLiterals !== null) {
		for (let [path, literal] of Object.entries(handler.memberLiterals)) {
			let read = spineRead(value, path)

			test = and(test, callAnyIs(read, rewriteExpression(literal)))
		}
	}

	if (handler.guard === null) {
		return test
	}

	return and(test, valueRead(rewriteExpression(handler.guard)))
}

// The `else` no Handler owns. See "The end of the chain" in DEVELOPMENT.md.
function noCaseMatched(value: estree.Identifier): estree.ExpressionStatement {
	return {
		type: "ExpressionStatement",
		expression: {
			type: "CallExpression",
			optional: false,
			callee: memberRead(
				{ type: "Identifier", name: "$type" },
				"noCaseMatched",
			),
			arguments: [value],
		},
	}
}

// The matched value's name, which `@` lowers to in a Handler. A fresh node
// each time, since a Position may be written onto one.
export function selfIdentifier(): estree.Identifier {
	return { type: "Identifier", name: "_self" }
}

// The matched value's tag, read once for a chain that compares it twice or
// more. See "The bound tag" in DEVELOPMENT.md.
const selfTagName = "$self_tag"

// The Handler's own check where it compares the matched value's tag, or
// null.
function selfTagTestOf(
	handler: common.typedSimple.MatchHandler,
): common.typedSimple.TagTestNode | null {
	let test = handler.typeTest

	if (handler.literal !== null || test === null) {
		return null
	}

	if (test.nodeType !== "Intrinsic" || test.kind !== "tag-test") {
		return null
	}

	return test.value.nodeType === "Identifier" &&
		test.value.name === selfIdentifier().name
		? test
		: null
}

// Bound from two tag tests, since one read is not worth a name.
function hoistedTagName(
	handlers: ReadonlyArray<common.typedSimple.MatchHandler>,
): string | null {
	let asked = handlers.filter(
		(handler) => selfTagTestOf(handler) !== null,
	).length

	return asked >= 2 ? selfTagName : null
}

function bindTag(
	tagName: string,
	value: estree.Identifier,
): estree.VariableDeclaration {
	return {
		type: "VariableDeclaration",
		kind: "const",
		declarations: [
			{
				type: "VariableDeclarator",
				id: { type: "Identifier", name: tagName },
				init: typeKeyRead(value),
			},
		],
	}
}

function boundTagTest(
	tagName: string,
	test: common.typedSimple.TagTestNode,
): estree.BinaryExpression {
	return {
		type: "BinaryExpression",
		operator: test.negated ? "!==" : "===",
		left: { type: "Identifier", name: tagName },
		right: { type: "Literal", value: renderIdentity(test.tag) },
	}
}

// A Match's Handlers as an `if` chain, preceded by the tag binding when there
// is one. `bodyOf` writes a Handler's answer for the Expression or Statement
// form. See "Match emission" in DEVELOPMENT.md.
function matchChain(
	handlers: Array<common.typedSimple.MatchHandler>,
	finalHandlerIsElse: boolean,
	value: estree.Identifier,
	bodyOf: (handler: common.typedSimple.MatchHandler) => estree.BlockStatement,
): Array<estree.Statement> {
	let tested = handlers
	let tail: estree.Statement = {
		type: "BlockStatement",
		body: [noCaseMatched(value)],
	}

	if (finalHandlerIsElse && handlers.length > 0) {
		tested = handlers.slice(0, -1)
		tail = bodyOf(handlers.at(-1)!)
	}

	// Only the tested Handlers count; an elided `else` reads no tag.
	let tagName = hoistedTagName(tested)
	let ifChain: estree.IfStatement | undefined

	for (let index = tested.length - 1; index >= 0; index--) {
		let currentHandler = tested[index]!

		ifChain = {
			type: "IfStatement",
			test: handlerTest(currentHandler, value, tagName),
			consequent: bodyOf(currentHandler),
			alternate: ifChain ?? tail,
		}
	}

	let chain = ifChain ?? tail

	return tagName === null ? [chain] : [bindTag(tagName, value), chain]
}

// A Match in an Expression position: a Function of `_self`, called with the
// matched value.
function rewriteMatch(node: common.typedSimple.MatchNode): estree.Expression {
	let value = selfIdentifier()

	return calledWrapper(
		{
			type: "FunctionExpression",
			body: {
				type: "BlockStatement",
				body: matchChain(
					node.handlers,
					node.finalHandlerIsElse,
					value,
					(handler) => rewriteBlockStatement(handler.body),
				),
			},
			params: [value],
		},
		[rewriteExpression(node.value)],
	)
}

// A `define` as JavaScript conditionals:
//
//   score.value >= 90 ? "A" : score.value >= 80 ? "B" : "F"
//
// See "Define emission" in DEVELOPMENT.md.
function rewriteDefine(node: common.typedSimple.DefineNode): estree.Expression {
	let chain = rewriteExpression(node.otherwise)

	for (let index = node.arms.length - 1; index >= 0; index--) {
		let arm = node.arms[index]!
		let condition = rewriteExpression(arm.condition)

		chain = {
			type: "ConditionalExpression",
			test: arm.conditionIsRaw ? condition : valueRead(condition),
			consequent: rewriteExpression(arm.value),
			alternate: chain,
		}
	}

	return chain
}

// #endregion

// #region Lowered Statements

// A Match, compiled dispatch or inlined loop written as Statements. A
// declaration's `let` stands before the block. See "Lowered Statements" in
// DEVELOPMENT.md.
function rewriteIntrinsicStatement(
	node: common.typedSimple.IntrinsicStatementNode,
): Array<estree.Statement> {
	let result = node.result

	if (result.kind !== "declaration" && result.kind !== "assignment") {
		return [intrinsicStatementBody(node, null, null)]
	}

	let declaration =
		result.kind === "declaration"
			? [
					{
						type: "VariableDeclaration",
						kind: "let",
						declarations: [
							{
								type: "VariableDeclarator",
								id: rewriteIdentifier(result.name),
								init: null,
							},
						],
					} satisfies estree.Statement,
				]
			: []

	if (!bindsAnswerName(node, result.name.name)) {
		return [...declaration, intrinsicStatementBody(node, null, null)]
	}

	let held: PlacedTarget = { kind: "temporary", name: heldAnswerName }

	return [
		...declaration,
		{
			type: "BlockStatement",
			body: [
				loopDeclaration("let", heldAnswerName, null),
				intrinsicStatementBody(node, null, held),
				// Every way out of the chain passes this assignment.
				resultStatement(result, loopIdentifier(heldAnswerName)),
			],
		},
	]
}

// No Essence name contains `_`. One per block is enough, since a nested
// lowered Statement writes only its own.
const heldAnswerName = "$held_answer"

// Whether a Handler binds the name the answer is written to, in the Scopes
// `redirectedStatements` writes answers into. See "The held answer" in
// DEVELOPMENT.md.
function bindsAnswerName(
	node: common.typedSimple.IntrinsicStatementNode,
	name: string,
): boolean {
	if (node.kind !== "statement-match") {
		return false
	}

	return node.handlers.some((handler) => bodyBindsName(handler.body, name))
}

function bodyBindsName(
	nodes: Array<common.typedSimple.ImplementationNode>,
	name: string,
): boolean {
	return nodes.some((node) => {
		switch (node.nodeType) {
			// The Statements that bind a name in their block. A Type Alias and
			// a Protocol are emitted as nothing.
			case "VariableDeclarationStatement":
			case "FunctionStatement":
			case "NamespaceDefinitionStatement":
				return node.name.name === name
			case "IntrinsicStatement":
				return node.result.kind === "return"
					? bindsAnswerName(node, name)
					: node.result.kind === "declaration" &&
							node.result.name.name === name
			case "ConditionalStatement":
				return (
					bodyBindsName(node.trueBody, name) ||
					bodyBindsName(node.falseBody, name)
				)
			default:
				return false
		}
	})
}

// Where a lowered Expression's answer goes, written as the Statement that
// puts it there.
function resultStatement(
	result: PlacedTarget,
	answer: estree.Expression,
): estree.Statement {
	switch (result.kind) {
		case "return":
			return { type: "ReturnStatement", argument: answer }
		case "declaration":
		case "assignment":
			return {
				type: "ExpressionStatement",
				expression: {
					type: "AssignmentExpression",
					operator: "=",
					left: rewriteIdentifier(result.name),
					right: answer,
				},
			}
		// A name the compiler binds, emitted as it is.
		case "temporary":
			return loopAssignment(result.name, answer)
		// A Handler may answer with a value as well as a call.
		case "discard":
			return discardedExpressionStatement(answer)
	}
}

// Where an answer goes: a Statement position's result, or a compiler name.
export type PlacedTarget =
	| common.typedSimple.StatementResult
	| { kind: "temporary"; name: string }

// A target may also be a writer, for an inlined loop's callback whose answer
// decides whether the walk goes on.
export type RedirectTarget =
	| PlacedTarget
	| {
			kind: "answer"
			write: (
				answer: LoopAnswer,
				redirect: ReturnRedirect | null,
			) => Array<estree.Statement>
	  }

// One answer: the node it was written as, so `#Done(…)` is recognised where
// it is built, and its JavaScript. `node` is null for a nested loop's answer.
export type LoopAnswer = {
	node: common.typedSimple.ExpressionNode | null
	value: () => estree.Expression
}

// One answer written to its target, then a `break` unless it is in tail
// position.
export function answerStatements(
	result: RedirectTarget,
	answer: LoopAnswer,
	redirect: ReturnRedirect | null,
): Array<estree.Statement> {
	if (result.kind === "answer") {
		return result.write(answer, redirect)
	}

	return [resultStatement(result, answer.value()), ...breakOut(redirect)]
}

// Where a body's Returns are written instead of a JavaScript Return. It
// travels down nested lowered Statements with the outermost label. See
// "Redirected Returns" in DEVELOPMENT.md.
export type ReturnRedirect = {
	result: RedirectTarget
	label: string
	// True where nothing follows the answer, so no `break` is needed.
	isTail: boolean
	broke: () => void
}

function intrinsicStatementBody(
	node: common.typedSimple.IntrinsicStatementNode,
	redirect: ReturnRedirect | null,
	held: PlacedTarget | null,
): estree.Statement {
	switch (node.kind) {
		case "statement-match":
			return statementMatch(node, redirect, held)
		case "held-expression":
			return heldExpression(node, redirect, held)
		case "inline-loop":
			return inlineLoopStatement(node, redirect, held)
	}
}

// Where a lowered Statement's answer goes: the held name, else the outer
// redirect's target, else its own result.
export function placedResult(
	node: common.typedSimple.IntrinsicStatementNode,
	redirect: ReturnRedirect | null,
	held: PlacedTarget | null,
): RedirectTarget {
	if (held !== null) {
		return held
	}

	return redirect === null ? node.result : redirect.result
}

// `{ const $dispatch_0 = …; return <the chain>; }`. The block keeps each
// chain's numbered names its own.
function heldExpression(
	node: common.typedSimple.HeldExpressionNode,
	redirect: ReturnRedirect | null,
	held: PlacedTarget | null,
): estree.Statement {
	let result = placedResult(node, redirect, held)

	return {
		type: "BlockStatement",
		body: [
			...node.temporaries.map(
				(temporary): estree.Statement => ({
					type: "VariableDeclaration",
					kind: "const",
					declarations: [
						{
							type: "VariableDeclarator",
							id: { type: "Identifier", name: temporary.name },
							init: rewriteExpression(temporary.value),
						},
					],
				}),
			),
			...answerStatements(
				result,
				{
					node: node.expression,
					value: () => rewriteExpression(node.expression),
				},
				redirect,
			),
		],
	}
}

// A Match written as Statements, with `_self` naming the matched value for
// the length of the chain.
function statementMatch(
	node: common.typedSimple.StatementMatchNode,
	redirect: ReturnRedirect | null,
	held: PlacedTarget | null,
): estree.Statement {
	let result = placedResult(node, redirect, held)
	let label = redirect === null ? node.label : redirect.label
	let broke = false
	// A redirected Match breaks out of the outer Match's label, so the outer
	// Match hears of it.
	let markBroke =
		redirect === null
			? (): void => {
					broke = true
				}
			: redirect.broke
	let value = selfIdentifier()
	let bodyOf = (
		handler: common.typedSimple.MatchHandler,
	): estree.BlockStatement =>
		result.kind === "return"
			? rewriteBlockStatement(handler.body)
			: {
					type: "BlockStatement",
					body: withNamespaceScope(() =>
						redirectedStatements(handler.body, {
							result,
							label,
							// A Handler's last Statement ends the chain, unless
							// this Match stands before the end of a redirected body.
							isTail: redirect === null || redirect.isTail,
							broke: markBroke,
						}),
					),
				}

	let chain = matchChain(
		node.handlers,
		node.finalHandlerIsElse,
		value,
		bodyOf,
	)
	let body = boundChain(node, chain, value)

	// The label is emitted only where something breaks out of it, and only by
	// the outermost Match.
	if (!broke || redirect !== null) {
		return body
	}

	return {
		type: "LabeledStatement",
		label: { type: "Identifier", name: label },
		body,
	}
}

// The chain with the matched value bound as `_self` in front of it, in as
// few blocks as needed. See "Binding the matched value" in DEVELOPMENT.md.
function boundChain(
	node: common.typedSimple.StatementMatchNode,
	chain: Array<estree.Statement>,
	value: estree.Identifier,
): estree.Statement {
	if (node.binding.kind === "self") {
		return chain.length === 1
			? chain[0]!
			: { type: "BlockStatement", body: chain }
	}

	let bind = (
		id: estree.Identifier,
		init: estree.Expression,
	): estree.Statement => ({
		type: "VariableDeclaration",
		kind: "const",
		declarations: [{ type: "VariableDeclarator", id, init }],
	})

	if (node.binding.kind === "block") {
		return {
			type: "BlockStatement",
			body: [bind(value, rewriteExpression(node.value)), ...chain],
		}
	}

	let held: estree.Identifier = {
		type: "Identifier",
		name: node.binding.name,
	}

	return {
		type: "BlockStatement",
		body: [
			bind(held, rewriteExpression(node.value)),
			{
				type: "BlockStatement",
				body: [bind(value, held), ...chain],
			},
		],
	}
}

export function breakOut(
	redirect: ReturnRedirect | null,
): Array<estree.Statement> {
	if (redirect === null || redirect.isTail) {
		return []
	}

	redirect.broke()

	return [
		{
			type: "BreakStatement",
			label: { type: "Identifier", name: redirect.label },
		},
	]
}

// A body with each of its own Returns written to the redirect's target. A
// nested Function's Returns are its own. See "Redirected Returns" in
// DEVELOPMENT.md.
export function redirectedStatements(
	nodes: Array<common.typedSimple.ImplementationNode>,
	redirect: ReturnRedirect,
): Array<estree.Statement> {
	return nodes.flatMap((node, index) =>
		redirectedStatement(node, {
			...redirect,
			isTail: redirect.isTail && index === nodes.length - 1,
		}),
	)
}

function redirectedStatement(
	node: common.typedSimple.ImplementationNode,
	redirect: ReturnRedirect,
): Array<estree.Statement> {
	switch (node.nodeType) {
		case "ReturnStatement":
			return withStatementLocation(
				answerStatements(
					redirect.result,
					{
						node: node.expression,
						value: () => rewriteExpression(node.expression),
					},
					redirect,
				),
				node.position,
			)
		case "ConditionalStatement":
			return withStatementLocation(
				[redirectedConditional(node, redirect)],
				node.position,
			)
		case "IntrinsicStatement":
			// One answering with a Return answers this Match; one answering a
			// name of its own stands as it is.
			if (node.result.kind === "return") {
				return withStatementLocation(
					[intrinsicStatementBody(node, redirect, null)],
					node.position,
				)
			}

			break
		default:
			break
	}

	return rewriteStatements(node)
}

// A branch of a Conditional is in tail position exactly where the
// Conditional is.
function redirectedConditional(
	node: common.typedSimple.ConditionalStatementNode,
	redirect: ReturnRedirect,
): estree.IfStatement {
	let nested = redirect
	let block = (
		nodes: Array<common.typedSimple.ImplementationNode>,
	): estree.BlockStatement => ({
		type: "BlockStatement",
		body: withNamespaceScope(() => redirectedStatements(nodes, nested)),
	})
	let alternate: estree.Statement | null = null

	if (node.falseBody.length > 0) {
		if (
			node.falseBody.length === 1 &&
			node.falseBody[0].nodeType === "ConditionalStatement"
		) {
			let inner = node.falseBody[0]

			alternate = withStatementLocation(
				[redirectedConditional(inner, nested)],
				inner.position,
			)[0]!
		} else {
			alternate = block(node.falseBody)
		}
	}

	return {
		type: "IfStatement",
		test: conditionTest(node),
		consequent: block(node.trueBody),
		alternate,
	}
}

// #endregion

// #region Helpers

export function rewriteBlockStatement(
	nodes: Array<common.typedSimple.ImplementationNode>,
): estree.BlockStatement {
	return {
		type: "BlockStatement",
		// One emitted block is one Namespace Scope.
		body: withNamespaceScope(() =>
			nodes
				.flatMap((node) => rewriteStatements(node))
				.filter((value) => !!value),
		),
	}
}

// A default becomes a JavaScript default parameter. A default reading `@`
// reads the `_self` Parameter rather than recomputing the receiver.
function rewriteParameter(
	parameter: common.typedSimple.ParameterNode,
): estree.Pattern {
	let name = rewriteIdentifier(parameter.internalName)

	if (parameter.defaultValue === null) {
		return name
	}

	return {
		type: "AssignmentPattern",
		left: name,
		right: rewriteExpression(parameter.defaultValue),
	}
}

// Every emitted Function goes through here, so a completing body becomes a
// Function answering a `Future`. See "Completing bodies" in DEVELOPMENT.md.
export function rewriteFunctionExpression(
	node: common.typedSimple.FunctionDefinitionNode,
): estree.FunctionExpression {
	return {
		type: "FunctionExpression",
		id: null,
		params: node.parameters.map((param) => rewriteParameter(param)),
		body: completingBodyOf(node),
	}
}

// The body of `rewriteFunctionExpression`, shared with a free Function's
// declaration.
function completingBodyOf(
	node: common.typedSimple.FunctionDefinitionNode,
): estree.BlockStatement {
	if (node.completing !== true) {
		return tailLoopBody(node, rewriteBlockStatement(node.body))
	}

	completingDepth += 1

	let body: estree.BlockStatement

	try {
		body = rewriteBlockStatement(node.body)
	} finally {
		completingDepth -= 1
	}

	return {
		type: "BlockStatement",
		body: [
			{
				type: "ReturnStatement",
				argument: {
					type: "CallExpression",
					optional: false,
					callee: memberRead(futureModule(), "of"),
					arguments: [
						{
							type: "ArrowFunctionExpression",
							async: true,
							expression: false,
							params: [contextIdentifier()],
							body,
						},
					],
				},
			},
		],
	}
}

// `$tail_0: while (true) { … }` around the whole body of a looped Function.
// See "Self tail calls" in DEVELOPMENT.md.
function tailLoopBody(
	node: common.typedSimple.FunctionDefinitionNode,
	body: estree.BlockStatement,
): estree.BlockStatement {
	if (node.tailLoop === undefined) {
		return body
	}

	return {
		type: "BlockStatement",
		body: [
			{
				type: "LabeledStatement",
				label: { type: "Identifier", name: node.tailLoop },
				body: {
					type: "WhileStatement",
					test: { type: "Literal", value: true },
					body,
				},
			},
		],
	}
}

// One turn of a looped Function: held Arguments, Parameter assignments and
// `continue`. See "Self tail calls" in DEVELOPMENT.md.
function rewriteTailCallStatement(
	node: common.typedSimple.TailCallStatementNode,
): Array<estree.Statement> {
	return [
		...node.bindings.map(
			(binding): estree.Statement => ({
				type: "VariableDeclaration",
				kind: "const",
				declarations: [
					{
						type: "VariableDeclarator",
						id: { type: "Identifier", name: binding.name },
						init: rewriteExpression(binding.value),
					},
				],
			}),
		),
		...node.assignments.map(
			(assignment): estree.Statement => ({
				type: "ExpressionStatement",
				expression: {
					type: "AssignmentExpression",
					operator: "=",
					left: { type: "Identifier", name: assignment.name },
					right: rewriteExpression(assignment.value),
				},
			}),
		),
		{
			type: "ContinueStatement",
			label: { type: "Identifier", name: node.label },
		},
	]
}

export function futureModule(): estree.Identifier {
	return { type: "Identifier", name: "$future" }
}

// The context a completing body's work runs under.
export function contextIdentifier(): estree.Identifier {
	return { type: "Identifier", name: "$ctx" }
}

// `start x`, which puts the future in flight and never waits.
function rewriteStart(
	node: common.typedSimple.StartNode,
): estree.CallExpression {
	return {
		type: "CallExpression",
		optional: false,
		callee: memberRead(futureModule(), "start"),
		arguments: [rewriteExpression(node.expression), contextArgument()],
	}
}

// `complete x`, an `await` of the started run.
function rewriteComplete(
	node: common.typedSimple.CompleteNode,
): estree.AwaitExpression {
	return {
		type: "AwaitExpression",
		argument: {
			type: "CallExpression",
			optional: false,
			callee: memberRead(futureModule(), "complete"),
			arguments: [rewriteExpression(node.expression), contextArgument()],
		},
	}
}

// How many completing bodies lexically enclose the code being emitted, which
// decides whether `$ctx` is in scope.
let completingDepth = 0

// Whether the body being rewritten has used `$ctx`, which `testBody` reads.
let contextTaken = false

// A body rewritten as a completing one, and whether it used `$ctx`. The
// enclosing body's `contextTaken` is restored only when this one does not
// throw. See "Test bodies" in DEVELOPMENT.md.
export function rewriteCompletingBlock(
	body: Array<common.typedSimple.ImplementationNode>,
): { block: estree.BlockStatement; taken: boolean } {
	let enclosing = contextTaken

	contextTaken = false
	completingDepth += 1

	let block: estree.BlockStatement

	try {
		block = rewriteBlockStatement(body)
	} finally {
		completingDepth -= 1
	}

	let taken = contextTaken

	contextTaken = enclosing || taken

	return { block, taken }
}

function contextArgument(): estree.Expression {
	if (completingDepth > 0) {
		contextTaken = true

		return contextIdentifier()
	}

	return {
		type: "CallExpression",
		optional: false,
		callee: memberRead(futureModule(), "root"),
		arguments: [],
	}
}

export function rewriteArgument(
	node: common.typedSimple.ArgumentNode,
): estree.Expression {
	return rewriteExpression(node.value)
}

function internalImport(
	specifiers: Array<
		| estree.ImportSpecifier
		| estree.ImportDefaultSpecifier
		| estree.ImportNamespaceSpecifier
	>,
	fileName: string,
): estree.ImportDeclaration {
	// An absolute path for a bundle, which the bundler inlines, and the package
	// specifier for a host. See "Emit targets" in DEVELOPMENT.md.
	const specifier =
		emission.target.mode === "host"
			? `${RUNTIME_PACKAGE}/${fileName}`
			: path.join(RUNTIME_DIRECTORY, `${fileName}.ts`)

	return {
		type: "ImportDeclaration",
		specifiers,
		attributes: [],
		source: {
			type: "Literal",
			value: specifier,
			raw: `"${specifier}"`,
		},
	}
}

function importNamespaceSpecifier(
	variableName: string,
): estree.ImportNamespaceSpecifier {
	return {
		type: "ImportNamespaceSpecifier",
		local: {
			type: "Identifier",
			name: variableName,
		},
	}
}

// Arrays first, since they are objects too and must stay Arrays.
function convertValueToExpression(value: unknown): estree.Expression {
	if (Array.isArray(value)) {
		return {
			type: "ArrayExpression",
			elements: value.map(convertValueToExpression),
		}
	}

	if (value !== null && typeof value === "object") {
		return convertObjectToObjectExpression(value)
	}

	return {
		type: "Literal",
		value: typeof value === "string" ? renderIdentity(value) : value,
	} as estree.Literal
}

// A derived-equality descriptor as a JSON-shaped literal. Its keys are Case
// tags and member names, so every key is a string Literal.
function jsonExpression(value: unknown): estree.Expression {
	if (Array.isArray(value)) {
		return {
			type: "ArrayExpression",
			elements: value.map(jsonExpression),
		}
	}

	if (value !== null && typeof value === "object") {
		return {
			type: "ObjectExpression",
			properties: Object.entries(value).map<estree.Property>(
				([key, entry]) => ({
					type: "Property",
					key: { type: "Literal", value: renderIdentity(key) },
					value: jsonExpression(entry),
					kind: "init",
					computed: false,
					method: false,
					shorthand: false,
				}),
			),
		}
	}

	return {
		type: "Literal",
		value: typeof value === "string" ? renderIdentity(value) : value,
	} as estree.Literal
}

// A Type descriptor as the object literal the runtime's Type check reads.
// Keys go through `memberKey`, since a Record's members may be named `ok?`.
function convertObjectToObjectExpression(
	object: object,
): estree.ObjectExpression {
	return {
		type: "ObjectExpression",
		properties: Object.entries(object).map<estree.Property>(
			([key, value]) => {
				return {
					type: "Property",
					key: memberKey(key),
					value: convertValueToExpression(value),
					kind: "init",
					computed: false,
					method: false,
					shorthand: false,
				}
			},
		),
	}
}

// A Type serialized for the runtime, without a Record's display name. A
// refinement here means the optimiser's erasure missed one, so it throws.
// See "Type descriptors" in DEVELOPMENT.md.
function typeDescriptorExpression(
	type: common.Type,
	where: string,
): estree.ObjectExpression {
	let descriptor = finiteDescriptor(type, withoutRecordNames)

	if (typeContainsRefinement(descriptor)) {
		throw new Error(
			`Internal Compiler Error: a checked refinement reached ${where} — refinements are erased in the Optimiser stage and can not be emitted.`,
		)
	}

	return convertObjectToObjectExpression(descriptor)
}

// #endregion

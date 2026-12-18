import type { common, enricher, parser } from "@essence-lang/interfaces"

import { type Diagnostics, primary, type Reporting } from "../diagnostics/index"
import {
	protocolMentionsGeneric,
	substituteProtocolIdentity,
} from "../helpers/appliedProtocols"
import { composedParts } from "../helpers/composedIdentity"
import { composedIdentity } from "../helpers/composedIdentity"
import {
	computeConformanceMethodMap,
	enumerableProtocolName,
	missingRequirements,
	printableProtocolName,
	providedMethodProtocol,
	writtenRequirementFulfils,
} from "../helpers/conformance"
import {
	describeType,
	displayGenericName,
	displayProtocolName,
	namespaceHead,
	namespaceWhere,
	shownNamespaceName,
	specifierTo,
	unnameableTargetNote,
	unwaitedWorkReport,
} from "../helpers/describe"
import { eraseRefinements } from "../helpers/eraseRefinements"
import { conformanceParameterName } from "../helpers/names"
import { matchesType } from "../types/algebra"
import { bindNamespaceTarget } from "../types/inference"
import { NotHoistedYet } from "../types/pendingRefinements"
import {
	applyGenericBindings,
	type GenericBindings,
} from "../types/substitution"
import { isReportedValue, typeMentionsGeneric } from "../types/walks"
import { refusedBound, resolveWrittenBounds } from "./bounds"
import {
	bodyProtocolCheck,
	ConformanceCandidate,
	conformanceGrantsIn,
	derivedConformanceSource,
	printingEscapeHelps,
	protocolGrants,
	solveConformance,
	withoutRepeatedHead,
} from "./conformanceSolving"
import { bindsName } from "./declarationDemand"
import { choiceCasesArePayloadFree } from "./derivedConformances"
import type { Enrichment } from "./enrichment"
import { getAllNamespacesInScope } from "./namespacesInScope"
import { conformanceElsewhere } from "./orphanConformances"
import {
	otherConformerNotes,
	otherProtocolApplicationNotes,
} from "./otherApplications"
import { resolveClauseProtocol } from "./protocolArguments"
import { identityModulePath, restatementEcho } from "./protocolDeclarations"
import { conformanceProvidersIn } from "./providedBodies"
import {
	choiceTypeOf,
	declaredChoiceGenerics,
	describeProtocol,
	foreignChoiceTypeOf,
	knownProtocol,
	type MismatchedFix,
	protocolNamed,
	protocolNameTaken,
	protocolOf,
	protocolSpelling,
	resolveWrittenProtocol,
	scopeWithGenerics,
} from "./resolvers"
import {
	bodyCanWait,
	completionBarrierIn,
	moduleBindsName,
	modulePathOf,
	protocolDeclarationsOf,
} from "./scope"
import {
	annotateAtChoiceRemedy,
	foreignChoicesSpelled,
	spellingAfterImport,
	suggestionData,
	suggestionHelps,
	suggestionInScope,
	unboundForeignChoice,
	withImportOf,
} from "./spelling"
import { assumeRefusedBounds, conditionsOf } from "./typeParameters"
import {
	reportUnknownWhereGeneric,
	whereBoundsByGeneric,
} from "./whereGenerics"

// What to say about a concrete Type with no conforming Namespace. A bare Case
// needs its annotation widened to the Choice, and a Future its `complete`.
// Anything else needs a Namespace, which for a Choice without payloads may be
// empty. The orphan rule says which Module may declare it.
type ConformanceRemedy = {
	notes: Array<string>
	helps: Array<string>
	data?: common.DiagnosticData
	// Set where the culprit is a Future or a Started standing for its answer,
	// which withholds the `Terminal.inspect` Help.
	describesWork?: true
}

// The remedy, led by what a reader is told where the name the report
// spells binds another Protocol here. A Namespace for another application of
// the culprit's Choice that conforms is named too.
export function missingConformance(
	culprit: common.Type,
	protocolName: string,
	enrichment: Enrichment,
	// Read only by the bare-Case branch, for its own conformance question.
	position: common.Position,
	asker: "bound" | "condition",
): ConformanceRemedy {
	let remedy = conformanceRemedy(culprit, protocolName, enrichment, position)
	let leading = [
		...homonymNotes(protocolName, enrichment.scope, asker),
		...homonymConformerNotes(protocolName, culprit, enrichment),
		...otherConformerNotes(protocolName, culprit, enrichment),
		...otherProtocolApplicationNotes(protocolName, culprit, enrichment),
	]

	return leading.length === 0
		? remedy
		: { ...remedy, notes: [...leading, ...remedy.notes] }
}

function conformanceRemedy(
	culprit: common.Type,
	protocolName: string,
	enrichment: Enrichment,
	position: common.Position,
): ConformanceRemedy {
	let { scope } = enrichment

	let spelling = protocolSpelling(protocolName, scope)
	let protocol = describeProtocol(protocolName, scope)

	// No Namespace can target a Case, so the edit is about its Choice. Where
	// the Choice conforms, it is an annotation. Otherwise it is the Choice's own
	// remedy, since a Namespace `for Door` answers a `Door#Open` too.
	if (culprit.kind === "Case") {
		let unbound = unboundForeignChoice(culprit, scope)
		let choice =
			choiceTypeOf(culprit, scope) ??
			foreignChoiceTypeOf(culprit, unbound, scope)
		let conforms =
			choice !== null &&
			solveConformance(choice, protocolName, enrichment.trial(), position)
				.ok

		if (choice === null || conforms) {
			return { notes: [], ...annotateAtChoiceRemedy(culprit, scope) }
		}

		return conformanceRemedy(choice, protocolName, enrichment, position)
	}

	let unwaited = unwaitedWorkReport(
		eraseRefinements(culprit),
		bodyCanWait(scope),
		completionBarrierIn(scope),
	)

	if (unwaited !== null) {
		return { ...unwaited, describesWork: true }
	}

	// For a culprit no `for` clause can name the Help is withheld, and a Note
	// says why. Where no name here binds the Protocol, the Help names it
	// through an import.
	let importing =
		spelling === null ? protocolImport(protocolName, scope) : null
	let written =
		spelling ??
		(importing !== null && importing.taken === null
			? importing.exportedAs
			: null)
	let declaring = written ?? protocol
	let unnameable = unnameableTargetNote(culprit)
	let where = namespaceWhere(
		culprit,
		(choice) => declaredChoiceGenerics(choice, scope),
		(bound) => describeProtocol(bound, scope),
	)
	// Each Choice the head names and no name binds, a Type Argument's too, is
	// written as the Help's import will bind it.
	let imports = foreignChoicesSpelled(
		(spell) => namespaceHead(culprit, "", spell),
		scope,
	)
	let head = namespaceHead(culprit, "", spellingAfterImport(scope, imports))
	let printsNames =
		protocolName === printableProtocolName &&
		choiceCasesArePayloadFree(culprit)
	// Neither the Type nor the Protocol may be this Module's.
	let elsewhere =
		unnameable === null
			? conformanceElsewhere(culprit, protocolName, printsNames, scope)
			: null

	if (elsewhere !== null) {
		return elsewhere
	}

	return {
		notes: unnameable === null ? [] : [unnameable],
		helps:
			unnameable !== null || (spelling ?? importing) === null
				? []
				: importing !== null && importing.taken !== null
					? [
							declaredInHelp(
								importing.name,
								importing,
								true,
								`write that name in a Namespace '${head} is …${where}'`,
							),
						]
					: [
							withImportOf(
								imports,
								printsNames
									? `Declare a Namespace '${head} is ${declaring}${where}' — its body may be empty, since a Choice whose Cases carry no payload prints as their names.`
									: `Declare a Namespace '${head} is ${declaring}${where}'.`,
							),
							...(importing === null
								? []
								: [declaredInHelp(importing.name, importing)]),
						],
		// No Parameter, since a concrete Type failed and a Namespace is no
		// edit to a span. The Protocol is carried all the same.
		...(written === null
			? {}
			: {
					data: {
						kind: "required-protocol" as const,
						protocol: written,
						parameter: null,
						...(importing === null
							? {}
							: {
									import: {
										name: written,
										modulePath: importing.modulePath,
									},
								}),
					},
				}),
	}
}

// Whether a Namespace declares this conformance for a Type, by the target
// test a solve puts each candidate to.
function declaresConformanceFor(
	namespace: common.NamespaceType,
	protocolName: string,
	type: common.Type,
): boolean {
	if (
		namespace.targetType === null ||
		namespace.conformsTo?.includes(protocolName) !== true
	) {
		return false
	}

	return namespace.generics.length === 0
		? matchesType(namespace.targetType, type)
		: bindNamespaceTarget(namespace, type) !== null
}

// Said where the name a report spells binds another Protocol in this Scope,
// or no Protocol. A reader would take the report to be about that.
function homonymNotes(
	identity: string,
	scope: enricher.Scope,
	asker: "bound" | "condition",
): Array<string> {
	let name = displayProtocolName(identity)
	let local = protocolNamed(name, scope)

	if (protocolSpelling(identity, scope) !== null) {
		return []
	}

	if (local === null) {
		let kind = bindingKindNamed(name, scope)

		return kind === null
			? []
			: [
					`'${name}' here is ${kind}; the ${asker} asks for the Protocol '${name}' that ${declarationOf(identity, identity, scope)}.`,
				]
	}

	if (local.identity === identity) {
		return []
	}

	return [
		`'${name}' here is the Protocol ${declarationOf(local.identity, identity, scope)}; the ${asker} asks for the '${name}' that ${declarationOf(identity, local.identity, scope)}.`,
	]
}

// What a name that is no Protocol's binds in this Scope, as a report
// names it, or null where it binds nothing.
function bindingKindNamed(name: string, scope: enricher.Scope): string | null {
	for (
		let current: enricher.Scope | null = scope;
		current !== null;
		current = current.parent
	) {
		// A Type Parameter of the name can take the Protocol as its bound,
		// as the Help says, so it is no misreading.
		if (bindsName(current, "type", name)) {
			return current.types[name]!.kind === "GenericUse" ? null : "a Type"
		}

		if (bindsName(current, "value", name)) {
			let member = current.members[name]!

			return member.kind === "Namespace"
				? "a Namespace"
				: member.kind === "Function"
					? "a Function"
					: "a value"
		}
	}

	return null
}

// The Namespaces in scope that make the Type conform to that other
// Protocol, which is the conformance the reader meant to be used.
function homonymConformerNotes(
	identity: string,
	type: common.Type,
	enrichment: Enrichment,
): Array<string> {
	let { scope } = enrichment

	let name = displayProtocolName(identity)
	let local = protocolNamed(name, scope)

	if (local === null || local.identity === identity) {
		return []
	}

	return [...getAllNamespacesInScope(enrichment, null)]
		.filter(([, namespace]) =>
			declaresConformanceFor(namespace, local.identity, type),
		)
		.map(
			([namespaceName, namespace]) =>
				`'${shownNamespaceName(namespaceName, namespace)}' conforms to the '${name}' ${declarationOf(local.identity, identity, scope)}, which is a different Protocol.`,
		)
}

// Who declares a Protocol, as this file's reader says it: this file, another
// Module or the standard library. A nested one adds its line, as does `beside`.
function declarationOf(
	identity: string,
	beside: string,
	scope: enricher.Scope,
): string {
	let declarer = declarerOf(identity, scope, beside)
	let nested = identity.slice(identity.lastIndexOf("#") + 1).split("@")[1]

	if (nested !== undefined) {
		return `${declarer} declares on line ${nested.split(":")[0]}`
	}

	return declarer === "this file" && declarerOf(beside, scope) === declarer
		? `${declarer} declares at its top level`
		: `${declarer} declares`
}

// Another Module, named by its file name, or by its specifier where the Module
// declaring `beside` has that file name too.
function declarerOf(
	identity: string,
	scope: enricher.Scope,
	beside: string = identity,
): string {
	let modulePath = identityModulePath(identity)
	let reader = modulePathOf(scope)

	if (modulePath === null) {
		return preludeProtocolsOf(scope)?.has(identity) === true
			? "the standard library"
			: "this file"
	}

	if (modulePath === reader) {
		return "this file"
	}

	let fileName = modulePath.slice(modulePath.lastIndexOf("/") + 1)
	let besidePath = identityModulePath(beside)

	return reader !== null &&
		besidePath !== null &&
		besidePath !== modulePath &&
		besidePath.slice(besidePath.lastIndexOf("/") + 1) === fileName
		? specifierTo(reader, modulePath)
		: fileName
}

function preludeProtocolsOf(scope: enricher.Scope): ReadonlySet<string> | null {
	for (
		let current: enricher.Scope | null = scope;
		current !== null;
		current = current.parent
	) {
		if (current.preludeProtocols !== undefined) {
			return current.preludeProtocols
		}
	}

	return null
}

// The Namespace whose own Type Parameters declare this name, or null where a
// Function or a Method does. The nearest Scope declaring the name answers. A
// Scope carrying a bounded Namespace Type Parameter carries `namespace` too
// (`withInjectedBounds`).
function namespaceDeclaringGeneric(
	name: string,
	scope: enricher.Scope,
): common.NamespaceType | null {
	for (
		let current: enricher.Scope | null = scope;
		current !== null;
		current = current.parent
	) {
		if (current.types[name] === undefined) {
			continue
		}

		return current.namespace?.type ?? null
	}

	return null
}

// Whether the enclosing Method's own `<…>` bounds a Namespace Type Parameter.
function methodBounds(name: string, scope: enricher.Scope): boolean {
	for (
		let current: enricher.Scope | null = scope;
		current !== null;
		current = current.parent
	) {
		if (current.methodBounds !== undefined) {
			return current.methodBounds.has(name)
		}
	}

	return false
}

// What to say about a Type Parameter that lacks a bound, depending on whose
// Parameter it is. `bounded` keys the Quick Fix: where a Function declares
// it, on the Method for a Namespace's, or `none` where neither edit works.

export function typeParameterBoundReport(
	parameter: string,
	protocolName: string,
	scope: enricher.Scope,
	// The bound the Parameter carries already, which the wanted one joins.
	carriedBound: string | null = null,
	// The name a bound is written with where this Scope binds the
	// Protocol under none, which an import alongside it binds.
	importedAs: string | null = null,
): {
	notes: Array<string>
	helps: Array<string>
	bounded: "declaration" | "method" | "none"
} {
	let wanted = importedAs ?? describeProtocol(protocolName, scope)

	let namespaceType = namespaceDeclaringGeneric(parameter, scope)

	if (carriedBound !== null) {
		let carried = describeProtocol(carriedBound, scope)
		let notes = [
			`'${parameter}' is bounded by '${carried}' already, which does not hold '${wanted}'.`,
		]

		// A Namespace's own Parameter may carry a bound its target implies,
		// which no declaration here writes. One the Method bounds takes more,
		// in its `where`.
		if (namespaceType === null) {
			return {
				notes,
				helps: [
					`Declare it as '<${parameter} is ${carried}, is ${wanted}>'.`,
				],
				bounded: "declaration",
			}
		}

		return methodBounds(parameter, scope)
			? {
					notes,
					helps: [
						`Add '${parameter} is ${wanted}' to this Method's 'where', beside '${parameter} is ${carried}'.`,
					],
					bounded: "method",
				}
			: { notes, helps: [], bounded: "none" }
	}

	if (namespaceType === null) {
		return {
			notes: [],
			helps: [`Declare it as '<${parameter} is ${wanted}>'.`],
			bounded: "declaration",
		}
	}

	return namespaceParameterBound(
		namespaceType,
		parameter,
		protocolName,
		scope,
		wanted,
	)
}

// What to say about a bound on a Namespace's Type Parameter. It goes on the
// Method's own `where`, or on a `where` of a conformance the Method fulfils.
// See "Method bounds on Namespace Type Parameters" in DEVELOPMENT.md.
function namespaceParameterBound(
	namespaceType: common.NamespaceType,
	parameter: string,
	protocolName: string,
	scope: enricher.Scope,
	wanted: string,
): {
	notes: Array<string>
	helps: Array<string>
	bounded: "method" | "none"
} {
	let declared = namespaceType.conformsTo ?? []
	let conditionsOf = (name: string) =>
		namespaceType.conformanceConditions?.[name] ?? []
	let carrying = declared.filter((name) =>
		conditionsOf(name).some(
			(condition) =>
				condition.generic === parameter &&
				protocolGrants(condition.protocol, protocolName, scope),
		),
	)
	let methodHelp = `Bound it for this Method: write 'where ${parameter} is ${wanted}' after its return Type.`
	let first =
		carrying[0] === undefined
			? undefined
			: describeProtocol(carrying[0], scope)
	// Whether the enclosing Method fulfils a conformance, asked of the
	// Protocol's flattened `methods`.
	let fulfils = (identity: string) => {
		let name = enclosingMethodName(scope)

		return (
			name !== null &&
			Object.hasOwn(protocolOf(identity, scope).methods, name)
		)
	}

	// The edits exclude each other. A Method that fulfils a requirement takes
	// the bound on the conformance's `where`, since its own bound is refused.
	// One that fulfils nothing takes its own. `bounded` carries this decision.
	let fulfilled = declared.filter(fulfils)

	if (fulfilled.length > 0) {
		// A conformance whose `where` already bounds this Parameter takes the
		// bound as one more condition, which composes with the first.
		let bounding = (name: string) =>
			conditionsOf(name).find(
				(condition) => condition.generic === parameter,
			)
		let open = fulfilled.filter((name) => !carrying.includes(name))
		let bare = open.filter((name) => bounding(name) === undefined)
		let beside = open.filter((name) => bounding(name) !== undefined)

		return {
			notes: [
				`'${parameter}' is '${namespaceType.name}'s own Type Parameter, and this Method fulfils ${fulfilled
					.map((identity) => `'${describeProtocol(identity, scope)}'`)
					.join(
						" and ",
					)} — so the bound belongs on the conformance, which promises the Method under it.`,
				...(first === undefined
					? []
					: [
							`'is ${first} where ${parameter} is ${wanted}' is declared here already, so what is missing is the Method's own promise rather than the condition.`,
						]),
			],
			helps: [
				...(bare.length === 0
					? []
					: [
							`Add 'where ${parameter} is ${wanted}' to ${bare
								.map(
									(identity) =>
										`'is ${describeProtocol(identity, scope)}'`,
								)
								.join(" or ")} on this Namespace.`,
						]),
				...beside.map(
					(identity) =>
						`Add '${parameter} is ${wanted}' to the 'where' of 'is ${describeProtocol(identity, scope)}', beside '${parameter} is ${describeProtocol(bounding(identity)!.protocol, scope)}'.`,
				),
			],
			bounded: "none",
		}
	}

	// Where the needed condition is written already, the Note says this
	// Method is not one the `where` reaches.
	if (first !== undefined) {
		return {
			notes: [
				`'is ${first} where ${parameter} is ${wanted}' is declared here already, and a 'where' reaches the Methods that fulfil '${first}' and no others.`,
			],
			helps: [methodHelp],
			bounded: "method",
		}
	}

	return {
		notes: [
			`'${parameter}' is '${namespaceType.name}'s own Type Parameter, so a bound on it belongs to the Method that needs it rather than to the Namespace.`,
		],
		helps: [methodHelp],
		bounded: "method",
	}
}

// A conformance that holds, but fixes an associated Type otherwise than the
// bound asks, as `<C is Container<Item = Integer>>` given a `Shelf`.
function reportMismatchedFix(
	binding: common.Type,
	bound: string,
	mismatch: MismatchedFix,
	enrichment: Enrichment,
	position: common.Position,
): void {
	let { scope } = enrichment

	let { member, fixed, wanted } = mismatch
	let fixedAs = fixed === null ? "nothing" : describeType(fixed)

	enrichment.diagnostics.reportError(
		`${describeType(binding)} fixes '${member}' as ${fixedAs}, not ${describeType(wanted)}`,
		position,
		{
			code: "mismatched-associated-type",
			labels: [
				primary(
					position,
					`this binds a Type Parameter bound to '${describeProtocol(bound, scope)}'`,
				),
			],
			notes: [
				`The conformance of ${describeType(binding)} to '${describeProtocol(mismatch.protocol, scope)}' writes 'type ${member} = ${fixedAs}'.`,
			],
		},
	)
}

// The Namespace Method a Diagnostic is reported from inside. See
// `Scope.methodName`.
function enclosingMethodName(scope: enricher.Scope): string | null {
	for (
		let current: enricher.Scope | null = scope;
		current !== null;
		current = current.parent
	) {
		if (current.methodName !== undefined) {
			return current.methodName
		}
	}

	return null
}

// How each bounded Type Parameter of an invocation is fulfilled, given its
// binding. A failure reports and yields no source, and the Diagnostic keeps
// the Program from reaching the rewriter.

export function resolveConformances(
	generics: Array<common.GenericDeclaration>,
	bindings: GenericBindings,
	enrichment: Enrichment,
	position: common.Position,
	// Whether the call is a terminal's `print`, which earns the
	// `Terminal.inspect` Help.
	atPrintingCall = false,
): Array<common.Conformance> {
	let { scope } = enrichment

	if (!generics.some((generic) => generic.constraint != null)) {
		return []
	}

	let conformances: Array<common.Conformance> = []
	let unbound = generics
		.filter((generic) => !bindings.has(generic.name))
		.map((generic) => generic.name)

	for (let generic of generics) {
		if (generic.constraint == null) {
			continue
		}

		// A bound's Type Arguments may name a sibling, as in
		// `<Target, Source is Convertible<Target>>`, which this call bound.
		let constraint = substituteProtocolIdentity(
			generic.constraint,
			(type) => applyGenericBindings(type, bindings),
		)
		let bound = bindings.get(generic.name)

		// An unbound Type Parameter, a binding naming one, or an Error was
		// reported already. The validator reports a Function refused as a value.
		if (
			bound === undefined ||
			isReportedValue(bound) ||
			unbound.some(
				(name) =>
					typeMentionsGeneric(bound, name) ||
					protocolMentionsGeneric(constraint, name),
			)
		) {
			continue
		}

		// Read as it stands: a pin naming a sibling Type Parameter is settled
		// in `settlePins`, while the names are still fresh. Here every binding
		// is in the caller's names.
		let binding = bound

		// A Type Parameter bound to an unbounded Type Parameter gets a report
		// of its own.
		if (binding.kind === "GenericUse") {
			// As in `solveConformance`, a bound answers for the Protocols it
			// extends.
			if (
				binding.constraint !== undefined &&
				protocolGrants(binding.constraint, constraint, scope)
			) {
				conformances.push({
					genericName: generic.name,
					protocolName: constraint,
					source: {
						kind: "parameter",
						name: conformanceParameterName(binding.name),
					},
				})
			} else if (binding.refusedBound !== true) {
				// The name the source wrote, without the fresh suffix of one
				// invocation (`displayGenericName`). The Scope lookup and the
				// Quick Fix both need it.
				let shown = displayGenericName(binding.name)
				let carried = binding.constraint ?? null
				// Of a composed bound, only the parts the carried one lacks.
				let asked = unansweredBound(constraint, carried, scope)
				// The callee's Module resolved the bound, so the caller needs
				// no name for it.
				let askedSpelling = protocolSpelling(asked, scope)
				let wanted = describeProtocol(asked, scope)
				// Where no name here binds the Protocol, the fix writes an
				// import too.
				let importing =
					askedSpelling === null ? protocolImport(asked, scope) : null
				let imported =
					importing !== null && importing.taken === null
						? importing.exportedAs
						: null
				let written = askedSpelling ?? imported
				let bound = typeParameterBoundReport(
					shown,
					asked,
					scope,
					carried,
					imported,
				)

				enrichment.diagnostics.reportError(
					`Type Parameter '${shown}' does not conform to '${wanted}'`,
					position,
					{
						code: "unsatisfied-bound",
						labels: [
							primary(
								position,
								// A Parameter with another bound is not
								// unbounded.
								carried === null
									? "bound here to an unbounded Type Parameter"
									: `bound here to a Type Parameter bounded by '${describeProtocol(carried, scope)}'`,
							),
						],
						notes: [
							...(carried === null
								? [
										`'${shown}' carries no '${wanted}' bound of its own, so it can not satisfy one.`,
									]
								: []),
							...homonymNotes(asked, scope, "bound"),
							...bound.notes,
						],
						helps:
							askedSpelling !== null
								? bound.helps
								: importing === null || bound.helps.length === 0
									? []
									: importing.taken !== null
										? [
												declaredInHelp(
													importing.name,
													importing,
													true,
													`bound '${shown}' by that name`,
												),
											]
										: [
												...bound.helps,
												declaredInHelp(
													importing.name,
													importing,
												),
											],
						// Where the Quick Fix writes the bound, decided by the
						// report's `bounded`. None where the text withholds the
						// edit, or the Protocol can not be named here.
						...(bound.bounded === "none" || written === null
							? {}
							: {
									data: {
										kind:
											bound.bounded === "declaration"
												? ("required-protocol" as const)
												: ("method-bound" as const),
										protocol: written,
										parameter: shown,
										...(importing === null
											? {}
											: {
													import: {
														name: written,
														modulePath:
															importing.modulePath,
													},
												}),
									},
								}),
					},
				)
			}

			continue
		}

		let result = solveConformance(
			binding,
			constraint,
			enrichment,
			position,
			generic.witnessFrom,
		)

		if (result.ok) {
			conformances.push({
				genericName: generic.name,
				protocolName: constraint,
				source: result.source,
			})

			continue
		}

		// An empty chain was reported already.
		if (result.chain.length === 0) {
			continue
		}

		if (result.mismatchedFix !== undefined) {
			reportMismatchedFix(
				binding,
				constraint,
				result.mismatchedFix,
				enrichment,
				position,
			)

			continue
		}

		// The culprit is the chain's last link, `Problem` in a
		// `Result<String, Problem>`, or else the binding itself. Of a composed
		// bound, only the part that failed is named.
		let asked = result.part ?? constraint
		let culprit = result.culprit?.type ?? binding
		let culpritProtocol = result.culprit?.protocolName ?? asked
		let missing = missingConformance(
			culprit,
			culpritProtocol,
			enrichment,
			position,
			result.chain.length === 1 ? "bound" : "condition",
		)
		let wanted = describeProtocol(asked, scope)
		let message = `${describeType(binding)} does not conform to '${wanted}'`

		// One link is `unsatisfied-bound`. More are a failed `where`, reported
		// as `unsatisfied-conformance-condition` with the chain as Notes.
		if (result.chain.length === 1) {
			enrichment.diagnostics.reportError(message, position, {
				code: "unsatisfied-bound",
				labels: [
					primary(
						position,
						`this binds a Type Parameter bound to '${wanted}'`,
					),
				],
				notes: [
					`No Namespace in scope makes ${describeType(binding)} conform to '${wanted}'.`,
					...missing.notes,
				],
				helps: [
					...printingEscapeHelps(
						asked,
						atPrintingCall && missing.describesWork !== true,
					),
					...missing.helps,
				],
				...(missing.data === undefined ? {} : { data: missing.data }),
			})
		} else {
			let own = result.helps

			enrichment.diagnostics.reportError(message, position, {
				code: "unsatisfied-conformance-condition",
				labels: [
					primary(
						position,
						`this binds a Type Parameter bound to '${wanted}'`,
					),
				],
				notes: [
					...withoutRepeatedHead(result.chain, message),
					...(own === undefined ? missing.notes : []),
				],
				helps: [
					...printingEscapeHelps(
						asked,
						atPrintingCall &&
							(own !== undefined ||
								missing.describesWork !== true),
					),
					...(own ?? missing.helps),
				],
				...(own !== undefined || missing.data === undefined
					? {}
					: { data: missing.data }),
			})
		}
	}

	return conformances
}

// The parts of a bound that a carried bound does not grant, as one bound.
function unansweredBound(
	wanted: string,
	carried: string | null,
	scope: enricher.Scope,
): string {
	let parts = composedParts(wanted)

	if (parts === null || carried === null) {
		return wanted
	}

	let missing = parts.filter((part) => !protocolGrants(carried, part, scope))

	return missing.length === 1 ? missing[0]! : composedIdentity(missing)
}

// An unknown Protocol name. The Helps name the Modules declaring it, then the
// near miss; the language server offers the import.

export function reportUnknownProtocol(
	identifier: parser.IdentifierNode,
	enrichment: Enrichment,
): void {
	let { scope } = enrichment

	let name = identifier.content

	enrichment.diagnostics.reportError(
		`Protocol '${name}' is not declared`,
		identifier.position,
		{
			code: "unknown-protocol",
			labels: [primary(identifier.position, "no such Protocol")],
			helps: [
				...protocolDeclarationsOf(scope, name).map((declaration) =>
					declaredInHelp(
						name,
						declaration,
						moduleBindsName(scope, declaration.exportedAs ?? name),
						"write that name here",
					),
				),
				...suggestionHelps(name, scope, "protocols"),
			],
			...suggestionData(suggestionInScope(name, scope, "protocols")),
		},
	)
}

// The import that would name a Protocol this file binds no name for, with
// `taken` set where its published name is bound here. Null where none can.

export function protocolImport(
	identity: string,
	scope: enricher.Scope,
): {
	name: string
	modulePath: string
	declares: true
	exportedAs: string | null
	taken: "protocol" | "other" | null
} | null {
	let separator = identity.lastIndexOf("#")
	let name = displayProtocolName(identity)

	if (separator === -1 || identity.slice(separator + 1) !== name) {
		return null
	}

	let modulePath = identity.slice(0, separator)
	let declaration = protocolDeclarationsOf(scope, name).find(
		(candidate) =>
			candidate.declares && candidate.modulePath === modulePath,
	)

	return declaration === undefined
		? null
		: {
				name,
				modulePath,
				declares: true,
				exportedAs: declaration.exportedAs,
				taken: protocolNameTaken(
					identity,
					scope,
					declaration.exportedAs ?? name,
				),
			}
}

// The Help naming a Protocol's declaring Module. `writing` says where the
// imported name goes, where no other Help says so.
function declaredInHelp(
	protocolName: string,
	{ modulePath, declares, exportedAs }: enricher.ProtocolDeclaration,
	taken: boolean = false,
	writing: string | null = null,
): string {
	let fileName = modulePath.slice(modulePath.lastIndexOf("/") + 1)
	let imported = exportedAs ?? protocolName
	let importing = taken
		? `import it under a name of its own, '${imported} as …'${writing === null ? "" : `, and ${writing}`}, since this file binds '${imported}' already`
		: imported === protocolName
			? "import it here"
			: `import '${imported}' ${writing === null ? "here" : `and ${writing}`}`

	return !declares
		? `'${protocolName}' is exported by ${fileName} — ${importing}.`
		: exportedAs === null
			? `'${protocolName}' is declared in ${fileName}, which does not export it — export it there and ${importing}.`
			: imported === protocolName
				? `'${protocolName}' is declared in ${fileName} — ${importing}.`
				: `'${protocolName}' is declared in ${fileName}, which exports it as '${imported}' — ${importing}.`
}

// A conformance clause that holds: its Protocol, `where` conditions and the
// Method map, so the enricher can weave the bounds into the fulfilling
// Methods.

export type CheckedConformance = {
	// Identities, as the conditions' Protocols are.
	protocolName: string
	conditions: Array<{ generic: string; protocol: string }>
	methodMap: Record<string, string>
}

// Why a `where` condition can not be assumed, or null. Both conformance
// checks share it, so the bounds woven into the Methods agree between the
// hoist and the reporting pass.
type WhereConditionRejection =
	| { kind: "unknown-generic" }
	| { kind: "unwitnessable" }
function whereConditionRejection(
	condition: parser.WhereConditionNode,
	targetType: common.Type,
	declaredGenerics: ReadonlySet<string>,
): WhereConditionRejection | null {
	if (!declaredGenerics.has(condition.generic.content)) {
		return { kind: "unknown-generic" }
	}

	// A condition is proven by unifying the target with the receiver, so a
	// Type Parameter the target never mentions has no witness.
	if (!typeMentionsGeneric(targetType, condition.generic.content)) {
		return { kind: "unwitnessable" }
	}

	return null
}

// A condition naming no Type Parameter of the Namespace, or one its target
// never mentions.
function reportWhereConditionRejection(
	rejection: WhereConditionRejection,
	condition: parser.WhereConditionNode,
	clause: parser.ConformanceClauseNode,
	node: parser.NamespaceDefinitionStatementNode,
	diagnostics: Diagnostics,
): void {
	if (rejection.kind === "unknown-generic") {
		reportUnknownWhereGeneric(condition, clause, node, diagnostics)

		return
	}

	diagnostics.reportError(
		`'${condition.generic.content}' does not appear in this Namespace's target Type`,
		condition.generic.position,
		{
			code: "unwitnessable-where-condition",
			labels: [
				primary(
					condition.generic.position,
					"not part of the target Type",
				),
			],
			notes: [
				"A condition is proven by the target Type at each use site — a Type Parameter the target never mentions has nothing to prove it with.",
			],
			helps: [
				`Mention '${condition.generic.content}' in the target Type, or drop the condition.`,
			],
		},
	)
}

// The Protocol each Type Parameter a clause's `where` conditions name is
// assumed to conform to. Conditions on one Type Parameter compose, as
// `where Item is Printable, Item is Equatable` does. A bound's Type Arguments
// may name the Namespace's Type Parameters.
function whereAssumptions(
	node: parser.NamespaceDefinitionStatementNode,
	clause: parser.ConformanceClauseNode,
	targetType: common.Type,
	declaredGenerics: ReadonlySet<string>,
	enrichment: Enrichment,
	reporting: Reporting,
): Map<string, string> {
	let accepted = clause.conditions.filter((condition) => {
		let rejection = whereConditionRejection(
			condition,
			targetType,
			declaredGenerics,
		)

		if (rejection !== null && reporting === "report") {
			reportWhereConditionRejection(
				rejection,
				condition,
				clause,
				node,
				enrichment.diagnostics,
			)
		}

		return rejection === null
	})
	let argumentScope = scopeWithGenerics(node.generics, enrichment)
	let assumptions = new Map<string, string>()

	for (let [name, bounds] of whereBoundsByGeneric(accepted)) {
		let bound = resolveWrittenBounds(
			bounds,
			enrichment.within(argumentScope),
			reporting,
		)

		if (bound !== null && bound !== refusedBound) {
			assumptions.set(name, bound)
		}
	}

	return assumptions
}

// The Protocol that wrote a body of the name for one of a Namespace's
// clauses, where one did. Asked of a requirement no body answered.
function clauseBodyWriter(
	node: parser.NamespaceDefinitionStatementNode,
	methodName: string,
	enrichment: Enrichment,
): string | null {
	for (let clause of node.conformsTo) {
		let protocol = resolveClauseProtocol(node, clause, enrichment)
		let writer =
			protocol === null
				? null
				: providedMethodProtocol(protocol, methodName)

		if (writer !== null) {
			return writer
		}
	}

	return null
}

// The first requirement whose Method, written as declared, would not answer
// for another clause's Protocol, whose body it replaces. Then the conformance
// moves to a Namespace of its own.
function clauseRefusingRequirement(
	node: parser.NamespaceDefinitionStatementNode,
	solving: common.ProtocolType,
	owed: ReadonlyArray<string>,
	target: common.Type,
	enrichment: Enrichment,
): { methodName: string; protocol: string } | null {
	for (let methodName of owed) {
		for (let clause of node.conformsTo) {
			let protocol = resolveClauseProtocol(node, clause, enrichment)

			if (
				protocol !== null &&
				providedMethodProtocol(protocol, methodName) !== null &&
				!writtenRequirementFulfils(
					methodName,
					solving.methods[methodName],
					protocol.methods[methodName],
					target,
				)
			) {
				return { methodName, protocol: protocol.identity }
			}
		}
	}

	return null
}

// `conformanceProvidersIn` over the Protocols a Namespace's clauses name
// where they are written, leaving out any that names none.
function clauseProvidersIn(
	node: parser.NamespaceDefinitionStatementNode,
	solving: common.ProtocolType,
	target: common.Type,
	enrichment: Enrichment,
): (methodName: string) => string | null {
	return conformanceProvidersIn(
		node.conformsTo.flatMap((clause) => {
			let protocol = resolveClauseProtocol(node, clause, enrichment)

			return protocol === null ? [] : [protocol.identity]
		}),
		solving,
		target,
		enrichment.scope,
	)
}

// A value bounded by a Protocol can be handed to a bound on one it extends,
// which reads its witness. So a Namespace conforming to both answers each
// provided name of the extended one with one body.
function reportSplitProvidedBodies(
	node: parser.NamespaceDefinitionStatementNode,
	namespaceType: common.NamespaceType,
	enrichment: Enrichment,
): void {
	let { scope } = enrichment

	let target = namespaceType.targetType
	let identities = namespaceType.conformsTo ?? []

	if (target === null) {
		return
	}

	let candidate: ConformanceCandidate = {
		name: namespaceType.name,
		shownName: namespaceType.name,
		type: namespaceType,
		declaredTarget: {
			targetType: target,
			generics: namespaceType.generics,
		},
		conditions: [],
		conditionBindings: new Map(),
	}
	let answers = new Map<string, Record<string, string> | null>()
	let bodiesOf = (identity: string): Record<string, string> => {
		if (!answers.has(identity)) {
			let { result } = bodyProtocolCheck(
				protocolOf(identity, scope),
				candidate,
				target,
				scope,
			)

			answers.set(
				identity,
				result.kind === "conforms" ? result.providedMethods : null,
			)
		}

		return answers.get(identity) ?? {}
	}

	for (let extending of identities) {
		for (let extended of identities) {
			if (
				extending === extended ||
				!protocolGrants(extending, extended, scope)
			) {
				continue
			}

			for (let [methodName, ancestorBody] of Object.entries(
				bodiesOf(extended),
			)) {
				let body = bodiesOf(extending)[methodName]

				if (body === undefined || body === ancestorBody) {
					continue
				}

				let echo = restatementEcho(namespaceType, [methodName], scope)

				if (echo.silent || echo.notes.length > 0) {
					continue
				}

				let clauses = node.conformsTo.flatMap((written) => {
					let protocol = resolveWrittenProtocol(
						written.protocol,
						scope,
					)

					return protocol === null
						? []
						: [{ position: written.protocol.position, protocol }]
				})
				let clause = clauses.find(({ protocol }) =>
					protocolGrants(protocol.identity, extending, scope),
				)
				let position = clause?.position ?? node.name.position
				let spelled = describeProtocol(extending, scope)
				let ancestor = describeProtocol(extended, scope)
				let entry = protocolOf(extending, scope).methods[methodName]!
				// The clauses whose Protocols declare the name otherwise. They
				// move to a Namespace of their own.
				let refusing = clauses
					.filter(({ protocol }) =>
						[
							protocol.identity,
							...(protocol.conformsTo ?? []),
						].some((identity) => {
							let declared = protocolOf(identity, scope).methods[
								methodName
							]

							return (
								declared !== undefined &&
								!writtenRequirementFulfils(
									methodName,
									entry,
									declared,
									target,
								)
							)
						}),
					)
					.map(({ protocol }) =>
						describeProtocol(protocol.identity, scope),
					)

				enrichment.diagnostics.reportError(
					`Namespace '${namespaceType.name}' does not conform to '${describeProtocol(clause?.protocol.identity ?? extending, scope)}'`,
					position,
					{
						code: "nonconforming-namespace",
						labels: [
							primary(
								position,
								`Method '${methodName}' runs one body for '${spelled}' and another for '${ancestor}'`,
							),
						],
						notes: [
							`'${methodName}' runs the body '${describeProtocol(body, scope)}' provides for '${spelled}', and the body '${describeProtocol(ancestorBody, scope)}' provides for '${ancestor}'.`,
							`A value bounded by '${spelled}' can be handed to a bound on '${ancestor}', and a bound runs one body.`,
							...refusing.map(
								(protocol) =>
									`'${spelled}' and '${protocol}' declare '${methodName}' apart, so a '${methodName}' written as '${spelled}' declares it refuses the 'is ${protocol}' here.`,
							),
						],
						helps: [
							refusing.length === 0
								? `Write '${methodName}' in '${namespaceType.name}' as '${spelled}' declares it, so one Method answers both.`
								: `Declare ${refusing.map((protocol) => `'is ${protocol}'`).join(" and ")} on ${refusing.length === 1 ? "a Namespace of its own" : "Namespaces of their own"}, and write '${methodName}' in '${namespaceType.name}' as '${spelled}' declares it.`,
						],
					},
				)

				return
			}
		}
	}
}

// What `checkProtocolConformance` would find, silently and without derives,
// for the hoist: a Diagnostic there keeps the Namespace out of Scope. A
// derived clause names no Method, so it carries no bound.

export function silentCheckedConformances(
	node: parser.NamespaceDefinitionStatementNode,
	namespaceType: common.NamespaceType,
	enrichment: Enrichment,
	// The Protocols still to hoist. A clause naming one throws
	// `NotHoistedYet` rather than drop its bounds.
	pendingProtocols: ReadonlySet<string>,
): Array<CheckedConformance> {
	let { scope } = enrichment

	let checked: Array<CheckedConformance> = []
	let declaredGenerics = new Set(
		node.generics.map((generic) => generic.name.content),
	)
	for (let clause of node.conformsTo) {
		for (let identifier of [
			clause.protocol,
			...clause.conditions.map((condition) => condition.bound.protocol),
		]) {
			if (
				resolveWrittenProtocol(identifier, scope) === null &&
				pendingProtocols.has(identifier.content)
			) {
				throw new NotHoistedYet(
					`Protocol '${identifier.content}' has not been hoisted yet — deferring Namespace '${node.name.content}'`,
				)
			}
		}
	}

	for (let clause of node.conformsTo) {
		let protocol = resolveClauseProtocol(node, clause, enrichment)

		if (protocol === null || namespaceType.targetType === null) {
			continue
		}

		let assumptions = whereAssumptions(
			node,
			clause,
			namespaceType.targetType,
			declaredGenerics,
			enrichment,
			"silent",
		)

		assumeRefusedBounds(namespaceType.generics, assumptions)

		let conditions = conditionsOf(assumptions)
		let result = computeConformanceMethodMap(
			protocol,
			namespaceType,
			namespaceType.targetType,
			{
				assumptions,
				grants: conformanceGrantsIn(scope),
				// A Method this clause's Protocol requires may be provided by
				// another clause's, and then nothing is owed.
				providerOf: clauseProvidersIn(
					node,
					protocol,
					namespaceType.targetType,
					enrichment,
				),
			},
		)

		if (result.kind === "conforms") {
			checked.push({
				protocolName: protocol.identity,
				conditions,
				methodMap: result.methodMap,
			})
		}
	}

	return checked
}

// The reporting check, never run by the hoist, which reads
// `silentCheckedConformances` so a Namespace with a broken clause still
// hoists. It checks the Namespace Type with its bounds already woven in.

export function checkProtocolConformance(
	node: parser.NamespaceDefinitionStatementNode,
	namespaceType: common.NamespaceType,
	enrichment: Enrichment,
): Array<CheckedConformance> {
	let { scope } = enrichment

	let checked: Array<CheckedConformance> = []
	let declaredGenerics = new Set(
		node.generics.map((generic) => generic.name.content),
	)
	for (let clause of node.conformsTo) {
		let identifier = clause.protocol
		let protocol = resolveClauseProtocol(node, clause, enrichment, "report")

		if (protocol === null) {
			continue
		}

		if (namespaceType.targetType === null) {
			enrichment.diagnostics.reportError(
				"Only a Namespace with a target Type can conform to a Protocol",
				identifier.position,
				{
					code: "conformance-needs-target-type",
					labels: [
						primary(
							identifier.position,
							"this Namespace has no 'for …'",
						),
					],
					notes: [
						"A conformance says what a Type can do, so there has to be a Type.",
					],
					// The edit is the head, with a Type only the reader knows.
					helps: [
						`Give this Namespace a target Type: 'namespace ${namespaceType.name} for … is ${identifier.content}'.`,
					],
				},
			)

			continue
		}

		let assumptions = whereAssumptions(
			node,
			clause,
			namespaceType.targetType,
			declaredGenerics,
			enrichment,
			"report",
		)

		assumeRefusedBounds(namespaceType.generics, assumptions)

		let conditions = conditionsOf(assumptions)
		// As in `silentCheckedConformances`.
		let providers = clauseProvidersIn(
			node,
			protocol,
			namespaceType.targetType,
			enrichment,
		)
		let result = computeConformanceMethodMap(
			protocol,
			namespaceType,
			namespaceType.targetType,
			{
				assumptions,
				grants: conformanceGrantsIn(scope),
				providerOf: providers,
			},
		)

		// `namespace Colour for Colour is Equatable { }` writes no `is`, and
		// the Choice derives it, by the rule the use site applies.
		if (
			result.kind !== "conforms" &&
			derivedConformanceSource(
				namespaceType.targetType,
				protocol.identity,
				namespaceType,
				enrichment,
				identifier.position,
			) !== null
		) {
			checked.push({
				protocolName: protocol.identity,
				conditions,
				methodMap: {},
			})

			continue
		}

		let echo =
			result.kind === "missing" || result.kind === "mismatched"
				? restatementEcho(namespaceType, [result.methodName], scope)
				: { silent: false, notes: [] }

		if (echo.silent) {
			continue
		}

		let spelled = describeProtocol(protocol.identity, scope)

		if (result.kind === "needs-condition") {
			// A condition this clause has for the same Type Parameter already.
			// A second one composes with it.
			let existing = assumptions.get(result.genericName)
			let needed = `${result.genericName} is ${describeProtocol(result.protocolName, scope)}`

			enrichment.diagnostics.reportError(
				`Namespace '${namespaceType.name}' does not conform to '${spelled}'`,
				identifier.position,
				{
					code: "nonconforming-namespace",
					labels: [
						primary(
							identifier.position,
							`Method '${result.methodName}' needs '${result.genericName} is ${describeProtocol(result.protocolName, scope)}'`,
						),
					],
					helps: [
						existing === undefined ||
						existing === result.protocolName
							? `Add 'where ${needed}' to this conformance.`
							: `Add '${needed}' to this conformance's 'where', beside '${result.genericName} is ${describeProtocol(existing, scope)}'.`,
					],
				},
			)
		} else if (result.kind === "missing") {
			let unfulfilling = clauseBodyWriter(
				node,
				result.methodName,
				enrichment,
			)
			let owed = missingRequirements(protocol, namespaceType, providers)
			let refusing = clauseRefusingRequirement(
				node,
				protocol,
				owed,
				namespaceType.targetType,
				enrichment,
			)
			let declared = (methodNames: Array<string>): string =>
				`${methodNames.map((methodName) => `'${methodName}'`).join(", ")} as '${spelled}' declares ${methodNames.length === 1 ? "it" : "them"}`

			enrichment.diagnostics.reportError(
				`Namespace '${namespaceType.name}' does not conform to '${spelled}'`,
				identifier.position,
				{
					code: "nonconforming-namespace",
					labels: [
						primary(
							identifier.position,
							`Method '${result.methodName}' is missing`,
						),
					],
					notes: [
						...(unfulfilling === null
							? []
							: [
									`'${describeProtocol(unfulfilling, scope)}' provides a '${result.methodName}' whose signature does not fulfil the one '${spelled}' declares.`,
								]),
						...(refusing === null
							? []
							: [
									`'${spelled}' and '${describeProtocol(refusing.protocol, scope)}' declare '${refusing.methodName}' apart, so a '${refusing.methodName}' written as '${spelled}' declares it refuses the 'is ${describeProtocol(refusing.protocol, scope)}' here.`,
								]),
						...echo.notes,
					],
					// Every requirement owed, named for a reader without the fix.
					helps: [
						refusing === null
							? `Write ${declared(owed)}, or drop the 'is ${spelled}'.`
							: `Declare 'is ${spelled}' on a Namespace of its own that writes ${declared(
									Object.keys(protocol.methods).filter(
										(methodName) =>
											providedMethodProtocol(
												protocol,
												methodName,
											) === null,
									),
								)}, or drop the 'is ${spelled}'.`,
					],
					// The fix writes stubs for every requirement owed. A
					// mismatched signature or a missing `where` gets none.
					...(refusing === null
						? {
								data: {
									kind: "missing-requirements",
									protocol: spelled,
									methods: owed,
								},
							}
						: {}),
				},
			)
		} else if (result.kind === "mismatched") {
			enrichment.diagnostics.reportError(
				`Namespace '${namespaceType.name}' does not conform to '${spelled}'`,
				identifier.position,
				{
					code: "nonconforming-namespace",
					labels: [
						primary(
							identifier.position,
							`Method '${result.methodName}' does not match the Protocol's signature`,
						),
					],
					notes: echo.notes,
					// A Method to correct, so no stub is offered.
					helps: [
						`Write '${result.methodName}' with the signature '${spelled}' declares for it.`,
					],
				},
			)
		} else {
			checked.push({
				protocolName: protocol.identity,
				conditions,
				methodMap: result.methodMap,
			})
		}
	}

	reportSplitProvidedBodies(node, namespaceType, enrichment)
	reportUndeclaredDerivedConformance(node, namespaceType, enrichment)

	return checked
}

// The Protocols a Choice answers without a declaration. `Printable` derives
// only where declared, so it is not one.
const undeclaredDerivedProtocolNames: ReadonlyArray<string> = [
	"Equatable",
	enumerableProtocolName,
]
// Refuses a Namespace over a Choice that writes a derived Protocol's Method
// without declaring it, since a bounded call would still reach the derive.
// It asks the derive itself, silently, so the two agree.
function reportUndeclaredDerivedConformance(
	node: parser.NamespaceDefinitionStatementNode,
	namespaceType: common.NamespaceType,
	enrichment: Enrichment,
): void {
	let { scope } = enrichment

	let targetType = namespaceType.targetType

	if (targetType === null) {
		return
	}

	let declared = new Set(
		node.conformsTo.map(
			(clause) =>
				resolveClauseProtocol(node, clause, enrichment)?.identity,
		),
	)

	for (let protocolName of undeclaredDerivedProtocolNames) {
		if (declared.has(protocolName)) {
			continue
		}

		let protocol = knownProtocol(protocolName, scope)

		if (protocol === null) {
			continue
		}

		let spelling = protocolSpelling(protocolName, scope)
		let spelled = spelling ?? displayProtocolName(protocolName)

		// Only requirements count. A written `isNot` stands beside the
		// provided `Equatable::isNot` rather than replacing it.
		let written = Object.keys(protocol.methods).filter(
			(methodName) =>
				providedMethodProtocol(protocol, methodName) === null &&
				Object.hasOwn(node.methods, methodName),
		)

		if (written.length === 0) {
			continue
		}

		if (
			derivedConformanceSource(
				targetType,
				protocolName,
				null,
				enrichment.trial(),
				node.name.position,
			) === null
		) {
			continue
		}

		let first = node.methods[written[0]]!

		enrichment.diagnostics.reportError(
			`Namespace '${namespaceType.name}' writes '${written[0]}' without declaring 'is ${spelled}'`,
			first.name.position,
			{
				code: "undeclared-conformance",
				labels: [
					primary(
						first.name.position,
						`${describeType(targetType)} derives '${spelled}' unless this Namespace declares it`,
					),
				],
				notes: [
					`A call naming this Namespace answers what is written here; a call through an '${spelled}' bound answers the derived one.`,
					...(written.length > 1
						? [
								`This Namespace writes ${written
									.map((name) => `'${name}'`)
									.join(" and ")}.`,
							]
						: []),
				],
				helps: [
					`Declare the conformance: 'is ${spelled}' on this Namespace.`,
				],
				// No Parameter: the fix writes into the Namespace's head.
				...(spelling === null
					? {}
					: {
							data: {
								kind: "required-protocol" as const,
								protocol: spelling,
								parameter: null,
							},
						}),
			},
		)
	}
}

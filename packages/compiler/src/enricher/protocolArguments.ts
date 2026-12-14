import type { common, enricher, parser } from "@essence-lang/interfaces"

import { primary, reportError } from "../diagnostics/index"
import { appliedIdentity, applicationOf } from "../helpers/appliedProtocols"
import {
	applyProtocolType,
	countOf,
	typeApplicationHelp,
} from "../helpers/describe"
import { spellWrittenBound, spellWrittenType } from "../helpers/spellWritten"
import { reportUnknownProtocol } from "./conformanceChecks"
import {
	knownProtocol,
	referencedTypeNames,
	reportReservedTypeName,
	resolveType,
	resolveWrittenProtocol,
	scopeWithGenerics,
} from "./resolvers"
import { childScope, protocolRegistryOf } from "./scope"

// A Protocol's Type Parameters, as in `protocol Convertible<Target>`, and the
// Type Arguments a conformance or a bound fills them with. See "Protocol
// parameters" in packages/compiler/src/enricher/DEVELOPMENT.md.

// The Protocol a Namespace's clause names, applied to its Type Arguments,
// which may name the Namespace's Type Parameters.
export function resolveClauseProtocol(
	node: parser.NamespaceDefinitionStatementNode,
	clause: parser.ConformanceClauseNode,
	scope: enricher.Scope,
	reporting = false,
): common.ProtocolType | null {
	let argumentScope =
		clause.arguments.length === 0
			? scope
			: scopeWithGenerics(node.generics, scope)

	return resolveAppliedProtocol(clause, argumentScope, reporting)
}

// The names a written conformance or bound mentions: its Protocol's, and those
// its Type Arguments write.
export function writtenProtocolNames(
	written: parser.BoundNode | parser.ConformanceClauseNode,
): Array<parser.IdentifierNode> {
	return [
		written.protocol,
		...written.arguments.flatMap(referencedTypeNames),
		...(written.nodeType === "Bound" ? written.fixes : []).flatMap((fix) =>
			referencedTypeNames(fix.type),
		),
	]
}

// The Scope a Protocol's signatures and extensions are read in, where each
// Type Parameter names itself. A bound or a default is refused, since no call
// infers a Protocol's Type Parameters.
export function protocolParameterScope(
	node: parser.ProtocolDeclarationStatementNode,
	scope: enricher.Scope,
	reporting: boolean,
): { generics: Array<string>; scope: enricher.Scope } {
	let generics = node.generics.map((generic) => generic.name.content)

	if (reporting) {
		for (let generic of node.generics) {
			if (generic.name.content === "Self") {
				reportReservedTypeName(generic.name.position)
			}

			let refused = generic.bounds[0] ?? generic.defaultType

			if (refused !== null) {
				reportUnsupportedParameter(node, generic, refused.position)
			}
		}
	}

	if (generics.length === 0) {
		return { generics, scope }
	}

	return {
		generics,
		scope: childScope(scope, { types: parameterUses(generics) }),
	}
}

// Each Type Parameter of a Protocol as the GenericUse its signatures read.
export function parameterUses(
	generics: Array<string> | undefined,
): Record<string, common.GenericUse> {
	return Object.fromEntries(
		(generics ?? []).map((name) => [name, { type: "GenericUse", name }]),
	)
}

function reportUnsupportedParameter(
	node: parser.ProtocolDeclarationStatementNode,
	generic: parser.GenericDeclarationNode,
	position: common.Position,
): void {
	let name = generic.name.content
	let what = generic.bounds.length > 0 ? "a bound" : "a default"

	reportError(`A Protocol's Type Parameter can not carry ${what}`, position, {
		code: "unsupported-protocol-parameter",
		labels: [primary(position, `${what} is not supported here`)],
		notes: [
			`Each conformance to '${node.name.content}' writes its own Type Argument for '${name}', so nothing is left for ${what} to say.`,
		],
		helps: [`Write '${name}' on its own.`],
	})
}

// The Protocol a written conformance or bound names, applied to its Type
// Arguments. Null where it names no Protocol or its Arguments do not fit, and
// only a caller that reports passes `reporting`.
export function resolveAppliedProtocol(
	written: parser.BoundNode | parser.ConformanceClauseNode,
	scope: enricher.Scope,
	reporting: boolean,
): common.ProtocolType | null {
	let base = resolveWrittenProtocol(written.protocol, scope)

	if (base === null) {
		if (reporting) {
			reportUnknownProtocol(written.protocol, scope)
		}

		return null
	}

	let expected = base.generics?.length ?? 0

	if (written.arguments.length !== expected) {
		if (reporting) {
			reportArgumentCount(written, base, expected)
		}

		return null
	}

	// An unknown fix is reported and left out, so the bound still holds.
	let writtenFixes = (
		written.nodeType === "Bound" ? written.fixes : []
	).filter((fix) => {
		let known = base.associatedTypes?.[fix.name.content] !== undefined

		if (!known && reporting) {
			reportUnknownFix(fix, base)
		}

		return known
	})

	if (expected === 0 && writtenFixes.length === 0) {
		return base
	}

	let typeArguments = written.arguments.map((argument) =>
		resolveType(argument, scope),
	)
	let fixes: Record<string, common.Type> = {}

	for (let fix of writtenFixes) {
		fixes[fix.name.content] = resolveType(fix.type, scope)
	}

	let bare = [
		...written.arguments,
		...writtenFixes.map((fix) => fix.type),
	].filter((_argument, index) =>
		isBareContainer(
			index < typeArguments.length
				? typeArguments[index]!
				: fixes[
						writtenFixes[index - typeArguments.length]!.name.content
					]!,
		),
	)

	if (bare.length > 0) {
		if (reporting) {
			bare.forEach(reportBareContainer)
		}

		return null
	}

	return appliedProtocol(base, typeArguments, scope, fixes)
}

function isBareContainer(type: common.Type): boolean {
	return type.type === "GenericList" || type.type === "GenericDictionary"
}

// `Handler<List>`: a bare container holds anything, so two conformances to
// it could not be told apart from what they hold.
function reportBareContainer(written: parser.TypeDeclarationNode): void {
	let name = spellWrittenType(written)
	let count = name === "Dictionary" ? 2 : 1

	reportError(
		`Type '${name}' was given the wrong number of Type Arguments`,
		written.position,
		{
			code: "wrong-type-argument-count",
			labels: [
				primary(
					written.position,
					`${countOf(0, "Type Argument")} given`,
				),
			],
			notes: [
				`'${name}' takes ${countOf(count, "Type Parameter")} when it is a Protocol's Type Argument.`,
			],
			helps: [typeApplicationHelp(name, count)],
		},
	)
}

// `Container<Thing = Integer>` where `Container` declares no `Thing`.
function reportUnknownFix(
	fix: parser.AssociatedTypeDefinitionNode,
	base: common.ProtocolType,
): void {
	let declared = Object.keys(base.associatedTypes ?? {})
	let member = fix.name.content

	reportError(
		`'${base.name}' declares no associated Type '${member}'`,
		fix.name.position,
		{
			code: "unknown-associated-type",
			labels: [primary(fix.name.position, "no such associated Type")],
			helps: [
				declared.length === 0
					? `Write '${base.name}' without '${member} = …'.`
					: `Fix one '${base.name}' declares: ${declared.map((name) => `'${name}'`).join(", ")}.`,
			],
		},
	)
}

function reportArgumentCount(
	written: parser.BoundNode | parser.ConformanceClauseNode,
	base: common.ProtocolType,
	expected: number,
): void {
	let position =
		written.arguments.length === 0
			? written.protocol.position
			: {
					start: written.arguments[0]!.position.start,
					end: written.arguments.at(-1)!.position.end,
				}
	let parameters = base.generics ?? []
	let takes =
		expected === 0
			? `'${base.name}' takes no Type Arguments`
			: `'${base.name}' takes ${expected} Type Argument${expected === 1 ? "" : "s"}, for ${parameters.map((name) => `'${name}'`).join(" and ")}`

	reportError(
		`'${spellWrittenBound(written)}' was given the wrong number of Type Arguments`,
		position,
		{
			code: "wrong-protocol-argument-count",
			labels: [
				primary(
					position,
					`${written.arguments.length} Type Argument${written.arguments.length === 1 ? "" : "s"} written here`,
				),
			],
			notes: [`${takes}.`],
			helps: [
				expected === 0
					? `Write '${base.name}' on its own.`
					: `Write '${base.name}<${parameters.join(", ")}>' with a Type in place of each name.`,
			],
		},
	)
}

// `base` applied to `typeArguments`, kept in the registry under its own
// identity. Null where an Argument has no identity key.
export function appliedProtocol(
	base: common.ProtocolType,
	typeArguments: Array<common.Type>,
	scope: enricher.Scope,
	fixes: Record<string, common.Type> = {},
): common.ProtocolType | null {
	let identity = appliedIdentity(base.identity, typeArguments, fixes)

	if (identity === null) {
		return null
	}

	if (identity === base.identity) {
		return base
	}

	let registry = protocolRegistryOf(scope)
	let kept = registry?.get(identity)

	if (kept !== undefined) {
		return kept
	}

	let applied = applyProtocolType(base, typeArguments, identity, fixes)

	registry?.set(identity, applied)

	return applied
}

// The applied Protocol an identity names, built from its base where nothing
// built it yet. Null for any other identity.
export function knownAppliedProtocol(
	identity: string,
	scope: enricher.Scope,
): common.ProtocolType | null {
	let application = applicationOf(identity)

	if (application === null) {
		return null
	}

	let base = knownProtocol(application.base, scope)

	return base === null
		? null
		: appliedProtocol(
				base,
				application.typeArguments,
				scope,
				application.fixes,
			)
}

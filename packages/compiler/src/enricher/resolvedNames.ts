import type { common, enricher, parser } from "@essence-lang/interfaces"

import { collectDiagnostics } from "../diagnostics/index"
import {
	derivedPrintableNamespaceName,
	printableProtocolName,
} from "../helpers/conformance"
import { declaredCasesOf } from "../types/walks"
import type { ResolvedMethodInvocation } from "./invocations"
import {
	findTypeInScope,
	namespacesDeclaringMethod,
	resolveMethodLookupNamespacesForReceiverType,
} from "./resolvers"
import { noteConformedName, noteResolvedName } from "./scope"
import { grantedMethodNames } from "./travellingNamespaces"

// Records the names a `::` call resolved through, which it never writes, for
// the linker's unused-import check. See "Unused imports" in
// packages/compiler/src/modules/DEVELOPMENT.md.
export function noteCallNamespaces(
	node: parser.MethodInvocationNode,
	resolved: ResolvedMethodInvocation,
	baseType: common.Type,
	scope: enricher.Scope,
): void {
	if (resolved.failed === true) {
		noteRefusedCallNamespaces(node, baseType, scope)

		return
	}

	// A Method a conformance requires or provides travels with it, so its
	// call is only a conformance use of the Namespace.
	let { name, type } = resolved.namespace
	let granted =
		type.providedBy !== undefined ||
		grantedMethodNames(type, scope).has(node.member.content)

	if (granted) {
		noteConformedName(scope, name)
	}

	noteNamespace(scope, granted ? undefined : name, type.providedBy)

	for (let branch of resolved.dispatch ?? []) {
		noteNamespace(scope, branch.namespaceName, branch.providedBy)
	}

	// The derive answers only where a Namespace declared the Choice
	// `is Printable`, and the call names neither.
	if (resolved.namespace.name === derivedPrintableNamespaceName) {
		notePrintingNamespaces(baseType, scope)
	}
}

// A Namespace that answered a member the code did not write it for. A
// provided Method needs its Protocol in Scope too, though only the conforming
// Namespace is written.
export function noteNamespace(
	scope: enricher.Scope,
	name: string | undefined,
	providedBy: string | undefined,
): void {
	if (name !== undefined) {
		noteResolvedName(scope, name)
	}

	if (providedBy === undefined) {
		return
	}

	for (
		let current: enricher.Scope | null = scope;
		current !== null;
		current = current.parent
	) {
		for (let [protocolName, protocol] of Object.entries(
			current.protocols,
		)) {
			if (protocol.identity === providedBy) {
				noteResolvedName(scope, protocolName)
			}
		}
	}
}

// Every Namespace in Scope declaring one of the receiver's Choices
// `is Printable`.
function notePrintingNamespaces(
	baseType: common.Type,
	scope: enricher.Scope,
): void {
	let printed = new Set(
		declaredCasesOf(baseType).map((member) => member.choice),
	)

	for (
		let current: enricher.Scope | null = scope;
		current !== null;
		current = current.parent
	) {
		for (let [name, value] of Object.entries(current.members)) {
			if (
				value.kind === "Namespace" &&
				value.targetType !== null &&
				value.conformsTo?.includes(printableProtocolName) === true &&
				declaredCasesOf(value.targetType).some((member) =>
					printed.has(member.choice),
				)
			) {
				noteConformedName(scope, name)
			}
		}
	}
}

// A `::` call that resolved to no Method still reached the Namespaces that
// declare it.
function noteRefusedCallNamespaces(
	node: parser.MethodInvocationNode,
	baseType: common.Type,
	scope: enricher.Scope,
): void {
	let { result } = collectDiagnostics(() =>
		namespacesDeclaringMethod(
			node.member.content,
			resolveMethodLookupNamespacesForReceiverType(
				baseType,
				node.namespaceSpecifier,
				scope,
			),
			baseType,
			scope,
			node.position,
			node.namespaceSpecifier,
		),
	)

	for (let name of result.keys()) {
		noteResolvedName(scope, name)
	}
}

// A Type named where the Program wrote it, looked up raw. The use is
// recorded for the linker's unused-import check, which a lookup on the
// compiler's own behalf must not touch.
export function resolveWrittenTypeName(
	name: string,
	scope: enricher.Scope,
): common.Type | null {
	let type = findTypeInScope(name, scope)

	if (type !== null) {
		noteResolvedName(scope, name)
	}

	return type
}

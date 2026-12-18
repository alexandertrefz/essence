import type { common, enricher, parser } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import { protocolSelfBindings } from "../helpers/conformance"
import { describeType } from "../helpers/describe"
import { overloadName } from "../helpers/names"
import type { Admission, Conforms } from "../types/existentialAdmission"
import { applyGenericBindings } from "../types/substitution"
import { genericNamesMentioned } from "../types/walks"
import { Widening } from "../types/widening"
import { refusedBound, resolveWrittenBounds } from "./bounds"
import { solveConformance } from "./conformanceSolving"
import type { Enrichment } from "./enrichment"
import { resolveAppliedProtocol } from "./protocolArguments"
import { protocolOf } from "./resolvers"

// `any P`: a value of any Type that conforms to `P`, held in a box with its
// witness. See "Existentials" in DEVELOPMENT.md.

// Why a Protocol can not be boxed, or null where it can.
type Refusal =
	| { kind: "argument"; method: string }
	| { kind: "static"; method: string }
	| { kind: "answer"; method: string; answer: common.Type }
	| { kind: "associated"; member: string }

// Each Protocol of a composed box, `any Printable, is Shape`, must box on its
// own. Together they make one composed Protocol, as several bounds do.
export function resolveExistentialTypeDeclarationType(
	node: parser.ExistentialTypeDeclarationNode,
	enrichment: Enrichment,
): common.Type {
	let constraint = resolveWrittenBounds(node.protocols, enrichment, "report")

	if (constraint === null || constraint === refusedBound) {
		return { kind: "Error" }
	}

	let refused = false

	for (let bound of node.protocols) {
		let protocol = resolveAppliedProtocol(bound, enrichment, "silent")
		let refusal = protocol === null ? null : existentialRefusal(protocol)

		if (protocol !== null && refusal !== null) {
			reportUnboxable(
				node,
				bound,
				protocol,
				refusal,
				enrichment.diagnostics,
			)
			refused = true
		}
	}

	return refused
		? { kind: "Error" }
		: {
				kind: "Existential",
				constraint,
				grants: [
					constraint,
					...(protocolOf(constraint, enrichment.scope).conformsTo ??
						[]),
				],
			}
}

// A box hides its value's Type. So no Method may take a `Self`, none may be
// static, and every associated Type must be fixed. An answer of `Self` goes
// back in the box, which only a bare `Self` can.
export function existentialRefusal(
	protocol: common.ProtocolType,
): Refusal | null {
	let unfixed = unfixedAssociatedType(protocol)

	if (unfixed !== undefined) {
		return { kind: "associated", member: unfixed }
	}

	return methodRefusal(protocol)
}

// Why a Protocol's Methods can not be called through a box, or null.
function methodRefusal(protocol: common.ProtocolType): Refusal | null {
	for (let [method, type] of Object.entries(protocol.methods)) {
		if (
			type.kind === "StaticMethod" ||
			type.kind === "OverloadedStaticMethod"
		) {
			return { kind: "static", method }
		}

		let signatures =
			type.kind === "OverloadedMethod" ? type.overloads : [type]

		// The first Parameter is the receiver, which the box opens.
		for (let signature of signatures) {
			if (
				signature.parameterTypes
					.slice(1)
					.some((parameter) => mentionsSelf(parameter.type))
			) {
				return { kind: "argument", method }
			}

			if (
				mentionsSelf(signature.returnType) &&
				!isSelf(signature.returnType)
			) {
				return { kind: "answer", method, answer: signature.returnType }
			}
		}
	}

	return null
}

function unfixedAssociatedType(
	protocol: common.ProtocolType,
): string | undefined {
	return Object.keys(protocol.associatedTypes ?? {}).find(
		(member) => protocol.fixedAssociatedTypes?.[member] === undefined,
	)
}

// An associated Type such as `Self.Item` is no `Self`. A fixed one is already
// read as its Type, and an unfixed one is refused on its own.
function mentionsSelf(type: common.Type): boolean {
	return genericNamesMentioned(type).has("Self")
}

function isSelf(type: common.Type): boolean {
	return type.kind === "GenericUse" && type.name === "Self"
}

function reportUnboxable(
	node: parser.ExistentialTypeDeclarationNode,
	bound: parser.BoundNode,
	protocol: common.ProtocolType,
	refusal: Refusal,
	diagnostics: Diagnostics,
): void {
	let name = bound.protocol.content
	let bounded = `Take a Type Parameter bounded by '${name}' instead, as in '<T is ${name}>'.`
	let { label, note, help } = (() => {
		switch (refusal.kind) {
			case "argument":
				return {
					label: `'${refusal.method}' takes a 'Self'`,
					note: "A box hides its value's Type, so no call through it can tell which values a 'Self' Parameter takes.",
					help: bounded,
				}
			case "static":
				return {
					label: `'${refusal.method}' is static`,
					note: "A box holds a value, and no Type to call a static Method on.",
					help: bounded,
				}
			case "answer":
				return {
					label: `'${refusal.method}' answers ${describeType(refusal.answer)}`,
					note: "An answer of 'Self' goes back in the box. A 'Self' inside another value has no box to go back in.",
					help: bounded,
				}
			case "associated":
				return {
					label: `'${refusal.member}' is not fixed`,
					note: `A box's Methods need every associated Type, and '${protocol.name}' leaves '${refusal.member}' to each conformance.`,
					help: `Fix it, as in 'any ${name}<${refusal.member} = …>', with the Type you mean in place of '…'.`,
				}
		}
	})()

	diagnostics.reportError(
		`'${name}' can not be boxed as 'any ${name}'`,
		node.position,
		{
			code: "unboxable-protocol",
			labels: [primary(bound.position, label)],
			notes: [note],
			helps: [help],
		},
	)
}

// What `protocol-as-type` suggests. A Protocol in a Type position usually
// meant a Type Parameter bounded by it, or a box where the Protocol boxes.
export function protocolAsTypeRemedy(
	name: string,
	protocol: common.ProtocolType,
): { notes: Array<string>; helps: Array<string> } {
	let bounded = `Write a Type Parameter bounded by it — '<T is ${name}>' — and name 'T' here.`
	let unfixed = unfixedAssociatedType(protocol)

	if (methodRefusal(protocol) !== null) {
		return {
			notes: [
				`A Protocol is only usable as a Generic bound ('<T is ${name}>') or in a conformance clause ('is ${name}'). '${name}' can not be boxed as 'any ${name}'.`,
			],
			helps: [bounded],
		}
	}

	return {
		notes: [
			`A Protocol names no Type of its own. 'any ${name}' holds a value of any Type that is '${name}'.`,
		],
		helps: [
			unfixed === undefined
				? `Write 'any ${name}' for a value of any Type that is '${name}'.`
				: `Write 'any ${name}<${unfixed} = …>' for a value of any Type that is '${name}', with the Type you mean in place of '…'.`,
			bounded,
		],
	}
}

// The pseudo Namespace an `any P` receiver's Methods are reached through. It
// holds the Protocol's whole surface, with `Self` read as the box itself.
export function existentialNamespaceFor(
	type: common.ExistentialType,
	scope: enricher.Scope,
): common.NamespaceType {
	let protocol = protocolOf(type.constraint, scope)
	let bindings = protocolSelfBindings(
		type,
		protocol,
		protocol.fixedAssociatedTypes ?? {},
	)
	let methods: Record<string, common.MethodType> = {}

	for (let [name, method] of Object.entries(protocol.methods)) {
		methods[name] = applyGenericBindings(
			method,
			bindings,
		) as common.MethodType
	}

	return {
		kind: "Namespace",
		name: describeType(type),
		targetType: type,
		generics: [],
		properties: {},
		methods,
		existential: { rewraps: rewrappedMethods(protocol) },
	}
}

// An `any P` receiver resolves through its Protocol, read off the box, and
// through the Namespaces covering it, as `for any P` does. A specifier names
// one of those alone.
export function withBoxNamespace(
	receiver: common.Type,
	named: Map<string, common.NamespaceType> | null,
	covering: Map<string, common.NamespaceType>,
	scope: enricher.Scope,
): Map<string, common.NamespaceType> {
	if (receiver.kind !== "Existential" || (named !== null && named.size > 0)) {
		return covering
	}

	let box = existentialNamespaceFor(receiver, scope)

	return new Map([[box.name, box], ...covering])
}

// The witness an `any P` passes where a Type bounded by a Protocol `P` grants
// is wanted. Each of that Protocol's Methods opens the box.
export function existentialSource(
	protocolName: string,
	scope: enricher.Scope,
): common.ConformanceSource {
	let protocol = protocolOf(protocolName, scope)

	return {
		kind: "existential",
		methods: witnessEntries(protocol).map((entry) => entry.key),
		rewraps: rewrappedMethods(protocol),
	}
}

// Whether a Type conforms to a Protocol in this Scope, asked silently. An
// admission is handed it, so an `any P` admits a conforming value. See
// "Existentials" in DEVELOPMENT.md.
function conformsIn(enrichment: Enrichment): Conforms {
	return (type, protocol) =>
		solveConformance(type, protocol, enrichment.trial(), nowhere).ok
}

// How a position in this Scope admits a value: under the Enrichment's own
// widening, or the one given.
export function admissionIn(
	enrichment: Enrichment,
	widening: Widening = enrichment.widening,
): Admission {
	return { widening, conforms: conformsIn(enrichment) }
}

const nowhere: common.Position = {
	start: { line: 0, column: 0 },
	end: { line: 0, column: 0 },
}

// A value admitted at an `any P`, put in a box with its own Type's witness.
// A value whose conformance no longer solves is left for the validator.
// The witness a value of this Type is boxed with at an `any P`, or null where
// it does not conform.
export function boxWitness(
	type: common.Type,
	existential: common.ExistentialType,
	enrichment: Enrichment,
	position: common.Position,
): common.Conformance | null {
	let solved = solveConformance(
		type,
		existential.constraint,
		enrichment.trial(),
		position,
	)

	return solved.ok
		? {
				genericName: "Self",
				protocolName: existential.constraint,
				source: solved.source,
			}
		: null
}

export function boxedValue(
	value: common.typed.ExpressionNode,
	existential: common.ExistentialType,
	enrichment: Enrichment,
	// Where a whole List or Dictionary is admitted: the levels down to its
	// parts, their Type, and the Type the whole is admitted at.
	parts?: {
		each: Array<common.typed.BoxedStep>
		itemType: common.Type
		type: common.Type
	},
): common.typed.ExpressionNode {
	let conformance = boxWitness(
		parts?.itemType ?? value.type,
		existential,
		enrichment,
		value.position,
	)

	if (conformance === null) {
		return value
	}

	return {
		nodeType: "ExistentialValue",
		value,
		conformance,
		...(parts === undefined ? {} : { each: parts.each }),
		position: value.position,
		type: parts?.type ?? existential,
	}
}

// The witness entries of a Protocol's Methods, one per Overload, each with
// whether it answers `Self`. A call through a box names one of them.
function witnessEntries(
	protocol: common.ProtocolType,
): Array<{ key: string; rewraps: boolean }> {
	return Object.entries(protocol.methods)
		.flatMap(([name, method]) =>
			method.kind === "OverloadedMethod"
				? method.overloads.map((signature, index) => ({
						key: overloadName(name, index),
						rewraps: isSelf(signature.returnType),
					}))
				: method.kind === "SimpleMethod"
					? [{ key: name, rewraps: isSelf(method.returnType) }]
					: [],
		)
		.sort((left, right) => left.key.localeCompare(right.key))
}

// The witness entries that answer `Self`.
function rewrappedMethods(protocol: common.ProtocolType): Array<string> {
	return witnessEntries(protocol)
		.filter((entry) => entry.rewraps)
		.map((entry) => entry.key)
}

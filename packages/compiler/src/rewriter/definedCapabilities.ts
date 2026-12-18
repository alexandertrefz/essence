import type { common } from "@essence-lang/interfaces"
import type { KindName } from "@essence-lang/runtime/boundary/core"
import type { Descriptor } from "@essence-lang/runtime/boundary/descriptor"
import type * as estree from "estree"

import { describe } from "../embed/describe"
import {
	importNamespaceSpecifier,
	internalImport,
	memberKey,
	memberRead,
} from "./rewrite"
import { renderIdentity, type Rewriting } from "./rewriting"

// What a Module's head holds where the program meets JavaScript inside the
// bundle: a capability it defines, and the functions it imports. Both read
// the runtime module `boundary/local.ts`. See "JavaScript imports" in
// packages/compiler/src/enricher/DEVELOPMENT.md.

// The runtime module these calls read, under the alias `$local`.
export const LOCAL_BOUNDARY_ALIAS = "$local"

// The Descriptors a Module's head hands the boundary, each capability's and
// each imported function's.
function boundaryDescriptors(
	program: common.typedSimple.Program,
	rewriting: Rewriting,
): Array<Descriptor> {
	return [
		...Object.values(program.definedCapabilities ?? {}),
		...(program.javascriptImports ?? []).flatMap((group) =>
			group.entries.map((entry) => entry.type),
		),
	].map((type) =>
		describe(type, {
			entryPath: "",
			identity: (text) => renderIdentity(text, rewriting),
		}),
	)
}

// `import * as $door_list from "…/boundary/doors/list"`, one per kind the
// Module's Types name, then `$local.carry($door_list.door, …)`. A bundle
// carries only those kinds' rules. See "Kinds in a bundle" in
// packages/runtime/src/boundary/DEVELOPMENT.md.
export function boundaryDoorDeclarations(
	program: common.typedSimple.Program,
	rewriting: Rewriting,
): Array<estree.ModuleDeclaration | estree.Statement> {
	let kinds = new Set<KindName>()

	for (let descriptor of boundaryDescriptors(program, rewriting)) {
		collectKinds(descriptor, kinds)
	}

	if (kinds.size === 0) {
		return []
	}

	let names = [...kinds].sort()

	return [
		...names.map((kind) =>
			internalImport(
				[importNamespaceSpecifier(doorName(kind))],
				`boundary/doors/${kind}`,
				rewriting,
			),
		),
		{
			type: "ExpressionStatement",
			expression: {
				type: "CallExpression",
				optional: false,
				callee: memberRead(
					{ type: "Identifier", name: LOCAL_BOUNDARY_ALIAS },
					"carry",
				),
				arguments: names.map((kind) =>
					memberRead(
						{ type: "Identifier", name: doorName(kind) },
						"door",
					),
				),
			},
		} satisfies estree.ExpressionStatement,
	]
}

function doorName(kind: KindName): string {
	return `$door_${kind}`
}

// Every kind a Descriptor reaches. A lone `Optional` Case is spelled by
// absence, which the Optional kind reads.
function collectKinds(descriptor: Descriptor, kinds: Set<KindName>): void {
	switch (descriptor.kind) {
		case "list":
		case "optional":
			kinds.add(descriptor.kind)
			collectKinds(descriptor.of, kinds)

			return
		case "future":
		case "started":
			kinds.add("future")
			collectKinds(descriptor.of, kinds)

			return
		case "dictionary":
			kinds.add("dictionary")
			collectKinds(descriptor.key, kinds)
			collectKinds(descriptor.value, kinds)

			return
		case "rational":
			kinds.add("rational")

			return
		case "union":
			kinds.add("union")

			for (let arm of descriptor.arms) {
				collectKinds(arm, kinds)
			}

			return
		case "case":
			kinds.add("case")

			if (descriptor.optional) {
				kinds.add("optional")
			}

			for (let member of Object.values(descriptor.payload)) {
				collectKinds(member.of, kinds)
			}

			return
		case "record":
			for (let member of Object.values(descriptor.members)) {
				collectKinds(member.of, kinds)
			}

			return
		case "function":
			for (let parameter of descriptor.parameters) {
				collectKinds(parameter.of, kinds)
			}

			collectKinds(descriptor.returns, kinds)

			return
		// A `back` stands inside the body already walked.
		case "recursive":
			collectKinds(descriptor.body, kinds)

			return
		default:
			return
	}
}

// `$local.defineCapability("storage", { … })`: the Descriptor the bundle
// builds the host's object against.
export function definedCapabilityDeclarations(
	program: common.typedSimple.Program,
	rewriting: Rewriting,
): Array<estree.Statement> {
	return Object.entries(program.definedCapabilities ?? {}).map(
		([name, type]) => ({
			type: "ExpressionStatement",
			expression: {
				type: "CallExpression",
				optional: false,
				callee: memberRead(
					{ type: "Identifier", name: LOCAL_BOUNDARY_ALIAS },
					"defineCapability",
				),
				arguments: [
					{ type: "Literal", value: name },
					// Spelled as the emitted Modules spell identities, so a
					// distinct Record the host builds is the program's own.
					jsonExpression(
						describe(type, {
							entryPath: "",
							identity: (text) => renderIdentity(text, rewriting),
						}),
					),
				],
			},
		}),
	)
}

// `import { slugify as $javascript_slugify$export } from "/…/slug.js"`, then
// `const $javascript_slugify = $local.importJavaScript(…)`, which checks each
// value crossing as a callback's are.
export function javascriptImportDeclarations(
	program: common.typedSimple.Program,
	rewriting: Rewriting,
): Array<estree.ModuleDeclaration | estree.Statement> {
	return (program.javascriptImports ?? []).flatMap((group) => [
		{
			type: "ImportDeclaration",
			attributes: [],
			specifiers: group.entries.map(
				(entry): estree.ImportSpecifier => ({
					type: "ImportSpecifier",
					imported: { type: "Identifier", name: entry.name },
					local: {
						type: "Identifier",
						name: exportName(entry.binding),
					},
				}),
			),
			source: { type: "Literal", value: group.source },
		} satisfies estree.ImportDeclaration,
		...group.entries.map(
			(entry): estree.VariableDeclaration => ({
				type: "VariableDeclaration",
				kind: "const",
				declarations: [
					{
						type: "VariableDeclarator",
						id: { type: "Identifier", name: entry.binding },
						init: {
							type: "CallExpression",
							optional: false,
							callee: memberRead(
								{
									type: "Identifier",
									name: LOCAL_BOUNDARY_ALIAS,
								},
								"importJavaScript",
							),
							arguments: [
								{
									type: "Identifier",
									name: exportName(entry.binding),
								},
								jsonExpression(
									describe(entry.type, {
										entryPath: "",
										identity: (text) =>
											renderIdentity(text, rewriting),
									}),
								),
								{ type: "Literal", value: entry.name },
							],
						},
					},
				],
			}),
		),
	])
}

function exportName(binding: string): string {
	return `${binding}$export`
}

// A Descriptor is JSON all the way down.
function jsonExpression(value: unknown): estree.Expression {
	if (Array.isArray(value)) {
		return { type: "ArrayExpression", elements: value.map(jsonExpression) }
	}

	if (typeof value === "object" && value !== null) {
		return {
			type: "ObjectExpression",
			properties: Object.entries(value).map(([key, member]) => ({
				type: "Property",
				kind: "init",
				method: false,
				shorthand: false,
				computed: false,
				key: memberKey(key),
				value: jsonExpression(member),
			})),
		}
	}

	return {
		type: "Literal",
		value: value as string | number | boolean | null,
	}
}

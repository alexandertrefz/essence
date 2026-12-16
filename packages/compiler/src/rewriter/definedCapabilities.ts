import type { common } from "@essence-lang/interfaces"
import type * as estree from "estree"

import { describe } from "../embed/describe"
import { memberKey, memberRead, renderIdentity, unmapped } from "./rewrite"

// What a Module's head holds where the program meets JavaScript inside the
// bundle: a capability it defines, and the functions it imports. Both read
// the runtime module `boundary/local.ts`. See "JavaScript imports" in
// packages/compiler/src/enricher/DEVELOPMENT.md.

// The runtime module these calls read, under the alias `$local`.
export const LOCAL_BOUNDARY_ALIAS = "$local"

// `$local.defineCapability("storage", { … })`: the Descriptor the bundle
// builds the host's object against.
export function definedCapabilityDeclarations(
	program: common.typedSimple.Program,
): Array<estree.Statement> {
	return Object.entries(program.definedCapabilities ?? {}).map(
		([name, type]) =>
			unmapped(() => ({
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
								identity: renderIdentity,
							}),
						),
					],
				},
			})),
	)
}

// `import { slugify as $javascript_slugify$export } from "/…/slug.js"`, then
// `const $javascript_slugify = $local.importJavaScript(…)`, which checks each
// value crossing as a callback's are.
export function javascriptImportDeclarations(
	program: common.typedSimple.Program,
): Array<estree.ModuleDeclaration | estree.Statement> {
	return (program.javascriptImports ?? []).flatMap((group) =>
		unmapped(() => [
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
											identity: renderIdentity,
										}),
									),
									{ type: "Literal", value: entry.name },
								],
							},
						},
					],
				}),
			),
		]),
	)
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

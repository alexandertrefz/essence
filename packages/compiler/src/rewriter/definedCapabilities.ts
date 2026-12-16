import type { common } from "@essence-lang/interfaces"
import type * as estree from "estree"

import { describe } from "../embed/describe"
import { memberKey, memberRead, renderIdentity, unmapped } from "./rewrite"

// `$local.defineCapability("storage", { … })` at the head of a Module that
// defines a capability: the Descriptor the bundle builds the host's object
// against. See "Capabilities" in packages/compiler/src/enricher/DEVELOPMENT.md.

// The runtime module these calls read, under the alias `$local`.
export const LOCAL_BOUNDARY_ALIAS = "$local"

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

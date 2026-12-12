import type { common, parser } from "@essence-lang/interfaces"

// The keys a test run and its stores name a test by. The simplifier stamps
// them on each test it lowers. The editor spells them again for its lenses.

// A test's name as written, which its identity is keyed on. The rendered
// name differs per run, as a table row's does. An interpolated Identifier
// keeps its name, and any other interpolation reduces to `{}`.
export function nameTemplate(
	node: parser.StringValueNode | parser.InterpolatedStringValueNode,
): string {
	if (node.nodeType === "StringValue") {
		return node.value
	}

	return node.segments
		.map((segment) =>
			segment.kind === "text"
				? segment.value
				: segment.expression.nodeType === "Identifier"
					? `{${segment.expression.content}}`
					: "{}",
		)
		.join("")
}

// One string standing for a whole identity. `/` separates the steps and is
// escaped inside them, so two identities never spell the same key.
export function testIdentityKey(
	identity: common.typed.TestIdentity,
	row: number | null = null,
): string {
	return identityKey([
		identity.modulePath ?? "",
		...identitySteps(identity, row),
	])
}

// The same key without the Module step, for stores kept beside the source,
// such as a benchmark baseline. A moved Module then keeps its keys. A table
// row's key ends with its row, so the rows do not overwrite one entry.
export function relativeIdentityKey(
	identity: common.typed.TestIdentity,
	row: number | null = null,
): string {
	return identityKey(identitySteps(identity, row))
}

function identitySteps(
	identity: common.typed.TestIdentity,
	row: number | null,
): Array<string> {
	return [
		...identity.suitePath,
		identity.name,
		...(row === null ? [] : [String(row)]),
	]
}

function identityKey(steps: Array<string>): string {
	return steps
		.map((step) => step.replaceAll("\\", "\\\\").replaceAll("/", "\\/"))
		.join("/")
}

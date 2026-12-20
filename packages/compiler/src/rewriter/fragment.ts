import type { common } from "@essence-lang/interfaces"
import type * as estree from "estree"

import { collectingConstantPool, constantPoolBand } from "./constantPool"
import { type EmitTarget, moduleSpelling, spelledFrom } from "./emitTarget"
import { walkEstree } from "./estreeWalk"
import { generateProgram } from "./generate"
import type { Prelude } from "./prelude"
import {
	essenceMemberBands,
	preludeRoots,
	reachableEssenceMethods,
} from "./preludeReach"
import { graphProvidedMethods } from "./providedMethods"
import {
	allRuntimeNames,
	type ModuleInput,
	rewriteImplementationSection,
} from "./rewrite"
import { type Rewriting, rewritingFor } from "./rewriting"

// The JavaScript of a few Statements that run in a bundle emitted earlier. See
// "Debuggable bundles" in DEVELOPMENT.md.

export type RewrittenFragment = {
	// What the Statements need of the standard library, which the bundle may not
	// hold. It reads the runtime off a variable called `RUNTIME_PARAMETER`.
	setup: string
	// The Statements themselves. A name of the Program stays free in them.
	statements: string
	// Whether they wait for a Future, which a paused program can not.
	awaits: boolean
}

export const RUNTIME_PARAMETER = "$runtime"

// The rewriting the Modules had for their target, so a Case and a provided Method
// are called what they are called there.
export function fragmentRewriting(
	modules: Array<ModuleInput>,
	entryPath: string,
	prelude: Prelude,
	target: EmitTarget,
): Rewriting {
	let directory = spelledFrom(entryPath, target)

	return rewritingFor({
		spellings: new Map(
			modules.map(({ filePath }) => [
				filePath,
				moduleSpelling(directory, filePath),
			]),
		),
		target,
		providedMembers: graphProvidedMethods(modules, prelude.namespaces)
			.providedMembers,
		prelude,
	})
}

export function rewriteFragment(
	program: common.typedSimple.Program,
	// The names of the Namespaces declared around it, one of which may shadow a
	// Namespace of the standard library.
	namespaces: Iterable<string>,
	rewriting: Rewriting,
): RewrittenFragment {
	let { namespaces: prelude, freeFunctions } = rewriting.emission.prelude
	let { value, pool } = collectingConstantPool(
		(rewriting) => ({
			statements: rewriteImplementationSection(
				program.implementation,
				rewriting,
			),
			members: reachableEssenceMethods(
				prelude,
				preludeRoots(prelude, freeFunctions, [program]),
				rewriting,
				freeFunctions,
			),
		}),
		{ ...rewriting, namespaceScopes: [new Set(namespaces)] },
	)
	let bands = essenceMemberBands(value.members)
	let textOf = (body: estree.Program["body"]) =>
		generateProgram({ type: "Program", sourceType: "module", body })

	return {
		setup: `const { ${[...allRuntimeNames()].join(", ")} } = ${RUNTIME_PARAMETER}
${textOf([...bands.functions, ...constantPoolBand(pool), ...bands.values])}`,
		statements: textOf(value.statements),
		awaits: waits(value.statements),
	}
}

// A Function literal may wait in its own body, which runs later.
function waits(statements: Array<unknown>): boolean {
	return walkEstree(statements, (node) => {
		if (
			node["type"] === "FunctionExpression" ||
			node["type"] === "FunctionDeclaration" ||
			node["type"] === "ArrowFunctionExpression"
		) {
			return "skip"
		}

		return node["type"] === "AwaitExpression" ? "stop" : undefined
	})
}

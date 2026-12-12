import type { common } from "@essence-lang/interfaces"

import {
	defaultOptimiserOptions,
	type OptimiserOptions,
} from "../optimiser/index"
import { rewriteProgram } from "../rewriter/index"
import { stdlibPrelude } from "./prelude"

// A lone Program's JavaScript, with the standard library's prelude optimised
// under the options the Program was. The short form specs and tools ask for;
// `embed/emit.ts` builds the prelude for a graph itself.
export function rewrite(
	program: common.typedSimple.Program,
	options: OptimiserOptions = defaultOptimiserOptions,
): string {
	return rewriteProgram(program, stdlibPrelude(options))
}

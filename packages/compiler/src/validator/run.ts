import type { common, enricher } from "@essence-lang/interfaces"

import { Diagnostics } from "../diagnostics/index"
import {
	declaredSpelling,
	programSpelling,
	type Spelling,
} from "../helpers/describe"
import {
	collectDeclarationOrder,
	type DeclarationOrder,
} from "./declarationOrder"
import { importedRefusedValues, type RefusedValues } from "./refusedValues"
import type { ValidateOptions } from "./validate"

// What one validation keeps while it walks a Program. `validate` starts a
// fresh one, so nothing carries over from the Program before.
export type ValidationRun = {
	// Where the validation's Diagnostics land.
	diagnostics: Diagnostics
	// The Protocol-bounded Type Parameters of every enclosing Function,
	// innermost last. A closure reaches an enclosing hidden conformance
	// Parameter, so a witness resolves against the whole stack. See "Compiler
	// invariant rails" in DEVELOPMENT.md.
	witnessScopes: Array<Set<string>>
	// The bounds of every enclosing Function Definition's Type Parameters as
	// its source spells them, innermost last, for a Help that writes one. A
	// provided Method's `Self` holds an identity and shows its name.
	writtenBounds: Array<Map<string, string>>
	// Whether each enclosing body may write `complete`, innermost last, or why
	// it may not. See "Completing bodies" in DEVELOPMENT.md.
	waitingBodies: Array<true | enricher.CompletionBarrier | "plain-body">
	// Where each top-level Namespace is declared. A Namespace is emitted as a
	// `class`, so a use that runs before its Declaration fails. See "Use before
	// declaration" in DEVELOPMENT.md.
	declarationOrder: DeclarationOrder
	// The index of the top-level Statement being validated, or null inside a
	// Function body, which runs when called. A static Property's initialiser
	// keeps its index, since it runs with its Namespace's Declaration.
	executingTopLevelIndex: number | null
	// The static Property initialiser being validated: its Namespace's name and
	// the Properties not yet bound where it runs, itself included. Null
	// elsewhere, including in a Function literal inside it.
	initialisingProperty: {
		namespaceName: string
		unbound: Map<string, common.Position>
	} | null
	// The values holding a Function refused as a value, by name. See "Holes"
	// in DEVELOPMENT.md.
	refusedValues: RefusedValues
	// The lines the parser abandoned text on. See "After a parse recovery" in
	// DEVELOPMENT.md.
	abandonedLines: ReadonlySet<number>
	// The lines of the abandoned runs that could have opened a body. See
	// `parser.Recovery.headLines`.
	abandonedHeadLines: ReadonlySet<number>
	// The line the last top-level Statement other than a `<-` ended on. See
	// "Top-level returns" in DEVELOPMENT.md.
	topLevelStatementFloor: number
	// Whether an earlier stage reported an Error about this Program, which
	// stands the invariant rails down. See "Compiler invariant rails" in
	// DEVELOPMENT.md.
	alreadyReported: boolean
	// How a report writes a declared name for this Program's reader. The bound
	// one answers null for a name nothing here binds.
	readerSpelling: Spelling
	boundSpelling: Spelling
}

export function freshRun(
	program: common.typed.Program | null,
	options: ValidateOptions,
): ValidationRun {
	return {
		diagnostics: new Diagnostics(),
		witnessScopes: [],
		writtenBounds: [],
		waitingBodies: [],
		declarationOrder: collectDeclarationOrder(program),
		executingTopLevelIndex: null,
		initialisingProperty: null,
		refusedValues: importedRefusedValues(program?.imports ?? null),
		abandonedLines: new Set(options.recovery?.lines ?? []),
		abandonedHeadLines: new Set(options.recovery?.headLines ?? []),
		topLevelStatementFloor: 0,
		alreadyReported: options.reported === true,
		readerSpelling:
			program === null ? declaredSpelling : programSpelling(program),
		boundSpelling:
			program === null
				? declaredSpelling
				: programSpelling(program, true),
	}
}

import type { common, enricher, parser } from "@essence-lang/interfaces"

import { primary, secondary } from "../diagnostics/index"
import { describeType } from "../helpers/describe"
import { eraseRefinements } from "../helpers/eraseRefinements"
import { synthesizedName } from "../helpers/names"
import { fitsWritten } from "../helpers/predicateEval"
import { undeclaredMembers } from "../helpers/undeclaredMembers"
import { typeContainsError } from "../types/walks"
import { declareVariableInScope, enrichExpression } from "./enrichers"
import { type Enrichment } from "./enrichment"
import { admissionIn } from "./existentials"
import { declarePatternBindings } from "./patternBindings"
import { listItemTypeOf, resolveType } from "./resolvers"
import { reportRowTypeMismatch } from "./tests"

// A table test, `test "…" with [rows] (row: T) { … }`: its rows, each checked
// against the row Parameter, and the Helps that spell the Parameter.

// The one Parameter a table test should have, spelled from the rows the reader
// wrote. The first row's Type, with refinements erased, is the row Type. A
// Record row also shows the Pattern that takes it apart.
function oneRowParameterHelp(rows: Array<common.typed.ExpressionNode>): string {
	let first = rows[0]
	let rowType =
		first === undefined || typeContainsError(first.type)
			? null
			: eraseRefinements(first.type)

	if (rowType === null) {
		return "Write one Parameter: '(row: <Type>)', filling '<Type>' in with the Type one row has — or take the row apart where it is bound, '({ … }: <Type>)', where a row is a Record."
	}

	let spelled = describeType(rowType)

	if (rowType.kind !== "Record") {
		return `Write one Parameter: '(row: ${spelled})'.`
	}

	return `Write one Parameter: '(row: ${spelled})', or take the row apart where it is bound: '({ ${Object.keys(
		rowType.members,
	).join(", ")} }: ${spelled})'.`
}

// The Parameter list as the reader wrote it, for the Help that asks for the
// rows. A schematic `<Type>` where the Parameter has no written Type.
function rowParameterSpelling(
	node: parser.TestTableNode,
	declaredType: common.Type | null,
): string {
	let parameter = node.parameters[0]
	let name =
		parameter?.internalName?.nodeType === "Identifier"
			? parameter.internalName.content
			: "row"

	return declaredType === null || typeContainsError(declaredType)
		? `(${name}: <Type>)`
		: `(${name}: ${describeType(declaredType)})`
}

// `across [ … ] (row: Row)`: the rows a table test runs for and the name the
// body reads a row under. The rows must be written, since each is a test
// numbered at compile time. A Pattern Parameter's Constants stand on the table,
// since the test's name reads them too.

export function enrichTestTable(
	node: parser.TestTableNode,
	enrichment: Enrichment,
	bodyScope: enricher.Scope,
	// Whether the test is skipped. An empty table is reported unless `skipped
	// "…"` already says why.
	skipped: boolean = false,
	// Whether the test's name reads a row, so the row mismatch Help can say a
	// widened row Type must stay Printable.
	nameReadsTheRow: boolean = false,
): common.typed.TestTableNode {
	let parameter = node.parameters[0]

	// Null where the Parameter list is refused, which silences the row check. A
	// table naming two Parameters has no row Type.
	let declaredType =
		node.parameters.length !== 1 ||
		parameter?.type === undefined ||
		parameter.type === null
			? null
			: resolveType(parameter.type, enrichment)
	let rows = enrichTableRows(
		node.value,
		declaredType,
		enrichment,
		skipped,
		nameReadsTheRow,
		rowParameterSpelling(node, declaredType),
	)

	// Reported after the rows are read, because the Help spells the row's Type
	// from them.
	if (node.parameters.length !== 1) {
		enrichment.diagnostics.reportError(
			node.parameters.length === 0
				? "A table test has to name its row"
				: "A table test takes one row at a time",
			node.parameterListPosition,
			{
				code: "table-parameters",
				labels: [
					primary(
						node.parameterListPosition,
						node.parameters.length === 0
							? "no Parameter to bind a row to"
							: `${node.parameters.length} Parameters for one row`,
					),
					secondary(node.keywordPosition, "the rows are here"),
				],
				notes: [
					"Each item of the List is one row, and one row is one value — a test that wanted several values per row would say so by writing a Record.",
				],
				helps: [oneRowParameterHelp(rows)],
			},
		)
	}
	// Error for the bindings where the list was refused, as for any dropped
	// Declaration, so the body's calls do not report again.
	let type =
		node.parameters.length !== 1
			? ({ kind: "Error" } as const)
			: (declaredType ?? listItemTypeOf(rows.map((row) => row.type)))
	let pattern =
		parameter?.internalName?.nodeType === "Pattern"
			? parameter.internalName
			: null
	let binding =
		parameter?.internalName?.nodeType === "Identifier"
			? parameter.internalName.content
			: synthesizedName("row", node.parameterListPosition)

	declareVariableInScope(
		{
			nodeType: "Identifier",
			content: binding,
			position: parameter?.position ?? node.parameterListPosition,
		},
		type,
		enrichment.within(bodyScope),
		"constant",
	)

	// The extra Parameters of a refused list are declared too, binding the row,
	// so no unknown names cascade under the one report.
	for (let extra of node.parameters.slice(1)) {
		if (extra.internalName?.nodeType === "Identifier") {
			declareVariableInScope(
				extra.internalName,
				type,
				enrichment.within(bodyScope),
				"constant",
			)
		}
	}

	return {
		nodeType: "TestTable",
		rows,
		binding,
		type,
		bindings:
			pattern === null
				? []
				: declarePatternBindings(
						pattern,
						binding,
						type,
						enrichment.within(bodyScope),
					),
		position: node.position,
	}
}

// The items of the written List, each read against the declared Type. A value
// that is no written List is reported and has no rows, and the body is still
// enriched.
function enrichTableRows(
	node: parser.ExpressionNode,
	declaredType: common.Type | null,
	enrichment: Enrichment,
	skipped: boolean,
	nameReadsTheRow: boolean,
	// The Parameter list written after the rows; see `rowParameterSpelling`.
	parameterSpelling: string = "(row: <Type>)",
): Array<common.typed.ExpressionNode> {
	if (node.nodeType === "ListValue") {
		// No rows is no tests, and nothing in a report would show it. A skipped
		// test is left alone, since its reason is what the report shows.
		if (node.values.length === 0 && !skipped) {
			enrichment.diagnostics.reportError(
				"A table test with no rows in it runs no test",
				node.position,
				{
					code: "table-without-rows",
					labels: [primary(node.position, "no rows to run")],
					notes: [
						"Every row is a test of its own, so a table test with none is nothing at all: it is reported by no line and counted in no total, and nothing would say it had stopped running.",
					],
					helps: [
						"Write the rows the test is for, or say why there are none with 'skipped \"…\"'.",
					],
				},
			)
		}

		return node.values.map((value) => {
			let row = enrichExpression(value, enrichment, declaredType)

			// The one place a row is checked. The declared Type only hints to
			// `enrichExpression`, which refuses nothing. `fitsWritten` reads a
			// written row's evidence, so `across [1, 2] (n: NonZeroInteger)`
			// decides each predicate. A written row names only declared members.
			if (
				declaredType !== null &&
				!typeContainsError(declaredType) &&
				!typeContainsError(row.type) &&
				(!fitsWritten(declaredType, row, admissionIn(enrichment)) ||
					undeclaredMembers(declaredType, row).length > 0)
			) {
				reportRowTypeMismatch(
					row,
					declaredType,
					nameReadsTheRow,
					enrichment.diagnostics,
				)
			}

			return row
		})
	}

	enrichment.diagnostics.reportError(
		"The rows of a table test have to be written here",
		node.position,
		{
			code: "table-not-written",
			labels: [primary(node.position, "this is not a written List")],
			notes: [
				"Every row is a test of its own — it carries its row number in the identity a stored snapshot and the Editor's own results are keyed by — so the rows have to be countable before anything runs.",
			],
			helps: [
				`Write the rows as a List: 'across [ … ] ${parameterSpelling}'. A row itself can be any Expression.`,
			],
		},
	)

	return []
}

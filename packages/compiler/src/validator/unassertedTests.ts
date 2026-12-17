import type { common } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import { forEachTypedChild, type TypedNode } from "../visitor/typed"

// A test passes unless something in it fails. One that asserts nothing passes
// whatever the code under it does, so it is refused. See "Tests that assert
// nothing" in DEVELOPMENT.md.

// A refutable Constant asserts too: without `else` its mismatch fails the
// test, and an `else` is a branch the test chose to take.
function asserts(node: TypedNode): boolean {
	if (
		node.nodeType === "ExpectStatement" ||
		node.nodeType === "RequireStatement" ||
		node.nodeType === "RefutableConstantStatement"
	) {
		return true
	}

	let found = false

	forEachTypedChild(node, (child) => {
		found ||= asserts(child)
	})

	return found
}

// A benchmark measures and asserts nothing. A skipped test does not run, so a
// placeholder may be empty. A contract goal checks that the call it makes
// does not trap.
function exempt(test: common.typed.TestNode): boolean {
	return (
		test.form === "benchmark" ||
		test.skipped !== null ||
		test.contract === true
	)
}

// `partiallyRead` says whether the parser abandoned text in a test, which may
// have been its assertions.
export function reportUnassertedTests(
	program: common.typed.Program,
	partiallyRead: (position: common.Position) => boolean,
	diagnostics: Diagnostics,
): void {
	let visit = (node: common.typed.TestsNode): void => {
		if (node.nodeType === "Suite") {
			node.nodes.forEach(visit)
		} else if (
			node.nodeType === "Test" &&
			!exempt(node) &&
			!partiallyRead(node.position) &&
			!node.body.some(asserts)
		) {
			diagnostics.reportError(
				"This test asserts nothing",
				node.name.position,
				{
					code: "test-without-assertion",
					labels: [
						primary(
							node.name.position,
							"no 'expect' or 'require' in it",
						),
					],
					notes: [
						"A test passes unless an assertion in it fails, so one without any passes whatever the code it calls does.",
					],
					helps: [
						"Add an 'expect' that says what the code should do, or mark the test 'skipped' with a reason until it does.",
					],
				},
			)
		}
	}

	program.tests?.nodes.forEach(visit)
}

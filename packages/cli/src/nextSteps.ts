import * as path from "node:path"

import { shellWord } from "@essence-lang/compiler/testing"

import { PROGRAM, withProgramName } from "./commands"
import type { TestSurvey } from "./discovery"
import { type HelpContext, proseMeasure, wrap } from "./help"
import { padEnd, widest } from "./layout"

const INDENT = "  "
const GAP = "   "
// The least room for a description beside its command. It gets a line of its own
// where there is less.
const LEAST_ROOM = 24

// A command that works as it is typed, and what it does. `PROGRAM` stands for the
// name of the binary.
export type NextStep = { command: string; description: string }

// The block that closes `essence init` and `essence help`.
export function renderNextSteps(
	steps: Array<NextStep>,
	context: HelpContext,
): Array<string> {
	let { palette, programName } = context
	let commands = steps.map(({ command }) =>
		withProgramName(command, programName),
	)
	let indent = INDENT.repeat(2)
	let width = widest(commands)
	let measure = proseMeasure(context)
	let isBeside = measure - indent.length - width - GAP.length >= LEAST_ROOM
	let hanging = " ".repeat(
		indent.length + (isBeside ? width + GAP.length : INDENT.length),
	)

	return [
		`${INDENT}${palette.strong("NEXT STEPS")}`,
		"",
		...steps.flatMap(({ description }, index) => {
			let command = commands[index] ?? ""
			let [first = "", ...others] = wrap(description, measure, hanging)
			let typed = `${indent}${palette.typeable(command)}`

			return isBeside
				? [
						`${padEnd(typed, hanging.length)}${first.trimStart()}`,
						...others,
					]
				: [typed, first, ...others]
		}),
	]
}

// What `essence help` offers. Both lists work in any directory.
export function overviewSteps(hasProject: boolean): Array<NextStep> {
	let explain = {
		command: `${PROGRAM} explain missing-return`,
		description: "Explain the code of a report",
	}

	return hasProject
		? [
				{
					command: `${PROGRAM} test`,
					description: "Run every test of this project",
				},
				{
					command: `${PROGRAM} test --watch`,
					description: "Run them again on every save",
				},
				explain,
			]
		: [
				{
					command: `${PROGRAM} init`,
					description: "Create a project in this directory",
				},
				{
					command: `${PROGRAM} test`,
					description: "Run every test under this directory",
				},
				explain,
			]
}

// What a project can do next, from what stands in it. Every file that a step
// names was found there.
export function projectSteps(survey: TestSurvey): Array<NextStep> {
	let { sources, tests } = survey
	let howToTest = {
		command: `${PROGRAM} help test`,
		description: "How to write tests and run them",
	}

	if (sources.length === 0) {
		return [
			{
				command: `${PROGRAM} help run`,
				description: "How to run a program",
			},
			howToTest,
		]
	}

	// Where nothing was counted there may still be tests.
	if (tests === null) {
		return [
			{
				command: `${PROGRAM} test`,
				description: "Run every test that is not excluded",
			},
			howToTest,
		]
	}

	let [unparsed] = tests.unparsed

	if (tests.files === 0) {
		return [...stepsWithoutTests(survey), howToTest]
	}

	return [
		...(unparsed === undefined
			? []
			: [
					{
						command: `${PROGRAM} check ${typedPath(survey, unparsed)}`,
						description: "Show the error in this file",
					},
				]),
		{
			command: `${PROGRAM} test`,
			description: tests.count === 1 ? "Run the test" : "Run every test",
		},
		{
			command: `${PROGRAM} test --watch`,
			description: "Run them again on every save",
		},
		...(unparsed === undefined
			? [
					{
						command: `${PROGRAM} help test`,
						description: "Read what a test run can do",
					},
				]
			: []),
	]
}

// The names that the file a program starts in usually has.
const ENTRY_NAME = /^(?:main|index|app)\.es$/i

// Running the program, and checking the directory nearest to the project's own. A
// deeper one may hold the sources of a copied library.
function stepsWithoutTests(survey: TestSurvey): Array<NextStep> {
	let sources = survey.sources.toSorted(
		(left, right) =>
			left.split(path.sep).length - right.split(path.sep).length,
	)
	let entry =
		sources.length === 1
			? sources[0]
			: sources.find((file) => ENTRY_NAME.test(path.basename(file)))
	let steps: Array<NextStep> = []

	if (entry !== undefined) {
		steps.push({
			command: `${PROGRAM} run ${typedPath(survey, entry)}`,
			description: "Compile this file and run it",
		})
	}

	if (sources.length > 1) {
		let nearest = path.dirname(sources[0] ?? survey.root)
		let holdsAll = sources.every((file) => path.dirname(file) === nearest)

		steps.push({
			command: `${PROGRAM} check ${
				nearest === survey.root ? "" : `${typedPath(survey, nearest)}/`
			}*.es`,
			description: holdsAll
				? "Look for mistakes in every file"
				: "Look for mistakes in these files",
		})
	}

	return steps
}

// A path as it is typed in the project's directory. One that opens with a dash
// would read as an option.
function typedPath({ root }: TestSurvey, file: string): string {
	let shown = path.relative(root, file).split(path.sep).join("/")

	return shellWord(shown.startsWith("-") ? `./${shown}` : shown)
}

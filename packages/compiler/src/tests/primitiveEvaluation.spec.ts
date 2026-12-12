import { describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { containsErrors } from "../diagnostics/index"
import { enrich } from "../enricher/index"
import {
	evaluatePrimitive,
	integerLiteral,
	type Literal,
	rationalLiteral,
} from "../helpers/literalPrimitives"
import { optimise, type OptimiserOptions } from "../optimiser/index"
import { parseWithDiagnostics } from "../parser/index"
import { rewrite } from "../rewriter/index"
import { simplify } from "../simplifier/index"
import { validate } from "../validator/index"

// `evaluatePrimitive` answers for the runtime while compiling, so it is held
// to the runtime here. Each sample is run unoptimised, so no fold answers for
// it, and must print what the evaluator's answer prints.

type Sample = {
	namespaceName: string
	methodName: string
	// The receiver first, each as an Essence literal.
	operands: Array<string>
}

const samples: Array<Sample> = [
	...["add", "subtract", "multiply"].flatMap((methodName) => [
		{ namespaceName: "Integer", methodName, operands: ["7", "-3"] },
		{ namespaceName: "Rational", methodName, operands: ["1/2", "1/4"] },
		{ namespaceName: "Rational", methodName, operands: ["-4/6", "2/3"] },
	]),
	...[
		"is",
		"isNot",
		"isLessThan",
		"isGreaterThan",
		"isLessThanOrEqualTo",
		"isGreaterThanOrEqualTo",
	].flatMap((methodName) => [
		{ namespaceName: "Integer", methodName, operands: ["2", "2"] },
		{ namespaceName: "Integer", methodName, operands: ["-1", "2"] },
		{ namespaceName: "Rational", methodName, operands: ["1/2", "2/4"] },
		{ namespaceName: "Rational", methodName, operands: ["2/3", "1/2"] },
		// Across kinds, as the standard library compares them.
		{ namespaceName: "Number", methodName, operands: ["1", "3/2"] },
		{ namespaceName: "Number", methodName, operands: ["2", "4/2"] },
	]),
	...["negate", "absolute", "toString"].flatMap((methodName) => [
		{ namespaceName: "Integer", methodName, operands: ["-7"] },
		{ namespaceName: "Integer", methodName, operands: ["0"] },
		{ namespaceName: "Rational", methodName, operands: ["4/2"] },
		{ namespaceName: "Rational", methodName, operands: ["-6/4"] },
	]),
	{ namespaceName: "Integer", methodName: "isEven", operands: ["-3"] },
	{ namespaceName: "Integer", methodName: "isEven", operands: ["4"] },
	{
		namespaceName: "Rational",
		methodName: "isWholeNumber",
		operands: ["4/2"],
	},
	{
		namespaceName: "Rational",
		methodName: "isWholeNumber",
		operands: ["3/2"],
	},
	// Bounds in either order, both included.
	{
		namespaceName: "Integer",
		methodName: "isBetween",
		operands: ["5", "9", "1"],
	},
	{
		namespaceName: "Integer",
		methodName: "isBetween",
		operands: ["9", "1", "9"],
	},
	{
		namespaceName: "Integer",
		methodName: "isBetween",
		operands: ["0", "1", "9"],
	},
	{
		namespaceName: "Rational",
		methodName: "isBetween",
		operands: ["1/2", "1/3", "2/3"],
	},
	{ namespaceName: "String", methodName: "is", operands: ['"a"', '"a"'] },
	{ namespaceName: "String", methodName: "isNot", operands: ['"a"', '"b"'] },
	{ namespaceName: "String", methodName: "isEmpty", operands: ['""'] },
	{ namespaceName: "String", methodName: "isEmpty", operands: ['" "'] },
	{
		namespaceName: "String",
		methodName: "isOneCharacter",
		operands: ['"ab"'],
	},
	{
		namespaceName: "String",
		methodName: "isOneCharacter",
		operands: ['"👍🏽"'],
	},
	{ namespaceName: "String", methodName: "append", operands: ['"a"', '"b"'] },
	{
		namespaceName: "String",
		methodName: "prepend",
		operands: ['"b"', '"a"'],
	},
	{ namespaceName: "String", methodName: "toString", operands: ['"x"'] },
	{ namespaceName: "Boolean", methodName: "toString", operands: ["true"] },
]

// The labels the standard library's signatures write.
function call({ methodName, operands }: Sample): string {
	let [receiver, ...rest] = operands
	let written = rest.map((operand, index) =>
		methodName === "multiply"
			? `with ${operand}`
			: methodName === "isBetween" && index === 1
				? `and ${operand}`
				: operand,
	)

	return `${receiver}::${methodName}(${written.join(", ")})`
}

function literalOf(source: string): Literal {
	if (source === "true" || source === "false") {
		return { kind: "Boolean", value: source === "true" }
	}

	if (source.startsWith('"')) {
		return { kind: "String", value: JSON.parse(source) as string }
	}

	let [numerator, denominator] = source.split("/")
	let literal =
		denominator === undefined
			? integerLiteral(numerator!)
			: rationalLiteral(numerator!, denominator)

	if (literal === null) {
		throw new Error(`No literal reads ${source}`)
	}

	return literal
}

// The answer written back as Essence.
function sourceOf(answer: Literal): string {
	switch (answer.kind) {
		case "Integer":
			return `${answer.value}`
		case "Rational":
			return `${answer.numerator}/${answer.denominator}`
		case "Boolean":
			return `${answer.value}`
		case "String":
			return JSON.stringify(answer.value)
	}
}

const unoptimised: OptimiserOptions = {
	enabled: false,
	disabledPasses: new Set(),
}

function compiled(source: string): string {
	let parsed = parseWithDiagnostics(source)

	expect(containsErrors(parsed.diagnostics)).toBe(false)

	let enriched = enrich(parsed.program)

	expect(containsErrors(enriched.diagnostics)).toBe(false)
	expect(containsErrors(validate(enriched.program))).toBe(false)

	return rewrite(
		optimise(simplify(enriched.program), unoptimised),
		unoptimised,
	)
}

// The emitted module is written to a throwaway file and imported, so its
// top-level calls run.
async function printedBy(javaScript: string): Promise<Array<string>> {
	let directory = mkdtempSync(join(tmpdir(), "essence-primitives-"))
	let file = join(directory, "program.ts")
	let written = ""
	let originalLog = console.log
	let originalOut = process.stdout.write

	writeFileSync(file, javaScript)

	// Both outputs, since `Terminal` writes through either, depending on the
	// host.
	console.log = (...args: Array<unknown>) => {
		written += `${args.map((argument) => String(argument)).join(" ")}\n`
	}

	process.stdout.write = ((chunk: unknown) => {
		written += String(chunk)

		return true
	}) as typeof process.stdout.write

	try {
		await import(file)
	} finally {
		console.log = originalLog
		process.stdout.write = originalOut
		rmSync(directory, { recursive: true, force: true })
	}

	return written.replace(/\n$/, "").split("\n")
}

describe("evaluatePrimitive", () => {
	it("answers every sample as the runtime does", async () => {
		let answers = samples.map((sample) =>
			evaluatePrimitive(
				sample.namespaceName,
				sample.methodName,
				sample.operands.map(literalOf),
			),
		)

		for (let [index, answer] of answers.entries()) {
			expect({
				sample: samples[index],
				answered: answer !== null,
			}).toEqual({
				sample: samples[index],
				answered: true,
			})
		}

		let lines = samples.flatMap((sample, index) => [
			`\tTerminal.inspect(${call(sample)})`,
			`\tTerminal.inspect(${sourceOf(answers[index]!)})`,
		])
		let printed = await printedBy(
			compiled(`implementation {\n${lines.join("\n")}\n}`),
		)

		expect(printed).toHaveLength(samples.length * 2)

		for (let [index, sample] of samples.entries()) {
			expect({ call: call(sample), printed: printed[index * 2] }).toEqual(
				{
					call: call(sample),
					printed: printed[index * 2 + 1],
				},
			)
		}
	})
})

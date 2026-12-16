// How a JavaScript call reaches an Essence Function: by position, or by one
// object keyed by its labels. A mistake in the call's shape is an
// `EssenceCallError`.

import type { FunctionDescriptor } from "./descriptor"
import { EssenceCallError } from "./errors"
import { admitsRecord, count, plainObject, quoted } from "./shapes"

// The Arguments in the emitted Function's order. A Function with every
// Parameter labelled also takes one object keyed by exactly the labels. A
// labelled call answers a new Array, so `ordered !== args` marks it.
export function readCall(
	args: Array<unknown>,
	signature: FunctionDescriptor,
	labels: Array<string> | null,
	name: string,
): Array<unknown> {
	if (labels !== null && args.length === 1) {
		let given = plainObject(args[0])

		if (given !== null) {
			let keys = Object.keys(given)

			if (sameNames(keys, labels, signature.parameters)) {
				let count = labels.length
				// oxlint-disable-next-line unicorn/no-new-array -- the length, as above
				let ordered: Array<unknown> = new Array(count)

				for (let position = 0; position < count; position++) {
					let label = labels[position]!
					let optional =
						signature.parameters[position]?.optional === true

					// An absent key and one written `undefined` are the same
					// call, as TypeScript's `label?: T` allows.
					ordered[position] =
						Object.hasOwn(given, label) &&
						!(optional && given[label] === undefined)
							? given[label]
							: OMITTED
				}

				return ordered
			}

			// One object that is not a labelled call is positional only for a
			// Function of one Parameter. Otherwise the caller got the labels wrong.
			if (signature.parameters.length !== 1) {
				throw new EssenceCallError(
					`${callShape(signature, labels, name)}. It was passed one object with ${
						keys.length === 0 ? "no keys" : quoted(keys)
					}.`,
				)
			}
		}
	}

	let total = signature.parameters.length

	// A positional call may stop early only where every Parameter after it has a
	// default. A count would admit `cut(7n)` against `(from: Integer = 1, to:
	// Integer)` and leave the required `to` out.
	if (args.length > total || !omittableFrom(signature, args.length)) {
		throw new EssenceCallError(
			`${callShape(signature, labels, name)}; ${count(
				args.length,
				"Argument",
			)} ${args.length === 1 ? "was" : "were"} passed.`,
		)
	}

	// Fills every left-out slot, so the call reads one Array of the signature's
	// length. An explicit `undefined` in an omittable slot is left out too.
	let holes = args.length < total

	for (let position = 0; !holes && position < total; position++) {
		holes =
			args[position] === undefined &&
			signature.parameters[position]!.optional === true
	}

	if (!holes) {
		return args
	}

	// oxlint-disable-next-line unicorn/no-new-array -- the signature's length
	let filled: Array<unknown> = new Array(total)

	for (let position = 0; position < total; position++) {
		filled[position] =
			position >= args.length ||
			(args[position] === undefined &&
				signature.parameters[position]!.optional === true)
				? OMITTED
				: args[position]
	}

	return filled
}

// Whether every Parameter from `written` on has a default.
function omittableFrom(
	signature: FunctionDescriptor,
	written: number,
): boolean {
	for (
		let position = written;
		position < signature.parameters.length;
		position++
	) {
		if (signature.parameters[position]!.optional !== true) {
			return false
		}
	}

	return true
}

// How the Function may be called, which opens every call refusal. The name goes
// in front of the nameless signature a Descriptor carries.
function callShape(
	signature: FunctionDescriptor,
	labels: Array<string> | null,
	name: string,
): string {
	let total = signature.parameters.length
	let required = requiredCount(signature)
	let positions =
		required === total
			? count(total, "Argument")
			: `${required} to ${total} Arguments`

	return labels === null
		? `${name}${signature.shown} takes ${positions}`
		: `${name}${
				signature.shown
			} takes ${positions} positionally, or one object with the labels ${quoted(
				labels,
			)}`
}

// The labels a call may be written with, or `null`. Every Parameter needs one.
// A lone Parameter that admits a Record takes an object positionally, since
// both readings would take one.
export function labelsOf(signature: FunctionDescriptor): Array<string> | null {
	let parameters = signature.parameters

	if (parameters.length === 0) {
		return null
	}

	if (parameters.length === 1 && admitsRecord(parameters[0]!.of)) {
		return null
	}

	let labels: Array<string> = []

	for (let parameter of parameters) {
		if (parameter.label === null) {
			return null
		}

		labels.push(parameter.label)
	}

	return labels
}

// What an Error calls the Argument that went wrong. A labelled call has no
// positions to count, so it is named the way it was written.
export function argumentPath(
	label: string | null,
	position: number,
	labelled: boolean,
): string {
	return labelled && label !== null
		? `argument '${label}'`
		: `argument ${position + 1}`
}

// Every required label present, and no key that is not a label, as for an
// Essence call.
function sameNames(
	given: Array<string>,
	expected: Array<string>,
	parameters: FunctionDescriptor["parameters"],
): boolean {
	if (given.length > expected.length) {
		return false
	}

	for (let name of given) {
		if (!expected.includes(name)) {
			return false
		}
	}

	for (let [position, label] of expected.entries()) {
		if (parameters[position]?.optional !== true && !given.includes(label)) {
			return false
		}
	}

	return true
}

// Marks a left-out Argument, which the call passes as `undefined` to fire the
// emitted default. An `undefined` in a required slot is a value, and refused.
export const OMITTED: unique symbol = Symbol("omitted")

// How many Arguments a call must write, where the range in `callShape` starts.
function requiredCount(signature: FunctionDescriptor): number {
	return signature.parameters.filter(
		(parameter) => parameter.optional !== true,
	).length
}

// The last Parameter a call has to write, or `-1`. After it starts the run a
// call may leave out, and TypeScript allows `?` there alone.
export function lastRequiredIndex(
	parameters: FunctionDescriptor["parameters"],
): number {
	let last = -1

	for (let [index, parameter] of parameters.entries()) {
		if (parameter.optional !== true) {
			last = index
		}
	}

	return last
}

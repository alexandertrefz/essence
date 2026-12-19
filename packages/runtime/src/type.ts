import type { common } from "@essence-lang/interfaces"

import type { AlgebraicType } from "./Algebraic"
import type { BooleanType } from "./Boolean"
import type { DictionaryType } from "./Dictionary"
import type { FileFailureType } from "./FileFailure"
import type { FutureType, StartedType } from "./Future"
import type { HttpFailureType } from "./HttpFailure"
import type { IntegerType } from "./Integer"
import type { JsonType } from "./Json"
import type { JsonFailureType } from "./JsonFailure"
import type { ListType } from "./List"
import { caughtUp } from "./listWrites"
import type { OptionalType } from "./Optional"
import type { OrderingType } from "./Ordering"
import type { RandomnessType } from "./Randomness"
import type { RationalType } from "./Rational"
import type { RecordType } from "./Record"
import {
	answerFor,
	type Answers,
	type Attempt,
	attemptIn,
	endAttempt,
	firstStretch,
	remember,
	stepsPerRepeat,
	stretchAfter,
} from "./repeats"
import type { StringType } from "./String"
import type { TranscendentalType } from "./Transcendental"

export const typeKeySymbol = Symbol("$type")

// The identity of the distinct Type a Record was built as. The value stays a
// Record under `typeKeySymbol`, so a structural Matcher still takes it. See
// "Distinct Records" in DEVELOPMENT.md.
export const distinctKeySymbol = Symbol("$distinct")

// The runtime half of Union Method dispatch. Each case holds the receiver's
// member Type, the Method chosen for it and its conformance Arguments. Then
// come the Arguments only this case is given and its defaulted Parameters.
// Last are the member Type of each Union-typed Argument it tests, and the
// Arguments it widens to a Rational. A null member Type tests no receiver. See
// "Union Method dispatch" in DEVELOPMENT.md.
export function dispatchMethod(
	receiver: AnyType,
	args: Array<unknown>,
	cases: Array<
		[
			common.Type | null,
			(...args: Array<unknown>) => unknown,
			Array<unknown>,
			Array<[number, unknown]>?,
			Array<number>?,
			Array<[number, common.Type]>?,
			Array<number>?,
			Array<[number, Record<string, WitnessEntry>, true?]>?,
		]
	>,
): unknown {
	for (let [
		type,
		method,
		conformanceArguments,
		contextualArguments,
		omittedParameterIndices,
		argumentMembers,
		widenedArguments,
		boxedArguments,
	] of cases) {
		if (
			(type === null || isValueOfType(receiver, type)) &&
			argumentsAreOfTypes(args, argumentMembers)
		) {
			let caseArguments = args

			// A case for an Argument's member passes empty lists for the two
			// elements before its own.
			if (
				contextualArguments !== undefined &&
				contextualArguments.length > 0
			) {
				caseArguments = [...args]

				for (let [index, argument] of contextualArguments) {
					caseArguments[index] = argument
				}
			}

			if (widenedArguments !== undefined && widenedArguments.length > 0) {
				caseArguments =
					caseArguments === args ? [...args] : caseArguments

				for (let index of widenedArguments) {
					caseArguments[index] = widenedArgument(caseArguments[index])
				}
			}

			if (boxedArguments !== undefined && boxedArguments.length > 0) {
				caseArguments =
					caseArguments === args ? [...args] : caseArguments

				for (let [index, witness, lazy] of boxedArguments) {
					caseArguments[index] = boxedArgument(
						caseArguments[index],
						witness,
						lazy === true,
					)
				}
			}

			// Opens an `undefined` hole for each Parameter this case's Method
			// defaults. The indices count the receiver as 0, so index `i` lands at
			// `i - 1`, and they arrive in Parameter order.
			if (
				omittedParameterIndices !== undefined &&
				omittedParameterIndices.length > 0
			) {
				let total =
					caseArguments.length + omittedParameterIndices.length
				// oxlint-disable-next-line unicorn/no-new-array -- the length
				let opened: Array<unknown> = new Array(total)
				let next = 0
				let hole = 0

				for (let index = 0; index < total; index++) {
					if (omittedParameterIndices[hole] === index + 1) {
						opened[index] = undefined
						hole++
					} else {
						opened[index] = caseArguments[next++]
					}
				}

				caseArguments = opened
			}

			return method(receiver, ...caseArguments, ...conformanceArguments)
		}
	}

	return noDispatchCaseMatched()
}

// An Integer Argument as the Rational a case's Method takes. A lazy one is
// widened as it is read. The Rational is built here, not by `createRational`,
// since `Rational.ts` reads this Module as it loads.
function widenedArgument(argument: unknown): unknown {
	if (typeof argument === "function") {
		let held: { value: unknown } | null = null

		return () => {
			held ??= { value: widenedArgument(argument()) }

			return held.value
		}
	}

	let { value } = argument as IntegerType

	return {
		[typeKeySymbol]: "Rational",
		numerator: BigInt(value),
		denominator: 1n,
	} satisfies RationalType
}

// An Argument in the box a case's Method takes. A lazy one is boxed as it
// is read.
function boxedArgument(
	argument: unknown,
	witness: Record<string, WitnessEntry>,
	lazy: boolean,
): unknown {
	if (lazy) {
		let held: { value: unknown } | null = null

		return () => {
			held ??= {
				value: existential((argument as () => unknown)(), witness),
			}

			return held.value
		}
	}

	return existential(argument, witness)
}

// Whether each tested Argument, read from the shared list before any case's
// own Arguments go in, is of the member Type the case is for.
function argumentsAreOfTypes(
	args: Array<unknown>,
	argumentMembers: Array<[number, common.Type]> | undefined,
): boolean {
	if (argumentMembers === undefined) {
		return true
	}

	for (let [index, type] of argumentMembers) {
		if (!isValueOfType(args[index] as AnyType, type)) {
			return false
		}
	}

	return true
}

// The end of a dispatch, whether `dispatchMethod` searched it or the Optimiser
// wrote it out as a chain. Unreachable in a Program that compiled clean.
export function noDispatchCaseMatched(): never {
	throw new Error("No dispatch case matched the receiver.")
}

// What a witness holds under one name: a Method, the `structural` brand, or
// an associated Type's witness.
type WitnessEntry = ((...args: Array<any>) => unknown) | object | true

// A conditional conformance's witness: each Method curried with the witnesses
// of the `where` conditions. The `structural` brand holds only where every
// condition's witness has it. An associated Type's witness, as `$Item`, passes
// through. See "Conformance witnesses" in DEVELOPMENT.md.
export function boundConformance(
	// Typed loosely: each Method takes its own conformance Arguments, and the
	// `true` is the `structural` brand riding in the same map.
	methods: Record<string, WitnessEntry>,
	conditions: Array<unknown>,
): Record<string, WitnessEntry> {
	let bound: Record<string, WitnessEntry> = {}

	for (let [name, method] of Object.entries(methods)) {
		if (typeof method === "object") {
			bound[name] = method
		}

		if (typeof method !== "function") {
			continue
		}

		bound[name] = (...args: Array<unknown>) =>
			method(...args, ...conditions)
	}

	if (
		methods.structural === true &&
		conditions.every(
			(condition) =>
				(condition as { structural?: true }).structural === true,
		)
	) {
		bound.structural = true
	}

	return bound
}

// The witness of a bound of several Protocols: every part's entries in one
// map, structural only where every part is.
export function composedConformance(
	...parts: Array<Record<string, WitnessEntry>>
): Record<string, WitnessEntry> {
	let witness = Object.assign({}, ...parts) as Record<string, WitnessEntry>

	if (parts.some((part) => part.structural !== true)) {
		delete witness.structural
	}

	return witness
}

// A value of `any P`, held with the witness of its own Type. A box may hold
// another: a Namespace `for any Q` answers `P` for the `any Q` box itself,
// so its witness is called on that box. See "Existentials" in
// packages/compiler/src/enricher/DEVELOPMENT.md.
export class Existential {
	constructor(
		readonly value: unknown,
		readonly witness: Record<string, WitnessEntry>,
	) {}
}

export function existential(
	value: unknown,
	witness: Record<string, WitnessEntry>,
): Existential {
	return new Existential(value, witness)
}

// The value inside every box around it.
export function unboxed(value: unknown): unknown {
	let held = value

	while (held instanceof Existential) {
		held = held.value
	}

	return held
}

// A call on a box: its witness, on the value in it. A `Self` answer goes
// back in a box with the same witness.
export function openedCall(
	box: Existential,
	name: string,
	rewraps: boolean,
	...args: Array<unknown>
): unknown {
	let method = box.witness[name] as (...args: Array<unknown>) => unknown
	let answer = method(box.value, ...args)

	return rewraps ? new Existential(answer, box.witness) : answer
}

// The witness an `any P` passes for a Type bounded by `P`. Each Method opens
// the box it is called on.
export function openedConformance(
	methods: Array<string>,
	rewraps: Array<string>,
): Record<string, WitnessEntry> {
	let witness: Record<string, WitnessEntry> = {}

	for (let name of methods) {
		let rewrapped = rewraps.includes(name)

		witness[name] = (box: Existential, ...args: Array<unknown>) =>
			openedCall(box, name, rewrapped, ...args)
	}

	return witness
}

// A witness whose provided bodies are each curried with the witness itself.
// The `structural` brand passes through, since no Protocol provides that name.
export function providedConformance(
	methods: Record<string, WitnessEntry>,
	provided: Record<string, (...args: Array<any>) => unknown>,
): Record<string, WitnessEntry> {
	let witness: Record<string, WitnessEntry> = {
		...methods,
	}

	for (let [name, method] of Object.entries(provided)) {
		witness[name] = (...args: Array<unknown>) => method(...args, witness)
	}

	return witness
}

// Every group built, under the witness it answers with.
const groups = new WeakMap<object, Array<unknown>>()

// One conformer's witnesses for several Protocols, the first being the
// answer. `curried` indexes `conditions` and then the `shared` ones; every map
// is built before a body closes over one, so bodies may call across witnesses.
export function providedConformances(
	methods: Array<Record<string, WitnessEntry>>,
	provided: Array<Record<string, [(...args: Array<any>) => unknown, number]>>,
	conditions: Array<unknown> = [],
	curried: Array<Array<number>> = [],
	shared: Array<[number, number]> = [],
): Record<string, WitnessEntry> {
	let taken = [
		...conditions,
		...shared.map(([at, witness]) => groupOf(conditions[at])[witness]),
	]
	let witnesses = methods.map(
		(entries, index): Record<string, WitnessEntry> => {
			let curriedOn = curried[index] ?? []

			return curriedOn.length === 0
				? { ...entries }
				: boundConformance(
						entries,
						curriedOn.map((at) => taken[at]),
					)
		},
	)

	for (let [index, entries] of provided.entries()) {
		for (let [name, [method, curried]] of Object.entries(entries)) {
			witnesses[index]![name] = (...args: Array<unknown>) =>
				method(...args, witnesses[curried])
		}
	}

	groups.set(witnesses[0]!, witnesses)

	return witnesses[0]!
}

function groupOf(witness: unknown): Array<unknown> {
	let group =
		typeof witness === "object" && witness !== null
			? groups.get(witness)
			: undefined

	if (group === undefined) {
		throw new Error(
			"A condition taken from a group names a witness no group built. This is a bug in the Compiler.",
		)
	}

	return group
}

// A constructed Case: the payload's members, and the Case's tag under the
// Type key. A unit Case carries nothing else.
export type CaseInstanceType = {
	[typeKeySymbol]: string
	[key: string]: AnyType
}

// One shared instance per unit Case tag, as the builtin Choices keep theirs.
// The Map holds only the tags a Program's text constructs, so it stops growing.
const unitCaseInstances = new Map<string, CaseInstanceType>()

export function createCase(
	tag: string,
	payload?: Record<string, AnyType>,
): CaseInstanceType {
	if (payload === undefined) {
		let instance = unitCaseInstances.get(tag)

		if (instance === undefined) {
			instance = { [typeKeySymbol]: tag }
			unitCaseInstances.set(tag, instance)
		}

		return instance
	}

	return { ...payload, [typeKeySymbol]: tag }
}

// A Record built by a distinct Type's constructor, carrying the identities of
// the Type and of each it was declared from. A copy, since the Record handed
// over may be shared. A spread keeps them across a `with`.
export function distinctRecord(
	tags: Array<string>,
	record: RecordType,
): RecordType {
	return { ...record, [distinctKeySymbol]: tags }
}

// `CaseInstanceType` stays out of `AnyType`: its `[typeKeySymbol]: string`
// would defeat the tag narrowing every runtime helper relies on.
export type AnyType =
	| RecordType
	| ListType<any>
	| DictionaryType<any, any>
	| StringType
	| IntegerType
	| RationalType
	| AlgebraicType
	| TranscendentalType
	| BooleanType
	| OrderingType
	// Named here so the printer and the type test know it, though no Essence
	// code builds one.
	| RandomnessType
	// A List of Futures is a value, and `ListType` takes an item of this union.
	// Both are registered kinds, so their rendering and equality live in
	// `Future.ts`. See "The kind registry" in DEVELOPMENT.md.
	| FutureType<any>
	| StartedType<any>
	// Most Cases reach no native and stay out of this union. The host's `send`
	// answers a `Result<Response, HttpFailure>` inside a Future, and `ResultType`
	// is bounded by this union. The host's files answer a `FileFailure` so.
	| HttpFailureType
	| FileFailureType
	// A Decoder's natives read the tree and answer its failures, and
	// `optional` answers an Optional inside a Result.
	| JsonType
	| JsonFailureType
	| OptionalType<any>

// The one Dictionary type the readers outside `Dictionary.ts` share.
export type AnyDictionary = DictionaryType<AnyType, AnyType>

// Whether every live entry of a Dictionary box answers `check`, stopping at the
// first that does not. See "Why `type.ts` reads containers itself" in
// DEVELOPMENT.md.
export function everyLiveEntry(
	dictionary: AnyDictionary,
	check: (key: AnyType, value: AnyType) => boolean,
): boolean {
	// Read once, before the walk: `check` may be user code, and a write inside
	// it can move this box onto a store of its own.
	let generation = dictionary.generation

	for (let slot of dictionary.store.slots) {
		let versions = slot.versions

		for (let index = versions.length - 1; index >= 0; index--) {
			let version = versions[index]!

			if (version.generation > generation) {
				continue
			}

			if (
				typeof version.value !== "symbol" &&
				!check(slot.key, version.value)
			) {
				return false
			}

			break
		}
	}

	return true
}

// The live entries as an Array, for a reader that looks entries up. Built on
// `everyLiveEntry` so there is one reading of what a box holds.
export function liveEntriesOf(
	dictionary: AnyDictionary,
): Array<[AnyType, AnyType]> {
	let entries: Array<[AnyType, AnyType]> = []

	everyLiveEntry(dictionary, (key, value) => {
		entries.push([key, value])

		return true
	})

	return entries
}

// The bodies of the recursive Types a descriptor has entered, by name.
type Recursions = ReadonlyMap<string, common.Type>

const noRecursions: Recursions = new Map()

// Whether a value fits a Type, tested from a stack of its own, so no depth
// overflows it. See "Runtime type tests" in DEVELOPMENT.md.
export function isValueOfType(
	value: AnyType,
	described: common.Type,
	recursions: Recursions = noRecursions,
): boolean {
	let base = pendingTests.length

	// Most tests push nothing, and those skip the loop.
	if (!fitsAt(value, described, recursions, pendingTests)) {
		pendingTests.length = base

		return false
	}

	return pendingTests.length === base || drainTests(base)
}

// The parts still to test, three entries each, kept between tests so that a
// small one allocates nothing.
const pendingTests: Array<unknown> = []

// A Union whose members share a kind, so that they have to be tried in turn. A
// part that does not fit ends the try only.
type Trial = {
	value: AnyType
	recursions: Recursions
	members: Array<TypeDescriptor>
	// The member being tried, and where its tests begin on the stack.
	tried: number
	base: number
	attempt: Attempt | null
}

// The innermost trial stands last.
const trials: Array<Trial> = []

function drainTests(base: number): boolean {
	let stretch = firstStretch
	let steps = stretch.steps
	let met: Answers | null = null
	let fits = true

	try {
		while (true) {
			let trial =
				trials.length === 0 ? undefined : trials[trials.length - 1]

			if (
				fits &&
				pendingTests.length > (trial === undefined ? base : trial.base)
			) {
				// As in `drainPairs` in `internalHelpers.ts`.
				if (steps <= 0) {
					stretch = stretchAfter(stretch)
					steps = stretch.steps
					met = stretch.met
				}

				let entered = pendingTests.pop() as Recursions
				let type = pendingTests.pop() as TypeDescriptor
				let value = pendingTests.pop() as AnyType

				// A node of a descriptor stands in one place of it, so the node
				// alone says which recursive Types its back edges name.
				// Only a back edge leads deeper than the Type is written, so
				// nothing else can double the work at every level.
				if (met !== null && type.kind === "BackEdge") {
					let known = answerFor(met, value, type)

					if (known !== undefined) {
						fits = known
						steps += stepsPerRepeat

						continue
					}

					remember(met, value, type, attemptIn(trial))
				}

				fits = fitsAt(value, type, entered, pendingTests)
				steps--
			} else if (trial === undefined) {
				return fits
			} else {
				fits = triedOn(trial, fits)
			}
		}
	} finally {
		pendingTests.length = base
		trials.length = 0
	}
}

// Takes the answer for the member a trial tries, and goes on with the next one.
function triedOn(trial: Trial, fits: boolean): boolean {
	let { value, members, tried, recursions } = trial

	// Guarded for the reason `dropPairs` gives.
	if (pendingTests.length > trial.base) {
		pendingTests.length = trial.base
	}

	trials.pop()
	endAttempt(trial, !fits)

	return fits || tryMembers(value, members, tried + 1, recursions)
}

// Tries the members from `next` on. One that has parts to test waits for them in
// a trial, except the last, since nothing follows it. A nested Union is pushed,
// so that its own trials stand above this one.
function tryMembers(
	value: AnyType,
	members: Array<TypeDescriptor>,
	next: number,
	recursions: Recursions,
): boolean {
	let base = pendingTests.length

	for (let tried = next; tried < members.length - 1; tried++) {
		let member = members[tried]!

		if (member.kind === "Union") {
			pendingTests.push(value, member, recursions)
		} else if (!fitsAt(value, member, recursions, pendingTests)) {
			if (pendingTests.length > base) {
				pendingTests.length = base
			}

			continue
		}

		if (pendingTests.length > base) {
			trials.push({
				value,
				recursions,
				members,
				tried,
				base,
				attempt: null,
			})
		}

		return true
	}

	let last = members[members.length - 1]!

	if (last.kind !== "Union") {
		return fitsAt(value, last, recursions, pendingTests)
	}

	pendingTests.push(value, last, recursions)

	return true
}

// A part tested at once where its Type holds no parts, and otherwise pushed.
function partFits(
	value: AnyType,
	type: TypeDescriptor,
	recursions: Recursions,
	pending: Array<unknown>,
): boolean {
	if (holdsNoParts.has(type.kind)) {
		return value !== undefined && kindFits(value, type)
	}

	pending.push(value, type, recursions)

	return true
}

const holdsNoParts = new Set([
	"Randomness",
	"Boolean",
	"String",
	"Integer",
	"Rational",
	"Algebraic",
	"Transcendental",
	"Future",
	"Started",
	"Function",
	"GenericUse",
	"Unknown",
])

// A Type the runtime is handed: a Type, or one of the two forms a recursive
// Type takes in a descriptor.
type TypeDescriptor =
	| common.Type
	| common.RecursionDescriptor
	| common.BackEdgeDescriptor

// Whether the value's own kind fits the Type. The parts it holds are pushed
// onto `pending`, three entries each, for `isValueOfType` to test.
function fitsAt(
	value: AnyType,
	type: TypeDescriptor,
	recursions: Recursions,
	pending: Array<unknown>,
): boolean {
	// A payload member its Case does not declare may be absent, and a test for
	// it reads `undefined`, which is no value of any Type.
	if (value === undefined) {
		return false
	}

	if (type.kind === "Recursion") {
		pending.push(
			value,
			type.body,
			new Map(recursions).set(type.name, type.body),
		)

		return true
	} else if (type.kind === "BackEdge") {
		pending.push(value, bodyOf(type, recursions), recursions)

		return true
	} else if (type.kind === "Record") {
		if (!recordHeadFits(value, type)) {
			return false
		}

		// Open: the value carries every member the Matcher names, and may carry
		// more. `Object.hasOwn`, since `in` finds `toString` on the prototype.
		for (let [name, memberType] of Object.entries(type.members)) {
			if (!Object.hasOwn(value, name)) {
				return false
			}

			if (
				!partFits(
					(value as RecordType)[name],
					memberType,
					recursions,
					pending,
				)
			) {
				return false
			}
		}

		return true
	} else if (type.kind === "List" || type.kind === "GenericList") {
		if (value[typeKeySymbol] !== "List") {
			return false
		}

		// Every item has to fit, so the empty List fits any List Matcher. See
		// "Runtime type tests" in DEVELOPMENT.md.
		if (type.kind === "List" && type.itemType.kind !== "Unknown") {
			let list = value as ListType<AnyType>

			// The one write a type test makes, and it writes back what the box
			// was always answering.
			caughtUp(list)

			let front = list.front

			if (front !== undefined) {
				let frontCount = list.frontLen ?? front.length

				for (let index = 0; index < frontCount; index++) {
					if (
						!partFits(
							front[index],
							type.itemType,
							recursions,
							pending,
						)
					) {
						return false
					}
				}
			}

			let back = list.value
			let backCount = list.length ?? back.length

			for (let index = backCount - 1; index >= 0; index--) {
				if (
					!partFits(back[index], type.itemType, recursions, pending)
				) {
					return false
				}
			}
		}

		return true
	} else if (
		type.kind === "Dictionary" ||
		type.kind === "GenericDictionary"
	) {
		if (value[typeKeySymbol] !== "Dictionary") {
			return false
		}

		// Each slot is checked only where the Matcher names a Type for it.
		if (type.kind !== "Dictionary") {
			return true
		}

		let keyType = type.keyType
		let valueType = type.valueType

		everyLiveEntry(value as AnyDictionary, (key, held) => {
			if (keyType.kind !== "Unknown") {
				pending.push(key, keyType, recursions)
			}

			if (valueType.kind !== "Unknown") {
				pending.push(held, valueType, recursions)
			}

			return true
		})

		return true
	} else if (type.kind === "Case") {
		// Nominal first: a plain Record with the same members is not this Case.
		if (value[typeKeySymbol] !== `${type.choice}#${type.name}`) {
			return false
		}

		// Then the whole payload, since every instantiation of a generic Case
		// carries one tag. The cast stands in for `CaseInstanceType`, which is
		// kept out of `AnyType`.
		let instance = value as unknown as CaseInstanceType

		for (let [name, memberType] of Object.entries(type.members)) {
			if (!Object.hasOwn(instance, name)) {
				return false
			}

			if (!partFits(instance[name], memberType, recursions, pending)) {
				return false
			}
		}

		return true
	} else if (type.kind === "Union") {
		return unionFits(value, type, recursions)
	}

	return kindFits(value, type)
}

// A Union narrows its members by the value's own kind first. Those that remain
// are tried in turn.
function unionFits(
	value: AnyType,
	type: common.UnionType,
	recursions: Recursions,
): boolean {
	let members = type.types.filter((memberType) =>
		mayFit(value, memberType, recursions),
	)

	if (members.length === 0) {
		return false
	}

	return tryMembers(value, members, 0, recursions)
}

// Whether the value's own kind could fit the Type, without looking at the
// parts it holds.
function mayFit(
	value: AnyType,
	type: TypeDescriptor,
	recursions: Recursions,
): boolean {
	switch (type.kind) {
		case "Recursion":
			return mayFit(value, type.body, recursions)
		case "BackEdge":
			return mayFit(value, bodyOf(type, recursions), recursions)
		case "Record":
			return recordHeadFits(value, type)
		case "List":
		case "GenericList":
			return value[typeKeySymbol] === "List"
		case "Dictionary":
		case "GenericDictionary":
			return value[typeKeySymbol] === "Dictionary"
		case "Case":
			return value[typeKeySymbol] === `${type.choice}#${type.name}`
		case "Union":
			return type.types.some((memberType) =>
				mayFit(value, memberType, recursions),
			)
		default:
			return kindFits(value, type)
	}
}

function bodyOf(
	type: common.BackEdgeDescriptor,
	recursions: Recursions,
): common.Type {
	let body = recursions.get(type.name)

	if (body === undefined) {
		throw new Error(
			`A back edge to '${type.name}' outside its recursive Type. This is a bug in the Compiler.`,
		)
	}

	return body
}

// A Record's kind, and a distinct Type's identity before its members.
function recordHeadFits(value: AnyType, type: common.RecordType): boolean {
	if (value[typeKeySymbol] !== "Record") {
		return false
	}

	let identity = type.distinctIdentities?.[0]

	return (
		identity === undefined ||
		(value as RecordType)[distinctKeySymbol]?.includes(identity) === true
	)
}

// The Types that hold no parts, answered by the value's kind alone.
function kindFits(value: AnyType, type: TypeDescriptor): boolean {
	switch (type.kind) {
		case "Randomness":
		case "Boolean":
		case "String":
		case "Integer":
		case "Rational":
		case "Algebraic":
		case "Transcendental":
			return value[typeKeySymbol] === type.kind
		// The kind alone: what a Future answers does not exist until it runs.
		// Widened to a String, since neither kind is in `AnyType`.
		case "Future":
		case "Started":
			return String(value[typeKeySymbol]) === type.kind
		// A Function carries no Type key and its Signature is erased, so
		// callability is the whole test.
		case "Function":
			return typeof (value as unknown) === "function"
		case "Existential":
			return (value as unknown) instanceof Existential
		// A Type Parameter matches anything. Matchers are tried in order, so
		// the concrete ones narrow first.
		case "GenericUse":
		// The wildcard `case _` resolves to `Unknown`, and matches anything.
		case "Unknown":
			return true
		default:
			// A descriptor the runtime does not know is a Compiler bug.
			throw new Error(
				`Type '${type.kind}' can not be checked at runtime. This is a bug in the Compiler.`,
			)
	}
}

// The end of a Match no Handler accepted, unreachable in a Program that
// compiled clean. It names the value's Type key only, so that `type.ts` does
// not import the printer.
export function noCaseMatched(value: AnyType): never {
	let description =
		typeof (value as unknown) === "function"
			? "Function"
			: String(value[typeKeySymbol])

	throw new Error(
		`No Case of this Match matched the ${description} it was given. This is a bug in the Compiler.`,
	)
}

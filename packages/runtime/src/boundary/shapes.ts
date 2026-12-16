// What the boundary reads off a Descriptor and a value without any state of
// its own, and the refusals it words alike in every direction.

import type {
	CaseDescriptor,
	Descriptor,
	EssenceValue,
	FunctionDescriptor,
	Members as DescribedMembers,
	RuntimeBridge,
} from "./descriptor"
import { EssenceMarshalError } from "./errors"
import { unfolded } from "./recursion"
import {
	OPTIONAL_EMPTY,
	OPTIONAL_VALUE,
	type Path,
	type Step,
	spell,
} from "./rules"

// How many names an Error spells out before it starts counting.
const NAMES_SHOWN = 5

// #region Wording

// The first few names, since a wrong object may have thousands of keys.
export function quoted(names: Array<string>): string {
	let shown = names
		.slice(0, NAMES_SHOWN)
		.map((name) => `'${name}'`)
		.join(", ")

	return names.length <= NAMES_SHOWN
		? shown
		: `${shown} and ${names.length - NAMES_SHOWN} more`
}

export function count(amount: number, noun: string): string {
	return `${amount} ${noun}${amount === 1 ? "" : "s"}`
}

export function shortened(value: string): string {
	return value.length > 32 ? `${value.slice(0, 32)}…` : value
}

// #endregion

// #region Reading a Descriptor

// A Case as a host spells it, read off a value's tag without the Module path:
// `./Geometry.es#Shape#Circle` is `Shape#Circle`. The rule is `displayChoiceName`'s.
export function caseName(tag: string): string {
	let separator = tag.lastIndexOf("#")
	let choice = tag.slice(0, separator)

	return `${choice.slice(choice.lastIndexOf("#") + 1)}#${tag.slice(
		separator + 1,
	)}`
}

// What an `Optional` holds, or `null`. INVARIANT: this and `admitsAbsence`
// agree with `optionalItem` in `dts.ts`, and with `describeUnion` in the
// compiler, which collapses the pair of Cases.
export function optionalItemOf(descriptor: Descriptor): Descriptor | null {
	descriptor = unfolded(descriptor)

	switch (descriptor.kind) {
		case "optional":
			return descriptor.of
		case "case":
			return descriptor.optional && descriptor.name === "Value"
				? (descriptor.payload.item?.of ?? null)
				: null
		case "union": {
			for (let arm of descriptor.arms) {
				let item = optionalItemOf(arm)

				if (item !== null) {
					return item
				}
			}

			return null
		}
		default:
			return null
	}
}

// Whether an `Optional`'s `#Empty`, and so `undefined`, is reachable here.
export function admitsAbsence(descriptor: Descriptor): boolean {
	descriptor = unfolded(descriptor)

	switch (descriptor.kind) {
		case "optional":
			return true
		case "case":
			return descriptor.optional && descriptor.name === "Empty"
		case "union":
			return descriptor.arms.some(admitsAbsence)
		default:
			return false
	}
}

// Whether a plain object could be a value of this shape: a Record reached
// through Unions and `Optional`s. A Case's object always carries `$case`, so
// it does not count. `labelsOf` asks this.
export function admitsRecord(descriptor: Descriptor): boolean {
	switch (descriptor.kind) {
		case "record":
			return true
		// A `back` stands inside a shape this walk already met.
		case "recursive":
			return admitsRecord(unfolded(descriptor))
		case "optional":
			return admitsRecord(descriptor.of)
		case "case":
			return (
				descriptor.optional &&
				descriptor.name === "Value" &&
				descriptor.payload.item !== undefined &&
				admitsRecord(descriptor.payload.item.of)
			)
		case "union":
			return descriptor.arms.some(admitsRecord)
		default:
			return false
	}
}

// The signatures a shape declares for a Function coming out: one wraps it, none
// passes it through, and more are refused.
export function callableSignatures(
	descriptor: Descriptor | null,
): Array<FunctionDescriptor> {
	if (descriptor === null) {
		return []
	}

	descriptor = unfolded(descriptor)

	switch (descriptor.kind) {
		case "function":
			return [descriptor]
		case "union":
			return descriptor.arms.flatMap((arm) => callableSignatures(arm))
		default:
			return []
	}
}

// What a List's items were declared as, for the sake of a Function among them.
// A Union offering two Lists decides nothing, so it answers `null`.
export function listItemOf(descriptor: Descriptor | null): Descriptor | null {
	if (descriptor === null) {
		return null
	}

	descriptor = unfolded(descriptor)

	switch (descriptor.kind) {
		case "list":
			return descriptor.of
		case "union": {
			let items = descriptor.arms
				.map(listItemOf)
				.filter((item): item is Descriptor => item !== null)

			return items.length === 1 ? items[0]! : null
		}
		default:
			return null
	}
}

// A Dictionary's declared slots, under the rule `listItemOf` follows.
export function dictionaryPartsOf(
	descriptor: Descriptor | null,
): { key: Descriptor; value: Descriptor } | null {
	if (descriptor === null) {
		return null
	}

	descriptor = unfolded(descriptor)

	switch (descriptor.kind) {
		case "dictionary":
			return { key: descriptor.key, value: descriptor.value }
		case "union": {
			let candidates = descriptor.arms
				.map(dictionaryPartsOf)
				.filter(
					(parts): parts is { key: Descriptor; value: Descriptor } =>
						parts !== null,
				)

			return candidates.length === 1 ? candidates[0]! : null
		}
		default:
			return null
	}
}

export function recordMembersOf(
	descriptor: Descriptor | null,
): DescribedMembers | null {
	if (descriptor === null) {
		return null
	}

	descriptor = unfolded(descriptor)

	switch (descriptor.kind) {
		case "record":
			return descriptor.members
		case "union": {
			let candidates = descriptor.arms
				.map(recordMembersOf)
				.filter(
					(members): members is DescribedMembers => members !== null,
				)

			return candidates.length === 1 ? candidates[0]! : null
		}
		default:
			return null
	}
}

// The declared Case a value's tag names, which says whether it is a unit
// Choice's and how to wrap a Function in its payload. Both tags are the
// bundle's, as `emittedIdentity` writes them.
export function caseFor(
	descriptor: Descriptor | null,
	tag: string,
): CaseDescriptor | null {
	if (descriptor === null) {
		return null
	}

	descriptor = unfolded(descriptor)

	switch (descriptor.kind) {
		case "case":
			return descriptor.tag === tag ? descriptor : null
		case "union": {
			for (let arm of descriptor.arms) {
				let found = caseFor(arm, tag)

				if (found !== null) {
					return found
				}
			}

			return null
		}
		default:
			return null
	}
}

// What an `EssenceRational` carries, so a plain object is told from one
// without its class, which only a boundary reading Rationals ships.
export const RATIONAL_BRAND = Symbol.for("@essence-lang/runtime.rational")

// A plain object, which an Array, an `EssenceRational` and a `Map` are not,
// since each is another shape's spelling. `readCall` asks this of a labelled
// call's one Argument too.
export function plainObject(value: unknown): Record<string, unknown> | null {
	if (
		value === null ||
		typeof value !== "object" ||
		Array.isArray(value) ||
		RATIONAL_BRAND in value ||
		value instanceof Map
	) {
		return null
	}

	return value as Record<string, unknown>
}

// #endregion

// The keys the shape does not name, or `null`. The Array is built on the first,
// so a fitting value allocates nothing.
export function undeclaredOf(
	given: Record<string, unknown>,
	declared: Set<string>,
	cased: boolean,
): Array<string> | null {
	let undeclared: Array<string> | null = null

	for (let name of Object.keys(given)) {
		if (declared.has(name) || (cased && name === "$case")) {
			continue
		}

		if (undeclared === null) {
			undeclared = []
		}

		undeclared.push(name)
	}

	return undeclared
}

// Tags an object this reader built in place, rather than copying it through
// the bridge. See "Values from the bundle" in DEVELOPMENT.md. A Record declared
// as a distinct Type carries its identities, as the constructor's would. See
// "Distinct Records" in packages/runtime/DEVELOPMENT.md.
export function ownRecord(
	bridge: RuntimeBridge,
	fields: Record<string, EssenceValue>,
	distinct?: Array<string>,
): EssenceValue {
	let tagged = fields as Record<symbol, unknown>

	tagged[bridge.typeKey] = "Record"

	if (distinct !== undefined) {
		tagged[bridge.distinctKey] = distinct
	}

	return fields
}

// Whether the value carries this tag under this bundle's key. A value from
// another bundle fails, and the general walk names it.
export function hasTag(value: unknown, typeKey: symbol, tag: string): boolean {
	return (
		typeof value === "object" &&
		value !== null &&
		(value as Record<symbol, unknown>)[typeKey] === tag
	)
}

// Read through this bundle's key, so another bundle's value is no Optional.
export function isOptionalValue(value: unknown, typeKey: symbol): boolean {
	if (value === null || typeof value !== "object") {
		return false
	}

	let tag = (value as Record<symbol, unknown>)[typeKey]

	return tag === OPTIONAL_VALUE || tag === OPTIONAL_EMPTY
}

// #region Refusals

// Whether a refusal got inside the value, by a deeper path or its own mark.
// See "Reading a Union" in DEVELOPMENT.md.
export function reachedInside(
	failure: EssenceMarshalError,
	at: Path | null,
	step: Step,
): boolean {
	return failure.inside || failure.path !== spell(at, step)
}

export function undeclaredMembers(
	shown: string,
	names: Array<string>,
	at: Path | null,
	step: Step,
	inside = false,
): EssenceMarshalError {
	let where = spell(at, step)

	return new EssenceMarshalError(
		`${where}: expected ${shown}, got an object with ${
			names.length === 1 ? "a member" : "members"
		} it does not declare — ${quoted(names)}.`,
		where,
		inside,
	)
}

// An `Optional` inside an `Optional`, refused in both directions. `null` is
// no second spelling, since JSON turns `undefined` into it.
export function nestedOptional(
	at: Path | null,
	step: Step,
): EssenceMarshalError {
	let where = spell(at, step)

	return new EssenceMarshalError(
		`${where}: an Optional inside an Optional has no JavaScript spelling — both levels would be 'undefined', and '#Value(#Empty)' is not '#Empty'.`,
		where,
	)
}

// A Union of colliding bare Cases, as `bareCaseCollision` describes it. The
// fix is in the Essence source. Marked as inside, since no value could avoid
// a refusal of the shape.
export function ambiguousBareCase(
	shown: string,
	collision: string,
	at: Path | null,
	step: Step,
): EssenceMarshalError {
	let where = spell(at, step)

	return new EssenceMarshalError(
		`${where}: '${shown}' has no unambiguous JavaScript spelling — ${collision}. Wrap one side in a Record or give the Case a payload.`,
		where,
		true,
	)
}

// A bare Case written as a `$case` object, answered with the string to
// write instead.
export function objectSpelledCase(
	shown: string,
	named: string,
	at: Path | null,
	step: Step,
): EssenceMarshalError {
	let where = spell(at, step)

	return new EssenceMarshalError(
		`${where}: expected ${shown}, which crosses as the string "${named}" rather than as a '$case' object.`,
		where,
		true,
	)
}

// Work anywhere but a call's answer, which alone says when it should run.
// Marked as inside, since it refuses the shape.
export function asynchronyInsideValue(
	shown: string,
	at: Path | null,
	step: Step,
): EssenceMarshalError {
	let where = spell(at, step)

	return new EssenceMarshalError(
		`${where}: a ${shown} is work rather than a value, and work crosses only as a call's answer — inside a value there is nothing to say when it should run. Answer it from a Function, or complete it and hand the value over.`,
		where,
		true,
	)
}

// Work handed in by a host. No JavaScript value is a Future, so the advice
// differs from `asynchronyInsideValue`.
export function asynchronyFromHost(
	shown: string,
	at: Path | null,
	step: Step,
): EssenceMarshalError {
	let where = spell(at, step)

	return new EssenceMarshalError(
		`${where}: a ${shown} can not be built from a JavaScript value — a Promise is an answer that has not arrived, not a description that can be run. Work crosses INTO a Module as a callback declared to answer one, which is called at every start; pass such a Function, or hand the value over.`,
		where,
		true,
	)
}

// Work where the bundle carries no door for it. Undeclared work meets
// `asynchronyInsideValue` first, so here the Descriptor and the bundle come
// from two compiles.
export function noFutureDoor(at: Path | null, step: Step): EssenceMarshalError {
	let where = spell(at, step)

	return new EssenceMarshalError(
		`${where}: this bundle carries no asynchrony door — it was built for a boundary that names no Future and no Started, so it is not the bundle this Descriptor was written for. Build the two together: 'loadModule', a bundler plugin, or 'esc build --embed'.`,
		where,
	)
}

export function collidingCase(
	at: Path | null,
	step: Step,
	inside = false,
): EssenceMarshalError {
	let where = spell(at, step)

	return new EssenceMarshalError(
		`${where}: this Case can not be marshalled — its payload declares a member named '$case', which is the name the Case tag is carried under.`,
		where,
		inside,
	)
}

export function undecidableSignature(
	shown: string,
	at: Path | null,
	step: Step,
): EssenceMarshalError {
	let where = spell(at, step)

	return new EssenceMarshalError(
		`${where}: a Function carries no Type of its own, and ${shown} declares more than one signature it could be — which of them to marshal a call against is undecidable.`,
		where,
	)
}

// A value of a kind the bundle carries no rules for. The compiler gives a
// bundle the kinds its declared Types name, so the value came through a member
// the boundary does not name.
export function missingKind(
	kind: string,
	at: Path | null,
	step: Step,
): EssenceMarshalError {
	let where = spell(at, step)

	return new EssenceMarshalError(
		`${where}: this bundle carries no rules for ${kind} values — the boundary it was built for declares none, so one can only have reached this position through something the boundary does not name. Declare it: give the member a Type.`,
		where,
	)
}

// #endregion

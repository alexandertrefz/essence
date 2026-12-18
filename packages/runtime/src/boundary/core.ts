// The boundary's core: the rules every boundary needs, and the kinds installed
// into it. Nothing here names a kind's own rules, so a bundler leaves out every
// kind a boundary does not carry. See "Kinds" in DEVELOPMENT.md.

import { argumentPath, labelsOf, OMITTED, readCall } from "./calls"
import type {
	Descriptor,
	EssenceValue,
	FunctionDescriptor,
	// Renamed, since `Members` here names the compiled readers of a shape.
	Members as DescribedMembers,
	ModuleDescriptor,
	RuntimeBridge,
} from "./descriptor"
import { EssenceMarshalError } from "./errors"
import { unfolded } from "./recursion"
import {
	answeringNothing,
	apply,
	driven,
	type EssenceFunction,
	heldIn,
	type Inbound,
	type Members,
	OPTIONAL_EMPTY,
	OPTIONAL_VALUE,
	type Outbound,
	type Path,
	plainRules,
	recursiveRule,
	spell,
	type Step,
	type Walk,
	walker,
	within,
} from "./rules"
import {
	asynchronyFromHost,
	asynchronyInsideValue,
	callableSignatures,
	caseName,
	missingKind,
	noFutureDoor,
	ownRecord,
	plainObject,
	quoted,
	recordMembersOf,
	shortened,
	undecidableSignature,
	undeclaredMembers,
	undeclaredOf,
} from "./shapes"

export type Interpreter = {
	// An Essence value out, as the JavaScript it maps to. `path` is what an
	// Error calls the value. `expected` matters for a Function, which carries no
	// Type.
	toJS: (value: unknown, path?: string, expected?: Descriptor) => unknown
	// A JavaScript value in, as the shape it is being handed to.
	fromJS: (
		value: unknown,
		expected: Descriptor,
		path?: string,
	) => EssenceValue
	// The same two doors for a caller that crosses one shape many times. The
	// Descriptor is walked once, and the answer takes the value alone.
	compileIn: (
		expected: Descriptor,
		path?: string,
	) => (value: unknown) => EssenceValue
	compileOut: (
		expected: Descriptor,
		path?: string,
	) => (value: unknown) => unknown
	// One Essence Function as a JavaScript one. Arguments are marshalled against
	// the declared Parameters and passed by position, as every Essence call is
	// emitted.
	wrapFunction: (
		target: EssenceFunction,
		signature: FunctionDescriptor,
		name: string,
	) => (...args: Array<unknown>) => unknown
}

export type InterpreterOptions = {
	// The host's stop, the root context of every run this binding starts.
	// Aborting it stops them as `::within` and `::race` stop their losers.
	signal?: AbortSignal
}

// The kinds a core is installed with. Scalars, Records, Functions and
// recursive Types are the core's own.
export type KindName =
	| "list"
	| "dictionary"
	| "rational"
	| "optional"
	| "case"
	| "union"
	| "future"

// One kind's rules, built once against the core they are installed into.
export type Kind = {
	name: KindName
	install: (core: Core) => KindRules
}

export type KindRules = {
	// The ways in and out for a Descriptor of the kind.
	in?: (expected: Descriptor) => Inbound
	out?: (expected: Descriptor) => Outbound
	// A call's answer that is work. Only the Future kind has one.
	answerOut?: (
		expected: Extract<Descriptor, { kind: "future" | "started" }>,
	) => Outbound
	// The walk a value of the kind directs, by its tag.
	walk?: (
		value: object,
		at: Path | null,
		step: Step,
		expected: Descriptor | null,
		tag: string,
	) => Walk<unknown>
	// What a JavaScript value of the kind is, for an Error, or `null`.
	describe?: (value: unknown) => string | null
}

// What a kind reads of the core it is installed into.
export type Core = {
	bridge: RuntimeBridge
	module: ModuleDescriptor
	signal: AbortSignal | undefined
	typeKey: symbol
	compileIn: (expected: Descriptor) => Inbound
	compileOut: (expected: Descriptor) => Outbound
	compiledMembers: (members: DescribedMembers) => Members
	// The compiled way out, or the walk the value directs where a position
	// declared nothing.
	out: (expected: Descriptor | null) => Outbound
	walkJS: (
		value: unknown,
		at: Path | null,
		step: Step,
		expected: Descriptor | null,
	) => Walk<unknown>
	settledJS: (
		value: unknown,
		at: Path | null,
		step: Step,
		expected: Descriptor | null,
	) => unknown
	fieldsOf: (
		value: object,
		at: Path | null,
		step: Step,
		members: Members,
	) => Record<string, unknown>
	walkFields: (
		value: object,
		at: Path | null,
		step: Step,
		members: Members,
	) => Walk<Record<string, unknown>>
	mismatch: (
		value: unknown,
		shown: string,
		at: Path | null,
		step: Step,
	) => EssenceMarshalError
	ownCase: (
		tag: string,
		payload: Record<string, EssenceValue>,
	) => EssenceValue
}

// An interpreter a kind can still be installed into, as the boundary inside a
// bundle is, Module by Module.
export type CoreInterpreter = Interpreter & {
	carry: (kind: Kind) => void
}

// What a signature settles about a call: its labels, the readers for each
// Parameter and the answer, and each Argument's name in an Error. It is
// compiled once per signature, by `compiledCall`.
type Call = {
	arity: number
	labels: Array<string> | null
	readers: Array<Inbound>
	answer: Outbound
	positional: Array<string>
	named: Array<string>
}

// What a walking Record reads by, fixed when it is compiled.
type RecordPlan = {
	shown: string
	names: Array<string>
	rules: Array<Inbound>
	defaulted: Array<boolean>
	declared: Set<string>
	distinct: Array<string> | undefined
}

// The kind each Descriptor kind belongs to, where it is not the core's.
const descriptorKinds: Partial<Record<Descriptor["kind"], KindName>> = {
	list: "list",
	dictionary: "dictionary",
	rational: "rational",
	optional: "optional",
	case: "case",
	union: "union",
}

// What an Error calls a kind's values.
const kindWords: Record<KindName, string> = {
	list: "List",
	dictionary: "Dictionary",
	rational: "Rational",
	optional: "Optional",
	case: "Case",
	union: "Union",
	future: "Future",
}

// The kind a value's tag belongs to, where it is not the core's. `Optional`'s
// tags hold a `#` too, so they are asked first.
function kindOfTag(tag: string): KindName | null {
	switch (tag) {
		case "List":
			return "list"
		case "Dictionary":
			return "dictionary"
		case "Rational":
			return "rational"
		case OPTIONAL_VALUE:
		case OPTIONAL_EMPTY:
			return "optional"
		default:
			return tag.includes("#") ? "case" : null
	}
}

// Every Type key an interpreter in this process was built over. A value from
// another load or another bundle would otherwise read as a plain object, so a
// refusal names it as such. A Symbol described as `$type` from an unbound copy of
// the runtime counts too. Only an Error reads these.
const mintedTypeKeys = new Set<symbol>()
const TYPE_KEY_DESCRIPTION = "$type"

// The tag a value carries under a foreign Type key, or `null`. It runs only
// after a refusal.
function foreignTag(value: object, own: symbol): string | null {
	for (let key of Object.getOwnPropertySymbols(value)) {
		if (
			key !== own &&
			(mintedTypeKeys.has(key) ||
				key.description === TYPE_KEY_DESCRIPTION)
		) {
			let tag = (value as Record<symbol, unknown>)[key]

			return typeof tag === "string" ? tag : null
		}
	}

	return null
}

// A shape whose kind the core was not installed with, refused where a value
// meets it. The compiler gives a boundary every kind its Types name, so the
// Descriptor came from another compile.
function refusedKind(kind: KindName): Inbound & Outbound {
	return (_value, at, step) => {
		throw missingKind(kindWords[kind], at, step)
	}
}

// A core as the core's own rules read it: what a kind reads, and the tables
// the kinds and rules are kept in.
type CoreState = Core & {
	installed: Map<KindName, KindRules>
	describers: Array<(value: unknown) => string | null>
	// One compiled rule per Descriptor node. See "Compiled rules" in
	// DEVELOPMENT.md.
	inbound: WeakMap<Descriptor, Inbound>
	outbound: WeakMap<Descriptor, Outbound>
	// An answer reads a Future differently, so it has a table of its own.
	answers: WeakMap<Descriptor, Outbound>
	outboundMembers: WeakMap<DescribedMembers, Members>
	calls: WeakMap<FunctionDescriptor, Call>
	// Walks, since a position that declared nothing bounds no depth.
	anyOut: Outbound
}

// The members of a position that declared nothing, each read by the walk the
// value directs. It spares the loop a `null` test.
const noMembers: Members = {
	names: [],
	readers: [],
	named: new Map(),
	walks: false,
}

export function createCore(
	bridge: RuntimeBridge,
	module: ModuleDescriptor,
	options: InterpreterOptions = {},
): CoreInterpreter {
	mintedTypeKeys.add(bridge.typeKey)

	// A kind reads the core through these, each bound to this core.
	let core: CoreState = {
		bridge,
		module,
		signal: options.signal,
		typeKey: bridge.typeKey,
		compileIn: (expected) => compileIn(expected, core),
		compileOut: (expected) => compileOut(expected, core),
		compiledMembers: (members) => compiledMembers(members, core),
		out: (expected) => out(expected, core),
		walkJS: (value, at, step, expected) =>
			walkJS(value, at, step, expected, core),
		settledJS: (value, at, step, expected) =>
			settledJS(value, at, step, expected, core),
		fieldsOf: (value, at, step, members) =>
			fieldsOf(value, at, step, members, core),
		walkFields: (value, at, step, members) =>
			walkFields(value, at, step, members, core),
		mismatch: (value, shown, at, step) =>
			mismatch(value, shown, at, step, core),
		ownCase: (tag, payload) => ownCase(tag, payload, core),
		installed: new Map(),
		describers: [],
		inbound: new WeakMap(),
		outbound: new WeakMap(),
		answers: new WeakMap(),
		outboundMembers: new WeakMap(),
		calls: new WeakMap(),
		anyOut: walker((value, at, step) =>
			walkJS(value, at, step, null, core),
		),
	}

	return {
		// `undefined` and `null` both mean nothing was declared.
		toJS: (value, path = "value", expected) =>
			expected === undefined || expected === null
				? settledJS(value, null, path, null, core)
				: apply(compileOut(expected, core), value, null, path),
		fromJS: (value, expected, path = "value") =>
			apply(compileIn(expected, core), value, null, path),
		compileIn: (expected, path = "value") => {
			let read = compileIn(expected, core)

			return (value) => apply(read, value, null, path)
		},
		compileOut: (expected, path = "value") => {
			let read = compileOut(expected, core)

			return (value) => apply(read, value, null, path)
		},
		wrapFunction: (target, signature, name) =>
			wrapFunction(target, signature, name, core),
		// A kind installed twice keeps its first rules, which every shape compiled
		// so far already holds.
		carry: (kind) => {
			if (core.installed.has(kind.name)) {
				return
			}

			let rules = kind.install(core)

			core.installed.set(kind.name, rules)

			if (rules.describe !== undefined) {
				core.describers.push(rules.describe)
			}
		},
	}
}

// #region Compiling

function compileIn(expected: Descriptor, core: CoreState): Inbound {
	let compiled = core.inbound.get(expected)

	if (compiled === undefined) {
		compiled = buildIn(expected, core)
		core.inbound.set(expected, compiled)
	}

	return compiled
}

function compileOut(expected: Descriptor, core: CoreState): Outbound {
	let compiled = core.outbound.get(expected)

	if (compiled === undefined) {
		compiled = buildOut(expected, core)
		core.outbound.set(expected, compiled)
	}

	return compiled
}

// A call's answer, the one position where `Future<T>` and `Started<T>` cross,
// as a `Promise`. The rule is about the position, so it stands in front of
// `buildOut`, and every other shape goes through `compileOut`.
function compileAnswerOut(expected: Descriptor, core: CoreState): Outbound {
	if (expected.kind !== "future" && expected.kind !== "started") {
		return compileOut(expected, core)
	}

	let compiled = core.answers.get(expected)

	if (compiled === undefined) {
		let answerOut = core.installed.get("future")?.answerOut

		compiled =
			answerOut === undefined
				? refusedKind("future")
				: answerOut(expected)
		core.answers.set(expected, compiled)
	}

	return compiled
}

function out(expected: Descriptor | null, core: CoreState): Outbound {
	return expected === null ? core.anyOut : compileOut(expected, core)
}

// A Record's or payload's member readers, kept per members object. A value the
// Module built carries its members in the declared order, so a reader is found
// by comparing names. The map serves every other value.
function compiledMembers(members: DescribedMembers, core: CoreState): Members {
	let compiled = core.outboundMembers.get(members)

	if (compiled === undefined) {
		let names = Object.keys(members)
		let readers = names.map((name) => compileOut(members[name]!.of, core))
		let named = new Map<string, Outbound>()

		for (let position = 0; position < names.length; position++) {
			named.set(names[position]!, readers[position]!)
		}

		compiled = {
			names,
			readers,
			named,
			walks: readers.some((reader) => reader.walks === true),
		}
		core.outboundMembers.set(members, compiled)
	}

	return compiled
}

// A signature's half of a call, kept per signature. A Function is wrapped
// anew each time it crosses, so this work would otherwise repeat per value.
function compiledCall(signature: FunctionDescriptor, core: CoreState): Call {
	let compiled = core.calls.get(signature)

	if (compiled === undefined) {
		let parameters = signature.parameters
		let labels = labelsOf(signature)
		let positional = parameters.map((parameter, position) =>
			argumentPath(parameter.label, position, false),
		)

		compiled = {
			arity: parameters.length,
			labels,
			readers: parameters.map((parameter) =>
				parameter.lazy === true
					? heldIn(compileIn(parameter.of, core))
					: compileIn(parameter.of, core),
			),
			answer: compileAnswerOut(signature.returns, core),
			positional,
			// The same Array where no labels may be written, so `readCall`
			// can tell the two spellings apart by identity.
			named:
				labels === null
					? positional
					: parameters.map((parameter, position) =>
							argumentPath(parameter.label, position, true),
						),
		}
		core.calls.set(signature, compiled)
	}

	return compiled
}

// The rule an installed kind builds for the shape, or a refusal.
function kindRule(
	expected: Descriptor,
	direction: "in" | "out",
	core: CoreState,
): Inbound & Outbound {
	let kind = descriptorKinds[expected.kind]!
	let build = core.installed.get(kind)?.[direction]

	return build === undefined
		? refusedKind(kind)
		: (build(expected) as Inbound & Outbound)
}

// #endregion

// #region In

function ownCase(
	tag: string,
	payload: Record<string, EssenceValue>,
	core: CoreState,
): EssenceValue {
	;(payload as Record<symbol, unknown>)[core.typeKey] = tag

	return payload
}

// The way in for one shape. Whatever does not depend on the value is decided
// here, once.
function buildIn(expected: Descriptor, core: CoreState): Inbound {
	let shown = expected.shown

	switch (expected.kind) {
		case "integer": {
			let makeInteger = core.bridge.integer

			return (value, at, step) => {
				// Both kinds go in as they are, since the bridge's integer
				// constructor canonicalises either.
				if (typeof value === "bigint") {
					return makeInteger(value)
				}

				// Only a safe integer, since a larger double may already
				// have lost the value it was written as.
				if (typeof value === "number" && Number.isSafeInteger(value)) {
					return makeInteger(value)
				}

				throw mismatch(value, shown, at, step, core)
			}
		}
		case "string": {
			let makeString = core.bridge.string

			return (value, at, step) => {
				if (typeof value !== "string") {
					throw mismatch(value, shown, at, step, core)
				}

				// Normalised, because Essence compares Strings normalised,
				// and two spellings of one String must not both get in.
				return makeString(value.normalize("NFC"))
			}
		}
		case "boolean": {
			let makeBoolean = core.bridge.boolean

			return (value, at, step) => {
				if (typeof value !== "boolean") {
					throw mismatch(value, shown, at, step, core)
				}

				return makeBoolean(value)
			}
		}
		case "record":
			return buildRecordIn(expected, core)
		case "function":
			return buildCallbackIn(expected, core)
		// Work can not be built from a JavaScript value, since a `Promise`
		// describes no work and can not run again. A host hands work over as a
		// callback, which `buildCallbackIn` reads.
		case "future":
		case "started":
			return (_value, at, step) => {
				throw asynchronyFromHost(shown, at, step)
			}
		// A recursive Type reads as its body.
		case "recursive":
		case "back":
			return recursiveRule(() => compileIn(unfolded(expected), core))
		// What has no mapping, refused in the compiler's words.
		case "refused": {
			let why = expected.why

			return (_value, at, step) => {
				let where = spell(at, step)

				throw new EssenceMarshalError(`${where}: ${why}`, where)
			}
		}
		default:
			return kindRule(expected, "in", core)
	}
}

function buildRecordIn(
	expected: Extract<Descriptor, { kind: "record" }>,
	core: CoreState,
): Inbound {
	let bridge = core.bridge
	let shown = expected.shown
	let names = Object.keys(expected.members)
	let rules = names.map((name) => compileIn(expected.members[name]!.of, core))
	// The members the callee's default fills in, which a host may leave
	// out. Their absence must reach the Record as a missing key, since
	// everything downstream reads its own keys.
	let defaulted = names.map(
		(name) => expected.members[name]!.optional === true,
	)
	let count = names.length
	let declared = new Set(names)
	let readers = plainRules(rules)

	if (readers === null) {
		return walker((value, at, step) =>
			walkRecord(
				value,
				at,
				step,
				{
					shown,
					names,
					rules,
					defaulted,
					declared,
					distinct: expected.distinct,
				},
				core,
			),
		)
	}

	return (value, at, step) => {
		let given = plainObject(value)

		if (given === null) {
			throw mismatch(value, shown, at, step, core)
		}

		let fields: Record<string, EssenceValue> = {}
		let inside: Path = { at, step }
		// Keys matching the declared members in order prove at once that
		// every member is present and no other key is.
		let keys = Object.keys(given)
		let asDeclared = keys.length === count

		if (asDeclared) {
			for (let position = 0; position < count; position++) {
				if (keys[position] !== names[position]) {
					asDeclared = false

					break
				}
			}
		}

		if (asDeclared) {
			for (let position = 0; position < count; position++) {
				let name = names[position]!

				fields[name] = readers[position]!(given[name], inside, name)
			}

			return ownRecord(bridge, fields, expected.distinct)
		}

		// Otherwise each member is read from its own key, an absent key as
		// `undefined`, and the member's shape decides. So a Record from
		// JSON, which drops `undefined` keys, still crosses. A defaulted
		// member left out stays out. An own key, since a plain read of an
		// absent `toString` finds `Object.prototype`'s.
		for (let position = 0; position < count; position++) {
			let name = names[position]!
			let written = Object.hasOwn(given, name)

			if (!written && defaulted[position]) {
				continue
			}

			fields[name] = readers[position]!(
				written ? given[name] : undefined,
				inside,
				name,
			)
		}

		// Closed, unlike the Matcher a `case` narrows with, so a misspelled
		// member is refused rather than dropped. Asked after the members,
		// so a wrong member is named before an extra one.
		let undeclared = undeclaredOf(given, declared, false)

		if (undeclared !== null) {
			throw undeclaredMembers(shown, undeclared, at, step)
		}

		return ownRecord(bridge, fields, expected.distinct)
	}
}

// The walking way in for a Record whose members reach a recursive Type. It
// takes the general path of the plain rule. See "Walking a recursive Type"
// in DEVELOPMENT.md.
function* walkRecord(
	value: unknown,
	at: Path | null,
	step: Step,
	plan: RecordPlan,
	core: CoreState,
): Walk<EssenceValue> {
	let given = plainObject(value)

	if (given === null) {
		throw mismatch(value, plan.shown, at, step, core)
	}

	let fields: Record<string, EssenceValue> = {}
	let inside: Path = { at, step }
	let { names, rules } = plan

	for (let position = 0; position < names.length; position++) {
		let name = names[position]!
		let written = Object.hasOwn(given, name)

		if (!written && plan.defaulted[position]) {
			continue
		}

		let read = rules[position]!
		let held = written ? given[name] : undefined

		fields[name] = (
			read.walks === true
				? yield read(held, inside, name)
				: read(held, inside, name)
		) as EssenceValue
	}

	let undeclared = undeclaredOf(given, plan.declared, false)

	if (undeclared !== null) {
		throw undeclaredMembers(plan.shown, undeclared, at, step)
	}

	return ownRecord(core.bridge, fields, plan.distinct)
}

// A JavaScript Function as an Essence one, called by the Module. See
// "Callbacks" in DEVELOPMENT.md.
function buildCallbackIn(
	signature: FunctionDescriptor,
	core: CoreState,
): Inbound {
	let shown = signature.shown
	let count = signature.parameters.length
	let handed = signature.parameters.map((parameter) =>
		compileOut(parameter.of, core),
	)
	// A callback declared `-> Future<T>`, whose host Function is called at
	// every start of the work.
	let work = signature.returns.kind === "future" ? signature.returns : null
	let back = answeringNothing(
		(expected) => compileIn(expected, core),
		work?.of ?? signature.returns,
	)
	let makeWork = core.bridge.future

	return (value, at, step) => {
		if (typeof value !== "function") {
			throw mismatch(value, shown, at, step, core)
		}

		// Asked on arrival, while the host can still be told.
		if (work !== null && makeWork === undefined) {
			throw noFutureDoor(at, step)
		}

		let target = value as (...args: Array<unknown>) => unknown
		let arrived = spell(at, step)
		// oxlint-disable-next-line unicorn/no-new-array -- the length, as above
		let places: Array<string> = new Array(count)

		for (let position = 0; position < count; position++) {
			places[position] = within(arrived, `argument ${position + 1}`)
		}

		let answered = within(arrived, "return value")

		if (work === null) {
			return (...args: Array<EssenceValue>): EssenceValue => {
				// oxlint-disable-next-line unicorn/no-new-array -- the length, as above
				let given: Array<unknown> = new Array(count)

				for (let position = 0; position < count; position++) {
					given[position] = apply(
						handed[position]!,
						args[position],
						null,
						places[position]!,
					)
				}

				return apply(back, target(...given), null, answered)
			}
		}

		let build = makeWork!

		// The Arguments cross when the Module calls the callback, and the
		// host is called when the work starts. The run's context is not passed.
		return (...args: Array<EssenceValue>): EssenceValue => {
			// oxlint-disable-next-line unicorn/no-new-array -- the length, as above
			let given: Array<unknown> = new Array(count)

			for (let position = 0; position < count; position++) {
				given[position] = apply(
					handed[position]!,
					args[position],
					null,
					places[position]!,
				)
			}

			return build(() =>
				Promise.resolve(target(...given)).then((held) =>
					apply(back, held, null, answered),
				),
			)
		}
	}
}

// #endregion

// #region Out

// The way out for one shape: the tag is checked, and a value with another
// tag goes to `walkJS`. See "The way out" in DEVELOPMENT.md.
function buildOut(expected: Descriptor, core: CoreState): Outbound {
	let typeKey = core.typeKey

	switch (expected.kind) {
		// Always a bigint, whichever form the runtime holds.
		case "integer":
			return (value, at, step) =>
				tagged(value, "Integer", typeKey)
					? BigInt((value as { value: number | bigint }).value)
					: settledJS(value, at, step, expected, core)
		case "string":
			return (value, at, step) =>
				tagged(value, "String", typeKey)
					? (value as { value: string }).value
					: settledJS(value, at, step, expected, core)
		case "boolean":
			return (value, at, step) =>
				tagged(value, "Boolean", typeKey)
					? (value as { value: boolean }).value
					: settledJS(value, at, step, expected, core)
		case "record": {
			let members = compiledMembers(expected.members, core)

			if (members.walks) {
				return walker(function* (value, at, step): Walk<unknown> {
					return tagged(value, "Record", typeKey)
						? yield* walkFields(
								value as object,
								at,
								step,
								members,
								core,
							)
						: yield* walkJS(value, at, step, expected, core)
				})
			}

			return (value, at, step) =>
				tagged(value, "Record", typeKey)
					? fieldsOf(value as object, at, step, members, core)
					: settledJS(value, at, step, expected, core)
		}
		// A Function carries no tag, so its position's Descriptor decides.
		case "function":
			return (value, at, step) =>
				typeof value === "function"
					? wrapFunction(
							value as EssenceFunction,
							expected,
							spell(at, step),
							core,
						)
					: settledJS(value, at, step, expected, core)
		// Work anywhere but a call's answer compiles to a refusal.
		case "future":
		case "started":
			return (_value, at, step) => {
				throw asynchronyInsideValue(expected.shown, at, step)
			}
		// A Type the way in can not build still comes out by its tag.
		case "refused":
			return (value, at, step) =>
				settledJS(value, at, step, expected, core)
		case "recursive":
		case "back":
			return recursiveRule(() => compileOut(unfolded(expected), core))
		default:
			return kindRule(expected, "out", core)
	}
}

// The walk a value directs, settled at once, for a plain reader that met an
// unexpected tag.
function settledJS(
	value: unknown,
	at: Path | null,
	step: Step,
	expected: Descriptor | null,
	core: CoreState,
): unknown {
	return driven(walkJS(value, at, step, expected, core))
}

// The walk a value directs, for a position that declared nothing and for a
// compiled reader that met an unexpected tag. A kind's own tags go to the
// kind, and a kind the core was not installed with refuses them.
function* walkJS(
	value: unknown,
	at: Path | null,
	step: Step,
	expected: Descriptor | null,
	core: CoreState,
): Walk<unknown> {
	// A Function, or a Namespace emitted as a class, carries no tag. It is
	// wrapped where its position declares one signature, and passes through
	// where it declares none.
	if (typeof value === "function") {
		let signatures = callableSignatures(expected)

		if (signatures.length === 1) {
			return wrapFunction(
				value as EssenceFunction,
				signatures[0]!,
				spell(at, step),
				core,
			)
		}

		// Two signatures, and no tag to choose between them.
		if (signatures.length > 1) {
			throw undecidableSignature(expected!.shown, at, step)
		}

		return value
	}

	if (value === null || typeof value !== "object") {
		throw foreignValue(value, at, step, core)
	}

	let tag = (value as Record<symbol, unknown>)[core.typeKey]

	if (typeof tag !== "string") {
		throw foreignValue(value, at, step, core)
	}

	switch (tag) {
		case "Integer":
			return BigInt((value as { value: number | bigint }).value)
		case "String":
			return (value as { value: string }).value
		case "Boolean":
			return (value as { value: boolean }).value
		case "Record": {
			let members = recordMembersOf(expected)

			return yield* walkFields(
				value,
				at,
				step,
				members === null ? noMembers : compiledMembers(members, core),
				core,
			)
		}
		// Work inside a value, refused as at a declared position.
		case "Future":
		case "Started":
			throw asynchronyInsideValue(tag, at, step)
	}

	let kind = kindOfTag(tag)

	if (kind !== null) {
		let walk = core.installed.get(kind)?.walk

		if (walk === undefined) {
			throw missingKind(kindWords[kind], at, step)
		}

		return yield* walk(value, at, step, expected, tag)
	}

	// This Module's value with no mapping yet, such as an Algebraic, which
	// is not foreign.
	let where = spell(at, step)

	throw new EssenceMarshalError(
		`${where}: ${tag} values can not be marshalled yet.`,
		where,
	)
}

// Whether the value carries this tag under this bundle's key. A value from
// another bundle fails, and `walkJS` names it.
function tagged(value: unknown, tag: string, typeKey: symbol): boolean {
	return (
		typeof value === "object" &&
		value !== null &&
		(value as Record<symbol, unknown>)[typeKey] === tag
	)
}

// The value's own members, since a Record is structural and may hold more
// than its position names. `Object.keys` skips the Symbol Type key. A member
// the shape does not name is read by the walk the value directs.
function fieldsOf(
	value: object,
	at: Path | null,
	step: Step,
	members: Members,
	core: CoreState,
): Record<string, unknown> {
	let fields: Record<string, unknown> = {}
	let held = value as Record<string, unknown>
	let keys = Object.keys(value)
	let count = keys.length
	let declared = members.names
	let readers = members.readers
	let named = members.named
	let inside: Path = { at, step }

	for (let position = 0; position < count; position++) {
		let name = keys[position]!
		let member =
			name === declared[position]
				? readers[position]!
				: (named.get(name) ?? core.anyOut)

		// A member the shape does not name may walk, so it is applied.
		fields[name] = apply(member, held[name], inside, name)
	}

	return fields
}

// The walking twin of `fieldsOf`, for a shape whose parts walk. See
// "Walking a recursive Type" in DEVELOPMENT.md.
function* walkFields(
	value: object,
	at: Path | null,
	step: Step,
	members: Members,
	core: CoreState,
): Walk<Record<string, unknown>> {
	let fields: Record<string, unknown> = {}
	let held = value as Record<string, unknown>
	let keys = Object.keys(value)
	let { names, readers, named } = members
	let inside: Path = { at, step }

	for (let position = 0; position < keys.length; position++) {
		let name = keys[position]!
		let member =
			name === names[position]
				? readers[position]!
				: (named.get(name) ?? core.anyOut)

		fields[name] =
			member.walks === true
				? yield member(held[name], inside, name)
				: member(held[name], inside, name)
	}

	return fields
}

// #endregion

// #region Calls

// A mistake in the call's shape is an `EssenceCallError`, and one in a value
// an `EssenceMarshalError`. The answer is read against the declared return,
// so a Function answered comes back callable.
function wrapFunction(
	target: EssenceFunction,
	signature: FunctionDescriptor,
	name: string,
	core: CoreState,
): (...args: Array<unknown>) => unknown {
	let { arity, labels, readers, answer, positional, named } = compiledCall(
		signature,
		core,
	)

	return (...args: Array<unknown>): unknown => {
		let ordered = readCall(args, signature, labels, name)
		let places = ordered === args ? positional : named

		// A slot the call left out passes `undefined`, which fires the
		// emitted default. Every arity reads through this helper.
		let read = (position: number): EssenceValue =>
			ordered[position] === OMITTED
				? (undefined as unknown as EssenceValue)
				: apply(
						readers[position]!,
						ordered[position],
						null,
						places[position]!,
					)

		// The common arities are written out, since spreading an Array
		// builds a call frame, most of a small call's cost.
		if (arity === 1) {
			return apply(answer, target(read(0)), null, "return value")
		}

		if (arity === 2) {
			let first = read(0)
			let second = read(1)

			return apply(answer, target(first, second), null, "return value")
		}

		// oxlint-disable-next-line unicorn/no-new-array -- the length, as above
		let marshalled: Array<EssenceValue> = new Array(arity)

		for (let position = 0; position < arity; position++) {
			marshalled[position] = read(position)
		}

		return apply(answer, target(...marshalled), null, "return value")
	}
}

// #endregion

// #region Errors

function mismatch(
	value: unknown,
	shown: string,
	at: Path | null,
	step: Step,
	core: CoreState,
): EssenceMarshalError {
	let where = spell(at, step)

	return new EssenceMarshalError(
		`${where}: expected ${shown}, got ${describe(value, core)}.`,
		where,
	)
}

function foreignValue(
	value: unknown,
	at: Path | null,
	step: Step,
	core: CoreState,
): EssenceMarshalError {
	let where = spell(at, step)

	return new EssenceMarshalError(
		`${where}: this value did not come from this Module — ${describe(
			value,
			core,
		)}.`,
		where,
	)
}

// What the value is, in one clause, for an Error. Never the whole value,
// which may be huge. A kind names its own JavaScript values first.
function describe(value: unknown, core: CoreState): string {
	if (value === undefined) {
		return "nothing"
	}

	if (value === null) {
		return "null"
	}

	for (let describer of core.describers) {
		let described = describer(value)

		if (described !== null) {
			return described
		}
	}

	if (Array.isArray(value)) {
		return value.length === 0
			? "an empty array"
			: `an array of ${value.length} item${value.length === 1 ? "" : "s"}`
	}

	// A Promise has no own keys, and would read as an empty object.
	if (value instanceof Promise) {
		return "a Promise, which crosses only where the Module declared a Future"
	}

	// A Map has no own keys either.
	if (value instanceof Map) {
		return value.size === 0
			? "an empty Map"
			: `a Map of ${value.size} ${value.size === 1 ? "entry" : "entries"}`
	}

	switch (typeof value) {
		case "string":
			return `the string ${JSON.stringify(shortened(value))}`
		case "number":
		case "bigint":
			return `the ${typeof value} ${value}`
		case "boolean":
			return `the boolean ${value}`
		case "symbol":
			return "a symbol"
		case "function":
			return "a function"
	}

	// An Essence value of this bundle, named by its tag.
	let tag = (value as Record<symbol, unknown>)[core.typeKey]

	if (typeof tag === "string") {
		// A Case as a host reads it, `Shape#Circle`, without the Module.
		return `an Essence ${tag.includes("#") ? caseName(tag) : tag} value`
	}

	// Tagged by another copy of the runtime (`mintedTypeKeys`).
	let foreign = foreignTag(value, core.typeKey)

	if (foreign !== null) {
		return `an Essence ${foreign} value from another copy of the runtime — a previous load of this Module, or a different bundle — which this Module can not recognise`
	}

	let keys = Object.keys(value)

	return keys.length === 0
		? "an empty object"
		: `an object with ${quoted(keys)}`
}

// #endregion

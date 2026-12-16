// Cases across the boundary: a `$case` object with its payload, or the bare
// name of a unit Choice's Case. See "Members and Cases" in
// packages/compiler/src/embed/DEVELOPMENT.md.

import type { Core, Kind } from "../core"
import type {
	CaseDescriptor,
	Descriptor,
	EssenceValue,
	Fill,
	ModuleDescriptor,
} from "../descriptor"
import {
	type Inbound,
	type Members,
	type Outbound,
	type Path,
	plainRules,
	type Step,
	type Walk,
	walker,
} from "../rules"
import {
	admitsAbsence,
	caseFor,
	caseName,
	collidingCase,
	hasTag,
	nestedOptional,
	objectSpelledCase,
	optionalItemOf,
	ownRecord,
	plainObject,
	undeclaredMembers,
	undeclaredOf,
} from "../shapes"

type CasePlan = {
	shown: string
	tag: string
	bare: string
	qualified: string
	colliding: boolean
	names: Array<string>
	rules: Array<Inbound>
	fills: Array<EssenceValue | null>
	declared: Set<string>
}

export const caseKind: Kind = {
	name: "case",
	install(core) {
		let {
			bridge,
			typeKey,
			compileIn,
			compileOut,
			compiledMembers,
			fieldsOf,
			walkFields,
			mismatch,
			ownCase,
			settledJS,
			walkJS,
		} = core
		let makeCase = bridge.case
		// Every unit Choice Case the Module names, by tag. See "Bare Case
		// names" in packages/runtime/src/boundary/DEVELOPMENT.md.
		let bareCases = bareCaseNames(core.module)

		function buildCaseIn(expected: CaseDescriptor): Inbound {
			let shown = expected.shown
			let tag = expected.tag

			// A lone Case of `Optional`, as an unannotated constant infers it, read
			// by the rule the pair is read by.
			if (expected.optional) {
				if (expected.name === "Empty") {
					return (value, at, step) => {
						if (value !== undefined && value !== null) {
							throw mismatch(value, shown, at, step)
						}

						return makeCase(tag)
					}
				}

				let item = expected.payload.item

				// A `#Value` carrying nothing, or another absence, is a shape no
				// value has.
				if (item === undefined) {
					return (value, at, step) => {
						throw mismatch(value, shown, at, step)
					}
				}

				if (admitsAbsence(item.of)) {
					return (_value, at, step) => {
						throw nestedOptional(at, step)
					}
				}

				let held = compileIn(item.of)

				if (held.walks === true) {
					let read = held

					return walker(
						function* (value, at, step): Walk<EssenceValue> {
							if (value === undefined || value === null) {
								throw mismatch(value, shown, at, step)
							}

							return makeCase(tag, {
								item: (yield read(
									value,
									at,
									step,
								)) as EssenceValue,
							})
						},
					)
				}

				return (value, at, step) => {
					if (value === undefined || value === null) {
						throw mismatch(value, shown, at, step)
					}

					return makeCase(tag, { item: held(value, at, step) })
				}
			}

			// A unit Choice's Case is the string `"Up"` or `"Direction#Up"`, and no
			// object. The way out hands back one spelling, so a second object
			// spelling would not survive a round trip.
			if (expected.unitChoice) {
				let named = expected.name
				let spelled = `${expected.choice}#${expected.name}`

				return (value, at, step) => {
					if (value === named || value === spelled) {
						// No payload, so `createCase` answers the shared instance.
						return makeCase(tag)
					}

					// An object spelling gets a sentence saying what to write
					// instead. It is marked as inside, so a Union reports it.
					let given = plainObject(value)

					if (
						given !== null &&
						(given.$case === named || given.$case === spelled)
					) {
						throw objectSpelledCase(shown, named, at, step)
					}

					throw mismatch(value, shown, at, step)
				}
			}

			// The tag `toJS` writes, `Shape#Circle`, and the bare `Circle` the
			// source writes are both accepted.
			let bare = expected.name
			let qualified = `${expected.choice}#${expected.name}`
			let colliding = Object.hasOwn(expected.payload, "$case")
			let names = Object.keys(expected.payload)
			let rules = names.map((name) =>
				compileIn(expected.payload[name]!.of),
			)
			// The payload defaults, built once. A Case has no callee to fill
			// them in. See "Values from the bundle" in
			// packages/runtime/src/boundary/DEVELOPMENT.md.
			let fills = names.map((name) => {
				let fill = expected.payload[name]!.fill

				return fill === undefined ? null : buildFill(core, fill)
			})
			let count = names.length
			let declared = new Set(names)
			let readers = plainRules(rules)

			if (readers === null) {
				let plan: CasePlan = {
					shown,
					tag,
					bare,
					qualified,
					colliding,
					names,
					rules,
					fills,
					declared,
				}

				return walker((value, at, step) =>
					walkCase(core, value, at, step, plan),
				)
			}

			return (value, at, step) => {
				let given = plainObject(value)

				if (given === null) {
					throw mismatch(value, shown, at, step)
				}

				let named = given.$case

				if (named !== bare && named !== qualified) {
					throw mismatch(value, shown, at, step)
				}

				// A payload member called `$case` would collide with the tag, so it
				// is refused in both directions.
				if (colliding) {
					throw collidingCase(at, step, true)
				}

				let payload: Record<string, EssenceValue> = {}
				let inside: Path = { at, step }

				// The declared members in order, with `$case` first, as a host
				// writes it, or last, as a constructor and `toJS` build it. A match
				// proves every member present and no other key there.
				let keys = Object.keys(given)

				if (keys.length === count + 1) {
					let offset = keys[0] === "$case" ? 1 : 0
					let asDeclared = offset === 1 || keys[count] === "$case"

					if (asDeclared) {
						for (let position = 0; position < count; position++) {
							if (keys[position + offset] !== names[position]) {
								asDeclared = false

								break
							}
						}
					}

					if (asDeclared) {
						if (count === 0) {
							return makeCase(tag)
						}

						for (let position = 0; position < count; position++) {
							let name = names[position]!

							payload[name] = readers[position]!(
								given[name],
								inside,
								name,
							)
						}

						return ownCase(tag, payload)
					}
				}

				let undeclared = undeclaredOf(given, declared, true)

				if (undeclared !== null) {
					throw undeclaredMembers(shown, undeclared, at, step, true)
				}

				if (count === 0) {
					// No payload, so `createCase` answers the shared instance the
					// Module's own `#Blank` is.
					return makeCase(tag)
				}

				// Read as a Record's members are, from own keys, since a plain read of
				// an absent `toString` finds `Object.prototype`'s. A default fills a
				// member left out.
				for (let position = 0; position < count; position++) {
					let name = names[position]!
					let written = Object.hasOwn(given, name)
					let fill = fills[position]

					if (!written && fill !== null) {
						payload[name] = fill

						continue
					}

					payload[name] = readers[position]!(
						written ? given[name] : undefined,
						inside,
						name,
					)
				}

				return ownCase(tag, payload)
			}
		}

		// A Case's payload with `$case` added. A payload member called `$case`
		// would be lost under the tag, so it is refused.
		function casedFields(
			value: object,
			at: Path | null,
			step: Step,
			members: Members,
			name: string,
		): Record<string, unknown> {
			let fields = fieldsOf(value, at, step, members)

			if ("$case" in fields) {
				throw collidingCase(at, step)
			}

			fields.$case = name

			return fields
		}

		function* walkCased(
			value: object,
			at: Path | null,
			step: Step,
			members: Members,
			name: string,
		): Walk<Record<string, unknown>> {
			let fields = yield* walkFields(value, at, step, members)

			if ("$case" in fields) {
				throw collidingCase(at, step)
			}

			fields.$case = name

			return fields
		}

		// The walk the value directs, which walks where the part it reads does.
		// A plain rule there would start a stack of its own at every level.
		function walksBelow(
			expected: Descriptor,
			part: Descriptor | null,
		): Outbound {
			if (part !== null && compileOut(part).walks === true) {
				return walker((value, at, step) =>
					walkJS(value, at, step, expected),
				)
			}

			return (value, at, step) => settledJS(value, at, step, expected)
		}

		return {
			in: (expected) => buildCaseIn(expected as CaseDescriptor),
			out(described) {
				let expected = described as CaseDescriptor

				// A lone `Optional` Case is spelled by absence, which `walkJS`
				// owns, as `collectCases` leaves a Union's `Optional` arms.
				if (expected.optional) {
					return walksBelow(expected, optionalItemOf(expected))
				}

				let tag = expected.tag

				// A unit Choice's Case comes out as its name.
				if (expected.unitChoice) {
					let named = expected.name

					return (value, at, step) =>
						hasTag(value, typeKey, tag)
							? named
							: settledJS(value, at, step, expected)
				}

				// The Case's name, cut from the tag once.
				let name = caseName(tag)
				let members = compiledMembers(expected.payload)

				if (members.walks) {
					return walker(function* (value, at, step): Walk<unknown> {
						return hasTag(value, typeKey, tag)
							? yield* walkCased(
									value as object,
									at,
									step,
									members,
									name,
								)
							: yield* walkJS(value, at, step, expected)
					})
				}

				return (value, at, step) =>
					hasTag(value, typeKey, tag)
						? casedFields(value as object, at, step, members, name)
						: settledJS(value, at, step, expected)
			},
			// Whether a Case crosses as a string belongs to its Choice, which the
			// value does not carry. The declared position is asked first.
			*walk(value, at, step, expected, tag) {
				let described = caseFor(expected, tag)

				if (described !== null) {
					if (described.unitChoice) {
						return described.name
					}

					return yield* walkCased(
						value,
						at,
						step,
						compiledMembers(described.payload),
						caseName(tag),
					)
				}

				// Then the Module's table. A Case the Module never named crosses
				// as an object.
				let named = bareCases.get(tag)

				if (named !== undefined) {
					return named
				}

				return yield* walkCased(
					value,
					at,
					step,
					{ names: [], readers: [], named: new Map(), walks: false },
					caseName(tag),
				)
			},
		}
	},
}

// Every unit Choice Case the whole Descriptor names, by tag. A Choice the
// Module does not export by name still reaches a host through an export's Type.
// See "Bare Case names" in packages/runtime/src/boundary/DEVELOPMENT.md.
function bareCaseNames(module: ModuleDescriptor): Map<string, string> {
	let found = new Map<string, string>()

	for (let entry of Object.values(module.exports)) {
		switch (entry.kind) {
			case "constant":
			case "function":
				collectBareCases(entry.of, found)

				break
			case "overloaded":
				for (let overload of entry.overloads) {
					collectBareCases(overload.of, found)
				}

				break
			case "choice":
				for (let descriptor of entry.cases) {
					collectBareCases(descriptor, found)
				}

				break
			case "namespace":
				for (let property of Object.values(entry.properties)) {
					collectBareCases(property.of, found)
				}

				for (let method of Object.values(entry.methods)) {
					if (method.kind === "function") {
						collectBareCases(method.of, found)

						continue
					}

					for (let overload of method.overloads) {
						collectBareCases(overload.of, found)
					}
				}

				for (let descriptor of entry.cases ?? []) {
					collectBareCases(descriptor, found)
				}

				break
		}
	}

	return found
}

// No guard against a second visit, since a Descriptor is a tree.
function collectBareCases(
	descriptor: Descriptor,
	found: Map<string, string>,
): void {
	switch (descriptor.kind) {
		// Work is walked through, since what it answers with crosses.
		case "list":
		case "optional":
		case "future":
		case "started":
			collectBareCases(descriptor.of, found)

			return
		case "dictionary":
			collectBareCases(descriptor.key, found)
			collectBareCases(descriptor.value, found)

			return
		case "record":
			for (let member of Object.values(descriptor.members)) {
				collectBareCases(member.of, found)
			}

			return
		case "union":
			for (let arm of descriptor.arms) {
				collectBareCases(arm, found)
			}

			return
		case "case":
			if (descriptor.unitChoice) {
				found.set(descriptor.tag, descriptor.name)
			}

			for (let member of Object.values(descriptor.payload)) {
				collectBareCases(member.of, found)
			}

			return
		case "function":
			for (let parameter of descriptor.parameters) {
				collectBareCases(parameter.of, found)
			}

			collectBareCases(descriptor.returns, found)

			return
		// A `back` stands inside the body already walked.
		case "recursive":
			collectBareCases(descriptor.body, found)

			return
		default:
			return
	}
}

// A Case payload default, built once when the reader is compiled and shared.
// See "Values from the bundle" in packages/runtime/src/boundary/DEVELOPMENT.md.
function buildFill(core: Core, fill: Fill): EssenceValue {
	let bridge = core.bridge

	switch (fill.kind) {
		case "integer":
			return bridge.integer(BigInt(fill.value))
		case "rational":
			return bridge.rational(
				BigInt(fill.numerator),
				BigInt(fill.denominator),
			)
		case "string":
			return bridge.string(fill.value)
		case "boolean":
			return bridge.boolean(fill.value)
		case "list":
			return bridge.list(fill.items.map((item) => buildFill(core, item)))
		case "record":
			return ownRecord(bridge, buildFillMembers(core, fill.members))
		case "case":
			return fill.payload === null
				? bridge.case(fill.tag)
				: core.ownCase(fill.tag, buildFillMembers(core, fill.payload))
	}
}

function buildFillMembers(
	core: Core,
	members: Record<string, Fill>,
): Record<string, EssenceValue> {
	let built: Record<string, EssenceValue> = {}

	for (let [name, fill] of Object.entries(members)) {
		built[name] = buildFill(core, fill)
	}

	return built
}

// The walking ways in, for a shape whose parts reach a recursive Type. Each
// takes the general path of its plain rule, which answers what the fast path
// answers. See "Walking a recursive Type" in
// packages/runtime/src/boundary/DEVELOPMENT.md.

function* walkCase(
	core: Core,
	value: unknown,
	at: Path | null,
	step: Step,
	plan: CasePlan,
): Walk<EssenceValue> {
	let given = plainObject(value)

	if (given === null) {
		throw core.mismatch(value, plan.shown, at, step)
	}

	let named = given.$case

	if (named !== plan.bare && named !== plan.qualified) {
		throw core.mismatch(value, plan.shown, at, step)
	}

	if (plan.colliding) {
		throw collidingCase(at, step, true)
	}

	let undeclared = undeclaredOf(given, plan.declared, true)

	if (undeclared !== null) {
		throw undeclaredMembers(plan.shown, undeclared, at, step, true)
	}

	let { names, rules, fills } = plan

	if (names.length === 0) {
		return core.bridge.case(plan.tag)
	}

	let payload: Record<string, EssenceValue> = {}
	let inside: Path = { at, step }

	for (let position = 0; position < names.length; position++) {
		let name = names[position]!
		let written = Object.hasOwn(given, name)
		let fill = fills[position]

		if (!written && fill !== null) {
			payload[name] = fill!

			continue
		}

		let read = rules[position]!
		let held = written ? given[name] : undefined

		payload[name] = (
			read.walks === true
				? yield read(held, inside, name)
				: read(held, inside, name)
		) as EssenceValue
	}

	return core.ownCase(plan.tag, payload)
}

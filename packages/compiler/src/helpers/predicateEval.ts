import type { common } from "@essence-lang/interfaces"
import { reduced } from "@essence-lang/runtime/bigRational"

import {
	buildUnion,
	matchesType,
	matchesTypeWithBindings,
} from "../types/algebra"
import {
	boxedExistentialType,
	boxedItemsOf,
	type Admission,
	existentialInside,
} from "../types/existentialAdmission"
import { provenConjuncts } from "../types/predicates"
import {
	applyGenericBindings,
	type GenericBindings,
} from "../types/substitution"
import {
	genericNamesMentioned,
	isMergedLevel,
	measuredValue,
	refusedFunctionsAsHoles,
} from "../types/walks"
import { wideningInside, widenedIntegerType } from "../types/widening"
import {
	evaluatePrimitive,
	integerLiteral,
	type Literal,
	rationalLiteral,
} from "./literalPrimitives"

// Whether a written value is admitted into a refinement by deciding its
// predicate while compiling, through the standard library's primitives as
// `evaluatePrimitive` carries them out. See "Deciding a written value" in DEVELOPMENT.md.
function admittedByEvaluation(
	refinement: common.RefinementType,
	value: common.typed.ExpressionNode,
	admission: Admission,
): boolean {
	return admissionOfWrittenValue(value, admission)?.(refinement) ?? false
}

// The Type a written value is admitted at, given the Type its position asks
// for, or null where nothing was decided. Lists, Dictionaries and Records are
// asked part by part, a Function refused as a value in a part read as a hole.
// See "Containers" in DEVELOPMENT.md.
export function admittedTypeOf(
	expected: common.Type,
	value: common.typed.ExpressionNode,
	admission: Admission,
	// Whether the position binds the Type Parameters it names, as an
	// Argument's does. See "Generic refinements" in DEVELOPMENT.md.
	binds: boolean = true,
): common.Type | null {
	// Any Integer, written or not, is admitted where a Rational is declared.
	let widened = widenedIntegerType(expected, value.type, admission.widening)

	if (widened !== null) {
		return widened
	}

	// A value of a conforming Type is admitted at an `any P` in a box.
	let boxed = boxedExistentialType(expected, value.type, admission.conforms)

	if (boxed !== null) {
		return boxed
	}

	// A List or Dictionary that is not written out is boxed item by item. A
	// written one is asked part by part.
	if (
		!isWrittenContainer(value) &&
		boxedItemsOf(expected, value.type, admission.conforms) !== null
	) {
		return expected
	}

	// A literal never builds a distinct Type: only its constructor does.
	if (expected.kind === "Refinement" && expected.distinct !== undefined) {
		return null
	}

	if (expected.kind === "Refinement") {
		let asked = binds ? refinementDecidedBy(expected, value.type) : expected

		return asked !== null && admittedByEvaluation(asked, value, admission)
			? asked
			: null
	}

	if (
		expected.kind === "Dictionary" &&
		value.nodeType === "DictionaryValue"
	) {
		return admittedDictionaryTypeOf(expected, value, admission, binds)
	}

	if (expected.kind === "Record" && value.nodeType === "RecordValue") {
		return admittedRecordTypeOf(expected, value, admission, binds)
	}

	if (
		expected.kind !== "List" ||
		value.nodeType !== "ListValue" ||
		!asksAdmission(expected.itemType)
	) {
		return null
	}

	let itemTypes: Array<common.Type> = []

	for (let item of value.values.map(measuredValue)) {
		let decided = admittedTypeOf(expected.itemType, item, admission, binds)

		if (
			decided === null &&
			!fitsAsItStands(expected.itemType, item.type, binds)
		) {
			return null
		}

		itemTypes.push(decided ?? item.type)
	}

	// An empty written List decides nothing, and its `Unknown` item fits anyway.
	return itemTypes.length === 0
		? null
		: { kind: "List", itemType: buildUnion(itemTypes) }
}

function isWrittenContainer(value: common.typed.ExpressionNode): boolean {
	return (
		value.nodeType === "ListValue" ||
		value.nodeType === "DictionaryValue" ||
		value.nodeType === "Define"
	)
}

// A written Dictionary, asked as a written List is, key and value per entry.
function admittedDictionaryTypeOf(
	expected: common.DictionaryType,
	value: common.typed.DictionaryValueNode,
	admission: Admission,
	binds: boolean,
): common.Type | null {
	if (
		value.entries.length === 0 ||
		!(asksAdmission(expected.keyType) || asksAdmission(expected.valueType))
	) {
		return null
	}

	let keyTypes: Array<common.Type> = []
	let valueTypes: Array<common.Type> = []

	for (let entry of value.entries) {
		let written = measuredValue(entry.key)
		let stored = measuredValue(entry.value)
		let key = admittedTypeOf(expected.keyType, written, admission, binds)
		let held = admittedTypeOf(expected.valueType, stored, admission, binds)

		if (
			(key === null &&
				!fitsAsItStands(expected.keyType, written.type, binds)) ||
			(held === null &&
				!fitsAsItStands(expected.valueType, stored.type, binds))
		) {
			return null
		}

		keyTypes.push(key ?? written.type)
		valueTypes.push(held ?? stored.type)
	}

	return {
		kind: "Dictionary",
		keyType: buildUnion(keyTypes),
		valueType: buildUnion(valueTypes),
	}
}

// A written Record, asked member by member, so the whole still fits by the
// ordinary rules. A level a path key built is a partial, which only the merge
// can measure.
function admittedRecordTypeOf(
	expected: common.RecordType,
	value: common.typed.RecordValueNode,
	admission: Admission,
	binds: boolean,
): common.Type | null {
	if (value.merged === true || !asksAdmission(expected)) {
		return null
	}

	let admitted = admittedMembersOf(expected, value, admission, binds)

	return fitsAsItStands(expected, admitted, binds) ? admitted : null
}

// What a partial of a Record writes, as an update does, each member asked as
// a written Record's is. Where no Record is written, it is the Type the value
// has, holes included.
export function admittedPartialType(
	whole: common.RecordType,
	written: common.RecordType,
	value: common.typed.ExpressionNode | null | undefined,
	admission: Admission,
): common.RecordType {
	return value?.nodeType === "RecordValue"
		? admittedMembersOf(whole, value, admission, false)
		: (refusedFunctionsAsHoles(written) as common.RecordType)
}

// A Record Literal as its merge into a default reads it, typed by its members.
// Each written member is typed as it is admitted, however deep a path key
// reaches, so a partial Literal is measured by what it proves.
export function admittedMergeValue(
	into: common.Type | common.GenericUse,
	value: common.typed.ExpressionNode | null | undefined,
	admission: Admission,
	binds: boolean = true,
): common.typed.ExpressionNode | null | undefined {
	if (into.kind !== "Record" || value?.nodeType !== "RecordValue") {
		return value
	}

	let members: Record<string, common.typed.ExpressionNode> = {}

	for (let [name, written] of Object.entries(value.members)) {
		let slot = Object.hasOwn(into.members, name)
			? into.members[name]
			: undefined
		let member = measuredValue(written)

		if (slot === undefined) {
			members[name] = member
		} else if (isMergedLevel(member)) {
			members[name] =
				admittedMergeValue(slot, member, admission, binds) ?? member
		} else {
			let decided = admittedTypeOf(slot, member, admission, binds)

			members[name] =
				decided === null
					? member
					: ({
							...member,
							type: decided,
						} as common.typed.ExpressionNode)
		}
	}

	let memberTypes = Object.fromEntries(
		Object.entries(members).map(([name, member]) => [name, member.type]),
	)

	return { ...value, members, type: { ...value.type, members: memberTypes } }
}

// Each written member's Type, admitted where the expected Record asks for
// evidence, and otherwise as measured. A member the Record does not declare
// keeps its own Type.
function admittedMembersOf(
	expected: common.RecordType,
	value: common.typed.RecordValueNode,
	admission: Admission,
	binds: boolean,
): common.RecordType {
	let members: Record<string, common.Type> = {}

	for (let [name, written] of Object.entries(value.members)) {
		let member = measuredValue(written)
		let slot = Object.hasOwn(expected.members, name)
			? expected.members[name]
			: undefined

		members[name] =
			(slot === undefined
				? null
				: admittedTypeOf(slot, member, admission, binds)) ?? member.type
	}

	return { kind: "Record", members }
}

// Whether a part nothing was decided about fits as it stands. Where the
// position binds its Type Parameters, the part may decide them, as a
// `NonEmptyList<Integer>` decides `Item` for a `NonEmptyList<Item>` item.
function fitsAsItStands(
	expected: common.Type,
	actual: common.Type,
	binds: boolean,
): boolean {
	let parameters = genericNamesMentioned(expected)

	return binds && parameters.size > 0
		? matchesTypeWithBindings(expected, actual, {
				bindableNames: parameters,
				bindings: new Map(),
			})
		: matchesType(expected, actual)
}

// Whether a written value fits where it stands: assignable, or admitted. A
// position measuring a value against a Type it did not resolve asks this, and
// binds no Type Parameter unless told to.
export function fitsWritten(
	expected: common.Type,
	value: common.typed.ExpressionNode,
	admission: Admission,
	binds: boolean = false,
): boolean {
	return (
		matchesType(expected, value.type) ||
		admittedTypeOf(expected, value, admission, binds) !== null
	)
}

// Whether a position asks a written value anything: for evidence, or whether an
// Integer in it widens to a Rational.
export function asksAdmission(type: common.Type): boolean {
	return (
		refinementInside(type) ||
		wideningInside(type) ||
		existentialInside(type)
	)
}

// Whether a position asks a written value for evidence at all, checked before
// anything is read. Only List items, Dictionary slots and Record members are
// looked down. A Case is not: its payload is asked where it is constructed.
export function refinementInside(type: common.Type): boolean {
	return (
		type.kind === "Refinement" ||
		(type.kind === "List" && refinementInside(type.itemType)) ||
		(type.kind === "Dictionary" &&
			(refinementInside(type.keyType) ||
				refinementInside(type.valueType))) ||
		(type.kind === "Record" &&
			Object.values(type.members).some(refinementInside))
	)
}

// A written part that did not fit and the question it left unanswered. `part`
// lets a Diagnostic call a key a key.
type UnadmittedWrittenPart = {
	value: common.typed.ExpressionNode
	refinement: common.RefinementType
	part: "item" | "key" | "value"
}

// The first written part that did not answer its position's question, or null
// where the refusal is about the container itself. Each part is asked as an
// Argument's would be, so a part an inferred `Item` could take is passed over.
export function unadmittedWrittenItem(
	expected: common.Type,
	value: common.typed.ExpressionNode,
	admission: Admission,
): UnadmittedWrittenPart | null {
	let container = expected.kind === "Refinement" ? expected.base : expected

	// Entries in written order, each key before its value.
	if (
		container.kind === "Dictionary" &&
		value.nodeType === "DictionaryValue"
	) {
		for (let entry of value.entries) {
			let key = measuredValue(entry.key)
			let held = measuredValue(entry.value)

			if (!partFits(container.keyType, key, admission)) {
				return unadmittedWrittenPart(
					container.keyType,
					key,
					"key",
					admission,
				)
			}

			if (!partFits(container.valueType, held, admission)) {
				return unadmittedWrittenPart(
					container.valueType,
					held,
					"value",
					admission,
				)
			}
		}

		return null
	}

	if (
		container.kind !== "List" ||
		value.nodeType !== "ListValue" ||
		!refinementInside(container.itemType)
	) {
		return null
	}

	for (let item of value.values.map(measuredValue)) {
		if (partFits(container.itemType, item, admission)) {
			continue
		}

		return unadmittedWrittenPart(
			container.itemType,
			item,
			"item",
			admission,
		)
	}

	return null
}

// Whether a part fits as an Argument's admission takes it: admitted, or
// fitting as it stands with the call's Type Parameters bindable.
function partFits(
	slot: common.Type,
	part: common.typed.ExpressionNode,
	admission: Admission,
): boolean {
	return (
		fitsWritten(slot, part, admission, true) ||
		fitsAsItStands(slot, part.type, true)
	)
}

// The deepest thing inside a part that did not fit, named by its own word, or
// the part where the slot named a refinement. Null where the slot named none.
function unadmittedWrittenPart(
	expected: common.Type,
	part: common.typed.ExpressionNode,
	name: "item" | "key" | "value",
	admission: Admission,
): UnadmittedWrittenPart | null {
	return (
		unadmittedWrittenItem(expected, part, admission) ??
		(expected.kind === "Refinement"
			? { value: part, refinement: expected, part: name }
			: null)
	)
}

// Whether a value's Type is one the refinement's base takes, binding the
// `bindable` Type Parameters as the value decides them. Any other is fixed. A
// value outside the base is refused before its predicate is asked.
export function fitsRefinementBase(
	refinement: common.RefinementType,
	value: common.typed.ExpressionNode,
	bindable: ReadonlySet<common.GenericName>,
	admission: Admission,
): boolean {
	let parameters = [...genericNamesMentioned(refinement.base)].filter(
		(name) => bindable.has(name),
	)

	return parameters.length === 0
		? fitsWritten(refinement.base, value, admission)
		: matchesTypeWithBindings(refinement.base, value.type, {
				bindableNames: new Set(parameters),
				bindings: new Map(),
			})
}

// The admission question for many refinements, reading the value once, for a
// Method receiver. Null where the value is no Literal the table can read.
export function admissionOfWrittenValue(
	value: common.typed.ExpressionNode,
	admission: Admission,
): ((refinement: common.RefinementType) => boolean) | null {
	let literal = literalValueOf(value)

	if (literal === null) {
		return null
	}

	// The base is asked too, as a written value: `["a"]::hasItems()` says nothing
	// about a `List<Integer>` base.
	return (refinement) =>
		refinement.distinct === undefined &&
		fitsWritten(refinement.base, value, admission) &&
		provenConjuncts(refinement).every(
			(conjunct) => evaluateConjunct(conjunct, literal) === true,
		)
}

// The refinement a written value is asked about while the position's Type
// Parameters are undecided, or null where the value leaves one open. See
// "Generic refinements" in DEVELOPMENT.md.
export function refinementDecidedBy(
	refinement: common.RefinementType,
	valueType: common.Type,
): common.RefinementType | null {
	let parameters = genericNamesMentioned(refinement.base)

	// A non-generic refinement comes back as itself.
	if (parameters.size === 0) {
		return refinement
	}

	let bindings: GenericBindings = new Map()

	if (
		!matchesTypeWithBindings(refinement.base, valueType, {
			bindableNames: parameters,
			bindings,
		}) ||
		[...parameters].some((parameter) => !bindings.has(parameter))
	) {
		return null
	}

	let instantiated = applyGenericBindings(refinement, bindings)

	return instantiated.kind === "Refinement" ? instantiated : null
}

// The predicate spelled back out of its conjuncts for a Diagnostic, as each was
// written, joined as a chain. See "The literal table" in DEVELOPMENT.md.
// INVARIANT: a refinement holds at least one conjunct, so the `reduce` needs no
// seed.
export function describePredicate(refinement: common.RefinementType): string {
	return provenConjuncts(refinement)
		.map(spellConjunct)
		.reduce((chain, conjunct) => `${chain}::and(${conjunct})`)
}

function spellConjunct(conjunct: common.PredicateConjunct): string {
	let written = conjunct.spelling ?? conjunct
	let call = `@::${written.methodName}(${written.args
		.map(spellArgument)
		.join(", ")})`

	// A spelling already carries its negation in its name. Only a conjunct nobody
	// wrote prints `::negate()`.
	return conjunct.negated && conjunct.spelling === undefined
		? `${call}::negate()`
		: call
}

// An Argument as written: its scalar, after its label where it has one.
function spellArgument(
	argument: common.PredicateSpellingArgument | string | boolean,
): string {
	return typeof argument === "object"
		? `${argument.label} ${spellScalar(argument.value)}`
		: spellScalar(argument)
}

// A String Argument arrives quoted, so only a Boolean needs making into text.
function spellScalar(scalar: string | boolean): string {
	return typeof scalar === "boolean" ? String(scalar) : scalar
}

// What a written value is read as. A List or Dictionary item that is no
// literal is opaque: it counts, but answers nothing.
type LiteralValue =
	| Literal
	| { kind: "List"; items: Array<LiteralItem> }
	| { kind: "Dictionary"; entries: Array<LiteralEntry>; whole: boolean }

type LiteralItem = LiteralValue | { kind: "Opaque" }

// One written entry, each half read as a List item is.
type LiteralEntry = { key: LiteralItem; value: LiteralItem }

const OPAQUE_ITEM: LiteralItem = { kind: "Opaque" }

// The negation flag applies to the answer, so a question nothing decides stays
// undecided either way round. A scalar question is the standard library's
// primitive, carried out by `evaluatePrimitive`.
function evaluateConjunct(
	conjunct: common.PredicateConjunct,
	value: LiteralValue,
): boolean | null {
	let answer =
		value.kind === "List" || value.kind === "Dictionary"
			? collectionQuestion(conjunct, value)
			: primitiveQuestion(conjunct, value)

	return answer === null ? null : answer !== conjunct.negated
}

function primitiveQuestion(
	conjunct: common.PredicateConjunct,
	value: Literal,
): boolean | null {
	let operands: Array<Literal> = [value]

	for (let argument of conjunct.args) {
		let operand = boundLiteral(argument)

		if (operand === null) {
			return null
		}

		operands.push(operand)
	}

	let answer = evaluatePrimitive(
		conjunct.namespaceName,
		conjunct.methodName,
		operands,
	)

	return answer?.kind === "Boolean" ? answer.value : null
}

// `isEmpty` alone; `hasItems` and `hasEntries` are it negated. An update
// writing no entry leaves a Dictionary undecided, since its entries are only
// a lower bound.
function collectionQuestion(
	conjunct: common.PredicateConjunct,
	value: Extract<LiteralValue, { kind: "List" | "Dictionary" }>,
): boolean | null {
	if (
		conjunct.namespaceName !== value.kind ||
		conjunct.methodName !== "isEmpty" ||
		conjunct.args.length !== 0
	) {
		return null
	}

	if (value.kind === "List") {
		return value.items.length === 0
	}

	if (value.entries.length > 0) {
		return false
	}

	return value.whole ? true : null
}

// A conjunct keeps a bound as written. A number is digits, with a slash for a
// Rational. A String is JSON, quotes included, which tells it from digits.
function boundLiteral(scalar: string | boolean): Literal | null {
	if (typeof scalar === "boolean") {
		return { kind: "Boolean", value: scalar }
	}

	if (scalar.startsWith('"')) {
		let parsed: unknown = JSON.parse(scalar)

		return typeof parsed === "string"
			? { kind: "String", value: parsed }
			: null
	}

	let slash = scalar.indexOf("/")

	return slash === -1
		? integerLiteral(scalar)
		: rationalLiteral(scalar.slice(0, slash), scalar.slice(slash + 1))
}

// The spelling a conjunct keeps for a written Rational: its lowest terms, so
// `@::isNot(0/1)` and `@::isNot(0/2)` are one question. An unreadable pair is
// kept as written, for the Validator to refuse.
export function reducedRationalSpelling(
	numerator: string,
	denominator: string,
): string {
	let literal = rationalLiteral(numerator, denominator)

	if (literal === null) {
		return `${numerator}/${denominator}`
	}

	let parts = reduced(literal.numerator, literal.denominator)

	return `${parts.numerator}/${parts.denominator}`
}

// One bracket list's entries, each half read as an item, for a Literal and for
// an update alike.
function entriesOf(
	value: common.typed.DictionaryValueNode,
): Array<LiteralEntry> {
	return value.entries.map((entry) => ({
		key: literalValueOf(entry.key) ?? OPAQUE_ITEM,
		value: literalValueOf(entry.value) ?? OPAQUE_ITEM,
	}))
}

function literalValueOf(
	value: common.typed.ExpressionNode,
): LiteralValue | null {
	switch (value.nodeType) {
		case "IntegerValue":
			return integerLiteral(value.value)
		// A zero denominator is no Rational, and the Validator reports it.
		case "RationalValue":
			return rationalLiteral(value.numerator, value.denominator)
		case "StringValue":
			return { kind: "String", value: value.value }
		case "BooleanValue":
			return { kind: "Boolean", value: value.value }
		// Never null: the brackets say how many items there are.
		case "ListValue":
			return {
				kind: "List",
				items: value.values.map(
					(item) => literalValueOf(item) ?? OPAQUE_ITEM,
				),
			}
		// Never null, for the same reason.
		case "DictionaryValue":
			return {
				kind: "Dictionary",
				entries: entriesOf(value),
				whole: true,
			}
		// `[ages with "kim" = 7]` sets entries over a base nothing reads, so it is read
		// as those entries and marked not `whole`. `[ages with others]` merges a whole
		// Dictionary in, which says nothing countable.
		case "Combination":
			return value.type.kind === "Dictionary" &&
				value.rhs.nodeType === "DictionaryValue"
				? {
						kind: "Dictionary",
						entries: entriesOf(value.rhs),
						whole: false,
					}
				: null
		default:
			return null
	}
}

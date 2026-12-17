import type { common } from "@essence-lang/interfaces"

// The Types that have no declaration, because declarations bottom out in them.
// A Type belongs here only if no `type`, `choice` or `protocol` declaration
// could produce it; `Number` is a Union in the standard library's `Number.es`.
// Nothing compares these by identity: a consumer reads the `kind` tag.

export const booleanType: common.BooleanType = { kind: "Boolean" }
export const stringType: common.StringType = { kind: "String" }
export const integerType: common.IntegerType = { kind: "Integer" }
const rationalType: common.RationalType = { kind: "Rational" }
const algebraicType: common.AlgebraicType = { kind: "Algebraic" }
const transcendentalType: common.TranscendentalType = {
	kind: "Transcendental",
}
// The source a property test generates its values from. Its state is
// readable only by the runtime.
const randomnessType: common.RandomnessType = { kind: "Randomness" }
// A `Future` describes work that answers with its `valueType`, and a `Started`
// is one run of it in flight. The name resolves to the applied shape with an
// Unknown slot, which `Future<Integer>` fills. A bare `Future` is refused by
// `resolveIdentifierTypeDeclarationType`, so the slot never stays open.
const futureType: common.FutureType = {
	kind: "Future",
	valueType: { kind: "Unknown" },
}
const startedType: common.StartedType = {
	kind: "Started",
	valueType: { kind: "Unknown" },
}

// The open Record Type, with no members, which every Record is assignable to.
// The Record Namespace targets it, and it is the unit Type a Function answering
// nothing useful promises. See `isUnitType`.
export const recordType: common.RecordType = { kind: "Record", members: {} }

// `List` names the unapplied List Type, which `List<Item>` applies. Only a
// Matcher may write it bare, as `case List`, which tests the kind alone.
const genericListType: common.GenericListType = {
	kind: "GenericList",
	generics: [{ name: "ItemType", defaultType: { kind: "Unknown" } }],
}

// The same for `Dictionary`, which `Dictionary<Key, Value>` applies. A bare
// `Dictionary` has decided neither slot, and each is decided on its own.
const genericDictionaryType: common.GenericDictionaryType = {
	kind: "GenericDictionary",
	generics: [
		{ name: "KeyType", defaultType: { kind: "Unknown" } },
		{ name: "ValueType", defaultType: { kind: "Unknown" } },
	],
}

// The container a bare name stands for, holding Errors, or null where the
// Type is no bare container.
export function appliedContainer(type: common.Type): common.Type | null {
	switch (type.kind) {
		case "GenericList":
			return { kind: "List", itemType: { kind: "Error" } }
		case "GenericDictionary":
			return {
				kind: "Dictionary",
				keyType: { kind: "Error" },
				valueType: { kind: "Error" },
			}
		case "Future":
		case "Started":
			return type.valueType.kind === "Unknown"
				? { kind: type.kind, valueType: { kind: "Error" } }
				: null
		default:
			return null
	}
}

// The Type Scope a standard library file starts from.
export const primitiveTypes: Record<string, common.Type> = {
	Boolean: booleanType,
	String: stringType,
	Integer: integerType,
	Rational: rationalType,
	Algebraic: algebraicType,
	Transcendental: transcendentalType,
	Randomness: randomnessType,
	Future: futureType,
	Started: startedType,
	Record: recordType,
	List: genericListType,
	Dictionary: genericDictionaryType,
}

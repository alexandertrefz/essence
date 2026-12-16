import { createBoolean } from "../Boolean"
import { defineCapabilityBuilder } from "../Host"
import { createIntegerFrom } from "../Integer"
import { createRecord, type RecordType } from "../Record"
import { createString } from "../String"
import { createCase, distinctKeySymbol, typeKeySymbol } from "../type"
import { type CoreInterpreter, createCore, type Kind } from "./core"
import type { Descriptor, RuntimeBridge } from "./descriptor"

// The boundary inside a bundle: a capability the host defines, and a function
// a JavaScript file exports. Emitted code imports this module only where a
// Module names one. See "The boundary inside a bundle" in DEVELOPMENT.md.

// What a kind brings into a bundle: its rules, and the runtime constructors
// they build with. Emitted code carries each kind its Module's Types name.
export type Door = {
	kind: Kind
	bridge: Partial<RuntimeBridge>
}

// The doors every boundary needs, built from the bundle's own runtime, so
// values carry its Type key. A carried kind adds its own, so the List and
// Rational constructors are there wherever a kind reads them.
const bridge: Omit<RuntimeBridge, "list" | "rational"> &
	Partial<RuntimeBridge> = {
	typeKey: typeKeySymbol,
	distinctKey: distinctKeySymbol,
	case: createCase as RuntimeBridge["case"],
	integer: createIntegerFrom,
	string: createString,
	boolean: createBoolean,
	record: createRecord as RuntimeBridge["record"],
}

// One interpreter for the bundle, so a shape two Modules cross is compiled
// once. Its doors are not known until each Module carries its kinds.
const interpreter: CoreInterpreter = createCore(bridge as RuntimeBridge, {
	exports: {},
})

// The kinds a Module's Types name, carried before anything crosses. Each kind
// reads its constructors off the bridge when it compiles a shape.
export function carry(...doors: Array<Door>): void {
	for (let door of doors) {
		Object.assign(bridge, door.bridge)
		interpreter.carry(door.kind)
	}
}

// How the program builds `name` out of the object the JavaScript host handed
// in, against the Type the Module wrote for it.
export function defineCapability(name: string, type: Descriptor): void {
	defineCapabilityBuilder(
		name,
		(given) =>
			interpreter.fromJS(given, type, `host.${name}`) as RecordType,
	)
}

// A function a JavaScript file exports, as an Essence Function. Each call
// checks what crosses against `signature`, as a callback's are, and an answer
// declared a Future runs only when the program starts it.
export function importJavaScript(
	exported: unknown,
	signature: Descriptor,
	name: string,
): unknown {
	return interpreter.fromJS(exported, signature, name)
}

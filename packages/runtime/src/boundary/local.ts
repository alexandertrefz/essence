import { createBoolean } from "../Boolean"
import { createDictionaryFrom } from "../Dictionary"
import { complete, type Context, of, root } from "../Future"
import { defineCapabilityBuilder } from "../Host"
import { createIntegerFrom } from "../Integer"
import { createListFrom } from "../List"
import { createRational } from "../Rational"
import { createRecord, type RecordType } from "../Record"
import { createString } from "../String"
import {
	createCase,
	distinctKeySymbol,
	liveEntriesOf,
	typeKeySymbol,
} from "../type"
import type { Descriptor, RuntimeBridge } from "./descriptor"
import { createInterpreter, type Interpreter } from "./interpreter"

// The boundary inside a bundle, where the program meets JavaScript: a
// capability the host defines, and a function imported from a JavaScript file. Emitted code imports this module only where a Module
// names one. See "The boundary inside a bundle" in
// DEVELOPMENT.md.

// Every door, built from the bundle's own runtime, so values carry its Type key.
const bridge: RuntimeBridge = {
	typeKey: typeKeySymbol,
	distinctKey: distinctKeySymbol,
	case: createCase as RuntimeBridge["case"],
	integer: createIntegerFrom,
	rational: createRational as RuntimeBridge["rational"],
	string: createString,
	boolean: createBoolean,
	list: createListFrom as RuntimeBridge["list"],
	record: createRecord as RuntimeBridge["record"],
	dictionary: createDictionaryFrom as RuntimeBridge["dictionary"],
	dictionaryEntries: liveEntriesOf as RuntimeBridge["dictionaryEntries"],
	future: of as unknown as RuntimeBridge["future"],
	futureContext: root,
	futureAnswer: (work, context) =>
		complete(work as never, context as unknown as Context),
}

let interpreter: Interpreter | null = null

function interpreterOf(): Interpreter {
	interpreter ??= createInterpreter(bridge, { exports: {} })

	return interpreter
}

// How the program builds `name` out of the object the JavaScript host handed
// in, against the Type the Module wrote for it.
export function defineCapability(name: string, type: Descriptor): void {
	defineCapabilityBuilder(
		name,
		(given) =>
			interpreterOf().fromJS(given, type, `host.${name}`) as RecordType,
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
	return interpreterOf().fromJS(exported, signature, name)
}

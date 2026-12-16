// The boundary between Essence and JavaScript as a host reaches it: an
// interpreter carrying every kind, and the binding of a Module's exports.
// Nothing here may lead to the compiler. See "The interpreter" in
// DEVELOPMENT.md.

import { createCore, type Interpreter, type InterpreterOptions } from "./core"
import type {
	CaseDescriptor,
	Descriptor,
	ModuleDescriptor,
	NamespaceDescriptor,
	OverloadDescriptor,
	RuntimeBridge,
} from "./descriptor"
import { EssenceCallError } from "./errors"
import { caseKind } from "./kinds/case"
import { dictionaryKind } from "./kinds/dictionary"
import { futureKind } from "./kinds/future"
import { listKind } from "./kinds/list"
import { optionalKind } from "./kinds/optional"
import { rationalKind } from "./kinds/rational"
import { unionKind } from "./kinds/union"
import type { EssenceFunction } from "./rules"

export { labelsOf, lastRequiredIndex } from "./calls"
export type { Interpreter, InterpreterOptions } from "./core"
export { backRunSeenBy, type ListBox } from "./kinds/list"
export type { EssenceFunction } from "./rules"

// Every kind, since a host may hand over any value its Module's Types name.
const everyKind = [
	listKind,
	dictionaryKind,
	rationalKind,
	optionalKind,
	caseKind,
	unionKind,
	futureKind,
]

export function createInterpreter(
	bridge: RuntimeBridge,
	module: ModuleDescriptor,
	options: InterpreterOptions = {},
): Interpreter {
	let interpreter = createCore(bridge, module, options)

	for (let kind of everyKind) {
		interpreter.carry(kind)
	}

	return interpreter
}

// #region Binding

// The Module's exports for a host to use, and the bundle's own bindings.
export type ModuleBindings = {
	// Marshalled values, callable Functions, and Namespaces as plain objects.
	exports: Readonly<Record<string, unknown>>
	// The bundle's own bindings under the names their author wrote.
	raw: Readonly<Record<string, unknown>>
}

export type BindOptions = {
	// This bundle's Type key and value constructors. Another bundle's bridge
	// would build values this Module can not read.
	bridge: RuntimeBridge
	// The host's stop, the root of every run this binding starts.
	signal?: AbortSignal
}

type Callable = (...args: Array<unknown>) => unknown

export function bind(
	bundle: Record<string, unknown>,
	descriptor: ModuleDescriptor,
	options: BindOptions,
): ModuleBindings {
	let interpreter = createInterpreter(options.bridge, descriptor, {
		signal: options.signal,
	})
	let raw = bindRaw(bundle, descriptor)
	let exports: Record<string, unknown> = {}

	for (let [name, entry] of Object.entries(descriptor.exports)) {
		// An Overload set binds no name, so it is bound to a refusal that
		// says where its Overloads are.
		if (entry.kind === "overloaded") {
			exports[name] = overloadedCall(entry.overloads, name)

			continue
		}

		// A Choice binds nothing either, so its constructors are built here.
		if (entry.kind === "choice") {
			exports[name] = caseConstructors(entry.cases)

			continue
		}

		if (!Object.hasOwn(raw, name)) {
			continue
		}

		switch (entry.kind) {
			case "function":
				exports[name] = interpreter.wrapFunction(
					raw[name] as EssenceFunction,
					entry.of,
					name,
				)

				break
			case "namespace":
				exports[name] = bindNamespace(raw[name], entry, interpreter)

				break
			default:
				defineConstant(
					exports,
					name,
					() => raw[name],
					entry.of,
					name,
					interpreter,
				)
		}
	}

	return { exports: Object.freeze(exports), raw }
}

// The bundle's bindings under their written names, read through the emitted
// names the Descriptor carries. A name the bundle does not bind is left out
// rather than bound to `undefined`.
function bindRaw(
	bundle: Record<string, unknown>,
	descriptor: ModuleDescriptor,
): Readonly<Record<string, unknown>> {
	let raw: Record<string, unknown> = {}

	for (let [name, entry] of Object.entries(descriptor.exports)) {
		// Each Overload is bound under a name of its own, and so is each put
		// on `raw`.
		if (entry.kind === "overloaded") {
			for (let overload of entry.overloads) {
				if (overload.emitted in bundle) {
					raw[overload.name] = bundle[overload.emitted]
				}
			}

			continue
		}

		// A Choice binds nothing in the bundle, so `raw` has nothing for it.
		if (entry.kind === "choice") {
			continue
		}

		if (entry.emitted in bundle) {
			raw[name] = bundle[entry.emitted]
		}
	}

	return Object.freeze(raw)
}

// Each Case of a Choice under its name: a Function of its payload, or the value
// itself, which for a unit Choice is a string. The crossing checks, not this.
// The tag is written last.
function caseConstructors(
	cases: Array<CaseDescriptor>,
): Readonly<Record<string, unknown>> {
	let constructors: Record<string, unknown> = {}

	for (let descriptor of cases) {
		let tag = `${descriptor.choice}#${descriptor.name}`

		constructors[descriptor.name] = descriptor.unitChoice
			? descriptor.name
			: Object.keys(descriptor.payload).length === 0
				? Object.freeze({ $case: tag })
				: (payload: Record<string, unknown>) => ({
						...payload,
						$case: tag,
					})
	}

	return Object.freeze(constructors)
}

// A constant is marshalled on each read. An unmappable one then refuses only
// itself, and each read hands back a fresh value a host may change freely. The
// Descriptor is compiled once, here.
function defineConstant(
	target: Record<string, unknown>,
	key: string,
	read: () => unknown,
	descriptor: Descriptor,
	name: string,
	interpreter: Interpreter,
): void {
	let marshal = interpreter.compileOut(descriptor, name)

	Object.defineProperty(target, key, {
		get: () => marshal(read()),
		enumerable: true,
	})
}

// Only the compiler can pick an Overload, from the Argument Types. The name is
// bound to a refusal that lists the Overloads.
function overloadedCall(
	overloads: Array<OverloadDescriptor>,
	name: string,
): Callable {
	let signatures = overloads.map((overload) => `  ${overload.signature}`)

	return () => {
		throw new EssenceCallError(
			`'${name}' is overloaded, and which Overload a call means is decided by the Argument Types — which a JavaScript value does not carry. Call one of its Overloads by name instead:\n${signatures.join(
				"\n",
			)}`,
		)
	}
}

// A Namespace, emitted as a class, as a plain object of its statics. An
// instance Method takes its receiver first, as in `Point.shifted(point, 4n)`.
// Own members only, since a class inherits `name` and `call` from `Function`.
function bindNamespace(
	value: unknown,
	descriptor: NamespaceDescriptor,
	interpreter: Interpreter,
): Readonly<Record<string, unknown>> {
	let namespace = value as Record<string, unknown>
	let bound: Record<string, unknown> = {}

	// The constructors of a Choice of the same name, first, so a member the
	// Module declares replaces one.
	for (let [name, constructor] of Object.entries(
		caseConstructors(descriptor.cases ?? []),
	)) {
		bound[name] = constructor
	}

	for (let [name, property] of Object.entries(descriptor.properties)) {
		if (Object.hasOwn(namespace, property.emitted)) {
			defineConstant(
				bound,
				name,
				() => namespace[property.emitted],
				property.of,
				`${descriptor.name}.${name}`,
				interpreter,
			)
		}
	}

	for (let [name, method] of Object.entries(descriptor.methods)) {
		let qualified = `${descriptor.name}.${name}`

		if (method.kind === "overloaded") {
			bound[name] = overloadedCall(method.overloads, qualified)

			continue
		}

		if (
			Object.hasOwn(namespace, method.emitted) &&
			typeof namespace[method.emitted] === "function"
		) {
			bound[name] = interpreter.wrapFunction(
				namespace[method.emitted] as EssenceFunction,
				method.of,
				qualified,
			)
		}
	}

	return Object.freeze(bound)
}

// #endregion

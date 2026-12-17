import { describe, expect, it } from "bun:test"

import type { common } from "@essence-lang/interfaces"
import { runtimeNamespaceNames } from "@essence-lang/runtime"
import * as algebraic from "@essence-lang/runtime/Algebraic"
import * as async from "@essence-lang/runtime/Async"
import * as boolean from "@essence-lang/runtime/Boolean"
import * as calendarUnit from "@essence-lang/runtime/CalendarUnit"
import * as caseSensitivity from "@essence-lang/runtime/CaseSensitivity"
import * as clock from "@essence-lang/runtime/Clock"
import * as date from "@essence-lang/runtime/Date"
import * as dateTime from "@essence-lang/runtime/DateTime"
import * as decoder from "@essence-lang/runtime/Decoder"
import * as dictionary from "@essence-lang/runtime/Dictionary"
import * as division from "@essence-lang/runtime/Division"
import * as duration from "@essence-lang/runtime/Duration"
import * as exact from "@essence-lang/runtime/Exact"
import * as fileFailure from "@essence-lang/runtime/FileFailure"
import * as files from "@essence-lang/runtime/Files"
import * as functions from "@essence-lang/runtime/functions"
import * as future from "@essence-lang/runtime/Future"
import * as futureList from "@essence-lang/runtime/FutureList"
import * as groupedList from "@essence-lang/runtime/GroupedList"
import * as groupedNonEmptyList from "@essence-lang/runtime/GroupedNonEmptyList"
import * as http from "@essence-lang/runtime/Http"
import * as httpFailure from "@essence-lang/runtime/HttpFailure"
import * as httpMethod from "@essence-lang/runtime/HttpMethod"
import * as instant from "@essence-lang/runtime/Instant"
import * as integer from "@essence-lang/runtime/Integer"
import * as integerList from "@essence-lang/runtime/IntegerList"
import * as irrational from "@essence-lang/runtime/Irrational"
import * as json from "@essence-lang/runtime/Json"
import * as jsonFailure from "@essence-lang/runtime/JsonFailure"
import * as keyedNumberList from "@essence-lang/runtime/KeyedNumberList"
import * as list from "@essence-lang/runtime/List"
import * as month from "@essence-lang/runtime/Month"
import * as nestedList from "@essence-lang/runtime/NestedList"
import * as nestedOptional from "@essence-lang/runtime/NestedOptional"
import * as nestedResult from "@essence-lang/runtime/NestedResult"
import * as nonEmptyDictionary from "@essence-lang/runtime/NonEmptyDictionary"
import * as nonEmptyFutureList from "@essence-lang/runtime/NonEmptyFutureList"
import * as nonEmptyIntegerList from "@essence-lang/runtime/NonEmptyIntegerList"
import * as nonEmptyKeyedNumberList from "@essence-lang/runtime/NonEmptyKeyedNumberList"
import * as nonEmpty from "@essence-lang/runtime/NonEmptyList"
import * as nonEmptyNestedList from "@essence-lang/runtime/NonEmptyNestedList"
import * as nonEmptyNumberList from "@essence-lang/runtime/NonEmptyNumberList"
import * as nonEmptyRationalList from "@essence-lang/runtime/NonEmptyRationalList"
import * as nonEmptyString from "@essence-lang/runtime/NonEmptyString"
import * as nonNegativeInteger from "@essence-lang/runtime/NonNegativeInteger"
import * as nonNegativeRational from "@essence-lang/runtime/NonNegativeRational"
import * as nonZeroInteger from "@essence-lang/runtime/NonZeroInteger"
import * as nonZeroRational from "@essence-lang/runtime/NonZeroRational"
import * as normalizationForm from "@essence-lang/runtime/NormalizationForm"
import * as number from "@essence-lang/runtime/Number"
import * as numberFormat from "@essence-lang/runtime/NumberFormat"
import * as numberList from "@essence-lang/runtime/NumberList"
import * as optional from "@essence-lang/runtime/Optional"
import * as optionalList from "@essence-lang/runtime/OptionalList"
import * as ordering from "@essence-lang/runtime/Ordering"
import * as positiveInteger from "@essence-lang/runtime/PositiveInteger"
import * as positiveRational from "@essence-lang/runtime/PositiveRational"
import * as randomness from "@essence-lang/runtime/Randomness"
import * as rational from "@essence-lang/runtime/Rational"
import * as rationalList from "@essence-lang/runtime/RationalList"
import * as real from "@essence-lang/runtime/Real"
import * as record from "@essence-lang/runtime/Record"
import * as redirects from "@essence-lang/runtime/Redirects"
import * as response from "@essence-lang/runtime/Response"
import * as result from "@essence-lang/runtime/Result"
import * as resultFuture from "@essence-lang/runtime/ResultFuture"
import * as resultFutureList from "@essence-lang/runtime/ResultFutureList"
import * as resultList from "@essence-lang/runtime/ResultList"
import * as rounding from "@essence-lang/runtime/Rounding"
import * as set from "@essence-lang/runtime/Set"
import * as side from "@essence-lang/runtime/Side"
import * as signStyle from "@essence-lang/runtime/SignStyle"
import * as sortOrder from "@essence-lang/runtime/SortOrder"
import * as started from "@essence-lang/runtime/Started"
import * as stream from "@essence-lang/runtime/Stream"
import * as string from "@essence-lang/runtime/String"
import * as terminal from "@essence-lang/runtime/Terminal"
import * as time from "@essence-lang/runtime/Time"
import * as timer from "@essence-lang/runtime/Timer"
import * as timeUnit from "@essence-lang/runtime/TimeUnit"
import * as transcendental from "@essence-lang/runtime/Transcendental"
import * as weekday from "@essence-lang/runtime/Weekday"
import * as zone from "@essence-lang/runtime/Zone"

import { builtinNamespaces } from "../enricher/builtins"
import { overloadName } from "../helpers/names"
import { loadStdlib } from "../stdlib/load"
import { builtinMemberOrder } from "../stdlib/order"
import { nativeArity } from "../tools/generateNatives"

// The Rewriter imports one runtime module per builtin Namespace under the
// Namespace's own name. A spec holds these keys to `runtimeNamespaceNames`.
const runtimeModules: Record<string, Record<string, unknown>> = {
	Terminal: terminal,
	String: string,
	NonEmptyString: nonEmptyString,
	Boolean: boolean,
	Integer: integer,
	NonZeroInteger: nonZeroInteger,
	NonNegativeInteger: nonNegativeInteger,
	PositiveInteger: positiveInteger,
	Rational: rational,
	NonZeroRational: nonZeroRational,
	NonNegativeRational: nonNegativeRational,
	PositiveRational: positiveRational,
	Algebraic: algebraic,
	Transcendental: transcendental,
	Number: number,
	Irrational: irrational,
	Real: real,
	Exact: exact,
	Optional: optional,
	NestedOptional: nestedOptional,
	Result: result,
	// No natives: `flatten` is written in Essence, as `NestedOptional`'s is.
	NestedResult: nestedResult,
	Ordering: ordering,
	Side: side,
	CaseSensitivity: caseSensitivity,
	NormalizationForm: normalizationForm,
	NumberFormat: numberFormat,
	Rounding: rounding,
	SignStyle: signStyle,
	Division: division,
	SortOrder: sortOrder,
	// No natives: every Method is derived from the Choice.
	Stream: stream,
	Record: record,
	List: list,
	NestedList: nestedList,
	OptionalList: optionalList,
	ResultList: resultList,
	NonEmptyList: nonEmpty,
	NonEmptyNestedList: nonEmptyNestedList,
	IntegerList: integerList,
	RationalList: rationalList,
	NumberList: numberList,
	NonEmptyIntegerList: nonEmptyIntegerList,
	NonEmptyRationalList: nonEmptyRationalList,
	NonEmptyNumberList: nonEmptyNumberList,
	KeyedNumberList: keyedNumberList,
	NonEmptyKeyedNumberList: nonEmptyKeyedNumberList,
	Dictionary: dictionary,
	NonEmptyDictionary: nonEmptyDictionary,
	GroupedList: groupedList,
	GroupedNonEmptyList: groupedNonEmptyList,
	Randomness: randomness,
	// Both the Namespace's module and the asynchrony machinery that emitted
	// code reads as `$future`. The Namespaces for Lists of Futures re-export
	// their natives from it.
	Future: future,
	ResultFuture: resultFuture,
	FutureList: futureList,
	NonEmptyFutureList: nonEmptyFutureList,
	ResultFutureList: resultFutureList,
	// The Methods of a started run, as opposed to the work it describes.
	Started: started,
	Async: async,
	Timer: timer,
	// Reaches another host. `cli/src/resultCache.ts` refuses to cache a run
	// whose bundle carries esbuild's label for this file, so its name matters.
	Http: http,
	// No natives: its Methods are written in Essence.
	Response: response,
	// No natives: every Method is derived from the Choice.
	HttpMethod: httpMethod,
	Redirects: redirects,
	// Its Cases print in their own words, so `toString` is written rather
	// than derived.
	HttpFailure: httpFailure,
	// No natives: every Method is written in Essence.
	TimeUnit: timeUnit,
	// Natives only for the ISO 8601 form and the epoch.
	Duration: duration,
	Instant: instant,
	// The zone database, read through `Intl`.
	Zone: zone,
	// No natives: their `number` Methods are written in Essence.
	Month: month,
	Weekday: weekday,
	CalendarUnit: calendarUnit,
	// Natives for the calendar arithmetic and the ISO 8601 forms.
	Date: date,
	Time: time,
	DateTime: dateTime,
	// No natives: the standard clock's `now` is built in `Host.ts`.
	Clock: clock,
	FileFailure: fileFailure,
	// `holding`, and the host's own files, which emitted code reads as
	// `Files.standardFiles`.
	Files: files,
	// No natives: a Set is a distinct Record over a Dictionary.
	Set: set,
	Json: json,
	JsonFailure: jsonFailure,
	Decoder: decoder,
}

// The names the Simplifier emits for a declared Method: the bare name, or
// `name__overload$N` by written index, as `nativeBindings` is indexed. The
// arity comes from the generator's own `nativeArity`, so both checks agree.
function expectedExports(
	name: string,
	method: common.MethodType,
): Array<{ name: string; arity: number }> {
	if (
		method.kind === "OverloadedMethod" ||
		method.kind === "OverloadedStaticMethod"
	) {
		return method.overloads.map((overload, index) => ({
			name: overloadName(name, index),
			arity: nativeArity(overload),
		}))
	}

	return [{ name, arity: nativeArity(method) }]
}

// Which entries of a Namespace member are native. A member the loader
// recorded no binding for had no body, so it defaults to native.
function nativeFlagsFor(
	namespaceName: string,
	memberName: string,
	count: number,
): Array<boolean> {
	let bindings = loadStdlib().nativeBindings[namespaceName]

	if (bindings === undefined) {
		return Array.from({ length: count }, () => true)
	}

	return (
		bindings.methods[memberName] ??
		Array.from({ length: count }, () => true)
	)
}

describe("Builtins", () => {
	// tsc holds `natives.generated.ts` against each runtime module per
	// signature. This check groups by Namespace and covers one with no module.
	// A Namespace declared but not imported, or the reverse, calls `undefined`.
	it("registers every builtin Namespace at every site", () => {
		// A library Module's Namespace emits through the same runtime table as
		// a Prelude one.
		let declared = loadStdlib()
			.libraryNamespaces.map((namespace) => namespace.name)
			.sort()
		let imported = [...runtimeNamespaceNames].sort()
		let tabled = Object.keys(runtimeModules).sort()

		expect(imported).toEqual(declared)
		// This spec's own module table agrees with the Rewriter's list.
		expect(tabled).toEqual(imported)
	})

	// The comment on `Dictionary` in `builtinMemberOrder` lists the Method
	// names it shares with the Namespaces before it. A list in a comment goes
	// stale silently, so this holds it to the declarations.
	it("shares exactly the Method names its NOTE names", () => {
		let namespaces = new Map(
			loadStdlib().namespaces.map((namespace) => [
				namespace.name,
				namespace,
			]),
		)
		let dictionary = namespaces.get("Dictionary")

		expect(dictionary).toBeDefined()

		let mine = new Set(Object.keys(dictionary!.methods))
		let shared = new Set<string>()

		for (let name of builtinMemberOrder.slice(
			0,
			builtinMemberOrder.indexOf("Dictionary"),
		)) {
			for (let member of Object.keys(
				namespaces.get(name)?.methods ?? {},
			)) {
				if (mine.has(member)) {
					shared.add(member)
				}
			}
		}

		expect([...shared].sort()).toEqual([
			"count",
			"hasValue",
			"is",
			"isEmpty",
			"keys",
			"length",
			"map",
			"of",
			"remove",
			"removeEvery",
			"sort",
			"toString",
			"value",
			"values",
		])
	})

	// A native with no export under the name the Simplifier asks for passes
	// `essence check` and calls `undefined` at run time. An Essence-bodied
	// Method with an export is dead code. Each export's `.length` must also match
	// the declared arity.
	describe("every declared Method has a runtime implementation", () => {
		for (let namespace of builtinNamespaces()) {
			it(`implements ${namespace.name}`, () => {
				let missing: Array<string> = []
				let stale: Array<string> = []
				let wrongArity: Array<string> = []
				let runtime = runtimeModules[namespace.name] ?? {}

				for (let [name, method] of Object.entries(namespace.methods)) {
					let exports = expectedExports(name, method)
					let native = nativeFlagsFor(
						namespace.name,
						name,
						exports.length,
					)

					exports.forEach(({ name: exportName, arity }, index) => {
						let implementation = runtime[exportName]

						if (native[index] ?? true) {
							if (typeof implementation === "function") {
								// A default or rest Parameter makes
								// `Parameters<T>['length']` non-literal, which
								// tsc cannot check, so the function is asked.
								if (implementation.length !== arity) {
									wrongArity.push(
										`${namespace.name}.${exportName} takes ${implementation.length}, declares ${arity}`,
									)
								}
							} else {
								missing.push(`${namespace.name}.${exportName}`)
							}
						} else if (typeof implementation === "function") {
							stale.push(`${namespace.name}.${exportName}`)
						}
					})
				}

				let propertyBindings =
					loadStdlib().nativeBindings[namespace.name]?.properties

				for (let name of Object.keys(namespace.properties)) {
					let native = propertyBindings?.[name] ?? true

					if (native) {
						if (runtime[name] === undefined) {
							missing.push(`${namespace.name}.${name}`)
						}
					} else if (runtime[name] !== undefined) {
						stale.push(`${namespace.name}.${name}`)
					}
				}

				// Only a Namespace that binds a native needs a runtime module.
				if (missing.length > 0) {
					expect(runtimeModules[namespace.name]).toBeDefined()
				}

				expect(missing).toEqual([])
				expect(stale).toEqual([])
				expect(wrongArity).toEqual([])
			})
		}
	})

	// A free Function such as `loop` keeps a Method's promises. A native one
	// has a runtime export under its emitted name, and every one is documented.
	describe("free Functions", () => {
		// The emitted names of the native entries, which the Rewriter reads off
		// the `functions` module.
		function nativeExportNames(): Array<string> {
			let stdlib = loadStdlib()
			let names: Array<string> = []

			for (let [name, flags] of Object.entries(stdlib.functionBindings)) {
				let member = stdlib.members[name]

				if (member?.kind === "OverloadedStaticMethod") {
					flags.forEach((native, index) => {
						if (native) {
							names.push(overloadName(name, index))
						}
					})
				} else if (flags[0]) {
					names.push(name)
				}
			}

			return names
		}

		it("binds every native free Function to a runtime export", () => {
			let runtime = functions as Record<string, unknown>
			let missing = nativeExportNames().filter(
				(name) => typeof runtime[name] !== "function",
			)

			expect(missing).toEqual([])
		})

		it("documents every declared free Function", () => {
			let stdlib = loadStdlib()
			let undocumented: Array<string> = []

			for (let name of Object.keys(stdlib.functionBindings)) {
				let member = stdlib.members[name]
				let documentation =
					member?.kind === "Function" ||
					member?.kind === "OverloadedStaticMethod"
						? member.documentation
						: undefined

				if (
					documentation === undefined ||
					documentation === null ||
					typeof documentation.description !== "string" ||
					documentation.description.length === 0
				) {
					undocumented.push(name)
				}
			}

			expect(undocumented).toEqual([])
		})

		// `loop` mixes native and Essence-bodied entries, and each flag's
		// position is the `__overload$N` index the Rewriter binds by.
		it("declares loop as a partly native overloaded free Function", () => {
			let stdlib = loadStdlib()

			expect(Object.keys(stdlib.functionBindings)).toEqual(["loop"])
			expect(stdlib.functionBindings["loop"]).toEqual([
				true,
				false,
				false,
				true,
				false,
				false,
				false,
				false,
				false,
			])
			expect(stdlib.members["loop"]?.kind).toBe("OverloadedStaticMethod")
			expect(typeof functions.loop__overload$1).toBe("function")
			expect(typeof functions.loop__overload$4).toBe("function")
		})
	})

	// `Terminal`'s natives exist for their effect, and their answers do not
	// show whether they ran. So the bindings are pinned exactly.
	describe("Terminal", () => {
		it("binds exactly the native entries to the runtime", () => {
			let bindings = loadStdlib().nativeBindings["Terminal"]

			// Only the two author statics are native. A terminal's own Methods
			// are Essence, calling the Functions the host hands in.
			expect(bindings?.methods).toEqual({
				inspect: [true],
				describe: [true],
				print: [false],
				write: [false],
				readLine: [false],
				readAll: [false],
				ask: [false],
			})

			let runtime = terminal as Record<string, unknown>

			expect(typeof runtime["inspect"]).toBe("function")
			expect(typeof runtime["describe"]).toBe("function")
			expect(runtime["write"]).toBeUndefined()
			expect(runtime["readLine"]).toBeUndefined()
			expect(runtime["readAll"]).toBeUndefined()
			expect(runtime["print"]).toBeUndefined()
			expect(runtime["ask"]).toBeUndefined()
			expect(runtime["write__overload$1"]).toBeUndefined()
			expect(runtime["write__overload$2"]).toBeUndefined()
		})
	})

	// Hover and Signature Help show these descriptions, so an undocumented
	// Method would show a blank tooltip.
	describe("every declared Method carries documentation", () => {
		for (let namespace of builtinNamespaces()) {
			it(`documents ${namespace.name}`, () => {
				let undocumented: Array<string> = []

				for (let [name, method] of Object.entries(namespace.methods)) {
					let documentation = method.documentation

					if (
						documentation === undefined ||
						documentation === null ||
						typeof documentation.description !== "string" ||
						documentation.description.length === 0
					) {
						undocumented.push(`${namespace.name}::${name}`)
					}
				}

				expect(undocumented).toEqual([])
			})
		}
	})
})

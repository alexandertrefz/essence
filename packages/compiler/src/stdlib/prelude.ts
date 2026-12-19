import type { common } from "@essence-lang/interfaces"

import { throughSnapshot } from "../cache/snapshot"
import { overloadName } from "../helpers/names"
import {
	defaultOptimiserOptions,
	optimise,
	type OptimiserOptions,
	optimiserOptionsKey,
	withoutCoverage,
} from "../optimiser/index"
import type {
	Prelude,
	PreludeFreeFunction,
	PreludeNamespace,
} from "../rewriter/prelude"
import { simplify } from "../simplifier/index"
import {
	isCanonicalStdlib,
	loadStdlib,
	type NativeBindings,
	type Stdlib,
} from "./load"

// The back half of the standard library's pipeline. Its bodies are
// simplified and optimised under a Program's options, once per process and
// options, and handed to the rewriter as its prelude.
// See "The standard library prelude" in packages/compiler/src/rewriter/DEVELOPMENT.md.

type StdlibArtifacts = {
	namespaces: Array<PreludeNamespace>
	freeFunctions: Array<PreludeFreeFunction>
}

// The names a Namespace declares both as a Method and as a static Property.
// Only bodied members reach the typed node, so this reads `nativeBindings`.
// See "Const names" in packages/compiler/src/rewriter/DEVELOPMENT.md.
function clashingMemberNames(
	node: common.typedSimple.NamespaceDefinitionStatementNode,
	nativeBindings: NativeBindings,
): Array<string> {
	let bindings = nativeBindings[node.name.name]

	let methodNames = new Set(Object.keys(bindings?.methods ?? node.methods))

	return Object.keys(bindings?.properties ?? node.properties).filter((name) =>
		methodNames.has(name),
	)
}

function buildStdlibArtifacts(
	stdlib: Stdlib,
	options: OptimiserOptions,
): StdlibArtifacts {
	let namespaces: Array<PreludeNamespace> = []
	let freeFunctions: Array<PreludeFreeFunction> = []

	for (let [index, typedProgram] of stdlib.typedPrograms.entries()) {
		let filePath = stdlib.typedProgramPaths[index]!
		// The Language Server and the tests read these typed Programs too,
		// and the copy keeps the prelude from sharing any object with them.
		let program = optimise(simplify(structuredClone(typedProgram)), options)

		for (let node of program.implementation.nodes) {
			// A bodied free Function, named as its call sites resolve it:
			// `<name>__overload$N` for an `overload function` entry. A native
			// one has no typed node and never reaches here.
			if (node.nodeType === "FunctionStatement") {
				freeFunctions.push({ name: node.name.name, node, filePath })

				continue
			}

			// A Protocol's provided Methods become one const each, shared by
			// every conformer. The Protocol poses as a Namespace, since the
			// emission reads only a name and bodied Methods.
			if (node.nodeType === "ProtocolDeclarationStatement") {
				if (Object.keys(node.methods).length > 0) {
					namespaces.push({
						name: node.name.name,
						protocol: true,
						identity: node.identity,
						filePath,
						node: {
							nodeType: "NamespaceDefinitionStatement",
							name: node.name,
							properties: {},
							methods: node.methods,
							nativeShims: [],
							type: {
								kind: "Namespace",
								name: node.name.name,
								targetType: null,
								generics: [],
								properties: {},
								methods: {},
							},
							position: node.position,
						},
					})
				}

				continue
			}

			if (node.nodeType !== "NamespaceDefinitionStatement") {
				continue
			}

			// A Method and a static Property of one Namespace would share a
			// const, and every call of the Method would read the Property.
			// See "Const names" in packages/compiler/src/rewriter/DEVELOPMENT.md.
			let shadowedMethods = clashingMemberNames(
				node,
				stdlib.nativeBindings,
			)

			if (shadowedMethods.length > 0) {
				throw new Error(
					`The standard library Namespace '${node.name.name}' spells the static ${
						shadowedMethods.length === 1 ? "Property" : "Properties"
					} ${shadowedMethods.map((name) => `'${name}'`).join(", ")} exactly like a Method of its own, and the two are emitted under the one const — rename one of them`,
				)
			}

			// A wholly native Namespace arrives with no members and has no
			// const to contribute. A static Property with a value, or a native
			// shim, is enough to keep it.
			if (
				Object.keys(node.methods).length === 0 &&
				Object.keys(node.properties).length === 0 &&
				node.nativeShims.length === 0
			) {
				continue
			}

			namespaces.push({ name: node.name.name, node, filePath })
		}
	}

	return { namespaces, freeFunctions }
}

// The prelude's Namespaces, built uncached. It takes the whole `Stdlib`
// because `clashingMemberNames` reads the loader's `nativeBindings`.
export function buildStdlibPrelude(
	stdlib: Stdlib,
	options: OptimiserOptions = defaultOptimiserOptions,
): Array<PreludeNamespace> {
	return buildStdlibArtifacts(stdlib, options).namespaces
}

// The prelude for a Program optimised under `options`, kept per `Stdlib`
// object and per `optimiserOptionsKey`. Coverage is removed first: the
// standard library is never instrumented, so a coverage run shares its
// prelude with a plain one.
// See "Caching the prelude" in packages/compiler/src/rewriter/DEVELOPMENT.md.
export function stdlibPrelude(
	options: OptimiserOptions = defaultOptimiserOptions,
): Prelude {
	let stdlib = loadStdlib()
	let key = optimiserOptionsKey(withoutCoverage(options))

	if (cache === null || cache.stdlib !== stdlib) {
		cache = { stdlib, preludes: new Map() }
	}

	let prelude = cache.preludes.get(key)

	if (prelude === undefined) {
		let artifacts = snapshotStdlibArtifacts(
			stdlib,
			withoutCoverage(options),
		)

		prelude = {
			...artifacts,
			nativeFreeFunctions: nativeFreeFunctionsOf(stdlib),
		}
		cache.preludes.set(key, prelude)
	}

	return prelude
}

let cache: { stdlib: Stdlib; preludes: Map<string, Prelude> } | null = null

// The shape a snapshot must have before it is believed, as `isStdlib` checks
// for the loader's. The snapshot key answers for the nodes inside.
function isStdlibArtifacts(value: unknown): boolean {
	let artifacts = value as StdlibArtifacts

	return (
		typeof artifacts === "object" &&
		artifacts !== null &&
		Array.isArray(artifacts.namespaces) &&
		Array.isArray(artifacts.freeFunctions)
	)
}

// The artifacts kept between processes, for the canonical library only.
// See "Caching the prelude" in packages/compiler/src/rewriter/DEVELOPMENT.md.
function snapshotStdlibArtifacts(
	stdlib: Stdlib,
	options: OptimiserOptions,
): StdlibArtifacts {
	if (!isCanonicalStdlib(stdlib)) {
		return buildStdlibArtifacts(stdlib, options)
	}

	return throughSnapshot<StdlibArtifacts>({
		kind: "prelude",
		variant: optimiserOptionsKey(options),
		isValid: isStdlibArtifacts,
		build: () => buildStdlibArtifacts(stdlib, options),
	})
}

// The native free Functions, which the Rewriter reads off the runtime
// `functions` module.
function nativeFreeFunctionsOf(stdlib: Stdlib): ReadonlySet<string> {
	let names = new Set<string>()

	for (let [name, flags] of Object.entries(stdlib.functionBindings)) {
		let member = stdlib.members[name]

		if (member?.kind === "OverloadedStaticMethod") {
			flags.forEach((native, index) => {
				if (native) {
					names.add(overloadName(name, index))
				}
			})
		} else if (flags[0]) {
			names.add(name)
		}
	}

	return names
}

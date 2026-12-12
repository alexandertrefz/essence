import {
	type AnyEntry,
	type AnyReach,
	type Bindings,
	bind,
	build,
	type ChooseMap,
	type NodeLike,
	type Place,
	type Table,
} from "./table"

// The third walk a table serves: a node rebuilt with each child mapped, which
// shares every part no map changed. See "Child maps" in DEVELOPMENT.md.

type MapNode = (node: NodeLike, state: unknown) => NodeLike

// Maps every item in order, but copies only once an item changed.
function mapArray<Value>(
	values: Array<Value>,
	map: (value: Value, state: unknown) => Value,
	state: unknown,
): Array<Value> {
	let mapped: Array<Value> | undefined

	for (let index = 0; index < values.length; index++) {
		let value = values[index]!
		let result = map(value, state)

		if (mapped === undefined) {
			if (result === value) {
				continue
			}

			mapped = values.slice(0, index)
		}

		mapped.push(result)
	}

	return mapped ?? values
}

// Keeps the insertion order, which the runtime's Record equality and printer
// read off an emitted literal.
function mapRecord<Value>(
	members: Record<string, Value>,
	map: (value: Value, state: unknown) => Value,
	state: unknown,
): Record<string, Value> {
	let names = Object.keys(members)
	let mapped: Record<string, Value> | undefined

	for (let index = 0; index < names.length; index++) {
		let name = names[index]!
		let value = members[name]!
		let result = map(value, state)

		if (mapped === undefined) {
			if (result === value) {
				continue
			}

			mapped = {}

			for (let earlier = 0; earlier < index; earlier++) {
				let earlierName = names[earlier]!

				mapped[earlierName] = members[earlierName]!
			}
		}

		mapped[name] = result
	}

	return mapped ?? members
}

type Compiling = {
	choose: ChooseMap
	kind: string
	bindings: Bindings
}

// The Expression that maps `value`, the field at `place`, or null where the
// choice maps nothing there.
function mappedSource(
	reach: Exclude<AnyReach, "skip">,
	place: Place,
	label: string,
	compiling: Compiling,
): string | null {
	let { bindings } = compiling

	if (reach === "node" || reach === "nodes" || reach === "values") {
		let choice = compiling.choose(compiling.kind, place)

		if (choice === null) {
			return null
		}

		if ("list" in choice) {
			if (reach !== "nodes") {
				throw new Error(
					`'${compiling.kind}.${place.field}' holds no Array to map whole.`,
				)
			}

			return `${bind(bindings, choice.list)}(value, state)`
		}

		let child = bind(bindings, choice.child)

		if (reach === "node") {
			return `${child}(value, state)`
		}

		let each = bind(bindings, reach === "nodes" ? mapArray : mapRecord)

		return `${each}(value, ${child}, state)`
	}

	if ("custom" in reach) {
		if (reach.map === undefined) {
			throw new Error(
				`The custom reach of '${compiling.kind}.${place.field}' has no map.`,
			)
		}

		let map = reach.map(compiling.choose, compiling.kind, place)

		return map === null ? null : `${bind(bindings, map)}(value, state)`
	}

	let container = place.container ?? place.field
	let entry =
		"each" in reach
			? reach.each
			: "values" in reach
				? reach.values
				: reach.fields
	let compiled = compileMapEntry(
		entry,
		container,
		`${label}.${place.field}`,
		compiling,
	)

	if (compiled === null) {
		return null
	}

	let mapEntry = bind(bindings, compiled)

	if ("fields" in reach) {
		return `${mapEntry}(value, state)`
	}

	let each = bind(bindings, "each" in reach ? mapArray : mapRecord)

	return `${each}(value, ${mapEntry}, state)`
}

// One entry compiled to a function that rebuilds the node or container it
// describes. Null where nothing it reaches is mapped, so its owner leaves the
// field alone.
function compileMapEntry(
	entry: object,
	container: string | undefined,
	label: string,
	compiling: Compiling,
): MapNode | null {
	let bindings: Bindings = { names: [], values: [] }
	let inner: Compiling = { ...compiling, bindings }
	let statements: Array<string> = []

	for (let [field, reach] of Object.entries(entry as AnyEntry)) {
		if (reach === "skip") {
			continue
		}

		let mapped = mappedSource(reach, { field, container }, label, inner)

		if (mapped !== null) {
			let name = JSON.stringify(field)

			statements.push(
				`value = owner[${name}]`,
				`if (value != null) { mapped = ${mapped}; if (mapped !== value) { if (copy === undefined) copy = { ...owner }; copy[${name}] = mapped } }`,
			)
		}
	}

	if (statements.length === 0) {
		return null
	}

	return build(bindings, `${label}.map`, "owner, state", [
		"let value, mapped, copy",
		...statements,
		"return copy === undefined ? owner : copy",
	])
}

// One entry of a custom reach compiled as a map, for a reach whose items have
// entries of their own. Null where nothing it reaches is mapped.
export function compileCustomMap(
	entry: object,
	container: string,
	label: string,
	choose: ChooseMap,
	kind: string,
): MapNode | null {
	return compileMapEntry(entry, container, label, {
		choose,
		kind,
		bindings: { names: [], values: [] },
	})
}

export { mapArray }

// One map over every kind of a table: a `switch` on the `nodeType`, and on
// the `kind` of a kind told apart by them. `choose` is asked for every Place
// once, here. `tree` names the tree in each function's label.
export function childMap<Node extends NodeLike, ByKind extends string>(
	table: Table<Node, ByKind>,
	tree: string,
	choose: ChooseMap,
): <Mapped extends Node>(node: Mapped, state: unknown) => Mapped {
	let bindings: Bindings = { names: [], values: [] }
	let call = (kind: string, entry: object, label: string) => {
		let compiled = compileMapEntry(entry, undefined, label, {
			choose,
			kind,
			bindings,
		})

		return compiled === null
			? "return node"
			: `return ${bind(bindings, compiled)}(node, state)`
	}
	let cases = Object.entries(table as Record<string, object>).map(
		([nodeType, entry]) => {
			let label = `${tree}/${nodeType}`

			if (!("kinds" in entry)) {
				return `case ${JSON.stringify(nodeType)}: ${call(nodeType, entry, label)}`
			}

			let kinds = Object.entries(
				entry.kinds as Record<string, object>,
			).map(
				([kind, kindEntry]) =>
					`case ${JSON.stringify(kind)}: ${call(nodeType, kindEntry, `${label}.${kind}`)}`,
			)

			return `case ${JSON.stringify(nodeType)}: switch (node.kind) { ${kinds.join("\n")} } break`
		},
	)

	return build(bindings, `${tree}/map`, "node, state", [
		"switch (node.nodeType) {",
		...cases,
		"}",
		"throw new Error(`No child table entry for '${node.nodeType}'.`)",
	])
}

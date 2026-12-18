import { describe, expect, it } from "bun:test"

import type { common } from "@essence-lang/interfaces"

import {
	bindsName,
	type DeclarationDemand,
	type ScopeTable,
	withDeclarationDemands,
} from "../enricher/declarationDemand"
import { topLevelScope } from "../enricher/index"
import { childScope } from "../enricher/scope"

const countType: common.Type = { kind: "Integer" }

describe("Declaration demand", () => {
	it("should not ask the demand for a name the Scope binds", () => {
		let scope = childScope(topLevelScope())
		let asked: Array<string> = []

		scope.types["Count"] = countType

		withDeclarationDemands(
			new Map([[scope, (_table, name) => asked.push(name)]]),
			() => expect(bindsName(scope, "type", "Count")).toBe(true),
		)

		expect(asked).toEqual([])
	})

	it("should read the table again once the demand has bound the name", () => {
		let scope = childScope(topLevelScope())
		let asked: Array<[ScopeTable, string]> = []
		let demand: DeclarationDemand = (table, name) => {
			asked.push([table, name])
			scope.types[name] = countType
		}

		withDeclarationDemands(new Map([[scope, demand]]), () =>
			expect(bindsName(scope, "type", "Count")).toBe(true),
		)

		expect(asked).toEqual([["type", "Count"]])
	})

	it("should miss a name the demand does not bind", () => {
		let scope = childScope(topLevelScope())

		withDeclarationDemands(new Map([[scope, () => undefined]]), () =>
			expect(bindsName(scope, "protocol", "Shape")).toBe(false),
		)
	})

	it("should ask nothing once the hoist has ended", () => {
		let scope = childScope(topLevelScope())
		let asked: Array<string> = []

		withDeclarationDemands(
			new Map([[scope, (_table, name) => asked.push(name)]]),
			() => undefined,
		)

		expect(bindsName(scope, "value", "total")).toBe(false)
		expect(asked).toEqual([])
	})

	it("should put back the demand of an enclosing hoist", () => {
		let scope = childScope(topLevelScope())
		let asked: Array<string> = []

		withDeclarationDemands(
			new Map([[scope, () => asked.push("outer")]]),
			() => {
				withDeclarationDemands(
					new Map([[scope, () => asked.push("inner")]]),
					() => bindsName(scope, "value", "total"),
				)

				bindsName(scope, "value", "total")
			},
		)

		expect(asked).toEqual(["inner", "outer"])
	})

	it("should put back the enclosing demand when the work throws", () => {
		let scope = childScope(topLevelScope())
		let asked: Array<string> = []

		withDeclarationDemands(
			new Map([[scope, () => asked.push("outer")]]),
			() => {
				expect(() =>
					withDeclarationDemands(
						new Map([[scope, () => asked.push("inner")]]),
						() => {
							throw new Error("refused")
						},
					),
				).toThrow("refused")

				bindsName(scope, "value", "total")
			},
		)

		expect(asked).toEqual(["outer"])
	})
})

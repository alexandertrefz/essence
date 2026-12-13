import type { parser } from "@essence-lang/interfaces"

// A Matcher's alternatives, written out at its top.
// See "Alternatives" in packages/compiler/src/enricher/DEVELOPMENT.md.

export type SingleMatcher = Exclude<parser.MatcherNode, parser.OrMatcherNode>

type ValueAlternative = parser.LiteralMatcherValueNode | parser.CaseMatcherNode

type Destructuring = parser.PatternNode | parser.ListPatternNode

type ListItem = parser.ListPatternNode["items"][number]

// The most alternatives one Matcher may stand for once written out. Each
// becomes a Handler of its own, so the body is emitted once per alternative.
export const alternativeLimit = 64

// Whether a Matcher lists alternatives anywhere, at its top or below it.
export function hasAlternatives(matcher: parser.MatcherNode): boolean {
	return expandAlternatives(matcher).alternatives.length > 1
}

// A Matcher as the alternatives of its top, none of which lists any. Nested
// alternatives multiply out: `{ a = 1 | 2, b = 3 | 4 }` stands for four. A
// part with no alternatives is shared, not copied. Past `alternativeLimit`
// the list is cut short and `truncated` says so.
export function expandAlternatives(matcher: parser.MatcherNode): {
	alternatives: Array<SingleMatcher>
	truncated: boolean
} {
	let expansion = new Expansion()
	let alternatives = expansion.matcher(matcher)

	return { alternatives, truncated: expansion.truncated }
}

class Expansion {
	truncated = false

	matcher(node: parser.MatcherNode): Array<SingleMatcher> {
		switch (node.nodeType) {
			case "OrMatcher":
				return this.capped(
					node.alternatives.flatMap((alternative) =>
						this.matcher(alternative),
					),
				)
			case "Pattern":
				return this.pattern(node)
			case "ListPattern":
				return this.listPattern(node)
			case "CaseMatcher":
				return this.caseMatcher(node)
			default:
				return [node]
		}
	}

	pattern(node: parser.PatternNode): Array<parser.PatternNode> {
		let entries = Object.entries(node.members)
		let variants = entries.map(([, member]) => this.member(member))

		if (variants.every((list) => list.length === 1)) {
			return variants.every(
				(list, index) => list[0] === entries[index]![1],
			)
				? [node]
				: [{ ...node, members: membersOf(entries, variants.map(only)) }]
		}

		return this.product(variants).map((row) => ({
			...node,
			members: membersOf(entries, row),
		}))
	}

	private member(
		member: parser.PatternMemberNode,
	): Array<parser.PatternMemberNode> {
		if (member.kind === "Value") {
			return this.same(
				member,
				member.value,
				this.value(member.value),
				(value) => ({
					...member,
					value,
				}),
			)
		}

		let binder = member.binder

		if (binder === null || binder.nodeType === "Identifier") {
			return [member]
		}

		let patterns =
			binder.nodeType === "OrPattern"
				? this.capped(
						binder.alternatives.flatMap((alternative) =>
							isDestructuring(alternative)
								? this.destructuring(alternative)
								: [],
						),
					)
				: this.destructuring(binder)

		return this.same(member, binder, patterns, (pattern) => ({
			...member,
			binder: pattern,
		}))
	}

	private destructuring(node: Destructuring): Array<Destructuring> {
		return node.nodeType === "Pattern"
			? this.pattern(node)
			: this.listPattern(node)
	}

	listPattern(node: parser.ListPatternNode): Array<parser.ListPatternNode> {
		let variants = node.items.map((item) => this.item(item))

		if (
			variants.every(
				(list, index) =>
					list.length === 1 && list[0] === node.items[index],
			)
		) {
			return [node]
		}

		return this.product(variants).map((items) => ({ ...node, items }))
	}

	private item(item: ListItem): Array<ListItem> {
		switch (item.nodeType) {
			case "ListRest":
			case "Identifier":
			case "WildcardMatcher":
				return [item]
			case "Pattern":
			case "ListPattern":
				return this.destructuring(item)
			case "OrPattern":
				return this.capped(
					item.alternatives.flatMap((alternative) =>
						this.alternative(alternative),
					),
				)
			default:
				return this.value(item)
		}
	}

	// One alternative below the top, of any kind.
	private alternative(
		node: parser.OrPatternNode["alternatives"][number],
	): Array<Destructuring | ValueAlternative> {
		return isDestructuring(node)
			? this.destructuring(node)
			: this.value(node)
	}

	private value(node: parser.ValuePatternNode): Array<ValueAlternative> {
		if (node.nodeType === "OrPattern") {
			return this.capped(
				node.alternatives.flatMap((alternative) =>
					isDestructuring(alternative) ? [] : this.value(alternative),
				),
			)
		}

		return node.nodeType === "CaseMatcher" ? this.caseMatcher(node) : [node]
	}

	caseMatcher(node: parser.CaseMatcherNode): Array<parser.CaseMatcherNode> {
		let binding = node.binding

		if (binding === null || binding.nodeType === "Identifier") {
			return [node]
		}

		let binders: Array<parser.CaseBinderNode> =
			binding.nodeType === "OrPattern"
				? this.capped(
						binding.alternatives.flatMap<parser.CaseBinderNode>(
							(alternative) => this.alternative(alternative),
						),
					)
				: isDestructuring(binding)
					? this.destructuring(binding)
					: this.value(binding)

		return this.same(node, binding, binders, (binder) => ({
			...node,
			binding: binder,
		}))
	}

	// The node itself where its part's one variant is the part itself, else a
	// copy per variant.
	private same<Variant, Node>(
		node: Node,
		part: unknown,
		variants: Array<Variant>,
		copy: (variant: Variant) => Node,
	): Array<Node> {
		if (variants.length === 1 && variants[0] === part) {
			return [node]
		}

		return variants.map(copy)
	}

	// Every combination of one variant per list, in written order.
	private product<Item>(lists: Array<Array<Item>>): Array<Array<Item>> {
		let rows: Array<Array<Item>> = [[]]

		for (let list of lists) {
			let next: Array<Array<Item>> = []

			for (let row of rows) {
				for (let item of list) {
					next.push([...row, item])
				}
			}

			rows = this.capped(next)
		}

		return rows
	}

	private capped<Item>(items: Array<Item>): Array<Item> {
		if (items.length <= alternativeLimit) {
			return items
		}

		this.truncated = true

		return items.slice(0, alternativeLimit)
	}
}

function isDestructuring(node: { nodeType: string }): node is Destructuring {
	return node.nodeType === "Pattern" || node.nodeType === "ListPattern"
}

function only<Item>(list: Array<Item>): Item {
	return list[0]!
}

function membersOf(
	entries: Array<[string, parser.PatternMemberNode]>,
	row: Array<parser.PatternMemberNode>,
): Record<string, parser.PatternMemberNode> {
	return Object.fromEntries(
		entries.map(([name], index) => [name, row[index]!]),
	)
}

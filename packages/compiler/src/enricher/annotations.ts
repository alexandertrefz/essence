import type { common, enricher, parser } from "@essence-lang/interfaces"

import { modulePathOf } from "./scope"

// The Types written in a source, paired with what each resolved to. Only the
// language server reads them, so an enrichment nobody asks about records none.
// Hoisting resolves an annotation once per round and enrichment again; keyed by
// the parser Node, the last resolution wins and the repeats collapse.
export class Annotations {
	readonly #resolved = new Map<
		parser.TypeDeclarationNode,
		{ type: common.Type; modulePath: string | null }
	>()

	record(
		node: parser.TypeDeclarationNode,
		type: common.Type,
		scope: enricher.Scope,
	): void {
		this.#resolved.set(node, { type, modulePath: modulePathOf(scope) })
	}

	// Every annotation, or one Module's, since a group hoists its files
	// interleaved. The standard library records under no Module path.
	collected(modulePath?: string | null): Array<common.TypeAnnotation> {
		return [...this.#resolved]
			.filter(
				([, entry]) =>
					modulePath === undefined || entry.modulePath === modulePath,
			)
			.map(([node, entry]) => ({
				position: node.position,
				type: entry.type,
			}))
	}
}

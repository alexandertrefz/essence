import type { enricher } from "@essence-lang/interfaces"

import { Diagnostics } from "../diagnostics"

// What the enricher reads a Node in: the Scope its names resolve in, and the
// collector its Diagnostics land in. See "Diagnostics" in
// packages/compiler/DEVELOPMENT.md.
export class Enrichment {
	constructor(
		readonly scope: enricher.Scope,
		readonly diagnostics: Diagnostics,
	) {}

	// The same collector, reading names in another Scope.
	within(scope: enricher.Scope): Enrichment {
		return scope === this.scope
			? this
			: new Enrichment(scope, this.diagnostics)
	}

	// The same Scope, with a collector of its own. The caller keeps what the
	// trial collected, or drops it.
	trial(): Enrichment {
		return new Enrichment(this.scope, new Diagnostics())
	}
}

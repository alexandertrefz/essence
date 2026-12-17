import type { enricher } from "@essence-lang/interfaces"

import { Diagnostics } from "../diagnostics"
import type { Annotations } from "./annotations"

// What the enricher reads a Node in: the Scope its names resolve in, and the
// collector its Diagnostics land in. It also carries the annotations the
// language server asks for. See "Diagnostics" in
// packages/compiler/DEVELOPMENT.md.
export class Enrichment {
	constructor(
		readonly scope: enricher.Scope,
		readonly diagnostics: Diagnostics,
		readonly annotations: Annotations | null,
	) {}

	// The same collectors, reading names in another Scope.
	within(scope: enricher.Scope): Enrichment {
		return scope === this.scope
			? this
			: new Enrichment(scope, this.diagnostics, this.annotations)
	}

	// The same Scope, with a collector of its own. The caller keeps what the
	// trial collected, or drops it. Its annotations are the caller's, since a
	// later resolution of the same Node replaces them.
	trial(): Enrichment {
		return new Enrichment(this.scope, new Diagnostics(), this.annotations)
	}
}

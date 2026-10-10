import type { common, enricher } from "@essence-lang/interfaces"

import { conformanceIsStructural } from "../helpers/conformance"
import { boundBelowTop } from "./scope"

// Whether a conformance solved in a Scope is the structural one there. The
// lists name library Namespaces, and a body may declare a Namespace of its own
// under one of those names. See "Structural conformances" in
// packages/compiler/src/helpers/DEVELOPMENT.md.
export function structuralIn(
	scope: enricher.Scope,
	source: common.ConformanceSource,
	protocolName: string,
): boolean {
	return conformanceIsStructural(source, protocolName, (name) =>
		boundBelowTop(name, scope),
	)
}

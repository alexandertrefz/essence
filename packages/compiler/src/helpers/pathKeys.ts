import type { common } from "@essence-lang/interfaces"

import { type Diagnostics, primary } from "../diagnostics/index"
import { describeType, withArticle } from "./describe"

// Reports a path key stepping through `step`, which is no Record. The enricher
// reports it for a `with` path and the validator for a default path key, in
// the same words.
export function reportPathKeyStep(
	position: common.Position,
	step: string,
	stepType: common.Type,
	diagnostics: Diagnostics,
): void {
	diagnostics.reportError("A path key steps through Records only", position, {
		code: "path-step-not-a-record",
		labels: [
			primary(position, `this is ${withArticle(describeType(stepType))}`),
		],
		notes: [
			"Every step but the last names the value the step after it reaches into, and only a Record has members to reach.",
		],
		helps: [`Set '${step}' as a whole instead.`],
	})
}

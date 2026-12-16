import { createRational } from "../../Rational"
import { rationalKind } from "../kinds/rational"
import type { Door } from "../local"

// A bundle's Rational rules and the runtime's Rational constructor. See "Kinds
// in a bundle" in packages/runtime/src/boundary/DEVELOPMENT.md.
export const door: Door = {
	kind: rationalKind,
	bridge: { rational: createRational as Door["bridge"]["rational"] },
}

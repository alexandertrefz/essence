import { caseKind } from "../kinds/case"
import type { Door } from "../local"

// A bundle's Case rules, which build with constructors every bundle carries.
// See "Kinds in a bundle" in packages/runtime/src/boundary/DEVELOPMENT.md.
export const door: Door = { kind: caseKind, bridge: {} }

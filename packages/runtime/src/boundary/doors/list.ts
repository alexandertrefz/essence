import { createListFrom } from "../../List"
import { listKind } from "../kinds/list"
import type { Door } from "../local"

// A bundle's List rules and the runtime's List constructor. See "Kinds in a
// bundle" in packages/runtime/src/boundary/DEVELOPMENT.md.
export const door: Door = {
	kind: listKind,
	bridge: { list: createListFrom as Door["bridge"]["list"] },
}

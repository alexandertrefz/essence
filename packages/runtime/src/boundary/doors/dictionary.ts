import { createDictionaryFrom } from "../../Dictionary"
import { liveEntriesOf } from "../../type"
import { dictionaryKind } from "../kinds/dictionary"
import type { Door } from "../local"

// A bundle's Dictionary rules and the runtime's Dictionary door. See "Kinds in
// a bundle" in packages/runtime/src/boundary/DEVELOPMENT.md.
export const door: Door = {
	kind: dictionaryKind,
	bridge: {
		dictionary: createDictionaryFrom as Door["bridge"]["dictionary"],
		dictionaryEntries: liveEntriesOf as Door["bridge"]["dictionaryEntries"],
	},
}

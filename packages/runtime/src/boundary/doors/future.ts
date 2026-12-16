import { complete, type Context, of, root } from "../../Future"
import { futureKind } from "../kinds/future"
import type { Door } from "../local"

// A bundle's rules for work and the runtime's asynchrony door. See "Kinds in a
// bundle" in packages/runtime/src/boundary/DEVELOPMENT.md.
export const door: Door = {
	kind: futureKind,
	bridge: {
		future: of as unknown as Door["bridge"]["future"],
		futureContext: root,
		futureAnswer: (work, context) =>
			complete(work as never, context as unknown as Context),
	},
}

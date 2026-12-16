// Work across the boundary, which crosses only as a call's answer, as a
// `Promise`. A Future is started where it crosses, once per call. See "Work
// crossing out" in packages/runtime/src/boundary/DEVELOPMENT.md.

import type { Kind } from "../core"
import type { EssenceValue, FutureContext } from "../descriptor"
import { apply, nothing } from "../rules"
import { hasTag, noFutureDoor } from "../shapes"

export const futureKind: Kind = {
	name: "future",
	install(core) {
		let { typeKey, compileOut, settledJS } = core
		let hostSignal = core.signal

		// A root context for one run, linked to the host's signal until
		// `release`.
		function rootContext(makeContext: () => FutureContext): {
			context: FutureContext
			release: () => void
		} {
			let context = makeContext()

			if (hostSignal === undefined) {
				return { context, release: nothing }
			}

			// A signal aborted already aborts the context before anything runs.
			// A later abort is cooperative.
			if (hostSignal.aborted) {
				context.controller.abort(hostSignal.reason)

				return { context, release: nothing }
			}

			let signal = hostSignal
			let forward = (): void => context.controller.abort(signal.reason)

			signal.addEventListener("abort", forward, { once: true })

			return {
				context,
				release: () => signal.removeEventListener("abort", forward),
			}
		}

		return {
			answerOut(expected) {
				let answer = core.bridge.futureAnswer
				let makeContext = core.bridge.futureContext

				if (answer === undefined || makeContext === undefined) {
					return (_value, at, step) => {
						throw noFutureDoor(at, step)
					}
				}

				let tag = expected.kind === "future" ? "Future" : "Started"
				let started = expected.kind === "started"
				let item = compileOut(expected.of)

				return (value, at, step) => {
					if (!hasTag(value, typeKey, tag)) {
						return settledJS(value, at, step, expected)
					}

					// An aborted host starts no Future, and gets a promise that
					// never settles. A Started belongs to whoever started it.
					if (!started && hostSignal?.aborted === true) {
						return new Promise(() => {})
					}

					// The runtime answers a Started with the promise it holds, so
					// its context is never read and nothing needs unlinking.
					let root = started
						? { context: makeContext(), release: nothing }
						: rootContext(makeContext)
					let answered = answer(value as EssenceValue, root.context)

					return Promise.resolve(answered).then(
						(held) => {
							root.release()

							return apply(item, held, at, step)
						},
						(thrown) => {
							root.release()

							throw thrown
						},
					)
				}
			},
		}
	},
}

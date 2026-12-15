import {
	type Context,
	complete,
	delayOf,
	type FutureType,
	of,
	waitFor,
} from "./Future"
import type { IntegerType } from "./Integer"
import type { ResultType } from "./Result"
import { type AnyType, typeKeySymbol } from "./type"

// The `ResultFuture` Namespace, mostly written in Essence in `Future.es`.
// See "Namespace modules" in DEVELOPMENT.md.

// The pausing `attempt` is native, since a pause is a wait and a library body
// holds no timer to wait with. A Future is a description, so each attempt
// completes the same one again.
export function attempt__overload$2<
	Value extends AnyType,
	Failure extends AnyType,
>(
	work: FutureType<ResultType<Value, Failure>>,
	count: IntegerType,
	pause: IntegerType,
): FutureType<ResultType<Value, Failure>> {
	return of(async (context) => {
		let remaining = Number(count.value)

		while (true) {
			let answered = await complete(work, context)

			if (remaining <= 1 || answered[typeKeySymbol] === "Result#Value") {
				return answered
			}

			await paused(delayOf(pause), context)
			remaining -= 1
		}
	})
}

// A stopped run stops waiting and never settles, as a stopped sleep does.
function paused(delay: number, context: Context): Promise<void> {
	return new Promise((resolve) => {
		if (context.signal.aborted) {
			return
		}

		let finished = waitFor(delay, () => resolve())

		context.signal.addEventListener("abort", finished, { once: true })
	})
}

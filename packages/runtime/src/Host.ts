import { sleep } from "./Async"
import { entropySource, type RandomnessType } from "./Randomness"
import type { RecordType } from "./Record"
import type { StreamType } from "./Stream"
import type { StringType } from "./String"
import {
	inputReaders,
	installTerminal,
	type OutputStream,
	readInputLine,
	readInputRest,
	writeText,
} from "./Terminal"
import { type AnyType, distinctRecord, typeKeySymbol } from "./type"

// The capabilities `from host { … }` binds. Emitted code reads each one off
// this module where it is used, so a live binding swapped by `withHost` is
// what the next read sees. See "Capabilities" in
// packages/compiler/src/enricher/DEVELOPMENT.md.

// A capability is a distinct Record of Functions, built here because no
// Essence Module may build one.
function capability(
	identity: string,
	members: Record<string, (...args: Array<never>) => unknown>,
): RecordType {
	return distinctRecord([identity], {
		[typeKeySymbol]: "Record",
		...(members as unknown as Record<string, AnyType>),
	})
}

// The standard terminal writes to the host's streams and reads its input.
function standardTerminal(): RecordType {
	return capability("Terminal", {
		write: writeText,
		readLine: readInputLine,
		readAll: readInputRest,
	})
}

// Marked pure, so a bundle that never reads a capability drops it.
export let terminal: RecordType = /* @__PURE__ */ standardTerminal()

const standard = terminal

// The double a test runs with: it hands each write to `record` and reads
// `input`, so a test never reaches the host's streams.
export function recordingTerminal(
	record: (text: string, stream: OutputStream) => void,
	input = "",
): RecordType {
	let readers = inputReaders(input)
	let unit: RecordType = { [typeKeySymbol]: "Record" }

	return capability("Terminal", {
		write: (text: StringType, stream: StreamType) => {
			record(
				text.value,
				stream[typeKeySymbol] === "Stream#Error" ? "error" : "output",
			)

			return unit
		},
		readLine: readers.readLine,
		readAll: readers.readAll,
	})
}

// The host's randomness reads the machine at each draw.
export let random: RandomnessType = entropySource

// The standard timer waits on the host's own timers.
export let timer: RecordType = /* @__PURE__ */ capability("Timer", { sleep })

export type Capabilities = {
	terminal?: RecordType
	random?: RandomnessType
	timer?: RecordType
}

// Installs the capabilities given for one call, and until the promise it
// answers settles. The previous ones come back after. A runner that ran tests
// in parallel in one realm would need `AsyncLocalStorage` here.
export function withHost<Value>(
	capabilities: Capabilities,
	run: () => Value,
): Value {
	let previous = terminal
	let previousRandom = random
	let previousTimer = timer

	terminal = capabilities.terminal ?? terminal
	random = capabilities.random ?? random
	timer = capabilities.timer ?? timer

	// `inspect` writes to an installed terminal, and to `console.log` while
	// the standard one is in place.
	let previousInstalled = installTerminal(
		terminal === standard ? null : terminal,
	)
	let restore = () => {
		terminal = previous
		random = previousRandom
		timer = previousTimer
		installTerminal(previousInstalled)
	}
	let answered: Value

	try {
		answered = run()
	} catch (thrown) {
		restore()

		throw thrown
	}

	if (!isPending(answered)) {
		restore()

		return answered
	}

	return answered.then(
		(value: unknown) => {
			restore()

			return value
		},
		(thrown: unknown) => {
			restore()

			throw thrown
		},
	) as Value
}

// A `then` is the whole test, since an `async` emitted Function answers a
// real promise.
function isPending(value: unknown): value is Promise<unknown> {
	return (
		typeof (value as { then?: unknown } | null | undefined)?.then ===
		"function"
	)
}

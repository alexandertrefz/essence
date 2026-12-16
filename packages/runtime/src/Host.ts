import { sleep } from "./Async"
import { type Context, of } from "./Future"
import { unreachable } from "./HttpFailure"
import { createInstant, Epoch, type InstantType } from "./Instant"
import { entropySource, type RandomnessType } from "./Randomness"
import type { RecordType } from "./Record"
import { createFailure } from "./Result"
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
import { createZone, Utc, type ZoneType } from "./Zone"

// The capabilities `from host { … }` binds. Emitted code reads each one off
// this module where it is used, so a live binding swapped by `withHost` is
// what the next read sees. See "Capabilities" in
// packages/compiler/src/enricher/DEVELOPMENT.md.

// A capability is a distinct Record of Functions. The standard ones are built
// in TypeScript, over the host's own primitives.
export function capability(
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

// The standard clock reads the host's wall clock and zone at each reading.
export let clock: RecordType = /* @__PURE__ */ capability("Clock", {
	now: standardNow,
	zone: standardZone,
})

// Whether a reading has asked the host, which a result cache must know.
let clockRead = false

export function hasReadHostClock(): boolean {
	return clockRead
}

function standardNow(): InstantType {
	clockRead = true

	return createInstant(BigInt(Date.now()) * 1_000_000n)
}

// The zone `Intl` resolves when it is given none, which is the machine's or
// the browser's. A host without one keeps UTC.
function standardZone(): ZoneType {
	clockRead = true

	return createZone(
		new Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC",
	)
}

// The double a test runs with unless it supplies its own. It is frozen at the
// epoch in UTC, so a test reads the same time at every run.
export function frozenClock(at: InstantType = Epoch): RecordType {
	return capability("Clock", { now: () => at, zone: () => Utc })
}

// Only a double is installed here. Emitted code falls back to `standardHttp`
// in `Http.ts`, so a bundle links that module only where a Program names
// `http`. The test result cache reads that link as reaching the world.
export let http: RecordType | undefined

// The double a test runs with unless it supplies its own. Every request fails,
// with a reason that says how a test hands in an `http` of its own.
export function refusingHttp(): RecordType {
	return capability("Http", {
		send: () =>
			of((context: Context) =>
				context.signal.aborted
					? new Promise<never>(() => {})
					: createFailure(
							unreachable(
								"a test reaches no host; build one with 'Http.answering(_:)' and pass it in",
							),
						),
			),
	})
}

// As for `http`: emitted code falls back to `standardFiles` in `Files.ts`.
export let files: RecordType | undefined

// Whether a call has reached the host's files, which a result cache must know.
// `Files.ts` notes each one here.
let filesTouched = false

export function noteHostFiles(): void {
	filesTouched = true
}

export function hasTouchedHostFiles(): boolean {
	return filesTouched
}

export type Capabilities = {
	clock?: RecordType
	files?: RecordType
	terminal?: RecordType
	random?: RandomnessType
	timer?: RecordType
	http?: RecordType
}

// Installs a JavaScript host's capabilities for good, as `loadModule` hands
// them in. A Record the host built is tagged with its capability's identity.
// A capability left out keeps the standard one.
export function installHost(capabilities: Capabilities): void {
	let tagged = (identity: string, given: RecordType | undefined) =>
		given === undefined
			? undefined
			: capability(
					identity,
					given as unknown as Record<string, () => unknown>,
				)

	terminal = tagged("Terminal", capabilities.terminal) ?? terminal
	random = capabilities.random ?? random
	timer = tagged("Timer", capabilities.timer) ?? timer
	clock = tagged("Clock", capabilities.clock) ?? clock
	http = tagged("Http", capabilities.http) ?? http
	files = tagged("Files", capabilities.files) ?? files
	installTerminal(terminal === standard ? null : terminal)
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
	let previousClock = clock
	let previousHttp = http
	let previousFiles = files

	terminal = capabilities.terminal ?? terminal
	random = capabilities.random ?? random
	timer = capabilities.timer ?? timer
	clock = capabilities.clock ?? clock
	http = capabilities.http ?? http
	files = capabilities.files ?? files

	// `inspect` writes to an installed terminal, and to `console.log` while
	// the standard one is in place.
	let previousInstalled = installTerminal(
		terminal === standard ? null : terminal,
	)
	let restore = () => {
		terminal = previous
		random = previousRandom
		timer = previousTimer
		clock = previousClock
		http = previousHttp
		files = previousFiles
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

import type { RecordType } from "./Record"
import { readInputLine, readInputRest, writeText } from "./Terminal"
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

// The standard terminal writes through `writeText` and reads through
// `readInputLine` and `readInputRest`, which honour the sink and the input a
// runner stages.
function standardTerminal(): RecordType {
	return capability("Terminal", {
		write: writeText,
		readLine: readInputLine,
		readAll: readInputRest,
	})
}

export let terminal: RecordType = standardTerminal()

export type Capabilities = { terminal?: RecordType }

// Installs the capabilities given for the length of one call, and puts the
// previous ones back after it, as `withOutputSink` scopes a sink.
export function withHost<Value>(
	capabilities: Capabilities,
	run: () => Value,
): Value {
	let previous = terminal

	terminal = capabilities.terminal ?? terminal

	try {
		return run()
	} finally {
		terminal = previous
	}
}

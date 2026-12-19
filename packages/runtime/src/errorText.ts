// The stack of an Error as text, which starts with its name and its message.
//
// Bun writes that text late. When its garbage collector has to do it, some versions
// leave out both and start with a bare `Error`, so they are put back. An Error without
// a stack is its name and its message.
export function stackOf(error: Error): string {
	let head =
		error.message === "" ? error.name : `${error.name}: ${error.message}`

	return error.stack
		? error.stack.replace(/^Error(?=\n|$)/, () => head)
		: head
}

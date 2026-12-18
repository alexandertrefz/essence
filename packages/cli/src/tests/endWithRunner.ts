// Preloaded into a session that a spec starts without a terminal. Its stdin is a pipe
// that nobody writes to, and that ends with the process that runs the specs. So a run
// that is killed leaves no session behind.
process.stdin.on("end", () => process.exit(1))
process.stdin.resume()
// Alone, it does not keep the session alive.
;(process.stdin as unknown as { unref?: () => void }).unref?.()

export {}

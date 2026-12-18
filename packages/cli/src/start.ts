// What a completion script puts before its question. It is no command, so the help, the
// suggestions and the completions do not know it.
export const QUESTION = "__complete"

// The whole process of an executable in `bin/`. What a shell asks while somebody types is
// answered without loading the commands, which takes several times as long.
export async function start(programName: string): Promise<void> {
	let [first, ...rest] = process.argv.slice(2)

	if (first === QUESTION) {
		let { answer } = await import("./completionAnswers")

		answer(rest)

		return
	}

	let { main } = await import("./index")

	await main(programName)
}

// How long a text has been on the screen, so that a key typed before it is not taken for
// an answer to it. A key says nothing about when it was pressed, and it may arrive a
// little after the text that it came before.

// In milliseconds. Nobody reads a report and answers it in less.
const READING_TIME = 500
const TURN = 20

export type ReadingTime = {
	// Whether a key that arrives now can be an answer.
	readonly hasPassed: boolean
	// Something to read has come onto the screen.
	restart(): void
	stop(): void
}

// Counts turns of the event loop, and not the clock. Each turn hands over the keys that
// wait. So a thread that was busy, or a process that was stopped, does not let the time
// pass with a key still unread.
export function createReadingTime(
	wait: (then: () => void) => () => void = waitOneTurn,
): ReadingTime {
	let left = READING_TIME / TURN
	let cancel = (): void => {}
	let count = (): void => {
		cancel = wait(() => {
			left -= 1

			if (left > 0) {
				count()
			}
		})
	}

	return {
		get hasPassed() {
			return left <= 0
		},
		restart() {
			cancel()
			left = READING_TIME / TURN
			count()
		},
		stop() {
			cancel()
		},
	}
}

function waitOneTurn(then: () => void): () => void {
	let timer = setTimeout(then, TURN)

	return () => {
		clearTimeout(timer)
	}
}

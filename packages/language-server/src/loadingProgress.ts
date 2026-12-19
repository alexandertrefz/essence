import {
	type Connection,
	type ProgressType,
	WorkDoneProgress,
	type WorkDoneProgressBegin,
	WorkDoneProgressCreateRequest,
	type WorkDoneProgressEnd,
	type WorkDoneProgressReport,
} from "vscode-languageserver/node"

type Step = { message: string; percentage: number }

// What the client shows while the workspace loads, from the first file read to
// the last one analysed. See "Loading progress" in DEVELOPMENT.md.
export class LoadingProgress {
	constructor(
		private readonly connection: Connection,
		// Read on every use, since only `onInitialize` learns it.
		private readonly isSupported: () => boolean,
	) {}

	// The newest step, or null while nothing loads.
	private current: Step | null = null
	// The client's token. `asked` is one it has not answered for yet, and
	// `refused` one it would not give.
	private token: string | "asked" | "refused" | null = null
	private nextToken = 1

	// Says how far the loading is. The first step asks the client for a token,
	// and what it shows first is the newest step by then.
	step(message: string, done: number, total: number): void {
		let percentage = total === 0 ? 0 : Math.floor((done / total) * 100)
		let previous = this.current

		this.current = { message, percentage }

		if (!this.isSupported() || this.token === "refused") {
			return
		}

		if (this.token === null) {
			this.ask()

			return
		}

		// One message per percent at most, however many files there are. The
		// first of a count goes out too, although nothing is done by then.
		if (
			this.token !== "asked" &&
			(previous?.percentage !== percentage || done === 0)
		) {
			this.send(this.token, { kind: "report", ...this.current })
		}
	}

	end(): void {
		this.current = null

		// An unanswered token is ended when its answer arrives.
		if (
			this.token === null ||
			this.token === "asked" ||
			this.token === "refused"
		) {
			return
		}

		this.send(this.token, { kind: "end" })
		this.token = null
	}

	private ask(): void {
		let token = `essence-loading-${this.nextToken}`

		this.nextToken += 1
		this.token = "asked"

		this.connection
			.sendRequest(WorkDoneProgressCreateRequest.type, { token })
			.then(
				() => {
					this.token = token

					if (this.current === null) {
						this.end()

						return
					}

					this.send(token, {
						kind: "begin",
						title: "Essence",
						cancellable: false,
						...this.current,
					})
				},
				() => {
					this.token = "refused"
				},
			)
	}

	// A connection that has gone away throws when closed and rejects when the
	// pipe went first. Inside a sweep callback, either would end the process.
	private send(
		token: string,
		value:
			| WorkDoneProgressBegin
			| WorkDoneProgressReport
			| WorkDoneProgressEnd,
	): void {
		try {
			void this.connection
				.sendProgress(
					WorkDoneProgress.type as ProgressType<typeof value>,
					token,
					value,
				)
				.catch(() => {})
		} catch {}
	}
}

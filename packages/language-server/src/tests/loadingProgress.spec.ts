import { describe, expect, it } from "bun:test"

import {
	WorkDoneProgress,
	type WorkDoneProgressBegin,
	WorkDoneProgressCreateRequest,
	type WorkDoneProgressEnd,
	type WorkDoneProgressReport,
} from "vscode-languageserver/node"

import { makeSessionWorkspace, startSession } from "./lspSession"

type Step = WorkDoneProgressBegin | WorkDoneProgressReport | WorkDoneProgressEnd

const files = Object.fromEntries(
	["One", "Two", "Three", "Four"].map((name) => [
		`${name}.es`,
		"implementation {\n\tconstant amount = 2\n}\n",
	]),
)

// Loads a workspace and answers what the client was shown meanwhile, one list
// for each token.
async function shownWhileLoading({
	window,
	refuses = false,
}: {
	window?: object
	refuses?: boolean
}): Promise<{ tokens: number; steps: Array<Step> }> {
	let workspace = makeSessionWorkspace(files)
	let session = startSession()
	let tokens = 0
	let steps: Array<Step> = []

	session.client.onRequest(
		WorkDoneProgressCreateRequest.type,
		({ token }) => {
			tokens += 1

			if (refuses) {
				throw new Error("no room in the status bar")
			}

			session.client.onProgress(WorkDoneProgress.type, token, (step) => {
				steps.push(step)
			})
		},
	)

	try {
		await session.initialize([workspace.root], undefined, undefined, window)
		await session.settle()

		return { tokens, steps }
	} finally {
		await session.dispose()
		workspace.dispose()
	}
}

describe("the loading progress", () => {
	it("should count the files it analysed and end before the Server is idle", async () => {
		let { tokens, steps } = await shownWhileLoading({
			window: { workDoneProgress: true },
		})

		expect(tokens).toBe(1)
		expect(steps).toEqual([
			{
				kind: "begin",
				title: "Essence",
				cancellable: false,
				message: "Reading the workspace",
				percentage: 0,
			},
			...[0, 1, 2, 3, 4].map((count) => ({
				kind: "report" as const,
				message: `Analysing ${count} of 4`,
				percentage: count * 25,
			})),
			{ kind: "end" },
		])
	})

	it("should show nothing to a client without the capability", async () => {
		expect(await shownWhileLoading({})).toEqual({ tokens: 0, steps: [] })
	})

	it("should load all the same when the client refuses", async () => {
		expect(
			await shownWhileLoading({
				window: { workDoneProgress: true },
				refuses: true,
			}),
		).toEqual({ tokens: 1, steps: [] })
	})
})

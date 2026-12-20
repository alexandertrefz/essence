import { filePathOfUri } from "../analyse"
import { findTestLenses } from "../codeLenses"
import { toLspRange } from "../conversion"
import { type Server } from "../server"
import {
	RUN_TESTS_REQUEST,
	type RunTestsParams,
	type RunTestsResult,
	SET_LIVE_TESTS_NOTIFICATION,
	type SetLiveTestsParams,
	TEST_COVERAGE_REQUEST,
	type TestCoverage,
	type TestCoverageParams,
} from "../testProtocol"

// The test lenses and the run requests of the live test session.

// The Run and Debug lenses, read off the parse so they show before any run.
// Offered with the session off too: that setting declines running on every
// keystroke, not running when asked.
export function serveCodeLenses(server: Server): void {
	let { connection, pendingSnapshots, parsedOf, session } = server

	connection.onCodeLens((params) => {
		let program = parsedOf(params.textDocument.uri)

		if (program === null) {
			return null
		}

		let filePath = filePathOfUri(params.textDocument.uri)

		return findTestLenses(
			program,
			filePath,
			pendingSnapshots(filePath),
			session.benchmarks(),
		).map((lens) => ({
			range: toLspRange(lens.position),
			command: {
				title: lens.title,
				command: lens.command,
				arguments: [lens.arguments],
			},
		}))
	})
}

// Sent by an Editor's own switch for running tests as they are typed.
export function serveLiveTests(server: Server): void {
	let { connection, state } = server

	connection.onNotification(
		SET_LIVE_TESTS_NOTIFICATION,
		(params: SetLiveTestsParams) => {
			state.liveTests = params.live
			switchSession(server)
		},
	)
}

// Sent by a coverage view for one test.
export function serveTestCoverage(server: Server): void {
	let { connection, session } = server

	connection.onRequest(
		TEST_COVERAGE_REQUEST,
		({ id, module }: TestCoverageParams): TestCoverage | null =>
			session.coverageOfTest(id, module),
	)
}

// Called when either side of the decision changes. The Editor's switch
// outranks the setting.
export function switchSession({ session, state }: Server): void {
	session.setEnabled(state.liveTests ?? state.testsEnabled)
}

// Sent by a lens's command and by a Test Explorer. The answer is the run
// number the notifications will carry.
export function serveTestRuns(server: Server): void {
	let { connection, session } = server

	connection.onRequest(
		RUN_TESTS_REQUEST,
		(params: RunTestsParams): RunTestsResult => ({
			run: session.run({
				ids: params.ids,
				files: params.files,
				update: params.update,
				replay: params.replay,
			}),
		}),
	)
}

// Runs the specs of `hostTests/` inside a real VS Code, over the extension as it
// ships. The `.vsix` is packaged and unpacked outside the repository, so a file
// the package forgets is missing here too. See "The extension-host suite" in
// DEVELOPMENT.md.
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import {
	appDirectory,
	bundledPlugin,
	startNodeServer,
} from "../debug-adapter/src/tests/debugApp"

let directory = import.meta.dirname
// VS Code puts a socket into its profile, and a socket's path may hold about a
// hundred characters. So the name is short.
let scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "esh-")))

function run(command, environment = {}) {
	let { exitCode } = Bun.spawnSync(command, {
		cwd: directory,
		env: { ...process.env, ...environment },
		stdio: ["inherit", "inherit", "inherit"],
	})

	return exitCode
}

function runOrThrow(command) {
	if (run(command) !== 0) {
		throw new Error(`'${command.join(" ")}' failed.`)
	}
}

// The oldest VS Code the extension says it runs in, then the newest, unless the
// command line names others.
let { engines } = JSON.parse(
	readFileSync(path.join(directory, "package.json"), "utf8"),
)
let versions =
	process.argv.length > 2
		? process.argv.slice(2)
		: [engines.vscode.replace("^", ""), "stable"]

// What the extension wrote to its output channels. The profile goes with the
// scratch directory, so a failed run shows them first.
function showLogs(profile) {
	let logs = path.join(profile, "user", "logs")

	if (!existsSync(logs)) {
		return
	}

	for (let file of readdirSync(logs, { recursive: true, encoding: "utf8" })) {
		if (/Essence[^/\\]*\.log$/.test(file)) {
			console.error(
				`\n${path.basename(file)}:\n${readFileSync(path.join(logs, file), "utf8")}`,
			)
		}
	}
}

// The app the attach spec finds running, which calls its function all the time.
let app = appDirectory({
	"src/Order.es": [
		"implementation {",
		"\tconstant fee = 1",
		"\tfunction order(_ count: Integer) -> Integer {",
		"\t\tconstant whole = count::add(fee)",
		"\t\t<- whole",
		"\t}",
		"}",
		"",
		"export {",
		"\torder",
		"}",
		"",
	].join("\n"),
})
let plugin
let server

try {
	plugin = await bundledPlugin()
	server = await startNodeServer(plugin, app, "/src/Order.es", [
		"setInterval(() => app.order(3), 100)",
	])

	let vsix = path.join(scratch, "essence.vsix")
	let failed = []

	runOrThrow(["bun", "run", "package", "--out", vsix])
	runOrThrow(["unzip", "-q", vsix, "-d", scratch])

	for (let [index, version] of versions.entries()) {
		let profile = path.join(scratch, String(index))
		let workspace = path.join(profile, "workspace")

		mkdirSync(profile)
		// A copy, since the specs write into it.
		cpSync(path.join(directory, "hostTests", "workspace"), workspace, {
			recursive: true,
		})
		console.log(`\nRunning the extension in VS Code ${version}.`)

		// Every version runs, so one push shows every failure. Without `--bun`,
		// which puts a Bun named `node` on the `PATH` the debugger searches.
		if (
			run(["bunx", "vscode-test"], {
				ESSENCE_APP: app,
				ESSENCE_APP_PORT: String(server.port),
				ESSENCE_PACKAGE: path.join(scratch, "extension"),
				ESSENCE_PROFILE: profile,
				ESSENCE_VSCODE: version,
				ESSENCE_WORKSPACE: workspace,
			}) !== 0
		) {
			failed.push(version)
			showLogs(profile)
		}
	}

	if (failed.length > 0) {
		console.error(`\nFailed in VS Code ${failed.join(" and ")}.`)
		process.exitCode = 1
	}
} finally {
	server?.cdp.close()
	await server?.stop()

	for (let each of [scratch, app, plugin]) {
		if (each !== undefined) {
			rmSync(each, { recursive: true, force: true })
		}
	}
}

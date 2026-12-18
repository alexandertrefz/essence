import { execFileSync, spawnSync } from "node:child_process"
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs"
import * as os from "node:os"
import * as path from "node:path"

import {
	type Manifest,
	PUBLISHED_PACKAGES,
	REPOSITORY_ROOT,
	STAGE_DIRECTORY,
} from "./packages"
import { stagePackages } from "./stage"

// Installs the staged packages in a scratch npm workspace outside the
// repository and drives them with Node. See "Publishing packages" in
// DEVELOPMENT.md.
//
// The temporary directory is resolved through `realpath`, since macOS answers
// `mkdtempSync` with a symlink and compared paths must be canonical.

function run(
	command: string,
	commandArguments: Array<string>,
	cwd: string,
): string {
	return execFileSync(command, commandArguments, { cwd, encoding: "utf8" })
}

function importableSpecifiers(manifest: Manifest): Array<string> {
	if (manifest.exports !== undefined) {
		return Object.keys(manifest.exports)
			.filter((key) => !key.includes("*"))
			.map((key) => `${manifest.name}${key.slice(1)}`)
	}

	if (manifest.main !== undefined) {
		return [manifest.name]
	}

	return []
}

function assert(condition: boolean, message: string): void {
	if (!condition) {
		throw new Error(`smoke: ${message}`)
	}
}

stagePackages()

let root = realpathSync(
	mkdtempSync(path.join(os.tmpdir(), "essence-publish-smoke-")),
)

console.log(`smoke workspace: ${root}`)

try {
	writeFileSync(
		path.join(root, "package.json"),
		`${JSON.stringify(
			{
				name: "essence-publish-smoke",
				private: true,
				workspaces: ["packages/*"],
			},
			null,
			"\t",
		)}\n`,
	)
	cpSync(STAGE_DIRECTORY, path.join(root, "packages"), { recursive: true })

	console.log("installing external dependencies with npm…")
	execFileSync(
		"npm",
		["install", "--no-audit", "--no-fund", "--loglevel=error"],
		{ cwd: root, stdio: "inherit" },
	)

	let cliManifest = JSON.parse(
		readFileSync(
			path.join(root, "packages", "cli", "package.json"),
			"utf8",
		),
	) as Manifest
	let essence = path.join(root, "packages", "cli", "bin", "essence.js")

	let version = run("node", [essence, "--version"], root).trim()

	assert(
		version === cliManifest.version,
		`--version answered '${version}', the manifest says '${cliManifest.version}'`,
	)
	console.log(`smoke: essence --version → ${version}`)

	for (let { directory } of PUBLISHED_PACKAGES) {
		let manifest = JSON.parse(
			readFileSync(
				path.join(root, "packages", directory, "package.json"),
				"utf8",
			),
		) as Manifest

		for (let specifier of importableSpecifiers(manifest)) {
			execFileSync(
				"node",
				[
					"--eval",
					`import(${JSON.stringify(
						specifier,
					)}).then(() => {}, (error) => { console.error(error); process.exit(1) })`,
				],
				{ cwd: root, stdio: ["ignore", "inherit", "inherit"] },
			)
		}

		console.log(`smoke: ${manifest.name} imports under Node`)
	}

	let helloSource = readFileSync(
		path.join(REPOSITORY_ROOT, "packages/fixtures/files/HelloWorld.es"),
		"utf8",
	)

	writeFileSync(path.join(root, "Hello.es"), helloSource)
	run(
		"node",
		[
			essence,
			"build",
			"Hello.es",
			"--out",
			"Hello.js",
			"--sourcemap",
			"--quiet",
		],
		root,
	)
	assert(existsSync(path.join(root, "Hello.js")), "no bundle was written")
	assert(existsSync(path.join(root, "Hello.js.map")), "no map was written")

	let map = JSON.parse(
		readFileSync(path.join(root, "Hello.js.map"), "utf8"),
	) as { sources: Array<string> }

	assert(
		map.sources.length > 0 &&
			map.sources.every((source) => source.endsWith(".es")),
		`the map's sources are not all .es files: ${map.sources.join(", ")}`,
	)

	let output = run("node", [path.join(root, "Hello.js")], root)

	assert(output.includes("Hello"), `the program printed: ${output}`)
	console.log("smoke: compiled with the published compiler, ran under Node")

	let ran = run("node", [essence, "run", "Hello.es", "--quiet"], root)

	assert(ran.includes("Hello"), `essence run printed: ${ran}`)
	console.log("smoke: essence run works")

	let explained = run("node", [essence, "explain", "missing-return"], root)

	assert(
		explained.includes("/docs/reference/diagnostics#missing-return"),
		`essence explain printed: ${explained}`,
	)
	console.log("smoke: essence explain works")

	// Node waits for the threads that read files when it exits, and nothing is ever done
	// reading this pipe.
	let stuck = path.join(root, "stuck")

	mkdirSync(stuck)
	writeFileSync(path.join(stuck, "essence.json"), "{}\n")

	if (process.platform !== "win32") {
		run("mkfifo", [path.join(stuck, "Pipe.es")], stuck)
	}

	let doctor = spawnSync("node", [essence, "doctor"], {
		cwd: stuck,
		encoding: "utf8",
		timeout: 60_000,
		killSignal: "SIGKILL",
	})

	assert(
		doctor.status === 0 && doctor.stdout.includes("READY TO BUILD"),
		`essence doctor exited ${doctor.status}: ${doctor.stdout}${doctor.stderr}`,
	)
	console.log("smoke: essence doctor works, and ends beside a stuck file")

	let completions = run("node", [essence, "completions", "zsh"], root)

	assert(
		completions.startsWith("#compdef essence") &&
			completions.includes("missing-return"),
		`essence completions printed: ${completions.slice(0, 200)}`,
	)
	assert(
		run("node", [essence, "__complete", "tests"], root) === "",
		"essence __complete answers nothing in a project without a run",
	)
	console.log("smoke: essence completions works")

	let esfmt = path.join(root, "packages", "formatter", "bin", "esfmt.js")
	let formatted = spawnSync("node", [esfmt, "--stdin"], {
		cwd: root,
		input: helloSource,
		encoding: "utf8",
	})

	assert(
		formatted.status === 0,
		`esfmt --stdin exited ${formatted.status}: ${formatted.stderr}`,
	)
	assert(
		formatted.stdout === helloSource,
		"esfmt --stdin did not answer the already-formatted source unchanged",
	)
	console.log("smoke: esfmt formats over stdin")

	console.log("\nsmoke: every check passed")
} finally {
	if (process.argv.includes("--keep")) {
		console.log(`smoke workspace kept at ${root}`)
	} else {
		rmSync(root, { recursive: true, force: true })
	}
}

// Publishes the extension to the Visual Studio Marketplace and to Open VSX, where
// VSCodium, Cursor and Windsurf look. See "Publishing" in DEVELOPMENT.md.
import { readFileSync } from "node:fs"
import path from "node:path"

const directory = import.meta.dirname

// What a release runs, in order. Both logins are checked before anything is
// uploaded, so a missing token leaves neither registry ahead of the other. Both
// get the same file. A version a registry already holds is skipped, so a run that
// failed half way can be started again.
export function publishSteps({ publisher, name, version }) {
	let vsix = `${name}-${version}.vsix`

	return [
		["vsce", "verify-pat", publisher],
		["ovsx", "verify-pat", publisher],
		["bun", "run", "package", "--out", vsix],
		["vsce", "publish", "--packagePath", vsix, "--skip-duplicate"],
		["ovsx", "publish", vsix, "--skip-duplicate"],
	]
}

if (import.meta.main) {
	let manifest = JSON.parse(
		readFileSync(path.join(directory, "package.json"), "utf8"),
	)
	let dryRun = process.argv.includes("--dry-run")

	for (let step of publishSteps(manifest)) {
		console.log(`\n${step.join(" ")}`)

		if (dryRun) {
			continue
		}

		// `bun run` puts the pinned `vsce` and `ovsx` on `PATH`.
		let { exitCode } = Bun.spawnSync(step, {
			cwd: directory,
			stdio: ["inherit", "inherit", "inherit"],
		})

		if (exitCode !== 0) {
			console.error(
				`\n'${step.join(" ")}' failed, so nothing after it ran.`,
			)
			process.exit(exitCode)
		}
	}

	console.log(dryRun ? "\nDry run: nothing ran." : "\nPublished to both.")
}

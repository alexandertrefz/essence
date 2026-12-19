import { defineConfig } from "@vscode/test-cli"

// Which VS Code `bun run test:host` starts, and what it loads into it.
// `testHost.js` unpacks the package and names all three. See "The extension-host
// suite" in DEVELOPMENT.md.
let { ESSENCE_PACKAGE, ESSENCE_PROFILE, ESSENCE_VSCODE } = process.env

if (ESSENCE_PACKAGE === undefined) {
	throw new Error("Start the suite with 'bun run test:host'.")
}

export default defineConfig({
	files: "hostTests/*.host.js",
	version: ESSENCE_VSCODE,
	extensionDevelopmentPath: [ESSENCE_PACKAGE, "hostTests"],
	workspaceFolder: "hostTests/workspace",
	launchArgs: [
		"--disable-extensions",
		"--enable-proposed-api=essence.essence-host-tests",
		`--user-data-dir=${ESSENCE_PROFILE}/user`,
		`--extensions-dir=${ESSENCE_PROFILE}/extensions`,
	],
	// Waits end on events, so this only bounds a hang.
	mocha: { ui: "bdd", timeout: 60_000 },
})

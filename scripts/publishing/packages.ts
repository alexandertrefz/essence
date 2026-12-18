import * as path from "node:path"

// The one description of what gets published, which every other script in
// this directory walks.

export const REPOSITORY_ROOT = path.resolve(import.meta.dirname, "../..")
export const BUILD_DIRECTORY = path.join(REPOSITORY_ROOT, "build", "publish")
export const COMPILED_DIRECTORY = path.join(BUILD_DIRECTORY, "compiled")
export const STAGE_DIRECTORY = path.join(BUILD_DIRECTORY, "packages")
export const TARBALL_DIRECTORY = path.join(BUILD_DIRECTORY, "tarballs")

export type PublishedPackage = {
	directory: string
	// Directories shipped verbatim beside `dist/`, such as the standard
	// library's sources. The runtime ships its TypeScript, which the Bundler
	// inlines, so a published compiler emits a checkout's bytes.
	data?: Array<string>
	// Single files shipped from elsewhere in the repository, keyed by the path each
	// takes in the package. A file this package reads from another is listed here.
	files?: Record<string, string>
	// A package that already is JavaScript. The listed files are the
	// package; there is no compilation and no `dist/`.
	prebuilt?: Array<string>
}

// In dependency order, so `npm publish` never makes a package visible
// on the registry before the packages it depends on.
export const PUBLISHED_PACKAGES: Array<PublishedPackage> = [
	{ directory: "interfaces" },
	{
		directory: "escodegen",
		prebuilt: [
			"escodegen.js",
			"escodegen.d.ts",
			"LICENSE.BSD",
			"PATCHES.md",
			"README.md",
		],
	},
	{ directory: "ariadne" },
	{ directory: "standard-library", data: ["sources"] },
	{ directory: "runtime", data: ["src"] },
	{ directory: "compiler" },
	{ directory: "client" },
	{ directory: "formatter" },
	{ directory: "debug-adapter" },
	{ directory: "language-server" },
	{
		directory: "cli",
		files: {
			"diagnostics.mdx":
				"packages/website/src/content/docs/reference/diagnostics.mdx",
		},
	},
]

export type Manifest = {
	name: string
	version: string
	description?: string
	private?: boolean
	type?: string
	main?: string
	types?: string
	exports?: Record<string, string>
	bin?: Record<string, string>
	scripts?: Record<string, string>
	author?: string
	license?: string
	homepage?: string
	repository?: object
	bugs?: string
	keywords?: Array<string>
	engines?: Record<string, string>
	dependencies?: Record<string, string>
	optionalDependencies?: Record<string, string>
	devDependencies?: Record<string, string>
}

export function packageDirectory(name: string): string {
	return path.join(REPOSITORY_ROOT, "packages", name)
}

export function stageDirectory(name: string): string {
	return path.join(STAGE_DIRECTORY, name)
}

import { describe, expect, it } from "bun:test"
import * as path from "node:path"

import { renderDiagnostics } from "@essence-lang/compiler/diagnostics/render"
import { testDiagnostic } from "@essence-lang/compiler/tests/diagnosticFactory"

import { locationTarget } from "../editor"
import { link } from "../layout"
import { stripAnsi } from "../theme"

function target(env: NodeJS.ProcessEnv, fileName = "/work/Types.es") {
	return locationTarget(env)(fileName, 15, 10)?.href ?? null
}

describe("the target of a location", () => {
	it("is the file itself where no editor is known", () => {
		expect(target({})).toBe("file:///work/Types.es")
		expect(target({ TERM_PROGRAM: "ghostty" })).toBe(
			"file:///work/Types.es",
		)
		expect(target({ ESSENCE_EDITOR: "" })).toBe("file:///work/Types.es")
	})

	it("is the editor whose own terminal this is", () => {
		let env = { TERM_PROGRAM: "vscode" }

		expect(target(env)).toBe("vscode://file/work/Types.es:15:10")
		expect(target({ ...env, CURSOR_TRACE_ID: "a1" })).toBe(
			"cursor://file/work/Types.es:15:10",
		)
		expect(
			target({ ...env, TERM_PROGRAM_VERSION: "1.120.0-insider" }),
		).toBe("vscode-insiders://file/work/Types.es:15:10")
	})

	it("is the editor ESSENCE_EDITOR names, over the terminal's own", () => {
		let env = { TERM_PROGRAM: "vscode" }

		expect(target({ ...env, ESSENCE_EDITOR: "zed" })).toBe(
			"zed://file/work/Types.es:15:10",
		)
		expect(target({ ...env, ESSENCE_EDITOR: "file" })).toBe(
			"file:///work/Types.es",
		)
		expect(
			target({
				...env,
				ESSENCE_EDITOR:
					"idea://open?file={path}&line={line}&column={column}",
			}),
		).toBe("idea://open?file=/work/Types.es&line=15&column=10")
	})

	it("is nothing for an ESSENCE_EDITOR that gives no address", () => {
		expect(target({ ESSENCE_EDITOR: "my editor" })).toBeNull()
		expect(target({ ESSENCE_EDITOR: "{path}" })).toBeNull()
	})

	// A link would look for the file on the machine of the terminal.
	it("is nothing on another machine, unless an editor is named", () => {
		for (let env of [
			{ SSH_CONNECTION: "10.0.0.1 22 10.0.0.2 22" },
			{ TERM_PROGRAM: "vscode", VSCODE_IPC_HOOK_CLI: "/tmp/ipc.sock" },
		]) {
			expect(target(env)).toBeNull()
			expect(target({ ...env, ESSENCE_EDITOR: "vscode" })).toBe(
				"vscode://file/work/Types.es:15:10",
			)
		}
	})

	it("encodes the path, and makes a relative one absolute", () => {
		let fileName = "/work/50% of #1/Größe ?$&.es"
		let encoded = "/work/50%25%20of%20%231/Gr%C3%B6%C3%9Fe%20%3F$&.es"

		expect(target({}, fileName)).toBe(`file://${encoded}`)
		expect(target({ ESSENCE_EDITOR: "vscode" }, fileName)).toBe(
			`vscode://file${encoded}:15:10`,
		)
		expect(target({ ESSENCE_EDITOR: "x://open?{path}" }, fileName)).toBe(
			`x://open?${encoded.replace("&", "%26")}`,
		)
		expect(target({}, "Types.es")).toBe(
			`file://${path.resolve("Types.es")}`,
		)
	})
})

describe("the location of a Diagnostic", () => {
	let position = {
		start: { line: 1, column: 9 },
		end: { line: 1, column: 10 },
	}
	let render = (hyperlinks: boolean) =>
		renderDiagnostics(
			[
				testDiagnostic({
					severity: "error",
					message: "m",
					code: "missing-case",
					position,
					labels: [{ position, message: "l" }],
				}),
			],
			// The astral letter is two columns to an editor, and one on screen.
			"let 𝒳 = x\n",
			"Types.es",
			{
				color: false,
				link: (url, text) => link({ hyperlinks }, url, text),
				locationUrl: ({ line, column }) =>
					locationTarget({ ESSENCE_EDITOR: "vscode" })(
						"/work/Types.es",
						line,
						column,
					),
			},
		)

	it("links what is shown, and shows the same without links", () => {
		expect(render(true)).toContain(
			"\x1b]8;;vscode://file/work/Types.es:1:9\x1b\\Types.es:1:8\x1b]8;;\x1b\\",
		)
		expect(render(false)).not.toContain("\x1b")
		expect(stripAnsi(render(true))).toBe(render(false))
	})
})

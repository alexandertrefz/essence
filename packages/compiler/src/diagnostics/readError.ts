import { readdirSync } from "node:fs"
import * as path from "node:path"

import type { common } from "@essence-lang/interfaces"

import { closestMatch } from "../helpers/index"
import { placelessDiagnostic } from "./build"

// Why a source could not be read, as every command reports it.

// The near miss for a path that could not be read, in the path's own spelling.
// Only base names are compared, since the shared directories would make every
// candidate look close.
function nearestSource(fileName: string): string | null {
	let directory = path.dirname(fileName)

	try {
		let candidate = closestMatch(
			path.basename(fileName),
			readdirSync(directory).filter((entry) => entry.endsWith(".es")),
		)

		return candidate === null
			? null
			: directory === "."
				? candidate
				: path.join(directory, candidate)
	} catch {
		return null
	}
}

// Every branch puts its advice in a Help, keeping the message to one line.
export function readError(error: unknown, fileName: string): common.Diagnostic {
	let code = (error as NodeJS.ErrnoException | undefined)?.code

	if (code === "ENOENT") {
		let suggestion = nearestSource(fileName)

		return {
			...placelessDiagnostic(
				"error",
				`No such file: ${fileName}`,
				"file-not-found",
			),
			helps:
				suggestion === null
					? [
							"Check the path, and that the file is saved where it says.",
						]
					: [`Did you mean '${suggestion}'?`],
		}
	}

	if (code === "EISDIR") {
		return {
			...placelessDiagnostic(
				"error",
				`${fileName} is a directory`,
				"not-a-file",
			),
			helps: [
				`Pass the source files inside it instead — '${fileName}/*.es'.`,
			],
		}
	}

	if (code === "EACCES") {
		return {
			...placelessDiagnostic(
				"error",
				`Not allowed to read ${fileName}`,
				"unreadable-file",
			),
			helps: ["Check the file's permissions."],
		}
	}

	return {
		...placelessDiagnostic(
			"error",
			`Could not read ${fileName}: ${
				error instanceof Error ? error.message : String(error)
			}`,
			"unreadable-file",
		),
		helps: ["Check the path and the file's permissions."],
	}
}

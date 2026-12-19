import * as path from "node:path"
import { fileURLToPath } from "node:url"

import { displayPath } from "@essence-lang/compiler/diagnostics/render"

// Reads the trace of something that was thrown: where it comes from, and whose
// fault it is. A trace has one line for each call, the innermost first.

export type Frame = {
	// The function, or null where it has no name.
	name: string | null
	fileName: string
	// The line and the column, as `12:3`.
	place: string
}

// The folder that holds the packages of the toolchain. It is `packages/` in a
// checkout and `node_modules/@essence-lang/` in an install.
const TOOLCHAIN = path.resolve(import.meta.dirname, "../..")

// Some package managers install each package in a folder of its own.
const INSTALLED = /^.*\/node_modules\/@essence-lang\//

const FRAME = /^\s*at (?:async )?(?:(.*) \()?(.+?):(\d+:\d+)\)?$/

function withSlashes(fileName: string): string {
	return fileName.replaceAll("\\", "/")
}

export function framesOf(trace: string): Array<Frame> {
	return trace.split("\n").flatMap((line) => {
		let match = FRAME.exec(line.trimEnd())

		if (match === null) {
			return []
		}

		let [, name, file = "", place = ""] = match

		return [
			{
				name:
					name === undefined || name === "<anonymous>" ? null : name,
				fileName: file.startsWith("file://")
					? fileURLToPath(file)
					: file,
				place,
			},
		]
	})
}

// A trace without the frames of the runtime itself, such as `(native:7:39)`. Their place
// can read differently each time the same thing is thrown.
export function withoutRuntimeFrames(trace: string): string {
	return trace
		.split("\n")
		.filter(
			(line) => !/^\s+at .*\((?:native|unknown)(?::\d+)*\)$/.test(line),
		)
		.join("\n")
}

// The first lines of a trace, which hold what went wrong.
export function headOf(trace: string): string {
	let lines = trace.split("\n")
	let end = lines.findIndex((line) => /^\s+at /.test(line))

	return (end === -1 ? lines : lines.slice(0, end)).join("\n").trim()
}

// The path of a file of the toolchain, from the name of its package on, such as
// `compiler/src/enricher/enrich.ts`. Null for any other file.
export function packagePath(
	fileName: string,
	toolchain: string = TOOLCHAIN,
): string | null {
	let file = withSlashes(fileName)
	let root = `${withSlashes(toolchain)}/`

	if (INSTALLED.test(file)) {
		return file.replace(INSTALLED, "")
	}

	return file.startsWith(root) && !file.includes("/node_modules/")
		? file.slice(root.length)
		: null
}

// A frame as one line. It names no folder outside the toolchain.
export function shownFrame({ name, fileName, place }: Frame): string {
	let file =
		packagePath(fileName) ?? path.posix.basename(withSlashes(fileName))

	return name === null
		? `at ${file}:${place}`
		: `at ${name} (${file}:${place})`
}

// The innermost frame in the code of the toolchain.
export function topFrame(trace: string): Frame | null {
	return (
		framesOf(trace).find((frame) => packagePath(frame.fileName) !== null) ??
		null
	)
}

// Whether the code of the project threw, as a JavaScript file that a Module imports
// from can. Its frames are in a bundle, and they come before any of the toolchain.
export function isFromProject(trace: string): boolean {
	for (let { fileName } of framesOf(trace)) {
		if (packagePath(fileName) !== null) {
			return false
		}

		if (/\.(?:mjs|es)$/.test(fileName) && path.isAbsolute(fileName)) {
			return !withSlashes(fileName).includes("/node_modules/")
		}
	}

	return false
}

// What to say of an error that the file system or the machine reports. The help is
// what a reader can do about it.
const SYSTEM_ERRORS: Record<string, { reason: string; help: string }> = {
	ENOSPC: {
		reason: "the disk is full",
		help: "Free some space, then run the command again.",
	},
	EDQUOT: {
		reason: "the disk quota is used up",
		help: "Free some space, then run the command again.",
	},
	EROFS: {
		reason: "the file system is read-only",
		help: "Name a place that can be written to.",
	},
	EACCES: {
		reason: "permission denied",
		help: "Check the permissions of the file and of its folder.",
	},
	EPERM: {
		reason: "the operation is not permitted",
		help: "Check the permissions of the file and of its folder.",
	},
	EMFILE: {
		reason: "too many files are open",
		help: "Raise the limit of open files, such as with `ulimit -n`.",
	},
	ENFILE: {
		reason: "too many files are open on this system",
		help: "Close other programs, then run the command again.",
	},
	ENOMEM: {
		reason: "there is not enough memory",
		help: "Close other programs, then run the command again.",
	},
	EIO: {
		reason: "the disk reported an error",
		help: "Check the disk, then run the command again.",
	},
}

// These can also come from a mistake in the toolchain, such as a file of its own
// that is missing. So they count only for a path outside it.
const PLACE_ERRORS: Record<string, { reason: string; help: string }> = {
	ENOENT: {
		reason: "no such file or folder",
		help: "Check the path, and that nothing removes it during the run.",
	},
	ENOTDIR: {
		reason: "a part of the path is a file",
		help: "Check the path.",
	},
	EISDIR: {
		reason: "it is a folder",
		help: "Name a file, or remove the folder.",
	},
	EEXIST: {
		reason: "a file of that name is in the way",
		help: "Remove the file, or name another place.",
	},
	ENOTEMPTY: {
		reason: "the folder is not empty",
		help: "Empty the folder, or name another place.",
	},
	ENAMETOOLONG: {
		reason: "the name is too long",
		help: "Name a shorter path.",
	},
	EBUSY: {
		reason: "another program is using it",
		help: "Close the other program, then run the command again.",
	},
}

const VERBS: Record<string, string> = {
	mkdir: "create",
	mkdtemp: "create",
	open: "open",
	read: "read",
	scandir: "read",
	rename: "write",
	write: "write",
	writev: "write",
	copyfile: "write",
	link: "write",
	rm: "remove",
	rmdir: "remove",
	unlink: "remove",
	spawn: "start",
}

export type SystemFailure = { message: string; help: string }

// One that was already put into words, thrown to end a whole run.
export class MachineRefusal extends Error {
	readonly help: string

	constructor({ message, help }: SystemFailure) {
		super(message)
		this.help = help
	}
}

// The machine's refusal behind an error, such as a full disk. Null for an error that
// is a mistake of the toolchain.
export function systemFailureOf(error: unknown): SystemFailure | null {
	if (error instanceof MachineRefusal) {
		return { message: error.message, help: error.help }
	}

	if (!(error instanceof Error)) {
		return null
	}

	let {
		code,
		path: file,
		dest,
		syscall,
	} = error as NodeJS.ErrnoException & {
		dest?: string
	}
	let place = dest ?? file
	let isOutside =
		typeof place === "string" &&
		path.isAbsolute(place) &&
		packagePath(place) === null
	let known =
		SYSTEM_ERRORS[code ?? ""] ??
		(isOutside ? PLACE_ERRORS[code ?? ""] : undefined)

	if (known === undefined) {
		return null
	}

	let verb = VERBS[syscall ?? ""] ?? "use"

	return {
		message:
			typeof place === "string"
				? `Could not ${verb} ${displayPath(place)}: ${known.reason}`
				: `The command could not go on: ${known.reason}`,
		help: known.help,
	}
}

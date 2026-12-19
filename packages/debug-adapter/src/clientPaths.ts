import { realpathSync } from "node:fs"
import * as path from "node:path"

// One spelling for every way to reach a file, so a path from the client and one
// from the bundle's map compare. A file that is gone keeps its path.
export function realPath(filePath: string): string {
	try {
		return realpathSync.native(filePath)
	} catch {
		return path.normalize(filePath)
	}
}

// How the client spells the files of the program. The compiler names each by its
// real path. A client that opened the project through a symlink would open a file
// named so a second time.
export class ClientPaths {
	// The spelling of each file the client has named, by its real path.
	private files = new Map<string, string>()
	// Each real directory the client reaches under another name.
	private directories = new Map<string, string>()

	learn(clientPath: string): void {
		let real = realPath(clientPath)
		let own = path.resolve(clientPath)

		this.files.set(real, own)

		let realParts = real.split(path.sep)
		let ownParts = own.split(path.sep)

		// What both end in is the same inside the symlink as outside it.
		while (
			realParts.length > 1 &&
			ownParts.length > 1 &&
			realParts.at(-1) === ownParts.at(-1)
		) {
			realParts.pop()
			ownParts.pop()
		}

		if (real !== own) {
			this.directories.set(
				realParts.join(path.sep),
				ownParts.join(path.sep),
			)
		}
	}

	spell(source: string): string {
		let real = realPath(source)
		let known = this.files.get(real)

		if (known !== undefined) {
			return known
		}

		// The innermost one, where a symlink stands inside another's target.
		let directory = [...this.directories.keys()]
			.filter((each) => real.startsWith(`${each}${path.sep}`))
			.sort((left, right) => right.length - left.length)[0]

		return directory === undefined
			? source
			: `${this.directories.get(directory)!}${real.slice(directory.length)}`
	}
}

import * as path from "node:path"

import { Bundle } from "./bundle"
import { Evaluator } from "./evaluation"
import { type CdpCallFrame, positionOf } from "./frames"
import type { BundleMap, GeneratedPosition, OriginalPosition } from "./maps"

// The scripts of the program that hold Essence. A launched program has one, its
// bundle. A dev server serves each Module as one, and again after an edit. See "The scripts of a program" in DEVELOPMENT.md.

// A served script goes by its text. The page may load the same one again, and V8
// then puts the breakpoints into that one as well.
export type ScriptAddress = { url: string } | { scriptHash: string }

export type Script = {
	// What V8 calls it, known once the program has read it.
	id: string | null
	// What a breakpoint calls it.
	address: ScriptAddress
	// Null where it has none. It binds no breakpoints then.
	map: BundleMap | null
	// Null where it has no map to name its bindings by.
	bundle: Bundle | null
	// Null where the session can not know what it was built from.
	evaluator: Evaluator | null
}

// A place in one of them.
export type ScriptPlace = { script: Script; position: GeneratedPosition }

export function addressKey({ address }: Script): string {
	return "url" in address ? address.url : address.scriptHash
}

export class Scripts {
	private all: Array<Script>

	constructor(all: Array<Script> = []) {
		this.all = all
	}

	// The newest first, since an edited file is served again as another script. Of
	// those with the same text, one stands for all.
	[Symbol.iterator](): IterableIterator<Script> {
		let byAddress = new Map<string, Script>()

		for (let script of this.all.toReversed()) {
			let key = addressKey(script)

			if (!byAddress.has(key)) {
				byAddress.set(key, script)
			}
		}

		return byAddress.values()
	}

	get hasMap(): boolean {
		return this.all.some(({ map }) => map !== null)
	}

	withUrl(url: string): Script | null {
		return (
			this.all.find(
				({ address }) => "url" in address && address.url === url,
			) ?? null
		)
	}

	// A page that loads anew leaves its scripts behind.
	clear(): void {
		this.all = []
	}

	placeOf(frame: CdpCallFrame): ScriptPlace | null {
		let script = this.withId(frame.location.scriptId)

		return script === null ? null : { script, position: positionOf(frame) }
	}

	withId(id: string): Script | null {
		return this.all.find((script) => script.id === id) ?? null
	}

	originalOf(frame: CdpCallFrame | undefined): OriginalPosition | null {
		let place = frame === undefined ? null : this.placeOf(frame)

		return place?.script.map?.originalPositionFor(place.position) ?? null
	}

	// Takes in a script that a dev server made of one `.es` file.
	addServed(
		{ id, hash }: { id: string; hash: string },
		text: string,
		map: BundleMap,
	): Script {
		let bundle = Bundle.parseOrNull(text, map)
		let script: Script = {
			id,
			address: { scriptHash: hash },
			map,
			bundle,
			evaluator:
				bundle === null || bundle.spelling === null
					? null
					: new Evaluator({
							entryPath: map.sources[0]!,
							map,
							bundle,
							root: () => this.root(),
							textOf: (filePath) => this.textOf(filePath),
						}),
		}

		this.all.push(script)

		return script
	}

	// What a file held when it was compiled last.
	private textOf(filePath: string): string | null {
		for (let { map } of this) {
			let text = map?.sourceText(filePath) ?? null

			if (text !== null) {
				return text
			}
		}

		return null
	}

	// The directory the app spells its Modules from. One beside it, as `../lib/A.es`
	// is, only tells how far up it is, so one inside comes first.
	private root(): string {
		let served = this.all.flatMap(({ map, bundle }) =>
			map?.sources.length === 1 && bundle?.spelling != null
				? [{ source: map.sources[0]!, spelling: bundle.spelling }]
				: [],
		)
		let { source, spelling } =
			served.find((each) => each.spelling.startsWith("./")) ?? served[0]!
		let [, up, below] = /^((?:\.\.\/)*)(?:\.\/)?(.*)$/.exec(spelling)!
		let directory = source.slice(0, -below!.length)

		return path.join(directory, up!.replaceAll("..", "app"))
	}

	// Each script made from a file, by the path a client gives.
	madeFrom(
		clientPath: string,
	): Array<{ script: Script; map: BundleMap; source: string }> {
		return [...this].flatMap((script) => {
			let source = script.map?.sourceFor(clientPath) ?? null

			return source === null ? [] : [{ script, map: script.map!, source }]
		})
	}
}

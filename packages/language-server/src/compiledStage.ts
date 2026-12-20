import { analyseLinkedModules } from "@essence-lang/compiler/analysis"
import { containsErrors } from "@essence-lang/compiler/diagnostics"
import {
	type CompileStage,
	compileStages,
	laterStage,
	stageJSON,
} from "@essence-lang/compiler/embed/stages"
import { canonicalPath, type ModuleHost } from "@essence-lang/compiler/modules"

import { linkModuleGraph, loadModuleGraph } from "./compilation"
import type { CompiledStage } from "./compiledStageProtocol"

// Answers `essence/compiledStage`. See "Compiled output" in DEVELOPMENT.md.

export async function compiledStageOf(
	filePath: string,
	stage: string,
	host: ModuleHost,
): Promise<CompiledStage> {
	if (!isCompileStage(stage)) {
		return { problem: "unknown" }
	}

	let entryPath = canonicalPath(filePath)
	let graph = loadModuleGraph(entryPath, host)

	if (stage === "parsed") {
		return { text: stageJSON(graph.modules.get(entryPath)!.program) }
	}

	// Without the tests, as a build compiles it. What the Workspace holds is
	// typed with them.
	let linked = linkModuleGraph(graph)
	let modules = [...linked.modules.values()]

	if (stage === "typed") {
		return { text: stageJSON(linked.modules.get(entryPath)!.program) }
	}

	let diagnostics = [
		...linked.diagnostics,
		...[...(analyseLinkedModules(modules)?.values() ?? [])].flat(),
	]

	return containsErrors(diagnostics)
		? { problem: "errors" }
		: {
				text: await laterStage(stage, {
					modules,
					entryPath,
					sourceFileName: entryPath,
				}),
			}
}

function isCompileStage(stage: string): stage is CompileStage {
	return (compileStages as ReadonlyArray<string>).includes(stage)
}

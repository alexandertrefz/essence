// What one Compiler stage makes of a document, for an editor that shows it
// beside the source. Apart from `compiledStage.ts`, which loads the emitter. See
// "Compiled output" in DEVELOPMENT.md.
export const COMPILED_STAGE_REQUEST = "essence/compiledStage"

export type CompiledStageParams = { uri: string; stage: string }

// `errors` says the stage needs a Program without any. `unknown` is a stage this
// Server does not have, as a newer client may ask for.
export type CompiledStage = { text: string } | { problem: "errors" | "unknown" }

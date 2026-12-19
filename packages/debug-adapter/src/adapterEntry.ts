// The bundle entry point for the editor extensions. `bin/esdap` runs the
// adapter with Bun, but a bundler needs a module with a file extension.
import { startAdapter } from "./adapter"
import { compileInProcess } from "./compile"

startAdapter({ compile: compileInProcess })

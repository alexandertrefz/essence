// The bundle entry point for the editor extensions. `bin/essence` runs the CLI
// with Bun, but a bundler needs a module with a file extension.
import { start } from "./start"

await start("essence")

# @essence-lang/debug-adapter

The Debug Adapter for the
[Essence](https://github.com/alexandertrefz/essence) programming language,
speaking the Debug Adapter Protocol over stdio.

Start it as `essence dap` from
[`@essence-lang/cli`](https://www.npmjs.com/package/@essence-lang/cli), or through this
package's own `esdap` launcher. The
[Essence VS Code extension](https://github.com/alexandertrefz/essence/tree/master/packages/vscode-extension)
bundles it and spawns it for every debug session; any DAP client can do the
same.

A launch compiles the `.es` program (or takes a precompiled `artifact`), runs
the bundle under Node's inspector, and translates between the two protocols
while reading the compiler's source maps. The session speaks Essence
throughout: breakpoints bind on source lines, stacks carry the names the
author wrote — a `match` reads as one frame, standard-library frames as
`List.sort`, compiler glue hidden or greyed out — stepping is carried over
the runtime and, with `justMyCode`, over the standard library, and the Variables view renders values the way
`Terminal.inspect` spells them, live inside the debuggee.

An attach takes the `port` of an app that runs already: Chrome with
`--remote-debugging-port`, or Node with `--inspect`. `address` and `url` narrow down
which one. The session then debugs each Essence module that a dev server serves the
app, through the map the module carries, and leaves everything else to the
JavaScript debugger.

What compiling *means* is a capability the host injects. `essence dap` hands in
the CLI's pipeline, with its bundle cache. `esdap` and the VS Code extension hand
in this package's own `compileInProcess`, which needs no CLI. It builds the
bundle and its map with the compiler's `compileToOutputs` under
`unoptimisedOptions`, writes them with `writeOutputs`, stops esbuild with
`stopBundler`, and reports a compiler that throws as an `internalError`.

The session itself imports only naming rules from the compiler:
`isSynthesizedName`, to tell the
bindings the compiler made from the ones the author wrote,
`withoutOverloadSuffix`, to drop an Overload's mangled suffix, `writtenName`,
to spell a name written with a leading `_` as the bundle does, and the rewriter's
`DEBUG_STORE`, under which a debuggable program keeps its names, `SCOPE_NAME`, the
variable each Module keeps its own in,
`mangledNamePrefix`, `reservedJavaScriptWords` and `escapeName`, to read an
emitted name back as the author spelled it and to spell a name typed into the
debug console the way the bundle does. It parses the bundle with `acorn` to undo
the names the bundler changed. To list the calls a step can enter, it reads the
source as well, with `parseWithDiagnostics` and the `forEachParserChild` walk
over each `ParserNode`. Essence typed into the debugger goes through the
`FragmentCompiler`, which compiles one expression as if it stood at the paused
place, a `FragmentPlace`. Debugging requires Node: the
adapter speaks the V8 inspector
protocol to the debuggee.

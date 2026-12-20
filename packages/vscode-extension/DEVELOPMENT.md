# Developing the extension

The extension is one package of the [Essence
monorepo](https://github.com/alexandertrefz/essence), but what it bundles is a
DEPENDENCY: `@essence-lang/language-server` and `@essence-lang/debug-adapter`,
pinned by exact version in `devDependencies` — the published, compiled packages.
Inside the monorepo the workspace satisfies those pins, so `buildServer.js`
resolves to the sibling packages' TypeScript sources; anywhere else, `bun
install` fetches the published packages and the same build bundles their compiled
`dist/`. The
standard library's `.es` sources are copied beside the bundle the same way,
resolved off `@essence-lang/standard-library` rather than a relative path — and
so are the runtime's, which the Bundler writes absolute paths to and reads back
off disk, so no bundler can see through them.

The live test session's Worker is bundled BESIDE the server as
`server/testWorker.js`: a Worker is started from a file, and the server ships
as one file with nothing to resolve out of. The Worker's one import from
outside its bundle is esbuild, copied beside it as `server/esbuild-wasm/` (see
"The test session's esbuild").

The Debug Adapter is bundled beside them as `server/debugAdapter.js`. It compiles
the program in its own process, reading the same copies of the standard library,
the runtime and esbuild. So F5 needs no `essence` CLI, only a Node to run the
program on. The CLI itself is `server/cli.js`, with its Workers `worker.js` and
`mutantWorker.js`. The tasks run it (see "Tasks").

All of these hold the compiler. `buildServer.js` bundles them in one build that
splits what they share into `chunk-*.js` files, so the compiler ships once: 4.5 MB
of JavaScript, where one file each came to 15.6 MB. An entry is named for what
starts it after the build, and nothing imports an entry.

The bundle runs on the Node VS Code ships, not on Bun. A dependency whose
`main` is a UMD build, as `jsonc-parser`'s is, requires its own files from
inside a factory the bundler can not see through, so the bundle would look for
them beside itself. `buildServer.js` bundles such a package's `module` entry
instead (`umdPackages`). `tests/serverBundle.spec.ts` builds the server, starts
it under Node and runs a workspace's tests through it, since no other spec runs
the bundle there.

Every bundle reads its own location at run time. Bundled as they are, a
CommonJS module's `__dirname` and `__filename` would be spelled out as the
paths it was built from, which name the building machine and exist on no other.
`ownLocation` in `buildServer.js` defines both to the bundle's `import.meta`
instead, for the server, its Worker and the extension alike. The language
client is one such module: it stops a server that outlives `stop` with the
`terminateProcess.sh` beside its own file, so `buildExtension.js` copies that
script beside `dist/extension.js`. The spec checks that no built file names the
checkout.

```sh
bun install        # links the workspace, or fetches the published packages
bun run build      # the programs in server/, dist/extension.js, and what each
                   # of them reads at run time
```

Press `F5` ("Extension") to open an Extension Development Host.

`server/` is generated and not committed — rebuild it after changing the
Language Server. To skip the bundling step entirely while working on the
server, point `essence.server.path` at `packages/language-server/bin/esls` —
as `${workspaceFolder}/packages/language-server/bin/esls` in a workspace
`.vscode/settings.json`, which then works from any checkout. A built `.js` bundle
is forked on the Node VS Code ships, and anything else is treated as source
and run with Bun. The setting spawns what it names with `--stdio` and nothing
else, so it wants that entry point rather than the `essence lsp` command a
terminal would use. That is the better loop of the two — `esls` runs the
server's TypeScript directly, so a change needs no rebuild at all, just
`Essence: Restart Language Server`, which picks it up without reloading the
window.

Bun is found on PATH, then in its usual install locations, then by asking the
login shell (`$SHELL -ilc 'command -v bun'`, bounded to five seconds) —
`essence.bun.path` names it outright. When VS Code launched without the
shell's PATH, the Essence output channel says so and says to relaunch. If Bun
cannot be found at all the bundled server runs instead, with a warning: keep
an eye on that warning, because a bundle built last week silently serving a
checkout's diagnostics is the confusing failure this is meant to avoid.

All of that resolution is `launch.js`, pure functions of their arguments with
the file system, environment and shell handed in; `tests/launch.spec.ts`
covers every branch without an extension host.

## Finding the runtimes

`launch.js` decides where everything the extension spawns comes from. Its
functions are pure: the file system, the environment and the shell are handed
in, so `tests/launch.spec.ts` covers every branch.

`PATH` cannot be trusted. VS Code reads the shell environment once, at launch,
by running the user's login shell. When that probe times out, for example on a
slow `.zshrc`, every extension host of the session runs on the bare launchd
`PATH`. Neither Bun nor a user-installed Node is on it.

So a bundle runs on the Node that VS Code ships, which needs no lookup. That
covers the bundled server, Debug Adapter and CLI, a configured `.js` server and
a `.js` CLI. Anything
that needs a runtime is resolved by `resolveRuntime`, in this order:

1. The explicit setting, such as `essence.bun.path`. A path that does not
   exist is an error rather than a reason to look elsewhere, since the user
   asked for that one.
2. `PATH`, which is what the user configured and what every other tool runs.
3. The usual install locations of Bun's installer, Homebrew and the Node
   version managers. They come after `PATH`, so a stray install never shadows
   a chosen version.
4. An interactive login shell asked `command -v`, which repeats the probe VS
   Code failed, bounded here to five seconds. Its output is read from the
   bottom up, past any greeting, and only an existing absolute path counts.

The answer's `source` names the step, so the output channel can tell a user
with a broken `PATH` how the runtime was found. `describeEnvironment`
recognises the bare launchd `PATH` and says to quit and reopen VS Code, since
Reload Window keeps the old environment.

When a configured server cannot run, `resolveServer` offers the bundled one as
`fallback`. The extension runs it with a warning, so diagnostics keep coming
while the setting is fixed.

`resolveDebugAdapter` picks the Debug Adapter. The CLI that `essence.cli.path`
names comes first, then that of a checkout open in the workspace, whose
`bin/essence` runs on Bun. Each is the adapter through its `dap` command.
Otherwise the bundled adapter runs. `resolveCli` picks the CLI of a task the same
way, with the bundled CLI last. An installed `essence` is never looked for:
it may be of another version than the server that reports the file's errors.

The bundled adapter runs on the extension host's own executable, under
`ELECTRON_RUN_AS_NODE`. The adapter keeps that variable for esbuild, which it
starts on the same executable, and takes it out of the program's environment.

## Restarting the server

Every start and stop of the Language Server runs on one promise chain,
`lifecycle`, through `queue`. The restart command is bound to the status bar
item, where a second click is one gesture away. Two overlapping restarts would
leak a server. The second would see the `client = undefined` the first wrote,
skip the stop, and start a client. The first would then overwrite that client
when its own stop resolved. That client would never be stopped, and its server
would live until the window closed. On the chain, a restart begins only once
the one before it has finished starting, so it always has that client to stop.

`queue` catches a failure so that the chain stays usable, since a rejected
link would skip every step queued behind it. The start and the stop each
report their own failures as well.

## The extension-host suite

```sh
bun run test:host             # the oldest supported VS Code, then stable
bun run test:host stable      # one version, such as `stable` or `1.101.0`
```

The specs in `hostTests/` run inside a real VS Code, over the extension as it
ships. `testHost.js` packages the `.vsix` and unpacks it into a temporary
directory, so a file the package forgets is missing there too. Each version gets
an empty profile. VS Code is downloaded into `.vscode-test/` once, and its window
opens for a few seconds. On a Linux machine without a display, run it through
`xvfb-run -a`, as CI does on every push.

The oldest version is the one `engines.vscode` names. 1.101 is the first VS Code
on Node 22, whose global `WebSocket` the bundled Debug Adapter needs to reach
the program. `stable` is not pinned: it is what a user installs today, so a
release of VS Code that breaks the extension fails here.

`@vscode/test-cli` starts VS Code with mocha inside its extension host, where
`bun:test` does not exist. It loads each spec with `require`, and VS Code hands
`vscode` to an ES module only through `import()`, so the specs are CommonJS.

The released API writes to the Testing view and reads nothing back. The proposed
`testObserver` reads it. A proposed API is open only to an extension that names
it, so `hostTests/` is an extension of its own. It needs a `main`, since VS Code
tells whose file is calling only for an extension that has one.

Each version works on a copy of `hostTests/workspace`, which has an `essence.json`
of its own. Without one, `essence test` would walk up to the repository's and run
every file there. The spec files run in the order `.vscode-test.mjs` lists them.

A wait in a spec ends on an event and never on a clock. A spec that fails prints
what the Debug Adapter said, and the run prints the extension's output channels.

`tests/` stays the place for anything that can be checked without VS Code.

## The debugging walkthrough

The extension-host suite checks F5 without a launch.json, a breakpoint with the
frame and the values it shows, and a breakpoint inside a test. It also checks a
condition, a log message, a breakpoint by name, inline values, the choice of a
call, the step into the library, Essence evaluated and completed at a stop, and a
session attached to a dev server that `testHost.js` runs under Node. The rest is
checked by hand for a release, in the Extension Development Host:

- In `examples/client-2048`, a `chrome` launch with a `port` and an `essence`
  attach to the same port stop in `Game.es` when an arrow key is pressed.
- The entry F5 uses without a launch.json appears in the Run and Debug view's
  picker too.
- Stepping over a `match` treats it as one statement while stepping in enters
  the matching Case's body.
- The call stack names the author's functions and hides glue;
  `glueFrames: "subtle"` shows it greyed out instead.
- Variables, watch and hover render Essence values (`3/4`, quoted Strings,
  Case tags), and expanding a Record or List keeps rendering its members.
- `stopOnEntry` pauses on the program's own first statement. "Uncaught
  Exceptions" pauses a failing Program on the mapped line, and `Ctrl+F5`
  runs without debugging or pausing.
- A Program with a Diagnostic fails the launch with the Diagnostics in the
  Debug Console; the Problems view carries the same details.
- The Essence output channel names the bundled Debug Adapter. With
  `essence.cli.path` pointed at a checkout's `packages/cli/bin/essence`, it
  names that CLI instead.

## The test walkthrough

Everything the Test Explorer DECIDES
is `testModel.ts` — folding a batch, merging a narrowed one, building the tree,
what a failure says, what to mark — and `tests/testModel.spec.ts` covers that
without VS Code. `testView.js` is the half that calls the API, and
`tests/testView.spec.ts` drives it against `tests/vscodeStub.ts`, a stand-in
for the API that records every call: which item was created, which run was
ended, what was drawn on which editor. What a stand-in cannot say is whether VS
Code agrees with it. The extension-host suite checks that the tests are listed,
that Run All shows a failure with its expected and actual values, that the
continuous-run button switches the live session, and that the Debug lens stops
inside a test. The rest is checked by hand for a release, in the
Extension Development Host, over a workspace holding at least two files that write
`tests { … }`, one of which imports the other, plus a `suite`, a `tagged`, a
`skipped "reason"` and a `focused`:

- The Testing view fills in on its own, without anything being run: files, then
  suites, then tests, each on its own line, in the order they were written. A
  test whose name interpolates shows its template until it has run once.
- Typing a failure into a test turns its item red within about half a second,
  the failure shows up in Problems under `test-failed`, the gutter marks the
  test's lines and the failed `expect`'s line, and hovering that line says what
  the terminal says. Undoing it turns everything green again.
- Editing the imported file re-runs both files; editing the importer re-runs
  only it. Deleting a test file removes it from the tree.
- ▶ beside one test runs that one and leaves every other result standing —
  neither the tree nor the gutter loses what it knew. ▶ beside a suite runs its
  tests. Run All runs everything, including a file whose first test was written
  a moment ago and which nothing had reported on yet.
- The profile picker offers one entry per tag; picking "Run slow" runs exactly
  the tests carrying it.
- **Essence: Re-run Failed Tests** runs only what is red. With nothing red it
  says so.
- A test that prints shows what it printed under itself in the Test Results
  terminal, on its own lines rather than staircased.
- The Debug profile and the Debug lens both start a debug session: put a
  breakpoint inside a test body, press Debug on that test, and it stops there
  with the test's own bindings in the Variables view. Stepping, Continue and
  the Debug Console read as they do for a program; the console ends with
  `✓ <name>` and a count.
- Half-typing a line so the file stops compiling leaves the tree and the marks
  as they were rather than emptying them; the compile error is in Problems.
- **Start Continuous Run** in the Testing view lights the button, and pressing it
  again stops the automatic runs, also in the middle of one. Starting it again
  runs everything once.
- Setting `essence.tests.enabled` to false stops the automatic runs — the marks
  stop changing as you type — while ▶ and the Run lens still work. Writing a
  tag the workspace uses into `test.skipTags` of the project's `essence.json`
  and saving re-runs everything and leaves those tests unmarked; a stale
  `essence.tests.skipTags` in the editor settings does nothing.
- `essence.json` itself opens as JSON with comments — a `//` line is not red —
  and typing a `"` inside the top-level object offers `exclude`, `test` and
  `build`, each with its description on hover. Writing `"skipTag"` instead of
  `"skipTags"` puts an `unknown-setting` Warning in Problems on that key, out
  of the unsaved buffer, and it goes when the key is fixed. Excluding the
  directory that holds one of the two test files and saving removes that file
  from the Testing view and from Problems.
- **Essence: Show Test Session Output** writes one line per cycle.
- Running with coverage (the profile picker's "Run with Coverage") sets
  `essence.tests.coverage` to true in the workspace settings, and from then on
  every cycle counts: the coverage view fills in per file, every counted line
  carries a square in the gutter — green where the tests ran it, grey where
  nothing did, amber where it ran but not whole, such as an `if` with no
  `else` whose condition was never false — and the file's declarations list
  every `match` arm and every
  Case of a `choice` with a tick or a cross. Turning the setting off again
  stops the counting and takes every square down on the next cycle. The output
  channel writes a second line per cycle with the two percentages.
- In a coverage run, **Filter Coverage by Test** in the Test Coverage view lists
  the tests that reached anything. Picking one leaves only the files and lines it
  reached. The squares in the gutter keep showing the whole run, since VS Code
  does not tell an extension which test is picked.
- With coverage on, editing WITHIN a line of a source file (change a literal,
  keep the line count the same) re-runs only the tests that reached that line —
  the output channel's cycle line names fewer tests, and a test file whose tests
  do not reach the change is not re-run. Adding or removing a line, editing a
  top-level Constant, or having coverage off re-runs the whole reached set. A
  narrowed cycle leaves the gutter squares where they were.
- A test written `across` a List of rows is listed once per row, under a node
  named by the template, and each row's item shows the name that row renders.
  ▶ beside the template runs every row; ▶ beside one row runs only it.
- A test whose snapshot has never been recorded gets an **Accept snapshot**
  lens after its first run. Pressing it writes the recorded value into the
  source as an ordinary edit — the file becomes dirty rather than changing
  under the buffer, and one undo takes it back. A `matches snapshot from "…"`
  writes a `__snapshots__` file beside the source instead, and the lens goes
  once there is nothing left to accept.
- A snapshot that differs fails its test. The failure view has an **Accept
  Snapshot** button, which does what the lens does. No other failure has it.
- A test that recurses without an end shows `RangeError` and a stack of the
  function and the test. Clicking a call opens its line.
- A failed property test has **Re-run with This Seed** in the failure view. It
  fails again on the values the message shows, also after the live session drew
  others.
- **Run** above a benchmark measures it, and a lens with the time appears. After
  `essence test --bench --update` and another **Run** it names the baseline.
- **Essence: Find Surviving Mutants** shows progress that can be cancelled, and
  marks each survivor as it is judged. Typing in a marked file drops its marks.
- `Essence: Restart Language Server` empties the tree and fills it in again.

## Tasks

`tasks.js` provides the `essence` tasks: `check`, `build` and `test`. Each runs
the CLI `resolveCli` picks, as a process of its own rather than through a shell,
so no file name needs quoting.

The `$essence` problem matcher reads the first two lines of a full report: the
severity, code and message, then the place. So the terminal keeps the report a
person reads. `tests/contribution.spec.ts` matches it against a report the
compiler renders. The matcher applies to closed files, since the server reports
on an open one as it is typed. A closed file the server covers is listed twice
after a task found a mistake in it. A `tasks.json` can switch the matcher off with
`"problemMatcher": []`.

The Run button is no task. It goes through the Debug Adapter with `noDebug`, as
Ctrl+F5 does, and the program prints into the Debug Console. That console has no
input, so a program that reads from its terminal finds it empty.

## The walkthrough

`walkthrough.js` holds what the buttons of the Getting Started walkthrough do, and
`walkthrough/` its pages and the sample program. The walkthrough is the active
editor while a button is pressed, so every button opens the sample before it acts
on it. The sample is written once. A `hello.es` that is there already is the
reader's, so it is never written over.

A button has to work before anything else activated the extension. VS Code
activates it for a contributed command, so the five are contributed and kept out
of the palette with `"when": "false"`.

## The status entries

`status.js` puts three entries into the `{ }` area of the status bar: the Language Server, the project file that
applies to the open file, and the count of its workspace's tests. Each has one command. VS Code shows them for
Essence files only. An error of the server or a failing test marks the `{ }` itself, so it shows without a click.

The entry for the project file looks for the nearest `essence.json` above the file, as `findProjectFile` of the
compiler does. The extension does not import that one, since it would bundle the compiler's reader of the whole file
to find a path.

## Compiled output

`compiledView.js` shows what `essence/compiledStage` answers, in a read-only document per stage. Their addresses are
fixed, such as `essence-compiled:/Compiled.js`, so a tab stays where the reader put it while the file it shows
changes. The first line says which file that is.

- The source is the last active Essence file. The view's own document can be active too, and leaves the source as it
  is.
- A refresh compiles every module the file reaches, so it waits until typing rests for 200 milliseconds, and only
  documents on screen are refreshed. Each stage has one request at a time, and whatever arrives meanwhile asks once
  more.
- The server refuses a request the file has overtaken. The view then keeps its text, since the edit has asked again.
- While the file has errors, the last output of the same file stays under a line that says so. An emptied document
  would jump at every half-typed word.

## Imports on paste and on drop

`importTransfer.js` registers a paste and a drop provider, and the server works out the edits. On a copy it stores the
server's answer beside the text, under a type of its own, so the source may be closed or edited before the paste. VS
Code keeps such data to one window, and a paste in another one is an ordinary paste.

Where no import is needed, the provider answers nothing, and VS Code pastes as it always does. It also stays out when
an import edit would touch the place the paste writes to.

`tests/importTransfer.spec.ts` covers both over a stub. No host spec pastes, since the command reads the system's
clipboard and needs the window's focus.

## Applying a batch

`applyBatch` in `testModel.ts` applies one `essence/testRun` batch to what the
client holds, by three rules:

1. A file the batch covered is replaced by what the batch says about it.
2. A narrowed batch replaces only the ids it names. A Run lens over one test
   reports every other test of its file as deselected, and adopting those
   would forget results nobody asked to forget.
3. A file the batch has nothing for, in a batch that did not compile, is kept
   and marked stale. A half-typed line does not empty the Test Explorer.

A record belongs to the file its test is written in, which the events carry as
`module`. In a batch over exactly one file, a record without a module belongs
to that file.

Coverage is held apart from the test results, because the two sets of files
differ: a cycle runs `Foo.tests.es` and counts `Foo.es`. The coverage files a
batch carries are laid over what is held, by module, since a cycle covers only
what a change reached. A whole run replaces them instead: the first run of a
session, or the run after a setting changed. Switching coverage makes the
Server discard what it counted and run everything as a `settings` cycle. Such
a cycle with no files therefore means coverage was turned off, and every mark
goes. The Choices always replace what is held, since the Server works that
answer out across the whole session.

## Gutter marks

`testView.js` marks each line of a test with a square in the gutter, coloured
by what the test last did. VS Code's own Testing gutter already draws its icon
on a test's first line, so the marks cover the test's lines rather than one
icon there. A square is used rather than a bar, because a source-control gutter
draws a bar beside a changed line. A green bar meaning "passed" would be read
as "added".

A failed `expect` is marked with a dot on its own line, so it reads apart from
the squares. It also reaches the overview ruler, where a failure scrolled off
the screen can be found. Both glyphs are drawn in the same 18-unit box, and
`contain` scales the box to the gutter's cell. The glyphs therefore keep their
relative sizes at any line height.

The colours are baked into the icons, since a gutter icon is an image and
cannot follow the theme. They are fixed colours that read on light and dark
backgrounds alike. Coverage reuses three of them. Green marks a line the tests
ran, amber one they ran but not whole, and grey one nothing ran. The coverage
marks are drawn whether or not VS Code's coverage view is open, so the file
itself shows what the tests reached.

## Runs and cycles

The Server owns the run and re-runs on every edit. A run VS Code asks for is a
request through `essence/runTests`, and its results arrive on the ordinary
`essence/testRun` notifications, numbered by cycle. `testView.js` keeps each
open TestRun in `runs`, by the cycle it answers.

The Server sends a cycle's `start` notification from inside the request
handler, so it often arrives before the response that names the cycle. The run
waits in `requested` meanwhile, and a `start` with the reason `request` adopts
it.

A request made while a cycle is in flight is deferred. Its response names the
cycle that will run it before any notification carries that number, and
another cycle may start and end in between. The number is held in `promised`
until a notification names it. The response does not say whether the request
was deferred, so every number is held. Two gestures deferred into one cycle get
the same number, and the run pressed last is kept.

A cycle that never ends would leave its run spinning, for example when the
Worker dies. So a newer cycle's `start` ends every older open run that is not
promised. An `end` sweeps nothing. A promised cycle that found nothing to run
ends under its own number without starting. Sweeping then would end an older
cycle that is still compiling.

Cancelling a run only stops VS Code waiting. A cycle is a Worker compiling and
cannot be stopped; its results still arrive, and the next batch draws them.

What a request asks for follows from how the Server selects tests:

- A whole file is asked for as a file, since a test written since the last
  cycle has no id yet.
- An empty request asks for the whole workspace. A list of the files this
  client knows would miss a file whose first test was just written.
- Naming ids narrows the whole cycle, so a selection of both ids and files is
  spelled out in ids.
- A lens sends both its ids and its file. The Server can match ids only
  against a run it has already done. Before the first run, or while
  `essence.tests.enabled` is off, it has none, and ids alone would run nothing.

## The continuous-run button

The Run profile offers continuous run, so the Testing view and each test carry
VS Code's button for it. The button switches the live session through
`essence/setLiveTests` and asks for no run of its own. It outranks
`essence.tests.enabled` for the window: on means the session runs, off means it
does not. A reader who changes the setting while the button is off hands the
decision back to the setting. The view holds what the button says and tells
every Server that starts, since a new one knows only the setting.

The session has no smaller scope than the workspace, so continuous run on one
test switches the same session. It stays on until the last of them is off. Only
one profile offers it, since VS Code asks which one to use where there are two.

The button starts off although the setting starts the session. The extension
does not press it, for two reasons:

- The one command that lights it, `testing.startContinuousRun`, acts on every
  test extension of the window. It can start another extension's watch, or open a
  picker.
- VS Code does not restart itself unattended while a continuous run is on.

Switching off in the middle of a cycle stops the Worker. The Server ends that
cycle under its number, so nothing in the view keeps spinning.

## Surviving mutants

`mutants.js` starts the CLI that ships in the extension with
`test --mutate --json` and reads one event per line. A mutation run compiles the
project once per mutant, so it has a process of its own and never shares the live
session's Worker. The CLI writes each verdict as it is reached, which is when its
mark appears.

A mark is a Diagnostic of its own collection, so Problems lists it. Nothing is
wrong with the line, so its severity is Information. A mutant no test reaches is
left to coverage. The positions are those of the files on disk: the command saves
first, and an edit drops the file's marks, also while the run goes on.

## Seeds

The value a failure's menus ask about is `contextValue`. For a property test it
holds the seed and the number of cases, as `contextOf` writes them. They are read
out of the message rather than the test's last result, since the live session
draws new values on every run.

## The test session's esbuild

The test session's Worker bundles each test file with esbuild before it runs
it, as `essence test` does. esbuild's API is JavaScript, but it starts a native
binary, which npm installs for one platform as an optional dependency. A
packaged extension has no `node_modules`, so an API bundled into the Worker
would look for that binary and not find it.

The extension ships esbuild's WebAssembly build, `esbuild-wasm`, instead. One
binary serves every platform, so one package still serves them all, where
native binaries would need a package per platform. `buildServer.js` copies it
to `server/esbuild-wasm/` and leaves `esbuild` unbundled, pointing it at the
copy. The build stops when the copy's version differs from the `esbuild` the
compiler pins, since the two must speak the same API.

The WebAssembly API starts its binary as `node bin/esbuild`. `PATH` may hold no
`node` (see "Finding the runtimes"), and the Node VS Code runs the server on is
not called `node`. So the copy starts it with `process.execPath`, the
executable the server itself runs on. Under VS Code that is the extension
host's own executable, which the inherited `ELECTRON_RUN_AS_NODE` runs as Node.
The build stops if the line of `lib/main.js` that names `node` changes shape.

The WebAssembly build writes the same bundle as the native one, but more
slowly. The compiler, the CLI and a server run from source keep the native
binary. `tests/serverBundle.spec.ts` builds the server into a directory with no
`node_modules` above it, runs it on Node with a `PATH` that holds nothing, and
checks that a workspace's tests pass.

esbuild's service is a process of its own, and it keeps the memory it grew
until it stops. The WebAssembly build grows far larger than the native binary:
on `examples/league` its service reached 315 to 385 MB during a cycle and held
150 to 385 MB between cycles, where the native one held about 70 MB. So the
Worker stops the service once 15 seconds pass with no run
(`BUNDLER_GRACE_IN_MILLISECONDS` in the language server's `testWorker.ts`), and
the next run starts another. A run in flight holds the countdown, and the end
of every run starts it again.

A burst of edits therefore keeps the service warm, holding that memory, and its
cycles run as fast as against a service that never stops: about 0.65 to 0.8 s
for the four files of the example. A window left idle for 15 seconds holds no
service at all. Only the first cycle after an idle window pays for a fresh
service: about 0.15 s to start it on WebAssembly, and about 0.3 s in all on that
cycle, since V8 has not optimised the new service's code yet. The native binary
starts in a few milliseconds, so a server run from source barely notices.
`packages/language-server/src/tests/testWorker.spec.ts` checks that
back-to-back runs share one service, that a short grace never stops a run in
flight, and that the service goes once the grace passes.

## Packaging

```sh
bun run package
```

This rebuilds the bundle and produces a `.vsix`. The bundle is included in the
package even though it is git-ignored, so the published extension is
self-contained. A source the bundle holds is listed in `.vscodeignore`, so it
does not ship a second time, loose. `tests/packageContents.spec.ts` pins every
other file the package ships, so a new one is shipped on purpose or not at all.
It leaves out `server/` and `dist/`, which only a build writes;
`tests/serverBundle.spec.ts` checks what they hold, and `bun run test:host` runs
the whole package inside VS Code.

## Publishing

```sh
bun run publish --dry-run     # names the steps and runs none of them
bun run publish
```

One command publishes a release to the Visual Studio Marketplace and to
[Open VSX](https://open-vsx.org). VSCodium, Cursor and Windsurf install from Open
VSX, so a release that reaches only the Marketplace never reaches their users.
`publishExtension.js` checks both logins first, packages once, and sends the same
file to both. Each registry skips a version it already holds. So when one upload
fails, run the command again.

It needs a login to each, as the `essence` publisher:

- Marketplace: `bunx vsce login essence`, or the `VSCE_PAT` environment variable.
- Open VSX: `bunx ovsx login essence`, or the `OVSX_PAT` environment variable,
  with a token from <https://open-vsx.org/user-settings/tokens>.

Open VSX needs this once, before the first release:

1. Sign in at <https://open-vsx.org> with GitHub, link an Eclipse account, and
   sign the publisher agreement in the profile. Publishing is refused without it.
2. Create a token, then run `bunx ovsx create-namespace essence`.
3. Ask for ownership of the namespace, as Open VSX's documentation describes.
   Until it is granted, the extension's page shows a warning that the namespace
   is not verified.

The extension runs in an editor built on VS Code 1.101 or newer. Before raising
`engines.vscode`, check that VSCodium, Cursor and Windsurf are past the new
version. Each shows the version it is built on in its About dialog.

A bare `vsce publish` must never be run here. Without `--no-dependencies`, which
`bun run package` passes, vsce asks `npm list` for the dependency tree, finds this
workspace's link to the extension in the repository's `node_modules`, and packs
the whole repository through it: `.git`, `build/`, every package's sources, some
three thousand files. Or it fails on the workspace links before it gets that far.

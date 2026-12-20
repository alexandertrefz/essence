# Developing the debug adapter

The adapter speaks the Debug Adapter Protocol to a client. It speaks the Chrome DevTools Protocol to a Node process
running the compiled bundle. This file explains how its parts fit together; [README.md](README.md) covers using it.

## The scripts of a program

`Scripts` in `src/scripts.ts` holds each script that Essence was compiled to, with its map, its index of names and its
evaluator. Everything that speaks of a place takes the script along, as a `ScriptPlace`. A launched program has one
script, its bundle.

A dev server serves each `.es` file as a script of its own, which `addServed` takes in. After an edit it serves the file
again as another script. The old one stays, since a page may go on calling it. So a breakpoint is placed in every script
made from its file, `madeFrom` answers the newest first, and the client hears of the first that took it.

`BundleMap.inline` reads the map out of such a script. One script may name a Case or a provided Method of another, whose
spelling depends on the directory the server spells its Modules from. `root` in `Scripts` works that directory out, and
the `FragmentCompiler` is told of it.

`ClientBreakpoints` in `src/clientBreakpoints.ts` keeps what the client asked for, and looks for the place of each in
every script that arrives. A served script is addressed by its hash. V8 then binds the breakpoint in each copy with the
same text, also one that a page reads after it was loaded anew, before its first statement runs.

## Attaching

`findTarget` in `src/endpoint.ts` waits for the app and asks it what can be attached to, which Node and Chrome answer
alike. `Debugger.enable` then tells of every script the app has read. One whose map names a `.es` file is taken in by
`takeIn`. Any other is blackboxed as a whole by `passOver`, so a step never stops in the app's JavaScript.

There is no entry pause, and the app runs on while the session is set up. What differs from a launch:

- A script's text has to be asked for, so a pause waits for the Essence scripts that are still `arriving`.
- A page that loads anew loses what the session put into it. The binding stays, and `Door` in `src/door.ts` has the page
  run the rest before its own scripts, with the `definitions` of every breakpoint.
- A second debugger may be attached, and V8 tells each of every pause. `onAppPaused` reports one only for a breakpoint
  of this session, a step that ended in Essence, or a pause the client asked for. Any other is kept as `foreignPause`,
  which a pause request shows.
- A resume by the other debugger is passed on as `continued`.
- V8 has one setting for stopping on exceptions, so the session leaves it alone.
- `teardown` resumes the app and closes the connection. It ends no process.

Node handles no inspector message while it runs what another one asked for. An app paused inside another client's
`Runtime.evaluate` therefore answers nobody, so `src/tests/attach.spec.ts` calls the server's functions from a timer.

## The call stack

`presentFrames` in `src/frames.ts` turns a CDP stack into the one the user reads. Each frame from the debuggee is
one of three kinds:

- A `user` frame maps to a line of a `.es` file.
- A standard library frame maps to a line of a library source, or has no mapping but is named
  `$es_<Namespace>_<member>`, as under `justMyCode`. It stays on the stack, shown subtly under its Essence name,
  because a user wants to see the `sorted` that called their comparator.
- Everything else is glue: dispatch trampolines, the inlined runtime, module bootstrap. Glue is hidden unless the
  launch sets `glueFrames: "subtle"`, which shows it greyed out.

A `match` lowers to a function that is called at once, so a pause inside an arm shows an anonymous frame over the
enclosing function. The two frames are one construct, so they are merged. The anonymous frame takes its caller's
name and keeps its own position and scope chain, and the caller's frame goes.

The merge applies only to an anonymous user frame over a user frame of the same source. A Function value passed to
the standard library sits over glue instead. V8 names a Function bound to a declaration after it. So neither is
merged.

A frame still anonymous after the merge is one of two things. The last user frame is the module's top level, named
after its file. Any other is a `match` over glue, named `match`.

## Paths

The compiler names each source by its real path, and a client may have opened the project through a symlink.
`sourceFor` in `src/maps.ts` therefore compares real paths. `ClientPaths` in `src/clientPaths.ts` remembers how the
client spells the program and each file it set a breakpoint in, and answers frames in that spelling. A file the client
never named is spelled by the symlink its project was reached through. Otherwise the editor would open it twice.

## Names in the bundle

The bundler puts every Module into one scope. It then renames a binding whose name another one in reach has, the
runtime's included, so a local `count` may be `count3`. `Bundle` in `src/bundle.ts` undoes that in both directions. It
parses the bundle with `acorn`, and `scopesOf` in `src/scopes.ts` says which binding each name means.

The map's `names` hold what a renamed identifier was called, at its declaration and at each use. A binding the map
does not mention belongs to the runtime, and a file can not name it. The top level is read per file: an import may give
another Module's binding a second name, and two Modules may each have a `count`.

- `generatedName` goes from the author's name to the bundle's. Hovers use it, and so does any name alone.
- `localName` goes from the compiler's name to the bundle's, for a binding of the paused function. Evaluating Essence
  uses it.
- `compiledNameAt` goes back, for the rows of the Variables view. The scope around the whole bundle holds every
  Module's top level, so it only shows what the paused file can name, under the title Module.
- `functionNameAt` names a frame by the function it stands in.
- `functionEntries` answers a breakpoint on a function by its name with the first statement of each function it may
  mean. `area` means the Method of every Namespace, and an overload set has an entry for each Overload.

A dev server may run a Module inside a function, so its top level is the Scope that holds `SCOPE_NAME`. What stands
further out is the server's and is hidden. The map leaves imported names out, and `noteExposed` adds them.

V8 keeps a top level binding for a function only where some function reads it. A launch compiles with `debuggable`, so
the bundle holds a getter for each one, and all of them can be read while any function is paused. See "Debuggable
bundles" in packages/compiler/src/rewriter/DEVELOPMENT.md.

## Evaluating Essence

The console, watches, conditions and log messages take Essence. `Evaluator` in `src/evaluation.ts` hands the text and
the source position of the frame to the compiler's `FragmentCompiler`. See "Fragments" in
packages/compiler/DEVELOPMENT.md. Its sources come out of the bundle's map, so an edit made since the launch changes
nothing. The compiler is loaded and the Program linked for the first expression, which takes most of a second. Each
later one takes a few milliseconds.

What comes back is JavaScript with the author's names free in it. `evaluation` makes it a Function over the runtime,
which answers a Function over those names. A name of the paused function is passed as `localName` finds it. Any other is
read off the Module the frame stands in, through `read` of the object described next. The Module keeps its names in a variable
of its own, `SCOPE_NAME`, so an old copy of a file is read with its own values. `scopeName` in `src/bundle.ts` finds what
the bundler made of that variable's name.

`installDoor` in `src/door.ts` runs in the program before any breakpoint is set, and extends the function under the global name
`$essenceDebugger`. It reads the store a debuggable program keeps under `DEBUG_STORE`. The expression gets the program's own
runtime from there, since a second copy would mark its values with other Type keys.

A name alone is not compiled. It is read as `generatedName` finds it, which is quick enough for inline values. It also
shows a Constant that is declared further down, which the language would not let the place read. A bundle the session did
not build, given as `artifact`, has no sources to trust, so only names are evaluated there.

`completions` answers the console with what the editor would offer there. `document` of the `FragmentCompiler` hands the
spliced source and the linked graph to `findExpressionCompletions` in
packages/language-server/src/expressionCompletions.ts, which leaves out what a lone expression can not take: snippets,
and names that need an import.

`failureOf` rewords what V8 says. A name the paused function did not capture is a `ReferenceError` there.

## Breakpoints inside a line

A line may hold several statements, since the body of a Function literal is one of its own. `statementsIn` in
`src/bundle.ts` lists them for `breakpointLocations`, and a breakpoint that names a column goes to the statement around
it. One without a column goes to the first statement of its line.

## Breakpoints that decide

A condition, a hit count and a log message are all decided inside the program. If the adapter paused, looked and
resumed instead, a breakpoint that does not stop would still break off a step that passes over it.

`breakpointExpression` in `src/conditions.ts` writes the condition V8 gets: a call of `check`, one of the functions of
`installDoor`, with the breakpoint's key and its expressions as closures. `check` counts, compares and logs, and answers
whether to stop. What it logs, and the first error of each breakpoint, come back through `Runtime.bindingCalled`.

Each expression is compiled when the breakpoint is set, so a mistake leaves the breakpoint unbound with the compiler's
message. Its Function is sent ahead with `define`, before the program has a runtime to give it, and `defined` makes it at
the first hit. A condition is compiled even where it is a name alone, since only a Boolean can decide.

A count belongs to the breakpoint's place and rules rather than to one request, since a client sends all breakpoints of
a file again whenever one of them changes.

## Rendering values

The Variables view, watch and hover show values as `Terminal.inspect` spells them. The rendering runs inside the
debuggee. `Runtime.callFunctionOn` evaluates the source of `describeEssenceValues` in `src/render.ts` over the live
values, bigints and all, and one JSON string comes back. `essenceListItems` and `essenceDictionaryEntries` are sent
the same way when a List or a Dictionary is expanded.

Nothing else of the adapter exists in the debuggee's realm, so each of these functions is self-contained. Each
inlines what it needs and repeats the view arithmetic of the others rather than sharing it. The copies of runtime
code are these, and `src/tests/render.spec.ts` checks each rendering against `getStringRepresentation`:

- `quoted` is `quotedText` in `packages/runtime/src/String.ts`.
- `shownTag` is `caseText` in `packages/runtime/src/registry.ts`.
- A Rational is reduced to lowest terms, as `formatAsRational` in `packages/runtime/src/Rational.ts` prints it.
  `createRational` reduces nothing, and a Dictionary keeps the first key box that arrived, which may be unreduced.

The tag symbol is found by its description, because every bundle mints its own `Symbol("$type")`. For the same
reason a Dictionary entry takes its tag from the Dictionary rather than minting one. The renderer would not
recognise a Record with a second symbol.

Looking at a paused Program must not write to it. The functions build new Arrays and Records and never call
runtime code that changes a box in place, such as `materialise`.

### Lists

A List box views two runs: the back run forward in `value`, and the front run reversed in `front`. Each is as long
as its count says. `ListType` in `packages/runtime/src/List.ts` defines them. Both Arrays are shared with the other
boxes of the chain and can hold items this box never had. The renderer therefore shows the view, never the whole
Array.

A positional write changes a run in place and counts a version up. `writes` logs what each write overwrote beside
the version this box views, as `packages/runtime/src/listWrites.ts` defines. A box the chain has written past says
what it holds by undoing the writes made since its version, into a copy.

### Dictionaries

A Dictionary box is a shared store and a generation into it, as `DictionaryType` in
`packages/runtime/src/Dictionary.ts` defines. The store holds one slot per key in insertion order. Each slot holds
the versions its value has had, each stamped with the generation of the write that made it. For each slot, a box
holds the newest version stamped at or before its own generation. A slot with no such version is not the box's.

A version whose value is a Symbol is the tombstone a removal pushes. The key stands in the store, but the box does
not hold it. `typeof` decides this, because no value of the language is a Symbol. The runtime's `TOMBSTONE` belongs
to a realm the renderer cannot reach.

An entry is the Record `{ key, value }` that `entries()` answers and every Dictionary callback receives. The adapter
builds it in the debuggee rather than calling the bundle's own `entries`. A bundle may have renamed or dropped that
binding, and calling it would run Program code inside a paused Program. The key and value are the live boxes, so
expanding an entry opens what the Dictionary holds.

### Releasing handles

Every handle the Variables view mints in the debuggee belongs to the object group `VARIABLE_OBJECT_GROUP`. A List or
Dictionary row expands through one `Runtime.callFunctionOn` that builds an Array in the debuggee.
`Runtime.getProperties` puts what it answers into the group of the object it was asked about. Naming the group on
that one call therefore puts the entries read off the Array into it too.

`releaseVariableObjects` releases the group on each new pause and on each resume, the two moments a
`variablesReference` stops meaning anything. The Array itself is released as soon as it has been read.

This matters for Dictionaries. A List's items are the Program's own values, reachable from the box whether the
debugger holds a handle or not. A Dictionary's entries are built by `essenceDictionaryEntries`, and only the handle
holds them. Without the release, every opened row would leave its entries in the debuggee until the session ends.

## Stepping

A step is carried over the runtime and the prelude in two layers.

When the bundle's script is parsed, the session blackboxes every line the bundle's map does not cover.
`blackboxPositions` in `src/stepping.ts` collects the mapped lines into runs. `Debugger.setBlackboxedRanges` takes
toggle positions: the interval before the first position is plain, the next one blackboxed, and so on. The first
toggle at 0:0 starts blackboxing, and each run of mapped lines switches it off and on again around itself. A run
that starts at line 0 would leave an empty leading interval, so that pair is dropped. V8 then steps over the
unmapped code by itself.

The manual step in `onPaused` covers what blackboxing cannot. `beginStep` records the kind of step, the source line
it starts on and a budget of 50 pauses. While budget remains, a pause in unmapped code steps on: a step-in steps
into, a next or step-out steps out. A next that lands on the line it started from steps over again, since one
source line can be several generated statements. When the budget is spent, the session stops where it is rather
than run on without the user seeing it.

### Into the library

A launch compiles with `mapsLibrary`, so the bodies the standard library writes in Essence are mapped to its sources
and a step goes into them. A Method the runtime implements in TypeScript has no such body and is stepped over.
`justMyCode` leaves the library out of the map, and it is glue again.

### Choosing a call

`callTargets` in `src/bundle.ts` lists the calls of the paused statement that are still to come. The source says how
each is written, and the bundle which function it enters, so the two are paired. The map gives a call the place where
its source call starts, and the calls of a chain all start at one. The name, and how deep a call stands among the others
of that name, tell them apart.

A call the runtime answers is listed only where it is handed a Function literal, which is then what the step enters. There
is nothing to step into in any other. A call into another script is listed by the value it calls, whose place
`entryOfValue` asks the program for.

V8 can not stop at a call itself, since an outer call shares its place with the statement. `stepIntoTarget` therefore
sets a breakpoint on the first statement of the function and steps over the line. When the breakpoint is hit, the
calling frame has to stand at the chosen call. Another call may enter the same function first, as in `f(f(1))`, and
then the session steps out and over again. A call that is never made ends as a step over does, on the next line.

Nothing else may ask about the paused frame while those breakpoints are placed. An editor does ask, since it reads
inline values at each stop. V8 in the Node that CI runs then aborts the program with `Invalid bytecode`, in about one
step of twenty. So the step begins before the first breakpoint, which refuses any later question, and waits for the
`inspections` that are still to be answered.

### The entry pause

`--inspect-brk` holds the program before its first statement. The launch sends `Runtime.runIfWaitingForDebugger`
and awaits the pause that follows without reporting it, and the client sets its breakpoints while the program
waits there. `configurationDone` then decides what becomes of the pause. Without `stopOnEntry` the program resumes.
With it, the user means the first statement they wrote, which comes long after the runtime's and the library's own.
`entryStatements` in `src/bundle.ts` finds the first statement at the top of each of the author's files. Each gets a
breakpoint, the program resumes, and the first of them to be reached is reported as `entry`. That pause removes them
all.

## Debugging a test

A launch that names `tests` compiles the program with its `tests { … }` block. The result is a `.mjs` bundle that
publishes its registry on `$tests` and runs nothing on its own. `testRunnerSource` in `src/testRunner.ts` writes a
runner script beside the bundle, which imports it, runs the requested tests and prints a report. The session
launches the runner and addresses breakpoints to the bundle, so it carries both paths.

The runner is a separate file rather than an epilogue appended to the bundle. The bundle stays the exact file its
source map describes, so every breakpoint lands where the map says. The runner is generated as text because it
names the bundle and the test ids. A file shipped with the adapter would also have to be found at run time, in a
package that may be bundled into one file.

The runner prints its own report rather than using the test reporter, since inside the debuggee it may depend only
on the bundle it loads. It sets the exit code to 1 when a test fails, as `essence test` does.

# Developing the client

What the package does for a host is the [README](./README.md), and what the boundary costs is
[BENCH.md](./BENCH.md). This page is the map for changing the package itself. Paths are relative to
`packages/client/src` unless they name another package.

## Input types

`Input<T>` in `input.ts` is what a caller may pass where a Module declared `T`. What comes back is `T` itself.
The two differ only at an Integer. It always comes out as a `bigint`, so a call's Type does not depend on the size of
its answer. Going in, the interpreter takes a safe `number` as readily as a `bigint`. A declaration that said `bigint`
for a Parameter would make every caller write `BigInt(i)` for nothing.

`Input<T>` is a mapped Type rather than a second declaration of every alias, so a Parameter reads `Input<Rectangle>`
and hovers to the shape. It walks down a List, through both slots of a Dictionary and into a Record's members. A
naked `T` distributes over the arms of a Union. It stops where marshalling stops:

- A Rational is a class and crosses as itself.
- A Function is not widened. Its declaration already prints each Parameter and its answer in the direction that
  value crosses.
- A `Map` is matched before the object case. The mapped Type would otherwise walk its Methods and widen no key.
- A `Promise` is matched for the same reason, since the mapped Type would walk `then`, `catch` and `finally`. The
  declaration that printed it already spells what it holds.

## Bundler plugins

`essence` in `vite-plugin.ts`, `essenceEsbuild` in `esbuild-plugin.ts` and `essenceBun` in `bun-plugin.ts` answer one
question for three hosts: what a `.es` file compiles to. `plugin-core.ts` answers it once.

A plugin compiles a `.es` file when the bundler asks for its text. What comes back is not a bundle but the graph as
modules. There is one JavaScript module per `.es` file and the standard library's prelude, and the runtime is imported
by its package name. The host resolves, shakes and splits all of it as it does its own code.

A host bundles the runtime as source, so each plugin hands the host `BUNDLE_DEFINES`, as the Compiler's own bundler uses
them: Vite through the `config()` hook, esbuild through `initialOptions.define` and `Bun.build` through
`build.config.define`. A host that dropped them would keep the List work count a spec reads, at the cost of its bytes
and one global read per copy. See "Counting a List's work" in packages/runtime/DEVELOPMENT.md.

### One module per file

A build may have two `.es` entries, and a value has to pass between them. Two bundles would hold two copies of the
runtime and two Type keys. A Choice built by one would go unrecognised in the other's `match`. Served per file,
the whole app has one module per path, one prelude and one runtime.

This rests on the Rewriter's host target, `EmitTarget`. Under it a file's emitted text depends on the file and the
project root, never on which entry was compiled. One served Module imports another by a specifier relative to that
root, so every entry resolves it to the same module. `createCompiler` therefore takes the root from the bundler's
configuration and canonicalises it, and never derives it from a path being compiled. A second entry that shares a
graph compiles it again and emits the same text for every shared file.

Under the host target the prelude holds the whole standard library, so its text depends on the compiler alone. One id,
`PRELUDE_ID`, serves it to the whole build.

### The raw door

A served Module's emitted JavaScript is reached by an id made of `RAW_SCHEME` and its path. The wrapper imports the
entry's Module by it, and a sibling import resolves to it. The id names no file: the emitted JavaScript exists nowhere
on disk, and a bundler that read the path would find Essence source. The scheme keeps it apart from every other
specifier, as the bundler's `essence:` Modules are. A `?raw` import of a `.es` file gets Essence's own values
under the names the Rewriter emitted. The `bundle` view of the declarations describes them.

### The wrapper

`wrapperFor` writes the module a build imports. It holds the entry's emitted Module behind the raw door, the
interpreter, and the Descriptor that says how one reads the other. Everything the compiler knew about the boundary is
in that JSON, so a browser marshals without a compiler. It runs the boundary `loadModule` runs, with the compiler's
half spent at build time.

The wrapper imports the runtime by the package specifier the served Modules use, and the host resolves both to one
module. So the Type key the interpreter stamps on values is the key the Module's own Functions read. The interpreter
is imported by its package name too, `@essence-lang/client/marshal-runtime`, and the host resolves it. That module
re-exports the runtime's `boundary/interpreter.ts`. A copy the
plugin resolved itself would bring a second `EssenceRational`, whose values the first copy's `instanceof` refuses.

The bridge imports only the runtime files the boundary needs, as `runtimeBridgeModules` lists them. It asks the
questions the bridge injected into a `loadModule` bundle asks. A Module whose boundary names no Dictionary brings no
Dictionary store into the build. One that names no asynchronous work brings none of `Future.ts`. The question
covers the declared Types as well as the exports. A Dictionary that appears only in an exported `type` still needs its
door, for a host that marshals against that Type.

The wrapper reads each export when it is evaluated, not on first use. A module's exports are bindings, and JavaScript
has no lazy `export const`. So a constant with no mapping refuses the whole Module rather than one export. In a build
that is the better failure: the alternative is a page that renders and then throws somewhere else. It also makes a
marshalled constant one object for the whole build. `loadModule` builds a fresh value on each read (`defineConstant`),
so a List a host pushes onto there changes nothing for another reader. The README states the difference under "In a
bundler".

Every export is bound to a local named `$export_` and its mangled name, and exported under an alias. The wrapper has
names of its own, such as `bind`, `$raw`, `$module` and one `$runtime_` alias per runtime file. An `export const` of a
Module's own name could collide with one of them and break the host's build at a line no source has. The alias form
also spells a name such as `ok?`, so every export takes it. The `$runtime_` and `$export_` prefixes keep the two sets
apart, and `mangled` maps no two names to one.

`diagnostics: "minimal"` blanks every `shown` in the embedded Descriptor. `shown` is the Type as the compiler printed
it, which a refusal names. It is most of a Descriptor's bytes and decides nothing, so values cross the same either
way. `withoutShown` walks the Descriptor by kind rather than blanking every key called `shown`. A Record member, a
payload member, a Namespace member or an export may itself be called `shown`. Blanking it by name would leave an empty
string where a Descriptor belongs, and the interpreter would build that member as nothing.

### Stale compiles

`createCompiler` makes one compiler per build. It remembers emitted text: a module per `.es` file and the prelude they
share. A dev server outlives edits, so the host's watcher tells it which file changed through `invalidate`. Given a
file, it forgets only what was compiled from a graph that read the file. An app with several entries then recompiles
only what an edit can change. Given nothing, it forgets everything, as a rebuild in watch mode must, since it names no
file.

Time is a count of invalidations, not a clock. Each compile records the count it started at, and it is stale once any
source it read is invalidated after that. A compile that started before an edit read the old sources, however long it
ran. It can not be stopped, so it finishes, but nothing it emitted is remembered. `compile` awaits it, finds it stale
and compiles again.

A compile is held as a promise, so a wrapper and its raw door asked for together wait on one compile. A compile that
failed is dropped at once, since the next request may find the sources fixed.

### Watch files under Vite

Every source a served module was compiled from is a watch file of it. Vite turns a watch file into an edge of its
module graph. An edit then travels from the changed file through the modules that import it, along the Essence
imports, up to the nearest module that accepts. The plugin only names the files and forgets what an edit made stale
through `invalidate`. A dev server names the changed file, and a rebuild names none.

The plugin names the files in `load` and again in `transform`. Vite records the files `load` names against the
module's node, and a module nobody has imported yet has no node until its load returns. A module requested straight
away, as a test or a second tab does, can lose them. An edit to its sources then never reaches it, and the stale text
is served again. Whether that happens depends on a race with the analysis of the importer that would have created the
node. By `transform` the node exists, so the edge is drawn either way. The `load` call stays, because it is also what
puts the file under the real watcher.

### Debuggable modules

The Essence debugger attaches to a running app and finds an Essence module by its map, which names the `.es` file and
holds its text. While a dev server is serving, `essence` therefore compiles for a debugger: no optimiser pass runs, and
each Module keeps its names and the runtime in the store "Debuggable bundles" in
packages/compiler/src/rewriter/DEVELOPMENT.md describes. `DEBUG_ID` serves the Module they go through, once for the
whole build as the prelude is. A build gets none of it.

Vite gets the map beside the text, through `withMap`. A map inside the text reaches a browser as it is. For a module run
on the server Vite writes one of its own over it, whose source is the emitted JavaScript. The wrapper answers with an
empty map for the same reason: it bears the `.es` file's name and holds none of its code.

### Under Bun

`essenceBun` serves two hosts. Under `Bun.build` it is a bundler plugin like the esbuild one. Under the runtime,
`Bun.plugin` registers it once for the process. Every later `.es` import is then compiled when it is asked for, in a
script, under `bun test` and under `bun --hot`. A `preload` in `bunfig.toml` registers it before the entry runs.

The two hosts offer specifiers differently. The bundler follows esbuild: a resolver sees the specifier as written and
the namespace of the module that wrote it. The runtime offers a specifier spelled `scheme:rest` to the resolvers
registered for that scheme as their namespace, with the scheme taken off. It offers a specifier with no `.` and no
`:`, such as a package name, to no plugin at all. So each resolver is registered once with no namespace, for the
bundler and for files under the runtime. It is registered once more under its scheme, for served modules under the
runtime. `withScheme` reads a specifier with the scheme on or off.

The packages every served module imports by name, the runtime and the interpreter, go through no hook. The plugin
resolves them from the root and writes the resolved files into the served text. A served module has no `resolveDir`
under Bun, so a bare import would resolve from the `.es` file's own directory. That fails for a source reached
through `../`.

A served Module's path is its raw specifier rather than the file's path in a namespace of its own. `Bun.build` tells
modules apart by path alone. A Module served under the file's path would be taken for the wrapper already loaded
there, and the wrapper would import itself. For the same reason the wrapper's load hook names the `file` namespace,
since a `Bun.build` load hook without one answers for every namespace.

`bun --hot` reloads a module when a file Bun read changes. Bun never reads a `.es` file, since the plugin does, so
nothing served would reload. Under the runtime every served module therefore also imports the source of every file of
its graph as text. The `?source` query keeps those imports away from the plugin's own hooks, and Bun watches the files
it read. An edit to one reloads every module of the graph that reaches it, the wrapper included, and every importer of
the wrapper. The process keeps one runtime and one Type key, so a value from before the reload is a value after it.
`bun --watch` restarts the process on the same edits. A `Bun.build` bundle gets no such imports, since a build is one
pass with no watcher.

The runtime has no `onStart` and no hook that reports a changed file, so the plugin checks for itself. It remembers
every source it served by size and time. Each load first asks the filesystem which of them moved, and invalidates
those. Under `Bun.build` the same check finds nothing moved, at the cost of a `stat` per source.

## Declaration files

`generateDeclarations` in `dts.ts` prints a Module as TypeScript from the Descriptor the interpreter marshals by.
Every rule a value crosses by is written once, on the compiler's side, and a declaration file reads it in the other
language.

There are two views, because a bundler serves two doors into one Module. The wrapper hands over JavaScript, which the
`javascript` view declares. Behind it, `?raw` serves the emitted Module itself, which the `bundle` view declares. A
generated file has to describe the module it stands beside, so the view follows from the door.

The `bundle` view declares only what the emitted Module binds. Types, Choices and Protocols are erased before anything
is emitted, and an Overload set binds each Overload under a name of its own. Every value there is an opaque
`EssenceValue`, declared in the file itself rather than imported, so the file needs nothing from this package. A
Namespace member is declared under its emitted name, since a member called `prototype` or `constructor` is bound under
a mangled one.

### Directions

A position's Type depends on which way a value crosses it: in, as an Argument, or out, as a constant or an answer.
Coming out, a value says what it is. Going in, it has to be built against what the Module declared. So what the
interpreter can not build, such as a Type Parameter, is `never` on the way in and ordinary on the way out.
`inputRefusal` prints that `never` with the interpreter's own sentence beside it. A call the interpreter would refuse
then fails to typecheck instead.

The direction travels down through everything a position holds, and a Function turns it around. A Function coming out
is called by the host, so its Parameters go in and its answer comes out. A callback going in is called by the Module,
so its Parameters come out and its answer goes in. Either way it is wrapped to marshal around its calls, so the
printed signature is the one its holder really calls.

The in-form is wider where an Integer is reachable without a Function in the way. An Integer is the one leaf the
interpreter takes more of than it gives back. `widensOnInput` finds such a Type, and a named one is printed as
`Input<Name>` at a Parameter. A Record member the callee fills in with a default may be left out going in. It is
always there coming out, so it carries `?` only in the in-form.

### Naming

A Type the Module exports under a name of its own is looked up by `shown`, the Type as the compiler printed it. That
is the one identity that survives a Descriptor being written down. Two Types that print alike are one Type to
TypeScript anyway, since it compares by shape. Printing the name makes a generated file read like its source.

A Type Alias is declared once, in its out-form. `crossesDifferently` decides whether a Parameter may still go by the
name. Where the two directions print differently, the shape is spelled out at the Parameter instead. A callback
member, a nested `Optional` and a member with a default all differ. The difference then lands on the member it belongs
to. Refusals are asked before the names, so an alias for a callback is refused where it is passed in.

### Unions and Cases

An `Optional` is spelled by absence: `#Value` is its item and `#Empty` is `undefined`. A Union's arms print in
declaration order without duplicates, so `Optional<Integer> | Integer` is one `bigint`. An `Optional` inside a Union
adds its item and one `undefined`, however deep it sits.

A Union that puts two bare Cases, or a bare Case and a String, in one position prints as `never` with the reason.
TypeScript would read `"Up" | string` as `string`, a position the interpreter refuses entirely. The refusal stands
inline where the mistake is, since such a Union may be a Record member or a callback's answer.
`OVERLOADED_NOTICE` precedes its declaration instead, because an Overload set is refused as a whole export.

Every other Case carries `$case`: the Choice as declared, and the Case's name. A Case of a unit Choice prints as the
string literal of its bare name in both directions. The boundary also takes the qualified `"Direction#Up"` going in,
but a declaration states the one spelling a caller should write.

A Choice is declared twice under one name: the Type a value has, and the object its Cases are spelled through. A host
writes `Shape.Circle({ radius: 3n })` and annotates it `Shape`. A Case constructor is a spelling: `caseConstructors`
copies the payload with the tag added and marshals nothing. So its declaration is generic, taking any payload the
boundary accepts and answering that payload with the tag. `Shape.Circle({ radius: 3 })` is then an `Input<Shape>`,
since it holds a number until it crosses. The Type Parameter is named `Payload_`, and no Essence name holds an
underscore, so it shadows nothing. Only a bare Case is `readonly`. The table is frozen either way, but a bare string
is the one member a reader might take for a slot rather than a name.

A Namespace leaves out a Case whose name it also declares, because `bindNamespace` lets the Namespace's own member
replace the constructor.

### Work

Work crosses only as a call's answer. `printAnswer` prints a `Future<T>` there as `Promise<T>`, and `printBody` prints
work anywhere else as `never` with the reason. A `Started<T>` comes out as a promise too, but has no way in: a host
callback has nothing to start the Module's work with. A callback that answers a Future is declared to answer
`Promise<T>`, not `Promise<T> | T`, although the boundary takes either.

### Recursive Types

A recursive Type's Descriptor is a `recursive` node, and each place it names itself again is a `back` node. TypeScript
spells such a Type only through an alias. An exported Type declares its body under its own name, and the body names it
again. Any other recursive Type, such as `Chain<Integer>`, gets a local alias, declared after the exported Types.
`recursionName` picks between them as `print` picks a name, and gives a local alias an `Input` twin where the two
directions differ.

`recursion.ts` links each `back` node to the nearest `recursive` node of its name, the one it stands inside. The link is
kept by node, so a Module described again never meets an old body. The interpreter compiles a `recursive` node as its
body, and a `back` node on the first value it meets, since its body holds it again. A one-level question such as
`caseFor` asks the body in place of either node. A question that walks deeper, such as `familiesOf`, treats a `back`
node as unknown, since its body is the shape the walk already met.

### Parameters

TypeScript allows `?` only on a trailing run of Parameters. Essence lets a Parameter with a default stand before a
required one when labels tell them apart. There the positional declaration keeps the Parameter required, as
`T | undefined`, which a positional JavaScript call has to pass. The labelled form marks it optional. It is declared
exactly where `labelsOf` lets the interpreter answer a labelled call.

A Parameter is named by its label. A `_` Parameter has none, and a label TypeScript would misread, such as `first?`,
is no better. Both fall back to `p` and the position, prefixed with `_` until no other Parameter has that name.

## Capabilities

`loadModule(entry, { host })` hands a Module its capabilities. Each named one is `"standard"` or the host's own.
The names join the compile as `capabilities`, which makes a capability the Module names and the host leaves out a
`missing-capability`. No host is the standard one, `"standard"` to the compile. See "Capabilities" in
[packages/compiler/src/embed/DEVELOPMENT.md](../compiler/src/embed/DEVELOPMENT.md).

A Module may define a capability of its own, `from host { storage: KeyValueStore }`, so any name may be one. So
`refuseUnhanded` checks the names once the graph is linked, and before anything is emitted. A misspelt one would
otherwise read as one left out. A defined capability is handed to the bridge as the host wrote it. The bundle holds
its Type and builds it, so the client needs no Descriptor for it. See "The boundary inside a bundle" in
[packages/runtime/src/boundary/DEVELOPMENT.md](../runtime/src/boundary/DEVELOPMENT.md).

A capability the host wrote is a plain object of Functions, built against the capability's Type by the marshaller.
Each member is a callback, so `send` answering a Promise becomes the Future the Module starts. A callback declared to
answer `{}` has nothing to read in its answer, so what a Function that only acts returns is dropped. A Promise is
still refused there, since the Module would never wait for it. The bridge's
`installHost` tags each Record with its capability's identity and installs it. `random` takes a seed instead, since a
Randomness is no Record a host could write.

A bundle file is evaluated once per process, and Bun ignores a query on a file URL. So an instance holds one host
for good. `instanceFor` gives each host an instance of its own: the bundle file first, then a copy beside it. Hosts
are told apart by identity, so loads handing in one object share an instance.

The host is installed before any Module body runs. `importHanded` puts the install under the bundle's real path,
and the bundle calls the hook with its URL as soon as its bridge is built. See "Conditional doors" in
packages/compiler/src/embed/DEVELOPMENT.md. The hook is one global, shared by every copy of this package in the process.
An install that throws fails the bundle's evaluation, so every later load of that instance fails alike.

### In a prebuilt bundle

`loadPrebuilt(bundle, sidecar, { host })` installs without the compiler. `build --embed` writes each capability the
graph names into the Descriptor's `capabilities`, as its Descriptor, and gives the bridge its host door. The install
builds what the host wrote against those Descriptors through the interpreter, as a plugin's `hostModule` does. A
capability the Modules bind and the host leaves out is refused at the load, since no compile is left to report
`missing-capability`. One the Modules never bind is passed over. The Descriptor's `defines` names the capabilities
the Modules define, which the bundle builds itself. A load with no host is refused when it names any. `instanceFor` and `importHanded` live in
`instances.ts`, which needs no compiler, so both doors share them. `HOST_HOOK` and `hostCapabilityNames` are spelt
again there and in `install-host.ts`, and `prebuilt.spec.ts` holds each to the compiler's.

### In a bundler

`installCapabilities` in `install-host.ts` builds and installs what a host wrote, and needs no compiler. `loadModule`
hands it the marshaller. A plugin serves `HOST_SPECIFIER`, `@essence-lang/client/host`, with `hostModule` instead
of the package's file, whose `installHost` only refuses. The served module holds each capability's Descriptor, written
down at build time against the host target. It builds its own bridge from the runtime the build's Modules import, so it
installs into the one copy of `Host.ts` they read. Bun's runtime offers no package import to a resolver, so there the
plugin answers the load of the package's `host.ts` itself.

The plugin's `capabilities` joins every compile as `loadModule`'s names do, and narrows what `installHost` offers.
A capability a Module defines is offered only where `capabilities` names it, since the served module is written
before any Module is compiled.
An app's imports are evaluated before its own body, so `installHost` called there comes after every Module body.
A plugin has no host before the app runs, so it can not install earlier as `loadModule` does.

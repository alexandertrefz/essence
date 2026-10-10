# Change Log

## [Unreleased]

- Work that has not run is a value. A `Future<Value>` describes work, and
  building one runs none of it; `start` puts one in flight and answers the
  `Started<Value>` of that one run; `complete` waits for what either answers
  with. A Function whose body writes `complete` hands its caller a Future and
  declares `-> Future<…>`, so there is no `async` and no `await` and no word in
  front of a Function. `Async.deferred` and `Async.sleep` are where a future
  with nothing behind it comes from; `map`, `andThen`, `within` and `attempt`
  build one out of another; and a List of them becomes one description with
  `inSequence`, `all`, `all(atMost:)`, `race` or `firstValue`. `Http` is the
  one Namespace that reaches a host at all: `Http.send` and the six verbs
  answer a Response or the reason there is none — a status is not a failure, so
  a 404 is a Response — and a deadline is `::within(milliseconds:)` on the work
  rather than a member of the request. A test BODY may `complete` whatever it
  likes: the runner drives one test at a time and waits for each. A test's
  name, a `benchmark` body and a property body still refuse it, which is what
  `complete-outside-future` says.
- The two words asynchrony is written with are lit, offered and fixed:
  `complete`, which waits for what a Future or a Started answers with, and
  `start`, which puts a Future in flight and answers the one run of it. Both
  are ordinary Identifiers everywhere else, so each is lit where an Expression
  follows it on the same line and a value still called `start` reads as the
  name it is; Semantic Tokens correct whatever a line-based rule can not see.
  Hovering either says what it answers with — the Value waited for, the Started
  put in flight — and the Completion list offers both where a value goes,
  beside `complete`, `start` and `function-completing` snippets. The
  lightbulb answers four of the five Diagnostics the Compiler reports about
  them: a future whose value goes nowhere is offered both words, a `complete`
  in a body that declared something else offers to wrap that declaration in
  `Future<…>`, a word in front of a value that is neither a Future nor a
  Started offers to take itself away, and a mismatch that is one missing
  `complete` offers to write it. A Started nothing observes is the fifth, and
  it is a judgement no edit can make. Every walk the Server does reads the two
  words as well: folding, selection ranges, document symbols, call hierarchy,
  inlay hints, signature help and rename.
- Every block of the language is a snippet now — eighty of them, where
  there were twenty-five — and the Language Server offers each one where it
  parses and nowhere else: `static` and `overload` inside a Namespace body,
  `expect` and `require` inside a test, `with` and a closure where a value
  goes, a `case` handler between a `match`'s braces. The Keyword and the block
  that share a name stand side by side in the list, told apart by their icons,
  and each entry says what accepting it writes. The extension no longer
  contributes a `.code-snippets` file of its own: VS Code loads one whenever
  the language is active rather than only when the Server is off, which would
  offer every prefix a second time and unscoped. The generated file still
  ships, as the export other Editors read and as user snippets for anyone who
  turns the Server off.
- The test vocabulary is lit: the `tagged`, `skipped` and `focused` Modifiers,
  the `across` of a table test, the `matches snapshot` of an assertion and the
  `from` of a named one, and `@example` beside `@param` and `@returns` in a
  documentation block. A Match Guard whose Condition begins with a lowercase
  name — `case { x, y } where x::is(y)` — is lit like every other `where` as
  well, where it used to read as ordinary text.
- Four refactorings under the lightbulb, on code that already compiles: an
  Expression lifted out of its Statement as a Constant, a Constant written back
  into every read and its declaration taken away, whole Statements written as a
  Function beside the one they were in with the names they read as its
  Parameters, and a test's repeated `expect f(…)::is(…)` lines collected into
  `across [ … ]` rows. An extraction has to call what it lifted out something:
  it derives a name from what the code is about and opens rename on it once the
  edits have landed, so the placeholder is an invitation rather than a decision
  made for you.
- A project's settings live in one file at its root, `essence.json`, and the
  editor reads the same one `essence test` does. `exclude` names the
  directories that are not its sources — the Problems panel stays out of them
  — and the NEAREST file wins, so a nested project draws its own boundary and
  one folder of a multi-root workspace no longer silences a directory in
  another. `test.skipTags` names the tags no run selects and `test.contracts`
  asks for the goals a file's declarations promise, each read per project: with
  `test.contracts`, a file that declares a Namespace is run for its `contracts`
  suite whether or not it wrote a `tests { … }` block.
- A mistake in `essence.json` is shown on `essence.json` — an unknown key, a
  setting of the wrong shape, a file that will not parse — as a warning with a
  span, on the line that holds it, ending on what is in force meanwhile. While
  the file is open its unsaved text is what is reported on. A `package.json`
  that still spells the old `"essence"` key is told so, on the key.
- `essence.json` reads as JSON with comments, so a reason written beside a
  setting is not an error, and it is checked against the schema this extension
  ships: completion over a key, hover for what it does, and a warning where a
  value is not one the reader accepts.
- The `essence.tests.skipTags` setting is gone. Which tags a run skips is a
  fact about the project rather than about the reader, and it is
  `test.skipTags` in `essence.json` now — one list, obeyed by the editor and
  the terminal alike. `essence.tests.enabled`, `essence.tests.coverage` and
  `essence.tests.debounce` stay: those are yours.
- The live test session runs in an installed extension. It bundles each test
  file with esbuild, which it looked for in a `node_modules` an installed
  extension does not have, so every file reported `bundle-failed` and no test
  ran. The extension ships esbuild's WebAssembly build beside the server, one
  package for every platform, and starts it on the Node the server runs on, so
  a `PATH` without `node` does not stop it either.
- A Language Server that hangs rather than stopping is killed on every
  machine. The language client kills it with a script it looks for beside its
  own file, and the bundled extension looked for that script where it had been
  built, so anywhere else a hung server outlived a restart. The script ships
  beside the extension now, and the extension finds it there.

## [0.7.0]

`Result`, choices that list their own cases, and a much larger standard library.
Ships toolchain 0.5.0.

### Language

- `Result<Value, Failure>`, with the cases `#Value` and `#Failure`, sits beside
  `Optional`. `allValues` and `firstValue` work over a list of results, and a
  result crosses to and from JavaScript.
- `Optional` gained `or`, `pair`, `toList` and a `hasValue` that takes a
  predicate.
- A choice lists its own `cases` through the new `Enumerable` protocol, so a
  payload-free choice no longer needs a hand-written list. Completion offers
  those cases.
- A dictionary crosses to JavaScript as a `Map`, and can be built from a host's
  entries.

### Standard library

- Renamed or moved (breaking):
  - `Integer | Rational` is named `Scalar` and is in the prelude.
  - The four inequalities moved from `Orderable` to `Comparable`.
  - `ResultList::failures` is now `reasons`.
  - The grouping methods are now `group(on:)` and `tally()`. `index(on:)` builds
    a dictionary with one entry per item.
- Added:
  - Statistics beyond the mean for a list of numbers.
  - Number theory methods on `Integer`, and reading and writing an integer in
    another base.
  - Character classification on `String`. Both parsers read the notation the
    language itself writes.
  - Number formatting: digit grouping, sign style, percentages, scientific
    notation, minor units as a scaled decimal, and a rounding direction for the
    last digit of `toString`, including `NearestEven`.
  - The same formats for irrational numbers, plus decimal approximation and
    tests for sign, zero and wholeness.
  - `Ordering::then`, and an order for `Boolean`.
  - A source of randomness, `Terminal.readLine` and `Terminal.describe`.
  - More `Dictionary` and `List` methods: cut, fill, window, transpose, set
    operations, ordering a dictionary by its keys, and building one from keys
    and a function.

### Performance

- String search, split, trim and reading the ends no longer build intermediate
  pieces. An ASCII string is read by code unit.
- `removeDuplicates` is built on `tally()::keys()` instead of a quadratic
  native.
- `partition` walks the list once and returns `{ accepted, refused }`.
- Sorting on a key reads the key once per item.
- `lastIndex(where:)` walks backwards natively.
- Choice and record dictionary keys are encoded canonically.

### Editor

- The Problems panel skips the directories listed under `"essence": { "exclude":
  [ … ] }` in the nearest `package.json`, and `essence test` reads the same
  list. A file you open, import or name on the command line is still analysed. A
  change to the list applies without a restart. The setting used to be
  `essence.test.exclude`; written there, it now reports where it moved.

### Fixes

- A generic namespace that cannot be `Generatable` is reported instead of
  silently skipped.
- A counterexample shrinks through its `Generatable` conformance.
- An argument that fits the payload of a case gets a suggestion that names the
  case, for every case it fits.
- A diagnostic no longer prints the internal error type, and a rejected call no
  longer leaks its type parameter name into the errors after it.

## [0.6.0]

Dictionaries, the `define` expression, decimal literals, and a formatter
readability pass. Ships toolchain 0.4.0.

### Language

- `Dictionary<Key, Value>`, with literals for a dictionary (`["kim" = 7]`), the
  empty one (`[=]`) and an update (`[ages with "kim" = 8]`). Its API mirrors
  `Record`'s. `NonEmptyDictionary` is its proven form, and `groupedBy` and
  `tallied` build a dictionary from a list.
- `define` picks a value by condition: `as #Win if
  scored::isGreaterThan(conceded)`, further arms, then `as #Loss otherwise`.
  Each arm is narrowed by the arms above it. The expression takes its type from
  context, and its arms count for coverage and mutation testing like any branch.
  `define` and `otherwise` are now keywords.
- Decimal literals: `0.75` is a `Rational`.
- `import` and `export` blocks are grouped by file: `from "./Season.es" { … }`.
- New warning `redundant-key-check`, for an `if` on `hasKey` that is followed
  directly by the lookup it guards.
- A table test's rows are checked against the row parameter's type.
- A rational literal with a part too large to read is an error. It used to hang
  the compiler.
- A specific error raised while the parser tries an alternative reading is
  reported, where it used to be swallowed.

### Formatter

- A method chain with one link breaks before the link, as in `expect
  shipping(…)` over `::is(0)`, and no longer leaves the argument on a line of
  its own.
- A `require` pattern too wide for its line breaks one member per line.
- A case payload hugs through the cases that wrap it. A record or list hugs
  after other arguments.
- A list of bare cases fills its lines the way a list of numbers does.
- An interpolation hole that holds only a name is never split.
- A value that opens a block stays on the line of its `=`.
- A union alias that breaks aligns its `|` under the `=`.
- A generic list and a refinement's `where` break when the line overflows.
- `matches snapshot` moves down a line when that keeps the value on one line.
- A blank line follows every member that has a body.
- When the clauses of a head break (a guard, a `match` return type, a
  namespace's `for` and `is` clauses, an empty parameter list), the `{` goes on
  its own line.

### Editor

- Import blocks are written by file, one name per line. Auto-import adds to the
  module's existing group or opens a new one. Removing the last unused name
  removes the group. Groups fold.
- Completion works inside an import block. Inside a `from` it offers the
  workspace's modules as relative paths. Inside a group it offers what that
  module exports. On an empty line it offers a group for each module the block
  does not name yet. An export block also offers the module's own unexported
  names.
- The gutter shows coverage line by line: green where the tests ran a line, grey
  where they did not, and amber where they ran only part of it. Amber cases are
  a one-line `if` whose `else` was never taken, an `if` without `else` whose
  condition was never false, and a `match` arm no value reached. Turning
  `essence.tests.coverage` off removes the marks.
- Gutter marks for tests and coverage are rounded squares, so they are not
  mistaken for the source-control bar.
- The Problems panel lists the whole workspace, not only open documents.
  Analysis starts from the files nothing imports and covers every module below
  them. Results arrive one file at a time, so hover and completion in the active
  document are not blocked. Closing a file keeps its problems; deleting it
  removes them.
- With coverage on, an edit re-runs only the tests that reached the changed
  lines.
- A decimal literal is highlighted as one number. A member path on a whole
  number, `1.foo`, is still a member path.
- `define` is highlighted, completed wherever an expression can start, and has a
  snippet. Completion works inside a half-written arm.
- Dictionary literals have hover, case completion in keys and values, rename,
  folding, selection by entry and signature help. An update written in the wrong
  brackets has a quick fix. The debugger prints a dictionary in its literal form
  and expands it into its entries.
- Completion works inside the head of an `if` or a `match`. Hovering past the
  end of a line shows nothing.

## [0.5.0]

Live tests in the editor. Essence has a `tests { … }` section and an `essence
test` runner, and this release adds the editor side: the workspace's tests run
as you type, with results shown in place. Ships toolchain 0.3.0.

### Tests in the editor

- The Testing view lists every test in the workspace, read from the compiled
  module and not from a previous run. A test that has never run is listed on its
  line, and a file that stops compiling keeps its last results. A test keeps its
  result and its place in the tree when it moves within a file.
- Tests run from the ▶ button, the Run lens, Refresh, a profile for each tag, or
  **Essence: Re-run Failed Tests**. All of them go through the language server's
  session. A failure shows the assertion, the value of each sub-expression and,
  for an `is`, a diff of the two sides. Output a test printed is shown under
  that test.
- The gutter marks each test's lines by its last result. A failed `expect` has
  its own mark with the explanation on hover. Recorded values are shown as inlay
  hints.
- A failed `expect` is a diagnostic with the code `test-failed`, so it appears
  in Problems. Three related diagnostics:
  - `similar-tags`: two tags one typo apart, reported on the rarer one, with a
    rename.
  - `lonely-tag`: a tag only one test carries.
  - `focused-tests-remain`: a `focused` test left in a file, with a quick fix
    that removes the focus.
- **Run with Coverage** reports lines and branches to VS Code's coverage view
  and marks unexecuted lines in the gutter. It also reports every `match` arm no
  value took and every case of a `choice` no test built. It uses
  `essence.tests.coverage`, which the command turns on for the workspace.
- Settings: `essence.tests.enabled` turns automatic runs off and leaves manual
  runs working. `essence.tests.skipTags` names tags no run selects.
  `essence.tests.debounce` sets how long to wait after an edit. **Essence: Show
  Test Session Output** shows what each cycle ran and found.
- Every editor feature works inside the `tests { … }` block: hover, go to
  definition, document highlight, rename, completion, signature help, inlay
  hints, semantic colouring, folding, expand selection, call hierarchy and quick
  fixes. Renaming something the implementation declares updates every test that
  uses it, in the file and in a `.tests.es` file beside it. A table's row, a
  `for any` parameter and the names a `require MATCHER = EXPR` binds can be
  renamed too.
- A test written `across` a list of rows is listed once per row, and each row
  reports under the name it renders, so a failing table shows which row failed.
- A test written `for any (…)` runs on generated values. A failure shows the
  shrunk counterexample, one value per line, and the seed, as an `essence test
  --seed` command that reproduces it.
- A `benchmark` is highlighted, has a snippet and is listed in the Testing view.
  Automatic runs skip it; run it from its ▶. The measurement is not shown in the
  editor yet.
- **Accept snapshot** appears above a test whose last run produced a new or
  different snapshot. It re-runs the test and records the result. The
  `__snapshots__` file is written beside the source, and a change to the source
  arrives as a normal, undoable edit.
- **Debug** steps through a test. The Debug profile and the Debug lens start an
  `essence` debug session over a build that includes the tests section, limited
  to the selected tests.

### Starting the server and the CLI

- The language server no longer depends on `PATH`. The bundled server, or a
  configured `.js` bundle, runs on the Node that VS Code ships. It was spawned
  as `node` before, which failed when VS Code started without the shell's
  `PATH`. The same applies to a `.js` CLI bundle the debugger runs.
- Bun, Node and an installed `essence` are found when `PATH` has none of them.
  The extension looks on `PATH`, then where each installer puts them
  (`~/.bun/bin`, Homebrew, volta, fnm, nvm), then asks the login shell. The new
  settings `essence.bun.path` and `essence.node.path` name either one directly.
- `essence.server.path` and `essence.cli.path` accept `${workspaceFolder}`, `~`
  and paths relative to the workspace, so a repository can commit a working
  `.vscode/settings.json`.
- If the configured language server cannot run, the bundled one runs instead,
  with a warning.
- A startup failure writes the `PATH` the extension host saw, and every
  directory it searched, to the Essence output channel. It also recognises the
  bare launchd `PATH` on macOS, which only a full relaunch of VS Code fixes.

### Language

- Default parameter values: `(_ description: String = "")`, and a call may leave
  the argument out. A record parameter's default is a record, possibly partial,
  that fills in what the caller did not write. The members of a case payload
  default the same way. The editor shows which arguments and members can be left
  out.
- Record shorthand and member paths:
  - `{ width }` is short for `{ width = width }`.
  - A member path can stand where a function from the record is expected:
    `rows::sort(on .tag)`, `boxes::map(.value)`.
  - `with` takes a dotted key to update a nested member: `{ config with
    server.port = 8080 }`.
  - Completion offers the members a leading dot can name. Renaming either side
    of a shorthand member writes it out in full, and each step of a path can be
    renamed.
- A protocol method may have a body, and a protocol may extend another.
  `protocol Orderable is Comparable` provides `isLessThan`, `isGreaterThan`,
  `isBetween`, `clamp` and the rest from one `compare(to:)`, and `Equatable`
  provides `isNot` from `is`. A conforming namespace inherits the bodies and may
  override them. Completion offers the provided methods, and go to definition on
  a call goes to the protocol that wrote the body. A provided method that
  clashes with a declared one is an error.
- `Printable` is derived for a choice with only payload-free cases. A whole
  `Rational` prints as `3`, not `3/1`. A list prints the way it is written, with
  strings quoted.
- More refinements, proven in more places:
  - `NonEmptyString`, `NonNegativeInteger`, `PositiveInteger`, `NonZeroRational`
    and `NonEmptyKeyedNumberList` join `NonZeroInteger` and `NonEmptyList`.
  - Methods that use a proof return a plain value: `firstItem` and `highestItem`
    on a proven list, `divide(by:)` with a proven divisor, `raise` with a proven
    exponent.
  - A written value proves its own predicates: `[1, 2, 3]` is a `NonEmptyList`.
  - A proof survives as a type argument, a program's own predicate aliases take
    arguments, and a predicate's body decides what its complement admits.
  - A fallback that a proof makes unreachable is the warning
    `fallback-never-used`, with a quick fix that removes it.
  - Completion on a written receiver offers the methods its proof unlocks, and
    hover on a predicate shows what it proves.

### Standard library

- Renamed (breaking): `greatest…` to `highest…`, `value(withDefault:)` to
  `value(defaultingTo:)`, `hasAnyContent` to `hasCharacters`, and
  `toString(formatAs:)` to `toString(as:)`. `hasItems` now takes a quantifier,
  and `everyItem(where:)` filters.
- Added: `enumerate`, `indices`, `firstItems`, `lastItems`, `lastIndex(where:)`,
  `group(on:)`, `sort(on:)`, `sort(in #Descending)`, `OptionalList::values`,
  `String::count(of:)`, `Optional::andThen`, `Integer::isMultiple(of:)` and a
  `Rational::round` to a number of places.
- Every method that can return empty has a `defaultingTo:` overload. `clamp` and
  `isBetween` take their bounds in either order. `sort` is stable and documented
  as such. Every overload is documented, and hover shows that documentation.

### Performance

- An `Integer` stays a JavaScript number until it leaves the safe range.
- A list shares storage between versions and copies only what an edit touches.
- A repeated build is served from a bundle cache, and the analysed standard
  library is kept on disk between runs.
- The language server answers every request from one analysis cache. A document
  you only scroll through is not recompiled, and a closed module's diagnostics
  reach the editor through the modules that import it.

### Formatter

- A list keeps its comments in place and hugs a block only when the block fits.
- A function type too wide for its line breaks.
- A run of static properties aligns its `=`.
- An `else` that holds a single `if` stays a block.
- A header breaks around a trailing default that fits on one line.
- CRLF sources are accepted.

### Embedding

- `esc build --embed` builds a module that a JavaScript host loads through
  `@essence-lang/client`: one constructor per case of each exported choice, a
  JavaScript function for each declared function, and a union of string literals
  in the `.d.ts` for a payload-free choice.
- A Bun plugin joins the Vite plugin, so a `.es` import works under both. A dev
  server reloads only what an edit reached.
- `Terminal` writes through the console on a host without streams, so a bundle
  runs unchanged on Deno.

## [0.4.0]

Destructuring, checked refinements, `Optional` as a choice, a `Terminal`
namespace and an optimising compiler. Ships toolchain 0.2.0. Every editor
feature supports the new syntax.

- Destructuring works wherever a value is taken apart. The record matcher of a
  `match` also works in function parameters, in `constant` and `variable`
  declarations and in a case payload's parentheses: `constant { matching, rest }
  = list::partition(where …)`. The editor follows a pattern's names. Renaming
  either side of a bare `{ width }` writes the `as` that keeps the other side's
  meaning.
- Checked refinements: `type NonZeroInteger = Integer where @::isNot(0)`
  declares a type by a predicate, and the compiler tracks the proof.
  `divide(by:)` with a `NonZeroInteger` returns a `Rational`, not an `Optional`.
  `NonEmptyList<ItemType>` returns `firstItem` and `lastItem` directly. A plain
  `Integer` where a proven one is required is an error.
- `Optional` is a nominal choice. `#Value` and `#Empty` are ordinary cases,
  matched and completed like any other. `Nothing` was removed, and the unit type
  is the empty record `{}`.
- A case matcher binds its payload to a name, or a pattern, in its parentheses,
  and a guard can use what it bound.
- `Terminal.print`, `Terminal.inspect` and `Terminal.write` replace `__print`.
  The `__` sigil was removed from the language.
- The compiler optimises its output with fourteen named passes. Compiled
  programs run 2.8 to 20 times faster on the measured benchmarks.
- `Number.Pi`, `Number.Tau`, `Number.E` and `Number.GoldenRatio` are exact, and
  stay exact through arithmetic for as long as the arithmetic allows.
- Renamed: `compareTo` is now `compare(to:)`, and `anyItem` and `everyItem`
  label their predicate `where`, like every other predicate in the standard
  library. The editor's rename handles both.
- An argument mismatch is reported against the receiver as written. A string
  interpolation that would call the `toString` it is written in gets a warning.
- `essence.inlayHints.enabled` turns inlay hints off. The server re-reads the
  setting on every configuration change and refreshes open editors.
- The ruler at column 80 is no longer an editor default for Essence files.
- An audit fixed 51 bugs across the toolchain.

## [0.3.0]

A debugger: the Essence debug adapter, `essence dap`.

The language server the extension bundles is now the published
`@essence-lang/language-server` package, pinned by version, and the standard
library comes from `@essence-lang/standard-library` the same way.

- `F5` on an `.es` file compiles it and starts it under the debugger, with no
  `launch.json`. Breakpoints, stepping, call stacks and watch expressions use
  source lines, through the compiler's new source maps.
- The debug session is the CLI's own `dap` command, which speaks the Debug
  Adapter Protocol. The binary that compiles the program also drives it under
  Node's inspector, so the bundle and its source map always match.
- Call stacks use Essence names: the author's names demangled, a `match` shown
  as one construct, standard library frames as `List.sorted`, and
  compiler-generated frames hidden (`glueFrames: "subtle"` shows them greyed
  out).
- The Variables view shows values the way `Terminal.inspect` prints them, such
  as `3/4`, `"text"`, `Ordering#Less` and `{ width = 3, height = 4 }`, including
  expanded children.
- Stepping skips the prelude and the runtime. `stopOnEntry` pauses on the first
  statement the author wrote.
- "Uncaught Exceptions" pauses a failing program on the mapped line, with the
  failure's message. The Debug Console evaluates JavaScript in the compiled
  frame. Results are shown as Essence values, and a single identifier such as
  `ok?` is retried under its compiled name.
- `keepArtifacts` keeps the compiled bundle for reading. `artifact` debugs a
  precompiled bundle without compiling.
- Modules: a file is analysed together with the modules it imports, and
  diagnostics in an imported file are reported there even when it is not open.
  - Go to definition follows an import to the declaring module.
  - Find All References and rename cover every file in the workspace, and Go to
    Symbol in Workspace searches all of them.
  - Completion offers what other modules export and adds the import on accept.
  - An unknown name, type, protocol or method has a quick fix that adds the
    import, and an unused import has one that removes it.
- The CLI is found through `essence.cli.path`, then a checkout open in the
  workspace, then `PATH`. Like `essence.server.path`, the setting is ignored in
  untrusted workspaces.

## [0.2.0]

Quick fixes, call hierarchy, and a more complete grammar.

- Quick fixes, keyed by diagnostic code: add the arms a `match` is missing,
  remove a case that can never match, apply a "Did you mean" suggestion, turn a
  reassigned constant into a variable, drop a redundant parameter label, and add
  the `else` a function needs to return on every path. Writing out an inferred
  type is offered as a refactoring wherever an inlay hint is shown.
- Call hierarchy (`Shift+Alt+H`) for the current file, incoming and outgoing.
- Completion inserts the whole call with its argument labels: accepting
  `replaceFirst` writes `replaceFirst(of , with )` with a tab stop at each
  value. Each overload is its own item, so the inserted labels match that
  overload. Keywords are offered, `#` opens case completion, and names in scope
  show their types and documentation as methods already did.
- Doc comments are highlighted as documentation: `@param` and `@returns` as
  tags, the parameter they name as a parameter, and backtick spans as code. A
  `§§` block no longer looks like a `§` note. Pressing Enter inside one
  continues it.
- The grammar now covers `declarations`, `is` and `where`, the `~>` of a typed
  record literal, wildcards, generic brackets and namespace properties. A
  capitalised name followed by `(` is a type again, not a function.
- Semantic tokens mark choice cases as enum members and standard library names
  as default-library names.
- Hover, completion, signature help, inlay hints, rename and the outline work
  inside a match case's guard and literals. They used to stop at the case body,
  so a name in `case X where …` was invisible to them.
- Double-clicking an inlay hint writes the type it shows into the source. The
  outline includes declarations nested inside functions and `if` blocks, and
  labels each with its type.
- Formatting no longer fails silently on a file with a typed record literal.
  `Type ~> { … }` was printed without its `~>`, which changed the file's
  meaning, so the formatter's safety check rejected the result and Format
  Document did nothing.
- Snippets cover the whole language, with tab stops: `namespace`, `protocol`,
  `choice`, `overload`, `match`, `doc` and the rest.
- The status bar shows whether the language server is running and restarts it on
  click. A failure to start says what failed and why. Untitled buffers set to
  Essence get every feature.
- Tabs, a ruler at column 80 and `esfmt` as the formatter are the defaults for
  Essence files, matching the formatter.

## [0.1.0]

Adds the Essence Language Server, bundled into the extension — it runs on the
Node that ships with VS Code, so nothing needs to be installed.

- Diagnostics from the Parser, Enricher and Validator, with stable codes and
  unreachable Match cases greyed out rather than underlined.
- Go to definition, find references, document highlight and an outline.
- Renaming, covering argument labels, Methods and Record members, plus linked
  editing of a name's other occurrences as it is typed.
- Completion, including Record members, Methods after `::`, Namespaces after
  `::<`, argument labels and Record literal members.
- Signature help, Type hovers, semantic tokens, folding ranges, selection
  ranges and inlay hints.

Also corrects the grammar: `import`, `export` and `from` are ordinary
Identifiers in Essence and are no longer highlighted as keywords, and String
Literals have no escape sequences, so backslashes are no longer highlighted as
though they did.

## [0.0.6]

- Add support for the namespace keyword.

## [0.0.5]

- Add syntax support for comments.
- Improve and add more snippets.

## [0.0.4]

- Add snippets.
- Add keywords and improve rendering for `@`.

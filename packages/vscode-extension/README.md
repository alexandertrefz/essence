# Essence for VS Code

Language support for [Essence](https://github.com/alexandertrefz/essence). Syntax
highlighting comes from a TextMate grammar refined by semantic tokens;
diagnostics, Quick Fixes, renaming, go-to-definition, hovers, references, an
outline, call hierarchy, completion, signature help, formatting, folding,
selection ranges, code lenses, inlay hints and the live test session all come
from the Essence Language Server.

## Getting started

The **Get Started with Essence** walkthrough opens after the first install. Its
five buttons create a project, write a small program, and run, test and debug it.
**Welcome: Open Walkthrough…** brings it back.

## Features

### Diagnostics

Parser, Enricher and Validator diagnostics appear as you type, debounced by
roughly 200ms. Each carries a stable code (`missing-case`, `unreachable-case`,
`missing-return`, …) so it can be filtered independently of its wording, and the
code links to its section on the website. A
Match case that can never match is greyed out rather than underlined — it is
dead, not wrong. A file is analysed together with the Modules it imports, so
an edit is checked against what its dependencies actually export, and a
problem inside an imported file is reported there even when it is not open.

### Quick Fixes

Every Diagnostic carries a stable code, and the ones with a mechanical fix
offer it under the lightbulb (`Ctrl+.`):

- `missing-case` scaffolds an arm for each Case the Match does not handle. The
  bodies are left empty on purpose — the `missing-return` behind each one is
  the hole to fill. A member no Matcher can name shares a trailing `case _`,
  which goes last so it cannot shadow an arm above it.
- `unreachable-case` removes the Case that can never match.
- The "did you mean" Diagnostics — an unknown name, Type, Protocol, member,
  Method or Case — take the suggested spelling.
- An unknown name, Type or Protocol that another Module in the workspace
  exports offers to import it, writing the `import { … }` block or adding to
  the one already there; an unknown Method offers the Namespace that declares
  it the same way.
- `unused-import` removes the import nothing uses.
- `constant-reassignment` turns the Constant into a Variable.
- `redundant-parameter-label` drops the label.
- `redundant-interpolation-to-string` drops a `::toString()` a String
  Interpolation would have called anyway.
- `missing-return` adds the `else` a Function needs to return on every path.

### Refactorings

The lightbulb also carries the edits no Diagnostic asks for — offered on code
the Compiler is happy with, and never preferred, since each is one of two ways
to spell something rather than a repair:

- **Extract to a Constant** lifts the Expression a selection sits in above its
  Statement and leaves the Constant's name where it stood. The name is derived
  from what the Expression is about — the Method a call invokes, the member a
  lookup reads — and is a placeholder: rename opens on it as soon as the edits
  land. Where the position decided the Expression's Type, as it does for a
  bare `#Case` or a written List a Parameter admits to a `NonEmptyList`, the
  Constant writes that Type.
- **Inline 'x'** is the other direction. A local Constant's value is written
  into every read and the declaration goes, offered from the declaration and
  from any read of it.
- **Extract to a Function** writes whole Statements as a Function beside the
  one they were written in, with the names they read as its Parameters and
  their Types spelled out. A selection ending in a `<-` becomes a Function
  answering that Type; one that answers nothing becomes a Function of the unit
  Type `{}`, called as a Statement.
- **Write it as a table test** collects a test's repeated
  `expect f(…)::is(…)` lines into `across [ … ]` rows and leaves one
  expectation reading them.

Writing out an inferred Type is offered as a refactoring wherever an inlay hint
sits, and an inlay hint can be double-clicked to the same end.

Moving a top-level Declaration to another Module is offered on its name under
the same lightbulb (`Ctrl+.`): the Declaration travels with its `///` block into
a sibling file or into a new one named after it, the Module it left imports it
back where it still reads it, and every entry in the workspace that named it is
retargeted. It is refused where the Declaration reads something its Module keeps
private, since there is nowhere for that name to follow it.

### Navigation

Go-to-definition (`F12`), Find All References (`Shift+F12`) and document
highlight work on every name that resolves, including Methods, Namespace
properties and Record members, and they follow imports: definition on an
imported name lands in the Module that declares it, and references are
collected from every file in the workspace that uses it. Highlighting
distinguishes the occurrences that bind a name from those that read it. The
outline (`Ctrl+Shift+O`) lists declarations with their Types, reaching the
ones nested inside Functions and `if` blocks, and Namespaces expand to their
Properties and Methods; Go to Symbol in Workspace (`Ctrl+T`) searches the
declarations of every file at once.

Go to Type Definition leads from a value to the record, choice or alias that
types it. On a function it leads to what a call gives back, and on a list or an
`Optional` to what it holds.

Go to Implementations (`Ctrl+F12`) on a protocol lists every namespace that
conforms to it, in the workspace and the standard library. On one of its methods
it lists the methods that answer it.

Show Type Hierarchy on a protocol shows the same as a tree: the protocols it
extends in one direction, and what extends it or conforms to it in the other.

Call hierarchy (`Shift+Alt+H`) shows what calls a Function or Method and what
it calls, across the workspace. Overloads aggregate under the name they share.

The path in a `from` clause is a link to the file it names, and a URL in a `///`
comment opens in the browser.

### Renaming

Renaming (`F2`) covers lexically scoped names — Constants, Variables,
Functions, Parameters, Namespaces, Type Aliases and Generic Type Parameters —
as well as names that resolve through Types: Methods, properties and Record
members. Argument labels rename together with the Parameter declaring them.
Record Types are structural, so member occurrences are grouped across every
subset-related Record shape in the workspace. A rename crosses Module
boundaries — an exported name changes in every file that imports it, the
import entries included. Builtins and the standard library are rejected.

Editing a name also updates its other occurrences as you type, without
invoking rename at all.

Renaming or moving a `.es` file — or a directory of them — rewrites the
specifier of every entry that named it, and of every entry the file itself
wrote, before the move happens. The edit arrives with the rename, so the file is
never on disk under a name nothing points at.

### Completion & signature help

Completion offers the names in lexical Scope, Record members and Namespace
properties after `.`, Methods after `::`, Namespaces after `::<`, Cases after
`#`, keywords, argument labels, and the members of the Record Type a literal is
being written for. Names are only offered where they actually resolve —
Constants and Variables do not hoist, so they appear only after their declaring
Statement. Names another Module in the workspace exports are offered too, and
accepting one adds the import.

Accepting a Function or Method writes the whole call, argument labels and all,
with a stop at each value: `replaceFirst` inserts as
`replaceFirst(of , with )`. An overloaded name is offered once per Overload, so
the labels inserted are the ones that Overload actually takes.

After a value, `.match`, `.define` and `.constant` write around it. Accepting
`match` in `light.match` gives `match light -> … { … }` with an arm for every
Case.

Code pasted from another Essence file brings the imports it needs. Holding Shift
while dropping a `.es` file into the editor imports what it publishes.

Signature help shows the invoked signature and advances the active Parameter
as Arguments are typed, listing every Overload where a Method is overloaded.

### Hovers, semantic tokens & inlay hints

Hovering shows the inferred Type of any Expression, with full signatures for
Functions and Methods, their documentation and its examples. A name from the
standard library links to its page on the website. Semantic tokens classify each Identifier by what it
resolves to, which a grammar alone cannot determine — including which names
come from the standard library. A capability, such as `terminal`, and what is called on it carry the
modifier `capability` and a colour of their own. Inlay hints annotate declarations written
without a Type annotation, and double-clicking one writes it into the source;
Others show what changes the meaning: `lazy` before an argument that runs only
if the call needs it, `→ Rational` and `→ any Shape` after a converted value, and
the type a condition proved of a name. Each of these has a setting, and
`essence.inlayHints.enabled` turns all hints off.

### Compiled output

**Essence: Show Compiled Output…** opens what the compiler makes of a file
beside it: the JavaScript, or the parsed, typed, simplified or optimised tree.
The view follows the active file and changes as you type.

### Tests, live

The workspace's tests run as you type. Saving — or simply typing — re-runs the
test files the change reached and nothing else: a failed `expect` appears in
Problems with the same labels `essence test` prints, and the values a run
recorded appear beside the lines that produced them, including every `constant`
a test body writes and every line ending in a `//?` value comment. Run and Debug
lenses sit above each `test` and `suite`.

The Testing view lists every test the workspace holds — files, then suites,
then tests — including the ones a filter left out, each on the line it was
written on. What it draws comes off the compiled Module's own manifest rather
than off a run, so a test that has never run is listed, and a file that stops
compiling half way through a keystroke goes on saying what it last said instead
of emptying. Names are structural, so moving a test up a file keeps its result,
its selection and its place in the tree.

Running goes through the Language Server, which owns the session: the ▶ beside
a test, the tag profiles ("Run slow", one per tag anything carries), Refresh,
the Run lens and **Essence: Re-run Failed Tests** all ask it for a run and wait
for the results to arrive like any other. Nothing starts a second runner beside
the one already watching the workspace.

Down the gutter, the lines of every test are marked by what it last did — green
for passing, red for failing, grey for skipped and amber for a test some other
test's `focused` silenced — and the line of a failed `expect` carries a dot of
its own, with the whole explanation on hover and a mark in the overview ruler.
The values a run recorded are drawn by the Language Server as inlay hints,
which is one answer to one question: this extension deliberately adds no ghost
text of its own beside them. They are inlay hints in the full sense, so
`essence.inlayHints.enabled` turns them off along with the Type annotations.

A failure opens beside its line with the expected and the actual value. One of a
snapshot has an **Accept Snapshot** button there. A test that stopped with an
error shows its call stack, where each call opens its line. A property test has a
**Re-run with This Seed** button, which draws the values it failed on again.

A benchmark runs when you press its **Run** lens. A second lens then shows the
time against the baseline that `essence test --bench` recorded.

**Essence: Find Surviving Mutants** changes the source in small ways, one at a
time, and runs the tests that reach each change. A change no test notices is
marked in the editor and listed in Problems. It saves your files first, can take
a while in a large project and can be cancelled. Editing a file drops its marks.

VS Code's continuous-run button, in the Testing view and beside each test, stops
and starts the runs as you type. It outranks `essence.tests.enabled` until the
window closes or you change that setting. The button starts off even though the
setting has the tests running, so press it twice to stop them.

**Essence: Show Test Session Output** opens a channel where every cycle writes
one line — what it covered, what it found, how long it took, and whether
something would not compile.

**Run with Coverage** turns the counters on. From then on every line the
counters know about carries a mark down the gutter, whether or not the coverage
view is open — green where the tests ran it, grey where nothing did, and amber
where they ran it but not whole: a one-line `if` whose `else` nothing took, an
`if` with no `else` whose condition was never false, a `match` arm no value
reached — which part, the coverage view says under the statement's branches.
Lines and branches appear in that view as well, and the part a line counter has
no words for is reported as declarations: every `match` arm no value took, and
every Case of a `choice` no test ever built. Because the language is
exhaustive, those are complete statements rather than estimates.

**Filter Coverage by Test** in the Test Coverage view picks one test, and the
view then shows only the files and lines that test reached. The marks in the
gutter keep showing the whole run.

Coverage rides `essence.tests.coverage`, which the gesture turns on for the
workspace — instrumenting compiles a different bundle from the one a build
produces and makes the program do more work on every keystroke, so it stays off
until it is asked for, and turning the setting off stops it.

With coverage on, an edit re-runs only the tests that reached the lines you
changed, and the test files whose tests did not are left standing. It is the
same picture the counters keep, read backwards: a line knows which tests
touched it. This stays out of your way where it could mislead — an edit that
adds or removes a line, or lands on a top-level Constant a whole file leans on,
runs everything, and so does the first run of a file and anything with coverage
off. A narrowed run leaves the coverage marks exactly where the last whole run
put them, so nothing repaints on the keystroke it was meant to make cheap.

Three settings, all read by the server, all about you rather than the project:
`essence.tests.enabled` stops the automatic runs while leaving every gesture
above working — a run you ask for still runs, and still says what it found —
`essence.tests.debounce` is how long a burst of edits may be before it costs a
run, and `essence.tests.coverage` counts what each run reaches. What the
_project_ says about its tests — the tags an everyday run leaves out, whether
the declarations' own goals run — lives in its `essence.json`, and the live
session reads it there, so the editor and `essence test` never disagree about
which tests exist. The extension knows that file: it is edited as JSON with
comments, completed and checked against the bundled schema, and a mistake in
it shows up in Problems on the line that made it.

**Debug** — the profile in the Test Explorer and the lens above a `test` or a
`suite` — steps through the test itself. The file is compiled with its tests
section, and a breakpoint in a test body is a breakpoint like any other: the
same adapter, the same stepping, the same Variables view. A selection reaching
several files opens one session per file, in turn, since a session steps
through one bundle.

### Editing

`///` documentation is highlighted as documentation rather than as a comment:
`@param` and `@returns` read as tags, the Parameter they name reads as a
Parameter, and backtick spans read as code. Pressing Enter inside a `///` block
continues it; a `//` note is left alone, since most of them are one line.

Format Document runs the same formatter as `essence format`, in the Language
Server rather than as a second process. Essence files default to tabs and this
extension as their formatter, which is what the formatter itself assumes.
Format Selection changes only the selected lines, so
`"editor.formatOnSaveMode": "modifications"` works on save.

**File › New File…** offers an Essence module, with its sections in place.

Snippets cover the language: `module`, `namespace`, `protocol`, `choice`, `overload`,
`match`, `doc` and the rest. They come from the Language Server, which offers
each one where it parses and nowhere else. The same set ships as
`snippets/essence.code-snippets` for other Editors and for anyone running
without the Server — install it as user snippets.

### Running and tasks

▶ above an open `.es` file runs it, and the arrow beside it debugs it. The
program prints into the Debug Console. **Tasks: Run Task** lists three tasks
under `essence`: `check` covers the workspace, `build` compiles the open file,
and `test` runs the project's tests. What they report lands in Problems. A
`tasks.json` can name other files or options:

```json
{
	"type": "essence",
	"command": "check",
	"files": ["src/**/*.es"],
	"args": ["--deny-warnings"]
}
```

The tasks run the Essence CLI that ships inside the extension, so they need
nothing installed. `essence.cli.path` names another one.

### Debugging

`F5` on an open `.es` file compiles it and starts it under the debugger — no
launch.json needed. Breakpoints bind on source lines, stepping lands where the
source says, and the call stack and the Variables view speak Essence
throughout: frames carry the names the author wrote (`greet`, `List.sorted`,
a `match` reads as one), compiler glue is hidden, and values render the way
`Terminal.inspect` spells them — `3/4`, `"text"`, `Ordering#Less`,
`{ width = 3, height = 4 }` — expanded children included. The values of the
names in scope also stand at the end of their lines.

The session is the Essence Debug Adapter, which ships inside the extension with
the compiler. It compiles the program and drives it under Node's inspector,
reading the compiler's source maps. Stepping is carried over the runtime. Step
Into goes into the methods the standard library writes in Essence, and
`"justMyCode": true` steps over those too. `stopOnEntry` pauses on the first
statement the author wrote, not on the bundle's bootstrap.

A breakpoint can have a condition (`count::isGreaterThan(4)`), a hit count (`3`,
`> 5`, `% 10`) or a log message (`{name} has {count}`), which prints without
stopping. **Add Function Breakpoint** takes a name, `greet` or `Circle.area`, and
stops on the first line of the body. **Add Inline Breakpoint**
puts one inside a line, on the body of a function literal.

Where a line makes several calls, **Step Into Target** lists the ones to enter.

A launch configuration takes `program` (the `.es` file), `args`, `cwd`,
`env`, `stopOnEntry`, `runtimeExecutable` to run the program on a particular
Node, `glueFrames: "subtle"` to see the hidden frames greyed out,
`keepArtifacts` to keep the compiled JavaScript for reading, and `artifact` to
debug a precompiled bundle without compiling at all. "Uncaught
Exceptions" under Breakpoints pauses runtime failures on the mapped line with
the failure's own message.

An app that runs already, such as a page of Vite's dev server, is debugged with an
`attach` configuration:

```json
{
	"type": "essence",
	"request": "attach",
	"name": "Essence in the app",
	"port": 9222
}
```

`port` is the one given to Chrome's `--remote-debugging-port` or to Node's
`--inspect`. VS Code's JavaScript debugger opens Chrome that way when its own
configuration has a `port`, and both can be attached at once. `url` picks a page by
a part of its address.

The Debug Console, watches, conditions and log messages take Essence. An
expression means what it would mean on the paused line, and the compiler says what
is wrong with one that has a mistake.

`essence.cli.path` debugs through an `essence` CLI of your own instead, and a
checkout of the Essence repository open in the workspace debugs through its own.

## Requirements

None for the language features. The Language Server is bundled and runs on the
Node that ships with VS Code — it is forked from the extension host itself, so
it needs nothing on PATH and cannot be broken by a PATH VS Code failed to read.

Debugging additionally needs a Node to run the compiled program on. It does not
have to be on PATH: it is looked for on PATH first, then where its installer
puts it (Homebrew, volta, fnm, nvm), then by asking the login shell — the
question VS Code asks at launch, and sometimes gives up on. `essence.node.path`
names it outright. Bun is needed, and looked for the same way, only where
`essence.server.path` or `essence.cli.path` names source. `essence.server.path` and `essence.cli.path` accept
`${workspaceFolder}`, `~` and paths relative to the workspace.

The `{ }` in the status bar of an Essence file shows whether the server is
running, which `essence.json` applies and how many tests pass. The server entry
restarts it.
`Essence` in the Output panel carries the server's log, which runtime was used
and where it was found, and any startup failure — including the PATH the
extension host saw and every directory searched. When a configured server
cannot run, the bundled one runs instead and a warning says so.

## Development

Working on the extension itself — the build, the development loops, the manual
debugging walkthrough a release is checked with, and packaging — is covered in
[DEVELOPMENT.md](https://github.com/alexandertrefz/essence/blob/master/packages/vscode-extension/DEVELOPMENT.md).

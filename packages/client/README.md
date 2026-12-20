# @essence-lang/client

Load [Essence](https://github.com/alexandertrefz/essence) Modules from
JavaScript. One call takes a path to a `.es` file and answers with its
exports, compiled, bundled and imported on the way in.

```js
import { loadModule } from "@essence-lang/client"

let math = await loadModule("./math/Math.es")
```

In somebody else's build it is an ordinary import: the Vite, esbuild and Bun
plugins serve a `.es` file as the same marshalled JavaScript — see
[In a bundler](#in-a-bundler). Where the compiling happened at build time
instead, `loadPrebuilt` reads a bundle and the Descriptor beside it with no
compiler in reach at all — see [Prebuilt](#prebuilt).

There is no build step and no artifact to manage. The whole Module graph is
compiled in memory, the bundle is written under the hash of everything it was
compiled from **and by** — every source, the compiler, the standard library,
the runtime — and a second load of unchanged sources reads that file back
without compiling anything, so the Program inside it is evaluated once. An
upgraded toolchain hashes differently and recompiles, which is what keeps a
cache that is never invalidated from serving yesterday's code.

The cache lives in the platform's own cache directory: `$XDG_CACHE_HOME/essence/client`
where that is set, `~/Library/Caches/essence/client` on macOS,
`%LOCALAPPDATA%\essence\client\Cache` on Windows, and `~/.cache/essence/client`
otherwise. `ESSENCE_CLIENT_CACHE` moves it, and `loadModule`'s `cacheDirectory`
option overrides both — for a host that wants its compiled bundles to travel
with its own build output.

Source that does not compile throws an `EssenceCompileError` whose message is
the report `esc` prints: the excerpt, the underline, the Notes and the Helps,
one block per file.

`files` on what comes back is every `.es` source the Module was compiled from —
the whole graph, not the entry alone — and `watchModule` is `loadModule` kept up
to date with them; see [Following the editor](#following-the-editor).

## Values

`exports` holds the Module as ordinary JavaScript: constants as values,
Functions as Functions, Namespaces as objects of the same.

```js
let math = await loadModule("./math/Math.es")

math.exports.PI.toString() // "157/50"
math.exports.square(12n) // 144n
```

| Essence           | JavaScript                            |
| ----------------- | ------------------------------------- |
| `Integer`         | `bigint` out; `bigint` or a safe `number` in |
| `Rational`        | `EssenceRational`                     |
| `String`          | `string`, normalised to NFC on the way in |
| `Boolean`         | `boolean`                             |
| `List<T>`         | `Array`                               |
| `Dictionary<K, V>` | `Map`, at every key Type — entries in the order it holds them |
| `{ a: T }`        | a plain object, closed — an undeclared key is refused |
| `Optional<T>`     | `T` or `undefined`                    |
| `Result<T, F>`    | `{ $case: "Result#Value", item: T }` or `{ $case: "Result#Failure", reason: F }` |
| a Case of a Choice | `{ $case: "Choice#Case", ...payload }` |
| a Case of a Choice with no payloads at all | the bare Case name, `"Up"` |
| `Future<T>` / `Started<T>` | a `Promise`, at a call's answer alone — see [`Work`](#work) |

The mapping loses nothing in either direction. There is no JavaScript number
for `1/3`, so a `Rational` crosses as its two `bigint` parts; a `number` handed
back to one is read for the value it actually holds, so `0.1` becomes
`3602879701896397/36028797018963968` rather than `1/10`. An `Integer` goes out
as a `bigint` at every size — one kind out, so a call's Type does not depend on
how big its answer happened to be — and comes in as either a `bigint` or a
`number` that is exactly an integer a double holds, `2 ** 53` being refused
rather than accepted already wrong. Where there is no
lossless spelling at all the value is refused rather than approximated: an
`Optional` inside an `Optional` would be `undefined` at both levels, and
`#Value(#Empty)` is not `#Empty`.

`Optional` is the one Choice spelled by ABSENCE rather than by a `$case`, and
that holds however its Type was written down. A
`constant present = Optional<Integer>#Value(3)` has one of `Optional`'s Cases
alone for a Type rather than the Union an annotation would have named, and still
crosses as `3n` — the last three rows of the table are every other Choice.
`Result<T, F>` is listed among them rather than beside `Optional`: the two are
one shape in Essence, and only `Optional` is spelled by absence, because
`undefined` says "no value" and has no room for a reason. A `Result` is an
ordinary Choice on this side, and its row above is what the two `$case` rows
already say, written out.

A constant is marshalled when it is read, not when the Module is loaded, so an
export the boundary has no mapping for — the numeric tower above `Rational`,
today — throws where it is read instead of taking the whole Module with it.
Each read builds a fresh value, exactly as `marshaller.toJS(raw.…)` does. Both
of those are `loadModule`'s; a bundler's wrapper reads once instead, and
[`In a bundler`](#in-a-bundler) says what that changes.

Which direction a value is going decides how it is read. Coming out, a value
says what it is — every Essence value but a Function carries its Type — so
nothing has to be told. The Function is the exception: it carries nothing, so
the Type its position declared is what it crosses as — the answer of a call
and a Record member alike come back as JavaScript Functions that marshal
around their calls. Going in, `7` could be an `Integer`, a `Rational` or an
`Optional<Integer>`, so the Type the Module declared is what decides, read off
`surface`. A value that does not fit throws an `EssenceMarshalError` naming the
Type, the value, and where inside it the two parted ways.

```
argument 1 → [1].height: expected Integer, got the string "four".
```

A Dictionary is spelled by its ENTRIES rather than by a position, so a refusal
inside one names the entry and the half of it that is wrong.

```
argument 1 → [2].value: expected Integer, got the string "four".
```

### Dictionaries

A `Dictionary<K, V>` crosses as a `Map`, whatever the key Type is. A plain
object was the alternative, and only for a `Dictionary<String, V>`: one Essence
shape would then have had two JavaScript spellings depending on a Type
Argument, an object hands its integer-looking keys back first however they were
written down, and every other key Type would have had nowhere to go. So an
object is refused with the shape to write instead — `new Map(Object.entries(…))`
builds one.

```js
let ledger = await loadModule("./Ledger.es")

ledger.exports.ages(new Map([["alex", 39n]])) // Map { "alex" => 39n }
```

Every key Type crosses, spelled as that Type is spelled anywhere else: a
`String` is a string, an `Integer` a `bigint`, a payload-less Case its bare
name, a Record or a Case with a payload the object it always is. The last of
those is a key to **iterate**, not one to look up — a `Map` finds a key by
`===`, and the object that comes back is a fresh one, so `get` on an equal
object finds nothing while `for (let [key, value] of …)` gives every entry in
order.

The two containers do not agree about what one key is, and where they disagree
the boundary refuses rather than decides. A Map holds `1` and `1n` apart and a
Dictionary does not, so a Map carrying both is refused on the way in, naming the
entry; and a Dictionary holding two keys that are one JavaScript value — which
only a Namespace writing an `is` of its own for the key Type can arrange — is
refused on the way out rather than handed back an entry short.

That written `is` is the one thing the boundary can not see. It builds with the
standard library's own equality for the key's kind, so a
`Dictionary<NonEmptyString, V>` whose Module calls two Strings equal by a rule
of its own is handed a Map holding both, and holds them as two entries where
that Module says there is one. It is the same unproven crossing a refinement
makes; the refusal above catches the other direction of the same disagreement.

One caveat, and it is about the bundle rather than the value. The two Functions
a Dictionary crosses through carry about 15 kB of store and key encoding behind
them, so a bundle imports them only where the Module's boundary — its exported
values and its exported Types together — names a Dictionary somewhere. A
Dictionary that reaches a position the boundary does not DECLARE therefore has
no door to cross through and is refused, saying so. A Record is the way to
arrive there: it is structurally open, so a value may carry a member its
declared Type does not name, and every other Type crosses from such a member
where a Dictionary does not.

```
return value → .extra: this bundle carries no Dictionary door — it was built
for a boundary that declares none, so a Dictionary can only have reached this
position through something the boundary does not name.
```

Declare the member — `-> { width: Integer, extra: Dictionary<String, Integer> }`
— and the door goes in with it.

## Calls

A call is marshalled on both sides: the Arguments against the Parameter Types
the Module declared, the answer against whatever comes back.

Essence writes a label at every call site, so a Function whose Parameters all
carry one may be called either way — with the Arguments in order, or with a
single object whose keys are exactly the labels.

```js
let geometry = await loadModule("./Geometry.es")

geometry.exports.Rectangle.of(3n, 4n) // { width: 3n, height: 4n }
geometry.exports.Rectangle.of({ width: 3n, height: 4n }) // the same call
```

A Function of one Parameter a Record can inhabit — the Record itself, or a
Union or `Optional` with one among its arms — is positional whatever its label
says. Both readings take an object, and the Record is the one that can hold
any shape, so `describe({ width: 3n, height: 4n })` passes the Rectangle.

A Namespace comes back as an object of its Methods, with the Methods its
Protocols provide among them. There is no `::` on this side, so an instance
Method takes its receiver where a call passes it, first.

```js
geometry.exports.RectangleMeasurable.area({ width: 3n, height: 4n }) // 12n
```

A call the signature does not admit — the wrong number of Arguments, an object
whose keys are not the labels — throws an `EssenceCallError` naming the
signature and both ways of writing it. An overloaded Method throws one too:
which Overload a call means is decided by the Argument Types, and a JavaScript
value carries none, so each Overload is reached by its own name on `raw`.

## Choices

A Case crosses as `{ $case: "Choice#Case", ...payload }`, unless its Choice
carries no payloads at all — which is
[a spelling of its own](#choices-with-no-payloads). Either way the Module hands
back a way to write one: every exported Choice is a value as well as a Type,
holding one constructor per Case.

```js
let shapes = await loadModule("./Shapes.es")
let { Shape, areaOf } = shapes.exports

areaOf(Shape.Circle({ radius: 3n })) // 9n
areaOf(Shape.Blank) // 0n
```

A Case with a payload is a Function of it; a Case without one is the value
itself, since there is nothing to pass. What comes back is the plain object the
boundary already accepts — nothing is marshalled or checked there, so a
constructor is a *spelling* and every refusal still happens once, at the
crossing, with the path and the Type to say it in.

Where the Module also writes `namespace Shape for Shape` — which is how a
Choice is given its Methods — the constructors are members of that Namespace
instead: one name binds one thing, and `Shape.Circle(…)` beside `Shape.area(…)`
is the object a reader expects either way. A Method or a static constant of a
Case's name wins, because the Module really does bind that one.

### Choices with no payloads

A Choice all of whose Cases are payload-less — `choice Direction { Up, Down }`,
the standard library's `Ordering` — crosses as the **bare Case name** instead,
in both directions. There is nothing for a `$case` object to carry that the
name does not, and `turn("Up")` is what a JavaScript caller wanted to write.

```js
let compass = await loadModule("./Compass.es")
let { Direction, turn } = compass.exports

turn("Up") // the string itself
turn(Direction.Up) // the same call — the constructor IS the string "Up"
turn("Direction#Up") // accepted too, for a host that already had the tag
```

The name is verbatim: `"Up"`, never `"up"`, and never a casing of this
package's choosing. It is all or nothing per Choice — one payload anywhere and
every Case of that Choice keeps the object form, its payload-less ones
included — and `Optional` is untouched, being spelled by absence already.

Two shapes the object form keeps apart can collide here, because a bare string
is what a `String` is too. Within one Union — read through nested Unions, and
through an `Optional`, which puts its item in the same position — a payload-less
Case beside a `String`, or beside a Case of the **same name** from another
Choice, is a position with no unambiguous JavaScript spelling. The boundary
refuses it rather than deciding it: deciding it would mean a String `"Up"`
handed in coming back out as a `Direction`, and losing a value is the one thing
this boundary may not do.

```
argument 1: 'Direction | String' has no unambiguous JavaScript spelling — a
Direction#Up crosses as the string "Up", which a String is too. Wrap one side
in a Record or give the Case a payload.
```

The Module still loads and every other export still works — only that position
throws, and only when a value crosses it. The refusal is per Case **name**, so
`Direction | Sign` sharing none is spelled out as usual, and per payload-less
Case, so `Direction | Shape` is fine as well: a `Shape` crosses as an object,
which no string is.

## Callbacks

A Function goes in as well as out. Where a Parameter — or a member, or a list
item — declares one, a JavaScript Function is accepted there and the Module
calls it.

```js
let calls = await loadModule("./Calls.es")

calls.exports.applied(3n, (value) => value * 2n) // 6n
```

Its own two directions are the reverse of the way it crossed: the Module hands
a callback *its* values, which come **out**, and whatever the callback answers
with is built against the declared return, so it goes **in**. Everything the
mapping table says applies at both ends of that call, and a refusal inside one
is spelled from where the callback arrived — the Function to go and fix is the
one that was passed there.

```
argument 2 → return value: expected Integer, got the string "twice".
```

A callback is called positionally, whatever labels its declared signature
carries: a JavaScript Function takes its Arguments in order, and this package
does not invent a calling convention for code it did not write. It is called
as many times as the Module calls it — a callback is not a value marshalled
once and remembered.

## Work

A Function whose Essence signature answers a `Future<T>` answers a `Promise`
here, and calling it is what puts the work in flight. A Future is a
*description* — building one runs nothing at all — so the boundary starts one
run per call and hands back the promise of that run.

```js
let async = await loadModule("./Async.es")

await async.exports.headline("https://example.com") // the String it answers with
```

A `Started<T>` is one run that is already going on, so nothing here starts it
again: what crosses is the promise that run holds, however many times it is
read.

A call's answer is the **only** position work crosses at. A `Future` inside a
value — a Record's member, a List's item, a Case's payload — is refused in both
directions, because there is nothing inside a value to say when it should run:
starting it to spell it would run work nobody asked for, every time the value
crossed, and handing the description over unstarted would hand over a
JavaScript object that describes nothing. A constant that holds work is refused
for the same reason, where it is read.

```
argument 1 → .work: a Future<Integer> is work rather than a value, and work
crosses only as a call's answer — inside a value there is nothing to say when
it should run.
```

Nothing goes the other way as a value either. A `Promise` is an answer that has
not arrived, not a description that can be run, so one handed in is refused —
and named as what it is wherever it is passed, so `expected Integer, got a
Promise` reads as the mistake it is rather than as "an empty object".

### Work the host does

The way work crosses **into** a Module is a callback the Module calls: a
Parameter declared `(_: String) -> Future<String>` takes an ordinary JavaScript
Function answering a Promise.

```js
let page = await async.exports.loaded("/index.html", (path) => fetch(path).then((answer) => answer.text()))
```

The difference between that and passing a Promise is the whole reason it is a
callback: the host's Function is called **at every start**, not once. A Module
that writes `::attempt(times 3)` over such work calls it three times while it
fails, and a Module that builds the work and never starts it never calls it at
all.

The callback is called with the Arguments the Module hands over, marshalled
out, and what it answers with is marshalled in against what the Future was
declared to answer with — the two directions of any other callback, one start
later. It is **not** handed a signal: a host Function takes what its own
declaration says it takes, and a host that wants to be stopped can close over
an `AbortController` of its own.

### Stopping

`loadModule`, `bind` and `loadPrebuilt` take a `signal`, and it becomes the
**root** of every run the boundary starts rather than a second mechanism beside
the one the language has.

```js
let stopping = new AbortController()
let async = await loadModule("./Async.es", { signal: stopping.signal })
let answering = async.exports.headline("https://example.com")

stopping.abort()
```

Every run that call started is **signalled**, and a stopped run answers **nothing
at all** — a Future can not fail, so the promise is left unsettled rather than
rejected, which is what cancellation means everywhere else in the language.

Stopping is cooperative, which decides what it reaches. Work suspended in a
native that reads the signal stops there: `timer::sleep` clears its timer,
`http::send` aborts the request, and `::within` and `::race` stop their losers
through a child of the same context. Work that is already running to its end
runs to its end and answers — nothing between two statements reads a signal, so
there is no point at which it could be taken away.

A signal that is **already** aborted is different: the call builds a future and
runs none of it, so the boundary does not start it at all. Nothing runs, no host
callback is called, and the promise the host holds never settles.

A `Started` is left alone in every case: one run belongs to whoever started it
and may be waited for from anywhere, so a stop written by one holder may not
take the answer away from the others.

## Capabilities

A Module performs through the capabilities its `from host { … }` names. By
default it gets the host's own: the process's streams, its timers, its network
and the machine's randomness. `module.capabilities` lists what the graph
names. A host that wants to decide hands them in itself:

```ts
let written: Array<string> = []
let greeter = await loadModule("./Greeter.es", {
	host: {
		terminal: {
			write: (text, stream) => { written.push(text) },
			readLine: () => undefined,
			readAll: () => "",
		},
		timer: "standard",
		random: { seed: "fixed" },
		http: {
			send: async (request) => ({
				$case: "Result#Value",
				item: { status: 200n, headers: new Map(), body: "hi" },
			}),
		},
	},
})
```

Given a `host`, the Module gets exactly that. A capability it names and the
host leaves out stops the load with `missing-capability`. `"standard"` keeps
the host's own. A host's own capability is an object of Functions, which cross
as any callback does. A Function answering a Future, such as `send` or
`sleep`, is called at every start. A `clock`'s `now` answers an Instant as
`{ nanoseconds }` since the Unix epoch, and its optional `zone` answers the
host's zone as `{ identifier }`, such as `{ identifier: "Europe/Berlin" }`. A
clock without `zone` keeps UTC, and an identifier the host does not know is a
`TypeError` when it is read. `files` takes `readText`, `writeText`,
`append`, `exists`, `list` and `remove`, each answering a `Result` but
`exists`. `random` takes a seed in place of Functions.

Each host gets its own instance of the bundle, so two loads with two hosts
stay apart. Loads that hand in the same object share one. The capabilities are
installed before the Module's body runs, so a top-level constant performs with
them too.

A bundled app hands them in with `installHost`; see
[Capabilities in a bundler](#capabilities-in-a-bundler). A prebuilt bundle
takes them as `loadPrebuilt(bundle, undefined, { host })`. Its Descriptor
records each capability's Type, so nothing compiles. A capability the
Modules bind and the host leaves out is refused as the bundle loads.

## Types

`generateDeclarations` turns a Module's Descriptor into a TypeScript
declaration file — the same mapping as the table above, read as Types, printed
off the very object the boundary marshals by.

```ts
import {
	describeModule,
	describeTypes,
	generateDeclarations,
	loadModule,
} from "@essence-lang/client"

let math = await loadModule("./math/Math.es")

generateDeclarations(describeModule(math.surface, math.entryPath), {
	moduleName: "Math.es",
	// The Types the Module names. A Descriptor does not carry them —
	// nothing at run time reads a Type Alias — so a declaration file that wants
	// them by name asks for them.
	types: describeTypes(math.surface, math.entryPath),
})
```

```ts
export declare const PI: EssenceRational
export declare function square(p0: bigint | number): bigint
```

A Type Alias is declared under the name it was written with and referred to by
it everywhere else, a Choice becomes the union of its Cases — of their bare
names, where the Choice carries no payloads — and `Optional<T>` is
`T | undefined`. A Parameter is named by its label; a `_` Parameter by its
position.

The declarations say what the boundary takes as well as what it gives. An
Integer comes *out* as a `bigint` and goes *in* as a `bigint` or a safe
`number`, so a Parameter reads `bigint | number` and an answer reads `bigint`.
A named Type holding an Integer keeps its name at a Parameter, wrapped in the
package's `Input<T>` — a mapped Type that widens exactly the leaves the
interpreter does, so `describe(shape: Input<Rectangle>)` hovers to
`{ width: bigint | number; height: bigint | number }` while `Rectangle` itself
stays what comes back. And a Function whose Parameters are all labelled is
declared twice, because it may be called twice: positionally, and with one
object whose keys are the labels.

```ts
export declare function widen(box: Input<Box>, by: bigint | number): Box
export declare function widen(labelled: { box: Input<Box>; by: bigint | number }): Box
```

A Choice is declared twice under its one name — the Type a value of it *is*,
and the constructors a host spells one *with* — which TypeScript keeps apart by
itself.

```ts
export type Shape =
	| { $case: "Shape#Circle"; radius: bigint }
	| { $case: "Shape#Blank" }

export declare const Shape: {
	Circle<Payload_ extends { radius: bigint | number }>(payload: Payload_): Payload_ & { $case: "Shape#Circle" }
	Blank: { $case: "Shape#Blank" }
}
```

A constructor is a spelling — it writes the tag onto the payload it was handed
and marshals nothing — and its declaration says exactly that: it takes any
payload the boundary would accept and answers *that* payload with the tag on
it, its own Types kept. `Shape.Circle({ radius: 3n })` is a `Shape`;
`Shape.Circle({ radius: 3 })` is an `Input<Shape>`, which is what it holds until
it crosses.

A Choice with no payloads is the string-literal union of its Case names, which
is what an enumeration looks like on this side. Its table is the same two
declarations, holding the strings themselves — so `Direction.Up` typechecks
everywhere `"Up"` does, being the same value.

```ts
export type Direction = "Up" | "Down"

export declare const Direction: { readonly Up: "Up"; readonly Down: "Down" }
export declare function turn(p0: Direction): Direction
```

What the boundary cannot carry is declared `never` rather than spelled out,
because a declaration is only worth having if the calls it admits are the calls
that work. An overloaded Method is `never` — which Overload a call means is
decided by the Argument Types, which a JavaScript value does not carry. So is a
nested `Optional` — both of its levels would be `undefined` — and so is a Type
Parameter in an input position: a Type Parameter is a shape that has not been
decided yet, and a value going *in* has to be built against a shape. So is a
Union a bare Case name has no unambiguous spelling in — beside a `String`, or
beside another Choice's Case of the same name — where TypeScript reads
`"Up" | string` as `string`, and printing the arms honestly would promise a
Parameter taking any string at all while the boundary refuses every value
there. A named Type whose members read differently going in — a refusal among
them, or a callback, whose own directions turn around — is spelled out at that
Parameter, with the difference on the member it belongs to. Each refusal is
declared in the words the boundary would have thrown, so what a reader is shown
and what a caller would have been told are one sentence.

```ts
export declare function firstOf(
	p0: Array<never /* ItemType is a Type Parameter — there is no shape to build a value against until it is applied. */>,
): unknown /* ItemType is a Type Parameter — there is no shape to build a value against until it is applied. */ | undefined
```

A generic Function is declared without its Type Parameters. A Descriptor
carries the shapes a value crosses *as*, and a Type Parameter never is one —
declaring `<ItemType>` would promise a caller a Type to apply on a call that
can not be made.

## In a bundler

`essence()` is a Vite plugin, `essenceEsbuild()` an esbuild one and
`essenceBun()` a Bun one. All three compile an imported `.es` file where the
bundler asks for its text, and serve it as **marshalled JavaScript** — the same
values `loadModule` hands over, with no build step and no artifact to manage.

```js
import { essence } from "@essence-lang/client/vite-plugin"

export default { plugins: [essence()] }
```

```js
import { PI, square } from "./math/Math.es"

square(12n) // 144n
PI.toString() // "157/50"
```

The esbuild shape of the same plugin lives one door over, at
`@essence-lang/client/esbuild-plugin`, and the Bun shape at
`@essence-lang/client/bun-plugin` — which serves `Bun.build` and Bun's runtime
alike; see [Under Bun](#under-bun).

What the import resolves to is a generated wrapper: it imports the entry's
compiled Module, imports the interpreter from
`@essence-lang/client/marshal-runtime`, imports the runtime from
`@essence-lang/runtime`, and carries the **Descriptor** the compiler wrote for
that Module. Everything the compiler had to know about the boundary was decided
at build time and written down; what ships is the reading of it. No compiler
reaches the browser.

Behind the wrapper the graph is served **one file at a time**: each `.es` file
becomes one JavaScript module, importing its siblings, the standard library's
prelude and the runtime by name, and your bundler resolves, shakes and splits
all of it exactly as it does the rest of your code.

Both bare specifiers — the interpreter and the runtime — are resolved by the
host, which is what keeps one copy of each in the build: one `EssenceRational`,
and one hidden Type key for every Essence value the app holds. Both packages
are dependencies of this one, so an installer that hoists puts them within
reach; under a strict layout (pnpm's default), add `@essence-lang/runtime` to
your own dependencies.

`diagnostics: "minimal"` strips the printed Types out of the embedded
Descriptor. The boundary decides exactly the same way; its refusals stop naming
the Type they refused.

**A wrapper's constants are read once, not on every read.** A JavaScript
module's exports are bindings and an emitted Module's are values, so every
constant is marshalled at the wrapper's own evaluation — which is where the two
doors differ from each other. An export the boundary can not map refuses the
whole Module here rather than only itself, which in a build is the better half
of the trade: the alternative is a page that renders and then throws somewhere
else entirely. And a marshalled `List` or Record is **one object shared by every
importer** — a host that pushes onto one changes what every other holder of that
Module sees. Copy it if you mean to change it.

**As many `.es` entries per build as you like.** Every file of every graph is
served under one id, so two entries that reach a common source hold one copy of
it, one prelude and one runtime — and a value built by one entry is recognised
by the other. It rests on how the Modules are emitted: under the plugin's
target the Compiler spells every Module and every Case tag relative to the
project root, so a shared file's JavaScript is the same text whichever entry
compiled it.

While a dev server is serving, a `<Name>.d.es.ts` is written beside each
compiled file — the `javascript` view, which is what the import resolves to,
and where TypeScript looks for the declarations of a `.es` import under
`allowArbitraryExtensions`. `declarations` turns it on in a build or off in a
server.

Vite's dev server serves Essence the debugger can attach to: unoptimised, with
the names of each Module kept. `debuggable: false` serves what a build would
hold instead. A build is always optimised and keeps nothing for a debugger.

### `?raw`

The raw door, in a build: `?raw` serves the compiled Module itself,
unmarshalled — Essence's own values, under the names the Rewriter emitted them
as. Build values for it out of `@essence-lang/runtime`, which your build
resolves to the very copy those Modules were compiled against.

```js
import { square } from "./math/Math.es?raw"
import { createInteger } from "@essence-lang/runtime/Integer"
import { typeKeySymbol } from "@essence-lang/runtime/type"

let squared = square(createInteger(12))

squared[typeKeySymbol] // "Integer"
```

It is the same Module the marshalled door is a wrapper around — one copy in the
build, one Type key — so values pass between the two doors freely. Where
declarations are on, the `bundle` view is written beside the source as
`<Name>.raw.d.es.ts`; TypeScript will not resolve a `?raw` specifier itself, so
reach those declarations by name, as `./Math.raw.es`, or declare `*.es?raw` in
your environment file.

### Under Bun

`essenceBun()` is a plugin for `Bun.build` and for Bun's runtime both. In a
build it is handed over like any other plugin. At the runtime it is registered
once for the process, from a file `bunfig.toml` preloads — and from then on
every `import "./Math.es"` in a script, under `bun test` and under `bun --hot`
is compiled where it is asked for.

```toml
# bunfig.toml
preload = ["./essence.ts"]
```

```js
// essence.ts
import { plugin } from "bun"
import { essenceBun } from "@essence-lang/client/bun-plugin"

plugin(essenceBun())
```

The `root` option is the directory everything served is spelled against and the
two packages are resolved from. `Bun.build` says which; the runtime does not,
and takes the working directory — right for `bun run` at the root of a project,
and `root` is the override for anything else.

### Capabilities in a bundler

A bundled Module gets the host's own capabilities too. `installHost` hands in
others, for every Module of the build at once. It takes what `loadModule`'s
`host` takes:

```js
import { installHost } from "@essence-lang/client/host"

installHost({
	terminal: {
		write: (text) => { document.body.append(text) },
		readLine: () => undefined,
		readAll: () => "",
	},
	random: { seed: "fixed" },
})
```

Each plugin serves a module of its own for that import, built for the build.
Outside a plugin's build `installHost` throws. A capability it leaves out stays
the host's own. `capabilities` on the plugin says what the app hands in, so a
Module performing with another fails the build with `missing-capability`:

```js
essenceEsbuild({ capabilities: ["random", "terminal"] })
```

`installHost` then refuses any other name. It installs for good, and only
what runs after it sees the result. An app's imports are evaluated before its
own body, so a Module's constants are built with the standard ones. Call it in
a module of its own, imported ahead of the `.es` files, where that matters.

## Following the editor

Every door has a way to see an edit without a restart.

**Under Vite**, nothing has to be set up. Every source a served Module was
compiled from is a watch file of it, and Vite turns a watch file into an edge of
its module graph — so an edit propagates from the changed file through the
Modules that import it, along the Essence import graph exactly, up to the
nearest module that accepts. A Module a change reaches is compiled again; one it
does not reach is not. Compile errors arrive as Vite's overlay, and what the
page was running keeps running until the edit that fixes them.

Accept in the module that imports the Essence, not inside it: an emitted Module
holds constants and Functions and nothing to preserve, and its wrapper is what
re-reads them.

```js
import * as game from "./Game.es"

let state = game.initial

if (import.meta.hot) {
	import.meta.hot.accept("./Game.es", (fresh) => {
		// The state was plain JavaScript all along; hand it to the new Module.
		state = fresh.resume(state)
	})
}
```

The one runtime and one Type key a build holds are what make that sound: a
value built before the edit is still a value the Module after it recognises,
and what a host keeps across the swap it keeps as the plain JavaScript the
boundary handed over.

**Under Bun**, `bun --hot` reloads on an edit to any `.es` source of a graph the
script imports — the Module, its wrapper and the script that imports it are
evaluated again, and a value built before the reload is a value after it, for
the same reason. `bun --watch` restarts on the same edits. An edit that does not
compile is reported and the process stays up; the edit that fixes it is the next
reload.

**Under `loadModule`**, `watchModule` is the same call kept up to date: the
sources are watched, and every edit that compiles arrives as a new Module — the
one `loadModule` would have answered with, had it been called after the edit.

```js
import { watchModule } from "@essence-lang/client"

let watcher = await watchModule("./math/Math.es", {
	onModule(math) {
		routes.set("/square", math.exports.square)
	},
	onError(error) {
		console.error(error.message)
	},
})

// … later
watcher.close()
```

The Module before an edit that does not compile stays live — it is not replaced
and not closed — and the Error is reported; the fix is the next thing
`onModule` hears. A first load that fails is reported the same way, and
`watcher.module` is `null` until something compiles. A save that changes nothing
is not reported: it compiles to the bundle already held.

What survives a reload here, and what does not: every load evaluates a bundle
of its own with a Type key of its own, so a **marshalled** value — the plain
JavaScript `exports` hand over — is as good after the swap as before, and a
**raw** one is not. It is tagged by the load that built it, and the next load's
Functions refuse it by name — "an Essence Integer value from another copy of the
runtime — a previous load of this Module, or a different bundle" — rather than
as the plain object it looks like. Keep state across reloads on the JavaScript
side of the boundary. And a Module once evaluated can not be unloaded, so every
reload leaves the one before it to the garbage collector, which collects it once
nothing holds a value from it any more.

## The raw door

`raw` holds every export under the name its author wrote and marshals nothing.
Values there are Essence's own: an Integer is a tagged object holding a
`number` while its value is one a double carries exactly and a `bigint` beyond
that, and the Symbol it is tagged with is minted when the bundle is evaluated,
so the constructors come out of that bundle too, on `bridge`. Those constructors
take the same numbers the marshalled door does and refuse the same ones —
`bridge.integer(1.5)` and `bridge.integer(2 ** 53)` throw rather than tag a
value that is not an Integer. The marshalled
door does not show that split — `toJS` answers a `bigint` for every Integer, so
that an export's Type does not change the day a value crosses 2^53.
`marshaller` is the same boundary `exports` was built through, bound to it.

```js
let math = await loadModule("./math/Math.es")
let { toJS, fromJS } = math.marshaller
let squared = math.surface.values.square

toJS(math.raw.square(fromJS(12n, squared.parameterTypes[0].type))) // 144n
```

## Prebuilt

The third way in, for an application that ships rather than compiles: build the
pair once with `esc`, and load it wherever it lands.

```
esc build App.es -o dist/app.js --embed
```

That writes `dist/app.js` — the bundle, with the runtime's own Type key and
value constructors in it — and `dist/app.descriptor.json` beside it, which is
the boundary between Essence and JavaScript written down.

```js
import { loadPrebuilt } from "@essence-lang/client/prebuilt"

let app = await loadPrebuilt("./dist/app.js")

app.exports.greet("world")
```

`loadPrebuilt` reads that JSON, imports that bundle and binds one to the other.
It looks for the sidecar beside the bundle under the name `esc` wrote it as; a
second argument names one somewhere else. What comes back is `exports`, `raw`,
`bridge`, `interpreter` and the `descriptor` itself — everything `loadModule`
answers with except the two things only a compile can produce, an Export
Surface and a Marshaller over it.

**Nothing on this path reaches the compiler.** `@essence-lang/client/prebuilt`
imports the interpreter and `node:fs`/`node:path`/`node:url` — and no compiler,
which is the whole point of a Descriptor being JSON: the describing happened at build time, and a shipped
application does not need a toolchain installed to talk to the Essence inside
it. Deploy the two files.

Declarations for the pair come from the same Descriptor, so a build that wants
them can call `generateDeclarations` where it has a compiler — during the build,
not during the load.

## What this does not do yet

- **Generics.** A Type Parameter is a shape that has not been decided yet, and
  a value going in has to be built against a shape — so an Argument at a Type
  Parameter position is refused, and only an empty `List` gets through. A
  generic Function is still perfectly callable through `raw`, where nothing is
  marshalled.
- **Overloads.** A JavaScript value carries no Type, so nothing at the boundary
  can decide which Overload a call means. Each Overload is on `raw` under its
  own `name__overload$N`.
- **Nested Optionals.** `Optional<T>` is `T | undefined`, and `undefined` does
  not nest. `Optional<Optional<T>>` is refused in both directions rather than
  collapsed into the one level JavaScript can spell.
- **Work anywhere but a call's answer.** A `Future` or a `Started` crosses as
  the answer of a call and nowhere else — not inside a value, not as a constant,
  and not as an Argument. `Future<Future<T>>` therefore comes back as a promise
  whose answer is refused. See [`Work`](#work), which says why.
- **A signal for the host's own callback.** A callback declared to answer a
  Future is called with its declared Arguments and nothing else, so a host that
  wants to be stopped has to carry its own `AbortController`. The run's signal
  is the runtime's, and the standard library's natives read it.
- **Compiling in a browser.** The compiler reads files and shells out to
  esbuild. What a browser can run is the *output* — which is what the bundler
  plugins are for.
- **Checked refinements.** A refined Type marshals as its base, unproven. The
  predicate belongs at the boundary, and the boundary does not run it yet.

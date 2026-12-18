# Developing the boundary

These files are the run-time half of the boundary between Essence and JavaScript. The client hands them a bundle's
bridge, and a bundle that imports JavaScript carries them itself. So they live in the runtime package, and nothing
here may reach the compiler. The client's own map is [packages/client/DEVELOPMENT.md](../../../client/DEVELOPMENT.md).

## The interpreter

The interpreter is the run-time half of the boundary: every conversion, refusal and call, over Descriptors rather
than Types. A bundler ships it to a browser, so it must not reach the compiler. The client's `descriptor.spec.ts`
checks every specifier the bundled files reach, and that `interpreter.ts` imports values only from these files.
`bareCases.ts` holds a rule shared with the client's `dts.ts`, so the two never disagree.

- `core.ts` holds `createCore`: the compiled rules, the scalars, Records, Functions, calls, recursive Types, the walk a
  value directs, and the Errors. Like a kind's, each rule is a function that takes the core it compiles for, a
  `CoreState`: the `Core` a kind reads, with the core's tables beside it.
- `kinds/` holds one file per kind of shape the core does not read itself: List, Dictionary, Rational, Optional,
  Case, Union and Future.
- `rules.ts` holds the two forms of a rule and the stack a walk runs on. `shapes.ts` holds what is read off a
  Descriptor or a value without state, and the refusals worded alike everywhere. `calls.ts` reads how a JavaScript
  call was written.
- `interpreter.ts` holds `createInterpreter`, a core with every kind installed, and `bind`. It is what the client
  imports.

### Kinds

A boundary carries only the rules its Types need, so a bundler can leave the rest out. The core never names a kind's
file. A `Kind` is installed into it with `carry`, and `install` builds the kind's rules against the core's `Core`.
Those rules are the ways in and out for the kind's Descriptors, the walk a value with the kind's tag directs, and a
clause for `describe`. The Future kind adds the way out for a call's answer.

Where a shape's kind was never installed, the core compiles it to the `missingKind` refusal. The same refusal meets a
value whose tag belongs to a kind not installed. That value can only arrive through a Record member its position
does not declare, since every declared shape's kind is carried. It is the rule "Values from the bundle" states for
the Dictionary door, applied to every kind.

A kind reads its constructors off the bridge when it compiles a shape, never when it is installed. A bundle's bridge
gains a kind's constructors when the kind is carried, and an earlier kind may compile a shape that reaches it.
`createInterpreter` installs every kind, so the client, `loadModule` and the bundler plugins read every shape as
before.

### Two directions

The two directions are not mirror images. Coming out, a value says what it is. Every Essence value but a Function
carries its Type on the bundle's Type key, and `walkJS` reads that tag. A Function carries nothing, so the Descriptor
its position declared travels beside it, through Record members and List items. Where that Descriptor names exactly
one signature, the Function crosses as a callable that marshals around its calls.

Going in, a JavaScript value says nothing. `7` could be an Integer, a Rational, an `Optional<Integer>` or one arm of a
Union. What the Module declared decides, so the way in is built from the Descriptor. A Function goes both ways, and
its directions turn around inside it. A callback the Module calls is handed values crossing out, and answers with one
crossing in. So each direction reaches the other, and every rule is written once for both.

### Compiled rules

Every Descriptor is fixed when the Module is built. Each question the interpreter asks of a shape has one answer for
the life of a binding. `compileIn` and `compileOut` ask them once per Descriptor node and keep the closure that
answers, in a `WeakMap` keyed by the node. A call runs closures and touches no Descriptor. A Descriptor nobody holds
any more takes its closures with it. A Descriptor is a tree but for its `back` nodes, and a `back` node compiles on the
first value it meets. Compiling a node's children while compiling the node therefore terminates.

An answer has a table of its own. A Future is work everywhere else and a `Promise` as an answer, and one Descriptor
node can stand in both positions through a Type Alias. One table would hand both positions whichever rule was compiled
first.

### Walking a recursive Type

A recursive Type bounds no depth, so a value can nest deeper than the engine's stack. A rule that called the rule of
each part would overflow there. So a rule takes one of two forms. A plain rule is a function that answers at once. A
walker, marked `walks`, answers with a generator, a `Walk`. A walk yields the walk of each part that walks too, and is
sent back that part's answer.

`driven` runs a walk and every walk it yields from one Array, so a level of the value costs no frame on the engine's
stack. A refusal is thrown into the walk that yielded the part, so a Union's trial catches it as a plain call would.
`apply` answers through either form, and every door into the interpreter goes through it.

A shape walks exactly when the rule of a part walks, and `recursiveRule` always walks. A shape that reaches no
recursive Type therefore compiles to plain rules, whose depth its Descriptor bounds. A walk costs a generator per
level, about twenty nanoseconds, which only a shape reaching recursion pays.

Going in, each walking shape takes the general path of its plain rule, which answers what the fast path answers. Coming
out, a walking shape checks the tag as its plain reader does. Its parts go through `walkItems`, `walkMap`, `walkFields`
and `walkCased`. The general walk, `walkJS`, is a walk too, and a plain reader that meets an unexpected tag settles it
with `settledJS`. A position that declared nothing walks, since nothing bounds its depth.

A plain rule starts a stack of its own through `apply`, which is safe only where its depth is bounded. So a rule whose
parts walk must walk too. A Union walks when any arm does, a Case arm or not. A lone `Optional` Case walks when its
item does.

### Values from the bundle

The Type key every tag is read through, and every constructor a value is built by, come from the bundle through the
bridge. A value built any other way carries a Symbol the Module has never seen, and every Method it reaches would find
it untyped. `createInterpreter` reads them off the bridge once. They are the runtime's own Functions rather than
Methods, so they call the same when held apart from the bridge.

A value the way in builds fits its Descriptor by construction. Each member is built against the member's own
Descriptor, and each Union arm is the arm that took the value. So the runtime's `isValueOfType` is not asked
afterwards. It would need a Type whose Case identities are the compiling machine's canonical paths, while the values
carry entry-relative tags. Translating one into the other would be a second copy of the rule `emittedIdentity` states.

A Record or a payload Case the interpreter builds is tagged in place. The bridge's constructor would copy it into a
second object. The result has the runtime's own shape, with the members and the Type key on one object, as the
Rewriter writes a static construction. Only objects the interpreter made itself are tagged this way, and a host is
still handed the copying constructors.

A Case payload default is the one value built from nothing a host handed over. A Case is built where it is written,
and no callee stands between the host's object and the Case to fill a default in. `buildFill` builds it once, when the
reader is compiled, and every value that leaves the member out shares it, since Essence values are immutable.

The Dictionary and Future doors of the bridge exist only where the boundary names a Dictionary or work, as
`runtimeBridgeModules` decides. Where one is missing, a Descriptor that names it comes from another compile. The shape
then compiles to a refusal that says so, such as `noDictionaryDoor`. A Record coming out can also carry a Dictionary
in a member its position never declared, which meets the same refusal.

### Bare Case names

Whether a Case crosses as a bare string is a fact about its Choice, and a value carries nothing that says so. A
declared position knows it, but `toJS` with nothing declared does not. `bareCaseNames` reads every unit Choice Case
the Module names, once, so `toJS` answers the same string either way and a host can hand it back. The table is
complete for what a host can reach, since a value leaves only through an export, and an export names its Type. That is
why an interpreter requires the Module.

### List boxes

`ListBox` is the only place the boundary knows the runtime's List layout, and `packages/runtime/src/List.ts` is the
authority. A List is two runs with a view into each: the back run stored forward in `value`, and the front run stored
reversed in `front`. The runs are shared between the boxes of one chain, and each box says how much of each run is its
own. An absent `length` means the back view is the whole Array, and an absent `front` means the box never prepended.
Reading `value` alone answers neither the right items nor the right number of them.

The interpreter reads a box and never writes it. The runtime's `materialise` leaves the combined Array on the box for
the natives to read again. The interpreter reads it once and hands JavaScript an Array of its own. Handing over the
box's Array would let a host edit a value the Module still holds.

A positional write changes the back run in place and counts a version up, which leaves the run's other boxes behind.
`packages/runtime/src/listWrites.ts` is the authority. A box's `writes` holds the log of what each write overwrote,
and the version this box views. `backRunSeenBy` undoes the writes made since, into a copy of the box's own view. It
repeats the runtime's `caughtUp` rather than importing it, because `caughtUp` writes the replayed run back onto the
box. The runtime repairs such a box wherever it reads one. The client's `tests/undoReplay.spec.ts` holds this copy and
the one in its `tools/bench.ts` against the runtime's own.

### List loops

`runIn` picks the loop a List's items are read by from the item's kind, once, where the List is compiled. A loop that
calls a converter it is handed can not see what it calls. Every List would reach the same loop, whose one call site
sees Integers, Strings and whole Lists in turn. The engine then makes an out-of-line call per item, and decides
differently from run to run. So an Integer, a String and a Boolean each have a loop of their own. Their admission is
written there as well as in the branch of `buildIn` that compiles the leaf alone. The two spellings are one rule: a
value inside a List is the same value met alone, so a difference between them is a bug. A Rational goes through the
general loop, because its admission outweighs the call. `BENCH.md` has the measurement.

A hole in an Array is read as the `undefined` it holds, and admitted only where the item's shape admits absence.
`[1, , 3]` is refused where the items are Integers. It crosses with `#Empty` in the middle where they are
`Optional<Integer>`.

### Reading a Union

A Union reads a JavaScript value by trying its arms in declaration order, and the first arm that admits the value
takes it. Overlapping arms are therefore decided rather than ambiguous. `Optional<String> | Integer` reads `"7"` as a
String, because its `Optional<String>` arm comes first.

Two shapes are refused before any arm is compiled, since an arm that took the value would already have decided. An
`Optional` inside an `Optional` would spell `#Value(#Empty)` and `#Empty` both as `undefined`. Inside a Union, a later
arm could take the `undefined` an earlier one refused. A Union whose arms collide as bare Cases has nothing to decide
with, as "Bare Cases" describes.

Three shortcuts change no answer. `familiesOf` lists the JavaScript kinds each arm could take, and an arm that rules out
the value's kind is skipped. `familyOf` sets an Array, a `Map` and `null` apart from other objects, so a `Map` never
tries a List arm. An arm refuses by throwing. A thrown Error captures a stack and spells its whole path, so failing arms
would otherwise dominate a large call, and a deep one by the square of its depth. A skipped arm never recognised the
value, so it could neither have taken it nor given the refusal worth reporting. A Union of bare Cases alone reads a
string from a table built when the reader is compiled, under both spellings of each Case. An object whose `$case` names
an arm goes to that arm alone, whose refusal is the one the search would report. A miss in either table falls through to
the arms.

When every arm refuses, the refusal reported is the one from the arm that got inside the value, if exactly one did.
`reachedInside` says so when the failure's path is deeper than the value's, or when the failure is marked `inside`. A
Case whose `$case` matched but whose payload is wrong refuses at the value itself, and marks itself. So a misspelled
payload member is named, as a Record's would be, rather than reported as the whole Choice. Otherwise the Union's own
refusal names the whole Type.

An `Optional` is that Union with its arms run through. Absence, `undefined` or `null`, is `#Empty`, and anything else
is `#Value`. `null` is admitted because JSON has only that one, and `undefined` is what comes back out. `#Empty` never
reaches inside a value, so a refusal from inside the `#Value` arm is the one reported.

### Callbacks

`buildCallbackIn` turns a JavaScript Function into an Essence one. It mirrors `wrapFunction`, and it is the one place
the boundary is crossed by a call the Module makes. The Module hands the callback its own values, which cross out. The
callback's answer is built against the declared return, and crosses in.

The Module calls a callback by position, never by label. Labels are how Essence writes its calls. A JavaScript
Function takes its Arguments in order, and the package invents no calling convention for code it did not write. For
the same reason, a callback that answers work is not handed the run's context. A host that wants to be stopped closes
over an `AbortController` of its own.

A refusal inside a callback is spelled from where the callback arrived, as in `argument 2 → return value`, since that
names the Function the host passed. The path is spelled once, when the callback arrives. A callback that answers work
meets the Future door's check on arrival too, while a host can still be told.

A callback declared `-> Future<T>` is how work crosses into a Module. The host writes an ordinary Function answering a
`Promise`, and the Module gets a Future. A Future is a description, so the host is called at every start and no
sooner. A host's `(url) => fetch(url)` handed to such a Parameter makes no request until started, and `::attempt(times
3)` over it makes three. The Arguments cross when the Module calls the callback, rather than when the work starts.
They belong to the moment the Module built the Future. A `Started` answer has no door, since a host can not start a
run of the Module's own work. It meets the refusal in `buildIn`.

### The way out

The way out is not the mirror of the way in. A value coming out says what it is, so a compiled reader only checks the
tag against the shape its position declared. Where the two agree, nothing inside the value needs deciding. Otherwise,
as for a value from an arm the Descriptor did not name, the reader hands the value to the general walk, `walkJS`. The
compiled reader is an optimisation of that walk, not a second reading.

An Integer always comes out as a bigint. The runtime holds an Integer as a number while it fits one and as a bigint
beyond. Passing that split on would make the Type a host receives depend on the size of the answer.

An `Optional` is transparent: its Case does not appear in the answer, and the path gains no segment for it. A lone
`Optional` Case, as an unannotated constant infers it, goes to the walk that owns absence. `collectCases` leaves a
Union's `Optional` arms to that walk in the same way.

For a Union, the reader compiles the choosing: one reader per Case the Union offers, under the tag its values carry.
Every other arm goes through the general walk. A Union the way in refuses for colliding bare Cases is refused going
out too. A host is never handed a value it could not hand back.

A Function is the one untagged value, so only the Descriptor of its position says what a call to it means.

### Work crossing out

`buildAnswerOut` is the only place the boundary starts anything. A call's answer that is a Future is started there,
once per call, since a Future describes work and two calls are two runs. Each run belongs to a root context of its
own, which the host's signal aborts where the binding has one. The Rewriter likewise emits a fresh root per
site at a Program's top level.

A Started is already in flight and is not started again: what crosses is the promise it holds. The host's signal is
not linked to it, and an aborted host signal does not decline it. A run belongs to whoever started it and may be
awaited from anywhere, so one holder's stop must not stop the work others wait for. `Started::within` states the same
rule inside the language.

A Future answered after the host's signal was aborted is not started at all. The host receives a promise that never
settles, as a stopped run answers nothing.

The value inside is marshalled when it arrives, so its refusal is a rejected promise rather than a throw at the call.
The promise adds no path segment, as an `Optional` adds none.

`rootContext` takes its listener off the host's signal when the run is over. The signal lives as long as the host, and
a listener per call would outlive each call. The runtime's `childOf` keeps the same bookkeeping. A signal that is
already aborted aborts the context before anything runs under it.

A mid-run abort is cooperative. Work suspended in a native that reads the signal stops there and answers nothing. Such
natives are the timer's `sleep` and the host's `send`, and `::within` and `::race` over either. Work already running continues to
its end and answers, since nothing between two Statements reads a signal.

## The boundary inside a bundle

`local.ts` is the boundary a bundle carries for itself, where the program meets JavaScript with no client between.
A Module that defines a capability, `from host { storage: KeyValueStore }`, imports it. Its bridge is built from the
bundle's own runtime, so values carry the bundle's Type key. One core serves the whole bundle.

`defineCapability(name, descriptor)` hands `Host.ts` a builder for one name. The host may hand its object in before
the Module's body runs, as `loadModule` does, or after, as a bundled app's `installHost` does. `Host.ts` keeps what
was handed in and what builds it, and builds once both are known. So a wrong object is refused at load in the first
case, and at the install in the second.

`importJavaScript(exported, signature, name)` wraps a function a JavaScript file exports, for a Module's `from
javascript "./slug.js" { … }` entry. The wrapper hands each Argument out as JavaScript and checks the answer
against the entry's return Type, naming the entry where it refuses one. A promise is answered as a Future.

### Kinds in a bundle

A bundle carries the kinds its Modules' Types name, and no others. The compiler reads them off the Descriptors a
Module hands `local.ts`, in `boundaryDoorDeclarations` in `packages/compiler/src/rewriter/definedCapabilities.ts`.
The Module's head imports one file of `doors/` per kind, and calls `$local.carry(…)` with them before anything
crosses. A door pairs a kind's rules with the runtime constructors they build with, such as `createDictionaryFrom`. So
a Module whose boundary crosses only Strings carries neither the Dictionary rules nor the Dictionary runtime.

A lone `Optional` Case counts as an Optional too, since it is spelled by absence. A Record member a position does not
declare is the one way a value of an uncarried kind arrives, and it meets `missingKind`.

## Bare Cases

A unit Choice is one whose Cases have no payload, and its Cases cross as their bare names: a `Direction#Up` is the
string `"Up"`. This package calls such a Case a bare Case. It avoids "unit Case", which the compiler uses for any Case
without a payload. `Shape#Blank` is a unit Case without being bare, because `Shape` has Cases with payloads and
crosses as an object.

A String crosses as a string too, and one Choice's `#Up` is spelled like another's. Where a Union puts two such arms
in one position, the position has no unambiguous JavaScript spelling, and the boundary refuses it. Deciding would turn
a String `"Up"` handed in into a `Direction#Up` coming out, and the boundary must not lose data. Other Union arms are
tried in declaration order, and the first that admits a value takes it. That rule does not reach bare Cases.

The rule is per Case name, not per pair of Choices. `Direction | Vertical` is spellable while the two share no Case
name. A Choice with payloads crosses as a `$case` object, which no string is, so `Direction | Shape` is spellable too.
Two bare Cases of one name collide only when their tags differ. Two Modules may each declare a `choice Direction`, so
the display name is no identity, while one Case reached twice through a Union is no collision.

`bareCaseCollision` in `bareCases.ts` is the one statement of the rule. The marshaller asks it whether a position can
cross at all, and `dts.ts` asks it whether a position can be printed. A second copy could start refusing what the
other still declares.

Only a Union is asked. A lone bare Case, or one inside an `Optional`, has its position to itself. A Record member or a
List item that holds two shapes is a Union of its own, asked where it is reached.

The arms compared are the ones a JavaScript value is decided between. A nested Union is flattened, since its arms
stand in the outer position unchanged. An `Optional` is flattened too, because it is spelled by absence and
`undefined` collides with nothing. It reaches a Descriptor in two shapes. `describeUnion` collapses a Union of exactly
its two Cases into an `optional` node. In a larger Union the two Cases stay apart, the `#Value` carrying a String
collides with `#Up`, and `#Empty` adds nothing.

## Rounding a Rational to a double

`toNumber` in `rational.ts` answers the nearest double, rounded once. When both parts are at most `2 ** 53`, a double
holds each exactly, and one hardware division rounds correctly, as IEEE 754 requires. Larger parts would each be
rounded on conversion, and dividing two roundings can misround the quotient by an ulp.

Past that fast path, `dividedMagnitude` still rounds exactly once:

- The quotient is taken to 64 bits, and a nonzero remainder sets its low bit. Any later rounding to 53 bits or fewer
  then reads this quotient as halfway exactly when the true quotient is halfway.
- Converting that quotient to a double is the one rounding. Scaling it back by a power of two is exact.
- A subnormal answer has fewer significant bits than the conversion keeps, so converting would round twice. When the
  exponent is under -1022, `roundedShift` rounds the quotient to a multiple of `2 ** -1074` in bigint arithmetic, half
  to even. The result converts exactly. A tie it sees is a true tie, since an inexact quotient has its low bit set.

`scaledByPowerOfTwo` multiplies in steps of at most `2 ** 1023`, the largest power of two a double holds. One
multiplication can underflow. For `1/2 ** 1020` the quotient `2 ** 64` scales back by `2 ** -1084`, which is `0` as a
double, while the answer is the normal `8.9e-308`. Stepping keeps every intermediate in range. The loop stops early at
`0` and at `Infinity`, which no further step changes.

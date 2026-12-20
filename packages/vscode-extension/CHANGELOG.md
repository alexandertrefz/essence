# Change Log

## [Unreleased]

### Breaking changes

- `loadModule`, `attemptLoad`, `watchModule` and the bundler plugins take the
  reader of unsaved sources as `sources`. `host` now names the capabilities a
  JavaScript host hands a module.
- A program reaches its terminal only through its host. A module names it in
  its import block, `from host { terminal }`, and calls its methods:
  `terminal::print(…)`, `terminal::write(…)`, `terminal::readLine()`,
  `terminal::readAll()` and `terminal::ask(…)`. `Terminal.print` and the
  other statics are gone. `Terminal.inspect` and `Terminal.describe` stay
  statics and need no terminal. A function can take the terminal as a
  parameter of type `Terminal`. Writing `terminal` without the import is
  `unknown-name`, with a Help that writes it, and a name the host does not
  offer is `unknown-capability`.
- The host's randomness is a capability too. `Randomness.entropy()` is gone.
  A module names `from host { random }` and draws with
  `random::drawInteger(…)` and the other methods of `Randomness`, without
  importing `Randomness`. In a test, `random` is a source seeded by the test,
  so the test draws the same values at every run. `Randomness.seeded(_)` is
  unchanged.
- Waiting is a capability. `Async.sleep` is gone: a module names
  `from host { timer }` and writes `timer::sleep(milliseconds …)`. The timer
  is a value of type `Timer`, from `essence:async`. `::within`, `::race` and
  `::attempt(times:pausingMilliseconds:)` need no timer.
- Requests go through the host too. `Http.get` and the other statics are
  gone: a module names `from host { http }` and writes `http::get(…)`,
  `http::send(…)` and the other verbs. A function can take an `Http` as a
  parameter. In a test, every request fails with `#Unreachable`, and
  `Http.answering(_:)` builds an `Http` that answers from a function.
- A capability travels only as a parameter or a top-level constant. A list,
  dictionary, record or case that holds one is `stored-capability`, and so
  is a written type such as `List<Terminal>`. A function type may still
  take one as a parameter.
- Comments are written with `//`, documentation with `///` and a value
  comment with `//?`, in place of `§`, `§§` and `§?`. `/* … */` is a new
  block comment, which may span lines and nests. A line that starts with
  `////` is a plain comment. A `§` comment is now `foreign-syntax`, with a
  Quick Fix that writes the new sigil, and a `/*` that never closes is
  `unclosed-comment`. `essence format` refuses a block comment with code
  behind it on its line, which it can not lay out yet.
- `Number` is `Integer | Rational`, and `Scalar` is gone. The irrationals
  moved to the module `essence:irrational`, which exports `Algebraic`,
  `Transcendental`, `Irrational`, `Real` (`Number | Irrational`, equatable,
  printable and orderable across all four kinds) and `Exact`.
- `squareRoot(toPlaces:)` answers a `Rational`: the exact root of a perfect
  square, or the nearest step of a grid 20 decimal places wide by default.
  The exact root is `exactSquareRoot()` from `essence:irrational`'s `Exact`,
  which answers an `Optional<Number | Algebraic>`, with a `defaultingTo:`
  twin. `PositiveRational::squareRoot` is gone.
- `Number.Pi`, `Number.Tau`, `Number.E` and `Number.GoldenRatio` are now
  `Irrational.Pi`, `Irrational.Tau`, `Irrational.E` and
  `Irrational.GoldenRatio`. The Prelude has `Number.pi(toPlaces:)`,
  `Number.tau()`, `Number.e()` and `Number.goldenRatio()`, which answer a
  `Rational` 20 places wide by default.
- `standardDeviation(toPlaces:)` on a list of numbers answers a `Rational`.
  `Number.lowest(_:_:)` and `Number.highest(_:_:)` no longer take an
  irrational.
- The Prelude holds only the core of the language. `Async`, the HTTP names,
  `Generatable`, `Randomness` and the argument-only modes (`Division`,
  `SortOrder`, `NumberFormat`, `Rounding`, `SignStyle`, `CaseSensitivity`,
  `NormalizationForm`, `Side`, `Stream`) now need an import. Every standard
  library file is a module named by the `essence:` scheme, as in
  `from "essence:http" { Http }`. A bare case such as `trim(at #Start)` still
  needs no import, and a library type's conformances travel without one.
  Importing a Prelude name again is `duplicate-import`, and an unknown library
  module is `module-not-found`.
- A module can no longer build or match the cases of a choice that another
  module keeps private. A bare `#Case` that resolved from a parameter or a
  matched value used to forge such a value; it is now `cases-not-exported`.
  Export the choice, or a type alias of it, to share its cases.
- Labels are no longer part of a function value's type. A function type is its
  parameter types and its return type, and a name written in one only
  documents the parameter. A call through a function value passes its
  arguments by position: `taken(using x)` is now `argument-label-mismatch`, so
  write `taken(x)`. Any function with the right types fits a function type, so
  `apply(scale, to 2)` compiles where `scale` is declared `scale(by factor:
  Integer)`. Declared functions and methods keep their labels, and so does
  overload selection.
- A function can no longer assign a variable declared outside it
  (`captured-variable-assignment`), and a variable can no longer be assigned
  once a function that reads it exists (`captured-variable-reassigned`). A
  function reads the value the variable had when the function was made. A
  method and a function declared directly in `implementation` exist before
  any statement runs, so nothing may assign a variable they read. Pass a
  changing value as an argument, or carry it in a loop's state.
- `infer` is gone. Where a type parameter is declared decides whether it is
  inferred: a function's, a method's and a namespace's are inferred from each
  call, and a choice's and a type alias's are applied at each use. Write
  `function first<Item>(…)` and `namespace Stack<Item> for List<Item>`.
  `<infer Item>` is now a `syntax-error`. The codes `uninferred-type-parameter`,
  `uninferred-namespace-parameter`, `infer-on-applied-parameter` and
  `restated-inferred-parameter` are retired.
- A function's type parameter default now applies where no argument binds the
  parameter, as in TypeScript: `function emptied<Item = Integer>() ->
  List<Item>` makes `emptied()` a `List<Integer>`.
- A statement that starts on the line where the one before it ended is now
  `statements-on-one-line`, and a `[` that opens the line after a statement is
  `index-on-new-line`. Both were silently read as separate statements. Neither
  is reported on a line that already has an error.
- A statement that drops a value other than `{}` is now reported. Where
  computing the value has no effect, as in `items::sort()`, it is the error
  `unused-value`. Where it has one, as in a call that prints and answers a
  `Boolean`, it is the warning `unused-result`. Write `constant _ = value` to
  drop a value on purpose. A list of `{}`, `Terminal.inspect` and a line with a
  `§?` value comment are not reported.
- A test with no `expect` and no `require` is now `test-without-assertion`. A
  `benchmark` and a `skipped` test are exempt.
- A position no longer counts back from the end. A negative position is
  outside every list and string: `item(at:)` and `character(at:)` answer
  `#Empty`, `remove`, `replace` and `partition` leave the list unchanged, and
  `insert` and `slice` settle on zero. A written negative position, such as
  `item(at -1)`, is now `negative-position`, with a Quick Fix to
  `item(fromEnd 0)`. The new `item(fromEnd:)` and `character(fromEnd:)` count
  back from the last item, from zero.
- Only one body shape relates a predicate to another: one call on `@`,
  optionally ending in `::negate()`, such as `<- @::isEmpty()::negate()`. An
  `if` that returns `true` in one branch and `false` in the other, and a call
  written the other way round, such as `<- bound::isGreaterThan(@)`, no longer
  prove anything. A refinement whose predicate is such a method still works,
  but only an `if` calling that very method narrows to it; the new
  information `opaque-predicate` says so on the `where` clause.
- A conformance can only be declared in the module that declares its type or
  the module that declares its protocol. Anywhere else, `namespace X for T is P`
  is `orphan-conformance`. Wrap the type in a record or choice of your own, or
  drop the `is` and keep the methods as plain methods.
- Some things that compiled before are now orphans, and a refused clause grants
  nothing:
  - Making a standard library type conform to a standard library protocol, such
    as `namespace Shouting for String is Printable`.
  - A record shape or function type written straight in the `for` clause. Name it
    with a type alias first.
  - A union with a member from another module or from the standard library.
  - A blanket `for T` over a type parameter.
  - A protocol that extends a foreign one.
- A `.tests.es` file or a `tests` block can no longer make another module's type
  `Generatable`. Generate a record of your own that holds it.
- An import that only brought a conformance into scope is now `unused-import`,
  unless it is the file's only link to the module that declares it.
- A test takes a value apart with `constant`, not `require`: write
  `constant #Value(first) = list::firstItem()`. In a test's body a constant
  needs no `else`, and a value its pattern does not match fails the test as
  a failed `require` does, reported as `this constant failed`. `expect` and
  `require` take only a `Boolean` or a snapshot, and `require MATCHER = EXPR`
  is now `matcher-on-assertion`. Ask a case that carries nothing with
  `require value::is(#Empty)`. `constant 3 = x` in a test is
  `literal-in-constant`, and `constant _ = x` discards a value as anywhere
  else. The codes `matcher-on-expect`, `wildcard-in-require` and
  `literal-in-require` are retired.
- A type is tested by an assertion, written behind the value:
  `require entry: Integer` checks the type and narrows `entry` for the rest of
  the test, and `expect entry: Integer` checks it without narrowing. A type
  never stands left of a constant's `=`, so the same word is never a name in
  one line and a type in another: `constant Integer = input else { … }` and
  `constant List<Integer> = rows` are now `type-test-in-constant`. Test a type
  with a `match` arm outside tests. `constant Integer = x` declares a constant
  named `Integer`.
- `and` and `or` read their argument only where the receiver leaves the
  answer open, as `&&` and `||` do. `Ordering::then(computedBy:)` is gone:
  `then` holds its argument back. `value(defaultingTo:)` on an `Optional` or a
  `Result` computes the fallback only where it is needed.
- A bare `List` or `Dictionary` is refused in a type annotation, as a bare
  `Optional` is (`wrong-type-argument-count`). A value of that type had no
  methods. `case List` still tests the kind, and the arm reads `@` as the
  value's own list.
- A method bounds its namespace's type parameter in a `where` after its
  return type: `biggest() -> Optional<Item> where Item is Comparable`. Two
  bounds are two conditions, `where Item is Comparable, Item is Printable`.
  The old `biggest<Item is Comparable>()` is `misplaced-method-bound`, with a
  Quick Fix that moves the bound. Hover, signature help and the library pages
  show the bound in the `where` too.
- The formatter's `format` takes the file as `filePath`, not `documentPath`.
  It, `parseDocument`, `enrichDocument` and `isStdlibDocument` take a path,
  not a `file://` URI.

### Language

- A module can call functions a JavaScript file exports:
  `from javascript "./slug.js" { slug(_ text: String) -> String }`. Each entry
  is written as a function declaration, with labels, defaults and a return
  type, and is called like any function. An entry may answer `Future<T>` for
  a function that returns a promise. The file is bundled with the program,
  and every answer is checked against the declared type. A missing file is
  `module-not-found`, a non-relative specifier is `invalid-module-specifier`,
  and a function the file does not export is the new
  `javascript-export-missing`. `essence format` puts the groups between
  `from host` and the modules.
- A module can define a capability of its own, which a JavaScript host fills
  in: `from host { storage: KeyValueStore }`. The type is a record the module
  declares or imports. `loadModule`'s `host`, `loadPrebuilt` and a bundled
  app's `installHost` hand in a plain object for it, and the bundle checks it
  against the type as it is installed. A test hands in a double with
  `with { storage = … }`. `essence run` and a plain `essence build` refuse such
  a module with `missing-capability`, since no JavaScript host runs them. A
  type written for the host's own name is `capability-type-written`, one that
  is no record is `capability-not-record`, and two modules defining one name
  with two types is `capability-type-mismatch`.
- A module reads the current time through the host's clock:
  `from host { clock }` and `clock::now()`, which answers an `Instant`.
  `essence:time` holds the core of exact time: `Instant`, a point counted in
  nanoseconds from the Unix epoch, `Duration`, an exact length built as
  `Duration.of(90, in #Minutes)`, and the `TimeUnit` choice. Both print as
  ISO 8601 (`1970-01-01T00:00:01.5Z`, `PT1H30M`). In a test, `clock` is
  frozen at `Instant.Epoch`, and `Clock.frozen(at:)` builds another. A
  JavaScript host hands one in as `clock: { now }`.
- A module reads and writes files through the host's `files`:
  `from host { files }`, then `files::readText(at:)`, `writeText(_:to:)`,
  `append(_:to:)`, `exists(at:)`, `list(in:)` and `remove(at:)`. Each answers
  a future, and all but `exists` answer a `Result` whose failure is a
  `FileFailure` (`#NotFound`, `#NotPermitted` or `#Failed`). Writing makes
  the folders a path names. In a test, `files` is an empty store in memory,
  and `Files.holding(_:)` builds one that starts with files. A browser build
  has no file system, so every call there fails.
- `essence:set` holds `Set`, items that each occur once. It has no literal:
  `Set.of(["a", "b", "a"])` builds one from a list and `Set.empty()` the
  empty one. `contains` costs what finding a dictionary key costs.
  `insert(contentsOf:)` is the union, `everyItem(alsoIn:)` the intersection
  and `removeEvery(contentsOf:)` the difference. Two sets are equal when they
  hold the same items, and a set prints as `Set.of([…])` in the order its
  items were first added.
- `essence:json` reads JSON. `Json.parse(text)` answers the tree, a `Json`
  value that prints as compact JSON. A `Decoder<Value>` reads a value of the
  program's own out of it: leaves such as `Decoder.Text` and
  `Decoder.Integer`, `member(at:)`, `item(at:)`, `Decoder.list(of:)`,
  `Decoder.combine(…, into:)` for two to eight decoders, `map`, `attempt`,
  `keep`, `andThen`, `Decoder.oneOf` and `Decoder.Raw`. `optional()` and
  `or(defaultingTo:)` cover only a missing member or `null`; a value of the
  wrong shape still fails. `decode(text)` answers a `Result` whose
  `JsonFailure` names the path where a decoder refused, or the line and
  column where the text stopped being JSON. Numbers are read exactly: `0.1`
  is one tenth.
- `essence:time` has the calendar. A `Date` is a day in no zone, a `Time` a
  time of day and a `DateTime` the two together, each built with `of(…)` or
  read with `parse(…)`, which answer an `Optional`, and each printed as
  ISO 8601. `Date::add(3, in #Months)` holds the day to the month's end, and
  `Date::until(_:in:)` counts whole days, weeks, months or years. `year()`,
  `month()`, `day()` and `weekday()` read a date, and `Month` and `Weekday`
  are choices. A `Zone` comes from `Zone.named("Europe/Berlin")` or
  `Zone.Utc` and reads the host's zone database. `instant::dateTime(in:)` and
  `dateTime::instant(in:)` convert between the two kinds of time, in UTC when
  the zone is left out, as `clock::today()` does. `clock::zone()` answers
  the zone the machine or browser keeps; a test's clock keeps UTC, and
  `Clock.frozen(at:in:)` takes a zone. Where the
  clocks were turned back, `instant(in:)` takes the earlier moment, and where
  they jumped forward it lands past the jump. `Instant.parse` reads a
  timestamp with `Z` or an offset, and `clock::today(in:)` answers today's
  date.

- `any P` is a type: a value of any type that conforms to `P`, held in a box
  with its witness. `List<any Shape>` holds shapes of different types, a call
  on a box reaches the value inside, and a box passes to a function bounded
  by `P`. A protocol whose methods take a `Self`, a static method, or an
  unfixed associated type can not be boxed, which is `unboxable-protocol`;
  fix the associated type as in `any Container<Item = Integer>`.
  `protocol-as-type` now offers `any P` first where the protocol boxes.
  A `List<Square>` or a `Dictionary<String, Square>` built elsewhere is
  admitted at `List<any Shape>` or `Dictionary<String, any Shape>`, copied
  with each item or value in a box. A box may name several protocols,
  `any Shape, is Printable`, and has the methods of each. A namespace may
  target a box, `namespace ShapeBoxes for any Shape is Printable`, in the
  module that declares `Shape`.

- A generic function is a value wherever a function type is expected, which
  decides its type parameters: `[1, 2]::map(shown)`, a parameter's default
  and `constant show: (_: Integer) -> String = shown` all work, for a bounded
  `shown` too. A bounded function stored with no function type is still
  `protocol-bound-function-value`, whose Help now spells the annotation to
  add.

- A type parameter may carry several bounds, each after its own `is`:
  `<Item is Printable, is Equatable>`. A type argument conforms to each,
  through different namespaces where it must, and the order of the bounds
  does not matter. A method's bound on its namespace's parameter takes
  several too. Two bounds that both declare a method of one name are
  `clashing-bounds`. `duplicate-type-parameter` and `unsatisfied-bound` now
  offer the declaration that carries both bounds, and the Quick Fix writes
  the second bound beside the first.

- A protocol can declare an associated type, `type Item`, which each
  conformance fixes with `type Item = String` in its namespace. A function
  bounded by the protocol names it as `S.Item`, and a call reads it as the
  type the binding's conformance fixes. A type alias or a choice bounded the
  same way names it too, and `Topped<Shelf>` reads it off `Shelf`'s
  conformance. Provided methods and extending protocols see it too. The new
  codes are `missing-associated-type`,
  `unknown-associated-type`, `mismatched-associated-type` and
  `duplicate-associated-type`.

- A protocol can take type parameters, `protocol Convertible<Target>`, which
  each conformance fills: `is Convertible<Kelvin>`. A type conforms once per
  type argument, so `Celsius` may conform to `Convertible<Kelvin>` and to
  `Convertible<Fahrenheit>` through two namespaces. A bound names the one it
  needs, `<C is Convertible<Kelvin>>`, and may name a sibling type parameter,
  `<Target, Source is Convertible<Target>>`. Where both namespaces answer a
  call, the expected type picks one. Any type can be a type argument, a
  function type too: `is Handler<(_: Integer) -> String>`. The new codes
  are `wrong-protocol-argument-count` and `unsupported-protocol-parameter`.

- A `where` condition can take type arguments, `where From is
  Convertible<To>`, which may name the namespace's other type parameters.
  Two conditions on one type parameter compose, `where Item is Printable,
  Item is Equatable`. `conflicting-where-condition` is gone, and a method
  that fulfils two conformances takes the bound both conditions grant.

- A report on a call through a bounded type parameter names it as
  `C::holds`, not the hidden conformance parameter.

- A bound can fix a protocol's associated type, `<C is Container<Item =
  Integer>>`. The body reads `C.Item` as that type and can call its methods.
  A call whose conformance fixes `Item` as another type is
  `mismatched-associated-type`. Fixes follow the type arguments, as in
  `Keyed<Integer, Item = String>`.

- A protocol can bound an associated type, `type Rank is Printable, is
  Comparable`. A bounded function or a provided method calls the bound's
  methods on it. A conformance that fixes a type which does not conform is
  `unsatisfied-bound`, and a namespace's type parameter conforms through the
  conformance's `where`.

- A namespace may leave out `type Item = …` where its methods say what
  `Item` is: `first() -> Optional<Integer>` fixes it as `Integer`. Methods
  that disagree are `missing-associated-type`, with a note naming them.

- A type parameter that only a bound's type arguments name is read off the
  argument's conformance: `convertTo(length)` binds `Target` in
  `<Target, Source is Convertible<Target>>` when `length` converts to one
  type only. Where it converts to two, `uninferable-type-parameter` names
  both.

- A call that two namespaces answer, written as another call's argument,
  picks by the parameter it is passed to: `kelvinsIn(warm::convert())`
  reaches the conversion to `Kelvin`. A callee with several overloads still
  leaves it `ambiguous-namespace`.

- A `type` or a `choice` may name itself, directly or through other
  declarations: `choice Tree { Leaf, Node { left: Tree, right: Tree } }`,
  `type Json = String | Integer | List<Json> | Dictionary<String, Json>`,
  and generic choices such as `Tree<Item>`. Recursive values match, compare
  with `is` and print like any other. Comparing, printing, hashing one as a
  dictionary key or testing its type in a `match` never overflows the stack,
  however deep it nests, and a printed line indents no further than 16
  levels. A generic recursive choice derives `is` too, and a member with a
  written `is` compares through it at every depth, in a recursive choice or
  record alike. A recursion that is one of its own union arms is
  `unguarded-recursive-type`, one whose type arguments grow
  (`Tree<List<Item>>`) is `nonuniform-recursive-type`, and one with no value
  that ends is `uninhabited-recursive-type`. `recursive-generic-choice` is
  gone. `recursive-type-declaration` remains for a cycle through a type
  parameter's default, a refinement or a distinct type. A member with a
  written `toString` can not sit in a recursive record yet.

- `lazy` before a parameter's type holds its argument back:
  `_ other: lazy Boolean`. The argument is evaluated only when the body reads
  the parameter, and at most once. Only a declared function or method takes
  one. It is refused on a function literal, in a function type, on a pattern,
  with a record default and in a function that writes `complete`
  (`misplaced-lazy`). A function in the body can not capture one
  (`misplaced-lazy`), the function is a value only at a function type
  (`lazy-function-value`), a union dispatches to it only when every member's
  method holds the same arguments back (`lazy-dispatch`), and its argument
  can not `complete`. A protocol's fulfilment matches its
  requirement's laziness.

- Every `defaultingTo:` fallback in the standard library is lazy, as are the
  argument of `Optional::or` and `Result::or` and the `failingWith:` reason
  of `Optional::toResult` and `Result::keep`. The fallback is evaluated only
  when it is used.

- Inside a test's body, `printed` is a `String` holding what the body has
  printed to its terminal so far: `expect printed::is("Hello, Ada!\n")`. It
  leaves out the setup's output and the error stream, and a table row or a
  property case reads its own. A benchmark, or a test or suite that hands in
  its own `terminal`, refuses it as `misplaced-printed`. A test can now hand
  in a `terminal` with `with`; it was refused as `unknown-capability`.

- `loadPrebuilt(bundle, sidecar, { host })` hands a prebuilt bundle the
  host's capabilities, as `loadModule` does, with no compiler. `build --embed`
  records each capability's type in the descriptor. A capability the bundle's
  modules bind and the host leaves out is refused at the load.

- An overloaded function, or one with a lazy parameter, is a value where a
  function type is expected, as a generic one already was:
  `constant add: (_: Integer, _: Integer) -> Integer = Integer.add`. The
  function type picks the overload, and a call through the value hands its
  evaluated arguments on. A generic, overloaded or lazy function named inside
  a record, list or dictionary argument is read the same way, at the
  function type its member declares. Without a function type, or where two
  overloads differ only by their labels, it stays `overloaded-function-value`
  or `lazy-function-value`.

- A call on a union's members takes an integer where a member's method
  declares a rational, as a direct call does: `n::divide(by 0, defaultingTo 7)`
  on a `Number`, or an `Integer | String` argument passed where one overload
  takes a `Rational`. Each branch converts the argument for its own method. A
  written list of integers still does not fit a `List<Rational>` there.

- An integer or a value for an `any P` is converted at the type a call
  decided. `put(halves, 3)` with `put<T>(_: List<T>, _: T)` and a
  `List<Rational>` holds `3/1`, and `put(shapes, square)` boxes the square.
  A returned `{ item: T, weight: Rational }` converts its `weight`, and a call
  on a union's members boxes an argument for the branches that take a box.
  Before, these compiled and then crashed at run time.

- A value of a library choice compares with `is` where the file never
  imported the choice. `missing::is(missing)` for a
  `Result<String, FileFailure>` that `files::readText` answered reported
  `nonconforming-namespace` unless `FileFailure` was imported.

- A written type argument can name the callee's own type parameter.
  `Box<Value>({ run = (n) { <- seed } })` inside the namespace for
  `Box<Value>` types its function literal. Before, it reported
  `uninferable-parameter-type`.

- A `//! code[, code]: reason` line takes the warnings it names off the
  element that starts on the next line: a statement, a declaration, a
  parameter, a match arm or a record member. It may stand above a `///`
  block or between the block and its declaration. Where two lines cover a
  warning, the inner one takes it. A line written wrong is
  `malformed-allow`, a code that names no warning is `unallowable-code` (an
  Error can not be allowed), a line that covers nothing is
  `misplaced-allow`, and a code that took no warning off is the warning
  `unused-allow`. The Quick Fix **Change to '…'** corrects a misspelt code.
- A name the program declares and never reads is the warning `unused-name`:
  a constant, a variable, a pattern binding, a function nothing calls, or a
  function's parameter. A name may now start with `_`, as in `_draft`, to say
  it is unused on purpose; `my_value` is still a `syntax-error`. Exported
  names, method parameters and the parameters of a function passed as an
  argument are not reported, and nothing is reported while the program has
  an error.
- The type expected where a call stands now binds the type parameters its
  arguments leave open: `constant names: List<String> = emptied()` makes
  `emptied` return a `List<String>`. So does a declared return type at a `<-`.
- A function's call and a static method's call may write type arguments:
  `emptied<String>()`, `Dictionary.of<String, Integer>(rows)`. They are checked
  like inferred ones, and the wrong number is `wrong-type-argument-count`. A
  method called with `::` still takes its own from the receiver and the
  arguments, and `list::map<String>(…)` is a `syntax-error`.
- A `match` may leave out its `-> Type` where the position expects one: after
  `<-` in a function with a declared return type, as the value of an annotated
  constant, or as an argument to a parameter that is not a type parameter.
  Where nothing expects a type, as in `constant label = match status {`, the
  arrow is still required (`match-without-type`).
- Reserved words such as `type`, `for` and `if` can name record members, follow
  a `.`, and be labels: `{ type = "pdf" }`, `file.type`, `.type`,
  `move(for player: Player)`. They still can't be bound as names, so
  `{ type }` is a syntax error. `match`, `define`, `true` and `false` can't be
  argument labels, because they start a value.
- An integer fits wherever a rational is declared, and is converted there: a
  declaration, an assignment, a returned value, an argument, a default, a
  payload, a list item, a record member, a dictionary entry, an update and a
  test table row. `constant price: Rational = 3` holds `3/1`. A written
  integer fits a refinement of `Rational` when its predicate holds. An overload
  or namespace that takes the integer as written wins over one that needs the
  conversion, and a union that has `Integer` keeps it. A receiver, an
  argument that decides a type parameter and a whole `List<Integer>` are never
  converted.
- A function literal takes its types wherever a function type is expected,
  not only as an argument: `constant inc: (_: Integer) -> Integer = (n) { … }`,
  a declared return type, a record member, a list item, a dictionary value,
  the arms of a `define`, and a record or list passed as an argument.
- A union fits a type when every member fits it. `Small | Even` fits
  `Integer`, and a list of records that differ only in a bare case, such as
  `[{ status = #Open }, { status = #Done }]`, fits the `List<Task>` written
  for it. A list or dictionary literal checked against a type is that type.
- A case test narrows a value to the cases it proves. A case test is a Boolean
  method whose whole body is one `match` on `@` answering `true` or `false`
  per case, such as `hasValue()`. Inside `if o::hasValue() { … }`, `o.item`
  reads the item, and inside `if r::hasFailed() { … }`, `r.reason` reads the
  reason. `isEmpty()`, written as `hasValue()` negated, narrows the other way.
  A user choice's own case tests narrow the same way.
  A choice's derived `is` against a case without a payload, as in
  `shape::is(#Dot)`, is a case test for that case.
- A branch that always leaves narrows the rest of its block. After
  `if count::isZero() { <- 0 }`, `count` is a `NonZeroInteger`, and after
  `if o::isEmpty() { <- 0 }`, `o.item` reads the item. The narrowing ends
  with the block, and only a constant or a parameter narrows.
- `c::negate()` in a condition proves what `c` answering `false` proves.
- A member read off an unnarrowed Optional or Result now also suggests the
  case test that narrows it.
- `type UserId = distinct Integer` declares a new type over any base. Only its
  constructor builds one, `UserId(42)`: a literal or a value of the base is
  not a `UserId`. A `UserId` still passes where an `Integer` is asked for and
  keeps the base's methods, but `userId::is(orderId)` is the new error
  `distinct-self-mismatch`. A namespace for the distinct type wins over the
  base's. It composes with `where` and with type parameters, as in
  `type Id<Of> = distinct Integer`.
- A distinct record, `type Meters = distinct { value: Rational }`, keeps its
  members and its `with`, and is tagged at runtime, so `case Meters` matches
  it and it never equals a plain record or another distinct record. Every
  other distinct type is erased to its base, so it can't be a matcher
  (`refinement-as-matcher`).
- `export { opaque Token }` keeps a type's insides to its module. Importers
  can name it, pass it on and call the methods its exported namespaces
  declare. Building one, or reading or updating its members, is the new error
  `opaque-internals`, and it no longer passes as its base or has the base's
  methods. Building or matching the cases of an opaque choice is
  `cases-not-exported`. It works on a distinct type, a choice, or an alias of
  one; anywhere else the word is the new error `misplaced-opaque`. An entry
  exporting the same type without the word shares it.
- Conformances travel with their type. A module that holds a value can print it,
  compare it, or pass it to a bounded function through any conformance its
  dependencies declare, private ones included, with no import. This covers
  choices' derived `Equatable`, `Printable` and `Enumerable`, and protocols'
  provided methods. Plain methods without `is` still need their namespace
  imported. An opaque type's conformances travel too, and what they answer
  stays opaque.
- A missing conformance that the module can't declare gets a Help naming the
  module that can. For a record shape or function type, the Help suggests a type
  alias.
- A case matcher can stand inside another matcher, at any depth: after `=` in
  a pattern, as in `case { light = #Red, event = #Tick }`, and in a case's
  parentheses, as in `case #Failure(#Cycle({ at }))`. A case's parentheses
  also take a written value: `case #Value(0)`. A declaration or a parameter
  still refuses either as `refutable-pattern`.
- A `match` over a record is allowed when some arm checks a value or a case
  inside it, so `match { light, event }` takes two values apart together.
- `missing-case` names each combination no arm takes, written as the matcher
  that would take it: `'{ light = #Yellow, event = #Tick }'`. A member any
  value fills is left out. `unreachable-case` also reports an arm that the
  arms before it cover between them.
- A matcher can list alternatives with `|`: `case #Red | #Yellow`,
  `case 0 | 1`. They also stand below the top, after `=`, in a case's
  parentheses and after `as`: `case { light = #Red | #Yellow }`,
  `case #Failure(#Cycle({ at }) | #Missing({ at }))`. Every alternative binds
  the same names at the same types, or it is `alternative-binding-mismatch`.
  `require` takes alternatives too, and refuses a name they read from
  different members. More than 64 combinations in one arm is
  `too-many-alternatives`, and `_` among alternatives is
  `wildcard-alternative`. `case Integer | String` is still one type matcher.
- List patterns take a list apart by position: `case []`, `case [only]`,
  `case [first, ...rest]`, `case [first, ...rest, last]`. Items before the
  rest match from the front and items after it from the back, and the rest
  binds the items between as a list. Without a rest, a list pattern takes
  only lists of exactly that length. An item is a pattern of its own, `_`
  takes one item, and a bare `...` binds nothing. List patterns stand in
  every pattern position, at any depth. A declaration or a parameter takes
  only `[...items]`; any other list pattern there is `refutable-pattern`.
  `require` takes any list pattern, and fails on a list it does not fit.
  Two rests are `second-list-rest`, and a list pattern on a value that is
  not a list is `list-pattern-on-non-list`.
- `missing-case` names the lengths no arm takes, as `'[_]'` or
  `'[_, _, ...]'`. A `match` over a list is allowed when some arm asks for a
  length.
- A constant may take a pattern that can decline its value, followed by an
  `else` block: `constant #Value(port) = setting else { <- 80 }`. The names
  the pattern binds are declared after the statement. The block runs where
  the pattern declines, can't read those names, and must leave with `<-`
  (`else-must-leave`). Any pattern a `match` arm takes works, including list
  patterns, value checks and type tests. Where the pattern takes a whole
  case, the subject is narrowed in the block to the cases left, and to the
  matched case after it. A case or a literal with no `else` is
  `refutable-pattern`, and a constant's `refutable-pattern` now suggests
  adding the `else`.
- A bare case inside a record literal argument reads the parameter's member
  type, so `size({ body = #Empty })` decides `#Empty`'s type argument, and a
  case resolves even where its choice's name is not in scope.
- A method no member of a union provides, such as `failure()` on a
  `Result<Integer, String>`, is reported against the whole union. The report
  no longer names the first case as the receiver.
- A refused call to a capability's method names the capability's namespace,
  as in `'Timer::sleep' takes 1 Argument`, where it showed a hidden name.

### CLI and test runner

- `essence dump <file> --stage <name>` prints what one compiler stage makes
  of a source: the `parsed`, `typed`, `simplified` or `optimised` tree as
  JSON, or the entry module's `javascript`, the default. With
  `--without-optimisation` it shows what one pass changed.
- `--verbose` prints where the compiler threw for an `internal-error` found
  while checking a file, not only for one that stopped the build.
- A test or a suite hands the host capabilities of its own with `with`:
  `test "asks" with { http = fake } { … }`. On a suite it covers the
  suite's statements and every test inside it, and an inner one wins. A
  test's `http` otherwise reaches no host, and `Http.answering(_:)` builds
  one that answers from a function.

- `essence.json` can weigh a project's warnings. `diagnostics.severity` sets a
  warning code to `"off"`, `"warning"` or `"error"`, and
  `diagnostics.denyWarnings` counts every warning as an Error. An Error is
  never lowered. `essence check` now reads the project file for these
  settings, and the editor's Problems panel follows them too.
- `--deny-warnings` on `build`, `run`, `check`, `watch` and `test` counts
  every warning as an Error for one run, so a warning fails CI.
- An assertion that calls a static method and leaves out an argument with a
  default, such as `expect Number.pi()::is(…)`, no longer stops the test with
  a `TypeError`.
- A file whose only Diagnostics are Information no longer shows a warning
  sign and a "1 warning" line in the run summary.
- Coverage names a list pattern arm by its items, as `case [0, _]`.
- A property test generates a recursive type. Its values nest deeper as the
  cases grow, up to five levels, and a failing value shrinks to one of its own
  parts first.
- A recursive type crosses to and from JavaScript (`loadModule`, the bundler
  plugins and `--embed`) at any depth without overflowing the stack. A
  generated declaration file declares it as a type alias that names itself,
  and gives one with type arguments, such as `Chain<Integer>`, a local alias.
- `loadModule(path, { host })` hands a module the host's own capabilities:
  a `terminal`, `timer` or `http` written as an object of JavaScript
  functions, a seed for `random`, or `"standard"`. A capability the module
  names and `host` leaves out is `missing-capability`. Each host gets an
  instance of the bundle of its own, installed before the module's body runs.
  `module.capabilities` lists what the graph names.
- A JavaScript host's `clock` may hand in `zone()`, answering
  `{ identifier }`. A clock without it keeps UTC, and an identifier the host
  does not know is a `TypeError` when it is read.
- A module that imports JavaScript or defines a capability bundles only the
  boundary rules its declared types need. A module whose JavaScript functions
  take and answer strings is 19 kB minified instead of 47 kB. A record
  member the type does not declare, whose kind the module's types never name,
  is refused with a `TypeError` that asks for the member to be declared.
- A JavaScript callback declared to answer `{}` may return anything but a
  promise, and what it returns is dropped.
- A bundled app hands its modules capabilities with `installHost` from
  `@essence-lang/client/host`, which takes what `loadModule`'s `host` takes.
  The Vite, esbuild and Bun plugins serve it. Their `capabilities` option says
  what the app hands in, and a module that names another fails the build with
  `missing-capability`. A capability a module defines is taken only where
  `capabilities` names it.
- `loadModule` checks the names in `host` once the graph is read, so a name a
  module defines is accepted. A misspelt one is still a `TypeError` before
  anything is emitted. `build --embed` lists the capabilities the modules
  define in the descriptor's `defines`.
- A generated declaration file types a capability a function takes, such as
  `terminal: Terminal`, as the host's own (`HostTerminal`, `HostTimer`,
  `HostHttp`), and a callback that answers `{}` as answering `unknown`. The
  client exports `HostRequest`, `HostResponse`, `HostHttpFailure` and
  `HostHttpAnswer`, which type `http.send`.

### Editor

- Debugging needs no `essence` command. The debugger ships inside the extension
  with the compiler, so F5 only needs Node to run the program on.
  `essence.cli.path` still names a CLI to debug through instead. An installed
  `essence` is no longer looked for.
- F5 and Ctrl+F5 on an open file start it when there is no `launch.json`. They
  used to do nothing.
- The extension needs VS Code 1.101 or newer.
- `esdap` compiles in its own process instead of running `essence build`, and
  names a file in a compile error by its full path.
- The Debug Console no longer shows Node's `Debugger ending on ws://…` when a
  program ends.
- A Getting Started walkthrough opens after the first install: create a project,
  write a program, run, test and debug it.
- A ▶ button above an Essence file runs it, with **Debug** beside it.
- **Run Task** lists `check`, `build` and `test` for Essence. What they report
  lands in Problems through the `$essence` problem matcher. The CLI they run
  ships inside the extension, so nothing has to be installed.
- **File › New File…** offers an Essence module, which opens with its sections in
  place. The `module` snippet writes the same.
- The status moved into the `{ }` area of the status bar, for Essence files only.
  It shows the language server, the `essence.json` that applies to the file, and
  how many tests pass and fail. The item on the right of the status bar is gone.
- The status bar shows progress while a workspace loads, as in `Analysing 12 of
  40`.
- A diagnostic's code is a link to its section on the website, in hovers and in
  Problems.
- An editor sends the server each edit rather than the whole file.
- The Debug Console, watch expressions, breakpoint conditions and log messages take
  Essence, such as `fee::isGreaterThan(1)`, checked by the compiler as if written
  on the paused line. Any function or method in scope can be called, and the Debug
  Console completes names, members, methods and cases as the editor does.
- The debugger attaches to a running app: the Essence modules of a page on Vite's
  dev server, or of a server that Node runs. An `attach` configuration names the
  `port` of Chrome's `--remote-debugging-port` or Node's `--inspect`. It works
  beside VS Code's JavaScript debugger, and breakpoints move into a module that
  was edited.
- The Vite plugin's dev server serves Essence a debugger can read: unoptimised, and
  mapped to its `.es` files on the server side too. `debuggable: false` turns it
  off. Builds are as before.
- A hover shows the `@example` blocks of what it describes. A standard library
  method, namespace or protocol links to its page on the website.
- A capability has a colour of its own, as `terminal` and `print` in
  `terminal::print(…)`, so the calls that reach the outside world stand out. The
  semantic token modifier is `capability`, which themes and
  `editor.semanticTokenColorCustomizations` can style.
- Completion after a value offers `.match`, `.define` and `.constant`, which write
  around it. `light.match` becomes a `match` with an arm for every case.
- **Essence: Show Compiled Output…** opens what the compiler makes of a file
  beside it: the parsed, typed, simplified or optimised tree, or the JavaScript.
  It follows the active file and changes as you type.
- Inlay hints show what the text does not: `lazy` before an argument that runs
  only if the call needs it, `→ Rational` after an Integer that is converted,
  `→ any Shape` after a value that is kept as one, and the type a condition
  proved of a name. Each has a setting under `essence.inlayHints`.
- Code pasted from another Essence file brings the imports it needs. A `.es` file
  dropped into the editor, with Shift held, is imported.
- An import added to a block that holds only `from host { … }` goes below that
  group, where the formatter puts it. It used to go above.
- The continuous-run button in the Testing view stops and starts the tests that
  run as you type. It outranks `essence.tests.enabled` for the window.
- Tests no longer show as running for ever when `essence.tests.enabled` is turned
  off in the middle of a run.
- **Essence: Find Surviving Mutants** marks every change to the source that no
  test notices.
- A benchmark shows its last time against its baseline above itself. Run it from
  its **Run** lens to measure it.
- A failed property test has a **Re-run with This Seed** button in the failure
  view, which repeats the values it failed on.
- A failed snapshot has an **Accept Snapshot** button in the failure view.
- A test that stops with an error shows its Essence call stack in the failure
  view, and each call opens its line. It used to show the compiled file's.
- In a coverage run, **Filter Coverage by Test** shows only the lines one test
  reached.
- The debugger can read every constant, variable and function at the top of a
  file, also one that the paused function does not use.
- Step Into goes into the standard library and shows its Essence source. Methods
  the runtime implements, such as `List::map`, are stepped over as before.
  `"justMyCode": true` in a launch configuration steps over the whole library.
- **Step Into Target** lists the calls of the paused line and steps into the one
  you choose. A breakpoint can stand inside a line, on the body of a function
  literal.
- While paused, each constant, variable and parameter in scope shows its value
  at the end of its line.
- A breakpoint on a function by its name, `greet` or `Circle.area`.
- Conditional breakpoints, hit counts and log messages, such as
  `count::isGreaterThan(4)`, `% 10` or `{name} has {count}`.
- The debugger shows a variable under the name it has in the source, and a watch
  or a hover evaluates the variable its name means there. When two files used the
  same name, it could show and evaluate the wrong one.
- Variables lists the top level of the paused file under Module, without the
  runtime's own values.
- Breakpoints bind in a project that is opened through a symlink.
- Show Type Hierarchy works on a protocol and on a namespace. It shows what a
  protocol extends, the protocols that extend it and the namespaces that conform
  to it.
- Go to Implementations on a protocol lists every namespace that conforms to it,
  in the workspace and the standard library. On a protocol's method it lists the
  methods that answer it.
- Call hierarchy crosses files: it lists the callers of a function or method in
  every module, and what a function calls in other modules.
- Go to Type Definition leads from a value to the record, choice or alias that
  types it, in any module or the standard library.
- Format Selection changes only the selected lines. With
  `"editor.formatOnSaveMode": "modifications"`, saving formats only the lines
  that changed.
- The path in a `from` clause is a link to the file, and a URL in a `///`
  comment is a link too.
- A capability used but never named, such as `terminal`, gets the Quick Fix
  **Add 'terminal' to 'from host'**. Completion offers the capabilities
  inside `from host { … }` and in a test's `with { … }`, and offers one the
  module has not named in code, naming it in `from host` on accepting. An
  import block without a host group is offered `from host`. After
  `storage:` in a host group, completion offers the module's types, and a
  test's `with { … }` offers the capabilities the module defines.
- Completion in a `from javascript` group: the specifier offers the
  workspace's JavaScript and TypeScript files, and where an entry starts it
  offers the file's exports, each written as `name() -> `. An entry's types
  and defaults complete as code does. The `from-javascript` snippet writes a
  group.
- Accepting a function's name in an import group or an export block writes
  the name. It used to write a call, `area()`.
- Stepping into a statement that starts with a method call, such as
  `terminal::print(greet(""))`, stops on that statement. The debugger used
  to step past it into the first function it ran.
- `unknown-capability` has a Quick Fix that writes the capability the host
  offers.
- The help on `ambiguous-namespace` writes the call on its own receiver, as
  `box::<Left>label(…)`, where it used to write `value::<Left>label(…)`.
- An editor prints a function value's type as an annotation writes it,
  `(_: Integer) -> Integer`, where it used to print `(_ Integer) -> Integer`.
- On a dropped `Future` that answers something, the Quick Fix that waits for
  it is now **Wait for it with 'complete' and discard its answer**, and writes
  `constant _ = complete …`.
- `distinct` is highlighted in a type declaration. Hover on a distinct type's
  constructor shows `UserId(_ Integer) -> UserId`, and renaming the type
  renames its constructor calls.
- `opaque` is highlighted before an export entry's name.
- Renaming an associated type renames its declaration, each conformer's
  `type Item = …`, every `Item` and `C.Item`, and each
  `Container<Item = …>`, across files.
- `lazy` is highlighted before a parameter's type, and hover and signature
  help show it.
- The quick fixes that imported a choice or a namespace for a conformance were
  removed, since the conformance needs no import.
- Moving a declaration to another module no longer carries the import of a
  choice it reaches only through a derived method, or of a namespace that only
  made a choice printable.
- **Add missing Cases** writes a missing combination as its pattern, and
  rename, hover and colouring reach a case nested inside a pattern.
- Renaming a name an arm's alternatives bind renames it in every
  alternative, and hover answers for each alternative's case.
- Rename, hover, colouring and the outline reach the names a list pattern
  binds. The outline titles `constant [...items] = …` as `[items]`.
- Hover on a name bound with `as` in a matcher, as in `case { x as across }`,
  now shows that name and its type.
- The `require-pattern` snippet is now `constant-case`, and the Quick Fixes
  for a refused assertion move the line to `constant` or rewrite it as
  `require value::is(…)`. A type written as a matcher, in an assertion or
  left of a test's constant, is rewritten as `require value: Type`.

## [0.8.0]

Asynchronous code, much better compiler errors, and full documentation at
essencelang.org/docs. Ships toolchain 0.6.0. Some code written for 0.5.0 needs
changes; see "Breaking changes".

### Breaking changes

- Method-level bounds have a new spelling. A method that bounds its namespace's
  type parameter is written `biggest<Item is Comparable>()`. The old `<infer
  Item is Comparable>` is now `restated-inferred-parameter`, and a bare `<Item>`
  is `shadowed-type-parameter`. A function's own type parameter needs `infer` or
  a default, otherwise it is `uninferred-type-parameter`. All three have quick
  fixes.
- A record literal written where a type is declared can only name that type's
  members. `show({ x = 1, y = 2, z = 3 })` for a `Point` with `x` and `y` is an
  error. Passing an existing, wider value still works.
- Records are now compared and printed through their declared members (see
  "Language"). Three things that compiled before are errors:
  - `is` on a record that holds a function.
  - Printing a record that holds a choice which is not `Printable`. Declare
    `namespace Doors for Door is Printable {}`, or use `Terminal.inspect`, which
    needs no conformance.
  - Comparing or printing a record whose member is a choice from another module,
    without importing that choice.
- Printed output changed in four ways, so affected snapshots need re-accepting:
  - A case inside a record prints through its own `Printable`: `{ rooms = 3,
    door = Open }`.
  - Structural output writes `Door#Open`, without a module path.
  - A payload prints in the order its case declares.
  - `quote()` and `Terminal.inspect` escape `{`, `}` and control characters.
- Thirteen names were added to the prelude: `Async`, `Future`, `FutureList`,
  `NonEmptyFutureList`, `ResultFuture`, `ResultFutureList`, `Started`, `Http`,
  `HttpFailure`, `HttpMethod`, `Redirects`, `Request` and `Response`. A program
  that declares one of them itself now gets a duplicate error and has to rename
  its own.
- `start` and `complete` can no longer be parameter labels
  (`reserved-parameter-label`). They are still ordinary names everywhere else.
- Several mistakes that used to compile are now errors:
  - `10 - 4` on one line is `operator-not-supported`. It used to evaluate to
    `10`. Use `::subtract`.
  - `primes[0]` is `foreign-syntax`. It used to evaluate to the whole list. Use
    `primes::item(at 0)`.
  - A label directly followed by `[` is read as an index as well. Write
    `append(contentsOf [3, 4])` with the space.
  - An empty `[]` takes its item type from the first write. After `variable
    items = []` and `items = items::append("a")`, `items` is a `List<String>`,
    and `Number.sum(items)` is a compile error where it used to crash at run
    time.
  - Using a namespace as a value is `namespace-as-value`.
  - Declaring a local after its block already read an outer name with the same
    spelling is `shadowing-after-read`.
  - A top-level call that reaches, through a hoisted function, a constant or
    namespace declared further down is `use-before-declaration`. Across an
    import cycle it is `cyclic-load-time-use`. Both used to crash at run time.
- Project settings moved to `essence.json`. The `"essence"` key in
  `package.json` is no longer read, and the `essence.tests.skipTags` editor
  setting was removed.
- Two diagnostic codes changed. `default-on-protocol-requirement` is now
  `default-on-protocol-method`. `clashing-provided-method` was removed, because
  two modules can now each declare a protocol with the same name.

### Language

- Asynchrony. A `Future<Value>` describes work without running it. `start` runs
  a future and returns a `Started<Value>` for that run. `complete` waits for a
  `Future` or a `Started` and gives its value. A function that uses `complete`
  declares `-> Future<…>`. There is no `async` or `await` keyword.
  - `Async.deferred` and `Async.sleep` create futures. `map`, `andThen`,
    `within` and `attempt` build one future from another. A list of futures
    combines with `inSequence`, `all`, `all(atMost:)`, `race` or `firstValue`.
  - `Http.send` and six verb methods make requests. They return a `Response` or
    a failure. A status such as 404 is a `Response`, not a failure. A timeout is
    `::within(milliseconds:)` on the future.
  - From JavaScript, a call that returns a `Future` returns a `Promise`.
  - A test body may use `complete`. A test name, a `benchmark` body and a
    property-test body may not (`complete-outside-future`).
- Records and case payloads are compared and printed through their members. Each
  declared member uses its own `Equatable` and `Printable`. A `Money` type that
  prints as `EUR 1999` now prints that way inside a record, as it already did
  inside a list. A record is `Equatable` or `Printable` only if every declared
  member is.
- A union-typed argument is dispatched by member, as a union receiver already
  was. With `half: Scalar`, `5::subtract(half)` compiles and picks the `Integer`
  or `Rational` overload at run time. If some combination of members has no
  overload, the error names that combination.
- String literals accept code point escapes: `"\u{1F600}"`. `quote()` and
  `Terminal.inspect` print control characters and braces in the same notation,
  so their output can be pasted back as a literal.
- A function whose result is a call to itself compiles to a loop. Recursing over
  100,000 items now works on Node. It used to overflow the stack at around
  10,000.
- A parameter written `_`, or `on _` with a label, binds no name.
- Literals nested in a record literal are checked against refinements, so `{
  count = 3 }` fits `{ count: PositiveInteger }`.
- Overload selection looks at what a callback returns as well as what it takes.
  `items::sum(on (item) { <- item.price })` picks the `Rational` overload
  whichever overload is declared first.
- Protocols are identified by the module that declares them. Calling a function
  bounded by another module's protocol no longer requires importing the
  protocol. A specifier such as `5::<Orderable>isLessThan(3)` reaches the
  methods a protocol inherits.
- Two modules that import each other can read each other's constants, except
  while a module is still loading.

### Standard library

- Added the asynchrony and HTTP namespaces described above. No method was
  renamed or removed.
- Nearly every documented entry now has an `@example`, 739 in total, and each
  one runs as a test. The exceptions are entries that exist only for their
  effect, such as `Terminal.print` and the `Http` verbs.

### Compiler diagnostics

- One run reports syntax, type and validation errors together, in source order.
  A syntax error no longer hides the type errors after it. `essence check`, the
  editor and embedding hosts share one analysis and report the same list.
- `no-matching-overload` points at the argument that did not fit. For `"Total:
  "::append(total)` it says "this is an Integer" under `total` and
  "'String::append' takes a String as Parameter 1" under `append`.
- Syntax from other languages gets a specific error that shows the Essence
  spelling:
  - `names.length()` is `method-called-with-dot`, with a quick fix to `::`.
  - `const`, `return`, `null`, `=>`, `;`, `//` and the rest of about sixty
    foreign words and symbols are `foreign-syntax`. A foreign declaration
    keyword is reported once, so `const price = 12` gives one error, not one for
    every later use of `price`.
  - An operator is `operator-not-supported`, and the help names the method to
    call.
- An unclosed bracket, string or block is reported where it was opened.
- A record type mismatch is shown member by member, under the type alias's name:
  "this is an Integer, and Team declares a String".
- A method called one level too far out is explained. `first::add(1)` on a list
  of integers says that `add` belongs to the items and suggests `::map`.
- Help texts were audited by applying each suggested edit literally. Suggestions
  that did not compile were rewritten or removed.
- Two new warnings, `dispatch-overlap` and `type-argument-overlap`, flag a
  dispatch or a `match` whose branches overlap.
- 35 diagnostic codes are new. All are documented in the diagnostics reference.

### Performance

- `List::replace` writes in place instead of copying the list. Filling 40,000
  cells went from 2,739 ms to 26 ms.
- Walking a list with `firstItem()` and `removeFirst()` is linear: 50,000 items
  went from 634 ms to 36 ms. Removing from both ends went from 1,203 ms to 32
  ms.
- A dictionary keyed by lists hashes its keys: building 8,000 entries went from
  816 ms to 29 ms. `Optional`, `Result` and generic choice keys are hashed too:
  64,000 `Optional<Integer>` keys went from about a minute to 40 ms.
- A string that contains a non-ASCII character is no longer copied on every
  `slice`. Draining 40,000 characters from the front went from 2,245 ms to 35
  ms.
- `separate` is linear. A case-insensitive search costs the distance to the
  match, not the length of the string.
- The cost is bundle size: a program that uses a lot of the library builds about
  10% larger.

### CLI and test runner

- `essence.json` at the project root holds the project's settings, and the CLI
  and the editor both read it. The nearest file wins, so a nested project or a
  folder of a multi-root workspace has its own. The file is JSON with comments.
  `essence init` writes a starter file. It holds:
  - `exclude`: directories that are not sources.
  - `test.skipTags`, `test.cases` and where the coverage report goes.
  - `build.out`, `build.sourcemap`, `build.minify`, `build.embed` and the
    optimiser passes to skip.
- A flag still overrides the file for one run. `--no-sourcemap`, `--no-minify`
  and `--no-embed` are new.
- `essence test` with no arguments runs the project that contains the current
  directory.
- `essence format` on a directory or glob skips `node_modules`, `dist`, `build`
  and everything in `exclude`. It also keeps a blank line inside an `import` or
  `export` block where sorting leaves the neighbours together.
- Tests read an empty standard input instead of whatever was piped to the
  runner.
- A test that uses the network, reads input while its file loads or draws system
  randomness is never served from the result cache.
- `--filter` matches suite names and the test name joined with `/`: `-f
  "totals/sums a column"` selects one test.
- `@example` runs on every kind of declaration, including protocols, choices,
  type aliases and constants.
- Coverage counts parameter defaults and the methods a protocol provides.
  Mutation testing mutates defaults too.
- A build for a JavaScript host (`--embed`, `loadModule` or a bundler plugin)
  exposes the methods an exported namespace gets from its protocols, and the
  generated `.d.ts` lists them.

### Editor

- `essence.json` has completion, hover and validation from a schema the
  extension ships. Mistakes in it (an unknown key, a wrong shape, a parse error)
  are warnings on the file itself, and unsaved edits count. An old `"essence"`
  key in `package.json` is flagged on the key. Quick fixes rename a misspelled
  key and move `test.exclude` to the top-level `exclude`.
- The `essence.tests.skipTags` setting was removed. Use `test.skipTags` in
  `essence.json`, which the terminal reads too. `essence.tests.enabled`,
  `essence.tests.coverage` and `essence.tests.debounce` are unchanged.
- Quick fixes cover 96 diagnostic codes, up from 18. Besides applying a
  suggested spelling, they can add the members a payload is missing, stub the
  methods a conformance lacks, scaffold the `Generatable` namespace a property
  test needs, move a misplaced section or statement, export a name from its
  module, remove an extra member from a record literal, and rewrite code
  reported as `foreign-syntax` or `method-called-with-dot`.
- New refactorings:
  - Extract constant, inline constant and extract function. An extraction picks
    a name from the code and then starts a rename on it.
  - Collect a test's repeated `expect f(…)::is(…)` lines into an `across [ … ]`
    table.
  - Move a top-level declaration to another module, with the imports it needs,
    and update every reference.
  - Stub the methods a protocol requires.
  - Scaffold a `match` over a choice, a union or an `Optional`.
  - Add a documentation block to a function.
  - Convert between `if`/`else` and `define`, and between a one-parameter
    function literal and a member path.
  - Turn a variable that is never reassigned into a constant.
  - Organize Imports removes every unused import.
- Renaming or moving a `.es` file or folder updates the imports that point at it
  and the imports inside it.
- There are 80 snippets, up from 25. The language server offers each one only
  where it is valid, for example `static` and `overload` inside a namespace body
  and `expect` and `require` inside a test. The extension no longer contributes
  a `.code-snippets` file, because VS Code would then offer every snippet twice.
  The generated file still ships for other editors.
- `start` and `complete` are highlighted where they act as keywords and left
  alone where they are ordinary names. They have hover, completion, three
  snippets, and quick fixes for four of the five related diagnostics. Folding,
  selection ranges, document symbols, call hierarchy, inlay hints, signature
  help and rename all handle them.
- Highlighting covers the test vocabulary: `tagged`, `skipped`, `focused`,
  `across`, `matches snapshot`, `from`, and `@example` in documentation
  comments. A match guard that starts with a lowercase name, as in `case { x, y
  } where x::is(y)`, is highlighted correctly.
- Rename and navigation reach more code:
  - Record members rename across modules. Go to definition on a member goes to
    the named type that declares it.
  - Renaming a protocol requirement renames every conformer's method.
  - A call dispatched over a union's members is linked to every method it can
    call, so rename and go to definition include it.
  - Hover and completion work in more places: the body of a protocol-provided
    method, a refinement's predicate, a parameter default, and an expression the
    compiler rejected.
- Completion uses a module's imports. `Colour.` and `red::` work for an imported
  `Colour`; before, the imported name was unknown and `red::` listed the methods
  of every namespace. `Item.` under `Item is Equatable` offers `is` and `isNot`,
  and declarations below the cursor are found.
- The Run lens works while a test cycle is running, before the first run, and
  with `essence.tests.enabled` off.
- The Debug Console resolves a name the way the program spells it, so a binding
  called `Object` shows its value and not JavaScript's `Object`.

### Fixes

- The live test session works in an installed extension. It looked for esbuild
  in a `node_modules` folder that an installed extension does not have, so every
  file reported `bundle-failed` and no test ran. The extension now ships
  esbuild's WebAssembly build and runs it on the same Node as the server.
- A language server that hangs is killed on restart on every machine. The kill
  script was looked up at the path where the extension had been built, so it was
  only found on the build machine.

### Documentation

- essencelang.org/docs grew from 3 pages to 62: five getting-started pages, 24
  language pages, a generated reference page for each part of the standard
  library, eight guides, and reference pages for the command line,
  `essence.json`, the diagnostics, the optimiser's passes and the syntax. Every
  code sample on the site is compiled, formatted and run by the test suite.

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

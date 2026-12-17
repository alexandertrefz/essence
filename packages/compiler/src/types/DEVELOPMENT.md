# Developing the Type relations

`types/` answers how Types relate: whether one fits another, what a call binds its Type Parameters to, and the
Unions and merged Records those answers build. Every stage that reads a Type asks it, the language server too. The
modules are layered. `walks.ts` reads one Type, `predicates.ts` reads a refinement's conjuncts, `substitution.ts`
puts a Type Parameter's binding where it is used, `algebra.ts` matches and builds Types, and `inference.ts` builds
on it. `pendingRefinements.ts` is the seam through which a
copy of a refinement still being hoisted reaches the Enricher. The compiler's own map is
[packages/compiler/DEVELOPMENT.md](../../DEVELOPMENT.md).

## Walking a Type

`typeWalkFinds` answers a question about a whole Type by walking its objects reflectively, so it covers Type
shapes added later without naming any. A resolved Type is a graph that shares objects. In
`type Nested = Box<Inner> | Box<List<Inner>>` one `Inner` object stands in several places, and each level of
nesting multiplies the sharing. Followed reference by reference, the walk grows exponentially with nesting. So it
remembers what it visited, which makes it linear in the objects held and lets it finish on a Type that names itself.
Every question asked this way is monotone, "is there an X anywhere", so a second visit could find nothing new.

The walk does not follow a display `alias`, on the Record and Union Types that carry one. An `alias` holds the Type
Arguments a Type was spelled with, and they already stand wherever they were substituted to. Followed, they would
find a refinement, an `Error` or a Type Parameter that the Type's members do not hold. `type Box<Held> = { value:
Integer }` applied as `Box<NonZeroInteger>` holds a refinement in its spelling and none in its members.

Nor does it follow a back edge's `definition`, only its Type Arguments. The definition is the body the walk is
already inside, and its own Type Parameters would make `Tree<String>` look generic.

## Recursive Types

A declaration that names itself, directly or through others, resolves to its body. Each place inside the body that
names a declaration of the cycle again is a back edge: a `Recursive` Type holding a reference to the shared
`RecursiveDefinition` and the Type Arguments of that use. A use site holds the body once unfolded, so only back
edges carry `Recursive`, and only a value one level down meets one. The Enricher builds the definitions; see
"Recursive declarations" in packages/compiler/src/enricher/DEVELOPMENT.md.

`exposed` unfolds a Type's outer back edges, which is what a value of it holds. It answers a back edge whose
declaration is still resolving unchanged, since that body is `Unknown` until it settles. The places that take a
Type apart call it: an expected Type entering an Expression, `flattenUnionMembers`, conformance solving and the
optimiser's member lists. `unfoldRecursive` substitutes an edge's Type Arguments into the body, cached per
definition, so one use unfolds to one object.

Matching is coinductive. `matchRecursive` compares two edges to one definition by their Type Arguments. Otherwise it
unfolds the edge and assumes the comparison under way holds, so two cyclic Types compare in finitely many steps.
Each relation keeps its own assumptions: `matchTypes` and the optimiser's `checkIsImplied` never share one. An edge
whose declaration is still resolving matches only an edge to the same definition, so a Union built during
resolution keeps `Pair | Integer` as two arms.

A runtime descriptor must be finite. `finiteDescriptor` writes the first back edge on a path as `Recursion`, holding
the unfolded body under a name, and a back edge inside that body as `BackEdge`, naming it. `isValueOfType` threads
the bodies it has entered.

## Freshened Type Parameters

Generic identity is by name across the compiler, and a caller may declare a Generic under the same name as its
callee's. A Method generic in `ItemType` calling `List.reduce` meets `List`'s own `ItemType`. Matched by name, the
callee's bindable `ItemType` would bind to a Type mentioning the caller's opaque one, then substitute itself into
itself without end.

So `createFreshenedInference` renames a signature's Generics for the span of one call's Argument matching. A fresh
name is the declared name, a zero-width space and a counter. No written Generic holds a zero-width space, and no
other call shares the counter, so a fresh name collides with nothing. Only the Parameter Types matched are renamed.
`unfreshenBindings` translates the bindings back, so the return Type, the conformances and every Diagnostic read in
the names the source wrote. `displayGenericName` strips what is left of a fresh or borrowed name wherever one is
printed.

`createFreshenedChoiceInference` does the same for a Choice's Type Parameters during the one payload match that
binds them. A callback inside `myCount<State>` that answers `#Done(current.carried)` hands `Step<State, Result>` a
payload typed in the caller's `State`. By name it would bind `Step`'s own `State` and leave `Result` unbound. Every
Choice Parameter is bindable here, since a Choice's Type Parameters are applied, not declared `infer`. A Parameter
the payload leaves unbound keeps its fresh name. `mentionsUnsolvedTypeParameter` tells it from an enclosing
Function's own Type Parameter, which reads as a source name.

`borrowedGenericName` names a fabricated signature's Type Parameters, such as a derived Method's, under a
stable name with the separator and no counter. Such a signature arrives with the receiver's Type Arguments as
`defaultType` pins, which are caller-side Types. Freshening would rename a pin along with its Parameter and pin
the Parameter to itself. The borrowed name settles the collision before any call sees the signature.

`settlePins` substitutes each binding of one call into the others until nothing moves, while the names are still
fresh. A pin such as a provided Method's `Self`, pinned to `List<ItemType>`, needs what the Arguments made of
`ItemType`. After `unfreshenBindings` the callee's and the caller's `Key` would be one name, and the substitution
would rewrite both. The loop is capped at one pass per binding. No Program can pin two Parameters to each other,
since a `defaultType` naming a sibling is refused, so the cap only bounds this code.

## Namespace targets

`bindNamespaceTarget` binds a Namespace's own Generics from a receiver, or answers null where the Namespace's
target does not cover it. Method dispatch, conformance search, the specialized target a Diagnostic prints and the
specificity order all ask it. A `NamespaceTarget` holds the target as declared, never a specialized copy: a
`List<Integer>` specialized from `List<ItemType>` equals a written `for List<Integer>`, and the two would tie.

Namespaces spell their Generics alike, `ItemType` across the standard library, and Generic identity is by name. So
the target's Generics are renamed fresh before the match, as `createFreshenedInference` does for a call, and the
bindings are translated back. Without the rename, `List<List<ItemType>>` would bind `ItemType` to a Type
mentioning itself, and tie with `List<ItemType>` in the specificity order. A `Pairing<Item>` reached from a
caller's own `Item` would bind `Item := List<Item>` and chase the name through itself. `isOpenBindable`'s occurs
check stops such a binding, and the rename keeps it from arising.

`renamedNamespaceTarget` renames each Namespace once and reuses the result for every receiver. That is sound
because fresh names are counter-unique and no subject can hold one. `unfreshenBindings` rewrites keys and values
before returning, and each match makes its own inference context. A fresh name escaping into a Type that comes
back as a subject would break it. The memo is a `WeakMap` keyed by the target Type object. The language
server outlives any one analysis, and a name key would answer a new analysis with an old target. An entry is
rebuilt when another Generics array arrives for the same Type, since two Namespaces may share a target object.

Matching reads only payloads, so a Case carries the Type Arguments its payload does not name in its spelling alone.
`bindCaseTypeArguments` reads them for each Case of the subject. Each is matched on its own against the pattern's
Case of the same tag, as the target reads it, and one that fits nowhere names another application. So
`Tag<Integer>#Empty` is no `Tag<List<Integer>>`, and `Box<String>#Empty` is no `Box<List<Item>>`. A Generic the
pattern's payload names stays the payload's, so `flatten()` on a `Result<Result<Integer, String>, Integer>` still
joins two failure Types. The `Res<V, F>` in a target `Res<Res<V, F>, F>` still binds `V` where `#Bad`'s payload binds
only `F`.

Each Type Argument binds alone, and a Generic two of them bind differently stays open. So `Pending`, a Case without a
payload beside `Ok { value: V }` and `Bad { reason: F }`, does not turn `Res<T, T>` away from a `Res<Integer, String>`.
A Generic binds where every Case of the subject that binds it agrees. `[Tag<Integer>#A, Tag<String>#B]` holds Cases
that disagree, so it stays open, and `disagreeingTypeArguments` says why. `typeArgumentBindings` answers the Generics
bound this way, which a `::` call pins before it matches its Arguments.

A phantom Type Argument, one no payload of the Choice names, is the one exception. `phantomMismatchOf` compares it
strictly once everything else binds, so `Pair<Integer, String>#Neither` is no `Pair<Item, Item>`. Which positions
are phantom is read off the Choice's declaration, which only the caller can reach; see "Phantom Type Arguments" in
`packages/compiler/src/enricher/DEVELOPMENT.md`.

### Specificity

`isStrictlyMoreSpecificTarget` is the one order over overlapping Namespaces, for Method dispatch and conformance
alike. A target wins where the other covers it as a pattern and not the other way round. So `List<Integer>` beats
`List<ItemType>`, and `List<List<ItemType>>` beats `List<ItemType>`. Everything else ties, including a pair the
cover fails both ways for, such as `List<ItemType>` against `List<Integer> | String`. `filterMostSpecificByTarget`
keeps the candidates nothing beats. A cyclic order would leave none, so it then hands back every candidate, and the
caller reports the ambiguity.

## Predicate conjuncts

A refinement's predicate is stored as conjuncts, each a leaf already resolved to the Method that reads the value.
`@::isZero()` and `@::is(0)` are one leaf, and `@::isNot(0)` is that leaf negated. Assignability between two
refinements is set inclusion over `predicateConjunctKey`, so no two questions may share a key. The key joins the
Namespace, the Method, the negation flag and the Arguments as JSON with `:` separators. No written name holds a
`:`, and a String Argument arrives quoted. The leaf's `spelling` is left out of the key, since it names the
question for a reader and does not decide it. `negatedPredicateConjunct` drops the spelling, since the contrary of
`@::hasCharacters()` is not called `hasCharacters`.

`impliedConjunctKeys` adds what a set of leaves proves beyond itself, by the law of an ordering. `Comparable`
promises that less than, equal to and greater than one bound exclude each other and cover everything. So a leaf excludes the other
two comparisons over its Argument, and two excluded comparisons leave the third. A receiver an `if` proved
`@::isGreaterThan(0)` of thus reaches `NonZeroInteger`. `isBetween` excludes less than its lower bound and greater
than its higher one, in either order. Only the same Argument is related, so the closure is what a set
carries on its own and can not grow with the Program.

The law is read only where the base's own Namespace answered the leaf. The covering `Number` counts too, where a
bound of the other numeric kind falls to it. A Program may declare `isLessThan` on a Namespace for `String` and mean something
else by it. `answersForBase` and `namespaceAnswersForBase` ask this, and the Enricher's `narrowedBy` applies the
same guard. `refinableBaseTag` names the base, walking through nested refinements and generic Aliases.

The answer is memoised against the conjuncts array, the object the fill writes into every copy of an Alias. So a
declared `NonEmptyList<Item>` and each instantiation share it. The base's tag is part of the key.

`boundArgument` reads a bound as an exact pair without dividing, the sign on the numerator, since bounds are only
compared. It repeats `predicateEval.ts`'s reader, because that module imports this one.

## Filling undecided slots

`resolveUnknownSlots` fills each `Unknown` slot of a name's stored Type that a written value answers, so
`variable items = []` becomes a `List<Integer>` once `items = [1, 2]` is written. Only `Unknown` slots change, and
a call that pins nothing gets the stored Type back as itself.

A slot takes the written Type without its refinements, at any depth. A slot holds many values over the life of
its name, such as a fold's accumulator, and a refinement proves something of one value. Pinning
`NonEmptyList<String>` into a Dictionary's values would refuse the fold's own next write of an empty List. A
refinement over the container itself is looked through the same way: after `variable items = []`,
`items = items::append("a")` pins `List<String>`. An author who wants a proof in the slot annotates the name.

`decidesAnUndecidedSlot` says whether a written Type decides a slot: anything but a blank, unless it holds an
`Error`. An `Error` was reported where it came from, so it neither pins a slot nor is refused by one. Both
`resolveUnknownSlots` and `matchTypes` ask it, so a write is never pinned by one and refused by the other.

A written Union is resolved member by member, and `agreedDecisions` merges the answers slot by slot. A fold's
branches answer `NonEmptyList<Integer> | List<Unknown>`: the branch that appends decides the item Type, and the
branch that hands the accumulator back says nothing. One branch with an answer decides a slot. Two branches that
answer differently leave it open, and the write is refused with the note that nothing decided it. Records merge
member by member, so a seed such as `{ evens = [], odds = [] }` can be decided one member per branch. The Union
case runs before the visiting guard, since each member is smaller than the Union it came from.

Stored Union arms are paired with written arms by shape, and only where exactly one written arm has that shape.
Two Dictionary slots are filled independently. A rebuilt Union drops its `name` and `alias`, since
`Optional<List<Unknown>>` is not what a Union with a decided List arm is called.

`typeContainsUnknown` names the shapes it looks into rather than walking every field. `Unknown` is also the
declared default of a bare `List`'s Type Parameter, and a reflective walk would call every bare `List`
undecided. It looks where a Type Argument can stand: List items, Dictionary slots, Record members, Union arms,
a Future's or Started's value, a refinement's base.

## Display spellings

`withoutRefinements` takes every proof off a Type, at the positions `typeContainsUnknown` looks into. A Type
holding no refinement comes back as itself, which is how callers tell a pin from a no-op. A rebuilt Record or
Union drops its display spelling: a `Standing` whose `NonZeroInteger` member erased declares something `Standing`
does not.

`withoutRecordNames` takes a Record's `name` and `alias` off a Type for anything that is not a reader. A Type
descriptor is data the runtime consults, and `Standing` says nothing about a value that its shape does not.
Emitted, the name would reach every Program that matches on an Alias and split the constant pool between two
spellings of one shape. A Union keeps its `name` and `alias`, which reach an emitted descriptor inertly. The walk
also strips Record names inside applied spellings' Type Arguments and inside Function and Overload signatures. The
embedding boundary prints both. `withoutRecordNamesInSignature` serves `printSignature`.
It keeps identity where nothing changed, and answers a back-edge unstripped. The Enricher refuses a Type that
names itself, so the guard only keeps the language server from hanging.

## Matching Types

`matchTypes(expected, actual, context, depth)` asks whether a value of `actual` may stand where `expected` is, binding
the Type Parameters `context` lets it bind. `matchesType` asks without a context. The rules run in a fixed order,
and the order carries meaning.

An `Error` matches anything in both directions. It only occurs after a Diagnostic, so one mistake does not
cascade.

### Refinements

A refinement on the actual side flows into anything its base flows into, so a `NonZeroInteger` is an Integer.
This unwrapping runs before Generic binding, so a Type Parameter at the outermost position binds the base. A
`loop(startingWith nonZero, step …)` whose step answers an ordinary Integer then works, where binding `State` to
`NonZeroInteger` off the seed would refuse it. The unwrapping is skipped in three cases:

- Nested, where an open Type Parameter binds the refinement as itself. Nobody inferred a refinement inside a Type,
  so `groups::firstItem()` on a `List<NonEmptyList<Integer>>` answers `Optional<NonEmptyList<Integer>>`.
  `MatchDepth` exists for this rule alone.
- Where the expected Type is a Union, which decomposes first, so `NonZeroInteger | String` meets its refinement
  member with the proof intact.
- Where the Type Parameter is bound to a refinement already, as when `groups::append(proven)` hands a
  `NonEmptyList<Integer>` to an `ItemType` bound to one.
- Where the refinement is a distinct Type, which is a Type of its own rather than a proof about its base. So
  `id(userId)` answers a `UserId`.

A refinement on the expected side needs evidence. Only a refinement over a matching base whose proven keys,
`impliedConjunctKeys` included, contain every expected conjunct satisfies it. A bound Type Parameter on the actual
side is compared through its binding instead. That is how a lambda Parameter typed from `ItemType`'s binding meets
`ItemType` again with the sides swapped. An unbound one gets nothing, since a refinement never binds a Type
Parameter from the actual side.

A distinct Type on the expected side asks for its identity as well (`carriesIdentityOf`). The actual side must be
that distinct Type, or one declared distinct from it, with Type Arguments that match both ways. That is what tells
`Id<User>` from `Id<Order>`. See "Distinct Types" in packages/compiler/src/enricher/DEVELOPMENT.md.

### Type Parameters

Two Generics of one name match when neither is open to binding. An open one must reach `matchGenericUse` and
record its binding, even against a same-named opaque Generic. `List`'s `firstItem` calls `item(at:)`, and both
spell their Parameter `ItemType`. An open Generic on either side binds through `matchGenericUse`, since compared
signatures flip sides. An opaque Generic as the expected Type accepts only itself. As the actual Type it falls
through, so an expected Union can accept it as a member.

An `Error` notes each unbound open Generic on the side it meets, as `ItemType` in `List<ItemType>`
(`noteGenericsMetByError`). Left unbound, such a Generic would reach what reads the binding, such as a Function
literal's Parameter or the call's answer, as a Type Parameter nothing decided. Each of those would then report
`uninferable-return-type` or `uninferable-type-parameter` about a mistake already reported.

A noted Generic binds the `Error` only where nothing else binds it. `settleErrorBindings` runs once a call's
Arguments are matched, and once a receiver has bound a Namespace's Generics. So in `pair(zz, 1)` the `1` decides
`T`, in either order, and a mistake about `T` after it is still reported. A callback whose Parameters read such a
Generic is matched after the Arguments still to come (`callbackWaitsOnError`). So in `apply(zz, (x) { … }, 1)` the
`1` decides `x`, and a mistake in the body is reported against it. A callback still matched before the Generic
binds is typed as if the `Error` had bound what it met (`bindingsWithErrorFallback`), without binding it.

`isOpenBindable` is the occurs check. A Generic stops being open once its binding mentions itself, directly as
`ItemType := ItemType` or through other bindings as `Key := List<Value>` beside `Value := List<Key>`, which
`bindingCyclesBackTo` follows. No finite Type satisfies such a binding, so the Parameter then behaves as the
opaque symbol it was pinned to. Renaming Generics fresh keeps most such collisions from arising, and this check
holds for any that remain. `mentionedGenericNames` memoises each binding's mentions, and nearly every binding
mentions none, so the check is cheap.

### Containers and slots

An `Unknown` as the whole expected Type accepts everything. No author can write `Unknown`, so it only stands there
as the Compiler's recovery, after a Diagnostic or with nothing to report.

An `Unknown` slot inside a container is different: it may be read as bottom, but not written without being
decided. A `List<Unknown>` refuses a List whose item Type decides the slot. Accepting it would leave the slot
open to the next write of another Type. The owner of the slot decides it first, by assignment, update or
seed. In the other direction, an empty List's `List<Unknown>` fits any List. A Dictionary applies both rules to
each slot separately, so `Dictionary<Unknown, Integer>` fits `Dictionary<String, Integer>` and not
`Dictionary<String, String>`. A bare `List` or `Dictionary` is written only as a Matcher, as `case List`, and an
annotation refuses it. Where the value holds no List to narrow to, the bare Matcher accepts every List. A Future and a Started are covariant in their slot, since nothing writes into one.

### Unions

An actual Union fits where each of its members is accepted by some expected member. A whole member is tried first,
so a binding Generic binds a nested Union in one piece. Only then is a nested member decomposed against the whole
expected Union, so the nested and the flattened spelling of one Union are interchangeable. Expected members that
would bind an unbound Generic are tried last, and each failed member's bindings are rolled back with
`markBindings` and `restoreBindings`. Without the rollback, a member that bound `T := String` before failing
would decide the members after it. A call would then compile or not by the order its Union was written in.

Against an expected Type that is no Union, an actual Union fits where every member fits it. So `Small | Even` fits
`Integer`, and a List of Records that differ only in a Case, `{ status: Status#Open } | { status: Status#Done }`,
fits a `List<Task>`. The rule is applied before any container rule, so a Union of Lists fits a List whose item
Type takes each member's items.

An Error matches every Type both ways, so `buildUnion` would let it subsume a member, or a member subsume it, by the
written order. A written Union with a member that did not resolve is built by `buildWrittenUnion` instead: the known
members as `buildUnion` makes them, and the Error beside them. A Match over `Integer | Colr` is then no
`match-on-non-union`. As the expected Type the hole accepts anything. As the actual Type the Union is its known
members (`withoutHoles`): `matchTypes` measures it so, and a call on it finds its Namespaces so. It fits where an
Integer is expected and not where a String is, and `value::add(1)` answers an Integer. A Type Parameter binds it
whole, so `id(value)` still holds the hole. The validator measures such an Argument by its known members too.

### Cases, Records and Functions

A Case matches only a Case of the same Choice identity and name, so two Modules' `choice Result` are two Types.
Once the tags agree, the payload members are compared, since `Step<Integer, …>#Done` and `Step<String, …>#Done`
share a tag. `typeArguments` are display only. One Case object matches itself at once, which is the whole cost for
a non-generic Choice. A pair already being compared is assumed to hold, the coinductive hypothesis, and
`activeCasePairs` tracks the pairs. A counterexample would differ at a finite member path, so the assumption is
sound. A Type that names itself is refused before the hoist, so this guard only makes matching terminate.

A Record matches by width: every expected member must be present at a matching Type. A Function, a
`SimpleMethod` and a `StaticMethod` are one kind of value here, compared by `signatureMatches`, in both
directions. A Method named rather than called already holds its receiver as its first Parameter, and an
unannotated `variable read = Reader.readsBase` is declared with that tag.

## Matching Arguments

`matchArguments` checks a call's Arguments against a parameter list: arity, labels, then Types. A labelless
Argument matches only a labelless Parameter. It stops at the first mismatch unless asked to collect all of them,
which the Validator does to report one Diagnostic per Argument. An Argument's Type is asked for lazily, after its
label matched, since enriching an Argument can report Diagnostics. A candidate merely probing must not enrich an
Argument that no label committed to.

With an inference context, a bindable Generic binds on its first occurrence and later ones are checked. Each
Overload candidate gets a fresh context. A Parameter that took its default binds nothing, so a Type Parameter only
it mentions stays unbound and is reported as `uninferable-type-parameter`.

A call of a single signature that did not match is matched once more, so its Function literals still read their
Parameter Types. `pairedByPlace` pairs them as a reader does: each Argument meets the Parameter of its label, or the
unlabelled one at its place among the unlabelled, whatever the count. A label no Parameter carries meets the
Parameter its place pairs it with where the count pairs, as `argument-label-mismatch` reads it, and otherwise the one
Parameter left unpaired. So `mixed(1, stepp (x) { … })` types its literal as `step` would, and so does
`two(by (x) { … }, stepp (x) { … })` against `(step f: …, by g: …)`. Where the count does not pair, the call still
answers its declared Type, and its Arguments are read as a refused call's. Where it pairs, the mismatch is the
validator's to report, so each Argument reports where it stands. That holds where a bound makes the call answer an
Error, since a call that selected nothing has no witness to pass. A literal with no Function at its place
reports nothing, and one with a Function there still reports a Parameter that Function lacks.
`twice((x) { <- x::add("s") }, 1, 2)` then reports `argument-count-mismatch` and the mistake in the body, and
nothing about the literal. A refused `::` call with one candidate reads its literals the same way
(`readLiteralsByPlace`).

### Argument order

An unannotated Function literal is typed from the Parameter it is passed to. Matched while that Parameter's
Generic is open, it echoes the Generic back. The Generic binds to a use of itself and turns away every later
Argument that names a real Type. `deferredArgumentOrder` therefore matches such a callback after the Arguments
that can name its Types. So `apply(transform (x) { <- x }, to 5)` resolves the callback against
`(_: Integer) -> Integer`, as it would with `to 5` written first.

A callback waits only on Generics in its Parameters. An omitted `-> Type` is read off the literal's body, so a
Generic in its return Type is one the callback binds. A prefixed Case construction with no Type Arguments,
marked `bindsNothing`, waits the same way. It reads its Choice's Type Arguments off its Parameter, which must be
decided first. Deferred Arguments keep their order among themselves. Mismatches are sorted back into written order.
Where every waiting Argument already comes last, as in every standard library Method, the order is null and costs
nothing.

### Partial Record Arguments

`argumentFits` accepts a Record Argument that writes only some members where the Parameter's default fills in
the rest. Every member written must be declared and fit, which `isPartialOf` checks. Every member the default does
not fill in must be written, which `missingRecordMembers` checks. Extra members fail `isPartialOf`, since the
Parameter does not declare them. The partial check reads the substituted Parameter Type, while assignability
reads the declared one, so a Generic binds off the Argument first.

Only an Argument written as a Record Literal may be partial, which `spellsItsMembers` marks. Record assignability
is width subtyping, so a value typed `{ host: String }` may carry a `retries` of any Type. The callee fills a
missing member with `options.retries ?? 3`, which would take that foreign value. A Literal's Type is its text, so
it carries no member its Type hides.

A Literal with a path key is measured by the Record the merge makes, from `mergedRecordType`, before
assignability. As written it is never assignable, and asking first would bind a Generic off a partial member.
This is asked only where the Parameter's default reaches into a member, since `mergedValue` enriches. `mergedValue`
hands the merge the Literal with each written member typed as it is admitted (`admittedMergeValue`), so a path key
writing `port = 8080` fills a `PositiveInteger` port. The partial check reads that Literal too, path key or none, so
`{ port = 8080 }` is a partial of a `{ port: PositiveInteger, host: String }`. A Case payload, a payload default and
a Parameter's default are measured as partials the same way.

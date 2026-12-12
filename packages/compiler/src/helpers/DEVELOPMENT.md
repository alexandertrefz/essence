# Developing the compiler's helpers

The helpers are the answers several stages must give alike. The compiler's own map is
[packages/compiler/DEVELOPMENT.md](../../DEVELOPMENT.md).

## Partial Record defaults

A Record Parameter's default may write only some of its Type's members. `recordDefaultMembers` answers which
members a call may leave out, and `recordDefaultNesting` answers which members a call may reach into with a path
key. The Resolver, the Simplifier and hover all ask them, so the Type, the emission and the hover text agree.

Both read what the default writes, not the default's Type. The Resolver builds the Parameter's Type before the
Enricher types the default, and every call is checked against that Type. A Record Literal says in its own text
which members it supplies, so it may supply some of them. Any other Expression is held to the Parameter's Type,
so it supplies all of them. The callee makes the same split: it reads a literal default member by member, and
any other default whole.

`recordDefaultNesting` lists a member only where the default writes it as a Record Literal. The callee rebuilds
such a member from the Argument and the default, so `server.port = 1` keeps the default's `host`, where a whole
`server = …` replaces it. A default written any other way can not be taken apart without evaluating it, so a
path key into it is refused as `path-key-without-default`.

Only the top level of a default may be partial. A nested literal that leaves out a member of its declared Type is
a `default-type-mismatch` already, so the nesting leaves it out.

Both take the two fields they read, `nodeType` and `members`, rather than a Node type. The parsed, typed and
simplified Record Literals all carry them. `recordDefaultMembers` sorts its list, so two structurally equal
signatures carry equal lists.

## Undeclared members

A Record Literal written where a Type is declared may name only the members that Type declares. The positions are
an Argument, a Case's payload, a Parameter's default, an annotated Constant or Variable, an assignment, a `<-`
against a declared return Type, and a table test's row. It holds for a whole Literal and for a partial one a
default completes, and at every level its Literals reach, through Records, Lists, Dictionaries, generic Cases and a
`define`'s arms.
`undeclaredMembers` lists what a Literal names beyond its Type. A value that is not a Literal is not walked, since
Record assignability is width subtyping, and a value passed along keeps whatever it holds. So `describe(labelled)`
compiles where `describe({ x = 1, y = 2, label = "start" })` does not.

A Type worked out from the value declares nothing, so it is measured by width alone. That is an unannotated
Constant and a `define` with no arrow. A `define` with an arrow carries `declared`.

A Function literal that omits its return Type answers to the shape the Parameter it is passed to declared, with
that signature's Type Parameters left open, not to the Type the call bound. So `apply((x) { <- { a = x, b = 1 } })`
is refused where `apply` declares `-> { a: T }`, whichever Argument bound `T` first. A bare `T`, as in
`reduce`'s `Result` or `map`'s `Other`, declares nothing and takes any member. Every reading of a literal records
the Parameter's declared return (`declaredReturn`), and the Function Definition carries it as `returnShape`.
`declaredReturnType` in the Validator reads it.

A Type that declares nothing takes any member. That is `{}`, a Type Parameter, and a Union holding anything but
Records. A Union of Records takes a member any of its Records declares. A written Union can collapse:
`{ kind: String } | { kind: String, radius: Integer }` builds the narrower Record alone, since it takes in the wider
one by width. `buildWrittenUnion` keeps every arm it took in as `writtenArms` on the survivor, so a Literal may
still name `radius`. The arms are flattened, so `Shape | { kind: String }` keeps `Shape`'s. `buildUnion` carries a
Record's arms to whichever Record its dedupe keeps, and `applyGenericBindings` substitutes them along, so
`Box<T>` still declares its wider arm's `value`. A mismatch's Labels name only what no arm declares.

A Case of a Choice with no Type Parameters is measured where it is constructed, by the Validator. A generic Case
is measured there too once its Type Arguments are applied, which an expected Type does. Only an unapplied one is
measured against the Case the enclosing position declares. The single-member shorthand wraps the value it was
handed at the value's own Position, and a path reads past that wrapper, so `#Value({ a = 1, b = 2 })` names `b`.

An Argument is read for the walk only where its Parameter's Type declares members (`declaresMembers`), since
reading it enriches. `argumentFits` refuses it, so the call reports `argument-type-mismatch`, or no Overload matches
and `argumentTypeRefusal` reports `no-matching-overload`. The Validator's `fitsExpectedType` refuses the declared
positions, and `updateRefusal` holds an update's right-hand side to the rule below the top level, where
`isPartialOf` already refuses an undeclared member. Each report reads `recordMismatchEvidence`, which walks into a
nested Literal that fits only by width, and `removalEvidence` adds the Help that removes the member. A misspelled
member gets its near miss instead. An update that writes nothing else gets no removal, since an empty update does
not parse.

## Erasing refinements

A checked refinement such as `NonZeroInteger` is the same value as its base at run time, and its predicate is
decided while compiling. `eraseRefinements` replaces every refinement in a Type or a simplified Program with its
base. The simplifier runs it over the Program it built, and the Enricher and the Validator call it on single
Types.

It walks every field reflectively, where `optimiser/walk.ts` names each Node kind. A pass that misses a kind
only misses an optimisation, but an erasure that misses a field lets a refinement reach the Rewriter. A
reflective walk also covers the fields of Node kinds, intrinsics and Type shapes added later. `typeWalkFinds` in
`types/walks.ts` reads a Type the same way. The Rewriter checks each Type descriptor with
`typeContainsRefinement` and throws an internal error rather than emit a refinement.

Nothing is mutated. A value that holds no refinement comes back as itself. A Program that refines nothing costs
a traversal and no allocation, and caches keyed by identity keep their entries.

The work runs in two passes so that a cyclic graph erases whole. A rebuild that learns what changed while it
recurses would answer a back-edge before it knows. So `refinementBearing` first finds every object a refinement
can be reached from, where a cycle is only an edge to an object already visited. `rebuild` then copies those
objects alone. It registers each copy before filling it in, so a back-edge lands on the copy, and the erased
graph has the original's shape. The Enricher refuses a Type declaration that names itself as
`recursive-type-declaration`, so the cycle case is defence.

A rebuilt Record drops its `name` and `alias`. It is rebuilt only because a member erased, so it is not the
Alias it was written as. A Diagnostic must not call it that. `withoutRefinements` in `types/walks.ts`
does the same. A Union keeps both: a Type descriptor is emitted field by field, so dropping them would change
the emitted bytes. A Record's spelling never reaches emission, since the Rewriter takes it off with
`withoutRecordNames`. A Case's `name` stays as well, since it says which Case a value is.

## Structural conformances

Some `Equatable` and `Printable` conformances are structural: the runtime's generic walk already answers what their
Methods answer. The lists in `conformance.ts` say which, and two readers depend on them agreeing.

- The Enricher asks `conformanceIsStructural` of each declared member of a Record or a Case payload. It routes a
  member through the member's witness only where the answer is no. An unrouted member is compared by `anyIs`.
- The Rewriter brands a witness `structural` where its Namespace is on a list. A Dictionary trusts its canonical
  key encoding only for a branded witness, and otherwise scans its keys through the witness.

`anyIs` is the comparison the key encoding stands in for, so a member left unrouted and a key encoded are the same
claim. A composite that routes a member carries a condition whose witness is not structural, so it is not branded
either.

### Equality

`structurallyEquatableNamespaces` lists the standard library Namespaces whose `is` asks only what a value is. A
String is its characters, an Integer its number, a Rational its reduced pair, and `Number` covers the numeric kinds.
A Record is its members compared through `anyIs`. `Choice_Equatable` is the name the Enricher gives the equality
it derives for a Choice, which compares the tag and then the payload.

A refinement such as `NonEmptyString` declares no `is` of its own, so its conformance resolves to the base
Namespace's. A Namespace a Program writes arrives under its own name and is not branded. So under
`namespace Loose for NonEmptyString is Equatable`, a Dictionary scans its keys through `Loose`.

A list names a library Namespace, and a name alone does not say whose Namespace answered. The top level refuses a
second declaration of a library Namespace's name, but a body or a `tests` block may declare `namespace String for
String is Equatable` and write its own `is`. Both readers leave such a Namespace off the lists. The Enricher asks
where the name is bound (`boundBelowTop`, through `structuralIn`), and the Rewriter keeps the Namespaces each body
declared (`isShadowingUserNamespace`). A member that reaches one is routed, and its witness is not branded.

`conditionallyStructuralNamespaces` lists the Namespaces whose `is` is structural exactly when what they hold is.
`List::is` compares items through the item's witness. `Optional` and `Result` write the derived equality in the
standard library: the tag, then the payload through its Type Argument's witness. The derived equality of a
generic Choice, or of one whose payload routes a member, is conditional too.

`Dictionary` is on neither list. Its `is` is structural under the same conditions, but the runtime encoder declines
Dictionary keys, since encoding one would make `Dictionary.ts` and `keyEncoding.ts` a cycle.

A conditional brand is settled where the condition witnesses are. The runtime's `boundConformance` brands the
witness it builds only where every condition's witness is branded. A generic Function's `List<T>` witness is
built from a `T` witness the caller hands in, so nothing earlier can know. For the same reason a `parameter`
source is never structural: routing is right whatever the caller hands in.

### Printing

`structurallyPrintableNamespaces` is a separate list. A Namespace is on it when the walk renders a value of its
Type as its own `toString` answers. `Algebraic` and `Transcendental` are on it but not on the equality list. The
walk calls their `toString`. Their `is` is written in Essence, over a comparison the key encoding can not stand in
for.

A String is on the list although `"x"::toString()` is `x` and the walk writes `"x"`. Inside a composite the
quoted form is what a reader expects, as in `["a"]` and `{ name = "a" }`. A Choice is off it: its derived printing
answers `Open` where `Terminal.inspect` writes `Door#Open`. `Optional` and `Result` are off it for the same reason.

`conditionallyStructuralPrintableNamespaces` holds `List` and `Dictionary`. They render their items or entries, so
they are structural exactly when what they hold is.

## Undecided slots

An empty `[]` or `[=]` leaves a slot `Unknown`: a List's item Type, or a Dictionary's key or value Type. No
Program can spell `Unknown`, so a mismatch that names `List<Unknown>` names nothing a reader can act on.
`undecidedSlotEvidence` adds a note saying the slot is a blank, and a Help with the annotation that would decide
it. `undecidedSlotAnnotation` gives the same annotation to a report about a Declaration, spelled with the keyword
the Declaration was written with.

`refusedSlotIn` finds the blank the sentence is about, walking the expected Type and the refused value's Type
together:

- Where both have the same shape, a slot answers only where the expected side is a blank and the written side
  decides it. `decidesAnUndecidedSlot` asks that by the rule `matchTypes` refused with. A Record is walked over
  the members both sides have, since an update says nothing about a member it does not name.
- Where the shapes differ, the value stood opposite the expected Type whole, as `items = "a"` does against
  `List<Unknown>`. The blank is then looked for in the expected Type alone, unless the value is itself a blank.
- A Union's arms pair with nothing, since the value was refused by all of them at once, so each arm is searched
  alone.
- A refinement decides nothing its base has not, so the walk looks through it. It looks through a `Future` or a
  `Started` the same way, since a blank inside one comes from an empty Literal it was built around.

A null written Type asks the one-sided question outright. A capture is refused because the body around it can
not be checked again, so nothing stands opposite its blank.

`spelledWithDecidedSlots` fills each blank to spell the annotation at the depth the blank sits, so
`List<List<Unknown>>` reads back as `List<List<Integer>>`. A blank opposite a written Type that decides it takes
that Type, so the Help repeats what the reader wrote. Elsewhere an example stands in: `Integer`, or `String` for
a Dictionary key. Then the Help says "for instance", so a made-up Type is not read as the answer. A refinement
is filled in its Type Arguments as well as its base, since `describeType` prints a refinement from its
Arguments.

## Record mismatches

Two Record shapes printed on two lines leave the reader to diff them by eye. `recordMismatchEvidence` compares the
members instead, and the report carries the disagreements:

- A Label on each of the first `labelledMembers` disagreeing members that has a written Position. The first of
  them leads, and the Diagnostic takes its Position, so an editor underlines the member rather than the Literal.
- A note for each of the next `notedMembers`, then a count for the rest. A long list is usually one mistake that
  the first members already show.
- The members nobody wrote, once, as `missingClause` words them. Where nothing else points into the Literal, that
  clause becomes the leading Label on the Literal itself, and no note repeats it.
- A Help and the data for a Quick Fix only where exactly one member is misspelled, since two misspellings are two
  edits.
- Where the position takes only declared members, a Help that removes the undeclared ones, named in one sentence.
  The data for its Quick Fix comes only with exactly one of them, and only where no misspelling claims the data.

Members are listed in written order. A member the Record does not declare is measured with `closestMatch` against
the declared members the value has not written. A member already written is not what an unknown one was meant to
be, and suggesting it would turn the fix into a `duplicate-member`. A member a misspelling accounts for is not
listed as missing either.

Where a member is a Record on both sides and the value wrote a Literal there, `nestedDifferences` walks into it.
So `team.code` is named at the depth it is wrong. The walk goes only as far as the Literals do. A member whose
nested Literal differs in nothing its members explain is named at its own level. The members a nested Literal
leaves out are named by their path, as in `'team.code' is missing`, and placed as the top level places them: a
Label on the nested Literal where nothing inside it has one, and a note otherwise.

Where the position holds a Union of Records, the value is compared against the closest arm. That is the arm
with the fewest differences, or the first one on a tie. A note then names the arm, so the list of differences reads as the
differences from that one shape.

The evidence is empty for a mismatch that is not between two Records, so a site can spread it without asking. A
partial position, such as an update or a payload default, leaves no member missing. Nor does a member a default
fills in, by the rule `missingRecordMembers` applies to an Argument.

## Deciding a written value

A refinement usually needs a branch in front of it, something that asked its question. A value written down needs
nobody to ask: `constant d: NonZeroInteger = 3` is a `NonZeroInteger` because 3 is not zero. `predicateEval.ts`
decides such predicates while compiling, for a declared Constant, an Argument, a returned value, a Property, a Case
payload and a Record update. It reports nothing. A value it does not admit gets the ordinary mismatch where it
stands, and `describePredicate` names the question it left unanswered. A value whose Type the base does not take is
refused before any question, so `fitsRefinementBase` has the mismatch name the base instead and offer no check. Only
an Argument's callee's own `infer` Type Parameters bind while the base is matched. An enclosing Declaration's `Item`
is fixed, so a `List<String>` is no `List<Item>`.

Only a written Literal is admitted. Deciding anything else would need an interpreter and a second implementation
of every native. A scalar conjunct is answered by `evaluatePrimitive` (see "Primitives on literals" below), asked
with the Namespace that answered, the Method, the value and the conjunct's bounds. A List or Dictionary conjunct is
`isEmpty` alone, read off the written items. A conjunct nothing answers is not admitted, and the value then needs a
branch, as any other value does.

The Namespace can be trusted because a Program can not redeclare a standard library Namespace: `namespace Integer for
Integer` is refused as a duplicate name. So an `Integer::isNot` conjunct is the standard library's `isNot`. The key
names no Overload, so a primitive reads every Argument kind its Overloads take. One that can not read the
Arguments it is given refuses, and the conjunct stays undecided.

Only primitives are asked about, since a conjunct is stored resolved: `isGreaterThanOrEqualTo` arrives as a negated
`isLessThan`. Which Methods resolve to which is read off the standard library's bodies. The census in
`stdlibLoader.spec.ts` lists the primitives, so a body rewritten to stop forwarding shows up there.

### Primitives on literals

`literalPrimitives.ts` carries out the standard library's primitives on literals: Integer and Rational arithmetic,
`negate`, `absolute`, the comparisons, `isEven`, `isWholeNumber`, `isBetween`, String equality, `isEmpty`,
`isOneCharacter`, concatenation, and `toString` for the four scalars. Refinement admission and `fold-constants`
both ask it, so the two can not disagree. Each decides only which questions it asks. `evaluatePrimitive` answers
null for anything else.

A Rational holds the parts `Rational.createRational` stores, not its lowest terms, since a fold must reproduce
what an operation stores. Arithmetic goes through the bigint-rational functions the natives call. Comparisons read
an Integer as `n/1`, as the standard library compares the two kinds by value. The lookup tables are Maps, so a
Method named `toString` meets no inherited entry. `primitiveEvaluation.spec.ts` runs a sample of every answer
unoptimised and checks that the runtime prints the same.

### Containers

`admittedTypeOf` asks a written List item by item. The List predicates read only the count, so `[[1], [2, 3]]` is
a `List<NonEmptyList<Integer>>` for the reason `[1]` is a `NonEmptyList<Integer>`. It answers a List of what the
items decided, so an item Type that still binds Type Parameters gets the instantiation the values made. An item
that decides nothing must fit as it stands. At an Argument it may decide the call's Type Parameters by its own
Type, so a `NonEmptyList<Integer>` Constant beside `[9]` fits `List<NonEmptyList<Item>>`. A written Dictionary
is asked the same way, key and value per entry.
An empty Literal decides nothing, and needs to decide nothing, since its `Unknown` slots fit every container.

A written Record is asked member by member, so `{ count = 3 }` is a `{ count: NonZeroInteger }` for the reason `3`
is a `NonZeroInteger`. A member the expected Record does not declare keeps its own Type, and the whole must still
fit as it stands. A level a path key built is a partial, which only the merge with its default can measure. So such
a Literal is asked as its merge reads it instead: `admittedMergeValue` types each written member as it is admitted,
at whatever level, before `mergedRecordType` builds the merge. A Case payload is a written Record too: the validator
asks it against the Case's members, and `wrapSingleMemberShorthand` reads an admitted Record as the payload rather
than wrapping it. So is what an update writes, asked member by member against the updated Record
(`admittedPartialType`) and then measured as a partial, so `{ counted with count = 3 }` keeps a `NonZeroInteger`
count.

Each part is asked as the validator measures a value (`measuredValue`): a Function refused as a value in it is a
hole, reported where it is written. So `[[Integer.add]]` still has an item, and `{ rule = Integer.add, count = 3 }`
still proves its `count`. `unadmittedWrittenItem` asks the parts the same way, so it names the part that proves
nothing rather than the one holding the hole.

`refinementInside` gates all of this. It looks down List items, Dictionary slots and Record members. It never looks
into a Case, since a payload is asked where it is constructed.

`admissionOfWrittenValue` asks many refinements of one value, for a Method receiver. A receiver is typed bottom-up
and has no expected Type, so it asks every refinement in scope. It checks the refinement's base as well as the
conjuncts: `["a"]::hasItems()` is true, but says nothing about the `List<Integer>` a refinement may demand.

### Generic refinements

A Parameter written `NonEmptyList<Item>` in a signature that infers `Item` is no Type until something decides
`Item`. Its base `List<Item>` matches no written List, so `refinementDecidedBy` asks the refinement the value
decides instead. It unifies the base against the value's Type in a Map of its own and substitutes the bindings.
`["a"]` decides `Item` as `String` and is asked about a `List<String>`.

Every Parameter the base names must be decided. An empty List's `List<Unknown>` fits `List<Item>` without saying
what `Item` is. A refinement over an undecided base would hand the call a Type nobody wrote. A Parameter the
base does not name stays open, and the call reports it as for an unrefined signature.

The answer is what the value is asked about, not the Type it may answer with. `matchTypes` then matches the
instantiation against the Parameter as declared. It binds an `infer` Parameter through the base and refuses an
opaque one, so a written value proves nothing about the enclosing Declaration's own Parameter.

Only an Argument binds the Type Parameters its Type names, so only an Argument asks `admittedTypeOf` with
`binds` set. Everywhere else, such as a declared Constant or a Parameter's default, `fitsWritten` asks the
refinement as written. Its Type Parameters are the enclosing Declaration's, fixed, so nothing is decided. Inside
`countOf<infer Item>`, `["a"]` is then asked about a `List<Item>`, which it is not, and `[first]` with
`first: Item` is admitted. `Both<Item, String> = ["a"]` is admitted too, since its base `List<Item | String>`
takes a String without saying what `Item` is.

`unadmittedWrittenItem` names the part a Diagnostic points at. It asks each part as an Argument's admission
does: admitted with `binds` set, or fitting as it stands with the call's Type Parameters bindable. So it passes
over a part an inferred `Item` could take, such as a `NonEmptyList<Integer>` Constant, and names the `[]`.

### The literal table

`literalValueOf` reads a written value as the scalars the runtime holds. An Integer is a bigint. A Rational is a
pair of bigints in lowest terms with the sign on the numerator, as the runtime keeps one. So `1/2` and `2/4` read
as one value.

A List is admitted by its length. A List Literal is a bracketed list of Expressions with no spread, so its length
never depends on what its items are. An item the evaluator can not read stands as `Opaque`, and the List around it
counts the same. A predicate that reads an item answers null for an opaque one and refuses. Only an item is ever
opaque: a whole value the evaluator can not read is no Literal, and nothing is decided about it.

A Dictionary's entries are read as items the same way. `whole` tells a Literal from an update. An update names the
entries it sets over a base the evaluator can not see, so its entries are a lower bound. `isEmpty` answers false
for an update that writes an entry, and nothing for one that writes none.

A conjunct names the Namespace whose conformance answered. An Integer receiver's `isLessThan` is Integer's own
entry, and its `isBetween` is the one `Orderable` provides, and both are keyed `Integer::…`. Negated forms such as
`isNot` and `isGreaterThanOrEqualTo` have no rows, since a conjunct arrives resolved with its flag turned over.
`isBetween` includes both bounds and reads them in either order, as the standard library's body does. With a bound
that is no Integer, an Integer receiver's `isBetween` is `Number`'s instead.

The standard library compares an Integer and a Rational by value, so the Integer, Rational and `Number` rows are one
table. Each reads an Integer value or bound as `n/1`, so `@::isLessThan(5/2)` on an Integer is decided exactly.

String equality compares NFC forms, as the runtime's `is` does, so a composed and a decomposed accent are one
String. An `isNot` over the raw code units would prove something false. `isEmpty` reads the code units, since a
String has no grapheme clusters exactly when it has no code units. `isOneCharacter` must count clusters, so it
segments the NFC form with `Intl.Segmenter`, as `clustersIn` does in the runtime.

`describePredicate` spells a refinement's conjuncts back for a Diagnostic, joined as a chain. A conjunct stores
the name and labels it was written with, so a reader is told `@::isBetween(0, and 9)` as written, not the Method
it resolves to. A conjunct nobody wrote, such as a complement, carries no spelling and prints as its resolved
Method with `::negate()` where negated.

## What a node holds

The visitor reaches a node's children. Some walkers also read what a typed node holds besides nodes, such as a
call's Conformances or the branches of a Union dispatch. `forEachHeldRecord` hands them each such object, with
the field and the object holding it. It reads every field reflectively, so it covers fields added later.

It stops at a node, which the visitor reaches, and at a Type. A Type shares objects, so followed reference by
reference the walk multiplies with nesting. A walker that needs something inside a Type reads it by name. The
unused-import walk reads the `providedBy` of the Namespace a call resolved to.

A dispatch branch holds a typed copy of each Function literal Argument it types anew, in `contextualArguments`.
The visitor skips the branches, so a walker that reads what those bodies call walks the copies itself.

## Articles

`withArticle` picks "a" or "an" by how the first word of a Type's spelling sounds, not by its first letter. A
spelling that opens on a capital with no lowercase letter right after it, such as `XMLNode`, `URL` or a Type
Parameter `T`, is read letter by letter. It takes "an" where that letter's name opens on a vowel sound: A, E, F, H, I, L,
M, N, O, R, S and X. So the reports say "an XMLNode", "an S" and "a URL".

Any other spelling is read as a word, its first word ending at the next capital. A vowel letter takes "an" and
a consonant takes "a", with three exceptions:

- A U that sounds as "you" takes "a": `Uni…`, and a U before one consonant and a vowel, as in `User`, `Usage`
  and `Utility`. `Un` before anything but `i` is the negating prefix, so `Unknown` and `Unused` take "an".
- `Eu…`, and a first word that is `One` or `Once`, open on a consonant sound, so they take "a".
- A silent h takes "an": `Hour…`, `Honest…`, `Honor…`, `Honour…` and `Heir…`.

The rule covers what Type names realistically open with, and stays a rule rather than a word list. A word it
misreads, such as `Unary`, costs a clumsy article and nothing else. A spelling that opens on no letter at all,
such as a Record shape `{ … }` or a Function signature, takes "a".

## One Type printer

`spellType` is the only function that prints a Type. Its `diagnostic` form names a Type as a reader wrote it, and
`describeType` is that form with every name as declared. Its `editor` form, which `printType` asks for, prints what
an edit can write back and what a hover shows. It prints a Function as its signature, an Overload set as its first
signature and a count, and a Namespace by its bare name. Arguments that are all Type Parameters are left off an
applied Choice or refinement, since they only echo the header. A Parameter with a default carries no `?`. Every
signature, the editor's and Signature Help's, is printed by `describeSignature`. `describeArity` is the call
Diagnostics' "takes 1 or 2 Arguments" note.

## Spelling a name for the reader

`describeType` names a Type as its declaring file does, which is right for a label that says what a value is. A
Help that asks the reader to write a Type must spell it as the reading file does: an import may bind `Box` as
`Carton`, and `Box` then means nothing there. `spellType`, `spellMatcher`, `spellChoiceName`, `namespaceHead` and
`caseCandidatePrefixes` take a `Spelling` for that. It maps a declared name and the Type carrying it to the name the
reader binds it under, or to null where the reader binds none.

`bindsDeclaration` decides whether a binding names a declaration. A Choice is told by the identity its Cases carry,
since two Modules may each declare a `Box`. Any other Type is told by its declared name. Under another name only a
declaration counts (`isDeclaration`). `type Pair = Box<Integer>` names one application, and neither `Pair<…>` nor
`Pair#Full` can be written. A Generic Alias such as `type Flipped<A, B> = Pair<B, A>` is one too, since its Type
Parameters are in an order of its own. An import keeps the declared name on the Alias it binds, so `Box as Carton`
still counts.

`ambiguous-case` reaches one step further for a Choice no name binds. It writes the Choice through a Generic Alias
of one of its applications, matching the Alias against the application each candidate is to bind the Alias's own
Type Parameters (`aliasWriting`). `type Boxes<A> = Box<List<A>>` writes `Box<List<Integer>>` as `Boxes<Integer>`,
and `type Flip<A, B> = Pair<B, A>` writes `Pair<String, Integer>` as `Flip<Integer, String>`. A construction writes
the Alias's Type Arguments, or `Boxes<…>#Full` where the candidate leaves them open, since the Alias decides none of
them. A Matcher writes `Boxes#Full`, as for any Choice.

There are two Spellings. The enricher's (`spellingIn` in `enricher/spelling.ts`) reads the Scope, so a nested
declaration counts. After enrichment no Scope is left, so `programSpelling` reads the typed Program's import entries
and top-level Choices. The validator and the language server's Match scaffold use it. Only a Choice carries the
identity of its Module, so any other name the Program declares itself is its own, and one it imports under another
name is spelled by that name. A Choice of another Module that no entry binds has no name there. Its Case is written
bare, as `#Full`, which resolves against the matched value, unless another member of the Union has a Case of that
name. Then no Matcher can be written, `spellMatcher` answers null, and the Help leaves the Case to a `case _`.
`spellMatcher` writes a refinement by its base, since a refinement is no Matcher.

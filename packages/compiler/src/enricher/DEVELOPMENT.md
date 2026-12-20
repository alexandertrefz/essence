# Developing the enricher

The enricher turns parser Nodes into typed Nodes. Where it sits in the pipeline, and the ambient state it keeps, is
in `packages/compiler/DEVELOPMENT.md`. This page holds the reasoning behind the code in this directory. Paths are
relative to `packages/compiler/src/enricher` unless they name another directory.

`enrichers.ts` enriches Nodes, and `resolvers.ts` resolves written Types and looks names up. Typing an Invocation,
a contextual Function literal, a Case value, Property values or an Alias predicate enriches Expressions, so that
code belongs to the enricher, in a module per concern beside `enrichers.ts`:

- `invocations.ts` types Method and Function calls, their Arguments and contextual Function literals.
  `invocationRefusals.ts` words what a call that matched nothing is told.
- `caseValues.ts` resolves Case references, payloads and the Matchers of a `match`.
- `typeDeclarations.ts` resolves Type Alias and Namespace declarations and their conformance clauses.
- `flowNarrowing.ts` narrows a binding by what a condition proves, and `predicateAliases.ts` reads an Alias
  predicate into the conjuncts it asks.
- `returnInference.ts` infers a Function literal's return Type from its body.
- `assertions.ts` enriches `expect` and `require`. `testTables.ts` checks a table test's rows, and
  `propertyTests.ts` derives the generators a property test draws from.

These modules and `enrichers.ts` call each other, since an Expression holds calls and a call holds Expressions. The
enricher imports the resolver, never the other way round.

Conformance sits on the resolver's side, beside `resolvers.ts`. `conformanceSolving.ts` answers whether a Type
conforms to a Protocol and with which witness, `conformanceChecks.ts` checks the conformances a Namespace declares
and words their refusals, and `derivedConformances.ts` builds the Equatable, Printable and Enumerable Namespaces a
Choice or Record derives. Two more modules there word what a written name or comment gets wrong:
`unknownNames.ts` explains an undeclared name that looks like another language's word or a bare Case, and
`parameterDocumentation.ts` checks the `@param` lines of a documentation comment.

## Case construction

A Case construction such as `Box#Full(1)` resolves its Case before it reads its payload, in `enrichCaseValue`. The
position decides the Case's Type Arguments, and the payload is read under the members that instantiation gives it.
So `Box<Box<Integer>>#Full(Box#Full(1))` hands the inner construction the position `Box<Integer>`, and the inner
one reads its Type Arguments from there.

A position may offer several instantiations of one Case, as `Box<Integer> | Box<String>` does.
`decideCaseFromExpectedType` then reads the payload once per candidate and takes the first it fits. The payload
chooses among the instantiations the context decided; it never decides a Type Argument by itself. A written payload
fits where it proves a refinement (`payloadFitsCase`), so `Box#Full(3)` fits `Box<PositiveInteger>`, at a
Parameter as anywhere else.

`makePayloadReadings` keeps each reading under the candidate Case it was read for, together with the Diagnostics it
raised. The chosen candidate is the same object as its key, so the commit reuses the winning reading instead of
reading the subtree again. Reading afresh would multiply the work at every nesting level. The Diagnostics wait for
the commit, because the selection must stay silent about the candidates it rejects.

A construction passed as an Argument is read by every probe of its call and once more when the call commits. The
call's typer hands each of those one set of readings (`payloadOf`), so a payload read under one candidate Case is
read once. A probe reading under modes of its own, as the probe that widens no Integer does, gets a set of its own
(`readsLike`). A question asked of the construction before the commit, as a refusal report asks, reads a
set of its own and keeps nothing. Each reading of a payload reads the bodies of the literals in it, which hold the next
level of nesting, so a fresh set per probe doubled the reads at every level.

A one-member Case accepts its payload Record or the member's value directly. `expectedPayloadType` offers both
readings, and `wrapSingleMemberShorthand` wraps a value that does not fit the Record into it, so `#Done(5)` and
`#Done({ value = 5 })` reach the instantiation identically. A Record that fits wins the ambiguity. The fit check
binds the Choice's own Type Parameters under fresh names, so a Record that fits once they bind reads as the Record.
A Function refused as a value is a hole in a Record, so `#Has({ rule = Integer.add })` reads as the Record too.
So does a Record whose written members prove a refinement, as `{ count = 3 }` proves a `NonZeroInteger` member.
A Case that defaults its payload also accepts a Record Literal that is a partial of its Record, as in
`#Post({ url = "/x" })`.

### Private Cases

A bare Case resolves from its position, so without a check any Module holding a Function that takes a Choice
could build that Choice's Cases, private or not. `refusePrivateCase` refuses a bare Case, built or matched, whose
Choice another Module declares and shares by no export: neither the Choice nor an Alias applying it
(`choiceCasesShared`). A prefixed Case needs no check, because it names the Choice and a private Choice has no name
outside its Module. The refusal keeps the Case resolved, so the call or Match around it still types and the report
is its only one. Overload probes then read it once per candidate, like any other payload.

A Choice whose every export is `opaque` keeps its Cases the same way, prefixed ones included. See "Opaque exports"
in packages/compiler/src/modules/DEVELOPMENT.md.

### Resolving a Case

A Choice's Type Parameters are applied, never inferred. `resolveCaseValueType` resolves a construction in this
order.

A bare `#Case` first looks in the expected Type of its position, as a Matcher looks in its subject
(`resolveCaseInExpectedType`). Two arms there declaring the name is `ambiguous-case`. Where two arms apply one
Choice, its Helps name each with its Type Arguments, as `Box<Integer>#Full`, since the arms differ only there and a
construction can write them. Any other arm is named by its Choice alone. Where every arm applies one Choice, the
report speaks of applications rather than Choices, since one Choice declares the Case once. A Case Matcher writes
no Type Arguments and covers every application of its Case, so a Matcher's Helps name each Choice once. Where the
position decides nothing, the scan of every Case in scope decides (`resolveBareCaseReference`). An Alias of an
application holds the Choice's Cases applied, and the scan takes the Case the Choice declares over them
(`findCaseTypesInScope`). With only the Alias in scope, its applied Case still counts, so a bare `#Full` is ambiguous
beside another Choice's `#Full`. Where it stands alone, the Case the Choice declares is read off the Choice's own
Module (`declaredCaseOf`), so `#Full(1)` is instantiated from its payload as it is where the Choice is in scope. The
Choice is no name there, so the Helps of an undecided one write the Alias and its own Type Parameters
(`reportUndecidedBareCase`). Two Choices declaring the name are ambiguous again, unless the position was itself
refused. A unit Case of a generic Choice has no payload to decide anything, so a bare `#Bare` that nothing decides
reports `undecided-type-arguments`, as `Holder#Bare` does.

A prefixed `Holder#Case` is decided by the Type Arguments it writes, then by its position
(`resolvePrefixedCaseValueType`). Its payload only chooses among the instantiations the position offers, and the
validator checks it. So `Holder#Full({ value = 1 })` where nothing expects a Holder is undecided too. A Choice
without Type Parameters has nothing to decide.

The prefix may be a generic Alias of an application, as `Crate` is in `type Crate<V> = Box<V>`. Its Cases mention
the Alias's own Type Parameters, and those are decided as a Choice's are (`aliasTypeParameters`): by the Type
Arguments written, then by the position, and otherwise `undecided-type-arguments` spells the Alias. The position
offers only the instantiations the Alias can write (`offeredCases`), so `Boxes#Full`, under `type Boxes<A> =
Box<List<A>>`, takes no `Box<Integer>`. Where the position offers the Case only in such applications, the
construction can not fit it whatever its Type Arguments. So the payload decides them (`payloadCase`), and the position
refuses the Case it writes as it refuses `Boxes<Integer>#Full([1])`. A position whose Type mentions a Type Parameter
might take that Case, so there the construction stays undecided.

A refused position leaves a construction undecided without a report, bare or prefixed. The position's own mistake
is the one reported, as an annotation that did not resolve. A prefixed construction there takes each Type Parameter
its prefix leaves open as a blank, a generic Alias's included (`caseWithBlanks`). So its payload is still asked for
every member its Case declares. An Argument of a call that resolved to nothing stands in a refused position too
(`refusedPosition`), so `sumBy(#Value(1))` reports only `sumBy`. A Case no Choice declares is still `unknown-case`.

`reportUndecidedTypeArguments` in `undecidedCases.ts` is the one report for every undecided construction, spelled
the way the source wrote it. Its notes name the Choice's own Type Parameters. Those names are not in scope at the
construction, so the Helps spell an application instead. Each Argument the payload decided is written out, with `…`
for the rest. The Help to annotate the Declaration stands only where one takes the construction as its value, or as
an arm of the `define` it is declared with (`markDeclaredValue`). An annotation anywhere else does not reach it.

A bare Case that fails to resolve as an Argument is probed once per candidate, and the probes keep nothing. The
call's typer keeps, per Argument, every Type a candidate offered it (`OfferedChoices`, shared through
`CaseArgument`). So `unknown-case` names the Choices the position accepts and their Cases, even where the call is
refused. Any other construction offers its own expected Type alone. Without a position the report names the Choices
that declare the near miss.

### Instantiating a generic Case from its payload

A bare or prefixed Case without Type Arguments resolves to the declared Case, whose members still mention the
Choice's Type Parameters. `instantiateCaseFromPayload` binds them from the payload and substitutes them with
`applyGenericBindings`, which stamps `typeArguments` and drops `choiceGenerics`. A Case that carries no
`choiceGenerics` is already instantiated and comes back unchanged.

The match runs under freshened names from `createFreshenedChoiceInference`. Generic identity is by name, and the
payload is a caller-side Type that may mention a Type Parameter spelled like one of the Choice's. Without fresh
names the payload would bind the Parameter it is written in terms of.

A Type Parameter the payload did not bind stays under its fresh name. No source Type Parameter can be spelled that
way. So the fresh name tells an undecided Type Argument from an enclosing Function's own Type Parameter, which is a
decision. `reportUndecidedPayloadTypeArguments` refuses such a construction: `#Stopped({ value = "x" })` on a
`Progress<State, Result>` decides `Result` and leaves `State` open. It only asks when a payload stands for the Case
(`payloadStandsForCase`). A missing payload or one of the wrong Type is the validator's to report, and an Error
payload binds nothing. It never asks while `inferReturnTypeFromBody` runs, because that pass reads `<- #Done(item)`
with no expected Type on purpose. The construction is read again under the position the finished call decided, and
that reading refuses.

Only the Type Parameters the payload bound are checked against the Choice's bounds. `Bare` of a
`Holder<Item is Equatable>` binds no `Item`, and its bound is checked wherever something decides it.

### Written Type Arguments at a construction

Type Arguments written at a construction, as in `Holder<Integer>#Full(1)`, win over the position. When they
disagree with it, the assignment or the Argument reports the mismatch like any value that does not fit. That fails
for a Case whose members mention no Type Parameter of its Choice. `matchesType` reads `Box<String>#Tag` and
`Box<Integer>#Tag` as one Type, since Type Arguments are only display spelling there.

`reportUncarriedTypeArgumentDisagreement` compares the written Arguments with the position's directly. It reports
only where the value's own Type matches the position, where no other report can see the disagreement. Agreement is
assignability, so `Box<Integer>#Empty` stands under a `Box<Integer | String>`. An offered instantiation that keeps
no Type Arguments, or that mentions a Type Parameter the call has not solved, is skipped.
`id(Box<Integer>#Empty, 1)` leaves `T` to its other Argument.

Some constructions can bind no Type Parameter of the call they are an Argument to (`bindsNoTypeParameter`). They
are the prefixed ones without Type Arguments, and the bare ones without a payload. Each reads its Choice's Type
Arguments off the Parameter, so it is matched after the Arguments that can decide them. A bare Case with a payload
asks the position first and falls back on its payload, which still binds.

### Case payload defaults

A Case may default its payload, as in `Typed { text: String, repeats: Integer } = { repeats = 1 }`. A Parameter's
default is evaluated in the callee, but a payload default is spliced into every construction of its Case. A
construction may stand in a Module that never named the Choice, so a name read there might not exist. The default
therefore has to become data where the Choice is declared, and it travels on the Case Type as
`payloadDefault.values`.

`enrichCasePayloadDefault` reads the default against the payload Record in the Module's own Scope. The default is a
Record Literal whose written members say what it fills in; it is a partial, so members it leaves out are fine. Its
written members are asked as an update's are (`admittedPartialType`), so `{ server = { port = 80 } }` fills a
`PositiveInteger` port.
`bakeCaseDefaultValue` then turns each member into data. A literal is itself, and a List, Record or Case value
built of literals is baked member by member. A name stands for a Constant of this Module whose value is written
down (`bakeNamedCaseDefaultValue`). Following one Constant to another is allowed, as long as every leaf is a
literal.

Anything else is refused with `case-default-not-a-literal`. A Parameter or a body's binding does not exist where
the Choice is declared, and a Variable holds whatever it was last assigned. An imported Constant's value stays in
its own Module, since a Type crosses an import and an Expression does not. The lookup uses the declaring Scope's
`constantValues`, so a binding that shadows a Module Constant answers nothing.

The walk reports while it is still inside the default, where the author wrote it. Once it has followed a name into
a Constant, it hands the offending Node back. The one Diagnostic then lands on the name and points at the
Constant's value with a second label. `through` holds the Constants followed so far. It tells a value written in
the default from one found inside a Constant. It also guards against a cycle, although none can arise: a Constant
only names Constants declared before it.

## Record and Dictionary updates

`{ … with … }` updates a Record, whose keys are member names it declares. `[ … with … ]` updates a Dictionary,
whose keys are values of its key Type. The pair that was written says which form was meant, so a base that wants
the other pair gets `wrong-update-brackets` instead of a Type mismatch. `combinationOfWrongBrackets` then enriches
the right side for its Nodes alone, so the language server can hover inside it. It drops what that reading reported
and answers the base's Type. Reading `[config with port = 90]` as a Dictionary update would only report mistakes
the author did not make.

A bare name in an update's key list, `{ base with port, host }`, names no value to set. `refuseBareNames` reports
each as `shorthand-in-combination`. Its Help writes the binding of the name where the Scope holds one, and asks for
the value otherwise. Merging a Record of the names is offered only where every one is bound. An unbound name becomes
a refused value, so it is not reported again as `unknown-name`.

### Path keys

A dotted key is a nested update. `enrichPathCombination` enriches `{ config with server.port = 8080 }` as
`{ config with server = { config.server with port = 8080 } }`. Keys that share a first step form one level, so
`server.port` and `server.tls.enabled` build a single `config.server` update. A braced descend,
`server.{ port = 1 }`, is a path key too; `stepInto` turns its member list into the entries of the next level.

Everything downstream sees the nesting an author could have written by hand. `server = { … }` always replaces and
`server.port = …` always merges, so a Record Type may grow a member without changing either meaning.

The desugar mentions the updated value once per level, so that value has to be a place (`isPlace`). A place is `@`,
a name, or a chain of member reads over one of those. Anything else is refused with `path-on-computed-value` rather
than bound to a hidden temporary. `clonePlace` gives each mention a Node of its own, so the optimiser never
rewrites one Node twice. Each step a path reaches through must be a Record (`pathKeyStepType`). A member path reads
through a Case, but an update never does, because rebuilding a Case is a construction.

Each synthesized Lookup's member Identifier takes the position of the step that spelled it, and each level records
`memberPositions`. The written AST has no Node for these steps, so Hover, rename and semantic tokens read them from
there.

A path key reaches into a value that is already there, so outside a `with` it needs a default to fill in the rest.
A Record Literal merged into a default may carry path keys. It is merged as an Argument for a Record Parameter, or
as a Case payload. `mergedLevel` writes `{ server.port = 1 }` as `{ server = { port = 1 } }`. The inner list is a
partial of the member, and the default fills in what it leaves out. The position decides whether a Literal is
merged. Anywhere else `refusePathKeys` reports `path-key-outside-combination`, with or without a value. The member
the path's first step names then holds a hole, so the Literal is not measured as lacking it and nothing read through
it reports again.

A refused path still reads its values (`readDroppedPathValues` in `refusedPathKeys.ts`), so a mistake inside one
is reported. That covers a base that is no place, a step that is no Record and a key outside a merged position. A
value is read against the member its path names where the Type in hand declares one, so
`{ load() with server.port = … }` reads it against `Config`. Past a step that does not resolve, it stands in a
refused place, so a bare Case there is not reported as ambiguous.

In an update or a merged Literal, a path key written with no value is `shorthand-on-path-key`. `reportBarePathKeys`
reports it where the key list is first read, so a walk that stops before the leaf, at a misspelled step or a base
that is no Record, still reports it. Its Help writes the binding the last step names where the Scope holds one,
`server.port = port`, and asks for the value otherwise. `enrichMember` then reads the key as that binding, or as a
refused value, so the name is not reported a second time as `unknown-name`.

## Member paths

A member path such as `.price` or `.address.city` is a Function the compiler writes for the position it stands in.
`enrichMemberPath` in `memberPaths.ts` types it as a `MemberPath` Node: the root Type its first step reads off, and
each step typed as the member it reads. The language server reads the path as written. The simplifier writes it out with
`memberPathFunction`, so the optimiser's inliner, the source maps and the debugger see the Function literal the
author could have written instead.

The path reads its first member off the one Parameter of the Function the position expects (`memberPathRootType`).
A position expecting a Function of another arity, or no Function at all, names no Root Type, and the path reports
`path-without-context`. Inside a call that resolved to nothing it stays silent, since the call's own refusal is the
mistake (`refusedCall`; see "Refused calls"). So it does at a position that is itself an Error, as under an annotation naming an
undeclared Type (`positionWasRefused`). A structural language can not invent a Root Type from a member name, which
is the same rule a bare `#Case` follows. An Argument is matched in one pass and enriched in another. So the call
hands a path matched as an Argument the position its winner read it at (`enrichMemberPathArgument`); see "Argument
positions". A position that names no Function of one Parameter is read as no position, and a path handed none
reads as a refused call's Argument.

Each step reads a member off a Record or a Case. An Optional, a Union, a Choice or a List has to be decided by a
Match before it is read. A step off one reports `path-step-not-a-record`. So does a step off a Type Parameter the
reader wrote, which stands for any Type and has no members. A step off an Error or an Unknown stays silent. So does
a step off a Type Parameter inside a refused call, whose own refusal is the mistake.

A step off any other Type Parameter, one no Scope declares, is the call's, which has not decided it
(`answersStepOffTypeParameter`). It reports `path-without-context` itself, as a construction reports
`undecided-type-arguments`: no Type names the member. In `free(5, .price)` the `5` binds no `T`. Its Error
would bind `T`, which then reads as decided. So a path the match stopped at such a step reads its position as the
match gave it, without the call's bindings (`memberPathTypeAt`, `stopsAtUndecidedStep`). The Error it answers
keeps the call from reporting `T` a second time. A lone signature leaves its mismatch to the validator, which stands
down over the path's Error, so the path's report is the one the reader sees.

The written-out Parameter is named `_0`. The grammar reads `_` as a Symbol, so no source can spell that name and no
binding of the author's can capture it. It is also the name `simplifyParameter` gives an unnamed Parameter.

INVARIANT: every Node the simplifier writes for a path takes a span the author wrote. Each Lookup's member
Identifier is the step that spelled it. The Parameter and the Identifier the body reads it under take the first
step's span, which leaves the leading dot inside the Function's span only. The Return and the Function take the
whole path's span. Source maps and the debugger rely on these spans. Rename, Hover, semantic tokens and completion
each read a `MemberPath`'s steps, the member each reads off the Type before it.

A refused path keeps its shape and carries Error Types down every step. The language server then still works inside
it while it is being typed.

## Narrowing

A condition narrows the names it proves something about. `conditionEvidence` reads a condition as a conjunction,
flattened as a `where` clause is: `d::isNot(0)` proves one thing about `d`, and
`d::isNot(0)::and(d::isLessThan(10))` proves two. Anything else proves nothing, silently, because an `if` asks a
question rather than making a claim. `narrowingsFor` turns that evidence into refinement Types, and
`scopeShadowing` declares them in a child Scope that stands in front of the narrowed names.

A condition answering `false` proves the complement of what it asked, but only where it asked exactly one question.
A conjunction answering `false` says that one of its questions failed and not which, so `complementEvidence`
refuses `::and()` outright.

Only a Constant and `@` narrow (`narrowableReceiverName`). A Variable could be assigned inside the very branch that
proved something about it. Nothing carries a narrowing through an assignment, so a Variable never narrows. A Match
Handler's binding is a Constant. A Guard reads it as a member of `@`, though, since the Constant does not exist yet
where a Guard runs. `lentBindingName` maps such a member read back to the lent name, comparing the whole path. It
stops at the Scope that binds the `@` being read, because a nested Handler has an `@` of its own.

A branch's body is read in a child Scope of the shadow Scope, even when nothing narrowed (`branchScope`). A shadow
is a declaration, and the duplicate check is per Scope. Without the extra level,
`if d::isNot(0) { constant d = 1 }` would report a duplicate against a declaration nobody wrote. A shadow says what
a name's value is, not where it is read from, so `scopeShadowing` carries a lent name's `selfMemberAliases` onto
the shadow. It carries the name's declaration Position too, since the shadow is the same value.

### Case tests

A Case test is a Boolean Method of a Choice that answers by Case alone. Its whole body is one Match on `@` that
names every Case of the Choice once, with no binding and no Guard, each answering a written Boolean.
`Optional::hasValue` is one. An arm of alternatives, `case #Circle | #Dot`, names each of its Cases. `caseTestOf`
reads the body as `derivePredicateAliases` reaches the Namespace, and records the Cases answering `true` on the
entry as `caseTest`. The reading is the canonical form a Case test takes, as `<- @::other()` is the canonical form
of an alias. A body that computes the same answer another way proves nothing.

A condition reaches a Case test through the predicate leaves `resolvedConjunct` already builds, so an alias is
followed: `isEmpty` arrives as `hasValue` negated, and proves the Cases `hasValue` answers `false` for
(`casesProvenBy`). `caseNarrowing` intersects what every Case test of a conjunction proves, and `narrowedToCases`
types the binding as the one Case left, or a Union of those left. A single Case reads its payload members, so
`o.item` holds where `o` is narrowed to `#Value`, as `@.item` does in a Match arm. A narrowing that leaves every
Case, or none, establishes nothing. A Case narrowing stands in place of a refinement for the same binding, since a
refinement of a Choice reads no members.

A Choice's derived `is` against a bare Case without a payload is a Case test for that Case. `derivedCaseArgument`
keys the Argument as `#Name`, which no quoted String key can equal, and `casesProvenBy` reads the key back. Only
the derived `is` counts, since a written one may answer anything. A Case with a payload proves nothing, because two
values of that Case may still differ.

Case values are objects at run time, so the narrowing is the Type alone. `o.item` emits the same member read a
Match arm's `@.item` does.

### Narrowing after a guard

An `if` whose body always leaves proves the complement of its condition for the rest of the block. A body leaves
when its last Statement is a `<-`, or an `if` whose two branches both leave (`alwaysLeaves`). An `if … else` with
exactly one leaving branch hands the rest of the block what the other branch holds. `narrowRestOfBlock` declares
the narrowings in the block's own Scope, since the Statements after the guard are enriched in it, and the shadow
ends with the block. A name the block declared itself is retyped where it stands.

Only a body narrows this way (`expectedReturnTypeIn`), since a `<-` at the top level is refused and leaves
nothing. Hoisted Functions are enriched apart from the top level, so they never see a narrowing made there. A
Constant cannot be reassigned, so the narrowing holds until the block ends. A later `constant` of the same name is
already refused, because the guard read the name first.

### Choosing a refinement

`narrowingsFor` establishes a declared refinement for a binding when its base accepts the binding's Type and every
conjunct it proves is one the branch proved. The test is set inclusion, so a two-conjunct condition establishes a
one-conjunct refinement and never the reverse. The shadow must also flow into the binding's Type, so
`if n::isOdd()` on a `NonZeroInteger` does not forget that the value is not zero. An Error receiver establishes
nothing, since an Error matches every Type.

What the binding's Type already proves counts as evidence, so an `else if` inside an `else` adds to what the `else`
established. The keys are closed over what the conjuncts imply, all at once. The `else` of `@::is(0)` and the
`else` of `@::isLessThan(0)` together prove that the value is greater than zero. Every comparison uses the one key
of a resolved conjunct, so a complement spells the key its condition spelled with the polarity flipped.

Where several refinements qualify, the one that answers the most implied questions wins. `PositiveInteger` is one
leaf and answers three. On a tie, the candidate walked first stands: nearest Scope first, then insertion order
within a table, with every concrete candidate before a generic one. Two refinements proving the same conjuncts over
one base are one Type to assignability, dispatch and admission. The tie only decides the name Hover prints.

`refinementCandidatesInScope` collects the candidates, an inner declaration shadowing an outer one of the same
name. A generic refined Alias, such as `NonEmptyList`, is a Generic Alias around its refinement.
`instantiatedRefinementFor` instantiates it per receiver, binding every Type Parameter from the receiver's Type. A
receiver that leaves one undecided, such as the `List<Unknown>` of `[]`, gets no candidate.

Instantiations are remembered per Alias, so a receiver gets the same object each time, which the memos keyed by
Type object depend on. A receiver whose spelling identifies its Type, built only of scalars, Lists and Dictionaries
(`spellingIdentifies`), is remembered by spelling. Every other receiver is remembered by identity, because a name
may be declared twice and print alike. A refinement whose predicate is still pending is never remembered.

### Match Handlers and Guards

Only an unconditional Handler retires a Type for a later wildcard. A literal Matcher, a value-constrained Record
member, a payload Pattern that requires something and a Guard can each decline a value.

The Type of `@` in a Handler reads the values earlier Handlers named (`refinedSelfType`). After `case 0`, every
later Handler is reached by a value that is not `0`, which is the `isNot` a `NonZeroInteger` is declared by. A
Handler with a Guard names nothing for the Handlers after it, since the Guard may decline the value. The Handler's
own literal still proves what it named, because a Guard runs after the Matcher matched. The evidence is read off
the Matchers alone, so it does not depend on the validator's later checks. Only the declared Type of `@` carries
it, and the Matcher itself is unchanged, so the rewriter lowers the Match as before.

A Guard runs before any Statement of the body, with the Matcher's own check before it, so what it proves holds
throughout the body. It is enriched in the body Scope so it can use `@`. The Matcher's bindings are lent to it
through an alias Scope (`scopeLendingBindings`, `selfMemberAliases`). What it proves is read in that Scope, the
only one where the bindings are names.

What a Guard proves about a binding is declared rather than shadowed. A binding comes into being at the head of the
body, so there is nothing earlier to shadow. A shadow Scope between the binding and the body would also let the
body declare the same name again. The emitted block would then hold two Constants of one name. Everything else the
Guard proves is shadowed as an `if` condition shadows it. The body goes one Scope deeper only when the Guard proved
something.

Bindings such as `case #Value(item)` and `case { x, y }` desugar into Constants at the head of the body
(`declareMatcherBindings`). The simplifier, the rewriter and every later walk see the Constants an author could
have written. `@` still means the narrowed value, so an arm can bind the parts and pass the whole value on.

### Match answer Types

A Match answers with the Type its arrow writes, or else with the Type expected where it stands (`matchAnswerType`).
That is the declared return Type at a `<-`, an annotation, or a Parameter. Taken from the position, the Type is what
the arrow would have written, so each Handler's `<-` reads it as its expected Type and the validator holds every
Handler to it. Unlike `define`, a Match never settles its Type off its arms. Those arms are `<-` Statements spread
through Handler bodies, so the arrow or the position must speak first.

A Type Parameter of the callee says nothing yet, because the call decides it, so a Match passed to
`terminal::print<Value is Printable>` still writes its arrow. One the surrounding body declares is a Type there, and
counts. Without a Type from either, the Match is `match-without-type`, typed as an Error so nothing cascades. Return
Type inference reads a body with no expected Type, so it drops that code as it drops `ambiguous-case`.

As an Argument, a Match without an arrow is read whole against each candidate's Parameter Type, as a written
container is (see "Arguments that read their position").

### define arms

An arm of a `define` is reached only where every earlier condition answered `false`. Their complements hold
throughout the arm, and its own condition holds throughout its value. That is the rule of an `else if` chain, read
through the same machinery. An arm declares nothing, so it is read in a shadow Scope, which no author can spell.

The condition is typed before the value, because the narrowing reads the typed condition. A reader meets
`as VALUE if CONDITION` in written order, so the condition's Diagnostics are held and reported after the value's.

The answer Type comes from the arrow, then from the position, then from the arms. `define -> Type` is a claim about
the `define` and is taken as it is. The position only offers a Type (`settledAnswerType`). An anonymous Union
offers each of its members, and the `define` answers with the members its arms took. A Case payload slot, for
example, offers the one-member Record and the member's own Type. A ladder of Integers there answers Integer, which
`wrapSingleMemberShorthand` wraps. A named Union is one offer. Where some arm took none of the offers, the whole
offer stands, and the validator holds every arm to it. Without either, the answer is the Union of the arms' Types.
The Type that spoke is pushed into every arm as its expected Type, so a bare `#Empty` arm resolves.

Some arms decide no Type of their own, such as a bare Case. Under a `define` with no Type to hand them, they raise
`define-without-answer-type` after the arm's own Diagnostic. `enrichDefine` watches the Diagnostics an arm raises
to tell this from an undeclared Case, which is also an Error.

## Pattern declarations

A Pattern in a Declaration, such as `constant { accepted, refused } = list::partition(where …)`, stays one typed
`PatternDeclarationStatement` (`enrichPatternDeclarationStatement`). It holds the value and one binding per bound
name, each with the steps it reads, every step typed as the member it reads. A reader of the typed tree sees what was
written.

The Simplifier writes it out as the Statements an author could have written instead (`writtenOutPattern` in
`helpers/patterns.ts`). One Constant, the base, holds the value. One Declaration per binding then reads its way down
the base. The validator judges each binding as that Declaration, so the two agree.

A Parameter's Pattern stays typed the same way: the Parameter carries its `bindings` and `patternPosition`, and its
internal name is null. The Simplifier names the Parameter after the Pattern (`parameterBase`) and writes the bindings
out at the head of the body (`writtenOutParameterPatterns`). A table test's row Pattern still desugars in the
enricher, at the table (`declarePatternBindings`). All three are written out by the same `bindingDeclaration`.

The base is a Constant even under `variable`, and even where the value is a bare name, so the value is evaluated
exactly once. Only the bindings follow the Declaration's keyword: `variable { index, total } = …` gives two
Variables, while a Parameter's bindings are always Constants.

The base keeps the Pattern's Position, because it holds the Declaration's own value Expression, the Statement a
debugger stops on for that line. The debug adapter treats an unmapped Statement as compiler glue and steps out of it.
An unmapped base would make Step Over leave the body.

Only the base's name is the compiler's. `synthesizedName` derives it from the Pattern's Position, so enriching a
body twice, as return Type inference does, mints the same name both times. No Essence Identifier can spell it, and
`isSynthesizedName` is what every place that must not show it asks. The enricher still declares it in Scope with the
value, so a payload default naming a binding reads through it to a literal.

The members are read off the declared Type where there is one, so the bindings and the annotation never disagree
about one value. A member annotation is carried as a written annotation rather than checked here, so a mismatch is
the validator's `assignment-type-mismatch` at the member's own span. A Declaration or a Parameter has nowhere to
fall through to, so a member matched against a written value is refused there (`refuseRefutablePattern`).

A binding in a Declaration or a Parameter reads its member through `lookupTypeOf`, the resolver a written Lookup
uses (`memberTypeInIrrefutablePosition`). The Pattern stands for the Constants an author could have written, so it
must refuse what they are refused for. That is `type-without-members` on a Union, or `unknown-member` on a
misspelled member. A Matcher reads through `memberTypeOf` instead, because naming a member only some arms carry is
how it discriminates. An annotation on an intermediate step is no binding's `declaredType`, so it is checked where
it is read.

## Matcher Patterns

In Matcher position a Pattern establishes a Record Type (`resolvePatternMatcherType`). Every member contributes a
Type, so `@.name` works inside the Handler. A value-constrained member gives its literal's Type, and an annotated
one its annotation. A bare one gives the Type the matched value has for that member. Value-constrained members are
collected into `literals`, keyed by the dotted path that reaches them, and the rewriter walks each path to build
the test. That is how a nested Pattern constrains by value, as in `case #Rect({ origin as { x = 0 } })`.

`provenPatternType` gives what a value proves by passing the Pattern. That is each arm of its Type that could pass,
with the required members merged over the arm's own. The emitted test and the bindings both read it, so an `as`
binder keeps every member the arm proved. A narrowed Record drops the Alias name it was reached under, since a
shape with extra members is not that Alias. A Case keeps its name.

A Case Matcher's payload Pattern has two readings, as construction does (`payloadPatternSubject`). The payload
Record reading is tried first: it applies where the Case carries every member the Pattern names. Otherwise a
one-member Case reads the Pattern as its one member's value, the shorthand. A Case with several members always gets
the Record reading.

A misspelt payload member may keep the Record reading (`misspellsPayloadMember`). That is asked only where the one
member's value carries none of the names and a bare one is in neither, so both readings refuse the Pattern and the
choice changes no verdict. The payload is the likelier meaning where the value has no members, as the Integer of
`case #Circle({ radus })`, or where only the payload holds a near miss. A value that is a Record keeps the shorthand
where it holds one: `{ xx }` against `centre: { x: Integer, y: Integer }` offers `x`.

The payload's requirements stand beside the Matcher rather than inside it (`readCasePayload`). The
Matcher says which arm this is, and the validator reads it for coverage and reachability. Narrowing it would call
the Case partly handled and the Handler dead. A requirement the declared Type already guarantees is dropped. So
`case #Rectangle({ width, height })` stays unconditional, and only a Pattern asking more than the Case promises
makes its arm decline values.

Bindings are read at what the arm proved, not at what the Case declared, so `case #Some({ value: Integer })` binds
an Integer as the equivalent Record Matcher does. The shorthand reading's one step was never written, so it stands
at the binder's position.

A Case Matcher whose Case is not resolved still binds its names, each to the Error Type (`unresolvedCaseBindings`),
so a read of one in the body is no `unknown-name`. That holds only because every such Case is reported, or the
matched value is itself an Error. A prefixed Case is reported though the value holds an Error elsewhere, since such
an Error may carry no report. A subject that only holds the Choice the Cases name is one mistake about the Match.
The first Case Matcher naming such a Case reports it, whatever its arm, and the arms after it stay silent
(`heldSubject`).

A Matcher over a Union discriminates by members only some arms carry. A member no arm declares is read by how it
is written (`resolvePatternMatcherType`). Records are open, so a value may carry members its Type leaves out. A
member written with its Type or its value is a structural test the value may pass, and its binding has the written
Type. A bare member no arm declares is a misspelling, as it is in every other Pattern position. It is
`unknown-member` at the member, with the closest member as a Help. It stands as the Error Type in the Matcher's
Record, so the validator gives the Match no verdict, and its binding holds the Error Type (`typeAtPath`), so nothing
the body does with it is reported again.

A Match over a value that is no Union, and that names no values of an Integer or a String, is the mistake itself
(`isOneShapeMatch`). The validator reports it as `match-on-non-union` whatever holes its Pattern Matchers leave. So a
Pattern Matcher in such a Match reports no member (`isUnknownMember` with `oneShape`), nested Patterns included. A
literal Match and an assertion are not refused whole, so their Patterns report the member. Nor is a Match some
Matcher of which checks a value below its top, as `match { l, e }` with `case { l = #Red }` does. The validator
judges that one on its Pattern trees; see "Pattern trees" in `packages/compiler/src/validator/DEVELOPMENT.md`.

The typed spelling is offered as a second Help only where the member is read against a Record or a Case, since
nothing else could pass the test. Under a Case payload's Record reading that holds, and a payload may carry members
its Case leaves out too. `readCasePayload` always keeps the requirement for such a member, since nothing
guarantees a payload has it. Under the one-member shorthand the member is read against that member's value, which
may be no Record at all. A one-member Case's payload is offered no typed spelling either, since writing one would
take the shorthand reading.

### Nested Cases

A Case Matcher may stand wherever a written value may (`resolveNestedCase`). That is after `=` in a Pattern member,
`{ light = #Red }`, and alone in a Case's parentheses, `#Failure(#Cycle)`, to any depth. It resolves against the
Type its place has, so a bare `#Red` takes its Choice from the member. What its own parentheses require is merged
into the Case it proves (`CasePayload.provenCase`). Inside a Pattern, that Case is the member's Type in the
Matcher's Record, so the emitted Record test checks the tag and the payload as one Type. In a Case's parentheses it
is a payload requirement like a Pattern's, kept only where the declared member's Type leaves it open.

Parentheses holding a written value or a Case check the Case's one value, so `#Value(0)` reads `value`. A Case that
carries none or several is `unbindable-case-payload`, worded for a match rather than a binding. The names a nested
Case binds are read where its payload reading put them (`payloadReadings`), so `#Failure(#Cycle({ at }))` binds `at`
at `reason.at`. A nested Case that does not resolve leaves a value check of the Error Type in the tree. The validator
then gives the Match no verdict, rather than judging it as one with nothing below its top.

Every Matcher also leaves its tree (`MatcherPattern`) on the Handler, for the validator's coverage. A written value
is keyed by its spelling (`literalPattern`), a String's normalised as the runtime compares it.

### Alternatives

A Matcher may list alternatives separated by `|`. At its top that is `case #Red | #Yellow`. Below it, the same
stands after `=`, in a Case's parentheses and after `as`: `{ light = #Red | #Yellow }`, `#Success(0 | 1)`,
`{ point as { x = 0 } | { y = 0 } }`. Nested alternatives multiply out into alternatives at the top
(`expandAlternatives` in `helpers/alternatives.ts`), so every later stage meets only those. A part that holds no
alternative is shared between them rather than copied. More than 64 is `too-many-alternatives`, an Error.

Each alternative resolves as a Matcher of its own (`resolveTest`): its own literals, Record, payload requirements
and bindings. A Diagnostic about a part they share is reported once. The Handler's `matcher` is their Union, so
`@` holds whichever matched, and its flat test fields are null. The typed Handler keeps the alternatives in
`alternatives` (`typedAlternatives`), each with the binding Constants it reads and its own copy of the Guard. Its
tree is an `or` node, whose alternatives the validator judges as rows of their own.

The Guard and the body read a name whichever alternative matched. So every alternative binds the same names, each
at one Type both ways (`joinAlternativeBindings`). A name one alternative leaves out, or binds at another Type, is
`alternative-binding-mismatch`. The name is then declared with the Error Type, so its reads report nothing more.
The names are declared once, in the body Scope (`declareBindingNames`), and the body holds no binding Constants.

A name may stand at another place in each alternative, as `#Circle(size) | #Square(size)` reads `radius` and
`side`. The Guard's emitted reads then differ, so it is enriched once per alternative (`alternativeGuards`). Only
the first copy's Diagnostics are kept, since the copies read alike. Where every name stands at one place, one
Guard serves all (`readsAlike`).

The simplifier splits the Handler into one simple Handler per alternative. Each holds its own binding Constants,
its Guard and a fresh copy of the body, so the body is written out once per alternative. The rewriter, the optimiser
and the debugger see ordinary Handlers. A Handler retires a Type for a later wildcard only when it has no Guard and
every alternative is unconditional. Without a Guard, each written value among the alternatives is named for the
Handlers after it.

A `require` has no body to copy, since its names stay bound for the rest of the test. Its alternatives are tested
together (`assertionTest` ors them), so every name must stand at one place in every alternative. One that does
not is `alternative-binding-mismatch` too (`refuseReadsApart`). A Declaration or a Parameter refuses any
alternative, since some alternative could decline the value (`refutablePatternMembers`).

### List Patterns

A List Pattern takes a List apart by position: `[]`, `[only]`, `[first, ...rest]`, `[...init, last]`. The items
before the rest count from the front, and those after it from the back. The rest binds the items between as a List.
Without a rest, the List holds exactly as many items as the Pattern writes.

Each item is read by a step of the binding's path, beside member names (`listPatternSteps` in
`helpers/listSteps.ts`). A step is spelled so no member name can be mistaken for it. `[0]` is the first item, `[-1]`
the last, and `[1:-1]` the items between them. A step holds no `.`, so a dotted path still splits, and the literals,
requirements and bindings need no new key. A Lookup that reads a step carries it as `listStep`, which every later
stage asks instead of parsing the name.

In a Matcher the Pattern establishes the List arms of the value's Type (`resolveListPattern`). A value with no List
arm is `list-pattern-on-non-list`. The Pattern is then a bare hole, so the validator gives the Match no verdict. The
count is a test of its own, kept in the Handler's `listLengths` at the Pattern's path, where `""` is the matched
value. An item checked by a written value joins `literals`. Any other item that asks more than the item Type
promises, such as a Case, is a requirement at its step, as a payload's is. What each item proved is kept in
`listReadings`, which the bindings read.

A Declaration or a Parameter takes only a lone rest, `[...items]`, which every List matches. Any other List Pattern
asks for a count, so it is `refutable-pattern` there (`isRefutablePattern`). A value there that may be no List is
`list-pattern-on-non-list`, reported once per Pattern (`memberTypeInIrrefutablePosition`).

### Refutable constants

`constant MATCHER = EXPR else { … }` takes the value apart with `takeApart` in `assertions.ts`. The value is bound to a base Constant, the Matcher is resolved as a Handler against it, and the names
it binds are declared after the Statement. The `else` block is enriched before they are declared, so it can not read
them. A whole-type test narrows a Constant subject in the block to the members it declined (`declinedNarrowing`), and
`narrowRestOfBlock` narrows it to the Matcher's Type after the Statement.

The block must leave, since the Statements after it read the bound names. `alwaysLeaves` decides it, as it does for a
guard, and a block that can reach its end is `else-must-leave`. A Case or a literal written without `else` reaches the
Enricher with `otherwisePosition` null. It is `refutable-pattern`, as a Declaration's refutable Pattern is, with a Help
that adds the `else`. A Pattern written without `else` stays a Pattern Declaration, whose `refutable-pattern` offers the
`else` too where the keyword is `constant`.

In a test's body the parser sets `insideTest`, and a Constant without `else` is no refusal. `enrichFailingConstant`
lowers it to a typed `RequireStatement` with the Matcher, marked `fromConstant` so a failure says `this constant
failed`. The subject is instrumented for the report, and the rest of the test reads it narrowed.

The rewriter tests the Matcher as an assertion does and runs the block where the test fails. `compile-type-tests`
compiles the Handler, so a List Pattern costs a tag and a count, not a walk of the items. A compiled test reads
`_self`, which the rewriter binds in a block around the `if`, as a lowered `match` binds it.

### Type assertions

`require entry: Integer` and `expect entry: Integer` test a Type as a Matcher would (`enrichTypeAssertion`). The value
is read once into a subject through `takeApart`, with the Type as the Matcher, and nothing is bound. Only `require`
narrows a Constant for the rest of the block, since a failed `expect` lets the test carry on. A Type never stands left
of a Constant's `=`; the parser refuses it as `type-test-in-constant`.

## Undecided slots

An empty literal leaves a slot undecided: `variable items = []` declares a `List<Unknown>`, and `[=]` leaves both
slots of a Dictionary Unknown. The first assignment that decides a slot decides it for good (`narrowUnknownSlots`).
After `items = [1]`, `items` is a List of Integers, and a later `items = ["a"]` is an `assignment-type-mismatch`.
The assignment's Identifier carries the decided Type, so the validator judges the assignment against the slot it
decided.

Reads written before the deciding assignment keep the undecided Type, which is sound, since the value they read is
empty. A Function literal that captures the name is not sound: its body is checked once, against a Type that fits
every List. `reportUninferableCapture` refuses such a capture with `uninferable-item-type`, and the call around it
does not report its unbound Type Parameters again. `noteRefusedCapture` marks the undecided parts of the refused
Type, so a value read out of it, such as `complete work` of a refused `work`, is not reported again either.

Two Match Handlers that assign different item Types leave the second mismatched rather than widening the slot to a
Union. A name that holds both says so in its annotation. A reassigned Constant is already reported, so its
assignment decides nothing.

## Several bounds

`<Item is Printable, is Equatable>` bounds one Type Parameter by both Protocols. The Parser keeps every written name in
`bounds`, and `resolveWrittenBounds` turns them into the one identity the `constraint` field holds. A Type Parameter
still carries one bound and one hidden witness, so nothing that reads `constraint` learns a second shape.

That identity names a composed Protocol: `composedIdentity` in `packages/compiler/src/helpers/describe.ts` sorts the
parts' identities and puts a mark before them that no Module path starts with. `composeBounds` flattens a part that
is itself composed, drops a part another part extends, and answers the single part when only one is left. So
`<Item is Comparable, is Orderable>` is `Orderable`, and the order the bounds are written in does not matter.
`knownProtocol` builds the composed Protocol on demand from its parts, with their Methods and with `conformsTo`
holding every part and its ancestors, and caches it in the Protocol registry. A composed Protocol is never declared,
so a conformance can not name it.

`clashingBoundMethods` refuses two parts that declare a Method of the same name, unless an ancestor both share
declares it (`clashing-bounds`). A bounded Parameter's Methods are looked up by name, and the witness is one object,
so two Methods of one name could not both be in it.

The solver splits a composed bound (`solveComposedConformance` in `conformanceSolving.ts`). A binding whose own
bound grants every part answers it whole. Otherwise each part is solved alone, and a failure carries the `part`
that failed, so `unsatisfied-bound` names the missing Protocol and not the composition. When every part comes from
one witness Parameter the answer is that Parameter. Otherwise it is a `composition` source of the parts' answers,
which the Simplifier turns into a `ComposedConformance` Node and the rewriter into
`$type.composedConformance(...)`. At run time that merges the parts' witnesses into one object.

Two `where` conditions on one Type Parameter compose the same way. `whereAssumptions` groups a clause's
conditions by Type Parameter (`whereBoundsByGeneric`) and resolves each group through `resolveWrittenBounds`, so a
clash is `clashing-bounds` there too. A condition's bound may take Type Arguments, read where the Namespace's Type
Parameters name themselves. `solveCandidateConditions` substitutes the candidate's bindings into it before solving.

## Associated Types

`type Item` in a Protocol's body declares an associated Type, and each conformance fixes it with `type Item = Integer`
in its Namespace. `ProtocolType.associatedTypes` maps each name, its ancestors' included, to the Protocol that
declares it. Inside the Protocol, `Item` reads as the GenericUse `Self.Item` (`selfProjections`), and
`protocolSelfBindings` in `packages/compiler/src/helpers/conformance.ts` binds it with `Self`. A conforming Type binds
it to what its Namespace fixes, and a bounded Type Parameter `C` binds it to `C.Item`. One a conformance leaves
unfixed binds as an Error, since `missing-associated-type` reports it where the Namespace is.

A Namespace's `type Item = …` entries resolve in its Type Parameters' Scope and land in `NamespaceType.associatedTypes`.
Its signatures and bodies read `Item` as that Type. One no entry fixes is read off the Methods that fulfil the
Protocol (`inferAssociatedTypes` in `inferredAssociatedTypes.ts`), once the signatures resolve and again when the
clauses settle. Each requirement that names `Self.Item` is matched against the written Method of its name, and every
match has to agree. `checkAssociatedTypes` refuses an entry no conformed Protocol asks for (`unknown-associated-type`)
and an associated Type nothing fixes (`missing-associated-type`), with the Methods that disagreed as a Note.

In a bounded Function or Method, `C.Item` is a hidden Type Parameter of its own. `associatedTypeGenerics` appends one
after the written Type Parameters for each associated Type of each inferred bound, with `associatedOf` naming the base,
the Protocol and the member. `scopeWithGenerics` puts each in Scope under its dotted name, which is what the written
`C.Item` resolves to (`resolveMemberTypeDeclarationType`). Being an ordinary Type Parameter, it is renamed, inferred and
substituted like any other, so no Type walk learns a new shape. Only an inferred Type Parameter gets hidden ones, since
a Choice's or an alias' are applied by name, and a hidden one would change the count a use site writes. Their `C.Item`
is in Scope all the same, and `applyGenericAlias` binds it from the Type Argument (`bindAliasProjections`).

A call binds the hidden Type Parameters after the Arguments (`withAssociatedTypes`, from `probeOverload`). The base's
binding answers: a conforming Type through the solver's `namespace` source, whose `associatedTypes` are specialized to
the binding, and a Type Parameter `X` bounded alike through its own `X.Item`. Where an Argument bound it already, that
Type has to fit the fixed one (`mismatched-associated-type`), and the fixed Type is kept. A provided Method reached on
a conforming Type reads the same answers off `ConformanceSourceNamespace.associatedTypes`.

A bound that fixes an associated Type, as in `<C is Container<Item = Integer>>`, reads it as that Type (see "Protocol
parameters" in this file).

### Bounded associated Types

`type Item is Printable` bounds an associated Type. `ProtocolType.associatedTypeBounds` holds the bound's identity
per name, its ancestors' included, and `resolveAssociatedTypeBound` resolves it as any written bound. The `C.Item`
GenericUse a body reads carries it as its `constraint` (`associatedTypeScopeEntries`, `protocolSelfBindings`), so
its Methods resolve through the bound as a Type Parameter's do. The hidden Type Parameter itself takes no
`constraint`, since a call passes no witness for it.

The witness travels inside the base's instead. A `namespace` source's `associatedWitnesses` holds, per bounded
name, the bound solved for the Type the conformance fixes under the binding (`solveAssociatedWitnesses`). Each
witness of a provided-body group gets its own, since two Protocols may bound one name differently. The emitted
witness holds it under `$Item`. `C.Item`'s witness name is `C__Item__conformance` (`conformanceParameterName`),
which the Rewriter emits as the read `C__conformance.$Item` (`projectionWitness`). So forwarding `C` forwards
`C.Item`'s witness too, and a provided body reads `Self__conformance.$Item`.

`checkAssociatedTypeBounds` makes each fixed Type meet its bound at the declaration (`unsatisfied-bound`). A
Namespace's Type Parameter meets it only through the conformance's `where` conditions.

## Protocol parameters

`protocol Convertible<Target>` declares Type Parameters, which each conformance and each bound fills, as in
`is Convertible<Kelvin>`. A Protocol's Type Parameters are its inputs, and a Type conforms once per Type Argument. An
associated Type is its output, fixed once per conformance.

An applied Protocol is a Protocol of its own, with an identity of its own. `appliedIdentity` in
`packages/compiler/src/helpers/appliedProtocols.ts` builds it from the base's identity and a key of each Type
Argument. A Record is keyed by its members and a Case by its Choice. A Function Type is keyed by its Parameter and
return Types, since labels are not part of it. The process remembers what each identity was built from (`applicationOf`), and `knownProtocol` builds the Protocol from its base on demand (`knownAppliedProtocol`). So `conformsTo`, a bound's
`constraint`, the solver and the witnesses all keep working by identity, as they do for a composed bound.

`applyProtocolType` in `packages/compiler/src/helpers/describe.ts` substitutes the Type Arguments into the base's
signatures and into the identities of the Protocols it extends. Each provided body's writer is named applied too, since
a body is checked against its writer's signatures. Emission asks `unappliedIdentity` for the writer, so each body is
emitted once, under the base. Inside the Protocol, a Type Parameter is a GenericUse of its own name
(`protocolParameterScope`), which is also what a provided body reads (`parameterUses`). A Type Parameter carries
neither a bound nor a default (`unsupported-protocol-parameter`), since no call infers it.

A written clause or bound resolves through `resolveAppliedProtocol`, which refuses a count of Type Arguments the
Protocol does not take (`wrong-protocol-argument-count`). A bound's Type Arguments may name a sibling Type Parameter,
as in `<Target, Source is Convertible<Target>>`. They are read in `boundArgumentScope`, and `resolveConformances`
substitutes the call's bindings into the identity before it is solved (`substituteProtocolIdentity`). A Namespace's
clause may name its own Type Parameters, as in `namespace Boxes<Item> for Box<Item> is Wrapping<Item>`
(`resolveClauseProtocol`). The solver asks such a Namespace with its target's bindings substituted (`mayDeclare`), and
`specializeNamespace` substitutes them into its `conformsTo`.

A Type Parameter that only a bound's Type Arguments name, as `Target` there, is read off the conformance of the
bound's binding when no Argument or expected Type bound it (`withConformanceArguments` in `conformanceArguments.ts`,
from `probeOverload`). Every application of the Protocol the binding conforms to is matched against the bound, the
ones its conformances imply included, and a bounded binding offers its own bound. Exactly one has to fit. A tie leaves
the Type Parameter unbound, and `uninferable-type-parameter` names the applications that tied.

Two Namespaces may each declare a Method of one name for one Type, one for each application. Where both still answer
a call, the expected Type picks the one whose answer it takes, so `constant k: Kelvin = warm::convert()` reaches the
conformance to `Convertible<Kelvin>`. A call written as an Argument picks by the Parameter it lands in, as
`kelvinsIn(warm::convert())` does, where the callee has one signature (see "Arguments that read their position" in
this file).

## Method bounds on Namespace Type Parameters

A Namespace's own Type Parameters carry no bound (`protocol-bound-namespace-generic`), since a bound there would
apply to every Method. A bound reaches Methods in two ways. A per-Method bound, `where Item is Comparable` after a
Method's return Type, bounds the Namespace's `Item` for that one form. The Parser merges its conditions into the
Method's generics, one entry per name, marked `inWhereClause`. A conditional conformance's `where` bounds it for
every Method that fulfils the conformance. `splitMethodGenerics` takes a per-Method bound out of the Method's own
Type Parameters, so later readers see the Namespace's Parameter. A refused bound stays on the Namespace's Type
Parameter, and every conformance check assumes it as the `where` its Help asks for (`assumeRefusedBounds`), so a
fulfilling Method that needs it is not reported again as `nonconforming-namespace`. A bound the target Type
implies sits in the same field, so `boundNamespaceGenerics` marks the written ones, and only those are assumed. A use
site solves the refused bound against the binding as it would that `where` (`conformanceConditionsOf`), so a
binding it does not hold for is still refused there.

`refuseMalformedMethodBounds` refuses an entry a Method writes against a Namespace Type Parameter that is no bound.
`<Item>` without a bound shadows the Namespace's `Item` with a Parameter nothing can bind
(`shadowed-type-parameter`). `<Item is Comparable>` declares nothing either, so the bound belongs in the `where`
(`misplaced-method-bound`). A `where` naming no Namespace Type Parameter is `unknown-where-generic`. It is reported once per Parameter per Method. Only the reporting pass reports them, since a Diagnostic during the
hoist keeps the whole Namespace out of Scope.

`weaveMethodBounds` collects the bounds into one map per Method and Overload. A per-Method bound is written on one
form and reaches that form only. A `where` witness is curried onto the fulfilling Method as a whole, so a condition
fills every Overload's map. The maps are seeded with the bounds the target Type implies (`impliedTargetBounds`) and
with the Method's own bounds. Each conformance hands a shared Method its own condition's witness, so the Method
takes the weakest bound every condition grants. A condition that grants the bound already there leaves it. One
weaker than an earlier condition's replaces it, but never a bound the Method or its target carries. A conformance
that passed its check grants every bound its Methods carry, so a pair where neither grants the other is a broken
invariant and throws.

The weave runs twice for a hoisted Namespace. While it hoists, it runs silently so that use sites before the
Statement see the bounded Method Types. From the Statement it runs again, reporting, and builds the typed Generic
Declarations the rewriter emits witness Parameters from. It is idempotent on the Type. The Method's copy of a
Namespace Type Parameter is marked `ofNamespace`, so `describeSignature` prints its bound in a `where`.

INVARIANT: three views of a Method's Type Parameters agree per Overload. They are the resolved Method Type, the
typed Node the rewriter emits, and the witnesses `boundConformance` in `packages/runtime/src/type.ts` curries onto
a conformance value. `retainNamespaceBounds` keeps a bound Namespace Type Parameter on an Overload even where its
signature does not mention it. The typed Node's injected Generics are read back off that retained Type. A witness
is passed for every bound on every call. Pruning one would leave the emitted signature and its call sites
disagreeing about the number of hidden Arguments. A native Method has no typed Node, so only the Type view and the
witness view exist, and they still agree.

`ownGenericNames` remembers which names each form declares for itself. A Method Type Parameter with the Namespace's
name shadows it, and the merged list does not say which is which. An entry that only bounds the Namespace's
Parameter declares nothing and counts as neither.

## Function Type Parameters

Where a Type Parameter is declared decides whether it is inferred, and the Parser records it in `inferred`. A
Function's, a Method's and a Namespace's are inferred from each call. A Choice's and a Type Alias's are applied at
each use. No word says it, and an `infer` written before a name is a `syntax-error` (`refuseInferWord`).

A Function's Type Parameter that no Argument binds is bound by the Type expected where the call stands (see "Seeds
an Invocation decides"). Failing that, it takes its default (`withTypeParameterDefaults`), or is reported as
`uninferable-type-parameter` at the call. A Method's entry naming its Namespace's Parameter is a bound, and
`refuseMalformedMethodBounds` answers it instead. Only a Method's own `<…>` is read that way: a Function written
inside a Method's body declares Parameters of its own, whatever their names.

### Type Arguments written at a call

`emptied<String>()` writes its Type Arguments, flush between the callee and the `(` (`callTypeArgumentsAhead`). Only
a Function's call or a static Method's takes them. A Method called with `::` reads its own off the receiver and the
Arguments, and `refuseMethodTypeArguments` refuses them there.

`withWrittenTypeArguments` puts them into the callee before the call is resolved. The first Type Parameters take the
written Types in declaration order, substituted into the Parameter Types and the return Type. Each applied Type
Parameter stays declared, bound to its Argument as a non-inferred default, so a bound on it is still solved and its
witness passed. Everything after that is an ordinary call: an Argument is checked against the written Type, and the
Type Parameters left over are inferred as usual. The typed callee carries the specialised signature, so the validator
re-checks the call against what the enricher matched.

A written Type can name a Type Parameter of the callee's own, as `Box<Value>(…)` does inside the Namespace for
`Box<Value>`. Inference renames each declared Type Parameter by name, so an applied one whose name a written Type also
uses is declared under `appliedSuffix` instead. The caller's `Value` then keeps its meaning.

A count that no signature takes is `wrong-type-argument-count`, and the written Types are then dropped. An Overload
that takes another count is kept as it was, so the indices the simplifier mangles by still line up.

## Parameter defaults

A default, `= expression` on a Parameter, is evaluated per call in the callee's own frame. So it is checked for its
Type and lowered, but never folded at the declaration. It suspends nothing, even in a completing body, because the
emitted Function fills it in outside the async closure. The completing barrier stands while a Parameter list is
read.

`enrichParameterDefault` reads the default in the Parameter list's Scope, before its own Parameter is declared. `@`
is already bound, or barred in a static Method, and the Parameters to its left are declared. The
`parameterDefaultBarrier` covers the rest (`barredParameterNames`). A Parameter's own name and the names after it
are barred. So is every Pattern binding, since those are only bound at the head of the body. Leaving these names
merely undeclared would let an outer binding of the same name answer. The emitted `(x = x)` would then read the
Parameter before it is initialised.

A written default where a refinement stands is admitted by deciding the predicate, as a written Argument is. The
default is the Argument that a call omitting it passes. A Record default may be a partial Literal. The members it
leaves out are the ones every call has to write, and `Parameter.defaultMembers` records which those are. It agrees
member for member with `recordDefaultMembers`.

A native Method has no body, but a default on it is still Essence. `enrichNativeShim` reads it in the Scope a
bodied Method of the same shape would have. The typed `NativeShimNode` gives the default a frame of its own.

A Function or Method taken as a value loses its defaults (`asValue`). Only a direct call reaches the callee's frame
that fills them in, so the Type of the value says every Parameter is written.

## Function values

A Function value's Type is its Parameter Types and its return Type. Labels are no part of it, so a call through a
value passes its Arguments by position, and any Function with the right Types fits where a Function Type is asked
for. A declaration keeps its labels, so a call by its name still writes them, and an Overload is still picked by
them.

A label is dropped wherever a value comes from. `asValue` drops it from a Function or Method read by name, together
with the defaults. `enrichFunctionValue` drops a literal's, and `resolveFunctionTypeDeclarationType` a written
Function Type's, whose names then only document the Parameter. `signatureMatches` compares labels only where
`compareLabels` asks: for a Method fulfilling a Protocol's requirement, and between Overload sets, which a call
reaches by name and which are never values. A report or hover therefore prints a value's Parameters as `_`.

## Functions as values at a Function Type

A generic, lazy or overloaded Function named where a Function Type is expected is read as a Function literal that
calls it. The call solves its Type Parameters and passes any witness, holds back a lazy Argument and picks the
overload. `constant show: (_: Integer) -> String = shown` and `[1, 2]::map(shown)` both work for a bounded `shown`, and
`constant add: (_: Integer, _: Integer) -> Integer = Integer.add` for an overloaded Method. `instantiatingLiteral` in
`genericFunctionValues.ts` writes `(0a) { <- shown(0a) }`, one Parameter per Parameter of the callee, each passed
with its label. A Method's signature carries its receiver as its first, unlabelled Parameter, so `Integer.add` reads
`(0a, 1a) { <- Integer.add(0a, 1a) }`. A Parameter's name opens with a digit, so no written name collides with it,
and `escapeName` mangles it on the way out. Every Node sits at the name's position, so a report about the call, such
as `unsatisfied-bound`, labels the name.

`wrappedLabels` decides it, and answers the labels to pass. The name is an Identifier or a `Namespace.member` Lookup.
The expected Type is a Function Type with no Type Parameters of its own, of the callee's arity. A single Function or
Method is read so when it is generic or has a lazy Parameter. An overloaded one keeps its overloads of that arity. If
their labels differ, only those whose Parameters take the expected Parameter Types are kept. Overloads left with
more than one label list stay refused, since a call through a value passes no labels.

An expected Type mentioning the call's unsolved Type Parameters still counts, so `map`'s `(_: Integer) -> Result`
leaves `Result` to the literal's body. A value position reads it in `enrichExpressionShape`. An Argument reads it in
the typer's `getType` through `contextualLiteral`, as an unannotated literal is read per candidate. Its final
reading reads the literal at the winner's position too, even though the name was enriched as written ahead of the
probes. One literal per written name and label list keeps every probe on the same Function Definition, so a position
keeps what it resolved to. A written Record, List or Dictionary Argument holding such a name reads its
position too: `holdsPositionReader`, given the scope, asks `namesWrappedFunction` of each part. The container is then
read under each candidate's Parameter Type, so `settled({ rule = Integer.add })` reaches the name with its member's
Function Type.

Anywhere else the name is read as written. An unbounded generic Function stays a value of its generic Type there, as
`constant same = identity` is. A bounded one is `protocol-bound-function-value`, whose Help spells the Function Type
with a `…` for each Type Parameter. An overloaded one is `overloaded-function-value`, and a lazy one
`lazy-function-value`. The typed `FunctionValueNode` carries `instantiation`, so the language server shows no inlay hint for the
written-for-you Parameters, and hover answers with the name inside.

## Expected Types reach every literal

`enrichExpression` takes the Type the position expects: an annotation, an Assignment's target, the declared return
Type at a `<-`, a Parameter, and a Record member, List item or Dictionary slot of any of those. Each literal kind
reads it.

- A Function literal that leaves an annotation out is resolved against an expected Function Type in
  `enrichFunctionValue`, as an Argument's is against its Parameter. `constant inc: (_: Integer) -> Integer = (n) {
  … }` needs nothing more. Without an expected Function Type it is `uninferable-parameter-type`, as before.
- A List or Dictionary literal checked against a single List or Dictionary takes the expected slot Type where every
  value fits it (`checkedSlotType`). A literal checked against `List<Task>` is a `List<Task>`, not a List of the
  narrower Records its items spell. A slot that needs admission, such as a refinement, keeps what its values say,
  and admission decides it.
- A Case construction and a Record literal already read the position.

An Argument's literal is read at the position its call read it at instead. See "Arguments that read their
position".

## Integers where a Rational is declared

An Integer fits wherever a Rational is declared, and it is converted where it is admitted, so the runtime only ever
holds a Rational in a Rational's place. The two halves live apart.

**Admission.** `widenedIntegerType` in `types/widening.ts` answers the Rational an Integer-kind value is admitted at.
That is a declared `Rational`, or a Union that holds one and no member that already takes the Integer. `admittedTypeOf`
asks it first, so every place that measures a value through `fitsWritten` admits the Integer: a declaration, an
assignment, a `<-`, an Argument, a List item, a Dictionary entry, a Record member, a table row and a payload. A written
Integer reaches a refinement of Rational, such as `NonNegativeRational`, the same way, because `admissionOfWrittenValue`
asks the refinement's base through `fitsWritten` and then decides the predicate on the literal. `asksAdmission` opens
the written-container walks to a widening as `refinementInside` opens them to evidence. Each of these takes the
Enrichment's `widening`: `all` widens anywhere, `whole` only a whole Argument and `none` nothing. The validator and the
conversion pass read committed calls, so they pass `all`. A Type Parameter never widens, so `<T>(_: T)` binds `Integer`.
A Namespace Type Parameter the receiver has already bound does widen, as `Optional<Rational>::value(defaultingTo 0)`
shows.

**Exact first.** A widening must never beat an entry that takes the Arguments as written. A probe reads with widening
on, and marks each position it admitted an Argument at only by converting it (`converted`, set in
`admittedArgumentType`). Within an Overload set, `selectFittingOverload` ranks a candidate that converted no Argument
above one that did, whatever order they are written in. Across Namespaces, `convertsAnArgument` drops a Namespace whose
chosen entry converted wherever another took the call as written. Without that drop, `1/2::add(1)` would reach
`PositiveRational::add` and skip `Rational::add(_: Integer)`. A written receiver proves its refinements with no
widening, since a receiver is no admission.

**Dispatch.** A call that dispatches on a Union's members resolves in `enrichment.withWholeWidening()`. A branch widens
an Integer Argument as a whole, or the Integer member of a split one, through `wholeWidenedIntegerType`, and marks the
position converted. Nothing written inside an Argument widens, since the branches share the written List and only one
value can stand in it. `keepingExact` drops a branch's Namespace that converted wherever another takes the Arguments as
written, as `convertsAnArgument` does for a single receiver.

**Conversion.** `convertAdmittedValues` in `widenings.ts` walks the finished typed Program once, after both
`enrich` and `enrichPrograms`. It looks again at each admission place with the Type declared there. A written
Integer becomes the `RationalValue` it spells, and any other value is wrapped in a `MethodInvocation` of
`Integer::toRational`. Both carry `widened`, so the language server can tell a converted `5` from a written `5/1`. A written List, Dictionary, Record or `define` is converted part by part, and its Type rebuilt
from the parts. An Argument is measured against the committed signature, at what the call bound. A Method's receiver
binds its Namespace's Type Parameters, and the call's own `bindings` add the rest, as `put(halves, 3)` binds `T` to
Rational through `halves`. A dispatch case keeps its branch's `bindings` the same way. A Type Parameter left unbound is
skipped where it stands, so `{ item: T, weight: Rational }` still widens its `weight`. A `<-` in a `match` arm is measured against the `match`'s Type, not the Function's.
A payload default is converted on the Case Type too (`payloadDefault.values`), which is what a construction copies.
A whole `List<Integer>` that is not written out is never converted, so it does not fit `List<Rational>`. A dispatched
call converts an Argument every branch widens where it is written. One that only some branches widen is listed on each
of those cases as `widenedArguments`, and the runtime converts it as the case is taken. A box is decided the same way,
and one only some branches take is listed with its witness as `boxedArguments`.

## Existentials

`any P` is a Type: a value of any Type that conforms to `P`, held in a box with its witness. `parseSimpleType` reads
`any` followed by a name on the same line as an `ExistentialTypeDeclaration` holding a bound. `existentials.ts`
resolves it to `{ kind: "Existential", constraint }`, where `constraint` is the Protocol's identity. A fixed
associated Type is part of that identity, so `any Container<Item = Integer>` names one Type.

**Which Protocols box.** A box hides its value's Type, so `existentialRefusal` turns a Protocol away where a call
through the box could not be checked or answered. That is a Method taking a `Self` after its receiver, a static
Method, an answer that holds a `Self` inside another Type, Overloads that disagree on answering `Self`, and an
associated Type left unfixed. Each is `unboxable-protocol`, and its Help points at a bounded Type Parameter. An
answer of bare `Self` is fine: it goes back in a box with the same witness.

**Admission.** `boxedExistentialType` in `types/existentialAdmission.ts` answers the `any P` a value is boxed as. That
is a declared `any P`, or the `any P` member of a Union where no other member takes the value as it is. A box whose own
Protocol grants `P` is taken as it is. One that conforms to `P` only through a Namespace `for any Q` goes inside another
box, since that Namespace's witness is called on the `any Q` box itself. The runtime's `unboxed` reads through every
box, where a value is printed or quoted. `admittedTypeOf` asks it after a widening, and `asksAdmission` opens the
written-container walks to it through `existentialInside`. So a written List of Shapes fits `List<any Shape>`, each item
boxed on its own. A `List<Square>` that is not written out fits too, through `boxedItemsOf`: a List's items or a
Dictionary's values are boxed one level at a time, as deep as the containers go. A refined List boxes as its base. Every
part goes in the same box, so a `List<Square | Circle>` fits only where the Union itself conforms. `matchTypes` lets an
`any P` take only a box whose Protocol grants `P`.

A box of several Protocols, `any Shape, is Printable`, resolves through `resolveWrittenBounds`, as several bounds do.
Its `constraint` is the composed identity, so every path that asks for a Protocol finds the composed one, and each
part grants itself. Each part is asked `existentialRefusal` on its own, so the refusal names the part.

A Namespace may target a box, `namespace ShapeBoxes for any Shape is Printable`. A call on a box searches the box's
own pseudo Namespace and every Namespace covering the box, so a box of a Protocol that extends `Shape`, or a composed
one holding it, reaches them too. `solveConformance` answers a Protocol the box's own grants with the `existential`
source, and asks the Namespaces for any other. A Method both declare is `ambiguous-namespace`, and the Help picks by
the Protocol: `shape::<Shape>area()`.

Whether a Type conforms is a question for a Scope, which the Type algebra has no access to. So each admission is handed
an `Admission`: the widening it allows and a `conforms` question. `admissionIn(enrichment)` builds one that solves in
the Enrichment's own Scope, silently, so an admission that fails reports a plain mismatch. The validator asks with
`unboxedAdmission`, which boxes nothing the enricher did not, and a receiver with `noAdmission`. A box needs no Scope to
say which `any P` takes it as it is. Its `grants` list `P` and every Protocol `P` extends, which `matchTypes` reads.

**Conversion.** `convertAdmittedValues` boxes at the same places it widens an Integer. `boxedValue` solves the value's
conformance again and wraps it in an `ExistentialValue` carrying it. The simplifier lowers it to a witness like any
other conformance. A whole List or Dictionary sets `each`, the levels down to its parts, and solves the parts' Type.
The rewriter emits it as `List.map` and `Dictionary.map` down to them, sharing the witness, so the copy is O(n).

**Calls on a box.** `existentialNamespaceFor` is the pseudo Namespace an `any P` receiver resolves through. It holds
the Protocol's Methods with `Self` read as the box itself, provided Methods included. A call through it simplifies to
an `OpenedMethodInvocation`, which `$type.openedCall` emits: the box's witness, called on the value inside. A Method
answering `Self` puts its answer back in a box with the same witness.

**A box at a bound.** `solveConformance` lets `any P` satisfy any Protocol `P` grants, with an `existential` source.
The simplifier lowers that source to an `OpenedConformance`, and `$type.openedConformance` builds a witness whose
every Method opens the box it is called on. So `same<T is P>(_: T)` binds `T` to `any P`, and each call it makes
reaches the value inside.

A box crosses no JavaScript boundary: `embed/describe.ts` refuses it, since a host can't build a witness.

## Written receivers

Every position that admits a written value asks for a Type: a Parameter, a declared Constant, a return Type. A
receiver asks for none. It is typed bottom-up, and Namespace lookup runs from that Type. So without help, `4` would
reach `Integer` and never `NonNegativeInteger`, and `4::squareRoot()` would answer an Optional. `writtenReceiver`
asks the question for it, through `refinedLiteralReceiverType`.

The question goes to every refinement in scope at once, since there is no single one to ask about. The answer is
the conjunction of everything that admits the value: `3` is not zero and not negative. That conjunction flows into
each named refinement by the ordinary conjunct-subset rule, so it reaches every Namespace any of them does. Hover
shows the answer at the receiver, and the rewriter sees the plain value once refinements are erased.

The conjunction is displayed as a declared refinement that proves all of it, counted through what its leaves imply:
`3` prints as `PositiveInteger`. Where no declared name says the whole of it, the hover prints the Type as the
declaration a reader would write, such as `Integer where @::isEven()::and(@::isGreaterThan(10))`. A Diagnostic names
it by its base, `Integer`, since that is what the reader wrote and no reader declared the rest. A tie between two
refinements proving the same conjunction falls to the order `refinementsFor` walks, as in narrowing.

A refinement whose predicate is still pending is no candidate. Predicates, Parameter defaults and bodied static
Properties are enriched while declarations hoist, and a written receiver may stand in any of them.

The answers are remembered per Scope and per written value (`remembersRefinedReceivers`). The same literal recurs,
and each question walks every Type name on the Scope chain. The table is dropped whenever a Type is declared or a
hoisted predicate is filled in or poisoned, each of which calls `countTypeDeclaration`. A written List is not
remembered, since its item Type is part of the question. Conjunctions without a declared name are kept per Module
(`literalReceiverConjunctions`), so equal proofs share one object.

The Nodes refined are a written Integer, Rational, String, List and Dictionary, and a Dictionary update. A
Combination's brackets prove only what was set into it, a lower bound; `literalValueOf` in
`helpers/predicateEval.ts` says what that bound decides. A Boolean is never refined, since no refinement may be
written on one.

The receiver proves nothing while the Enrichment's `proofsErased` is set. `fallback-never-used` asks what a call would
answer with no proof at all, and a written receiver's proof is what that probe takes away.

## Receiver Type Arguments

Matching reads a Case's payload and nothing else. So `Box<String>#Empty` binds no `Item` of `namespace
Boxes<Item> for Box<Item>`, and a whole `Tag<String>`, whose Cases carry no payload, binds none of `namespace
Tags<Item> for Tag<Item>`. The receiver's Type Arguments decide it instead, through the target's Case of the
same tag (`typeArgumentBindings`; see "Namespace targets" in `packages/compiler/src/helpers/DEVELOPMENT.md`).

`pinnedForReceiver` pins each Type Parameter they decide to its Type Argument before the call is matched, as a
default that inference seeds. So `Tag<String>#Empty::wrap(1)` is refused against `wrap(_ x: Item)`, an unannotated
literal reads `Item` as `String`, and a bound on `Item` is solved for `String`. A dispatch branch is matched the same
way against its member, so a direct call and a dispatch of one value agree.

The pinned Type Parameter is renamed to a borrowed name, as a derived Method's are (`borrowedGenericName`). A pin
is a caller-side Type, and inside the Namespace's own body it names the Namespace's `Item`. Freshening renames a
default along with its Parameter, so under the declared name the pin would bind `Item` to itself.

## Phantom Type Arguments

A Type Parameter of a Choice that no payload of any of its Cases names is phantom, as `B` is in `choice Pair<A, B> {
Left { a: A }, Neither }`. Only the Type Argument says what a value's `B` is. `bindNamespaceTarget` matches each Type
Argument on its own and leaves a Type Parameter the target's payload names to the payload. `Pair<Item, Item>` names
`Item` in `#Left`, so `Pair<Integer, String>#Left` would reach `namespace Sames<Item> for Pair<Item, Item>`,
with its payload binding `Item` to Integer.

The lookup every `::` call makes, a dispatch branch's included, turns such a Namespace away (`namespacesCovering`).
`phantomMismatchOf` binds the target from the receiver, every other Type Argument included, and compares each
phantom one strictly with the bound target's at its position. An applied Case does not say which Type Parameters are
phantom, so they are read off the Choice's declaration, here or in its own Module. A Type Argument some payload of the
Choice names is matched as the target reads it. So `flatten()` on a `Result<Result<Integer, String>, Integer>` still
joins the two failure Types, since `#Failure` names `FailureType`. The refusal's Note names the Namespace and the
phantom Type Parameter (`otherApplicationNotes`). The language server has no Scope, so its completion reads the
positions off the declarations it gathers, through the same `phantomParametersOf`, and offers no Method such a call
refuses.

A conformance is solved from its Namespace's target read the same way (`conformingBindings`), a target without Type
Parameters included, so a call through a bound agrees with a direct call. `describe(Pair<Integer, String>#Left(…))`
under `describe<T is Labelled>` is `unsatisfied-bound`, and `otherConformerNotes` names the Namespace as the
`::` refusal does.

Binding a target to compare is a full match, so it runs only for a receiver whose Choice has a phantom Type
Parameter, which almost none has. Which ones are phantom is remembered per declaration and per Case.
`phantomTargetChecks` counts the bindings, so `tests/dispatchResolution.spec.ts` holds the cost without a clock.

## Return Type inference from a body

A Function literal without `-> Type` takes its return Type from its body (`inferReturnTypeFromBody`). The Type of
`<- total` depends on the Constants the body declares, so the body is enriched twice. The first time finds the Type
and drops its Diagnostics; the second is the real one. Several `<-` give the Union of their distinct Types, and a
completing body's answer is wrapped in a `Future`.

The inference pass seeds `expectedReturnType` with `null`, not with nothing. Left unset, the search would walk out
to the enclosing Function's return Type, which a `<-` inside the literal has nothing to do with. So a bare Case in
return position has nothing to resolve against, and a literal returning one has to write its `-> Type`.
`completing` is cleared the same way, so the enclosing body's asynchrony is not consulted. Parameters are declared
through `enrichParameterList`, so Pattern bindings are in scope.

The pass reads in `enrichment.trial().forReturnTypeInference()`, and a nested literal's body inherits the mode. While
`inferringReturnType` is set, `reportUndecidedPayloadTypeArguments` answers with the Type it was handed. An Error there
would become the literal's return Type, and the call would have nothing left to solve its Type Parameters from.

`refused` tells the caller that the body has errors of its own, which the real pass reports at their lines. The
caller then stays silent about the return Type, so one mistake is not reported three times. Two codes are left out
of that test (`undecidedWithoutAReturnType`): `ambiguous-case` and `undecided-type-arguments`. This pass causes
them by reading without an expected Type, and the real pass silences them through `positionWasRefused`. Counting
them would leave a body like `((value) { <- #Value(value) })` with no report at all.

A `<-` answering an Error that the pass did not raise itself was reported where that Error was written, as a
Constant whose value named nothing is. The pass then answers the Error, so the literal returns the hole and nothing
reports on it again. An Error the pass raised, from a bare Case it could not resolve, still answers null.

Only a literal in Argument position may omit its annotations, since its Types are written down elsewhere, in the
signature it is passed to (`resolveContextualReturnType`). Anywhere else a missing `-> Type` is
`missing-return-type`. The Help spells the Type the body would answer, unless that spelling could not be typed back
in. The literal reports on every reading, so its body would be read again for each, and so would every literal
nested in it, which multiplies with each level of nesting. Two rules keep the readings to a few per level. A literal
read while another literal's body is inferred spells no Help, since that pass drops what it reports. Elsewhere the
Help is read once per Scope the literal stands in (`returnTypeHelpIn`). The Scope is new for each reading of the
literal around it, so each Overload entry spells its own Help. In Argument position, an expected return Type the
call has not solved is read off the body, as `map`'s `Result` is. A Type Parameter of an enclosing Function or
Namespace is a decision, not an open slot, so it is taken as it stands. `mentionsUnsolvedTypeParameter` tells the two
apart by the fresh names only a call still matching produces.

A literal whose return Type could not be read answers an Error there, which makes it an Error Argument. The call
around it then stays silent about its unbound Type Parameters (`hasErrorArgument`), since they follow from that one
mistake. Passed to a call that
resolved to nothing, a literal's Parameters and return Type stay Error without a report (`refusedCall`). The
mode covers the call's own Arguments only: a call inside one reads its own Arguments' positions, and a literal's body
stands in no Argument. A literal with no Parameters is reported at its empty Parameter list.

## Invocation and overload selection

### Arguments that read their position

`makeArgumentTyper` enriches each Argument once per Invocation and reuses the typed Node for every overload probe
and for the final Node. Some kinds of Argument read the position they stand in, which is the Parameter Type of
whichever candidate wins. They are re-read against each candidate, silently. The enrichment of the committed call
then reads each one at the winner's position and reports once (see "Argument positions"). What one call has read
so far is an `ArgumentReadings` record, which the typer's functions take.

A reading takes the `Enrichment` it reports into when it is read, not when the typer is made: `getType` and the
typer's other readings take it as an Argument, since a probe reads in a trial of its own. `matchArguments` in
`types/inference.ts` hands it on to each reading unread, as its `Reading` Type Parameter. `getType` takes the
position the match reads the Argument at too.

- A Function literal without annotations is resolved against each candidate's Parameter Type. The typer keeps
  the resolution by the position it was made at (`literalsByPosition`).
- A Case construction reads its Choice's Type Arguments off the position (`caseValueAt`).
- A member path reads its first member off the Parameter of the Function the position expects
  (`probedMemberPathType`).
- A written Record, List or Dictionary holding either of the two kinds above, at any depth, is read whole against
  each candidate's Parameter Type (`probedReading`). So is a Match without an arrow. The typer keeps each reading
  by the position it was read at (`readingsByPosition`), so the committed candidate's reading is reused rather than
  read again. Read again, a literal nested a dozen levels deep would have its body read once per path through the
  levels.
- A `::` call that two Namespaces answer when read alone, as `warm::convert()` where Celsius converts to two Types
  (`enrichedCall`). Read alone first, an unambiguous call is kept and reports at once. An ambiguous one is a
  picker: each candidate reads it under its Parameter Type, as a container is read, and the alone reading's report
  waits. Only a callee with one signature lets it pick. Among Overloads the first that fits would win silently, so
  there the call stays `ambiguous-namespace`. `selectOverload` marks the Arguments it matches among several
  Overloads (`amongOverloads`), and every position they are read at says so.

A prefixed construction, or a bare one without a payload, takes the position's answer. The position decides it even
where the payload does not fit, because a Case's members are what an Argument is matched by. That way
`take(Box#Full(5))` picks the `Box<Integer>` Overload over a `Box<String>` one. Where no candidate fits, it is read
at the position a lone signature read it at, or else in a refused position. So the call reports one mismatch rather
than an undecided Case too.

A Parameter Type that still mentions the call's own unsolved Type Parameters is no decision. Reading there would
build a `Holder<Item>#Full` whose payload could not decide `Item`. The probe answers an Error instead, and the final
reading leaves the construction to itself, so it reports `undecided-type-arguments` for itself. The Error also keeps
the Type Parameter from being reported a second time as uninferable.

A bare construction with a payload asks the position first, since a payload decides only the Type Parameters it
mentions. Where the position decides nothing, `payloadDecidedCaseType` reads the payload alone, silently, and
answers an Error for a Type Parameter it leaves open. The final reading then reads it away from that position. A
bare construction whose payload does not fit a candidate is not decided by that candidate's position either. So a
candidate it does not fit can not decide it.

A member path reads at any position that names a Function of one Parameter, even where its steps do not read
there. The enrichment then reports about the steps rather than about a missing context. A path whose steps do not
read answers an Error, which matches every Parameter, so the readable Arguments decide the candidate. A path stopped
by a Type Parameter the call has not decided reads its position without the call's bindings; see "Member paths".

### Argument positions

`matchArguments` in `types/inference.ts` makes a position for each Argument it reads (`ArgumentPosition`) and
hands it to `getType`. A position holds the Parameter Type with the bindings known then, the call's bindings, and
the Parameter's Type as declared. The bindings are the Map the match goes on filling, so a position read once the
call has finished reads it as the call decided. Each match makes positions of its own, so what was read at one can
be found by it. The selected candidate's positions travel back with what the call resolved: the
`InferredInvocation`, the Namespace's resolution, then the `ResolvedMethodInvocation` or what
`resolveFunctionInvocation` answers. The final pass hands each Argument its own (`enrichArgumentNode`), so nothing
is recorded per Node. A Method's receiver is matched first, and its position is dropped with it.

A Case construction asks its position once more whether it decides the construction (`caseValueAt`), as its probe
did, and is read there only where it does (`enrichCaseValueArgument`). An Argument asked about before its final
reading, as a refusal report asks, answers as a refused call's Argument. A Case construction, a written container
and an unannotated literal answer that question silently, since the report may ask before the call is known to be
refused. A merge into a Parameter's default asks at the position its match read the Argument at instead
(`mergedValue`).

A written container or a picker reads at its position's Parameter Type, or at no position where that Type still
mentions the call's own unsolved Type Parameters (`containerContext`). Its final reading reuses the reading its
match made there, with what that reading reported (`keptReadingAt`). A picker read among several Overloads keeps
its alone reading instead, which reports the ambiguity (`finalCallReading`).

A Function literal's final reading takes the resolution its match made at its position (`literalSignatureAt`). Where
the call's finished bindings close what the match left open, the literal is resolved again under them, silently,
since the match already reported. A callback such as the `step` of `loop` is matched while its `Result` is still
unbound, and reading its body alone would lose what the position decided. A position that expects no Function
decides nothing. The literal is read on its own there and reports where it stands. Its match may have reported into
a silent probe, as a payload's literal read under a candidate's Case does. Its body is read once per Scope, for its
Help. The signature carries the return Type the Parameter declared, its Type Parameters left open, which a `<-`
names members against (`LiteralSignature`).

A lone signature whose Arguments pair passes the positions its mismatch was read at, as its Arguments are read
there. A call that selected nothing passes none, so its Arguments read as a refused call's. A written container is
read at no position then, and a picker alone. The picker's ambiguity is the refusal's to report, so only the rest
of what it reported stands. A Function literal keeps its place where the refused call could have meant one
signature only (`literalPlaces`), so a mistake inside it is still reported. That is a lone signature whose Arguments
do not pair, a refusal report's lone candidate (`readLiteralsByPlace`), or a winner refused for a foreign Self
Argument. Where the call could have meant several, the literal reads at no position, and its Parameters are Errors.
A dispatch branch keeps its own positions for its copies of the Arguments, and the last branch's stand for the
shared Arguments.

### Probes

Every candidate of an Invocation is probed, and a probe only asks: whoever runs it may drop what it found. A probe
reads in a trial `Enrichment` of its own, whose reports stand only where the caller keeps them. Nothing a probe
reads is recorded per Node, so a losing candidate leaves nothing behind. The final pass reads each Argument at the
winner's position instead (see "Argument positions").

No module-level state says that a probe is running. A question whose reports are dropped reads in
`enrichment.trial()`, and the caller never keeps it.

`selectOverload` makes a `CandidateSelection` for the candidates it chooses among, and probes each with the
Arguments tagged for that candidate (`argumentsFor`). Every position a match reads them at carries the tag, a
`CandidateProbe`, which `getType` finds with `probeAt`. So a reading knows the candidate it is for from the
position it is handed. What the probe learns about the call's literals goes into its selection (see "Literals a
candidate does not fit"). A call nested in an Argument makes positions of its own, which carry no tag of this one.

A `::` call that probes several Namespaces hands each probe one collector for what its literals reported.
Every path through the call then keeps it or drops it. Where a Namespace is committed, the winner reads its literals
again, and the collector is dropped. So it is where dispatch branches read them. Where none is committed, or the
call is left to per-member dispatch, it is kept.

### Seeds an Invocation decides

An empty seed binds a Type Parameter to a Type with an undecided slot: `reduce(startingWith [], …)` binds
`Answer := List<Unknown>`. A Type Parameter nothing bound at all, as in `constant names: List<String> = emptied()`, is
decided too, but only by the position. Where an anonymous Union position gives two different answers for it, it is
left undecided rather than guessed. `Unknown` is bottom as an Argument and top as a Parameter, so every later occurrence of
`Answer` passes against it. A read may treat the slot as bottom, but a write has to decide it.
`undecidedBindingNames` finds such bindings, and `decidedSeedBindings` fills their slots from what the call says
elsewhere, in this order:

1. The position the Invocation stands in. `constant kept: List<String> = words::reduce(startingWith [], …)` decides
   `Answer` first, because an annotation is a written decision that inference never overrules.
2. The Arguments that were checked against the open Parameter rather than binding it. `[[]]::append([1])` binds the
   item Type from the seed, and the `List<Integer>` beside it decides the slot.
3. A Function literal Argument's body. In `words::reduce(startingWith [], (kept, word) { <- kept::append(word) })`
   the combiner answers a List of Strings. It is read with its return Type held open, so its body answers.

Each source unifies the declared Type, with everything already decided substituted in, against its answer. An
anonymous Union answer is unified branch by branch, and the branches' findings join through `resolveUnknownSlots`.
Unifying at the outermost position binds a refinement's base, so a seed that was empty carries a List rather than a
`NonEmptyList`. Bodies are read in rounds, because one body may decide a second Type Parameter only after a first
is decided. A round that decides nothing ends the loop. Only Unknown slots are filled, so a binding the Arguments
decided is never overruled.

`invocationWithDecidedSeeds` then matches the call a second time with the decided bindings as seeds. The Arguments
that read their position are re-read under the decided Parameter Types. A combiner's `kept` is then a List of
Strings, and a body misusing it is refused. The working of the decision runs as a probe of its own, whose reports
are dropped. The second match reports into a trial. If it holds up, its Diagnostics are kept and its positions
travel back with the call; otherwise it is discarded whole and the first match's answer stands. Its Diagnostics must be reported, because the first
match stops at its first mismatch. An Argument after that one is read here for the first time. An erroring second
match still wins, since it is the only reading of those Arguments.

The second match uses a fresh inference seeded with the decision rather than overwriting a binding of the first.
`markBindings` and `restoreBindings` undo a failed attempt by count, so a binding replaced in place could not be
rolled back. The seeds are set before the second match takes any mark, and a Type Parameter binds only on its first
occurrence, so nothing overwrites them.

The second match's positions say that the call decided the seeds (`seedsDecided`). An Argument written as a
container literal takes the decided Parameter Type in its final reading there (`decidedArgumentNode`). The
validator's Overload rail re-matches a committed signature against the Argument Types, and a seed still typed
`List<Unknown>` beside a decided combiner would not re-match. A name at the same position keeps its Type, since what an empty
literal bound to a name holds is decided at its Declaration.

### Choosing an Overload

`selectOverload` in `overloadSelection.ts` takes the first candidate that fits, unless a literal's answer chooses
among several (see "Literals a candidate does not fit"). A candidate that fits only by converting an Argument ranks
below one that takes the Arguments as written (see "Integers where a Rational is declared"). A refinement is assignable to its base, so an entry taking
the base Type accepts every Argument a refined entry would. A refined entry written after it could never win.
`overloadProbeOrder` therefore probes the entries that ask for a refinement first, in a stable partition. The
standard library can then append its refined entries, whose slots are fixed by their emitted names
(`divide__overload$3`) and native bindings. A Method's receiver Parameter is the same Type in every entry of one
Namespace's Overload, so it is not counted as asking. Each candidate keeps the index it was declared at, which the
simplifier mangles the callee with.

Bounds are part of selection. A candidate whose Type Parameter bounds the Arguments can not satisfy is no candidate
while a later one fits. Neither is a candidate that fits only because an Argument read as an Error against its
Parameter Types, since an Error matches anything. Without these rules, a call would resolve or fail by the order
its Overloads were written in. The probe's conformances are kept, so the winner's bounds are solved once.

When no candidate holds up, the first one whose Arguments matched is selected anyway. Its Diagnostics say which
bound failed, which helps more than a report that no Overload accepts the Arguments.

An Argument holding an Error anywhere, as `Colr | Integer` does, is an Error Argument too. Where one is why no
candidate held up, and several candidates take the call's labels, the selection may be the hole's. The call then
answers an Error (`holeDecided`), so nothing is measured against a Type it may not have. One candidate taking the
labels, or a lone signature, is no choice, so its declared Type is still measured.

Up to and including that first match, a probe reports where it stands, since each Argument is enriched once.
Probes after it read in a trial: an unannotated Function literal is re-resolved for each candidate and reports from
inside its body. So their reports are held, and only the selected candidate hands them on.

### Literals a candidate does not fit

A Function literal read against a candidate it does not fit reports about the candidate: more Parameters than the
candidate's Function takes, or a Parameter there that is no Function at all. So the selection holds a literal's
`uninferable-parameter-type` and `missing-return-type` while `selectOverload` probes, with the candidate it was read
against. A candidate taking a Type Parameter there asks for `-> Type` that another candidate's Function Type gives. The typer resolves
the literal with a collector of its own for those reports where its position carries a probe, and hands them to it.
Only a literal that is itself one of the call's Arguments is held, since only such a literal is read again for each
candidate. Once a candidate is selected, what the literal reported
against it stands, so `1::run(step (a, b) { … })` selects the Overload taking two Parameters and reports nothing. A
literal that was never read against the selected candidate keeps its reports. Where no candidate is selected, a
Parameter every resolution left without a Type is reported, with the closest candidate's count in its Note. The
call's own refusal stands beside it. A lone signature's refusal is matched outside the hold, so the report there is
the same one. `selectOverload` answers what stands with the candidate it selected (`literalReports`). A Function call
keeps it, and a `::` call keeps it only where it commits no Namespace.

A literal's body can tell candidates apart too. Where more candidates than one take the call's labels, a literal whose
Parameter Types a candidate decides is read under them, silently (`typerReadingLiteralBodies`). It is read once per
list of Parameter Types, whichever candidates share it. A body with errors of its own there reads as an Error
Argument, so the candidate does not fit while a later one does. `1::run(step (a, b) { <- a::length() })` then
selects the entry taking Strings. Every Function-typed Argument is measured by its answer too: what a literal's body
answers, the `-> Type` a literal writes, or the answer Type of a named Function or a Function-typed Constant. A
candidate whose declared answer does not take it does not fit. So `items::sum(on (item) { <- item.price })` reaches
the entry answering a Rational, and so does passing a named Function answering one. Where no candidate fits, the first
match is selected, and its real pass reports the body's mistake once. A return Type the call has not solved is read
off the body while matching, so it is not read again.

Where a literal's answer is measured, every candidate is probed, and the answers choose among those that fit
(`chooseByAnswers`). The one whose declared answer every other one takes is selected, whatever order the entries are
written in. An entry answering `Number` written before one answering `Integer` leaves the Integer entry selected for a
body answering an Integer. Entries declaring the same answer are told apart by the order they are probed in. Where no
entry's answer is taken by all the others, as `Integer | String` beside `Integer | Boolean`, the call is refused as
`ambiguous-overload-answer`. Its Helps write each entry's answer as the literal's `-> Type`, or as a literal calling
a named Function in its place. That literal names its Parameters apart from the name it calls, so none shadows it.
The refused call answers an Error, so its answer is measured against nothing. The refusal waits with the candidate's
own reports, so a Namespace a value call does not commit reports nothing. A candidate whose declared answer takes the
answer of one that already fits can not be the narrowest, so its body is not read (`dominated`).

Each reading of a literal reads the calls in its body again, and those read their own literals. A literal reads the
same under the same Parameter Types wherever the bindings around its call that its body reads hold the same Types.
So its readings are kept per Program, keyed by the spelling of those Types and checked against the Types themselves
(`sharedReadings`). Where each binding a literal reads has one Type per reading around it, nested calls add reads
level by level rather than multiplying them. A hoist shares nothing, since a name it misses may arrive before it
ends.

That has a limit. A literal reading the Parameters of several enclosing literals, each read under several
Parameter Types, has one context per combination of their Types, and the combinations multiply with the depth.
Each needs its own reading, since what the body answers may differ in each. Choosing an Overload through nested
literals is exponential in that depth in the worst case, as overload resolution through nested Function literals is
in general.

A literal inside another Argument, as a Record member, a List item, a Case payload or a Match arm, is no Argument and
takes no Types from the call. It reads the same against every candidate, so its report is never held, and it
reports whichever candidate is selected. Its Help reads its body once per Scope it stands in.

The hold belongs to the call probing. A call nested in an Argument reads at positions of its own, which no probe
of the call around it tags. So it reports its own literals whatever the call around it selects.

A `::` call holds what each Namespace's probe of its literals reported. Where `resolveMethodInvocation` commits one
Namespace, the winner reads its literals again, so the hold is dropped. With no winner, or several, the hold stands
beside the refusal. `providedNamespaceMember` only asks whether each provider fits, so it drops what the selection
answers. Only literal reports are held: an Argument's first enrichment reports directly, and the typer never enriches
it again.

### Refused calls

A call that resolved to nothing reports its own refusal. Its Arguments are still read, so rename and hover reach
them, under the reading mode `refusedCall` (`Enrichment.forRefusedCall`). There a Function literal with no Function
at its place keeps Error Types and reports nothing. A member path with no Root Type is silent too, and so is a step
off a Type Parameter. A bare Case no position decides reads as at an Error position.

The mode reaches whatever the Argument holds, such as a Case's payload or a written container's members. A call
inside the Argument reads its own Arguments outside it (`outsideRefusedCall`), and so does a literal's body.

These readings set it:

- the final reading of a refused call's Arguments, in `enrichMethodInvocation` and `enrichFunctionInvocation`;
- a lone signature's match where the Arguments do not pair, and `readLiteralsByPlace`;
- a question about an Argument asked away from its Parameter (`enrichOnce`), and a refusal report's reading
  (`writtenArgumentTypes`);
- an Argument at a refused Parameter (`typerRefusingErrorPlaces`), below.

### Arguments at a refused Parameter

A Parameter whose Type is an Error was refused where it was declared, so an Argument passed to it stands in a refused
place. An Argument that reads its position, a bare Case, a member path or an unannotated Function literal, is read
there as a refused call's Argument is (`typerRefusingErrorPlaces`). So `take(#Red)` and `take(.price)` report only
the Parameter's `unknown-type`, not `ambiguous-case` or `path-without-context`. A Case no Choice declares is still
`unknown-case`, and a mistake in a literal's body is still reported.

The final reading finds the place on the position the winner read the Argument at, whose Type is the Error. So
only the candidate the call commits decides it. Any other Argument is typed once for every candidate. It reads no position, so it keeps its own reports.

### The no-matching-overload report

`overloadRefusalReport` builds every `no-matching-overload` report, whether the call is a `::` call, one member of
a Union receiver's dispatch, or a `Namespace.method(…)` call. The one exception names a combination of Union
Arguments' members; see "Union Arguments". What each candidate refused is not recorded while
candidates are probed, since a call that resolves also probes candidates that fail. `refusedCandidates` matches
every candidate once more for the report. Each match stops at its first refusal, where that candidate's probe
stopped, so every Argument it asks about answers from the typer's cache. An unannotated Function literal is read
again, and what that reading reported is thrown away.

The report leads with the closest candidate (`closestRefusal`): the one that answered the most Parameters before
refusing. At the same depth a refusal over a Type beats one over a label, since labels are compared first. Ties go
to the candidate declared first. A candidate whose Parameters the Arguments could not be paired with refused the
call's shape. If every candidate did, the report says how many Arguments the call passed and of which Types, and
names any label no candidate declares (`unknownLabelEvidence`). Those Types are read inside the refused call
(`forRefusedCall`), so a Function literal no Parameter was paired with takes no Types and reports nothing.

Otherwise the primary label names the refused Argument and what it is. An Argument whose Type holds an Error could
not be read, and the label says so, unless its only Errors are holes for the Functions refused as values it holds.
Such a hole is reported where it stands, so the label describes the Type with it, as the validator does. Each
Argument is judged by its own Type before any hole is made (`holdsOnlyHoles`), so an Argument beside a refused
Function is still unreadable when it holds an Error of its own. A secondary label at the callee says what the
closest candidate takes there. A label mismatch is reported without asking the Argument's Type, which was never
read. A Type mismatch adds notes about a refused Record member, a write into an undecided slot, or a Future where
its value is wanted. The data for the `complete` Quick Fix is carried only for a written Argument, never a
receiver, because `complete` takes the whole chain behind it.

Before either, `argumentsInOtherOrder` checks whether two Arguments fit the closest candidate the other way round,
labels moved with them. Only a swap that fixes the call, and that writing the labels alone would not fix, counts,
and only when exactly one pair qualifies.

Each candidate gets a note with its signature (`candidateNote`). A clause says how the call disagreed with it,
unless that is what the labels already say. Candidates refused the same way as the closest one, or refused by
arity, add no clause. At most five notes are listed (`listedCandidateNotes`), the closest candidate always among
them, followed by a count of the rest.

A derived `is`, `isNot` or Printable Method answers only where no written Namespace declares the name. When a
Namespace declaring the name replaced it, `replacedFallbackNotes` says so, since nothing in the signatures shows
it.

### Union receivers

A `::` call on a Union receiver first looks for a Namespace covering the whole Union, such as `Ordering`, which
takes precedence. Where none resolves the Method, or the covering Namespaces' Overloads refuse the Arguments,
`resolveUnionMethodDispatch` in `unionDispatch.ts` resolves the Method once per member. The call is valid only when
every member resolves unambiguously, and its Type is the Union of the branches' return Types. With a covering
Namespace in hand, a failure reports the Arguments against the receiver as written. Naming one member, such as
`Optional#Value`, would name a Case the author never wrote.

The Invocation's shared Argument Nodes are read where the last branch read them. An Argument that reads its position, an unannotated Function literal or a member
path, also gets a copy per branch (`contextualArgumentsForBranch`). The emitted dispatch hands each branch its own
copy, so `(item) { <- item::label() }` calls each member's own `label`. A body that does not compile against one
member's Method is an error about the call. A fault every branch shares is reported once, because Diagnostics deduplicate.

Each branch may leave a Type Parameter of its own Method unbound, so `dispatchedInvocation` reports them once every
branch has settled, each name once per call, whatever order the members stand in (`unboundToReport`). One a
branch's Method takes a witness for is always reported, since the branch would run without one. Any other is
decided where a branch calling the same Method binds it. That is how the Cases of a generic Choice share a binding.
On a `Res<Integer, String>` receiver, the branches of `#Ok` and `#Bad` bind the `T` of
`namespace Joined<T> for Res<T, T>`, and the payload-free `#Pending` holds no `T` to run with. Any other
unbound Type Parameter is reported, as in `count(either)` where only the `List` member's Overload is generic and an
empty List binds nothing.

A branch is the call its member would make, so `settledCase` gives it what `resolveMethodInvocation` gives a direct
call: the Overload's selection Diagnostics, a generic Choice's equality descriptor, a provided Method's Protocol, and
a Record's routed members (see "Records that route their members").

A member that is a Case of a generic Choice, such as `Box<String>#Empty`, is resolved as a receiver of that Type is.
Its Type Arguments bind the Type Parameters its payload leaves out, so `namespace Boxes<Item> for Box<Item>`
passes the witness for `String`; see "Receiver Type Arguments". They are read through the Namespace's own target,
so the calling Module needs no name for the Choice.

A Namespace whose target's Case of the same tag names another application covers no member, as it covers no
receiver; see "Namespace targets" in `packages/compiler/src/helpers/DEVELOPMENT.md`. So a Namespace `for
Box<Integer>` answers no branch for `Box<String>#Empty`. Resolving every branch against its application instead
would refuse a call whose Cases bind a Namespace's Type Parameters differently, such as `flatten()` on a
`Result<Result<Integer, String>, Integer>`, which each Case answers on its own. The Notes of an `unknown-method` on
a Union read each member the same way (`answersFor`). A refusal also names each Namespace in scope that declares
the Method for another application of the receiver's Choice (`otherApplicationNotes`), since the reader sees it
declare the Method. It names each once, by the first member it turns away, and a target with Type Parameters as one
the value is not. The member stays the branch's runtime test, and each branch
records whether its Method takes a witness (`takesWitnesses`), for the validator's comparison of branches.

At runtime `dispatchMethod` takes the first branch whose member Type the receiver matches. That match is open, so
`{ width: Integer }` accepts a `{ width: Integer, height: Integer }`, and each branch must come before the branches
that would swallow it. "Strictly more specific" is a partial order, which a `sort` can not apply, since it compares
only the pairs its algorithm reaches. `orderDispatchCasesBySpecificity` places each branch after every branch
strictly more specific than it, walking in declaration order to keep the rest stable. A Type Parameter or Unknown
member matches every value at runtime (`isRuntimeCatchAllType`), so it goes last, and two of them make the call
`undispatchable-method`.

### Union Arguments

A Union-typed Argument that no Overload takes whole dispatches by member, as a Union-typed receiver does. Splitting
is tried where a receiver of one member Type finds no candidate: a receiver that is no Union, in
`resolveMethodInvocation`, or one branch of `resolveUnionMethodDispatch`. So a Namespace covering the whole receiver
comes first, then the receiver's members, then the Arguments' members. Every call that resolved without splitting
resolves the same way. In `number::subtract(half)` with `half: Number`, no `Integer::subtract` takes a `Number`, so the
Integer branch splits the Argument into an Integer and a Rational. Each other branch of the Number does the same.

`splitArgumentsOf` in `argumentDispatch.ts` splits every Argument whose Type, as the typer gives it, is a Union
without an Error. It reads the members with `flattenUnionMembers`, as a Union receiver does, so a Choice splits into
its Cases. A Type Parameter, Unknown or Error Argument is no Union. A Case construction and a member path take their
Type from the Parameter, and a Function literal is no Union, so none of them splits. Where an Argument splits, every
Argument the typer types once is read there, before any combination is probed. A combination's probe may be dropped,
and an Argument's first reading is where it reports, so a reading held with the probe could be lost.

`resolveArgumentDispatch` resolves the call once per combination of the split Arguments' members, the first
Argument's member changing slowest. `typerSplittingArguments` answers each split Argument's member, and every other
Argument as the call's typer does. A combination is resolved as a receiver member's branch is (`resolvedBranches`),
so Namespace selection, Overload selection, specificity, witnesses and omitted Parameters all come from the existing
paths. Every combination is probed, its Diagnostics collected, before any is committed:

- Where every combination resolves, each settles as a branch does (`settledCase`), and its probe's Diagnostics are
  reported. The call's Type is the Union of the combinations' return Types, merged as the receiver's branches' are.
- Where none resolves, splitting answered nothing. The call's own refusal of the whole Union stands, so
  `1::subtract(flag)` with a `String | Boolean` is refused for the `String | Boolean`.
- Where some resolve, the call is refused once, as `no-matching-overload` (`reportRefusedCombination`). The first
  combination no Overload takes is named, in the order the combinations are probed in, the receiver's members first.
  The primary label is on the split Argument to blame and names its member (`blamedArgument`). That is the first
  whose member no resolving combination holds, so no Overload takes it whatever the other Arguments are. Where each
  member is taken beside some others, no one Argument is to blame. The primary label then sits on the Method's name
  and says the combination is refused. A secondary label names the receiver's member where the receiver is a Union,
  and each other split Argument's. One Note says which combinations the receiver's member does take. Another counts
  the call's other refused combinations, the later receiver members' among them, asked silently
  (`refusedCombinationsFor`). The Help asks for a `match` on the Argument to blame, or on each split Argument in
  turn.
- A combination that several Namespaces answer is refused as a call with those member Types would be:
  `ambiguous-namespace`, or `undecided-receiver-type` for a receiver with an undecided slot. The message and the
  labels name the combination's members. A specifier holds for every member of the receiver and of each split
  Argument, so the Help offers one only where the whole call compiles with it, tried with the call's own typer
  (`compilesEverywhere` in `ambiguousNamespaces.ts`). That try reads under the `whatIf` mode, so an ambiguity it
  meets again tries nothing. Otherwise the Help asks for a `match` on the values the branch tests, and names the
  Namespace inside that arm.

Where a Namespace covering the whole Union receiver declares the Method, as `Optional` does for
`held::value(defaultingTo half)`, no refusal of the split is reported (`covered`). The covering Namespace's refusal
of the Arguments is, against the receiver as written, as it was before Arguments split. A refusal of the split
would name the Case `Optional<Integer>#Value`, which the author never wrote.

A call that would dispatch over more than `maxDispatchCases` combinations, 64, is `too-many-dispatch-cases`. The count
is the receiver's members, one for a receiver that is no Union, times each split Argument's. It is asked before any
combination is probed, since each is a full probe of the Overloads, and the emitted code carries one branch per
combination at the call. A call over the limit may hold a wrong Argument rather than too many members. So
`eachArgumentFits` first asks whether each split Argument has a member some candidate takes, with the other split
Arguments read as an Error, which every Parameter takes. That is one probe per member. Where an Argument has none, no
combination could resolve, and the call's own refusal of the whole Union stands.

A branch lists the member of each split Argument it is for in `argumentMembers`. A receiver that is no Union is not
tested, so its branches carry a null `memberType`. A test of the receiver's own Type would pass every value, but
`isValueOfType` would still walk a List's items to say so. The emitted forms read the null as no receiver test; see
"Union Method dispatch" in `packages/runtime/DEVELOPMENT.md` and "compile-union-dispatch" in
`packages/compiler/src/optimiser/DEVELOPMENT.md`.

The order generalises `orderDispatchCasesBySpecificity` (`dispatchCaseIsMoreSpecific`). The receiver's member decides
first, as it does at runtime: the branches of one receiver member take every member of each Argument between them.
Among the branches of one receiver member, a branch comes first where each Argument's member is at least as specific
and one is strictly more. That is the componentwise order, and it places the most specific match first, since every
combination has a branch. A receiver member that takes the Arguments whole has one branch, which tests no Argument.
Each Union a dispatch tests may hold one runtime catch-all at most, the receiver's or a split Argument's. Two in one
Argument make the call `undispatchable-method`, labelled on that Argument.

The validator compares two branches at the one place they are told apart by: the receiver, or one Argument
(`tellingPlace` in `packages/compiler/src/validator/dispatchOverlap.ts`). It reports there what it reports for a
receiver's branches. Two branches apart in several places are met through the pairs apart in one, since each place's
members are tried for every member of the others.

A payload-free Case matches a Parameter of any application of its Choice, since matching reads payloads alone. So the
member `Box<String>#Empty` reaches an Overload taking a `Box<Integer>` that is written first, as a value narrowed to
`Box<String>#Empty` by a `match` does. Both `#Empty` members then reach one Overload, and their branches make one
call.

Static Methods and free Functions do not split their Arguments. A `Namespace.method(…)` call or a call of a Function
with a Union-typed Argument no Overload takes is refused as before. Splitting there is a follow-up: those calls take
no receiver, and `resolveFunctionInvocation` builds no `dispatch`.

Splitting makes more bodies compile, and that can change which candidate a Function literal selects in the call
around it. A literal is read against each candidate in turn, and the first whose body compiles is selected (see
"Literals a candidate does not fit"). In `true::apply((x) { <- x::f(u) })` with `u: Integer | Boolean`, `apply` takes
a Function of an Integer before one of a String. No `Integer::f` takes the Union whole, so the first reading used to
be refused, and the String entry was selected. Now `x::f(u)` splits, the first reading compiles, and the Integer
entry is selected. That is the probe order doing what it says, and it is accepted rather than worked around.

A split call reads a Function literal Argument once per combination, so nested literals cost time exponential in
their depth. A Function literal holding a call that splits `Integer | String` again, nested eight deep, enriches in
0.33 s, ten deep in 2.35 s and twelve deep in 19.9 s: about three times as long per level. Union receivers already
grew the same way, to 0.15 s, 0.71 s and 5.5 s at the same depths. Bringing either down is a follow-up.

### Two nesting levels

An Overload may have an entry for a carrier and one for the value it holds. `Optional::is` takes an
`Optional<ItemType>` beside an `ItemType`, so on an `Optional<Optional<Integer>>` a written `#Empty` fits both the
receiver and the Optional it holds. The entry for the whole carrier is written first, so `nested::is(#Empty)` asks
whether the receiver is empty. `reportAmbiguousNestingLevel` warns with `ambiguous-nesting-level`, offering the
holding Case around the Argument or an annotated Constant.

It recognises the shape, not the names. The selected entry takes the receiver's own Type, compared both ways.
Another entry of the same Overload takes what one of that Type's Cases holds, and the value the call built reads at
both levels. A refinement ladder also lets two entries accept one call, but both entries ask about the same value,
so it is not this trap.

The written Argument's Type is compared rather than whether an entry accepts the call. An Argument an entry can not
read types as Error inside, and an Error matches anything. That comparison runs before any entry is probed, because
each probe is a full match and solve, and most calls never warn. `nestingLevelProbes` counts the probes, so
`tests/enricher.spec.ts` can hold the cost without a clock. The check relies on the order the standard library
declares the entries in; see "Why bodies look the way they do" in `packages/standard-library/DEVELOPMENT.md`.

## Dead fallbacks

A `defaultingTo` Argument is worth writing only where the call could come back empty without it. A proof the caller
holds can take that away: `nonEmpty::firstItem()` answers an Integer, so the fallback in
`nonEmpty::firstItem(defaultingTo 0)` is never read. The library can not refuse that call itself, since a
refinement adds Methods and hides none, so `fallback-never-used` is a Warning raised here. The label is
`fallbackArgumentLabel`, matched by name alone, so a Program's own Namespace following the convention is read the
same way.

`bareAnswerWithoutFallback` asks the same resolver the call went through what the call answers with the Argument
struck out. Whatever entry the bare call reaches is what the fallback is measured against, so no per-Method
knowledge is needed. A probe that selects nothing, reports an error or answers an Error says nothing. Neither does
one that still answers a Case of the builtin `Optional`, since the fallback then has an empty answer to stand in
for.

Two more checks keep the Warning true:

- A probe that lands on the entry the written call selected says nothing. A `defaultingTo` Parameter with a default
  value is filled in by the callee, so striking the Argument reaches the same entry. The written Argument is then
  read at run time.
- The question is asked a second time with the caller's proof erased (`trial.erasingProofs()`). The receiver is widened
  to its base, and no written value is admitted to a refinement. If the call answers bare even then, the proof was not
  what made the fallback dead, and dropping it could change which entry runs. The Warning stays silent.

Both probes hold everything aside. Their Diagnostics are dropped and nothing they read is kept, so an Argument
stays typed by the resolution the Program committed to. They read under the `whatIf` mode (`asWhatIf`), so a nested
call with its own `defaultingTo` is not probed again from inside, which would double the work per level and report
nothing.

## Refined Aliases and predicates

`type NonZeroInteger = Integer where @::isNot(0)` declares a checked refinement. The Type the Alias answers is the
evidence every value of that name carries.

### Reading a refined Alias

A refined Alias and the Namespace answering its predicate may name each other: `NonZeroInteger` asks Integer's
`isNot`, and `namespace Integer` declares a `divide` taking a `NonZeroInteger`. So resolution splits in two.
`resolveTypeAliasStatementSkeleton` resolves everything but the predicate and returns a Refinement with
`conjuncts: null`. It is registered once and shared by reference, and the predicate is written into it in place
once read (`pendingRefinementIn`). Every refusal that needs no predicate is decided in the skeleton, so a broken
clause never hoists as a Refinement.

A generic refined Alias, such as `NonEmptyList<Item>`, is a Generic Alias around its Refinement, and a use site
applies its Arguments through the wrapper. Its Type Parameters are in scope as opaque uses while the predicate is
read (`refinementPredicateScope`). So a predicate about the items, such as `@::contains(0)`, fails ordinary type
checking, and the conjuncts that survive ask nothing a Type Argument could change.

`resolveRefinementConjuncts` reads the predicate with `@` bound to the base as a Constant. While hoisting, a
Diagnostic means "not yet": nothing read with one is kept, since the reading may report `unknown-method` for a
Namespace that has not hoisted. The final fill reads it once more and keeps what it reads. A refused clause leaves the
Alias meaning what it would without one, keeping a generic Alias' wrapper.

A refinement may be written on an Integer, a Rational, a String, an applied List or an applied Dictionary
(`isRefinableBase`). A bare `List` never reaches it, since an annotation refuses it (`wrong-type-argument-count`). Each base is a promise, because
every Method the base answers a refinement of it answers too.

A predicate is a conjunction of leaves, flattened: `@::isPositive()::and(@::isNot(1))` is two conjuncts, and so is
its mirror image. Assignability between refinements is therefore set inclusion (`extractPredicateConjuncts`). A
leaf is one Method call directly on `@` with literal Arguments. A chain such as `@::trim()::hasCharacters()` would
need the evidence of the intermediate value, and a computed Argument would need evaluating.

### Predicate aliases

A leaf is stored as the question it asks rather than as it was written (`resolvedConjunct`). A Method answering a
Boolean whose whole body is one call on `@`, optionally negated, is a predicate alias of that call.
`Integer::isZero` is `@::is(0)`, and `List::hasItems` is `@::isEmpty()::negate()`. `isLessThanOrEqualTo` is
`isGreaterThan` negated over the Argument it forwards. So `@::isZero()` and `@::is(0)` are one leaf, and the
contrary of any leaf is the same leaf with `negated` flipped. No table names Methods as each other's contraries;
the bodies say it, and a Program's own Methods of that shape are read the same way. The written spelling rides
along for Diagnostics and decides nothing.

`derivePredicateAliases` reads a Namespace's Methods as it reaches Scope, before anything reads the pending predicates
that may name them. A refinement written on an alias then resolves with the alias known. The bodies are enriched
silently, which answers which Namespace each call lands on; the real enrichment later reports. Candidates are found by
shape first, so a Namespace without such Methods costs one walk of its names. `deriveProvidedPredicateAliases` reads a
Protocol's provided bodies the same way, with `@` as `Self` bounded by the Protocol. Such a leaf records no Namespace,
and the witness that reaches the Method fills its own in.

One shape is read, the canonical form: `<- @::method(…)`, with an optional `::negate()` that must resolve to
`Boolean`'s own `negate`. Nothing else proves anything. An `if` answering a written Boolean in each branch is an
ordinary body, and so is a call written the other way round, such as `<- other::isGreaterThan(@)`. One reading per
meaning keeps a proof from hanging on how a body happens to be spelled. The Case test of "Case tests" is the
canonical form a Choice's question takes.

Each Argument must be a literal or a Parameter forwarded whole. A Method with a defaulted Parameter is not read, because
a template slot is a declared position while a call site counts written Arguments. A body that names a Namespace not
hoisted yet, or a refinement whose predicate is pending, is unresolved and offered again once the hoist has read every
declaration.

`writePredicateAliases` collapses each candidate to the primitive it names, however many Methods stand between. It
writes the result onto the Method Type every use site already holds. A target in the same declaration is collapsed
first, so declaration order decides nothing. Methods written as each other's contraries form a ring and stay
primitive (`cyclicCandidates`), as does a leaf naming the very Method it was read from. A target collapsed
elsewhere is folded in from what it recorded, and `collapsedLeaf` follows the rest at the call. An Overloaded
Method ends the walk, since a leaf's scalars can not choose an entry.

A Rational receiver spells its leaves one way (`forNumericBase`). `@::isNot(0)` and `@::isNot(0/1)` are one
question, so every bare run of digits becomes `n/1`, and the covering `Number` is spelled as `Rational`. The
receiver decides it, after any alias is substituted, and a Program's own Namespace over a Rational keeps its
spelling.

### Opaque predicates

A refinement's leaf whose Method is written in Essence but in no canonical form is related to no other question.
The refinement still works: a written value is checked by running the Method, and an `if` calling the Method itself
proves it. But no other condition does, and no other refinement is compared with it. `isOpaquePredicate` asks that
of the entry the leaf resolved to, and `reportOpaquePredicate` raises `opaque-predicate`, an Information, on the
leaf in the `where` clause. The refinement is where the Method becomes a predicate, so that is where the note
belongs, once per leaf.

`derivePredicateAliases` marks the entry `opaquePredicate`, and only in a Program (`declaredInProgram`). The
standard library's own questions of their own, such as `isOneCharacter` and `isEven`, are primitives the literal
evaluator knows, and the loader refuses any Diagnostic. A comparison the base's ordering answers is never opaque,
whatever its body says, because the ordering's law relates it (`ORDERING_LAW_METHODS`). That covers `Integer`'s
entries over a Rational bound, which are written backwards.

## Distinct Types

`type UserId = distinct Integer` declares a new Type rather than another name for `Integer`. It is a Refinement
carrying `distinct: { identity }`, so it reuses every rule a refinement already has. A `UserId` flows into
`Integer`, keeps every Method and erases at run time. Nothing flows into a `UserId` but a value carrying its
identity (`carriesIdentityOf` in `types/algebra.ts`), and the identity follows the Choice rule: the declaring Module
and the name. A `where` clause composes as on any refinement, on a base that takes one.

The constructor is the only door. A call whose callee names a distinct Type, `UserId(42)`, is typed as a call of a
Function from the base to the Type (`distinctConstructorOf` in `distinctTypes.ts`), so every Argument rule applies.
It takes the base, plus the `where` clause as a plain refinement nobody declared (`constructedFrom`). A generic
Type's Type Parameters infer from the Argument, from the expected Type, or from Type Arguments the call writes. A
value of the name wins over the constructor, as anywhere a name is read, but a Namespace does not. A literal at an
annotation builds nothing: `admittedTypeOf` refuses a distinct Type, and `distinctEvidence` offers the
constructor.

A distinct Type binds an open Type Parameter as itself at any depth, where a plain refinement unwraps to its base
at the outermost level. So `id(userId)` answers a `UserId`, and `pair(userId, orderId)` over one `T` is refused. A
generic one stamps its own Type Parameters as `typeArguments`, so `Id<User>` and `Id<Order>` differ even though
neither names `Of` anywhere in the base.

`Self` is the receiver's own Type. `userId::is(orderId)` reaches `Integer`'s `is`, which takes any Integer. The
requirement it answers takes `Self`, and for a distinct receiver that is the distinct Type
(`refuseForeignSelfArguments`). A literal is refused too, as `userId::is(42)`, since a literal builds nothing. A
Namespace written for the Type itself is more specific than its base's, so it wins dispatch and its Parameters say
what it takes.

A distinct Record, `type Meters = distinct { value: Rational }`, keeps its members (`memberView`), updates with
`with` into itself, and still passes where its plain shape is asked for. Unlike every other distinct Type it is
tested at run time. Erasure turns it into a Record carrying `distinctIdentities`, outermost first, and the
constructor tags the value with the same list (`DistinctRecord` in the Simplifier). So `case Meters` is a Matcher,
while `case UserId` is refused by `refinement-as-matcher`: every `Integer` would pass. A Match on a distinct Type
of a Union sorts the value by the base's members (`matchedView`), since that is what reaches run time.

## Capabilities

A capability is something a host hands a Program, such as its terminal. `from host { terminal }` in the import block
binds `terminal` for the whole Module. The Parser reads `from host` as a `HostGroup` (`hostGroupAhead` in
`parser/descent/hostWord.ts`). `host` is an ordinary name everywhere else, so a Module may still declare one.

`bindHostImports` in `capabilities.ts` binds each entry as a Constant of its capability Type. `capabilityTypes`
says which Type each host name has, and the library Module that declares it. Both the single-file enrich and the
linker call it before the Module's own declarations. A name the host does not offer is `unknown-capability`, and a name bound
twice is `duplicate-import`. A capability name read in a Module that never named it is `unknown-name`, with a Help
that writes the import (`reportUnimportedCapability` in `unknownNames.ts`).

A Type a library Module declares, such as `Randomness`, comes with its Namespace. The Namespace is bound under a
key no source can spell, `$host_Randomness`, and marked `libraryConformance`, so a call is emitted by its own name.
So `random::drawInteger(…)` resolves in a Module that never imported `Randomness`. A Module that imports the Type
too reaches one Namespace through two keys. `dropImportedHostNamespaces` keeps the imported one, which shares the
hidden copy's `methods`. The linker binds the host group before the Module's imports, so this happens where the
Namespaces are gathered rather than at binding.

A capability Type adds no Type kind. It is a distinct Record of Functions in the standard library, exported opaque.
`Terminal` holds `write`, `readLine` and `readAll`, and only `Terminal.es` reads them. Its Methods, such as `print`
and `ask`, are Essence bodies over those three. `Timer`, in `Async.es`, holds `sleep`. The combinators `within`,
`race` and the pausing `attempt` wait on the host's timers without one, so a library body never needs a capability.
The pausing `attempt` is native for that reason. `Clock`, in `Time.es`, holds `now`, which answers an `Instant`, and
`Clock.frozen(at:)` builds one in Essence. `Http` holds `send`, and its six verbs are Methods written on it.
`Http.answering` builds one in Essence, from a Function a test writes, since `Http.es` is the one Module that may.
`Files` holds six Functions, one per Method. `Files.holding` is native, because its store is state a write changes.

`enrichIdentifier` marks a read of a host name with `host: true`, from the declaring Scope's `hostNames`. The
Rewriter emits it as `$host.terminal`, a member read on the runtime module `Host`. That module's `terminal` is a
live binding, which `withHost` swaps for the length of one call. So another terminal can be handed in without
compiling again. The standard one writes through `writeText` and reads through `readInputLine` and
`readInputRest`. The test runtime hands each test a recording terminal. See "Test doubles" in
packages/runtime/DEVELOPMENT.md. A Module that names no capability never reads `$host`, so its bundle carries no
`Host` module.

A test or a suite hands the host a capability of its own with `with { http = fake }`. `enrichTestHost` in
`testHost.ts` reads each value in the Scope the item stands in, behind the `test-host` barrier, and holds it to the
Type the name binds. A Module need not name the capability itself, since the code that reads it may be in a Module it
imports. The Rewriter emits the item's Function inside `withHost`, so every read of `$host` during the run sees it.
`capabilityOf` walks up to the Program's Scope for a Type the Prelude declares, since a test's Scope declares none.

### What a test printed

`printed` in a test's body is a `String`: what the body has printed so far. `printingScope` in `printed.ts` binds it
on a child of the body's Scope, so a test's name, rows and generators never see it. A name the Module declares wins,
and then nothing is bound. `enrichIdentifier` marks a read with `printed: true`, which the Rewriter emits as
`$testing.printed($context)`. A benchmark records nothing while it times its body, and a terminal handed in with `with`
on the test or a suite around it takes the output. The Scope then carries that reason, and a read is
`misplaced-printed`. Outside a test's body the name is `unknown-name`, with a Note that says where it is read.

A Module reads the standard `http` as `$host.http ?? Http.standardHttp`. `Host.ts` holds only a double for it. So
a bundle links `Http.ts` only where a Program names `http`, which keeps the test result cache's check of that link
true. `files` falls back to `Files.standardFiles` the same way. A test links `Files.ts` for its store, so the cache
learns of the host's files from `hasTouchedHostFiles` instead.

A Module can also define a capability the JavaScript host fills, by writing its Type: `from host { storage:
KeyValueStore }`. The Type must be a Record, distinct or not, the Module declares or imports. The entry is bound by
`bindDefinedCapabilities` in `definedCapabilities.ts` once the declarations are hoisted, so the Type may be declared
further down. A Type written for the host's own name is `capability-type-written`, and one that is no Record is
`capability-not-record`. The name lands in `hostNames` like the host's own, and in `hostTypes` with its Type, which
`capabilityOf` reads for a test's `with`. The typed Program carries them as `definedCapabilities`. The linker
refuses two Modules that define one name with two Types, as `capability-type-mismatch` in
`modules/definedCapabilities.ts`.

The Rewriter writes `$local.defineCapability("storage", …)` at the head of such a Module, with the Type's
Descriptor. The runtime module `boundary/local.ts` builds the host's object against it, so a bundle checks the
object as the client would. A read emits `$host.definedCapability("storage")`. The standard host defines nothing,
so the CLI refuses such a Module in a plain bundle as `missing-capability`. A test passes one in with `with`, and a
test that does not stops where it reads it. A defined capability is not refused in a value, since a Module builds
one as freely as any Record.

A capability travels only as a Parameter or a top-level Constant. `storedCapabilities.ts` refuses a List,
Dictionary, Record or Case literal with one among its own parts, as `stored-capability`. A part that is itself a
container was refused where it was built, so a nested literal is reported once. A call whose answer holds a
capability none of its inputs held is refused too, which catches a generic Function that wraps its Argument.
`resolveType` refuses a written Type the same way: a Record member, a Case payload member or a Type Argument
naming a capability. A Function Type's Parameters hold no value, so `(_: Terminal) -> {}` stays free.

## JavaScript imports

`from javascript "./slug.js" { slug(_ text: String, separator: String = "-") -> String }` calls a function a
JavaScript file exports. Each entry is written as a Function's declaration, with labels, defaults and a return
Type, and no body. An entry can answer `Future<T>`, and the export then answers a promise.

`withJavaScriptFunctions` in `parser/javascriptFunctions.ts` turns each entry into a top-level Function, marked
`javascript: true`. Its body hands every Argument by position to a hidden binding, `$javascript_slug`. No source
can spell a `$`, so nothing shadows it. A `_` Parameter is given the internal name `$argument0`, so the body can
pass it on. The parser itself leaves the entries alone, so the formatter prints what was written. `enrich` and
both graph builders apply the desugar, and a Program that has the Functions already is answered unchanged.

`bindJavaScriptImports` in `javascriptImports.ts` runs once the declarations are hoisted. It reads each entry's
Function Type and binds the hidden name to the same Type without labels. The Scope keeps the groups as
`javascriptImports`, with the file's path resolved against the Module's, and the typed Program carries them. So
labels, defaults and every check are those of an ordinary Function, and nothing else in the Enricher knows.

The Rewriter imports each export under `$javascript_slug$export` and wraps it once with
`$local.importJavaScript(export, descriptor, "slug")`. `boundary/local.ts` builds the wrapper with the
interpreter, so every Argument goes out as JavaScript and the answer is checked against the declared Type. An
answer of another Type throws an `EssenceMarshalError` that names the entry.

The graph builder reads each file, so `hashGraph` and a watching host see an edit to it. A specifier must be a
relative path, or it is `invalid-module-specifier`. A file that can not be read is `module-not-found`. An export the
file does not have is found by esbuild while bundling; `bundleErrorsToDiagnostics` reports it as
`javascript-export-missing`. A bundler plugin hands the import to the app's own bundler, which reports it there.

An entry declares no Type Parameters, Overloads or Patterns. A lazy Parameter is evaluated at the call, since
JavaScript has no way to ask for it later. An entry nothing calls is `unused-name`, with a Help that removes it
from its group.

## Contract goals

`essence test --contracts` turns each Method a Module's Namespaces declare into a property test, a goal.
`contractSuite` builds them. A goal generates the receiver and each Argument from the declared Types and calls the
Method. It expects the answer to hold every conjunct its return Type promises. A goal that throws fails. So an
entry whose return Type refines nothing still gets a goal, since a signature declares the Method total over its
domain.

A Method written in Essence already has its answer checked against its return Type. The goals matter where that
check can not see: a native binding, and a `Generatable` conformance that builds a value its own Type refuses.

The goals stand in a synthetic suite named `contracts`, beside the `examples` suite. An `@example` is written in
a comment, so it becomes parser Nodes; a goal is written nowhere, so it is built as typed Nodes. `testsSectionOf`
appends the suite after the written tests are enriched, so every written item keeps its manifest index. The goals
read the Scope the implementation filled, so a helper a test declares is not a goal's business. A written suite
named `contracts` is refused (`refuseReservedSuite`), since it would share the goals' identity, and with it their
stored counterexamples and seeds.

Only the Methods a Namespace statement itself wrote get goals. The Scope answers the merged Namespace, which a
second `namespace X for T` extends, so goals per statement over the merged table would repeat an inherited
Method. The standard library's Methods get their goals when its own test run compiles them.

An entry gets no goal where:

- Its signature mentions a Type Parameter. Its contract speaks of every instantiation, and the generated values
  come from one. This skip is silent, since no conformance could make the entry eligible.
- A Parameter's Type can not be generated, or the call does not typecheck.
- A conjunct of its return Type can not be rebuilt as a check. A goal under the Method's name claims the whole
  contract, so it never checks half of it.
- It answers a `Future` or a `Started`. The goal's call would be a bare Statement, which `unused-future` reports
  where no edit can answer it. Proving anything would mean completing the call and performing its effect.

Building a goal is speculative, since generating values and rebuilding the call report about code nobody wrote.
Each goal is built in a trial of its own, and the first message it collected becomes the skip's reason. An
internal error while building a goal skips that goal rather than failing the compile. `reportSkippedGoals`
reports the skips once per Namespace, as the Information `ungeneratable-contract`, and offers the `Generatable`
help only where a generation failed.

Without conjuncts, the goal's body is the call as a bare Expression Statement. A Constant nothing reads would be
dropped by `eliminate-dead-code` wherever the call is pure, and the goal would pass without running the Method.

## Builtin order

`stdlib/order.ts` states the order of the three builtin tables. A declaration is enriched into its Scope, so without
these lists a name's position would follow the order the standard library's file names sort in. `inBuiltinOrder`
in `stdlib.ts` sorts each finished table against its list, and an unlisted name follows the listed ones in the
order it was declared.

Completion lists a shared Method name once, under the first Namespace in the member order that declares it. The
enricher searches the Namespaces in that order too, and a Diagnostic names the searched Namespaces in it. The
order never decides what a call resolves to: two Namespaces declaring one Method name are separated by how
specific their targets are.

So a Namespace comes after every Namespace it narrows: `NonEmptyList` after `List`, and `PositiveInteger` after
`NonZeroInteger` and `NonNegativeInteger`. A receiver meets the general Namespace first, and the narrower one adds
its extras. Where a Namespace shares no Method name with those before it, its place only decides where a reader
finds it. A Choice whose Methods are all derived is such a Namespace. `builtins.spec.ts` holds the Method names
`Dictionary` shares with the Namespaces before it, which no value reaches together with it.

The Type order serves `closestMatch` and the Completion of a Type annotation, which lists the table in order.
`closestMatch` prefers, between two candidates the same distance away, the one that opens with the written name's
letter, and then the first in order. So each refinement sits directly after the Type it refines, and a tie between
the two goes to the base Type.

Hover, Completion and rename list the builtin Protocols in the Protocol order. A receiver's provided Methods are
offered Protocol by Protocol in it as well. It is also the order the Protocols build on each other: `Orderable`
extends `Comparable`.

## Names a block reads before it declares them

A local declaration comes into scope at its own line, so a read above it reaches the name around the block. The
emitted JavaScript gives a `const` the whole of its block, so that read would meet the local before it holds a
value, and a local Function is hoisted over it. So a name means one thing throughout a block. `noteOuterRead`
notes the name on every Scope a read passes on its way out, and an assignment counts as a read.
`declareVariableInScope` asks `refuseShadowingAfterRead`, which reports `shadowing-after-read` where a Scope
declares a name it already read.

A read inside a nested block or a Function literal passes the Scopes around it, so it counts for each of them. A
refused read reached nothing and is not noted. A Parameter's default runs before the body's block exists, so the
Scope it is read in, which carries `parameterDefaultBarrier`, does not count it. A Match Guard runs before its
Handler's block too. The Handler's statements are read in a child of the Guard's Scope, as an `if` body is read
inside its condition's, so the Guard's reads count only for the Scopes around the Match. A name the top level reads
resolves there at the latest, since the prelude's names share its table, so nothing is noted on it. A name the
compiler declares, such as `@`, has no Position and is never refused.

## Hoisting

A `function`, `overload function`, `type`, `choice`, `namespace` or `protocol` at the top level of a section is
hoisted (`isHoistable`). Its Type reaches Scope before the in-order enrichment, so top level declarations may name
each other in any order. Functions may call each other recursively. Any other Declaration is in scope inside its
block, from its own position on.

`hoistDeclarations` (`hoist.ts`) reads each hoistable declaration in source order, in a collector of its own. A
declaration it names hoists first, on demand (see "Declarations on demand"). So by the time a declaration is read, what
it names has hoisted wherever that can. A resolution without an Error enters Scope, unless the name is taken already.
One with an Error, or one that throws `NotHoistedYet`, is kept back. Once every declaration has been read, a recursive
group whose member never settled releases the others (see "Recursive declarations"). The predicates no reader asked for
are filled then too (see "Pending predicates during the hoist"). What was kept back is then read once more in the
settling pass (see "Static Properties while hoisting"). A declaration that never hoists is left to the in-order
enrichment, which reports it, apart from those of "Declarations that never resolve".

Only an Error keeps a declaration back. A Warning, such as one about its documentation, says nothing about
whether the Type resolved. The Warnings of a kept resolution are reported then, since a hoisted Type is reused
and never resolved again.

`enrichPrograms` hoists every Program of a group at once. A Protocol in one file and a Namespace conforming to it in
another then hoist in whatever order they resolve. A cycle of Modules can only be enriched this way. The hoist reads
each declaration in a trial of its Program's `Enrichment`, and hands the trial's collector to a `HoistDiagnosticSink`
together with the declaration's Node. What it collected is then kept in the collector of the Program that Node was
written in, in the order of the Program's Nodes. A lone Program's hoist keeps it at once.

The hoist binds through `bindValue`, `bindType` and `bindProtocol` in `scope.ts`, as a declaration does. Those
are the only writes to a Scope's tables. They count Type declarations and drop the memo of the Namespaces a Scope
sees. Both matter while hoisting, because a bodied static Property's value is enriched while its Namespace
resolves.

A hoisted value is bound through `bindDeclaredValue`, which also records its name's Position in the Scope's
`declarations`, as `declareVariableInScope` does for a Statement. A report labels a declaration from there, and a
written read carries it as its `declaration`, which the language server checks its own Scope model against.

### Declarations on demand

A declaration names others, which have to hoist before it can. So while the hoist reads its declarations, each unit
Scope holds a demand (`withDeclarationDemands` in `declarationDemand.ts`). Every walk that asks where a name is bound
asks `bindsName`: `findTypeInScope`, `protocolNamed`, `findVariableOrBarredName`, the named branch of
`getAllNamespacesInScope`, and the smaller ones such as `isPreludeName`. When the Scope's own table misses the name, it
asks the Scope's demand, then reads the table again. The demand hoists the Scope's pending declaration of the name there
and then, inside the reading that missed it. A member of a recursive group binds only once every member has settled (see
"Recursive declarations"), so a demand for one hoists the whole group.

A name the Scope declares nowhere may come from another Module of the group through an import. The demand then hoists
every pending declaration of the name in the group. Each time one more of them has hoisted, it seeds the imports
(`Hoist.seededFor`), so the import binds before the lookup reads the table again.

A demand never enters a declaration being read already (`Hoist.reading`), so a cycle misses as it would without
demands. A declaration kept back is not demanded again (`Hoist.demanded`), though its own turn in source order still
reads it.

A walk over every Namespace or Protocol in Scope names nothing, so it demands nothing. A Method call finds its Namespace
that way (`resolveMethodLookupNamespacesForReceiverType`), and may miss one still to hoist. What it misses has hoisted
by the settling pass (see "Static Properties while hoisting"), by the predicates' fill once every declaration has been
read, and by the second reading of unread predicate aliases.

### Seeding imports while hoisting

The linker binds every import it can before the hoist (`bindHoistedImports`). An import across a cycle of Modules can
only be bound once the declaration it names has hoisted, so a demand that hoists one calls it again (see "Declarations
on demand"). After the hoist, `bindHoistedImports("final")` binds what the last declarations to hoist made
bindable. It is the last moment an import may be bound before the bodies are enriched,
save for a Constant of another Module of the cycle. One declared by name with its Type binds by the time the turns
begin, unless reading the annotation throws. Any other binds once its Statement is enriched, as "Enriching a group in
turns" says.

A Namespace conforming to a Protocol of its Scope that has not hoisted is kept back too
(`HoistView.pendingProtocols`). It has to reach Scope with its conditional bounds woven in, or a use site before it
would solve against an unbounded Method. Reading the clause demands the Protocol first, so only a Protocol that can
not hoist keeps a Namespace back. A clause naming a Protocol that has not arrived marks its Namespace in
`HoistView.unsettled`. `settleConformanceClauses` reads each marked Namespace's clauses again after the final seeding,
so a clause is dropped only where its Protocol never arrives. The Namespace memos of every Scope are then dropped,
since the hoist solved against the unsettled clauses.

### Declarations that never resolve

A declaration whose own Types name something nothing declares resolves with an Error, so it never hoists. A use
written above it would read an undeclared name, and report `unknown-name`, `unknown-type` or `unknown-protocol` after
the declaration's own `unknown-type`. Once the hoist has read every declaration and the final seeding has run, a name
it lacks arrives only if a declaration still waiting in its Scope declares it. Where it names no such
declaration, its Error is final. It is resolved once more and put into Scope holding the Error, with its Diagnostics
handed to the sink. A use above it measures nothing against the hole.

`hoistRefusedTypes` in `refusedHoists.ts` does this first for a Type, a Choice or a Protocol, reading the names it
writes (`declarationNames`). Each one it hoists stops waiting, so a declaration naming it may hoist next:
`type Outer = { inner: Pair }` hoists once `Pair` holds its Error. `hoistRefusedNamespaces` then does it for a
Namespace or an Overload, reading every name it writes outside its Methods' bodies, so `namespace Labels for Outer`
hoists after `Outer`. `hoistRefusedFunctions` last does it for a Function, reading the names its signature writes
(`signatureTypeNames`). A declaration naming one that still waits is left to the in-order enrichment, which reads it
once that declaration is in Scope.

### Enriching a group in turns

After the hoist, `enrichInTurns` in `turns.ts` enriches each Program of the group in its written order, a top-level
Statement at a time. Each Program keeps one `Enrichment` across its turns, so `reportedOnLine` and the
collector's deduplication see every Statement before.

A Constant does not hoist, so one that another Module of the cycle declares without its Type has no Type until the
in-order enrichment reaches it. The linker hands over `lateNames`, the local names each Program may not read yet.
Before the first Statement, `begin` lets the linker bind what the hoist's last fill made readable. A Statement that
reads a waiting name waits, and the next Program takes its turn. After a Statement, `rebind` binds what it made
readable.

A needless wait can end in a refusal, so `firstRead` in `waitingReads.ts` counts only a value read. A label, a
member, a Record field and a Case are no read, and neither is a name a Parameter, a local declaration or a
Matcher's binder hides. A Parameter's default sees the Parameters before it. Its own name, a later Parameter's and
a Pattern's bindings are refused there, and the report asks what the name means outside, so they still wait.

A Program's tests section is enriched at the end of the first round of turns that finds its Statements done and
none of its names waiting. Once every Program's Statements are done, the names that never bound are given up and
the sections still waiting follow. Without waiting names, each Program is enriched whole and then its tests. When
every unfinished Program waits, `refuse` gives one name up and the turns go on. See "Constants across a cycle" in
packages/compiler/src/modules/DEVELOPMENT.md.

### Static Properties while hoisting

A Namespace's Type holds the Types of its static Properties, and a bodied Property's Type is its value's. So the
value is enriched while the Namespace resolves (`typeBodiedProperties` in `staticProperties.ts`). A value that reads a
Constant never resolves there, since a Constant does not hoist. Left alone, such a Namespace stays out of Scope
until the in-order enrichment reaches it. A body written above it can not call its Methods then, and another Module
of a cycle never binds it.

So a value that does not resolve keeps its Namespace back only until the settling pass, the second read of what the
first pass kept back (`hoistInOrder`). A value naming a declaration still to hoist demands it (see "Declarations on
demand"). A Method call names no Namespace, so it demands nothing, but the Namespace answering it has hoisted by the
settling pass. A value that still does not resolve then takes its annotation (`typeBodiedProperties`), and its Namespace
hoists. One without an annotation is left untyped, and its Namespace hoists all the same. Once the in-order enrichment
reaches the value, `settleProperty` gives the Property the value's Type. Code below the Namespace reads the Type it
would read from a Namespace resolved in order. A Property of another Namespace whose value read a settled one while
hoisting holds the annotation's Type too, so it is settled with it and given its value's Type the same way.

An untyped Property is typed at the first read where its value types. `namespaceMemberType`, which `lookupTypeOf`
asks for every member of a Namespace, enriches the value in the Scope it was written in, as that Scope stands at
the read. A Constant declared above the read is in it by then. Its record, an `UntypedProperty` in
`helpers/untypedProperties.ts`, is kept for the whole compile.

A read where the value still does not resolve, or where its Type holds an undecided slot, answers an Error without a
report, and the record notes why. Another Module of the same hoist group never types it, since that Module may be
enriched before the value whichever Module the compile starts from. Its reads fail the same way. A value that fails
through another untyped Property takes the cause of that read, which the read notes in the `untypedCauses` of the
Enrichment typing the value. So a name declared too late two Properties away still counts as one. A read in a provided Method notes nothing, since `provided-method-out-of-reach`
refuses the Namespace's name there.

While hoisting, a Property value that reads such a Property must not take that Error as its Type, or code above its
Namespace reads an Error nothing reports. So under the `typingHoistedValue` mode the read throws instead
(`UntypedPropertyPending`), and
`typeBodiedProperties` counts the value as unresolved, as it does one whose Type holds an Error. Its Namespace waits
for the settling pass, where the Property takes its annotation or is left untyped too.

The validator reports these reads in `validator/untypedReads.ts`, once its order check has run. It walks every
Program, its tests section too, which costs well under one percent of a compile. Two reads are left
out until another mistake is fixed:

- A read the order check refused. Its `use-before-declaration` comes first, and moving the Statement below the
  Namespace answers both.
- Every read of a Property whose own value holds an Error where it is written, which `settleProperty` notes. The
  value's own report comes first, and the reads are reported once it is fixed if they still fail.

What is left is one `uninferable-property-type` per Property and Module. It stands at the Property where that Module
declares it, with a Label on each read, and at the first read otherwise, since a Label's Position names no file.
Its Help is the annotation. A second Help, to declare what the value reads above the reads, is offered only where
every read failed on a name not declared there.

A Namespace that hoists this way answers calls above it that it would otherwise miss. A Method call on a refinement
above it may then resolve to it rather than to a Namespace for the refinement's base.

### Pending predicates during the hoist

A refined Alias hoists as its skeleton (see "Reading a refined Alias") and joins the pending predicates. While the
hoist reads its declarations, a reader that meets one still unread fills it on the spot (`fillWhenRead`,
`fillOnRead`). A fill never enters its own predicate again, so a predicate that checks a value against itself still
waits. A reading with an Error waits too. So does one with a leaf that names a Namespace whose predicate aliases are
still unread, or a Method of such a Protocol. Conjuncts are written once, and such a leaf would keep a name that later
asks a different question. Once every declaration has been read, `fillUnread` reads the predicates no reader met, as
far as they can be read. The declarations still kept back are read once more after that.

A copy is what a signature holds after applying a generic refined Alias whose predicate was still unread. It
shares the Alias' predicate, so reading the predicate once completes every copy (see "Pending refinement copies").

After the hoist, `fillPendingPredicates` reads what is left. A reading that checks a value against a refinement still
unread throws `NotHoistedYet` naming it, and waits for another to settle. Once only waiting readings are left, they wait
on each other, and `reportPredicateCycle` reports each cycle as a `recursive-type-declaration`. A predicate that still
does not resolve is poisoned. Signatures already hold the registered object, so `poisonRefinementToBase` turns that
object into its base in place, and every copy into its own instantiated base. A generic Alias keeps its wrapper over the
poisoned object. The Alias is unregistered without a report, and the in-order enrichment reports it with the Program's
Constants in Scope.

A Namespace or Protocol whose Methods could not all be read as predicate aliases is offered again once the hoist has
read every declaration, and again before the final fill (`UnreadAliases`).

### Recursive declarations

Before the hoist reads anything, `reportRecursiveTypeDeclarations` finds the Type declarations that name themselves,
directly or through others. Most cycles are recursive Types (see "Recursive Types" in
packages/compiler/src/types/DEVELOPMENT.md). A cycle through a Type Parameter's default is refused, since a default
resolves before its declaration. So is one holding a refinement or a distinct Type. Each member of a refused cycle is
reported once, as `recursive-type-declaration`, and its name is seeded as an Error. The declarations that name it then
still hoist, and nothing reports it as undeclared. After the hoist each member is resolved once against the seeded
Errors.

Any other cycle becomes a `RecursiveGroup` (`recursiveTypes.ts`). Each member resolves in the hoist like any
declaration, but in `backEdgeScope`, where every name of the cycle is a back edge to its definition. A member that
resolves writes its body into the definition (`settleMember`). It binds only once every member has settled and the
group is checked, so nothing outside the group reads a member that a refusal is about to poison. A declaration
naming one demands the whole group. Where a member never settles, the others bind unchecked once every declaration
has been read (`releaseHeldMembers`), and `finishGroup` checks them after the hoist.

The check refuses three shapes, deciding every refusal before poisoning any member. A member that reaches itself
through `|` alone is `unguarded-recursive-type`. A back edge whose Type Arguments build on the declaration's own, as
`Tree<List<Item>>` does, is `nonuniform-recursive-type`, since every level would be a new Type. A member no finite
value fits is `uninhabited-recursive-type`, found as a least fixed point over the group. A refused member binds as
an Error, and its back edges unfold to one.

The search runs Tarjan's algorithm over the declarations of one Scope, since two Modules each declaring `type Foo`
declare two Types. A name the Scope already holds is no node, because the hoist never overwrites an occupied slot.
Of two declarations of one name only the first counts. The cycles are reported in declaration order.

`reportRecursiveProtocolDeclarations` does the same for a Protocol that extends itself, as `recursive-protocol`.
Such a Protocol still hoists, and resolves to its own surface with its extensions skipped, so its conformers
are still read against it.

## Derived conformances

Some conformances are fabricated rather than written. Every Choice is Equatable: a Case is decided by its tag, and
its payload is a Record, which compares structurally. A Choice whose Cases carry no payload can also print its Case
names and list its Cases. Each derive is a Namespace fabricated on demand (`derivedEquatableNamespace`,
`derivedPrintableNamespaceForChoice`, `derivedEnumerableNamespaceForChoice`). It is a fallback, never an
override: a written Namespace that declares the Method keeps deciding for its Choice.

Equality and Case listing are facts about the declaration, so nobody declares them. How a Choice reads is a
decision, so printing is derived only where a Namespace over the Choice states `is Printable`. A Namespace that
writes a `cases` of its own replaces the derived listing. Writing `is` or `cases` without declaring `Equatable` or
`Enumerable` is refused (`reportUndeclaredDerivedConformance`). Where a Namespace claims a Protocol,
`derivedConformanceSource` fills in for it only when it writes none of the Protocol's Methods. A witness names one
Namespace, so half-written equality can not be half derived.

A derive travels with the Choice's values, so it needs no name for the Choice. `choiceDeclarationIn` finds the
declaration by the identity its Cases carry. That is under its declared name, or the name an import gave it, so
`Box as Carton` keeps its equality. Where no name binds it, the declaration is read off its own Module, private or
not. See "Travelling conformances" in packages/compiler/src/modules/DEVELOPMENT.md.

Printing needs a Namespace stating `is Printable`, and that Namespace travels like any conformance. Where none
exists, the Help places one: in this file where the Choice is this Module's, and else in the Choice's own Module,
since the orphan rule refuses it anywhere else (`conformanceElsewhere`). A Help that declares the Namespace in this
file leads with an import where its `for` clause names a Choice no name binds (`withImportOf`). The clause may name
others in its Type Arguments, as `for Box<Light>` names `Light`, so `foreignChoicesSpelled` collects every Choice
the spelling names that no name binds, and the Help imports each.

A bare Case lists no Cases of its own, so it has no `Enumerable`. Where no name binds its Choice, the Choice is read
off its own Module (`foreignChoiceTypeOf`) and asked for the conformance. Where the Choice conforms, the Help asks
for the value's annotation, with the import its spelling needs (`annotateAtChoiceRemedy`). The annotation is spelled
with the Case's Type Arguments, as `Switch<Integer>`, and a Quick Fix writes the import. Where the Choice does not
conform, the Help is the Choice's own remedy, which needs no annotation, since a Namespace for the Choice answers its
Cases too.

### Derived equality for a generic Choice

For a generic Choice, the derived `is` and `isNot` are conditional. They take the Type Parameters some payload
mentions as `Equatable` bounds, and the unapplied body Union as their Parameters. Invocation inference binds the
Parameters from the receiver, and the conformance rail produces a witness per Parameter. A Type Parameter no
payload mentions needs neither a bound nor a witness.

The Methods borrow the Choice's Type Parameters under names no source can spell (`borrowedGenericName`). The
Choice's own names could also be the caller's. Take `function same<T is Equatable>(_ a: Maybe<T>, …)` over a
`choice Maybe<T>`: a pin of `T` would be renamed along with the Parameter and match nothing. A receiver's Type
Arguments pin the Parameters as defaults rather than leaving them to inference. A receiver narrowed to one Case
matches only that Case's arm, which may not mention every Parameter. A pin is still checked against the Arguments.

### Equality descriptors

A derived comparison follows a descriptor: per Case tag, how each payload member is compared. `describeMember`
compares a member that names no Type Parameter structurally (`eq`), and a bare Type Parameter through the witness
at its slot. A composite is compared part by part. A List goes item by item, a Dictionary by key and by value, a
Record or Case member by member, a Union arm by arm. A refinement compares as its base does, since the predicate never
reaches run time.

A recursive Choice's back edge to itself is `self`, checked before anything else. Routing it would ask the Choice's
own conformance in the middle of building it, and a structural `eq` would skip a witness deeper down. A back edge to
another recursive Type that names a Type Parameter unfolds once, as `fix` under its `typeKey`. A back edge met again
inside that unfolding is `again`. `typeMentionsGenerics` reads a back edge's Type Arguments, so `Chain<Item>` inside
`Chain` names `Item`.

The slots are hidden conformance Arguments. The Type Parameters some payload mentions take the first slots, in
declaration order (`constrainedGenericOrder`). A payload member whose own conformance is not the structural one,
such as `tag: Tag` with a written `is`, takes the next free slot (`choiceMemberRouting`). So does a member whose
Type has no conformance at all. Its slot becomes a bound pinned to that Type, and the call reports
`unsatisfied-bound` as for any other Type Argument. A refusal the solve already reported, or one from its cycle
guard, takes no slot.

`choiceRouting` builds the whole plan once, and both rails read it: the witness a bounded call is handed and the
descriptor a direct call emits. The walk takes Cases, then members, in declaration order, so both rails agree on
every slot. A Choice that routes nothing and has no Type Parameter a payload mentions has no plan. It emits the
flat `choiceIs`, and its witness is the plain unconditional one.

### Union payloads

A Union-typed payload member decides at run time which arm a value belongs to, with the two checks the runtime
has. The first is the value's `typeKeySymbol` tag (`runtimeTagOf`), and the second the structural check a Match
narrows with. A tag names a kind rather than a Type: every Record carries "Record". So a concrete
`{ code: Integer }` arm and a `T` bound to `{ name: String }` claim the same tag. The concrete arm then also claims
by its shape (`runtimeShapeOf`), so the Type Parameter's values fall through to its witness. Dropping the concrete
arm instead would send its own values to a witness written for a Type they are not. An arm mentioning a Type
Parameter is the fallback, which compares whatever no other arm claims.

Two arms mentioning Type Parameters, such as in `T | List<T>`, would be two fallbacks. Each takes the shape its
Type Argument gives it at this receiver. Where the receiver leaves them unbound, no descriptor can tell them apart,
and the comparison is refused as `indistinguishable-union-arms`. A concrete arm that accepts exactly the values of
a Type Parameter's arm stops claiming, since the witness answers for both. Where a Type Argument strictly refines a
concrete arm, the Type Parameter's arm takes a shape of its own.

Record shapes are open, so `{ code: Integer }` also accepts a `{ name: String, code: Integer }`. `orderClaims`
therefore puts the most specific shape first, and a tie goes to the Type Parameter's arm. A shape is a Type cut down
to what the runtime checks. A Case keeps its payload, since all instantiations of a Case share its tag.

### Records that route their members

A Record conforms through its members, as a List conforms through its items. `recordMemberRouting` asks each
member the Record's Type declares. A member compared or printed structurally needs nothing, and one with its own
conformance routes its witness through the Record's. A member with no conformance refuses the Record. Only the
declared members are asked. A value may carry more members than its Type shows, and those are compared and
printed structurally. So the answer at a narrower static Type may differ from the answer at a wider one.

A member is asked at the Type it was declared with, refinements included, as a List asks its items. So a Namespace
written `for NonEmptyString is Equatable` answers for a `NonEmptyString` member, and a refinement with no Namespace
of its own falls to its base's. Erasing the member first would also erase the payloads of a Choice it holds. A Choice
is the Type its declaration names, so no derive and no written Namespace targets that erased copy, and the Record
would be refused.

A recursive Record whose members reach it again can not ask them: the answer would depend on itself. For `is`,
`describedRecordRouting` writes a descriptor instead, with the one tag `Record`, as a generic Choice's plan is
written. A part that reaches the Record is walked, and a back edge to it is `self`. Every other part asks for its
conformance and takes a slot, and `members` only labels the slots. The rewriter curries the descriptor onto
`boundRecordDescribed`. Printing has no descriptor, so such a Record with a member that prints itself is still
refused.

The same rule walks a Choice's part that reaches the Choice through another recursive Type, as `Forest` does inside
`Tree`. Routing it asked the cycle, which answered structurally and skipped a witness deeper down.

The members are asked silently. A refusal the solve reported comes back with an empty chain, and the member stays
structural. The mistake keeps its Diagnostic where it was made. An `ambiguous-conformance` is forwarded with a
Note naming the member, because nothing else would report it. A refusal travels up as a dotted member path, such as
`inner.run`.

A bounded call, such as `terminal::print(r)`, reaches the routing through `solveConformance`. A direct call, such as
`r::is(other)`, resolves its Method off the standard library's `Record` Namespace, which has no `where` clause to
solve. `routedRecordCall` asks for it there, and the answer becomes the call's conformance Arguments. `isNot` is
provided by `Equatable` over the Record's own witness, so the direct rail leaves it alone. A dispatch branch that
resolves to the Record Namespace is a direct call too, and `settledCase` asks for the routing of the Type it takes
as its receiver: the Union receiver's member, or the receiver whole where only Arguments split.

## Provided Methods at a call

A Protocol's provided Method is emitted once, as `$es_<Protocol>__<member>`, and called with the witness of the
conformance that reached it. At a `::` call, each source of the receiver's conformance offers it as a candidate
(`providedMethodNamespaces`). A source is a Namespace targeting the receiver that declares the conformance, or,
where none does, a derive. Each candidate is ranked by its source's target Type, beside the written Methods. So the
covering `Number`'s provided `isLessThan` answers what `Integer`'s refused, as `Number::compare` answers what
`Integer::compare` refuses.

`Self` is pinned to the source's target rather than inferred from the receiver (`providedMethodNamespaceFor`). The
pin is a Type Parameter that is not `infer`, with the target as its default, and `resolveConformances` solves the
witness from it. A Namespace that writes the name replaces the provided Method for its own source only. Where two
Protocols provide one name through one source, the more derived one answers, and two unrelated ones are
`ambiguous-namespace`.

A pick, `value::<P>m()`, says which conformance answers. `providedMethodNamespacesNamed` in `protocolPicks.ts`
offers each source of the receiver's conformance to `P`, so a value that does not conform to `P` gets none. A source
answers with what its conformance to `P` runs: the Method the Namespace writes, or the body `P`'s witness takes. So
a concrete pick runs what a bound through `P` runs.

The witness is `P`'s where `P` extends the body's Protocol, and otherwise the body's own, whose Methods the body
reads. Either is solved from the source's conformance alone (`witnessFrom` on the `Self` Type Parameter), as a
bound's witness is. Another Namespace giving the Type the same Protocol is never asked.

The standard library's `Record` Namespace conforms for the top Record, conditionally on the receiver's members. So
its witness is solved for the receiver itself (`witnessType`). A derive's `Self` is the whole Choice, so a sibling
Case still fits the Parameter. `providedNamespaceMember` in `providedBodies.ts` answers the `Number.isLessThan(a, b)`
spelling the same way. `enrichLookup` hands it the Invocation, whose Arguments choose among unrelated Protocols
providing the name, probed with `selectOverload` as a `::` call's candidates are. Two that both fit are
`ambiguous-namespace`. An Error Argument fits every candidate, so it ties none. A generic Namespace named there has
no receiver, so its Type Parameters stay open for the first Argument to decide.

### The body a witness takes

`conformanceProvidersIn` in `providedBodies.ts` chooses the body for each name of a conformance's witness to `P`.
Where `P` has a body of the name, its own or an inherited one, only a Protocol extending the body's Protocol can
replace it. So a bound through `P` runs the body a pick through `P` runs, and a Protocol that does not extend the
body's Protocol never replaces it. Where `P` only requires the name, any body whose signature fulfils the requirement
can answer. Of the bodies that can, the more derived Protocol's wins, then the first the clauses reach.

A value bounded by a Protocol can be handed to a bound on one it extends, which reads the same witness. So
`reportSplitProvidedBodies` refuses a Namespace whose witnesses for the two answer a name with different bodies, as
`nonconforming-namespace`. Two sides of a diamond that each provide the name again split so. So does an unrelated
body answering a requirement of `P` ahead of a descendant's body, since the descendant's bound runs its own.

## Finding the Namespaces for a receiver

Method resolution asks which visible Namespaces target a receiver once per Invocation. Three memos keep that
cheap, and each is invalidated by something the code does in place.

`getAllNamespacesInScope`, in `namespacesInScope.ts`, answers the Namespaces a Scope sees: its parent's answer, amended by its own members. A
member that is a Namespace adds one, and any other member of the name shadows one away. A named lookup, such as
`::<Name>method()`, stops at the nearest binding of the name, whatever it is. Most Scopes neither declare nor shadow
a Namespace, so they share their parent's answer by identity, and so does everything derived from it.

Each answer records the version of every Scope on its chain (`scopeVersionSnapshot` in `scope.ts`), and
revalidating compares those numbers. `bindValue` bumps its Scope's version only where it binds a Namespace, or
shadows a name some remembered answer holds (`namespaceNames`). Declaring an ordinary Constant leaves every answer standing. The names are
collected from the answers as they are built, not from declarations: a process that restores the standard library
from a snapshot declares none of its Namespaces. The conformance memo of each Scope is version-guarded the same
way, and `invalidateScopeMemos` bumps a version by hand where a Namespace changes in place.

`namespacesTargeting` then matches the receiver against the visible Namespaces. `buildNamespaceIndex` buckets them
by the kind of Type they target, since `matchTypes` can only match two Types of one kind. A Union, an Unknown or a
Type Parameter target can match anything, so those go in a bucket every lookup reads. A Record target is filed
under its rarest member name, since a receiver must carry every member. A refined receiver reads its base's bucket
and the refinement bucket, because a refinement keeps every Method of its base. Each bucket is filled in visible
order, and `mergeCandidateBuckets` merges them, so the candidates keep that order. The ambiguity Diagnostic names
the Namespaces in it.

The answer for a pair of Namespaces Map and receiver is a pure function of the two, so it is remembered. The Map is
keyed by identity, which hits because Scopes share it. A receiver whose Type is only its tag, such as Integer, shares
one entry per tag (`tagOnlyTypes`). Any other receiver is keyed by identity in a `WeakMap`. Poisoning a refinement
to its base changes a target in place, so it calls `forgetNamespaceTargets` to drop the indexes and answers. The fill
also writes a pending predicate in place, but no answer can have read it, since reading one throws.

## Defaults and Argument pairing

An Argument is paired with a Parameter by its label before any Type is read. A call's shape can then be checked
against every Overload candidate before its Arguments are typed. Completion can offer labels in a call that is half
written. With defaults, the pairing walks both lists from the left. It takes the Argument where the labels
agree, and skips a Parameter that has a default.

`refuseIndistinguishableDefaults` keeps that walk from ever needing to backtrack: a defaulted Parameter may not be
followed by any Parameter carrying the same label. An unlabelled Parameter counts as carrying the empty label. So
`(_ a: Integer, _ b: Integer = 2, to x: Integer)` is accepted, and `(to a: Integer = 1, to b: Integer)` is refused.
A rule allowing defaults only at the end would refuse both.

### Defaults in an Overload

A default can make two entries of one `overload` block accept the same call. `refuseAmbiguousOverloadDefaults` in
`overloadDefaults.ts` enumerates each entry's accepted shapes: the label sequences left when any subset of its
defaulted Parameters is dropped. A shape reachable only by leaving a default out is reported at that default as
`ambiguous-overload-default` where it equals a shape of another entry. The Parameters both shapes keep must also
be able to take one Argument list (`typesOverlap`). A Type Parameter may stand for anything, and two Unions overlap
where an arm does. So `(step f: String, by n: Integer = 5)` beside `(step f: Integer)` stays legal. Shapes reached
without leaving anything out are not compared, so entries told apart by their Types stay legal. A signature with
more defaults than `MAXIMUM_ENUMERATED_DEFAULTS` is not enumerated.

The clash is refused at the declaration rather than broken at the call. Selection takes the first entry that fits,
in an order that already differs from the source (`overloadProbeOrder`). An entry's position is also its emitted
name (`__overload$N`) and its native binding. And only at the declaration can the report name both entries and
point at the default.

A partial Record default adds no shape, but it widens the values an entry accepts. A Record without the members
the default fills in now fits. `refuseAmbiguousPartialDefaults` refuses two entries of one shape that one Argument
list fits only through such a default (`partialDefaultClash`). It compares the resolved signatures. A clash is
mapped back to the written Parameter from the end, since a Method's resolved signature starts with the receiver.
The Argument tried is the union of the members each side requires (`parameterOverlap`).

## Pending refinement copies

A declaration the hoist reads may meet something not hoisted yet. It then throws `NotHoistedYet`, the one throw that
keeps a declaration back rather than failing the compile. A reader meeting a refinement whose predicate is still
unread asks `pendingConjuncts`. The hoist fills the predicate there and then where it can be read now, and otherwise
the throw keeps the reader's declaration back. Past the hoist every predicate is read, so the same throw reaching a
compile is an internal error.

A refinement holds its predicate as a `RefinementPredicate`, an object holding its conjuncts, which every copy of
the refinement shares. A copy is a spread of the refinement, so it takes the reference along. The fill writes the
conjuncts into that object once, and the Alias and every copy read them, so nothing downstream can tell them
apart. `NotHoistedYet` lives in `types/pendingRefinements.ts` with the Type operations that copy a refinement,
since `types/` must not import the Enricher.

A generic refinement is copied whenever `applyGenericBindings` substitutes its base, and
`refinementWithTypeArguments` copies it again to stamp the applied spelling, such as `NonEmptyList<String>`. The
predicate travels by reference, unsubstituted. A predicate that typechecks against an opaque item Type can not
mention it, so the Type Arguments live only in the base.

A copy may be taken while the predicate is still unread. `namespace List` answers `hasItems`, the predicate of
`NonEmptyList`, and also promises `append(_ item) -> NonEmptyList<ItemType>`. Refusing that copy would keep the
Namespace back, and the fill would then look for `hasItems` on a Namespace that never hoisted. Each
would wait for the other. So the copy is taken, and the fill completes it with the Alias.

A predicate that never resolves turns the Alias and each copy into its own base, so every copy has to be found.
`trackedRefinementCopy` lists each copy taken of an unread predicate in `pendingCopies`, keyed by the predicate, and
the fill or the abandonment takes the list (`takePendingCopies`). A copy of a copy shares the same predicate, so one
list holds every generation. The list stays out of the Type, since a walk over a Type would follow it into the
other copies and meet their Type Parameters. A copy taken by a reading kept back stays listed until the fill, which
costs an entry. That is cheaper than tracking what a discarded reading left behind.

A reading made during the hoist runs under the `hoisting` mode of its `Enrichment`, which the hoist sets on each
unit it is handed. The literal readings shared between calls (`sharedReadings`) skip such a reading, since a name it
missed may be declared by the time the in-order enrichment reads the same literal.

`applyGenericBindings` hands back a refinement whose base holds no Type Parameter as itself, before any copy. So a
non-generic refinement such as `NonZeroInteger` in a generic Namespace's signature is never copied or listed.

A bound may also fix an associated Type, as in `<C is Container<Item = Integer>>`. The fixes join the identity after
the Type Arguments, so a fixed bound is an applied Protocol too. `applyProtocolType` binds `Self.Item` to the fixed
Type and lists the unfixed identity in `conformsTo`, so a fixed bound meets an unfixed one. In the body,
`associatedTypeScopeEntries` reads `C.Item` as the fixed Type and `fixedAssociatedType` does the same at a call. No
conformance names a fixed identity, so `solveFixedConformance` solves the unfixed one (`unfixedIdentity`). It then
compares what the conformance fixes with what the bound asks for, and `reportMismatchedFix` reports the first that
differs (`mismatched-associated-type`). A fix the Protocol does not declare is reported and left out, so the bound
still holds (`unknown-associated-type`). A clause fixes nothing: a conformance writes `type Item = …` in its body.

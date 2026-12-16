# Developing the module system

`graph.ts` reads a program's files into a `ModuleGraph`, `resolve.ts` turns a specifier into a path, and
`link.ts` enriches the graph one group at a time. The stage overview in `packages/compiler/DEVELOPMENT.md`
shows where they sit.

## Linking a cycle

`groupModules` orders the graph into strongly connected components, dependencies first. `linkModuleGraph` links
one group at a time with `linkGroup`, so every Module outside the group is already linked and its
`ExportSurface` is final. A group of one Module binds its whole import block before anything is resolved. A
cycle can not: an entry naming a Module of the same group names a declaration that has not hoisted yet.

So the linker hands the enricher a `seedRound` callback. It runs once before the hoist and at the start of every hoist
round in `enricher/enrich.ts`. It runs once more with `final` set after the last round. Each call runs `seedImports`
over every Module of the group, which binds whatever entries can be bound now. A round that bound something counts as
progress, so the hoist keeps going while a cycle still feeds it names. The final call also runs
`refuseUnboundImports`, which binds the name of every entry still pending to an Error. Such an entry names an export
that never resolved, and its own Module reports why.

`surfaceOf` answers what a dependency offers. A linked Module's surface is read back. A Module of the group
builds one from whatever its Scope holds at that moment, so the surface grows from round to round. The
`visiting` set stops a re-export chain that leads back into the group.

`seedImports` takes each entry in turn:

- A collision with a declaration of the importing Module is reported on the first pass. The declarations are
  read off the AST, so the collision is found before hoisting puts the declaration in Scope.
- An export list is read off the AST too, so a name missing from it is reported on the first pass.
- A Constant does not hoist, so one from a Module of the same cycle has no Type yet unless it is written with
  one. The entry waits. See "Constants across a cycle".
- Otherwise the entry binds whatever tables the surface offers the name, counted by `tablesOffered`.

One name can live in several tables, such as a `type NonEmptyList` beside a `namespace NonEmptyList`, and the
halves need not hoist in the same round. A refined Alias hoists as a skeleton, and the Namespace that targets
it arrives only once the predicate is filled. A bound entry is therefore offered its dependency's surface
again, as long as that dependency is in the group and a table is still missing. Without that, `::` calls on
the Type in the importing file would dispatch through the base Namespace. There are three tables, so each
entry binds at most three times and the rounds terminate.

A refused entry's name is bound to an Error by `bindAsError`, so that its uses stay quiet. One refusal then
reads as one mistake rather than an `unknown-name` at every use. An entry whose specifier the graph refused, or
whose Module it could not load, stays pending until the final round. There `refuseUnboundImports` binds it to
Error unless the Module or a loaded entry holds the name, so the order the entries are written in decides
nothing. A self-import binds nothing: its names are the Module's own, and one it never declares is unknown.

After enrichment each Module of a cycle also reports `cyclic-side-effects` on its first Statement that is not
a declaration. A Module body runs on first import, and inside a cycle the entry point decides which body runs
first.

`moduleSections` marks each typed import entry `cyclic` where its Module is in the importing Module's group. The
validator refuses code that runs while the Module loads and uses such a name, as `cyclic-load-time-use`. See "Use
before declaration" in packages/compiler/src/validator/DEVELOPMENT.md. A Constant counts as such a name too, so
reading one inside a body that runs later is safe, and reading one while the Module loads is refused there.
`cyclic-side-effects` warns about the order of a Module body's own effects, which a use of the other Module need
not be part of.

### Constants across a cycle

A Constant enters its Module's Scope only when the in-order enrichment reaches its Statement, after every hoist
round. So an entry naming a Constant of another Module of the group is left `waiting` rather than refused, and
`refuseUnboundImports` passes it over.

A Constant written with its Type is known up front. Each `seedRound` reads the annotation of every Constant a Module
of a cycle exports into `writtenConstantTypes`, once it resolves without an Error (`readWrittenConstantTypes` in
`writtenConstants.ts`). An annotation naming a Type not in Scope yet is passed over unresolved, since spelling an
`unknown-type` remedy is costly. `surfaceOf` offers the Type until the Statement puts the Constant in Scope, so an
entry naming it binds in the seeding. An annotation may name a Type that the seeding just bound, so the reading and
the seeding repeat until no new annotation resolves.

The hoist fills a refinement's predicate only after its last seeding, and a Union of refinements reads the
predicates. So once the hoist is over, `begin` reads the annotations again. One that still does not resolve binds its
Constant as an Error, which its own Module reports, and an importing Module reads on quietly. One whose reading
throws leaves its Constant to wait for the Statement.

The value is still enriched and checked against the annotation at its Statement, and the emitted value runs where it
is written. A read while the Module loads is refused as `cyclic-load-time-use`, as for any name of the cycle. A
Pattern's annotation types the whole value, so its bindings wait.

`lateNamesOf` tells the enricher which local names wait in each Module. The enricher takes the group's Programs a
Statement at a time and holds back a Statement that reads a waiting name. See "Enriching a group in turns" in
packages/compiler/src/enricher/DEVELOPMENT.md.

Each waiting entry is filed under the Module that declares its Constant, found by `declaringModule`. A Module that
only forwards the name in its export block is passed through, since it never holds the Constant itself. After a
Statement declares Constants, `rebind` offers their surfaces to the entries waiting for those names alone. Each
dependency's surface is built once per Statement, so the work grows with the Constants that bind.

The turns stall when every unfinished Module waits. Each waits on the Module declaring the Constant its next
Statement reads, so following those waits closes a cycle of Modules. Refusing a Module outside that cycle would
report a Constant that was coming. Of the cycle, the Module first by path is refused, as `cyclic-constant-import` at
the read, and its name is bound as an Error. Where its Statement declares the Constant by name without a Type, the
first Help annotates it. The group's order follows the entry, so it decides nothing here: an editor keeps a file's
Diagnostics from whichever graph checked it first.

A wait on a declaring Module that has finished means that Module's Statement never bound the Constant, which it
reported itself. So the name is bound as an Error in silence. So is every entry still waiting once the last
Statement is enriched.

## Travelling conformances

A conformance travels with its Type. A Module sees every conformance its dependencies declare, directly or not,
with no import. A plain Method does not travel, so `make()::shifted()` still needs its Namespace imported.

`surfaceOf` lists every top-level Namespace with an `is` clause in `ExportSurface.conformances`, private ones
included. `travellingNamespacesOf` walks the Module's dependency closure and names each such Namespace
`$conformance_<declared name>`, which no source can spell. A counter tells two of one declared name apart. The
table goes on the Module's top level Scope as `travellingNamespaces`. A Namespace of the Module's own group has not
hoisted when the table is built, so its entry starts empty. `seedTravelling` fills it from the group's Scopes each
round, and an entry that arrives drops what the Scope memoised about conformances.

Only `getAllNamespacesInScope` reads the table. It adds a copy of each travelling Namespace after the Module's own
names (`addTravellingNamespaces`), so no name resolves through it and no Completion, rename or Help offers it. The
copy:

- carries the hidden name as `name`, which emitted calls and witnesses read. The declared name and `travelsFrom` sit
  beside it. A report names it by `shownNamespaceName`, and the "Searched" lists and `Namespace.member` Helps leave
  it out.
- holds only the Methods its Protocols declare, read through to the Namespace, which the in-order pass still writes
  into. The other Methods stay import-scoped.
- is left out where the Module binds that Namespace by name too, since both share one `conformsTo` array.

A Protocol's provided Methods travel with the conformance. `protocolsProviding` also asks the Protocols the
receiver's Namespaces conform to, by identity, so a Module need not import the Protocol to call one.

A Choice's derived conformances need no name for the Choice either. See "Derived conformances" in
packages/compiler/src/enricher/DEVELOPMENT.md. The derived `Printable` still needs a Namespace that states
`is Printable`, which travels like any other. A library Choice's identity names no Module, so
`libraryChoiceDeclaration` reads its declaration off the library Module that holds it.

The standard library links with `scopeFor` and builds no table. A Program sees the Prelude's conformances
already, and a library Module's travel as described in "Library Modules". A Program that is no Module has no
dependencies and no table.

`travellingSection` attaches the bound entries to the typed Program as `travelling`. Each is marked `cyclic` where
its Module is in this one's group, and the validator counts such a one as a name of the cycle for
`cyclic-load-time-use`. The rewriter imports each one the emitted code names. See "Travelling conformances in a
graph" in packages/compiler/src/rewriter/DEVELOPMENT.md.

### The orphan rule

A conformance travels, so a Type may have only one for each Protocol. `reportOrphanConformances` refuses an `is`
clause as `orphan-conformance` unless this Module declares the Type or the Protocol. The standard library is exempt,
since it is the Prelude, both in its own load and for one of its sources compiled alone (`libraryDocument`). A
Program that is no Module counts as one Module.

Where a Type belongs is read off the `for` clause as written (`writtenTargetHome`):

- A Choice belongs to the Module its identity names, through an alias too.
- A Type Alias belongs to the Module that declares it, a structural Record alias included. One that only renames a
  Type, as `type Count = Integer` does, belongs where that Type does.
- A refinement alias belongs to the Module that declares it.
- A Union, aliased or written in place, belongs here where every member does. A shape written in the alias's own
  body counts as this Module's. A Union that mixes Modules belongs to none of them.
- An application belongs to its head. `for Box<Point>` is Box's, and `for List<Point>` is the standard library's.
- A Record shape written in place, a Function Type and a Namespace Type Parameter belong to no Module. Only the
  Protocol's Module may make them conform.
- An imported name belongs to the Module the import names, or to an unnamed one where that Module only forwards it.
  A builtin belongs to the standard library.
- A box, `any Shape`, belongs to the Module that declares its Protocol (`boxHome`). A composed box of Protocols from
  several Modules belongs to none. An alias of a box is no more this Module's, so the Help offers no alias.

An imported name and a declared one share the `types` table, so `importedFrom` on the top level Scope tells them
apart. `seedImports` fills it as it binds each entry.

A missing conformance this Module may not declare gets a Help that places the Namespace where it may go
(`conformanceElsewhere`). That is the Type's Module, and else the Protocol's. The Help spells the Type by its
declared name and each `where` bound by its Protocol's declared name, since the Namespace is written there. Where
the standard library declares the Protocol, a Record shape or a Function Type gets a Help for a Type Alias of this
Module, or names the one that exists (`aliasNaming`). Anything else, a Union included, gets a wrapper Type, since
an alias of it would not be this Module's either.

A Protocol that extends a foreign one counts as foreign, since conforming to it conforms to both. A refused clause
grants nothing (`orphanedProtocol`), so no use meets a second conformance and no report follows from it.

Structural typing leaves one gap. Two Modules may each alias one Record shape and make it conform. A third Module
that depends on both then sees two conformances, and the use reports `ambiguous-conformance`.

## Unused imports

`reportUnusedImports` warns about a bound entry whose local name nothing reads. A warning on a name the Module
does use is worse than silence, so where a use can not be told apart, `usedNames` counts it.

The enricher records what each use resolved. The linker gives each Module's top level Scope a `resolvedNames`
set, which every Scope under it shares, and the enricher adds a name where it resolves one:

- A name the Module wrote: a value, a Type (`resolveWrittenTypeName`), a Protocol (`resolveWrittenProtocol`),
  the Choice before a `#Case`, and a `::<Namespace>` specifier. A lookup the compiler makes on its own behalf,
  such as conformance solving asking for a Protocol by name, records nothing, or an import used only for a
  bound would never be reported.
- A name a use reaches without writing it (`enricher/resolvedNames.ts`). `rect::area()` never spells its
  Namespace, so the Namespace that answered counts, as do a Union branch's and the one a Lookup such as
  `Colour.cases()` was answered by. That is the local name, since `underLocalName` binds a Namespace import as
  a copy carrying it. A provided Method counts every local name bound to the Protocol that wrote it. A `::` call
  that resolved to no Method counts the Namespaces declaring the Method.

What only a conformance reached goes in a second set beside it, `conformedNames` (`noteConformedName`):

- The Namespace of a conformance witness, where conformance solving picks it.
- The Namespace of a call to a Method its Protocols require or provide.
- Every Namespace over a Choice declaring `is Printable`, where a call printed the Choice through the derive. The
  call names neither.
- The Choice a derive looked up (`declaredChoiceAliasOf`, `choiceTypeOf`).

A probe that enriches on the compiler's own behalf gives its child Scope throwaway sets, as
`askAssertionQuestions` does. What it reaches is not the file's.

The typed tree adds what the record can not say:

- A bare Case such as `#Hearts` with no Choice expected resolves through the Choices in Scope, so every name
  whose Type declares that Case counts. The typed tree does not say whether the position resolved it instead,
  so such a Case counts too, which only quiets the warning. A Matcher's bare Case resolves against its
  subject and counts nothing.
- A narrowing establishes only a refinement declared in Scope, so `if n::isTwice()` needs `Even` imported for
  `n` to become one. The typed tree does not say which condition chose a refinement. So inside a narrowing
  `if`, `define` or Match, every refinement a binding or `@` carries counts by name, which only quiets the
  warning.

A compile without the tests types neither the tests section nor the `@example` blocks, so the parser's trees
stand in for them:

- Every Identifier written there counts. Where no typed Case stands for a bare Case, every Type declaring a
  Case of its name counts.
- Such a compile cannot see a conformance the tests or the examples reach without writing a name, as comparing
  two Records asks a member's Choice for its derived `Equatable`. So where a Module has either, every Protocol,
  Namespace, Choice and refinement in Scope counts, which only quiets the warning. One whose conformances
  travel counts only as a conformance use, unless it is a Namespace with a plain Method. A test compile records
  them instead.

A conformance travels, so a conformance use is no use of a Namespace import whose conformances reach the Module
anyway (`travellingImports`). Nor is it a use of a Choice import, since derived conformances travel too
(`derivingChoices`). For every other name a conformance use counts. A plain Method called through such an import,
a Union branch, a written Case and a written name are uses of their own. So the warning asks only for an entry
nothing but a conformance reads. A compile without the tests agrees, since it cannot tell which plain Method a test
calls and so counts any Namespace declaring one.

A conformance travels only within the Modules a file reaches. So such an entry still counts where it alone keeps
its declaring Module in reach (`reachKept`). That is the case where every entry of its group goes unused and no
other group's closure holds the Module. Organize Imports drops a whole group then, which would lose the
conformance.

A named Type the typed tree resolved to does not count as a use. Every Type object carries a name, so an
import whose Type merely flows through a call would otherwise never be reported. A refinement's predicate
names its Namespace inside a Type, as a conjunct or as a Method's predicate alias. That is no use either. A call
the Module writes to that Namespace counts on its own.

The warning stays off for a Module whose parser recovery abandoned lines, since a dropped line may be the one
that read the import. It asks for `recovery.lines` rather than for the record, because a dropped Pattern
binder writes a record without losing any text.

## Opaque exports

`export { opaque Token }` keeps a Type's insides to the Module that declares it. `readOpaqueWord` reads the word
before an entry's name, and `ExportNode.opaque` carries it. Only a distinct Type, a Choice, or an Alias of one has
anything to hide: a structural Type is the same Type wherever it is written. `refuseMisplacedOpaque` in `opaque.ts`
reports any other entry as `misplaced-opaque`, and an entry forwarding another Module's name too. A facade passes
the word on, but can neither add it nor drop it.

`surfaceOf` collects each published name exported opaque, forwarded ones included, in the surface's `opaque` set.
The enricher reads it through `Scope.opaqueExports`.

A distinct Type is hidden by the view an importer sees, not by a check at each use. Once a group is linked,
`veilSurface` swaps each hidden distinct Type in the final surface's values and Types for its opaque view. That is
a distinct Type of the same identity, marked `opaque`, standing over the original. Only objects on a path to a
hidden Type are copied. So an exported Function or Namespace takes and answers the view, and nothing else changes.

`hiddenIdentities` picks the identities to hide. An identity an own entry exports opaque is hidden, unless an own
entry without the word exports it too, such as the Type beside an opaque Alias of it. That entry shares it
already, so the plain entry wins.

No relation looks through a view. `opaqueMatch` in `types/algebra.ts` lets a view flow only into a distinct Type
carrying its identity, an open Type Parameter, a Union that admits it, or Unknown. An expected view accepts any
distinct Type carrying its identity. `distinctRecordOf` answers no Record for a view, so `memberView`, `with` and
Patterns find no members. `refusedOpaqueReach` in `enricher/opaqueTypes.ts` reports `opaque-internals` for a
constructor call, a member read and an update. The constructor call still types, with an Unknown Parameter, so
nothing cascades. A view passed as its base is explained by `opaqueValueEvidence` in
`validator/refinementEvidence.ts`.

At run time a view is the Type it veils. `eraseRefinements` and the embed describer skip it, so a distinct Record
keeps one tag, and the host sees the base.

A Choice is no Refinement, so it gets no view. Its Cases are gated in the enricher, as private Cases are. See
"Private Cases" in packages/compiler/src/enricher/DEVELOPMENT.md. `exportsOf` in `enricher/spelling.ts` finds the
published names of the defining Module that carry the Choice. Where every one is opaque, `opaqueForeignChoice`
answers the owner. `refusePrivateCase` then reports building or matching a Case as `cases-not-exported`, prefixed
or bare. A refused Matcher binds `@` to an Error, so its arm reads quietly. A member read on a narrowed Case is
`opaque-internals`.

The declaring Module and its tests section see the original. A `.tests.es` sibling is an importer.

Known limits:

- Only final surfaces are veiled, so the Modules of one cycle see each other's distinct Types unveiled. The Choice
  gates read the Scope, so they hold in a cycle too.
- A refinement whose predicate is still unread is kept rather than copied. Only a cycle reaches one.
- A Protocol's requirement signatures are not veiled.
- `with` on a Case value of an opaque Choice is not refused.

## Library Modules

Every standard library file but `Prelude.es` is a library Module. A Program imports one by name with the
`essence:` scheme, as `from "essence:http" { Http }`. The name is the file's name in kebab case, so
`NumberList.es` is `essence:number-list` (`libraryModuleName` in `stdlib/load.ts`). Its surface is the file's own
export block. The Prelude's export block is the builtin Scope, and it is no Module to import.

The library is loaded and linked once, by `loadStdlib`, and never read as a file of a Program's graph:

- `resolveSpecifier` answers `{ kind: "library" }` for an `essence:` specifier the library declares, and the
  `unknown-library-module` rejection otherwise. `resolveDependencies` records the resolution and adds no
  dependency, so the graph never reads the file.
- `linkGroup` calls `seedLibraryModules`, which seeds the surfaces the group resolves to beside its linked
  dependencies. It also registers every library Protocol, so an `is` naming an imported one resolves.
- `moduleSections` leaves library bindings out of the typed import section. The rewriter imports nothing for
  one, since a library Namespace emits through the runtime table like a Prelude one.
- A Program enriched alone with `enrich`, outside a graph, still binds its `essence:` imports, through
  `bindLibraryImports`. A relative import there stays unbound, as before.

A name the Prelude binds can not be imported again. `seedImports` reports the collision as `duplicate-import`
with "'X' is in the Prelude already". A path into the library's sources is `invalid-module-specifier`, whose Help
writes the `essence:` name only where some asked name is not in the Prelude.

The library links with `scopeFor`, so none of this runs during its own load. `isLibraryModule` reads
`loadStdlib()`, and calling it while the library loads recurses. `moduleSections` takes the predicate as a
Parameter, and `seedImports` asks it only for a Scope with a `modulePath`. `loadStdlib` throws on re-entry rather
than overflowing the stack.

A library source compiled alone, as the tooling does, sees every library name, Prelude or not (`libraryNames()` in
`enricher/builtins.ts`). It sees no library conformances, since its own Namespaces would answer twice.

### Library conformances

A conformance travels with its Type, so a Program that holds an `HttpFailure` can print it without importing
anything. `loadStdlib` lists in `Stdlib.conformances` every library Namespace with an `is` clause whose name the
Prelude does not bind. `topLevelScope` puts them on the Scope as `libraryConformances`.
`addLibraryConformances` adds each to `getAllNamespacesInScope` under `$library_<name>`, which no source can spell.
The copy:

- keeps its library name as `name`, which emitted calls read, and carries `libraryConformance: true`.
  `shownNamespaceName` prints that name, and the "Searched" lists, `Namespace.member` Helps and ambiguity reports
  leave the copy out.
- holds only the Methods its Protocols require. The other Methods need the import.
- is left out where the Program binds that Namespace by name, since both share one `conformsTo` array.

# Developing the website

[README.md](README.md) covers running and building the site. This file explains how its generated parts fit
together.

## The standard library reference

`scripts/stdlibSurface.ts` reads the standard library's documented surface off the parsed sources. That is the
Namespaces and their members, the Choices, the Type Aliases, the Protocols and the free Function family `loop`. Each
declaration carries its `///` block, already split into a description, one line per `@param`, a `@returns` and the
`@example` blocks. The Compiler splits those blocks for the Language Server, and this script asks the same AST. So
what the editor shows on hover and what the site publishes are the same text.

Signatures are sliced from the source rather than printed back from the AST. A printer would decide every spacing
question again and drift from the sources, while a slice is what was written, generic bounds and labels included.

Documentation is read per entry. An `overload` block carries one `///` block for the set and one for each entry, and
the `@param` lines sit on the entries.

Beyond what is written, the script computes what a Namespace gets without a line in its file. That is the Methods a
Protocol provides and the ones a Choice derives. Completion lists those, so the reference does too.

The script writes nothing. `scripts/libraryPages.ts` places the surface on pages, `scripts/generateStdlibDocs.ts`
writes them, and `tests/stdlibMembers.spec.ts` checks the written pages against the surface.

### Provided and derived Methods

A conformance brings every provided Method of its Protocol and of each Protocol that one extends. `Orderable` brings
`Comparable`'s inequalities along with its own. A Method the Namespace writes itself is not added again, as `Integer`
writes all of `Comparable`'s. The conformance's condition travels with each Method: a List answers `isLessThan` only
where its items are `Comparable`.

A Choice gets some Methods without any conformance. Every Choice answers `is`, Case against Case. A Choice of
payload-free Cases also answers the static `cases()`. Once its Namespace declares `Printable`, it prints its Case
names with nothing written in the body.

### Signature slices

A Method entry without a body ends at its return Type, so its own span is the signature. A bodied entry runs on into
its implementation, so its slice is cut at the return Type. Both spans begin at the parameter list, which leaves the
generics out, so the start is pulled back to the `<` when there is one. A Method's `where` follows its return Type, so
the slice runs on to its last condition. The bounds are what tell a reader that only some Lists answer a Method:
`contains(_ item: ItemType) -> Boolean where ItemType is Equatable`.

A signature spanning several lines carries the indentation of its nesting inside `declarations { namespace { … } }`
on every line but the first, which the slice starts mid-line. `dedentContinuations` takes that nesting off, leaving
the parameters' indentation relative to the declaration.

### Placing declarations on pages

`scripts/libraryPages.ts` keeps no list of Types that could fall behind the sources. Every declaration is placed by
what it is for:

1. A Namespace with a `for` target goes to the page of its target's head Type: `GroupedList for List<ItemType>` and
   `IntegerList for List<Integer>` both go to List.
2. A head that is a checked refinement stands for its base: `NonEmptyList` is a List, `NonZeroInteger` an Integer.
3. A Choice, and any alias that is not a refinement, goes to the page of the first Type its file declares a page for.
   So `Division` goes to Integer and `Real` to Irrational. One that is itself that first Type heads
   its own page, as Optional, Result, Ordering and Number do.
4. A Namespace with no target gets a page named after itself.
5. A free Function family gets a page named after itself, such as `loop`. Every Protocol goes to the Protocols page,
   Generatable too, though `Randomness.es` declares it.
6. `OVERRIDES` places the rest by hand. `Step.es` declares the Choice and nothing a page could hang from, so `Step`
   goes to `loop`, whose `step` forms take a callback returning one. `Started` and the Namespaces about work, such as
   `Async` and `FutureList`, go to Future, since a Future and its run are learned together. `Stream` goes to
   Terminal, though `Terminal.es` declares it first, since a Stream only says where a terminal writes. `HttpMethod`
   goes to Http for the same reason, and the other Types of `Http.es` follow it there.

The first Type a file declares a page for comes from its first Namespace over one of three targets. The target is a
Type no file declares, such as `Integer` or `List`, a refinement of one, or nothing. Failing that, it is the first
Choice or alias the file both declares and writes a Namespace for.

A declaration no rule places throws. So does a page the rules produce that `scripts/libraryTable.ts` does not list, and
a listed page nothing lands on.

Inside a page, the reader groups come from `scripts/libraryTable.ts`, keyed `Namespace::member`. Every member placed
on a page, provided and derived ones included, must sit in exactly one of its groups, or the generator throws. A
Method the sources gain needs a decision about where a reader will look for it.

The same table gives each page its `order` and its `sidebarGroup`, the run it sits under in the rail, such as
`Collections`. `getSidebar` throws when a page names no group, or when a group's pages do not stand together.

### Generated pages

`scripts/generateStdlibDocs.ts` writes one page per Type and a member manifest beside each. A page is generated whole
from `packages/standard-library/sources`, by way of `scripts/stdlibSurface.ts`, placed by `scripts/libraryPages.ts`
and grouped by `scripts/libraryTable.ts`. A person writes only two things on it: the frontmatter `description` and
the "Taught on" line under the lede. The generator seeds both when it creates a page and never overwrites either.
Everything else is a fact about the library, so `--sync` rewrites it.

Without `--sync`, a page that exists is left alone. `--sync` also removes a generated page whose Type the library
lacks. The marker comment every generated body opens with tells it apart from a hand-written page such as
`overview.mdx`. A hand-written page standing where a generated one belongs stops the generator.

The reference is generated because hundreds of hand-kept members would go stale one at a time, silently.
`tests/stdlibMembers.spec.ts` is the other half: it fails when a member has no place, or a place the library does not
back. So adding a Method breaks the build until someone decides where it goes and runs `--sync`.

`--sync` also writes `packages/language-server/src/libraryPages.json`, the page of every declaration by its name. The
editor's hovers link by it, and the same spec checks that each link lands on an id.

### Heading ids

A generated page is a skeleton of Markdown headings and component calls. The components draw what goes under each
heading from the manifest, so a signature is written in one place. The headings stay Markdown because Astro collects a
page's headings from Markdown only, for the on-page rail and the search index.

A reader arrives at a member with its name spelled as hover or completion spells it, so `/docs/library/list#firstItem`
has to land. Astro gives a Markdown heading the id github-slugger makes of its text, `firstitem`, and offers no way to
set another without a plugin. So the heading keeps that lowercase id, and its text is wrapped in a `<span>` whose
`id` is the name as written.

`scripts/libraryRender.ts` simulates the slugger for ASCII, which is all a heading here holds. So the writer knows
every id a page will carry, records them in the manifest, and refuses a page where two things would share one.
`tests/stdlibMembers.spec.ts` checks the simulation against the real slugger.

## Quoted reports

A page quotes a report as the CLI prints it. `tests/diagnosticReports.spec.ts` compiles the program behind every quote
that draws its source, and fails when no report of it is the one quoted. The program comes from the first of these that
the quote has:

1. On `reference/diagnostics.mdx`, the showcase in `packages/fixtures/files/diagnostics/` whose file name the quote has.
2. A program in `tests/reportSources/`, in the file named after the page, under the quote's place and code.
3. The page itself: each program on it, then an empty block, with the quoted lines put in at their own line numbers.

So a quote of a program the page shows, changed by a line, needs nothing stored. Store a program when the spec cannot
recover one. The files a page names with `// file:` are there for a stored program to import, and a stored program
names its own further files the same way.

`test-failed` and `focused-tests-remain` come from a run of `essence test`, with the seed the quote shows. The draw
also depends on the file's path, so the count of cases is not compared. Spaces that end a line are not compared either.

A quote of a failed test may hold the `FAIL` heading above the report, or leave it out.

A report quoted without its frame, such as `file-not-found`, is not checked, and neither is a `CHECK FAILED` line.

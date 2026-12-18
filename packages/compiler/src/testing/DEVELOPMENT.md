# Developing the test-run modules

These modules read a test run back out of its events and keep the files a run reads and writes. The compiler's
own map is [packages/compiler/DEVELOPMENT.md](../../DEVELOPMENT.md).

## The failing-example corpus

A property test keeps every value it has failed on, so the next run asks about them before it draws anything. A
random search rarely finds the same value twice. A seed replays the case the search started from, not the one it
shrank to, and a printed counterexample does not read back. So the shrunk value is written down as data, as the
runtime's `encode` in `Generators.ts` answers it. As with snapshots, the runtime never touches a file. Whoever
starts a run reads the entries, hands them over, and writes back what the run reported.

The corpus lives in `__counterexamples__` beside the source, a sibling of `__snapshots__`, so the values travel
with their file. It is JSON keyed by the test's identity without its Module step, each entry holding its
counterexamples newest first. It is JSON rather than the `.snap` format because it holds nested, typed data that
nobody reads by eye. `printCorpusFile` indents with tabs and sorts keys, so writing the same corpus twice writes
the same bytes.

A file with another `schema` reads as no corpus at all. A corpus only speeds up a search that works without it.
`parseCorpusFile` answers null for a file that is not a corpus, never an empty store. An empty store may be
written over, and a mangled one must be left alone, or a merge conflict loses every stored regression.
`readCorpus` reports such a file as unreadable, and `writeCorpus` skips it until someone fixes or deletes it. A
missing file is an empty store, since most Modules have never failed.

`collectCorpusChanges` reads the additions and removals off the `property` events, which carry the Module and
the key. `writeCorpus` lays them over what was read:

- Removals go first, by their index in the list as read, from the back so no index moves.
- A new counterexample goes to the front, since the newest failure is the one most worth asking first. One the
  file already holds, compared by its data, is not written again.
- Each test keeps at most `CORPUS_LIMIT` values, enough for a property with several distinct bugs. The oldest go.
- A key no test of this run claimed is kept, since a run narrowed by `--filter` or a tag has not visited every
  test. Only an entry the run read and could not decode is dropped.

A file left empty is removed, and its directory is kept, since it may hold another Module's companion.

## Instrumentation

`instrumentCoverage.ts` makes a Program count what ran. It is not an optimisation: it makes a Program do more
work, so no pass name turns it off. The emit pipeline runs it when the options ask for coverage, after the
simplifier and before `optimise`. The prelude is built without coverage, so a report covers the project's own
files.

Running before the optimiser puts each counter where the author wrote the code it counts, not in a Statement a
pass invented. An optimiser pass may still remove code a counter stands in, as `prune-dead-match-arms` drops an
unreachable arm. That point stays in the table, counted zero, and is reported as never taken, which is true.
Nothing is ever counted that did not run. A counter is impure, so no pass pools, hoists or drops one.

The points:

- A `statement` point stands before every Statement with a Position that is not a declaration. A declaration is
  there whether or not anything ran, and a synthesized Statement has no source to point at.
- An `if` gets a `branch` point on each side, so an `if` without an `else` still reports a condition that was
  never false. Each side is marked `refinement` by the claim about its own path: `narrows` for the `if`,
  `narrowsFalse` for the `else`. `played::isNot(0)` narrows the `if` side and `separator::isEmpty()` the `else`.
- Every Match Handler gets a `case` point, labelled as its Matcher was written. A literal Matcher is labelled by
  its value, so `case 0` and `case Integer` are told apart.
- Every `define` arm gets a `branch` point labelled `if`, and the `otherwise` one labelled `otherwise`, so
  arms roll into branch coverage. The `otherwise` point is a refinement where any arm's complement narrows
  what reaches it.
- Every Case construction the source wrote gets a `construction` point, in the tests section too. "No test
  builds a `#Forfeited`" is a claim about what the tests did.
- Every Parameter default with a Position that stays a JavaScript default gets a `statement` point that counts
  before its value, so it counts once per call that leaves the Argument out. A Record default is merged by a
  prologue at the head of the body instead, whose Statements span the Parameter and its default and count on
  every call. The points inside a default are counted like any other. A mutation site in a default then has a
  point that holds it.

A Match names every Case it can meet, and a Choice names every Case there is. So "which arms never ran" and
"which Cases were never built" are complete answers.

An arm has no body to put a Statement in, so its counter wraps the value and answers with it. A construction's
counter wraps its value too. `CoverageCounterNode.leads` says which side of the value the count happens on. An
arm counts before its value, since taking the path is all it claims. A construction counts after, so a payload
that throws counts nothing.

Each point records its innermost enclosing Function or Method, found by Position, so a report reads
`Standings::compute › case #Postponed`. On a tie the first collected, the nested one, wins. `essence test
--mutate` joins its mutation sites onto these points by span, using this module's own definitions of holding and
overlapping.

## Coverage

`coverage.ts` reads what a coverage run means out of the `coverage` events alone, which carry the compiler's point
table and each point's count. The CLI's table, the report files and the language server's per-file payload all
read this one answer, so they agree on what a percentage means.

`collectCoverage` folds the stream into one record per Module. A run may report a Module twice, when two entries'
graphs both hold it. The Module really was loaded twice, so the counts are added, and every ratio only asks
whether a point was reached. Two reports whose tables differ are two compiles of the Module, as in a watch session
mid-edit, and the later replaces the earlier whole. `sameTable` compares each point's kind and start position,
since adding across two tables would credit one compile's counts to another's points.

`mergeCoverage` lays one cycle's answer over the last, for a watch session and the language server, which re-run
only the tests a change reached. A Module in the new answer replaces the old one whole, and any other keeps what
it had. Which Cases were constructed is worked out again over the merged whole, since a Choice is declared in one
Module and constructed in any.

`fileCoverageOf` counts lines as lines, so two Statements on one line are one line. Branches and arms count
towards their line, since control arrives there as at a Statement. A Case construction does not: it is an
Expression inside a Statement already counted. So a `Foo.tests.es` file, instrumented only for the Cases its tests
build, has no line coverage. `isReported` leaves it out of the table, and its constructions still count.

`unrunLines` names the lines behind a line ratio below 100%. It joins neighbours of one scope into a range. A line
without a point, such as a blank one, ends no range, and a line that ran does. `missed` stays apart from it: the
`else` of an `if` without one stands on the line of the `if`, which ran.

A file that no test reaches has no bundle that could report it. `uncountedCoverage` in `instrumentCoverage.ts` answers
the table its bundle would have, with every count at zero, and the CLI puts it in the stream as an event with `untested`.
It instruments the same simplified Program that the emit pipeline does, so the first test of a file never changes its
total. A report of a run wins over such an event in `collectCoverage`.

`percentageOf` answers null where there is nothing to measure, which a report draws as a dash. It rounds down, so
100% means every point: 199 of 200 is 99, and a gate reading it does not pass a missed branch.

## Snapshots

`snapshots.ts` keeps the stored half of `matches snapshot from "name"`. The runtime never touches a file, since a
bundle may run in a browser. Whoever starts a run reads the entries, hands them over, and writes back what the run
recorded. The CLI and the language server both do, so a snapshot accepted through a Code Lens lands where
`essence test --update` puts it.

A `.snap` file lives in `__snapshots__` beside its source, so it travels with its file. Its format:

- Lines before the first entry are a comment, written afresh each time.
- An entry opens with `snapshot "name"` at the left margin. The name is escaped as a String Literal's would be.
- Each line of the entry's text follows with one leading tab, an empty line as a lone tab. A line starting with a
  tab belongs to the entry and gives up one tab. Anything else ends it, so the round trip is exact.
- Entries are written in name order, so recording one twice writes the same bytes.

It is not an `.es` file because the text is whatever a value printed. Escaping it into a Literal would make it
harder to read. A file whose every newline is a CRLF had its line endings rewritten by a tool, so those `\r`s are
dropped. A file mixing the two keeps them, since the format writes only `\n`, so a `\r` there is the value's. A
value holding a CRLF inside a fully rewritten file can not be told apart, and `essence test --update` repairs it.

`writeSnapshots` writes only `written` snapshots. A companion file is written straight to disk, since nobody edits
one by hand. An inline snapshot rewrites a source through the formatter, which the caller hands in lazily so a
run without inline snapshots never loads it. The language server asks for the new text instead of a write, since
the buffer it compiled may be unsaved. An entry no test names is kept, since a run narrowed by `--filter` or a tag
has not visited every test.

## Benchmark baselines

`benchmarks.ts` keeps the time each benchmark is held to, read and written as snapshots are. Its `.bench` file in
`__benchmarks__` holds a header comment, then one entry per key in name order. An entry is a `benchmark "key"`
line, then one tab-indented line with a single run's time in whole nanoseconds. A key is escaped as a String Literal's would
be, line breaks included, since the format is line-oriented. A trailing `\r` is always a line ending's here, since
no line holds text a value printed.

A third line says where the time was measured, as in `on Apple M3 Max (darwin arm64) with Bun 1.4.5`. An entry recorded
before that has none, and still reads. `benchmarkOrigin` names the processor, the platform and the runtime, which explain
a speed. The file is committed, so nothing in it may name a computer or a person. Each entry has an origin of its own,
for the reviews and merges of the file: a new time changes one line, and two people who record different benchmarks
change different lines.

`writeBenchmarks` writes only `written` measurements. A `matched` one changed nothing, and a `regressed` one is
the failure. An `improved` one is news in the report, not a baseline anybody asked to move. An entry no benchmark
names is kept, since a narrowed run has not measured everything.

## Coverage attribution

`attribution.ts` joins which tests reached which coverage points. The mutation driver in `@essence-lang/cli` and
the language server's session both need it. The language server may not depend on the CLI, so it lives here.
A `test-coverage` event names points by index into its Module's `coverage` table.

`coveringPoints` finds the points over a site: every point whose span holds it, since a test reaching any of them
reached the site. Where none holds it, every overlapping point counts instead. A site in a Node whose Position the
Simplifier trimmed may only overlap. Answering with nothing would call a tested site uncovered. All overlapping points count, not the narrowest, since a mutant must be judged by every test that could
notice it. The span predicates `holds` and `overlaps` come from `instrumentCoverage.ts`, so both sides agree on
what they mean.

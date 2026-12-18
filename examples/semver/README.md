# Semver

A small semantic-versioning library — parse `1.2.3-rc.1`, rank it, bump it, ask
whether `^1.2.3` accepts it — and everything `essence test` can do to it. The
library is two files. The subject of the example is the testing.

It is written for someone who tests JavaScript for a living. Each section below
names the Jest, Vitest, fast-check or Stryker habit it stands beside, and says
what is different here.

```sh
cd examples/semver
alias essence="bun ../../packages/cli/bin/essence"

essence test                # every test in the project
essence test --tag laws     # only the property tests
essence test --coverage     # and what the tests reached
essence test --mutate       # and which bugs they would catch
essence test --contracts    # and what the declarations promise
essence test --bench        # and how long a sort takes
```

```
  Version.es
    parsing
      ✓ reads a number only without a leading zero
      ✓ takes a parsed version apart
      ✓ refuses "{text}"                                                  9 rows
    precedence
      ✓ numeric identifiers order as their numbers        100 cases · 1 replayed
      ✓ a longer prerelease outranks its prefix                        100 cases
      ✓ a version reads back as it prints                              100 cases
      …
    examples
      ✓ Version::parse example
  Range.es
    …
    – leaves a prerelease out unless the range names one  skipped: npm's prerelease rule is not modelled here
  Semver.tests.es
    ✓ sorts the ladder semver.org spells out
    ✓ a caret range takes a minor or a patch bump and refuses a major one  100 cases

  TESTS PASSED  47 passed · 1 skipped · 1 deselected · 16 ms
```

There is no test runner in a `package.json`, no assertion library, no
property-testing library, no coverage provider and no mutation framework. The
example has no dependencies at all.

## The files

- [`Version.es`](Version.es) — `Identifier`, `Version` and `Bump`, and below
  them the `tests { … }` block that tests them.
- [`Range.es`](Range.es) — `Range`: an exact version, `^`, `~` or `*`, with its
  own tests.
- [`Semver.tests.es`](Semver.tests.es) — imports and tests and nothing else,
  for the questions that cross both.
- [`broken/`](broken/) — five tests that are wrong on purpose, to
  [run by name](#break-it-yourself) and watch fail.

## Coming from JavaScript

| Jest, Vitest, fast-check, Stryker | Here | Where to look |
|---|---|---|
| a sibling `version.test.ts` that imports a runner | a `tests { … }` block in the file | [1](#1-tests-live-in-the-file-they-test) |
| `expect(x).toBe(y)` and forty other matchers | `expect` over any `Boolean`, and a report of every value in it | [2](#2-no-matchers-and-a-report-that-shows-its-working) |
| `expect(v).toBeDefined()`, then `v!` | `constant #Value(v) = …` | [3](#3-a-constant-takes-a-value-apart) |
| `beforeEach`, `test.skip`, `test.only` | values; `skipped "why"`; `focused`, which fails the run | [4](#4-setup-is-values-and-modifiers-are-honest) |
| `test.each(rows)("%s …")` | `across [rows]`, named by the row's own members | [5](#5-tables) |
| `fc.property(fc.nat(), fc.nat(), …)` | `for any (a: NonNegativeInteger, b: NonNegativeInteger)` | [6](#6-properties-generated-from-types) |
| a hand-kept list of regression inputs | `__counterexamples__/`, written by the run that failed | [6](#6-properties-generated-from-types) |
| an `fc.Arbitrary<T>` | a `Generatable` conformance | [7](#7-a-generator-of-your-own) |
| `toMatchInlineSnapshot()`, `toMatchSnapshot()` | `matches snapshot`, `matches snapshot from "name"` | [8](#8-snapshots) |
| a JSDoc `@example` nobody runs | an `@example` that is a test | [9](#9-documentation-that-runs) |
| `--coverage` with c8 or Istanbul | `--coverage`, which also names `match` arms and Cases | [10](#10-coverage-that-names-what-was-missed) |
| Stryker, installed and configured | `--mutate` | [11](#11-mutation-testing) |
| nothing | `--contracts` | [12](#12-contracts) |
| `vitest bench`, compared by eye | `benchmark`, held to a recorded baseline | [13](#13-benchmarks) |

## 1. Tests live in the file they test

`numeral` reads one part of a version. It is private: `Version.es` does not
export it. The `tests` block at the bottom of the file calls it anyway.

```essence
suite "parsing" {
	test "reads a number only without a leading zero" {
		expect numeral("0")::is(0)
		expect numeral("42")::is(42)
		expect numeral("042")::isEmpty()
	}
```

In JavaScript the choice is to export `numeral` for the test's sake, or to test
it only through `parse`. Vitest's in-source tests come closest, behind
`import.meta.vitest` and a build-time define:

```ts
// version.ts
if (import.meta.vitest) {
	const { expect, test } = import.meta.vitest
	test("reads a number only without a leading zero", () => { … })
}
```

Here the block needs no guard and no import. `essence build` and `essence run`
drop it before they compile, so the built file holds no trace of it;
`essence build --tests` keeps it.

[`Semver.tests.es`](Semver.tests.es) is the other shape: a file of imports and
tests, which reaches only what the other two export.

## 2. No matchers, and a report that shows its working

An assertion is `expect` and a `Boolean`. The question is asked with the
methods the value already has — `::is`, `::isLessThan`, `::isEmpty` — so there
is no matcher vocabulary to learn and nothing to extend.

What a matcher library buys is the failure message. Here the compiler writes
it, from the expression. [`broken/Bump.es`](broken/Bump.es) believes a minor
bump keeps the patch:

```
$ essence test broken/Bump.es

  FAIL Bump.es › a minor bump keeps the patch
  essence test broken/Bump.es -f "a minor bump keeps the patch"

error[test-failed]: 'a minor bump keeps the patch' failed
    ╭─┤ broken/Bump.es:18:10 │
    │
 18 │        expect version::bumped(Bump#Minor).patch::is(version.patch)
    │               ─────────────┬──┬─────────┬─────────────────┬───────
    │                            │  │         │                 ╰───────── 3
    │                            │  │         │
    │                            │  │         ╰─────────────────────────── this expect failed
    │                            │  │
    │                            │  ╰───────────────────────────────────── 0
    │                            │
    │                            ╰──────────────────────────────────────── { major = 1, minor = 3, patch = 0, prerelease = [] }
    │
    │ Note: `is` compared 0 with 3
────╯
```

Every call and every member read is labelled with what it held: the bumped
version, its patch, and the patch it was compared with. `expect(a).toBe(b)`
reports the two ends. This reports the path between them.

## 3. A `constant` takes a value apart

`Version.parse` answers an `Optional<Version>`. A test that wants the version
has to get it out first.

```essence
test "takes a parsed version apart" {
	constant #Value(version) = Version.parse("1.2.3-rc.1")
	constant { major = 1, prerelease } = version
	constant #Value(first) = prerelease::firstItem()
	constant #Word(text) = first
	require Version.parse("1.2")::is(#Empty)

	expect text::is("rc")
}
```

```ts
const version = parse("1.2.3-rc.1")
expect(version).toBeDefined()
expect(version!.major).toBe(1)
const first = version!.prerelease[0]
expect(typeof first).toBe("string")
```

In a test, a `constant` checks a shape and binds what is inside it, in one line,
and the names are in scope from there down. There is no `!`, because nothing is
assumed: a value that does not fit ends the test at that line, as a failed
`require` does. `expect` and `require` only ask a `Boolean`, so a Case that
carries nothing is asked with `::is(#Empty)`.

`essence test broken/Parse.es` shows a `constant` that did not fit, with
`Optional#Empty` under the call that answered it.

## 4. Setup is values, and modifiers are honest

There is no `beforeEach`. A `constant` in the `tests` block is the setup, and
every test starts from it:

```essence
tests {
	constant release: Version = {
		major = 1,
		minor = 2,
		patch = 3,
		prerelease = [],
	}
```

Nothing is mutated, so nothing needs resetting, and no test can be changed by
one that ran before it.

`skipped` takes a reason, and the reason is not optional. It prints on every
run, which is where a skipped test should stay visible:

```essence
test "leaves a prerelease out unless the range names one"
	skipped "npm's prerelease rule is not modelled here"
{
```

A skipped test is still compiled and type-checked, so it cannot rot.

`tagged laws` on a suite tags every test in it; `essence test --tag laws` runs
only those. And `focused`, the `test.only` of this language, makes a run that
nobody narrowed exit with `2`. A focus left behind cannot land as a green
build.

## 5. Tables

```essence
test "{bump} takes {start} to {result}" across [
	{ bump = #Major, start = "1.2.3", result = "2.0.0" },
	{ bump = #Minor, start = "1.2.3", result = "1.3.0" },
	{ bump = #Patch, start = "1.2.3", result = "1.2.4" },
	{ bump = #Patch, start = "1.2.3-rc.1", result = "1.2.4" },
] (
	{ bump, start, result }: {
		bump: Bump,
		start: String,
		result: String,
	},
) {
	constant #Value(version) = Version.parse(start)

	expect version::bumped(bump)::toString()::is(result)
}
```

This is `test.each`, with two differences. The name's holes are filled by the
row's members by name, not by `%s` and position. And the rows are typed: a row
with a misspelled member or a `Bump` that does not exist is a compile error.

Each row is a test of its own. `essence test broken/Caret.es` fails one of
three, and the report says which:

```
  broken/Caret.es
    {range} takes {version}
      ✓ ^1.2.3 takes 1.3.0
      ✓ ^0.2.3 takes 0.2.9
      ✗ ^0.2.3 takes 0.3.0
```

The failure's report prints the command that runs that one row:
`essence test broken/Caret.es -f "^0.2.3 takes 0.3.0"`.

## 6. Properties, generated from Types

```essence
test "a version reads back as it prints" for any (version: Version) {
	expect Version.parse(version::toString())::is(version)
}

test "a bump always moves a version up" for any (
	version: Version,
	bump: Bump,
) {
	expect version::isLessThan(version::bumped(bump))
}
```

The body runs for a hundred generated values. Nobody wrote a generator for
`Version` or `Bump`: the runner reads the Types. A `Version` is a Record, so it
is generated member by member. A `Bump` is a Choice, so one of its Cases is
drawn. `major` is a `NonNegativeInteger`, a
[checked refinement](https://essencelang.org/docs/language/checked-refinements),
so it is never below zero.

The same test with fast-check restates the Type as an arbitrary, and the two
have to be kept in step by hand:

```ts
const version = fc.record({
	major: fc.nat(),
	minor: fc.nat(),
	patch: fc.nat(),
	prerelease: fc.array(identifier),
})

test("a version reads back as it prints", () => {
	fc.assert(fc.property(version, (v) => deepEqual(parse(print(v)), v)))
})
```

### What a failure looks like

[`broken/Sorting.es`](broken/Sorting.es) believes versions rank the way their
text does, which is the bug in `versions.sort()`:

```
$ essence test broken/Sorting.es

    ✗ versions rank the way their text does  7 cases

  FAIL Sorting.es › versions rank the way their text does
  essence test broken/Sorting.es --seed 5e37e2 -f "versions rank the way their text does"

error[test-failed]: 'versions rank the way their text does' failed
    ╭─┤ broken/Sorting.es:30:10 │
    │
 30 │ ╭─▶        expect left::compare(to right)
    │ │                 ───────────┬───────────
    │ │                            ╰───────────── Ordering#Greater
 31 │ ├─▶          ::is(left::toString()::compare(to right::toString()))
    │ │                 ────────┬──────────────┬─────────────┬─────────
    │ │                         │              │             ╰───────────── "2.0.0"
    │ │                         │              │
    │ │                         │              ╰─────────────────────────── Ordering#Less
    │ │                         │
    │ │                         ╰────────────────────────────────────────── "10.0.0"
    │ │
    │ ╰──────────────────────────────────────────────────────────────────── this expect failed
    │
    │ Note 1: after 7 cases, shrunk to: a = 10  b = 2
    │ Note 2: `is` compared Ordering#Greater with Ordering#Less
────╯
```

The runner found a pair, then shrank it: it tried smaller values and kept the
smallest that still fail. `10` against `2` is the textbook case, and nobody
typed it. A run picks its own seed, so yours prints its own and may land on
`2` against `10`; the command under `FAIL` draws the same values again.

### A failure is remembered

Run it a second time:

```
    ✗ versions rank the way their text does  0 cases · 1 replayed
    │ Note 1: failed on a stored counterexample (1 re-run): a = 10  b = 2
```

The first run wrote the pair to `broken/__counterexamples__/Sorting.es.json`.
Every later run asks about the stored values before it draws anything.

That file is why one line of the green report reads differently from the rest:

```
  ✓ numeric identifiers order as their numbers  100 cases · 1 replayed
```

`Identifier::compare` once compared two numbers as text, so `1.0.0-alpha.10`
ranked below `1.0.0-alpha.2`. Every ordering law still held — text order is a
perfectly good order, only the wrong one — and the one property that states
what the order *means* failed:

```
    │ Note 1: after 1 case, shrunk to: a = 10  b = 2
```

The bug was fixed, and
[`__counterexamples__/Version.es.json`](__counterexamples__/Version.es.json)
stayed. It is committed with the source, and every run since has replayed
`10` against `2` first. Put the bug back and the next run fails on it at once,
whatever the seed. In JavaScript that is a regression test somebody remembers
to write. Here it is what a failing run leaves behind.

## 7. A generator of your own

A derived generator knows a Type's structure, not its rules. An `Identifier` is
a number or a word, and the derived generator draws any `String` as the word:
empty ones, spaces, `"12"`. Semver allows none of those, so the round trip
above would fail on values no version can hold.

```essence
tests {
	namespace Samples for Identifier is Generatable {
		static generate(from source: Randomness) -> Identifier {
			if source::drawBoolean() {
				<- #Numeric(source::drawInteger(below 12))
			} else {
				<- #Word(source::pick(from ["alpha", "beta", "rc", "x-1", "A"]))
			}
		}

		shrink() -> List<Identifier> { … }
	}
```

That is the whole registration. Every `for any` in the file that mentions an
`Identifier`, a `List<Identifier>` or a `Version` now draws through it; no
arbitrary is passed along from test to test. It is declared inside the `tests`
block, so no build includes it.

## 8. Snapshots

Written bare, a snapshot is inline. The first run writes the value into the
source, through the formatter:

```essence
expect next matches snapshot "1.3.0"
```

Written `from "name"`, it is stored beside the source, in a file a reviewer can
read. [`__snapshots__/Semver.tests.es.snap`](__snapshots__/Semver.tests.es.snap)
is the precedence ladder from semver.org, sorted:

```
snapshot "precedence"
	1.0.0-alpha
	1.0.0-alpha.1
	1.0.0-alpha.beta
	1.0.0-beta
	1.0.0-beta.2
	1.0.0-beta.11
	1.0.0-rc.1
	1.0.0
```

[`broken/Ladder.es`](broken/Ladder.es) keeps a snapshot recorded while the bug
of section 6 was live. `essence test broken/Ladder.es`:

```
    │ Help: Accept this run with `essence test --update`
    │
    │ Note: the difference from the snapshot, - what was recorded, + what this run held:
    │         1.0.0-beta
    │       - 1.0.0-beta.11
    │       - 1.0.0-beta.2
    │       + 1.0.0-beta.2
    │       + 1.0.0-beta.11
    │         1.0.0-rc.1
```

## 9. Documentation that runs

```essence
/// The next version of the kind asked for. The parts below the one
/// moved go back to zero, and the result is a release.
///
/// @example
///   constant #Value(version) = Version.parse("1.2.3")
///   expect version::bumped(#Minor)::toString()::is("1.3.0")
bumped(_ bump: Bump) -> Version {
```

The `@example` is a test body. It is compiled in the file's own scope and
reported under an `examples` suite, as `Version::bumped example`. An example
that drifts from the code fails the run, where a JSDoc `@example` goes on
saying what used to be true.

One line in `Version.es` ends in `//?`:

```essence
constant next = release::bumped(#Minor) //?
```

That is a value comment. With the VS Code extension's live session running, the
editor shows `{ major = 1, minor = 3, patch = 0, prerelease = [] }` beside the
line as you type, as Wallaby or Quokka would. The terminal report prints nothing
for it; `essence test --json` carries it as a `probe` event.

## 10. Coverage that names what was missed

```
$ essence test --coverage

  File        Lines          Branches       Cases
  Range.es    ███████▎  90%  ███████░  88%  6/8
    not run    23 Range::parse
               39 Range::toString
               58 Range::admits
    not taken  23 Range::parse › if
               39 Range::toString › case #Any
               58 Range::admits › case #Any
  Version.es  ████████ 100%  ████████ 100%  15/15
  Total       ███████▋  96%  ███████▋  95%  21/23
  Choice Range: #Any never constructed by a test
```

Lines, branches and the lines not run are what Istanbul gives, here with the
method each line stands in. In a wide terminal the two lists are columns beside
the numbers. The rest Istanbul cannot give, because JavaScript has nothing to
count:

- **Cases** counts `match` arms: 6 of the 8 in `Range.es` ran.
- **Not taken** names each one that did not, and each branch.
- **The last line** is about the Choice itself. A `Range` has four Cases and no
  others, so "no test ever built an `#Any`" is a complete statement.

The gap is left in on purpose: nothing in `Range.es` asks about `*`. A project
that wants no more of them sets `test.coverage.minimum` in its `essence.json`,
and a `--coverage` run below it fails with exit code 3.

## 11. Mutation testing

Coverage says a line ran. It does not say a bug on that line would be caught.
`--mutate` asks that: the compiler changes the code, one deliberate lie at a
time, and runs the tests that reach the lie to see whether any of them notices.

```
$ essence test --mutate

warning[mutation-survived]: No test notices these 3 changes
    ╭─┤ Range.es:58:20 │
    │
 58 │           case #Any { <- true }
    │                          ──┬─
    │                            ╰─── swap true for false (reached by 16 tests)
    │
 75 │                  as upToMinor if base.minor::isGreaterThan(0)
    │                                              ──────┬────── ▲
    │                                                    │       ╰── swap 0 for -1 (reached by 16 tests)
    │                                                    │
    │                                                    ╰────────── swap ::isGreaterThan for ::isGreaterThanOrEqualTo (reached by 16 tests)
────╯

  94% CAUGHT  ██████████████████████▊░  52 of 55 mutants
  52 killed · 3 survived
```

That is 55 compiles and test runs in about three seconds, with nothing
installed and nothing configured.

The first survivor is the gap coverage already named. The other two are on a
line coverage reports as fully covered. It is the rule for `^0.0.x`, and the
table in `Range.es` asks it one question, whether `^0.0.3` accepts `0.0.3`.
Every way of getting the rule wrong answers that the same. One more row asks
the question that tells them apart:

```essence
{ range = "^0.0.3", version = "0.0.4", admitted = false },
```

With it, both survivors are killed and the score is 98%. The row is left out so
that the run has something to say.

The lies are told on the typed program, so every mutant still type-checks.
`--mutate` exits `0` whatever it finds; `--strict` makes a survivor a failure.

## 12. Contracts

```
$ essence test --contracts

    contracts
      ✓ Identifier.parse(_)       25 cases
      ✓ Identifier::compare(to:)  25 cases
      ✓ Version.parse(_)          25 cases
      ✓ Version::core()           25 cases
      ✓ Version::bumped(_)        25 cases
      …
```

Nobody wrote these. A method's signature is already a claim: given a receiver
and arguments of these Types, it answers a value of that one. `--contracts`
generates the receiver and the arguments and holds the method to it. So
`Version.parse` is called with strings no test thought of, and has to come back
with an answer for each.

Where the return Type is a refinement, the answer is checked against it:
`Version::core()` promises a `NonEmptyList`, and its goal expects one. For a
body written in Essence the compiler has proved that already. The goals earn
their keep where the compiler has to take something on trust: a method bound to
JavaScript, or a generator you wrote.

## 13. Benchmarks

```essence
suite "sorting" {
	constant thousand = …
	constant shuffled = Randomness.seeded("semver")::shuffle(thousand)

	benchmark "sorts a thousand versions" {
		expect shuffled::sort()::length()::is(1000)
	}
}
```

A `benchmark` is a test that is timed. A plain run leaves it out, which is the
`1 deselected` in the report at the top. `essence test --bench` measures it:

```
  Benchmark                         This run   Baseline  Change
  Semver.tests.es
    sorting
      ✓ sorts a thousand versions  367.33 µs  381.39 µs     -4%

  A change from -20% to +25% counts as noise.

  TESTS PASSED  48 passed · 1 skipped · 83 ms
```

The first measurement is recorded in `__benchmarks__/`, and later runs are held
to it. One a quarter slower fails the test, as a regression should. One a fifth
faster passes and offers `--bench --update`. With more than one benchmark, the
table also draws a bar for each time, on a log scale.

A baseline is a statement about one machine, so each says which processor and
which Bun version it was measured with. Against one from elsewhere, only a time
over four times slower fails, and the table marks it. A project whose CI measures
records its baselines there. This example does not commit its own: the directory
is ignored, and your first `--bench` run records yours.

## Break it yourself

`broken/` is listed under `exclude` in [`essence.json`](essence.json), so
`essence test` walks past it. A file named on the command line still runs.

| Run | What it believes | What the report shows |
|---|---|---|
| `essence test broken/Bump.es` | a minor bump keeps the patch | every value in the failed `expect` |
| `essence test broken/Parse.es` | `1.02.3` parses, and `rc.1` is two words | a `constant` that ends its test, and two Lists compared line by line |
| `essence test broken/Sorting.es` | versions rank the way their text does | a shrunk counterexample; run it twice |
| `essence test broken/Caret.es` | `^0.2.3` accepts `0.3.0` | the one failing row of a table |
| `essence test broken/Ladder.es` | a snapshot from before a fix | the lines that moved |

Each of them imports the real library, so a run prints the library's passing
tests first and the failure after them.

## What the library leaves out

It is a subject for tests, not a replacement for `semver` on npm. It reads no
build metadata (`1.2.3+build`), no partial versions or `x` ranges other than
`*`, no comparator sets (`>=1.2.3 <2.0.0`), and it does not model npm's rule
that a prerelease satisfies a range only when the range names one — the
skipped test in `Range.es` is that rule, written down and waiting.

[`semver.spec.ts`](semver.spec.ts) runs `essence test` over the example and
each file of `broken/`, so no report quoted on this page can quietly stop being
what a run prints.

# Developing the command line

`essence` parses its arguments, loads the project file, and runs one command. [README.md](README.md) covers using
it. This file explains how its parts fit together.

## What the result cache remembers

`essence test` can answer an entry from a record of an earlier run instead of running it. A replayed record claims
that its tests passed, were skipped or were deselected. Each rule here keeps that claim true.

`remembersResults` decides whether a run reads or writes the cache at all. It refuses a run made for the file it
leaves behind (`--update`, `--coverage`) and one that measures the machine (`--bench`). It refuses a run that chooses
which values property tests draw: `--seed`, or a `--cases` that differs from the project's setting. It also refuses
`--mutate`: a mutant is compiled from changed sources, and a record keyed by the real bundle would claim the real code
passed. `--json` is allowed, since a replay writes the same events. The filters are part of the key, so a narrowed run
is an answer of its own. Only `--exact` is refused, since which files the run was given decides its answer too. A
watch session and the Language Server never use the cache: they rerun only what a change reached, from bundles they
already hold.

`isRemembered` decides whether one entry's events may be recorded:

- A failure always reruns. Its reader wants this run's output, and the failing entry is the one being edited.
- A `not-focused` deselection is never recorded. What a focus silences is decided across a whole run.
- A property test is never recorded. Fresh values on every run are the point of the search. The values it failed on
  before live in the corpus, which is part of the key.
- A snapshot or baseline that was written changed a file the key reads. The entry is recorded on the next run, once
  it matches what it wrote.
- Deselections by tag, filter or `bench`, and skips, follow from the manifest and the filters in the key, so they are
  recorded like a pass.

`runTest` adds the rules that need the loaded bundle. A focused run records nothing, because every entry of it
reports what the focus decided. An entry is not recorded when a Module's own statements read host input or any code
drew entropy, since the key holds neither. An entry whose bundle links the effectful runtime is not recorded either.
That check runs before writing, so a warm run never reads the bundles it replays.

Records are written after the snapshot, baseline and corpus stores, so every key reads a settled disk.

### The result key

`src/resultCache.ts` keeps one record per entry, the unit the bundle cache names and a watch session reruns. Essence
is pure, so an entry's outcome follows from its code, the stores it compares against and the tests the run selected.
`resultKey` hashes all of them:

- `RESULTS_FORMAT`, so a change in what a record means retires every older name at once.
- `hostKey`, since a bundle inlines its runtime but not its host, and the host decides things events show.
- The bundle cache's key, read off the bundle's file name by `bundleHashOf`. It covers everything about the code.
- The filters, so a narrowed run is remembered as an answer of its own.
- The text of every snapshot, baseline and corpus file of every Module the entry reaches, labelled by base name. A
  missing file is the empty string, so deleting one changes the key.

The key holds no network traffic, no host input and no entropy, which is why an entry that touched any of them is
never recorded. A replay writes the entry's events verbatim, so a reader and a `--json` consumer see what the live
run wrote. Records are written atomically and never replaced, since a file under the same key answers the same
question. The store follows the bundle cache's rules for its area variable, `ESSENCE_RESULTS_CACHE`, and its
age-ordered pruning.

## Listing the tests

`essence test --list` names the tests that a run with the same flags would run. `testList.spec.ts` holds it to real runs,
for every way to narrow one. `src/testList.ts` selects and `src/testListReport.ts` draws.

- It stops a compile once the sources are judged (`CompileRequest.listsTests`). Parsing alone would be faster, and would
  miss a type error, the goals of `--contracts` and the tests that an import brings along.
- `testing/manifest.ts` in the compiler reads the tests off the typed Programs. It also makes the entries that the
  simplifier puts into a bundle, so both name a test alike.
- The runtime's own `selectTests` picks the tests, and `claimRegistries` gives a shared Module to one entry, as in a run.

Nothing of the program runs. A run fills in the holes of a name by running the setup of its Module, so the list fills in
only what literals decide, also through Constants, rows and Patterns. It leaves a hole for anything else: a call, a
Variable, a `toString` that the project wrote. `mayContain` then asks whether some text in the holes could make the filter
match. Such a test is `undecided`. It may be named without need, and one that a run would pick is never missing. There are
two exceptions. Where the setup of a Module throws, a run fills in none of its names. And a JavaScript file that can not
be bundled stops its entry in a run only.

### What a list remembers

Checking the types takes most of the time, so `src/listCache.ts` keeps what was read off each entry, in `lists/` inside
the results cache. There is one file for each project, and one more with `--contracts`. With 300 files, a list of an
unchanged project takes 0.15 s in place of 1.7 s.

An entry answers only while nothing that it was read from has changed:

- The text of every file in its graph, also of JavaScript files, by hash. It is the text that was checked, so a save
  during the check is noticed.
- Where every written path of an import leads, since a link can lead to another file with no text changing.
- The compiler, the runtime, the standard library, and the severities of warnings, which decide what stops a file.

An entry with an error is never kept. So its errors are reported each time, and an import that was missing needs no
record. What picks tests is no part of it: one record answers every filter.

## The bundle cache

`src/cache.ts` keeps the bundles `esc` emitted, each named by `bundleKey`. The key hashes every source of the linked
graph, the Optimiser options, the toolchain, the Compiler's own fingerprint and `emitterKey`. Simplifying, optimising,
generating and bundling are a pure function of those, and they are most of what a build costs. Two compiles that agree
on the key emit the same bytes.

`emitterKey` names everything that changes the bytes without changing the graph. That is `EMITTER`, minifying, the
emit target, the runtime bridge, the compile mode and the source map's shape. A linked map adds the output's base
name, since the bundle's last line spells it. The same sources built into two directories share one entry. The
Compiler's fingerprint is in the key because `esc` is what a Compiler developer runs, so an edited Rewriter must never
reuse a bundle. `EMITTER` stands in for `esc`'s own code.

`compileFile` takes the key from the linked graph and reads the cache before emitting. So the front half always runs:
every Diagnostic about the source is reported, and `esc watch` still learns which files a build reads. A hit skips the
emitter. Some compiles bypass the cache:

- A mutated compile neither reads nor writes it. A mutant stored under the real sources' key would be served as the
  Program, and reading would hand the mutant run the unmutated bundle.
- A compile that enumerates mutation sites writes the cache but never reads it, because the sites are collected while
  simplifying.
- An emit that reported Diagnostics is not stored, since a hit would skip the stages that report them.

The JavaScript client keeps a cache of its own in another area. `ESSENCE_CLI_CACHE=off` turns this one off, which is
how two runs are compared, while the client has no off switch. A run that may not keep an entry writes a scratch
bundle, under a name no entry has.

A watch session writes an entry per save, so `prune` keeps the newest `KEPT_BUNDLES` by modification time. A
content-addressed file is never rewritten, and `readBundle` renews the time of a hit, so the time is when the bundle
was last used. Pruning runs only after a write, and a wrongly evicted entry costs one rebuild. A build with an output
of its own goes on where the cache can not be written.

Every process prunes the one cache, so a cached file can be gone as soon as it was read or written. A project with more
than `KEPT_BUNDLES` test files even evicts its own. So `run` and `test` never go back to a cached file. Their request
names a `holdIn`, a staging directory of their own. `holdBundle` links the bundle into it while `compileFile` still has
the bytes, or writes them where the link fails. The outcome names both: `heldFileName` is the file to run or load, and
`outputFileName` is the cache's.

### The sizes of outputs

`src/outputSizes.ts` remembers a size for each output, so that the report can print `90.8 kB ▲ 1.2 kB` for one that grew
and `90.8 kB ▼ 3.1 kB` for one that shrank. The sizes live in `sizes/` inside the bundle cache, one small file per
output. Its name hashes the output's absolute path and the flags that change the size, so a `--minify` build is compared
with the last one. The toolchain is not in the name, since a change from an upgrade is worth seeing.

A change is reported from 1 kB and 1% on, up or down. The remembered size is the one last reported, and it moves only
when a change is reported. So small changes add up over several builds, or cancel out, and no byte is reported twice or
lost: the reported changes sum to the real one, give or take the last unreported part.

Each file is replaced as a whole, so builds that run at once never share a half-written one. Of two builds of one
output, the last to finish counts. A size that is missing, damaged or can not be written is no size, and the report then
says nothing about a change. Sizes are forgotten with the cache, and beyond `KEPT_SIZES` outputs the one built longest
ago goes first.

### Cleaning the caches

`src/caches.ts` lists the files of every cache for `essence cache`, and deletes them for `essence cache clean`. A variable
can name any folder as a cache, and people do name their home directory by mistake. These rules keep that harmless:

- A file counts only where its name and its place are those that the toolchain gives. `stores` holds the patterns, also
  for the caches of the compiler and the client. A new kind of file needs an entry there. `caches.spec.ts` fills every
  cache through the commands that write it, and fails on a file that no pattern knows.
- In a folder that `ESSENCE_*_CACHE` names, the text of a file has to fit as well, since another program can name its files
  by a hash too. The default folders belong to the toolchain, so there nothing is read and the list stays quick.
- Only files are deleted, with `unlink`. It neither follows a link nor removes a folder. A link inside a cache is never
  one of the toolchain's files, and `sizes` and `crashes` are entered only where they are real folders. The folder of a
  cache itself may be a link, since the toolchain writes through it.
- Whatever else is there stays, and the report says so.

Other processes may be using the cache. A missing entry is a miss for all of them, and a run holds its own bundles. Two
cases would break a run, so `clean` leaves both alone. A folder could go between a writer's `mkdir` and its write. A
temporary file could go before its writer renames it, so one that is younger than a minute stays. Its process is not
asked, since a container that shares the folder has process IDs of its own.

Crash reports stay unless `crashes` is named, because nothing can make them again.

## The rerun command

`src/rerun.ts` writes the command under a failed test's `FAIL`. It has to run that test and no other, so it picks the
shortest filter that names it alone: its name, then its suites and name, then its whole key under `--exact`. Whether a
filter names another test is asked of the runtime's `matchesFilter`, over every test of the run. That holds all the
command can reach, since a run compiles whatever the test's own file imports.

The command repeats the flags that decide whether the test runs at all, such as a `--tag` the project skips. It repeats
`--seed` only for a property test that found a counterexample. `shellWord` quotes for `sh`, `bash` and `zsh`, and
`rerun.spec.ts` hands the printed commands to each of them.

## Usage errors

A `UsageError` says where its mistake is by what it means: the value of `--jobs`, or every file after the first. Most
code that finds one has no command line at hand, so `src/commandLine.ts` finds the word in the arguments, and
`src/usageError.ts` prints it with a mark below.

An error may also carry a `Correction`, the words that were very likely meant. `closestName` gives one only where no
other name is as close. The corrected command is printed if the parser takes it, it has the files it needs, and it does
not write over a source. A correction that would write or delete what the typed command did not ask for is left out of
the error itself, as for `--mutate` beside `--update`.

The command line goes into CI logs, so the report shows only the words that can not be a secret: the command, the
options the command knows with their values, names of `.es` files, and names of things that exist. Anything else is
written as `…`, and a corrected command that would need it is not printed. `usageError.spec.ts` gives the printed
commands to `bash` and `zsh`, and holds the reports on the website to what the command prints.

## Mutation runs

`essence test --mutate` asks whether the tests would catch a bug, where coverage only says a line ran. `runMutation`
works in three steps:

1. A baseline compile with the coverage counters in, which also asks every Module for its mutation sites. It runs
   once, and each test records which points it reached.
2. An attribution join turns "this line ran" into "these tests reach this site", by position.
3. For each site, one mutant is compiled through the same warm Session and run against only the tests that reach it.

The baseline must compile and pass, since every verdict rests on it. A focused baseline is refused under any filter:
the silenced tests would leave their sites looking unreached.

The run makes one seed and hands it to the baseline and every mutant. A property test that reaches a site draws the
same values from a mutant that it drew from the code, so a kill is reproducible. The corpus is read once and replayed
first, so a mutant that brings back a remembered bug meets the case that caught it.

A mutant ends in one of five verdicts. It is `invalid` when it does not compile, since the tests never saw it. It is
`hung` when it runs out of time, which counts as caught: a run that never ends is noticed. It is `killed` when a
covering test fails, or when its bundle will not load, its runner throws or its Worker dies. It is `survived` when every
covering test passes, and `uncovered` when no test reaches its site.

`--mutation-limit` caps how many mutants are compiled. Uncovered sites cost nothing, so they are all recorded whatever
the limit. Sites past the limit are neither judged nor dropped. `mutation-end` counts every site, so the unjudged ones
are the remainder, which the human report states. The run exits 0 unless `--strict` is given and a mutant survived.

`src/mutationReport.ts` draws one report per file with the Compiler's Diagnostic renderer, though a survivor is no
Diagnostic of the source. The mutants of one place that ended alike share a label, whose sentence `describeTogether`
puts together. The score is the caught share of the judged mutants. It is rounded down, and its bar is never full
while a mutant survived. The badge follows the exit code: yellow with survivors, and red where `--strict` fails them.

On a terminal, `src/mutationProgress.ts` shows a bar over the counts so far, and the score takes the bar's row at the
end. The sites of a file follow each other, so its report is printed above the bar once its last site is judged. The
bar counts every mutant that ran, hung and invalid ones included. Sites that no test reaches are known before the
first mutant, so their count stands from the start.

Under `--json`, each verdict is streamed as it is reached. The baseline's events are written only on an early exit,
before a `mutation-end` of zeros. Those of a baseline that did not compile are its `not-compiled` events. They are not
streamed live, because a passing test's event carries its duration, so two runs at one seed would write different
streams.

### The mutant Worker

`import()` never unloads a bundle, so mutants are loaded into a Worker, `src/mutantWorker.ts`, rather than into the
command line's own process. The Worker reports itself exhausted after `BUNDLE_LIMIT` bundles, and the driver replaces
it. The Language Server recycles its test Worker the same way. The Worker never compiles: the compile pool does,
through the Session that already holds the graph. Only paths cross in and only events cross out, because a value's
hidden Type key is a Symbol of the runtime instance that built it.

What a Module writes in the Worker is dropped. The baseline showed it once, and every mutant would repeat it.

Each mutant is emitted into a fresh directory, for the reason test bundles are staged. The snapshot and corpus stores
belong to the run, so they cross once per Worker in an `init` message.

The driver waits on each mutant for `mutantTimeout`. It listens for `exit` as well as `error`, since a Worker can
vanish without an error. Only terminating stops a hung mutant, so a timeout, a dead Worker or an answer
that could not cross the port all replace the Worker.

## When compiles go to workers

Booting a worker and importing the Compiler into it takes a fixed time, so `src/pool.ts` only uses workers when a batch
holds enough divisible work. `shouldUseWorkers` decides:

- An explicit `--jobs` decides alone, so either choice can be measured against the other.
- A single entry stays in process. One entry is one graph, which one worker would compile anyway.
- Emitting costs a fixed amount per entry: one esbuild run, and the shared standard library prelude rewritten into
  each bundle. So the entry count predicts the gain, and `PARALLEL_ENTRIES` is the threshold.
- Checking costs in proportion to the source to enrich. The standard library comes from a snapshot rather than being
  enriched in each process, so little is left to divide, and `PARALLEL_BYTES` is high.

A build whose bundles are all cached costs what a check costs and would be faster in process. That is only known after
linking, which is the work itself. The pool assumes the build is cold, because a cold build loses more in process than
a cached build loses in workers. A watch rebuild needs no rule of its own: it nearly always wakes a single entry.

`MAX_WORKERS` is small and does not follow the core count, because esbuild runs threads of its own in every worker.
Workers share nothing, so `groupEntries` groups the entries whose graphs overlap, judged one import deep, and each
group goes to one worker.

## Watching files

`src/watcher.ts` is the file watching that `esc watch` and `essence test --watch` share. They differ in what they do
with a change, not in how they notice one. The rules match `watchModule` in the client package:

- One watcher per directory rather than per file. Many editors write a temporary file and rename it over the original,
  which ends a watch on the file itself. A directory watch survives that, and also sees a file deleted and recreated.
- A directory event only says that something happened there. On macOS a rename is reported under the temporary file's
  name, so the event's file name is never trusted. The event is a prompt to reread the signatures.
- A signature is `mtimeMs:size`, captured only for a file not seen before. A save can land while a rebuild runs, and
  adopting it as the baseline would wait for a change that already happened.
- A directory watcher is not armed when `fs.watch` returns, and a busy machine can lose an event outright. So the
  signatures are also read on a timer, every `DEFAULT_POLL` milliseconds, and the events stay because they are faster.
- The files of a report are read once more right before it, and one that moved again waits for another debounce. A save
  is more than one step: on Linux, `writeFileSync` can move the time of the file after the text is there, and no event
  has to say so. The timer would find that later, and one save would run twice.
- The watch starts before the status line appears, or before a log in a pipe says `watching for changes`. A save made on
  reading that would otherwise become the baseline and never be reported.

`essence watch` watches the files of its entries. `test --watch` also watches every directory and every file that the
search for tests looked at, since the next test may be written into any of them. That can be thousands of places:

- On macOS and Windows, one recursive watcher covers a project. A watcher per directory took a minute to start for 5,000
  directories on macOS, since each new one sets up all of them again. Elsewhere a recursive watcher is made of one per
  directory anyway, `node_modules` among them, so there the searched directories get one each.
- An event only makes the watcher read the directory it is about. Events about places the search leaves out read nothing.
- The short timer reads the files that the tests reach. `PROJECT_POLL` is for everything else, where reading it all
  twice a second would keep a processor busy.
- A search asks `watch` whether anything moved since it began, and then runs again. So a file written before its
  directory was watched is not lost.

In `src/testWatch.ts`, everything a test watch session keeps between cycles is a `WatchSession` record. The cycle, the
watcher's callbacks and the key handler are functions that take it.

`src/watchDisplay.ts` is what both show besides their log: the status line, the tab's title and the notifications. `src/watchState.ts` keeps the last outcome of every entry and turns it into one `WatchResult`, which all of them
read, so they always agree. The result of `test --watch` adds the counts of the tests.

Code of the project writes to the same screen without going through `Terminal`, so it would write over a pinned line:

- `watch --execute` pins nothing and draws no progress while a program runs.
- `test --watch` runs the project's code in its own process, and a timer that a test left behind can write long after
  its run. So for the whole session, `redirectOutput` prints everything above the live lines. The session writes
  through `createOwnTerminal`, which a redirection does not reach.

Nothing in the process reacts while a test keeps the thread busy, neither a signal handler nor the reader of the keys. In
raw mode, Ctrl+C is only a key, so a test that never ends could not be stopped. So `listen` in `src/testWatch.ts` takes
both away before the project's code runs, and before a compile on the main thread. The terminal then turns Ctrl+C into a
signal, and that ends the process at once. It also finds the terminal in its usual mode, since Bun no longer restores it
at a signal once a handler for that signal was removed. What is typed meanwhile is read when the run ends.

### The keys

`src/keyInput.ts` reads the keys of both commands in raw mode, and gives the terminal back for a run, for Ctrl+Z and at
the end. These rules keep a key from doing what nobody asked for:

- Several letters at once were pasted, so none of them is a key. `u` acts only as a single key.
- What was typed during a run is fetched from the terminal after it. It may be about the report before, so `u` then asks
  to be pressed again.
- Such a key can also arrive just after the report, and nothing about it says when it was pressed. So `u` asks as well
  until the report has been on the screen for `READING_TIME`, and so does the next `u` after it has asked.
- Ctrl+C quits wherever it comes, a typed line included.
- Ctrl+Z stops the whole job, as a terminal does it. The mode is set again at `SIGCONT`, since a shell may change it.

`src/linePrompt.ts` is the line that `t` and `p` open. It is drawn as a live line, so it must never wrap. `cellsOf`
counts the cells a text can take at most, with two for wide characters. No cycle starts while the line is open, since
the terminal has its usual mode during one. A save waits in `pending` until then.

A filter by file works as if only those files had been named. `shownEntries` is that list, and the report, the verdict
and the claims of the Modules read it. An entry that changes while it is left out goes into `stale`, and is compiled
once it is shown again. `f` and `u` compile nothing. They run a few tests by their ids from the bundles in memory, and
`withResults` puts the new events where the old ones were.

An inline snapshot is written into the source text of the last compile. So `u` first compares that with the disk, and
writes nothing over a newer save. The watcher then reports the written file, and `recorded` keeps the status saying what
was recorded.

### Ending a session

In `src/watch.ts`, one function, `release`, undoes what a session changed outside itself, for `q` and for every signal. It aborts a
signal that ends the progress of a running build as well, since a build whose workers are gone never settles.

Bun and Node put back the terminal mode they started in when they end. So the keys are switched on before the first
program starts, and `release` restores the terminal only after the program has ended.

A session also ends when its terminal is gone, such as after its window was closed:

- The system takes the terminal away once the shell that leads it has ended. Setting its mode then fails. An error in a
  signal handler does not end the process under Bun, so both commands call `process.exit` whatever fails before it.
- SIGHUP reaches only the job in the foreground. So `readKeys` listens for the end of the input as well, and calls
  `hangUp`.
- The timers of the watcher keep the process alive until it is closed. Bun keeps a core busy while a top-level `await`
  waits and nothing else is left to wait for, as when the watched directory is deleted.

A spec that starts a session has to end it even where the spec fails or its runner is killed. `onTerminal` kills
everything that was started on its terminal, and a killed runner closes the terminal. A session on pipes gets no
signal then, so it is started with `endWithRunner.ts`, which ends it with its stdin.

## Crash reports

A throw of the toolchain takes one of two ways. A stage that throws becomes an `internal-error` Diagnostic with a
`stack` and a `stage`, so that the rest of a batch still compiles. `crashesOf` in `src/crash.ts` reads the crashes of
a run off its Diagnostics. Anything else comes to `reportFailure` in `src/failure.ts`, from the `catch` in `run` or
from the handlers that `main` installs for what nobody caught. `essence format` has no outcomes, so it reads the crashes
of its run off the `trace` of each refusal.

`src/trace.ts` decides whose fault a throw is, and only the toolchain's is a crash:

- A refusal of the machine, such as a full disk, is told by the error's code. `ENOENT` and its like count only for a
  path outside the toolchain, since a missing file of its own is a bug. In a compile it is a `file-system-error`.
- A throw in the project's JavaScript has its innermost frames in a bundle. A thrown text has no frame, so it counts
  as the project's once `loadBundles` has run.

The report is named by a hash of the version and the crashes, so a session that crashes at every save writes one file.
The hash leaves out the frames of the runtime itself, whose place can differ between two equal crashes.
It is written at once, since the process may be about to end. A report that can not be written is printed.

`src/crashIssue.ts` fills in the address of a new issue. That text can end up in public, so it is put together from
the toolchain's own words: the name of a built-in error, frames inside the toolchain, and the options that the command
table knows. The message of the error is left out, since it can quote the program. Frames are dropped until the
address has at most 2000 characters, where some terminals stop drawing a link. The specs decode the address and look
for planted words. Nothing may open it or send it.

A worker that dies without an `error` event fails its job through `exit`. Without that the batch would never end. A
crash on a mutant leaves it `invalid`, and the run names the report under its score.

`crashing.ts` in the specs makes the toolchain throw. It is a preload that changes a source file as Bun loads it, so
the shipped command has no switch for it.

## GitHub Actions

The format `github` is the default where `capabilities.githubActions` holds. `createContext` then puts a `WorkflowLog`
into the context as `github`, and every printer asks `reportToGitHub` first. The rules that the runner reads a log by
are in its source, in `ActionCommand.cs`, `ActionCommandManager.cs` and `ExecutionContext.cs`:

- A command is a line that starts with `::`, behind any whitespace. The older `##[error]` counts anywhere in a line.
- A step keeps the first ten annotations of each kind, and 4096 characters of each. `WorkflowLog` counts over the whole
  run, so the settings come first, then the errors of the compile, then the failed tests.
- stdout and stderr are two pipes, read apart. Only the order within one is certain, so every command goes to stderr.

Two things keep the project's text from being read as a command. The reports quote names and source, so `out` and `err`
of the terminal set a word joiner into whatever looks like one. `raw` leaves a text alone, for the commands and for data
such as that of `dump`. The project's own code writes straight to the streams, so `hold` stops the commands before it
runs, and `release` starts them again. A test can leave a timer behind that prints later. So a run of tests holds the
commands until the process ends, and `report` opens the hold for its own lines. `run` releases them once the program has
ended. What a program wrote to stdout last can then be read after the release, since that is the other pipe. Writing the
token to stdout would be certain, and would spoil the output of a program whose stdout goes to a file.

`src/jobSummary.ts` writes the Markdown. `codeSpan` spells every sign as an entity, which no part of GitHub's Markdown
reads, not even a table. The runner drops the whole summary of a step over 1 MiB, also what other commands wrote there.
So a section counts the size of the file, and leaves out rows or itself.

The specs never see `GITHUB_ACTIONS`, since `scripts/testEnvironment.ts` takes it away. One that wants it sets it.

## The JUnit report

JUnit XML has no specification, so `src/junit.ts` writes what the parsers of the hosts read:

- **GitLab** (`lib/gitlab/ci/parsers/test/junit.rb`) shows the text of a `failure`, an `error` or a `skipped`, and not
  its `message`. It tells tests apart by their suite, `classname` and `name`, and drops one that has all of another.
- **Jenkins** (`SuiteResult.java` and `CaseResult.java` of the `junit` plugin) takes a `classname` up to its last dot
  for a package. A suite without a case is left out, so a file that did not compile has to have one.
- **Buildkite** needs a `classname` and a `name` on every case. Its annotation plugin reads no case outside a suite.
- **Azure** (`JunitResultReader.cs` of the pipelines agent) shows the `message` first, and the text as a stack trace. It
  wants a `timestamp` on every suite to know how long the run took.

So `message` is the short of it and the text has everything. The suites of a file are a part of the test's name, since
the hosts flatten a nested `testsuite` in different ways. One character that XML 1.0 forbids makes a host refuse the
whole file, so `escapeXML` spells those out. The spec reads every report with a strict reader of its own.

## The doctor

`src/doctor.ts` holds the checks of `essence doctor`, and `src/doctorReport.ts` draws them. A check returns a `Finding`:
lines for the screen, problems, and `facts` for `--json`.

- A problem needs a `help` that says what to do. `keepsFromBuilding` is only for what would stop every build, since it
  makes the badge red and the exit code 1. Something that is absent or turned off on purpose is no problem.
- `settle` runs one check, and turns a throw or a check past its `patience` into a warning. The checks run one after the
  other, since the compiler keeps the thread busy and the others would seem late. A timer can not end a synchronous read.
  So `checkProject` looks at each file before the reader of the settings opens it, as a pipe would hold it up for ever.
  After a late check, `leave` ends the process, since what that check waits for keeps it alive. Node even waits for it in
  `process.exit`, so there the process is replaced. `smoke.ts` tests that, as the specs run under Bun.
- What `--json` writes can end up in public. So `facts` holds no path, no name from the project and no value of a variable,
  and a problem is written as its `id` and its place, without its message. The spec plants a word wherever one could
  come from, makes every check fail, and looks for the word. A new fact or check belongs in that spec.
- `explainCapabilities` in `src/capabilities.ts` works out why something is off, beside the detection. A spec tries pairs of
  settings, and holds each reason to the answer.
- The version of the extension comes from the list that VS Code keeps in the home directory. An editor whose list is not known
  is left out, and nothing is guessed from folder names.

## The help screens

Every screen is drawn from the command table in `commands.ts`, which the parser
reads too. `-h` has to fit 80 columns and 24 rows, and a spec measures it for
every command. An option stands in its `group` there, and one marked `rare` is
only named. So an option that makes a screen too tall is either marked `rare`,
where few readers look for it, or gets a shorter summary. The manual opens with
the same screen and describes every option in full. `-h` never opens the pager.

The overview has the same limit. A command marked `rare` gets no line in its `-h`, which only names it after `ALSO`. The
full overview shows every command. `words` in the table are the words that a command takes where others take files, such
as `clean`.

In the table's prose, a flag and a `<placeholder>` are found without any mark.
Backticks mark whatever else can be typed, such as a command, a key or a
setting. They are never printed, so a sentence has to read well without them. A
paragraph that starts with spaces is an example of the project file, and is
highlighted as JSON.

## Explaining a code

`essence explain` prints an entry of the website's Diagnostics page. `src/explain.ts` reads the page itself, so there
is one source and nothing to regenerate. A checkout reads it in `packages/website`. Staging copies it into the
published package, where `files` in `scripts/publishing/packages.ts` names it and `entriesFileFor` finds it.

The renderer knows the Markdown the entries use: paragraphs, flat lists, tables and fences, with code, links and
emphasis inside them. `src/tests/explain.spec.ts` renders every entry and fails on markup that comes out as text. A
page is read only when `explain` runs, so no other command pays for it.

## Completing in a shell

`essence completions` prints a script made from the command table. `src/completions.ts` turns the table into a
description of what can stand at each place, and `completionsForZsh.ts`, `completionsForBash.ts` and
`completionsForFish.ts` write that down for their shell. So a new command or option is completed without a change to
them. What an option's value is follows from its `placeholder`: `a|b` are words, `path` and `file` are files, and
`directory` is a folder. `completes` says it where the placeholder does not. A command says what its arguments are with `takes`, or
with `words` where they are fixed. The spec fails for an option or an argument that says neither.

Everything that is fixed is in the script, so most presses of Tab start no process. Only the names and tags of tests
are asked for, with the hidden `essence __complete`. `src/start.ts` answers it before it loads a command, which takes
about 25 ms in place of 75. It reads one small file, compiles and runs nothing, and prints nothing where anything goes
wrong. The script asks the program that printed it, by its whole path, and falls back to an `essence` on the path.

`src/testNames.ts` keeps that file, one for each project, in `names/` inside the results cache. The result records
themselves can not answer: there is none for a file with a failed test or a property test, and finding those of one
project means opening every record. `essence test` and a watch session write the file after a run, also when they were
narrowed, since a test that is left out still has an event with its name. A file that does not compile keeps the names
it had.

A test's name can hold anything, and a shell must never run a part of it. An answer is a whole line and is never
evaluated. zsh and fish quote what they insert. bash 3.2 does not, so its script does, for the quote that is open at
the cursor. A name with a character that acts on a terminal is not offered at all. `completions.spec.ts` types into the
real shells with such names, and skips a shell that is not installed.

bash also splits the line by `COMP_WORDBREAKS`, and replaces only what follows the last break. So the script reads
`COMP_LINE` itself, and cuts off each candidate what bash keeps. It has no descriptions either: the script puts them
behind the candidates, which works since bash inserts only what they have in common.

## The benchmark report

`src/benchmarkReport.ts` shows what `essence test --bench` measured. The runner judges each time against its baseline, and
the report only shows that status. Never compare a time here: the limits in the legend are the runner's own constants.

- The tree leaves out every benchmark in the table, which stands under each reporter. A benchmark whose body failed has no
  time, so it stays in the tree.
- A baseline from another machine or Bun version has a mark behind its time, and a line under the table says where it is
  from. It names only what differs. A table without such a baseline has no mark and no room for one.
- A change within the limits is a percentage, and one past them a multiple in words. They differ without colour too.
- The bar has one step for each power of ten, and the axis over it names where a step starts. That is how a reader can tell
  that the scale is not linear.
- The numbers are never dropped and no name is cut. As the window narrows, the steps shrink, then a few long names take a
  line of their own, then the bars go, and last every name stands over its numbers.
- `testWords` picks the words of the badge, and the verdict alone picks its colour. `BASELINES RECORDED` is for a run where
  no benchmark had a baseline, since nothing was compared.
- `compareBenchmarks` pairs the benchmarks of one name in several suites of one file. Two files may use a name for
  different things, so it never pairs across them. The fastest is held against each other one, by this run's times.
- Two suites within `REGRESSION_RATIO` of each other are `similar`, and the report names no winner. `--json` writes each
  comparison as a `benchmark-comparison` event before `run-end`.

## Settings and flags

`resolveProjectOptions` is where the build, coverage and case-count settings in `essence.json` meet the flags that
say the same thing. `resolveContracts` and `resolveFilters` in `src/test.ts` do the same for `test.contracts` and
`test.skipTags`. Three rules cover the pairs `resolveProjectOptions` resolves:

- A value a flag names is the flag's when given, else the project's, else the default of whatever reads it. Such
  flags are `--out`, `--cases`, `--coverage-report` and `--coverage-out`.
- A value a flag turns on, such as `--sourcemap`, `--minify` or `--embed`, is on when either says so and off under the
  `--no-` twin. Both twins at once are refused, since a run must be one or the other.
- The Optimiser runs unless the flag or the setting turns it off, and the passes left out are the union of both lists.

`--coverage` itself has no setting. Collecting coverage is a choice about one run, while the report's format and
directory are facts about the project. A configured format is what a `--coverage` run writes, and turns nothing on by
itself.

## The coverage minimum

`src/coverageMinimum.ts` holds a `--coverage` run to `test.coverage.minimum`. Like the report's format, the minimum
turns nothing on by itself.

- A total is the sum over the files of the table, not an average of their percentages. It is compared in whole lines:
  `missingFrom` answers how many more would be enough. No percentage is compared, so no rounding lets a total pass.
- The minimum is about the project, so only a run of all of it is checked. `narrowsTheProject` reads the command line,
  and a `focused` test narrows a run as well. `whyUnchecked` gives the reason that the table prints.
- A coverage run never replays a result, so its counts are always those of this run. A watch session keeps the events
  of every entry, so a cycle that reran one file still totals the whole project.
- `EXIT_COVERAGE` is 3, since 1 and 2 already say something else about a test run. It comes last: a failed test, a file
  that did not compile and a leftover focus each have more to say. The shortfall stays in the last line beside a
  failed test.

### Files that no test reaches

`src/untestedFiles.ts` finds and counts them, for a run of the whole project only.

- A source file of the project is one that the walk of `essence test` finds. `findSources` already applies `exclude`, and
  the search answers with every file beside those that hold tests.
- What a test reached is read off the `coverage` events, not off the import graphs. An entry can compile and still
  load nothing, such as one with an empty `tests` section, and its files would be lost.
- Counting comes after the tests. Only then is it known what they reached, and whether a `focused` test narrowed the run.
- `CompileRequest.countsCoverage` stops a compile after the simplifier. Nothing is emitted, so nothing of such a file can
  run. The compile has a Session and workers of its own, by the rules of `check`, since it emits nothing.
- A file that does not compile fails the run as any other does. It leaves no row in the list of the tests, since the
  live rows have settled by then. An error that a test's entry reported already is not repeated.
- A watch session keeps the outcome of each file in `createUntestedCounts`, and drops it when something in the file's
  graph changes, also where that happens while the file is counted. A save that no entry reaches starts a search, and a
  search that finds nothing new for the tests recounts.

## Live output

A command that takes a while draws lines at the bottom of the screen and redraws them in place. They settle: when the
run ends, the report takes their place with the same rows and columns, and no line moves. These files share the work:

- `src/terminal.ts` holds `LiveRegion`, the lines on the screen. A terminal has one, `terminal.live`.
- `src/spinner.ts` holds `Progress`, which decides when a frame is drawn. A run shows nothing until it proves slow.
- `src/liveRows.ts` holds `LiveRows`, a list of rows that may be taller than the screen.
- `src/compileProgress.ts` draws a compile. Its rows come from `src/report.ts`, where the report takes them too.
- `src/testProgress.ts` draws `essence test`, from the compile to the last test. Its rows come from `src/testReport.ts`.
- `src/mutationProgress.ts` draws `essence test --mutate`. Its counts come from `src/mutationReport.ts`.

`LiveRegion` keeps these rules:

- Everything printed through `terminal.out` and `terminal.err` goes above the live lines. Nothing has to take them down
  first. A child process that writes to the same screen does not go through them, so clear the region before one starts.
- `render` replaces the live lines. Its second argument leaves the region in the same frame and is never redrawn.
- `pin` keeps lines at the very bottom, under whatever `render` draws, as a status line needs.
- `hold` takes the region down while its body prints, and draws what is left once afterwards. `Progress.replace` ends a
  run this way, so there is no empty frame before the report.
- Each change is a synchronized frame, from `CSI ? 2026 h` to `CSI ? 2026 l`. The terminal shows it whole, even where it
  takes a write to each stream. A terminal that does not know the mode ignores it, so nothing detects it.
- `room` is how many rows `render` may fill. A line wider than the window wraps, and `rowsOf` counts the rows it takes.
  Lines that do not fit are dropped from the top, so draw no more than `room`.
- The cursor stays visible. Hiding it would need a signal handler to bring it back. A handler can not run while the
  main thread compiles, so Ctrl+C would do nothing until the compile is over.
- To clear the whole screen while lines are up, do it in the body of `hold`.
- A pipe, a CI log and a dumb terminal get no live lines. What is printed goes to them unchanged.

`TabProgress` shows the same progress in the terminal's tab or the taskbar, through OSC 9;4. A tab keeps its bar until
it is told to drop it, so a signal has to clear it first. That works only while the main thread is free, so only a
compile in workers sends any. Those are the long ones. A mutation run sends it while its mutants run too, since they
run in a Worker and compiling one takes a moment. `TestProgress` clears it as soon as the compile is over. The
project's own code runs on the main thread after that, and with a handler in place Ctrl+C would wait for a test that
never ends.

### The tests

Rows can not turn into a tree without a jump, so `drawsRows` in `src/test.ts` decides before anything is drawn. A run
gets rows where its report will be `files`: when `--reporter` says so, or when the tree can not fit on the screen. The
number of tests is not known before the compile, so `rowsOfTree` counts the lines that start a test in the sources.
Every other run draws one line, and `chooseReporter` picks the reporter at the end by the rows the tree really has.

- The report of a run with rows is always `files`, even where the estimate was wrong and the tree would have fitted.
- A run narrowed by `--filter` or `--tag` gets no rows, since most of its files would have none to run.
- `runSuites` tells `onPlan` every test before the first event, replayed ones included. So the number of dots is fixed
  before one is filled, and a row settles only once all its tests are reported.
- A Module that came with an entry, and is none itself, gets a row below the others.
- Nothing is drawn while a test keeps the thread busy. A frame can be old by `Pace.minimum` then.
- While the region may be up, `redirectOutput` hands what Modules print to the terminal, which prints it above the rows.
  Without a region, `redirectStdout` sends it to stderr as it comes.
- Compile errors wait for the report, and stand between the rows and the failures.

`test --watch` draws the same for each of its runs, and clears the screen for each report:

- With rows, it clears the screen before the first frame, so that they stand under the new header from the start. A run
  that ends before that has cleared nothing yet, and shows no empty screen.
- With one line, the last report stays above it until the compile is over.
- The rows stand for every file of the session. A file that does not run again shows its last result, and `testsIn`
  reads that from the events the session kept. `onPlan` decides, since a run can reach more than what was compiled.
- The bar counts only what this run compiles and runs.
- `below` keeps two lines free for the status line, so that a full screen does not scroll when it comes back.

To add a live report, render its rows with the function the report uses, and fix the width of every column before the
first frame. A batch taller than the screen lets the rows at the top go, but only once they can not change. Then the
report prints the rest. `liveOutput.spec.ts` holds both to it: it plays random batches on an emulated terminal and
compares the last screen with the report alone.

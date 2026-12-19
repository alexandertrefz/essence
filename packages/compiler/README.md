# @essence-lang/compiler

The [Essence](https://github.com/alexandertrefz/essence) compiler: source text
in, JavaScript out.

The compiler is a pipeline, and the package's exports are its stages rather
than one barrel — a front end composes the stages it needs:

| Subpath | Stage |
| --- | --- |
| `@essence-lang/compiler/lexer` | source text → tokens |
| `@essence-lang/compiler/parser` | tokens → AST |
| `@essence-lang/compiler/enricher` | AST → typed AST, against the standard library |
| `@essence-lang/compiler/validator` | semantic checks over the typed AST |
| `@essence-lang/compiler/simplifier` | typed AST → typed simple AST |
| `@essence-lang/compiler/optimiser` | simplifications on the typed simple AST |
| `@essence-lang/compiler/rewriter` | typed simple AST → JavaScript module text |
| `@essence-lang/compiler/bundler` | module texts → one self-contained ES module, via esbuild |
| `@essence-lang/compiler/embed` | the whole pipeline in memory, for an embedding host |
| `@essence-lang/compiler/fragments` | one expression, compiled at a place of a Program that runs already |
| `@essence-lang/compiler/modules` | module graph resolution |
| `@essence-lang/compiler/diagnostics` | the Diagnostic type, codes and rendering |
| `@essence-lang/compiler/documents` | position and text-document helpers |
| `@essence-lang/compiler/helpers` | shared utilities |
| `@essence-lang/compiler/printType` | rendering a Type back to Essence notation |
| `@essence-lang/compiler/cache` | where the toolchain's on-disk caches live |
| `@essence-lang/compiler/analysis` | every stage's Diagnostics for linked Modules, in one list |
| `@essence-lang/compiler/compileMode` | what a compile asks for beyond the implementation: tests, contracts |
| `@essence-lang/compiler/configuration` | reading the `essence.json` project file |
| `@essence-lang/compiler/testing` | a test run's events, read back into results and Diagnostics |
| `@essence-lang/compiler/mutation` | the mutation sites a simplified Program admits |

Two things every process would otherwise rebuild, the enriched standard
library and the simplified and optimised prelude derived from it, are kept as
snapshots under the platform's cache directory and read back instead. They
depend on nothing a user typed, and their key names everything they were built
from: the compiler's version, the standard library's sources, the runtime's,
the compiler's own code, and the optimiser options. `ESSENCE_COMPILER_CACHE`
moves that directory, and `ESSENCE_COMPILER_CACHE=off` turns the snapshots off.
That comparison is worth making when a compile answers something surprising,
though a snapshot can not survive an edit to the compiler that would change it.

Passing `--sourcemap` through the pipeline emits real source maps: positions
survive from the parser to the rewriter, each module's map rides inline, and
the bundler composes them so the final map names only the `.es` files the
author wrote — the inlined runtime and the standard-library prelude stay
unmapped, which is what lets a debugger step over them.

Most consumers want a front end instead of the stages:
[`@essence-lang/cli`](https://www.npmjs.com/package/@essence-lang/cli) assembles the
whole pipeline behind `essence build`,
[`@essence-lang/client`](https://www.npmjs.com/package/@essence-lang/client) drives
`embed` to load an Essence Module from JavaScript, and
[`@essence-lang/language-server`](https://www.npmjs.com/package/@essence-lang/language-server)
runs the analysis half of it over an editor's documents.

## Development

Working on the compiler itself, from the stages and the three ASTs to what
adding a node kind takes, is covered in
[DEVELOPMENT.md](https://github.com/alexandertrefz/essence/blob/master/packages/compiler/DEVELOPMENT.md).

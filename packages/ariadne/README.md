# Ariadne (TypeScript port)

A TypeScript port of [ariadne](https://codeberg.org/zesterer/ariadne), a
fancy compiler diagnostics & error reporting crate for Rust by Joshua
Barretto, licensed under MIT. The renderer follows upstream
`src/report/write.rs` statement by statement, except where listed under
[Differences from upstream](#differences-from-upstream), and is verified
against the upstream snapshot test suite (see `report.spec.ts`).

```
Error: can't compare apples with oranges
   ╭─┤ <unknown>:1:1 │
   │
 1 │ apple == orange;
   │ ──┬──    ───┬──
   │   ╰─────────│──── This is an apple
   │             │
   │             ╰──── This is an orange
───╯
```

## Usage

```ts
import { Config, Label, Report } from "@essence-lang/ariadne"

let report = new Report({
	kind: "error",
	span: { start: 0, end: 0 },
	code: "E03",
	message: "can't compare apples with oranges",
	labels: [
		new Label({ start: 0, end: 5 }, { message: "This is an apple" }),
		new Label({ start: 9, end: 15 }, { message: "This is an orange" }),
	],
	helps: ["have you tried peeling the orange?"],
})

console.log(report.render("apple == orange;"))
```

A `code` is optional. It shares the header line and the kind's color, in front
of the kind as `[E03] Error: …`, or behind it as `Error[E03]: …` with
`codePosition: "after"`.

`Report.render` accepts a plain string, a `Source`, or — for reports whose
labels point into multiple sources — a `Cache` (see `sources()`). Labels can
be colored individually (`ColorGenerator` produces distinct colors), ordered,
prioritised, and span multiple lines; see `LabelOptions` and `ConfigOptions`
for everything that can be tuned.

The `colors` option replaces any of the colors the labels do not set. Those it
leaves out keep upstream's. `null` is the terminal's default text color, and
`Colors.dim` is that color at a lower intensity:

```ts
new Config({ colors: { margin: Colors.dim, unimportant: null } })
```

## Differences from upstream

- Span offsets are counted in Unicode code points (`indexType: "char"`, the
  default) or UTF-16 code units (`indexType: "utf16"`), the JavaScript-native
  analog of upstream's byte spans.
- The `Report`/`Label`/`Config` builders are replaced with options objects.
- Every color of a `Config` can be replaced through `colors`, and a color can
  be dim. The defaults are upstream's.
- The unstable named-styles feature (`Styleable`/`Config::styles`) and the
  `concolor`/stream-detection integration are not ported. Terminal color
  support detection is the caller's responsibility (`color: false` disables
  styling, `stripAnsi: true` additionally strips codes embedded in messages).
- A `Report`'s `code` can stand behind the kind, through `codePosition`.
  Upstream always puts it in front.
- `wrapLocation` wraps the `file:line:column` over an excerpt, such as in a
  terminal link. Upstream has no such hook.
- `highlight` colors the source text that no label covers, for a syntax
  highlighter, and `boldLabels` draws the text a label covers in bold, unless
  the label is dim. A color can be italic or bold. Upstream has none of these.
- A help can carry a `preview`: a line as the help would have it, under its
  line number, with `+` signs under the new text. Upstream's helps are text.
- A source's `displayLineOffset` shifts the line numbers in the gutter as well
  as the header location; upstream shifts only the header.
- A multi-line label never elides a single middle line, since the `┆` row
  would take the same room; upstream elides it.
- Character display widths use a compact approximation of the Unicode
  East-Asian-width tables rather than the full `unicode-width` data.

## Dependencies

The package is self-contained: no imports from the rest of the repository,
no external dependencies and no runtime-specific APIs.

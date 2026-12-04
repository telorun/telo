# PromQL conformance

The vectors the module's PromQL parser, printer and evaluator are held to. Most are
Prometheus' own test data, taken from **Prometheus v3.5.0** (tag commit
`965e0b1db95f0be33c07a5b4d104653b90935f7b`), licensed under the Apache License 2.0:
`LICENSE` and `NOTICE` are Prometheus' own, copied unchanged.

| Path | From | Run by |
| --- | --- | --- |
| `promqltest/*.test` | `promql/promqltest/testdata/*.test`, verbatim | `nodejs/tests/promql-conformance.test.ts` |
| `parse.json` | every `input` of `testExpr` in `promql/parser/parse_test.go`, with whether it must fail | `nodejs/tests/promql-syntax.test.ts` |
| `print.json` | every `{ in, out }` of `promql/parser/printer_test.go` | `nodejs/tests/promql-syntax.test.ts` |
| `tree.json` | written for Telo: PromQL text and the `Metrics.Expression` tree it is | `nodejs/tests/promql-syntax.test.ts` |
| `telo/labels.json` | written for Telo: the label view of a stored series (`job`, `instance`, `otel_scope_*`, `exported_<name>`), the target a resource names, and the `target_info` series an ingest adds | `nodejs/tests/store-labels.test.ts` |
| `telo/*.test` | written for Telo, in the promqltest format: what Prometheus' data leaves uncovered (`holt_winters`, `info`, `@ end()`) | `nodejs/tests/promql-conformance.test.ts` |

## What each runner checks

- **Evaluation.** Every `load` / `load_with_nhcb` / `clear` / `eval` command of each
  script, in order: an instant or range evaluation compared with the expected series
  (floats to a relative 1e-6, `NaN` equal to `NaN`, native histograms after
  compaction), `expect ordered` in order, `expect fail` / `expected_fail_*`
  refused — the error's message is not compared, since Prometheus' wording is Go's. The engine runs with Prometheus' test defaults: a five-minute lookback and
  a one-minute default subquery step.
- **Parsing.** A `parse.json` input marked `fail` is refused; any other parses, and
  printing its tree and parsing that gives the same tree. Prometheus' expected AST
  is not compared, since the tree is Telo's.
- **Printing.** A `print.json` input parsed and printed is exactly `out`.
- **Trees.** A `tree.json` text parses to exactly its tree, and the tree prints as
  the text (or `printed`).

## Not run

- **Annotations.** `expect warn` / `expect info` and the annotation counts are read
  and not checked: the engine reports no annotations.
- **Prometheus' extra passes.** Its runner re-evaluates every instant query with
  `@` modifiers added and checks a range query against the equivalent instant
  queries; this runner evaluates each command as written.
- **`skips.json`** lists every vector skipped, each with its reason: inputs holding
  invalid UTF-8 (a JavaScript string cannot hold one), two duration-arithmetic
  ranges the parser folds and refuses when parsed where Prometheus refuses them at
  evaluation, one printer vector whose parentheses the tree does not keep, and
  `type_and_unit.test` (the experimental `__type__` / `__unit__` labels, which
  stored series do not carry).

## Updating

Moving to a newer Prometheus tag is a change of this directory: copy the testdata
files and re-extract `parse.json` / `print.json` from that tag's `parse_test.go` and
`printer_test.go`, update the tag and commit above, and add each new difference to
`skips.json` with its reason or fix the engine.

## Label keys

`PROMQL_LABEL_KEYS=<file> npx vitest run tests/promql-conformance.test.ts` (in
`nodejs/`) writes every evaluation's result label keys to `<file>` as
`{ "<file>:<line>": { expr, labelKeys } }` (the `promqltest/` prefix dropped), for checking what a query's labels
are against what is declared about them.

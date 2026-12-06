# XPath conformance vectors

How each analyzer reads a selector of the `xpath` and `xslt-pattern` formats, frozen as data: whether the selector is in the format's grammar, why not and where, and which namespace prefixes its name tests write. Both analyzers read `vectors.json` and answer each row identically, word for word. Editing one expected answer breaks every runner until each implementation gives it.

The two grammars are described by their format entries, `sdk/formats/xpath.json` and `sdk/formats/xslt-pattern.json`, whose own `conformance` sets every format checker also runs. These rows add what a format entry cannot carry: the refusal's reason and offset, and the prefixes `x-telo-namespaces-from` judges.

## Format

`vectors.json` is one object, `{ "rows": [ … ] }`. Each row:

- `id` — unique, `<format>/<valid|invalid>/<case>`.
- `format` — `xpath` or `xslt-pattern`.
- `selector` — the text read.
- `declared` — valid rows only: the prefixes the selector's map declares.
- `expect` — either `{ "invalid": { "reason", "offset" } }`, the refusal's text and the zero-based offset in code points where the reader stopped, or `{ "prefixes": [ … ], "undeclared": [ … ] }`: every prefixed name test in reading order as `{ prefix, offset }` (the offset of the prefix), and the first use of each prefix `declared` does not hold, `xml` excepted — the prefix XML binds itself.

## Runners

- `analyzer/nodejs/tests/xpath-conformance.test.ts` — the Node reader (`xpath-reading.ts`).
- `analyzer/rust/tests/xpath_conformance.rs` — the Rust reader (`xpath_reading.rs`).

The vectors are not built-in vocabulary: nothing under `sdk/builtins/` reads them, and no runtime ships them.

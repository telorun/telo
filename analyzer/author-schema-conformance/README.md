# Author-schema conformance vectors

What a kind's author-facing schema is once its `extends:` chain is folded, frozen as data. Both analyzers answer every row identically, and the kernel's checks at creation read the same answer.

## The rule for a kind with `base:`

Its schema is its own — fields, `required`, rules, projections, the named bindings of a root `x-telo-context` — but for one part of its parent's effective root `x-telo-context`: the `additionalProperties`, where it says what an undeclared root is.

- Two forms are carried: `x-telo-context-from-referrer: "*"` with its `x-telo-context-withheld` and whatever stands beside it, and `x-telo-context-withheld` alone (a barrier). Any other `additionalProperties` says nothing of undeclared roots and is not.
- One naming an entry of the parent's `$defs`, or of a named shape's, is read there, its own keys over the entry's, before it is carried. A parent schema that is itself a `$ref` to a named shape is read as that shape.
- The kind's own root `x-telo-context` is laid over it: named bindings are added, an `additionalProperties` of its own replaces it.
- It passes through any number of `extends:` steps, with `base:` or without.

A kind without `base:` is its parent's schema merged with its own, the root `x-telo-context` joined whole.

## Format

`vectors.json` is one object, `{ "rows": [ … ] }`. Each row:

- `id` — unique, `<form>/<case>`.
- `definitions` — kind documents of a module `Acme`, every `extends:` canonical.
- `shapes` — optional; the named shapes the kinds reference, by canonical id.
- `effective` — the effective author schema of each kind named.

The runners are `analyzer/nodejs/tests/author-schema-conformance.test.ts` and `analyzer/rust/tests/author_schema_conformance.rs`.

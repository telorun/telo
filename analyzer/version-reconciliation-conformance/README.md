# Version reconciliation conformance vectors

Which modules an application loads when its imports name one module at several versions, frozen as data. Every analyzer that loads a module graph reads `vectors.json`. An application that reaches two versions of a module is checked exactly as if every reference to the replaced one named the one it loads, so each case is held to two things: a literal result, and a check of the same files with the replaced references rewritten.

The rule itself is stated in `kernel/docs/modules.md` §6.3.

## Format

`vectors.json` is one object with a list `cases`; each case holds:

- `id` — its name, and `about` — what it shows, in a sentence.
- `entry` — the path of the application's manifest.
- `files` — every file a source can read, keyed by the ref or absolute path it is read at. The value is the file's lines; its text is the lines joined by a line feed, with one more at the end. A ref no file is keyed by does not exist (`not-found`).
- `loaded` — the canonical source of every module the application loads, the entry first, in the order a load reaches them.
- `overrides` — each replaced version's source and the source loaded instead. A version read but asked for by no import that takes part in the choice is in neither this nor `loaded`.
- `versionFindings` — every `MODULE_VERSION_*` diagnostic, whole.
- `rewrite` — the refs to replace in every file, older to newer. Absent where the two forms differ on purpose: versions that conflict, and a version asked for by an import the loaded kind no longer reads.

Every `imports:` map is block style, one entry on one line indented by two spaces, so a runner reverses it by reversing those lines.

## What a runner does

For every case, once with the files as written and once with every `imports:` map reversed:

1. Load the entry and compare the modules loaded with `loaded` (in order as written, as a set when reversed), the redirects with `overrides`, and the version findings with `versionFindings`.
2. Where `rewrite` is present, load the files again with each ref replaced as text, and compare the two loads: the same modules in the same order, the same module identities in the same order, and the same result of a whole check — the entry's findings and every library's — as a multiset, each diagnostic whole and at the range it is shown at.

An implementation is compared with itself in the second step, so a check it does not make yet hides nothing in the first.

## Runners

- `analyzer/nodejs/tests/version-reconciliation-conformance.test.ts` — the Node analyzer.
- `analyzer/rust/tests/version_reconciliation_conformance.rs` — the Rust analyzer.

The vectors are not built-in vocabulary: nothing under `sdk/builtins/` reads them, and no runtime ships them.

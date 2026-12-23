# Role conformance vectors

What the built-in roles mean, frozen as data: every runtime that reads a kind's role — `telo check` and both kernels — reads `vectors.json` and answers each row identically, word for word. A kind's role is the root of its `extends:` chain; editing one expected message breaks every runner until each implementation says it.

## Format

`vectors.json` is one object, `{ "roster": [ … ], "rows": [ … ], "slots": [ … ], "missing": [ … ], "dispatch": [ … ] }`.

Each `roster` entry is `{ name, entryPoint, observedState, acquiresAtInit, dispatchTargets }`, one per role in entry-file order: the role's `Telo.<Name>`, the method the kernel dispatches it through — `invoke`, `run`, `start`, `provide`, `call`, `write`, `mount` or `none` (never entered) — when a resource of it reports observed state — `dispatch`, `init` or `none` — whether a resource of it may acquire what only one instance can hold in `init()`, and the template body keys its kinds may write, each mapped to the roster kinds its target may be (`{}` when they write none). A roster reader lists exactly these roles with exactly these values; `Telo.Executable` is a constraint, not a role, and is absent.

Each row judges the `extends:` value of a `Telo.Definition` / `Telo.Abstract` a module declares:

- `id` — unique, `<outcome>/<case>`.
- `extends` — the value the document declares. Absent means the document declares no `extends:`.
- `code` — `EXTENDS_NOT_DECLARABLE` when the value names a built-in no module kind may extend, or `null` when the value is not refused by this rule (whether it resolves, and whether the chain reaches a role, are judged against the registry).
- `message` — the refusal's text, exactly; `null` when not refused.

Each `slots` entry is `{ name, accepts }`, one per roster entry in entry-file order, `Telo.Executable` included: a reference slot or a zone requirement naming `name` accepts exactly the kinds whose role — the nearest role along `extends:`, the kind itself first — is one of `accepts`, lexically sorted. The roles come from the roster entries' own `extends:` alone, never from a registry.

Each `missing` entry is `{ id, end?, message }`: the sentence of `KIND_ROLE_MISSING` after the kind's label, for a kind whose `extends:` chain is whole and reaches no role. `end` is the kind the chain ends at — the one declaring no `extends:` — quoted as the reporting file spells it, its canonical name in parentheses where the two differ; absent when the kind itself declares no `extends:`.

Each `dispatch` entry is `{ id, extends, key, message }`: the sentence of `TEMPLATE_DISPATCH_ROLE_MISMATCH` for a `Telo.Definition` whose `extends:` is `extends` and whose template body writes `key`, which the role's `dispatchTargets` does not list. A kernel refuses the definition at registration as `ERR_TEMPLATE_DISPATCH_ROLE_MISMATCH`.

A load refuses a refused row through its analysis, as one `ERR_MANIFEST_VALIDATION_FAILED` carrying the diagnostic, whose message is `Telo.Definition/<name>: <message>` (`Telo.Abstract` for an abstract); a kernel's registration guard, the backstop for a definition no analysis read, raises it as `ERR_<code>` with the same message.

## Runners

- `analyzer/nodejs/tests/role-roster.test.ts` — the roster's reader, `telo check`'s half; `roster`, `rows`, `slots` (through the definition registry's acceptance rule), `missing` and `dispatch`.
- `kernel/nodejs/tests/role-roster.test.ts` — the Node kernel's registration guard over `rows` and `dispatch`.
- `kernel/nodejs/tests/zone-role-acceptance.test.ts` — the Node kernel over `slots`, at a zone requirement, against what its load's analysis answers.
- `analyzer/rust/src/role_roster.rs` (tests) — the Rust analyzer's reader; `roster`, `rows`, `slots`, `missing` and `dispatch`.
- `kernel/rust/tests/role_roster.rs` — the Rust kernel's load refuses each refused row and each `dispatch` entry.

The vectors are not built-in vocabulary: nothing under `sdk/builtins/` reads them, and no runtime ships them.

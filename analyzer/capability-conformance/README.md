# Capability conformance vectors

What a `capability:` value on a `Telo.Definition` / `Telo.Abstract` means, frozen as data: every runtime that judges one — `telo check` and both kernels — reads `vectors.json` and answers each row identically, word for word; when each role reports observed state, which every roster reader answers identically; which roles a slot naming a roster entry accepts; and what an `extends:` naming a roster entry is refused with. Editing one expected message breaks every runner until each implementation says it.

## Format

`vectors.json` is one object, `{ "roster": [ … ], "rows": [ … ], "slots": [ … ], "extends": [ … ] }`.

Each `roster` entry is `{ name, observedState }`, one per role of the roster in entry-file order: the role's `Telo.<Name>` and when a resource of it reports observed state — `dispatch`, `init` or `none`. A roster reader lists exactly these roles with exactly these values.

Each row:

- `id` — unique, `<outcome>/<case>`.
- `capability` — the value the document declares, any JSON value. Absent means the document declares no `capability:`.
- `extends` — `true` when the same document declares `extends:`.
- `code` — the refusal: `CAPABILITY_UNKNOWN` or `CAPABILITY_NOT_DECLARABLE`, or `null` when the value is accepted.
- `message` — the refusal's text, exactly; `null` when accepted.

Each `slots` entry is `{ name, accepts }`, one per roster entry in entry-file order, `Telo.Executable` included: a reference slot or a zone requirement naming `name` accepts exactly the kinds whose capability — their own, else the nearest along `extends:` — is one of `accepts`, lexically sorted, and never the entry itself. The roles come from the roster entries' own `extends:` alone, never from a registry.

Each `extends` row:

- `id` — unique, `<outcome>/<case>`.
- `extends` — the value the document's `extends:` declares, any JSON value. Absent means the document declares no `extends:`.
- `capability` — the value the document's `capability:` declares. Absent means it declares none.
- `code` — `EXTENDS_ROLE`, or `null` when nothing is refused.
- `message` — the refusal's text, exactly; `null` when accepted.

A load refuses it through its analysis, as one `ERR_MANIFEST_VALIDATION_FAILED` carrying the diagnostic, whose message is `Telo.Definition '<name>': <message>` (`Telo.Abstract` for an abstract); the Node kernel's registration guard, the backstop for a definition no analysis read, raises it as `ERR_<code>` with the same message.

## Runners

- `analyzer/nodejs/tests/capability-roster.test.ts` — the roster's reader, `telo check`'s half; `roster`, `rows`, `slots` (through the definition registry's acceptance rule) and `extends`.
- `kernel/nodejs/tests/capability-roster.test.ts` — the Node kernel's registration guard; `rows` and `extends`.
- `kernel/nodejs/tests/zone-role-acceptance.test.ts` — the Node kernel's zone matching; `slots`, over every role that can open a zone (a `Telo.Callable` cannot).
- `analyzer/rust/src/capability_roster.rs` (tests) — the Rust analyzer's reader; `roster`, `rows`, `slots` (through the definition registry's acceptance rule) and `extends`.
- `kernel/rust/tests/capability_roster.rs` — the Rust kernel's load; `rows` and `extends`, not `slots`, since this kernel accepts no kind at a reference slot or a zone requirement. It refuses a definition's `capability:` through its analysis, as one `ERR_MANIFEST_VALIDATION_FAILED` carrying the row's code and `Telo.Definition '<name>': <message>`. It refuses every `extends:` on its own (`ERR_UNSUPPORTED_MANIFEST_FEATURE`), after the analysis, so an accepted row with `extends: true` is held only to carrying no capability diagnostic. A row whose value the load's migration rewrites (`capability: <Alias>.<Kind>`) never reaches the roster at load, and is held to the same. An `extends` row with no `capability` is rewritten at load by `extends-role-as-capability`, so a load holds it to the migrated `capability:`'s own outcome; every other `extends` row is refused by the analysis as one `ERR_MANIFEST_VALIDATION_FAILED` carrying `EXTENDS_ROLE`.

The vectors are not built-in vocabulary: nothing under `sdk/builtins/` reads them, and no runtime ships them.

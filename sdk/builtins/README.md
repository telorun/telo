# Built-in vocabulary

One JSON file per built-in document, and one per shared schema fragment under
`fragments/`, read as one lexically ordered set. The **built-in vocabulary** is
every kind a manifest names without an import — `Telo.Application`,
`Telo.Library`, `Telo.Definition`, `Telo.Abstract`, `Telo.Import`,
`Telo.NeedType`, `Telo.CelEnvironment`, `Telo.JsonSchema`, `Telo.Function`, `Telo.Sequence`, `Telo.Target`, `Telo.Value`, the sinks,
the role abstracts, the kernel-declared need types — plus the fragments a
schema points at with `$ref: "telo://manifest#/$defs/<Name>"`.

The files live **here**, beside the language halves rather than inside either,
because the Node analyzer, the Rust analyzer, both kernels and the editor support
all read this one vocabulary, and a copy written as one language's code would be
a second vocabulary drifting silently. JSON because it is the only format all
three runtimes embed with no generation step.

`scripts/render-builtin-vocabulary.mjs` (the root `prepare` and
`@telorun/analyzer`'s own) derives the entries and writes them, as literals, into
the barrel `analyzer/nodejs/src/builtin-entries/index.ts`, built from the
directory listing, so a file that exists always registers. From the same
derivation it renders the release's `Telo.Builtins` archive — these documents,
the fragments, `sdk/value-types/`, `sdk/zone-attributes/` and `sdk/formats/` in
one YAML stream, `kernel/specs/builtin-vocabulary.md` — which `telo builtins`
prints and every release publishes as `oci://ghcr.io/telorun/telo@<version>`. A
name the archive selects by (a kind's name, a fragment's, a value type's, a zone
attribute's, a format's) must select one entry; the renderer refuses two. The Rust analyzer
embeds the documents with `include_str!` (`analyzer/rust/src/builtins.rs`), and a
test holds its list to this directory.

## A document

Each file is the built-in **in its authored form**, named `<metadata.name>.json`:

- `kind` is `Telo.Abstract`, `Telo.Definition` or `Telo.NeedType`, and
  `metadata.name` the kind's name without its `Telo.` prefix. No document names a
  module: the vocabulary is the module `Telo`.
- `metadata.description` is search text, written for a reader who does not yet
  know the kind exists (the root `CLAUDE.md`'s description rules).
- **No document carries `controllers:`** — the kernel implements every kind here.
  The Node analyzer marks each `Telo.Definition` whose role is declarable
  as kernel-implemented when it registers it.
- A fragment reference stays a reference (`$ref: "telo://manifest#/$defs/Step"`);
  expanding it is the analyzer's. A definition that `extends` another built-in
  declares only its own fields.

## The role roster

A role names a lifecycle a kernel implements, so the set is closed and no module
can add one. A kind's role is the nearest role along its `extends:` chain. The
**roster** is the `Telo.Abstract` documents carrying `declarable`; one that also
states an `entryPoint` is a **role**, and `Telo.Executable`, the parent of
`Telo.Operation` and `Telo.Task`, is not.

| key             | meaning |
| --------------- | ------- |
| `entryPoint`    | The method the kernel enters a kind of the role through: `invoke`, `run`, `start`, `provide`, `call`, `write`, `mount` or `none` (never entered). Absent for an entry that is no role. |
| `extends`       | The roster entry this one sits under (`Telo.Executable` for `Telo.Operation` and `Telo.Task`). |
| `declarable`    | A module kind may extend it. `false` for `Telo.Template` (the role of the built-in document kinds) and `Telo.Executable`. |
| `throwsAllowed` | A kind of this role may declare a derived `throws:` union (`inherit` / `passthrough`): its dispatch returns to a caller who can catch. |
| `observedState` | When a resource of this role reports observed state (`status:`), required on every role: `dispatch` — once the kernel has dispatched it; `init` — from `init()` onward; `none` — never, since the kernel never dispatches it, so a kind of the role may not declare `status:`. |
| `acquiresAtInit` | Whether a resource of this role may acquire, in `init()`, what only one instance can hold at a time (a pool, a file lock), required on every role. A second instance is never built beside a running one of such a role: it is restarted in place. |
| `dispatchTargets` | The template body keys a kind of this role may write (`invoke`, `run`, `targets`, `provide`, `mount`), each mapped to the roster entries its target may be, accepted as a reference slot naming them accepts. Absent for a role whose kinds write no body key. It drives `TEMPLATE_DISPATCH_ROLE_MISMATCH`, `KIND_IMPLEMENTATION_MISSING` and the body targets' `REFERENCE_KIND_MISMATCH`. |
| `metadata.description` | What the role is. The editor shows it on hover, and `EXTENDS_NOT_DECLARABLE` quotes it. |

The readers derive every role list from these documents; the renderer checks that
each `entryPoint` is one of the set above, that every role states
`observedState` and `acquiresAtInit`, and that `dispatchTargets` maps body keys to roster entries.
Code never decides behaviour by a role's name: how a kind is entered is its
`entryPoint`, and where it may stand is decided by kind — a slot's `kind:` or a
body key's `dispatchTargets` — never by entry point. `Telo.Component` is why: it is
entered through `invoke` as `Telo.Operation` is, and is refused wherever an
operation goes.

## Derived values

One map is derived from the CEL function catalog: `{ "$catalog": "libraries" }` becomes a
schema property per library the catalog records, admitting each version that exists. The
`Telo.CelEnvironment` document's `libraries` uses it, so an unknown library or version is a
schema violation.

## A fragment

`fragments/<Name>.json` holds the fragment's JSON Schema body, verbatim; the file
name is the name under `telo://manifest#/$defs`. A fragment refers to another —
and a recursive one to itself — as `telo://manifest#/$defs/<Name>`, the spelling an
author writes. Which fragments recurse is derived from those references.

A recursive fragment cannot be expanded in place, so a reference to one is rewritten
to a document-local `#/$defs/telo:<Name>` with one copy hoisted into the ROOT of the
author-written schema holding the reference: a document's top-level schema-valued
key, or a position a built-in entry declares as a schema fragment (directly or as a
union branch) — a parameter's `schema`, a result's, a need type's `parameters` and
`fields` values. Those positions are derived from these entries, so a built-in that
gains a schema slot makes it a root with no change to the reader.

## The expansion tags' grammar

Eight fragments are the grammar of the expansion tags' own mappings rather than a
shape any schema points at: `IfValue` / `IfDeclaration`, `SwitchValue` /
`SwitchDeclaration`, and `ForEachValue` (a list or step position), `ForEachEntry`
(the value of a `...` splice, with `key`), `ForEachDeclaration` (a family, with
`metadata`) and `ForEachStepRepeat` (a named repeat in a step list, with `name`).
Each is the closed key set of one tag at one kind of position, the loaded marker
(`__expand`) excluded. No host schema references them: the analyzer's expansion
reader decides a tag's position, then validates the tag's keys against the
fragment that position selects (`BRANCH_SHAPE_INVALID` / `REPEAT_SHAPE_INVALID`).
`telo builtins IfDeclaration` prints one.

`EmittedStep` is the identity a template's `!for-each` gives each step it emits
into a step list, carried as `__emitted` in place of `name` — `{ repeat, key }` for
a named repeat, `{ site, keys }` for an unnamed one. `Step` and `InvokeStep` admit
it, and a step holds exactly one of `name` / `__emitted`. Only the expansion writes
it; an author writing one is refused (`REPEAT_POSITION_INVALID`).

The two reference fragments, `ResourceRef` and `DispatchTarget`, admit a `!ref`
sentinel with the `parsed` / `refusal` member the loader attaches — the `!ref`
engine's verdict on its text.

## Browser entries

`browser-entries/<name>.json` — one `{ specifier, abi, exports }` per browser entry the
release ships (`ctx.resolveBuiltinBrowserEntry`), rendered into the archive's
`browserEntries` section keyed by `specifier`. `abi` is `<family>-<version>` and `exports`
a sorted, duplicate-free list of names the built entry must hold; a name the build lacks
fails the build (`ERR_BROWSER_BUILD_FAILED`). The entry's file is built from the
sources of the npm package `specifier` names, so only a package of the telo line belongs here.

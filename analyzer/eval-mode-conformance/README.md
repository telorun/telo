# Eval-mode conformance vectors

When the CEL at a place of a resource is evaluated, frozen as data. The static half (what `telo check` types each expression as) and the runtime half (what a kernel evaluates when it creates the resource) answer every row identically. Editing an expected answer breaks every runner until each half gives it.

## The rule

A place is the spelling `walkCelExpressions` gives an expression's position (`onFailure.label`, `pageTypes[0].match.when`). Its mode is decided per place, from the kind's eval sites:

1. at or beneath an accessor field — `accessor` (named for the consumer, never evaluated);
2. at or beneath a delegated field — `delegated` (evaluated by whoever consumes the output);
3. at or beneath a place a `runtime` path covers — `runtime`;
4. at or beneath a place a `compile` path covers — `compile`: an explicit `x-telo-eval: compile`, a provider's implicit `**`, a `base:` child's own fields alike;
5. inside an `x-telo-context` region — `runtime`;
6. otherwise none: the value is read as a literal.

A `runtime` mark covers exactly its own subtree, whatever compile path holds it. So a field beside a runtime one is `compile`, and so is an expression written above one: it is evaluated when the resource is created and its result fills the runtime field with plain data. A `compile` place reads no per-occasion binding — a region's name there is `CEL_UNKNOWN_IDENTIFIER`.

At creation a kernel evaluates every `compile` place a value holds and leaves every other place as written: each runtime, accessor and delegated place is a hole, and a compiled node above a hole is evaluated whole. Step bodies of the shared grammar are a boundary both halves read by their own rule (`stepBodyAt`); no row here holds one.

## Format

`vectors.json` is one object, `{ "modes": [ … ], "expansions": [ … ] }`.

A `modes` row:

- `id` — unique.
- `sites` — the kind's eval sites: `compile`, `runtime` (eval paths), `regions` (scopes, `$.<path>`), optional `accessor` (eval paths) and `delegated` (`{ path, environment }`).
- `places` — each place mapped to its mode (`compile`, `runtime`, `accessor`, `delegated`, or `null`).

An `expansions` row:

- `id` — unique.
- `sites` — as above; `accessor` and `delegated` paths are the holes a kernel is handed beside the runtime paths.
- `value` — the resource as written, each `{ "$cel": "<source>" }` a compiled expression.
- `expanded` — JSON Pointers into the value mapped to what the expression there evaluates to at creation.
- `left` — JSON Pointers to the expressions still compiled after creation.

## Runners

- `analyzer/nodejs/tests/eval-mode-conformance.test.ts` — every `modes` row through `celEvalModeAt`, the one reader every eval-site consumer of the analyzer and the Node kernel asks.
- `analyzer/rust/tests/eval_mode_conformance.rs` — every `modes` row through `cel_eval_mode_at`, its twin.
- `kernel/nodejs/tests/eval-mode-conformance.test.ts` — every `expansions` row through the Node kernel's creation-time expansion (`EvaluationContext.expandCreationFields`), used by `create()`, prepared declarations and boot entries.

The Rust kernel hosts no CEL, so no Rust runner reads the `expansions` rows; one does once the Rust expression engine expands a resource (`kernel/rust/README.md`).

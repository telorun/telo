# Repeat-safety conformance vectors

What the declarations behind the repeat check mean, frozen as data: every analyzer reads `vectors.json` and answers each row identically, word for word. A call is judged unsafe to repeat from five declarations — what a region states (`x-telo-provides-zone`), what a kind cannot honour (`x-telo-violates-zone`), which of its inputs make a call safe (`x-telo-idempotent-input`), after which of its failures nothing took effect or a repeat only fails again (`throws.codes.<CODE>.retryable`) and which retry stops at the others (`x-telo-retry-for`) — so two analyzers reading one of them differently disagree about which manifests are refused. The check over them, and what discharges a violation, is `kernel/specs/execution-zones.md` §4.3.

## Format

`vectors.json` is one object, `{ "attributes": [ … ], "provisions": [ … ], "violations": [ … ], "marks": [ … ], "retryable": [ … ], "retryFor": [ … ] }`.

Each `attributes` entry is `{ name, requires }`, one per zone attribute in entry-file order: the vocabulary a reader of `sdk/zone-attributes/` holds, exactly.

Each `provisions` row judges the attributes a providing slot declares:

- `id` — unique, `<outcome>/<case>`.
- `provides` — the attributes of the slot's `x-telo-provides-zone`, each with its reason.
- `missing` — one `{ attribute, requires }` per `ZONE_ATTRIBUTE_INCOMPLETE`, in declaration order: the declared attribute and the one it requires that the slot does not declare.

Each `violations` row reads what a kind cannot honour, along its `extends:` chain:

- `kinds` — the `Telo.Definition` / `Telo.Abstract` documents of the chain, in canonical form: each `extends:` names `<module>.<Name>`.
- `read` — the kind read, `<module>.<Name>`.
- `violates` — the union along the chain, each attribute with its nearest declared reason. An unknown attribute and a value that is no reason are dropped.

Each `marks` row reads `x-telo-idempotent-input` off an input contract:

- `contract` — the contract's schema, written at a kind's `inputType:`.
- `inputs` — each marked member in declaration order: `member` (a top-level member), `item` (the marked member of each item, when the mark sits on a list's items) and `mark` — `{}` for `true`, else `values` and, when written, `defaultAt` as a list of each pointer's segments, one written alone being a list of one.
- `problems` — each malformed mark's `path` and sentence, exactly; reported as `SCHEMA_VIOLATION`. A malformed mark is no mark; one refused for the `default:` beside its `defaultAt` is read. A pointer naming no member the kind declares needs the kind, so it is pinned by each analyzer's own tests.

Each `retryable` row reads the codes a kind marks `retryable: true` or `retryable: false`, along its `extends:` chain:

- `kinds`, `read` — as in `violations`.
- `codes` — the codes after which nothing took effect, nearest declaration first: every one marked `true` on the chain, empty where the chain declares no `repeated` violation.
- `unretryable` — the codes a repeat fails with again, nearest declaration first: every one marked `false` on the chain, whatever its hazard.
- `misplaced` — the codes `THROWS_RETRYABLE_INVALID` names for want of a hazard: those the read `Telo.Definition` marks `true` itself with no `repeated` on its chain.
- `conflicting` — the codes it names for a mark an ancestor writes the other way, each `{ code, mark, declarer }`: what the read kind writes itself, and the nearest ancestor (`<module>.<Name>`) marking it the other way. A kind that writes no mark itself has none.

Each `retryFor` row reads `x-telo-retry-for` off the field `retry` of a kind named `Worker`:

- `properties` — the kind's `schema.properties`, each retry field carrying the stamp of the fragment it expands from (`x-telo-fragment`).
- `read` — `slot` (the pointer as written, absent for a policy over the resource's own call), `codes` (the names, in order) and `honorsRetryable` (`{}` for `true`, else `unless` as the field's name); `null` for an annotation read as none.
- `problems` — each `RETRY_FOR_INVALID`'s `path` and sentence, exactly.

## Runners

- `analyzer/nodejs/tests/repeat-safety-conformance.test.ts` — the Node analyzer's readers; every section.
- `analyzer/rust/tests/repeat_safety_conformance.rs` — the Rust analyzer's readers (`telorun-sdk-core`'s
  `zone_attribute`, `validate_zone_slots`, `zone_slot`, `idempotent_input`, `retryable_codes`,
  `retry_for_slot`); every section.

The vectors are not built-in vocabulary: nothing under `sdk/` reads them, and no runtime ships them.

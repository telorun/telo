# Manifest migration entries

One JSON file per migration — a legacy manifest spelling and the edit that
rewrites it to the current one. The set is read as one lexically ordered list,
so adding a migration is one file and retiring one is deleting it. Nothing lists
the entries by hand: `scripts/copy-migration-entries.mjs` emits the barrel from
the same directory listing that copies them into the analyzer package, so a file
that exists here always runs.

The files sit here, beside the language implementations rather than inside any
one of them, because **every kernel must apply the identical rewrite**. A
rewrite added to one side would mean one artifact means two things on two
kernels, invisibly — a migration that succeeds is silent. `analyzer/nodejs`
imports these files directly, and `analyzer/rust` embeds them with `include_str!`
from the same directory listing; a Go half would use `//go:embed`.

JSON rather than YAML for one reason: it is the only format all three can embed
with no generation step. Rust and Go can embed any text file; TypeScript cannot,
and its only native embed is `resolveJsonModule`. Author notes go in
`$comment`, which the reader ignores.

**An entry contains no code.** Both halves — what a rule matches and what it
patches — are data. A predicate expressed in one language would be readable by
one kernel only, which is the divergence this layout exists to prevent.

## Shape

```json
{
  "id": "ref-slot-scalar-type",
  "code": "X_TELO_REF_SCALAR_TYPE",
  "severity": "warning",
  "reason": "Why this spelling changed — a sentence or two.",
  "rules": [
    {
      "match": {
        "key": "type",
        "inKind": ["Telo.Definition", "Telo.Abstract"],
        "under": ["schema", "status", "inputType", "outputType"],
        "valueOneOf": ["string", "number", "integer", "boolean"],
        "withSibling": "x-telo-ref",
        "notUnder": ["const", "default", "enum", "examples"]
      },
      "patch": [{ "op": "remove-entry" }]
    }
  ]
}
```

### `match` — what the rule selects

Read by `analyzer/nodejs/src/migrations/match.ts`. **Containment is positive and
required**: `inKind` names the document kinds a rule may touch, `under` the
region within them it may reach. Nothing outside is reachable. Walking
everything and subtracting cannot be made sound — the set to subtract is
unbounded, since any kind whose config carries a user JSON blob can hold
something shaped like the node a rule looks for, and forgetting one corrupts a
manifest with no diagnostic.

**`under` is anchored at the document root**: it names TOP-LEVEL keys, and the
match must be at or below one of them. Anchoring is what makes the containment
claim true rather than decorative — a `Telo.Definition`'s `resources:` template
body carries other kinds' configuration, so "some segment of the path is
`schema`" would reach the very user JSON blob the positive form exists to keep
out, and delete from it silently.

| key | required | meaning |
| --- | --- | --- |
| `key` | one of `key` / `scalar` / `entryOf` / `kindName` | the mapping key this rule rewrites |
| `scalar` | one of `key` / `scalar` / `entryOf` / `kindName` | an untagged string scalar whose text is `lone-hole` or `interpolated`; a core entry may pair it with `inKind` / `under` `["*"]` |
| `kindName` | one of `key` / `scalar` / `entryOf` / `kindName` | `true`: every position a document names a kind at (read by `analyzer/nodejs/src/kind-name-positions.ts`: `extends:`, the legacy `capability:`, a library's `resources:` / `needs:` entries, the annotations naming a kind); takes a value test and none of `withSibling`, `withoutKey`, `withEntry`, `ancestor`, `inSchema`; a core entry may pair it with `inKind` / `under` `["*"]` |
| `entryOf` | one of `key` / `scalar` / `entryOf` / `kindName` | each entry of the mapping at this top-level key, whatever it is named (`ports.<name>`); must be one of `under`, with no value test, sibling or wildcard |
| `inKind` | yes | document `kind:` values this rule may match in |
| `under` | yes | top-level document keys; the match must be at or below one of them |
| `value` / `valueOneOf` | no | the value must equal this / be one of these |
| `valuePattern` / `valueNotPattern` | no | the value must be a string that fully matches / does not fully match this pattern, evaluated as RE2 by the engine behind CEL's `matches` in every runtime (no lookaround, no backreference — refused when the entry is read) |
| `withSibling` | no | a key that must be present in the same mapping |
| `notUnder` | no | narrows within `under` — the data-bearing JSON Schema keywords |
| `ancestor` | no | `{ path, key, value }`: the matched path ends in `path` (ending at the matched key), and the mapping holding `path`'s first key holds `key` with the scalar `value` |
| `withoutKey` | no | the matched value must be a mapping holding none of these keys — one key, or a list |
| `withEntry` | no | `{ key, value }` (both required, nothing else): the matched value must be a plain mapping holding `key` with a value deep-equal to `value`; legal on a `key` or `entryOf` rule, refused on a `scalar` rule |

Matching against the *known* legacy values (`valueOneOf`) rather than any value
is what leaves an unrecognized one alone for the ordinary validator to report,
instead of silently rewriting it.

### `patch` — what the rule does

The closed operation vocabulary — `rename-key`, `set-value`, `set-tag`,
`insert-item`, `add-key`, `nest-key`, `remove-entry`, `remove-key` — read by
`analyzer/nodejs/src/migrations/entry-data.ts`. Every operation has a known YAML
edit form, which is what lets `telo migrate` apply one to a file and what lets
the driver derive whether a quick fix exists, straight off the verb.

A value `set-value` or `insert-item` writes must be a **scalar** (string,
number, boolean, `null`). The file applier renders one by re-quoting it in the
author's own style at the node's own span, which has no meaning for a mapping or
a sequence — so a structured value there is refused when the entry is READ,
rather than accepted and then reported forever as "fix it by hand" the first
time someone runs `telo migrate`.

`set-tag` takes an optional `source`: `text` (the default — the scalar's text,
unchanged) or `hole` (the expression of the lone `${{ }}` hole the text is),
which is legal only on a `scalar: lone-hole` rule.

`add-key` takes `key` and a `value` and writes them into the matched mapping,
refusing a key the mapping already holds. Its `value` is a scalar or a
**mapping of plain data** (mappings, sequences and scalars beneath it; a
sequence or anything else at the top is refused when the entry is read): a new
key owns its whole span, so nothing of the author's is re-quoted — the file
applier renders the mapping fresh in the style of the mapping it joins, as
lines at the entry's column under a block mapping (sequences as block items,
empty collections as `{}` / `[]`) or inline before a flow mapping's closing
brace, writing a string plain only when it is a bare word that reads back as
that string and double-quoted otherwise. `caught-member-marks` is the user: it
writes a whole `x-telo-context` into a published `notFoundHandler.catches`
that has none — what the HTTP server module 0.39.1 binds there: `request`, and `error`
with `code`, `message` and `data`.

`remove-key` takes `key` and removes that entry from the matched mapping, keeping
the others' order; it refuses a value that is not a mapping (a tagged one
included) and a mapping without `key`. The file applier removes a block entry's
line (splicing to the following key when the entry opens a sequence item) and
splices a flow entry out with one adjacent comma and the whitespace after it
(`{ at: "0/x", equals: [], absent: true }` becomes `{ at: "0/x", absent: true }`,
a lone entry leaves `{}`); a comment, anchor, alias or tag inside the span makes
the edit unwritable, which `telo migrate` reports. `remove-entry` removes through
the same primitive, so it also removes an entry of a flow mapping.

`nest-key` takes `key`, `to` and `into` and replaces the matched mapping's
entry `key` by `to: { <into>: <its value> }` at the same position — a value
moved one level down under a new key, which `add-key` cannot write since a patch
cannot read the match. It refuses a mapping without `key` and an occupied `to`.
The file applier wraps a value written on the key's line as written
(`{ <into>: <its text> }`) and renders a block value fresh one level deeper,
leaving one holding a comment, anchor, alias or tag for a hand edit.
`nullable-when-matches` is the user: `x-telo-context-nullable-when`'s
`equals: L` becomes `matches: { enum: L }`.

`reason` is the only prose an entry writes. The driver generates what changed
and how to apply it identically for every entry.

The vocabulary is closed in both halves, and an unknown token is refused rather
than ignored — that is the trust boundary once module-shipped entries are
aggregated beside these.

## `inKind` and a module's kinds

A **core** entry may name any `inKind`, but a rename a module owns is not a core entry: a library declares it under `migrations:` on its own `Telo.Library` doc, where it reaches a consumer under any alias (`docs/extend/manifest-migrations.md`). No core entry names a standard-library kind.

The full guide is `docs/extend/manifest-migrations.md`.

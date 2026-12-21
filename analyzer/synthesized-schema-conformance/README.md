# Synthesized-schema conformance vectors

The schema a value stands for under `x-telo-synthesized-schema`, frozen as data. Every reader of the annotation answers each row identically: the analyzer's fold (`telo check`, the editor), and the kernel's contract binding, which validates a resource's output against what the fold yields. Editing an expected answer breaks every runner until each reader gives it.

## The rule

An expression yields a JSON Schema. Every pointer is a Relative JSON Pointer from the annotated node's value (`0` the value itself, a bare count `3` the value that many levels up), resolved inside the named shape or resource holding the annotation.

- `{ from: <pointer> }` — what the value there stands for: its own `x-telo-synthesized-schema` when its node carries one, the type a reference slot there names, else the open object. A reference naming a declaration whose kind's schema ROOT carries the annotation stands for what that root computes. A pointer crossing a reference and ending at `inputType` / `outputType` reads the contract the named declaration resolves to: its own field, else its kind's, nearest along `extends`; none is the open object.
- `{ schema: <JSON Schema> }` — that schema.
- `{ pick: <S>, names }` / `{ omit: <S>, names }` — `<S>` with only, or without, the named properties; `names` is a name, a list, or `{ at: <pointer> }` naming a string or a list of strings. An open `<S>` picked becomes closed over the names, each typed open; omitting from an open `<S>` keeps it open.
- `{ add: <S>, name, schema, required? }` — `<S>` with one more property; `name` a literal or `{ at }`.
- `{ merge: [<S>…] }` — every property of every operand, the later winning; closed only when every operand is.
- `{ either: [<S>…] }` — the properties of any operand, required only where every operand requires them; closed only when every operand is.
- `{ cases: [{ when: { at, equals?, absent? }, then: <S> }…], otherwise: <S> }` — the first case whose value at `at` is one of `equals`, or — `absent: true` — missing.
- `{ stringify: <S> }` — `<S>` with every member as text: a member keeps its schema when every value it admits is a JSON string and it names no `x-telo-type` (`type: string`, a string `enum` or `const`, an `anyOf` / `oneOf` of these); every other member is `{ type: string }`. Requiredness and closedness are kept, and an open `<S>`'s undeclared members are `{ type: string }`, so a name picked from it later is text.
- `{ mergePatch: <S> }` — the schema of an RFC 7396 merge-patch document of `<S>`, whose root is an object (a literal `schema` operand admitting no object is refused). Every member is optional and admits its own patch or `null`; an object node keeps its members (`properties`, `patternProperties`, an `additionalProperties` schema) each as its patch or `null`, keeps `additionalProperties: false` and `propertyNames`, and drops `required`, `minProperties`, `maxProperties`, `dependencies`, `if` / `then` / `else` and `not`; `anyOf` / `oneOf` become the `anyOf` of each branch's patch, `allOf` the `allOf` of each part's; a list, a node naming `x-telo-type` and every other leaf are kept as written. `default` is removed at every depth. A `$ref` is followed, each node it reaches becoming one entry of the result's `$defs` (a patched object `<Name>Patch`, a node kept whole `<Name>`, `<Name>` the named shape `<Module>.<Type>` or the definition's pointer, a named shape's own definitions under its name); a named shape a node kept whole references stays that reference.

A property whose schema is a reference to a named shape by its canonical id (`telo:<Module>/<Type>`, a pointer into one included) is kept as that reference.

An open object carries the schema of its undeclared members as `additionalProperties`; `pick` gives each name it picks from an open operand that schema, `omit` keeps it, and `merge` / `either` admit what any open operand's would.

A value not known before it runs (an expression, a choice, a reference the reader cannot follow) yields the open object `{ type: object }`: doubt never refuses.

## Format

`vectors.json` is one object, `{ "rows": [ … ] }`. Each row:

- `id` — unique, `<operator>/<case>`.
- `schema` — the kind's schema; the value read is `value` at the pointer `at`.
- `documents` — optional, `[{ id, schema }]`: the named shapes a `$ref` in `schema` names.
- `kinds` — optional, `{ <kind>: { schema?, extends?, inputType?, outputType? } }`: the kinds the declarations in `value` name. An inline declaration of a listed kind at a reference slot is the declaration the slot names, read through that kind's `schema`; its contract is its own `inputType` / `outputType`, else the nearest along `extends` in this map.
- `value` — the resource as written.
- `at` — the place of the synthesizing node, a list of segments.
- `yields` — the schema the node stands for.
- `refused` — instead of `value`, `at` and `yields`: the problems the annotations of `schema` have, each `{ path, message }` (`SYNTHESIZED_SCHEMA_INVALID` at the kind or shape); every other row's schema has none.

A reference slot in a row holds an inline `{ kind, schema }` declaration, which stands for its `schema`; a runner supplies that as the type the slot names.

## Runners

nodejs/tests/synthesized-schema-conformance.test.ts

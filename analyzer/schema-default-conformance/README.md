# Schema-default conformance vectors

Which schema `default:` values fill a value, frozen as data. Every reader of a default answers each row identically: resource validation (a `useDefaults` validator configuration), a template body's `self`, and the forward view `telo check` builds of a body entry. Editing an expected answer breaks every runner until each reader gives it.

## The rule

A default fills a member a value leaves out:

1. at `properties` — the member's own `default`, and everything beneath it;
2. at `items` in object form — beneath each item;
3. at `items` in tuple form — each position's own `default` where that index holds nothing (one past a hole leaves the hole), and beneath each position;
4. at `additionalItems` — beneath each item past the tuple;
5. at `additionalProperties` — beneath each member `properties` does not name and no `patternProperties` pattern matches; a member a `properties` default has just filled is named;
6. at `patternProperties` — beneath each member a pattern matches, every matching pattern in order; a pattern is read as Telo reads every schema pattern (RE2);
7. at `dependencies` in schema form — beneath the object when the trigger key is present; the array form fills nothing;
8. at `then` when `if` passes, at `else` when `if` fails, and at neither when no `if` is written.

Throughout: through `$ref` (a document-local pointer or a named shape) and through `allOf`; never inside a composite rule — `anyOf`, `oneOf`, `not`, `if` itself, `contains`, `propertyNames` — nor anything below one (a `then` inside an `anyOf` branch fills nothing); beneath a member the value writes as beneath one a default filled, so a default's own members take their defaults too. A node met again beneath itself at one value fills nothing more: such a schema recurses in place and is refused where it is declared (`SCHEMA_IN_PLACE_CYCLE`). A default whose own member takes it again descends into the value each time and never ends, which a reader reports as a validation that could not finish; where it gives up is its engine's bound, so no row holds one.

The parts are visited in the validator's order. On one node: its `$ref`, its `allOf` members, its `if` / `then` / `else`; then, on an object, its own `properties` defaults, `additionalProperties`, `dependencies`, `properties` and `patternProperties`; on a list, its tuple defaults, `additionalItems` and `items`. So where two parts declare a default for one member the first fills it — a `then` default before the node's own — and an `if` sees the value as filled at that moment: an `allOf` member's default before it, the node's own `properties` default not yet. A default is read as its literal would be: a value type held as an instance (a duration, a URL) is decoded.

## How `if` is judged

By a validation that fills nothing — the validator evaluates `if` as a composite rule. A value not known yet (an expression, a value a choice decides) is a stand-in that commits to nothing: `if` passing with no finding fills `then`; failing with a finding no stand-in excuses fills `else`; otherwise `if` is undecided and neither branch fills. A reader whose caller knows the value will be known once the resource is created (`telo check` reading a value the kernel evaluates at creation) holds every member either branch would fill as a value it cannot know, rather than deciding anything on it.

## Format

`vectors.json` is one object, `{ "rows": [ … ] }`. Each row:

- `id` — unique, `<position>/<case>`.
- `schema` — the schema the value is filled against.
- `documents` — optional, `[{ id, schema }]`: the named shapes a `$ref` in `schema` names.
- `value` — the value as written.
- `filled` — the value once every default is filled.
- `holes` — optional, JSON Pointers into `filled` naming list positions left holding nothing (written `null` in `filled`).
- `decodedAt` — optional, JSON Pointers into `filled` holding a default decoded as its literal is (written there in its plain encoding).
- `unknownAt` — optional, JSON Pointers into `value` naming nodes not known yet. A row carrying it runs against the reader alone (a validator would judge whatever placeholder stood there), and its `filled` is what fills when `if` is decided with those nodes as stand-ins.

## Runners

- `analyzer/nodejs/tests/schema-default-conformance.test.ts` — the validator's filling configuration, run as every Telo validator runs it (an instance-typed default filled decoded first), on every row without `unknownAt`; and the analyzer's one reader of defaults (`schemaDefaults`, its `if` judged by `schemaIfJudgement`), which the Node kernel's template `self` and the forward views read through, on every row.
- `analyzer/rust/tests/schema_default_conformance.rs` — the Rust validator twin's `filling` configuration, an instance-typed default filled decoded first, on every row without `unknownAt`; and the Rust reader of defaults (`schema_defaults`, its `if` judged by `SchemaIfJudgement`), which that fill reads through, on every row, a node not known yet written as an expression.

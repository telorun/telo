---
sidebar_label: Synthesized Schemas
slug: /extend/synthesized-schemas
description: "Let a tree-shaped value say what shape its result has — the labels a query keeps, the columns a projection selects — so readers of the result are typed and a misspelt name is refused before the app runs."
---

# Synthesized schemas

Some values are programs: a query tree, a projection, a pipeline of steps.
What the result of running one looks like depends on the value itself — which
labels a grouping keeps, which columns a projection selects. JSON Schema can
validate the tree, but it cannot say "the result of this node has exactly the
properties named in its `by:` list". Without that, every reader of the result
is typed as an open map, and a name misspelt anywhere in the tree shows up as a
missing value at run time.

`x-telo-synthesized-schema` lets the kind say it once, per node shape, as data.
`x-telo-property-name-of` then holds a name in the tree to what its operand
actually has.

## Stating what a node stands for

Put the annotation on the schema node of each shape the tree can take. Its
value is a **schema expression**: what the node's value stands for, computed
from that value.

```yaml
kind: Telo.JsonSchema
metadata: { name: Expression }
schema:
  oneOf:
    # A selector: the attributes of the instrument it names.
    - type: object
      required: [metric]
      properties:
        metric: { x-telo-ref: { kind: Self.Instrument, use: dependency } }
      x-telo-synthesized-schema: { from: 0/metric/attributes }
    # A grouping: only the labels `by` names.
    - type: object
      required: [aggregate, expr]
      properties:
        aggregate: { enum: [sum, avg, max, min, count] }
        expr: { $ref: "telo://Self/Expression" }
        by:
          type: array
          items: { type: string, x-telo-property-name-of: { from: 2/expr } }
      x-telo-synthesized-schema:
        cases:
          - when: { at: 0/by, absent: true }
            then: { schema: { type: object, additionalProperties: false } }
        otherwise: { pick: { from: 0/expr }, names: { at: 0/by } }
```

Every pointer is a Relative JSON Pointer from the annotated node's value: `0`
is the value itself, `0/expr` its `expr` member, `2/expr` the `expr` beside
the list holding a name. A bare level count (`3`) names the value that many
levels up. A pointer never climbs above the named shape or resource holding the
annotation.

### Operators

| Expression | Stands for |
|---|---|
| `{ from: <pointer> }` | What the value there stands for: its own `x-telo-synthesized-schema`, or the type a reference slot there names (a `Telo.JsonSchema`, written inline or by `!ref`). A pointer that crosses a reference and ends at `inputType` / `outputType` (`0/source/inputType`) reads the contract the named resource resolves to: its own, else its kind's, nearest along `extends`. |
| `{ schema: <JSON Schema> }` | That schema. |
| `{ pick: <S>, names }` | `<S>` with only the named properties. Picking from an open schema gives a closed one over the names, each name it does not declare typed as its undeclared properties are. |
| `{ omit: <S>, names }` | `<S>` without the named properties. Omitting from an open schema keeps it open. |
| `{ add: <S>, name, schema, required? }` | `<S>` with one more property. |
| `{ merge: [<S>, …] }` | Every property of every operand, a later one winning. Closed only when every operand is. |
| `{ either: [<S>, …] }` | One of the operands: their properties, each required only where every operand requires it. |
| `{ cases: [{ when, then }, …], otherwise }` | The first case whose `when: { at, equals?, absent? }` holds — the value at `at` is one of `equals`, or, with `absent: true`, missing — else `otherwise`. |
| `{ stringify: <S> }` | `<S>` with every property as text: one whose schema admits only strings and names no `x-telo-type` (`type: string`, a string `enum` or `const`, an `anyOf` of these) keeps it, every other becomes `{ type: string }`. Required properties and closedness are kept, and an open schema's undeclared properties are text too. |
| `{ mergePatch: <S> }` | An RFC 7396 merge patch of `<S>`, which must be an object: every property optional and either its own patch or `null` (which removes it), nested objects patched the same way, closedness kept. A list, a value type and any other leaf is replaced whole, so its schema is kept as written. |

`names` and `name` are a literal, a list of literals, or `{ at: <pointer> }`
naming a string or a list of strings in the value.

### Typing a merge patch

`mergePatch` types the body of a partial update (`PATCH` with
`application/merge-patch+json`) from the schema of the whole value, so the two
cannot drift apart:

```yaml
kind: Telo.Definition
metadata: { name: SitePatch }
extends: Telo.Type
schema:
  type: object
  x-telo-synthesized-schema: { mergePatch: { schema: { $ref: "telo://Self/SiteFields" } } }
```

For an object, `required`, `minProperties`, `maxProperties`, `dependencies`,
`if` / `then` / `else` and `not` are dropped, since a patch names only what it
changes. `propertyNames` is kept, and `additionalProperties: false` keeps the
patch closed, so a patch naming a property the value cannot have is refused.
`additionalProperties` and `patternProperties` schemas are patched like
properties. A `oneOf` or `anyOf` becomes an `anyOf` of each branch's patch, and
an `allOf` an `allOf` of each part's patch. Every `default:` is removed, so
validating a patch never adds a property its sender did not write.

A `$ref` is followed: each shape or definition it reaches is patched once into
the result's `$defs`, so a recursive shape terminates. A named shape referenced
from inside a list or another value kept whole stays that reference. An
operand that is a literal schema admitting no object, such as
`{ schema: { type: array } }`, is `SYNTHESIZED_SCHEMA_INVALID`.

Applying a patch to a value is the CEL function `mergePatch(value, patch)`.

An open schema carries the type of the properties it does not declare (its
`additionalProperties`): `stringify` makes it text, `merge` and `either` combine
the operands', and a name `pick` takes from such a schema has that type. Use
`stringify` where the result is stored or sent as text whatever the source
declares — the labels of a metric series, the headers of a request.

A property whose schema is a named shape (`$ref: "telo:Acme/Unit"`) stays that
reference in the result, never a copy of the shape, so the shape stays one
document wherever the result is read.

A value that is not known before the app runs — a `!cel` expression, a choice,
a reference the checker cannot follow — stands for the open object. Doubt never
refuses: such a node types its readers as an open map rather than failing.

## Typing a result from the tree

The synthesized schema is reached through the annotations that already read a
location. Mark the output contract with `x-telo-value-schema-from` pointing at
the tree, and the output is typed from the instance's own value:

```yaml
outputType:
  type: object
  properties:
    labels: { type: object, x-telo-value-schema-from: /expr }
    value: { type: number }
```

The annotation may sit on a reference slot as well: `x-telo-value-schema-from:
/instrument` then reads what the slot's node computes from the referenced
declaration — a gauge's attributes plus two optional labels, say — rather than
the declaration itself. Only a read of the slot as a whole is synthesized; a
location continuing past the slot (`/instrument/attributes`) reads the referenced
declaration as before.

```yaml
instrument:
  x-telo-ref: { kind: Self.Gauge, use: dependency }
  x-telo-synthesized-schema:
    name: job
    schema: { type: string }
    required: false
    add: { from: 0/attributes }
```

A consumer typing a binding with `x-telo-context-ref-from` through a reference
to such a resource sees exactly those labels. A misspelt label in its CEL is
refused (`CEL_UNKNOWN_FIELD`), and a text placeholder naming a label the
grouping dropped is refused where the text is written. At run time the kernel
validates the resource's output against the same schema.

## A kind whose instances are shapes

Put the annotation on the schema ROOT of a kind whose role is
`Telo.Type`, and every declaration of the kind is a named shape: the schema the
root computes from the declaration, read wherever a `Telo.JsonSchema` would be.

```yaml
kind: Telo.Definition
metadata: { name: Recording }
extends: Telo.Type
schema:
  type: object
  required: [source]
  properties:
    source: { x-telo-ref: { kind: Telo.Operation, use: schema } }
  # The input of the invocable `source` names, without its `time`.
  x-telo-synthesized-schema: { omit: { from: 0/source/inputType }, names: [time] }
---
kind: Self.Recording
metadata: { name: Recorded }
source: !ref recorder
```

`Recorded` now stands for the recorder's input without `time`. Name it from a
contract (`inputType: !ref Recorded`), a `$ref` (`telo://Self/Recorded`) or a
slot taking a type (`model: !ref Recorded`, or the declaration written inline
there), and each reads that shape: CEL is typed by it, a rule's `resolve:`
reads it as the declaration's `schema`, `x-telo-context-from-root` and
`x-telo-value-schema-from` type from it, and the kernel validates against it.
A declaration a template body's entry writes inline reads the same way, its
`source` named by the body or forwarded from the instance (`!cel "self.source"`).
`telo check` on the module defining the body already reads such a shape when it
needs nothing from the instance, so a body listing a field the shape lacks is
refused there; a shape built from a forwarded value is judged per instance.

The kind needs no controller. When a declaration is created the kernel
registers the shape under `telo:<module>/<name>` (and `<module>.<name>`), as it
registers a `Telo.JsonSchema`, so `ctx.lookupSchema("telo:Acme/Recorded")`
answers it — before the declaration is created too, from the shape `telo check`
computed. `<module>` is the module's identity: its `metadata.name`, unless
another module the application loads carries the same name, when all of them
but one register under the name followed by a suffix derived from where each
is loaded from. A controller holding such a declaration inline at one of its own
slots reads the shape with `ctx.resolveSynthesizedSchema("/model")`.

## Holding a name to what its operand has

`x-telo-property-name-of: <S>` goes on a string node — on `items` for a list of
names — and takes the same expression grammar. The string must name a property
of the schema `<S>` yields:

```yaml
by:
  type: array
  items: { type: string, x-telo-property-name-of: { from: 2/expr } }
```

`sum by [reasn]` over an instrument whose attributes are `reason` and `region`
is refused before the app runs, naming the properties that exist. An open
schema checks nothing, since any name may be one of its properties. The kernel
refuses the same name when it creates the resource, so a library's resource
nobody checked is still refused at load.

## Diagnostics

| Code | Where |
|---|---|
| `PROPERTY_NAME_UNDECLARED` | At the string naming a property its schema does not declare. |
| `PROPERTY_NAME_OF_INVALID` | At the kind or shape: the annotation sits on a node that is no string, or its expression is malformed. |
| `SYNTHESIZED_SCHEMA_INVALID` | At the kind or shape: a malformed expression — on a property or at a kind's root — a pointer climbing above its shape, a `from` reaching neither a reference slot nor another synthesizing node, or a `mergePatch` of a literal schema admitting no object. |

Each has an `ERR_` twin the kernel raises — the name at resource creation, the
annotations when the kind or shape is registered — and a dependency's
malformed annotation is reported at the `imports:` entry reaching it.

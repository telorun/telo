---
sidebar_label: Accessor Fields
slug: /extend/accessor-fields
description: "Let a kind take a field its own consumer resolves — a delegated field, whose CEL is type-checked here and evaluated there, or an accessor field, whose `!path` names a place."
---

# Accessor and delegated fields

Some fields do not hold a value the kernel can compute. They say **where a value
comes from**, or **how to compute it**, for something else to do later: the column
of a table that shows each row's `text`, the condition a page checks in a browser,
the member a list sorts by. The controller cannot evaluate such a field — the rows
do not exist when the resource is created, and they may never exist in this
process at all.

There are two, and both are type-checked before the application runs:

- **`x-telo-eval: { mode: delegated, environment: <Alias>.<Name> }`** — the field
  holds full CEL, evaluated by whoever consumes the resource's output. The
  `Telo.CelEnvironment` it names says what that evaluator supplies.
- **`x-telo-eval: accessor`** — the field names a *place*: a key, a property a
  lookup filters on. The author writes `!path`, and the controller receives the
  path as plain data.

## Delegated fields

```yaml
kind: Telo.CelEnvironment
metadata: { name: Painter }
libraries: { json: 1 }
context:
  type: object
  properties:
    clock: { $ref: "telo://manifest#/$defs/Clock" }
---
kind: Telo.Definition
metadata: { name: Badge }
capability: Telo.Provider
schema:
  type: object
  properties:
    model:
      x-telo-ref: { kind: Telo.Type, use: schema }
    visible:
      type: boolean
      x-telo-eval: { mode: delegated, environment: Self.Painter }
      x-telo-context:
        type: object
        properties:
          row: { x-telo-context-ref-from: "model/schema", x-telo-context-eval: delegated }
```

```yaml
kind: Reports.Badge
metadata: { name: overdue }
model: !ref Todo
visible: !cel "timestamp(row.dueAt) < clock.now && size(row.tags) < variables.maxTags"
```

**What an expression may read.** The bindings of every `x-telo-context` covering
the place it is written, and what the environment's `context` puts in scope
everywhere it is delegated to. `variables` may be read too, by name: each read
(`variables.title`, `variables['title']`, `variables.config.limit`, `variables.?x`,
`has(variables.x)`) is replaced by exactly the value its literal path reaches, as a CEL
literal, and no variable beside it is written in — so `variables.config.limit` ships the
`limit` of `config` and nothing else of it. A step the object does not hold stays in the
expression and fails where it is evaluated, as it would have; `variables.?x` is
`optional.of(…)` or `optional.none()`, and `has(variables.config.limit)` is `true` or
`false` with no value shipped. Reading `variables` as a whole — bare, as an argument,
with `in`, or with a computed first key (`variables[row.key]`) — is
`CEL_UNKNOWN_IDENTIFIER`, since it would write every variable into the page; a named
variable read whole or by a computed key (`variables.config[row.key]`) is written whole.
A value with no CEL literal (a `Telo.Url`, a stream) is refused where the path reaches
it, ends above it or goes beneath it (`variables.config.url.host`), and a sibling of it
stays readable. Inside a templated kind's body, an expression an emitted item holds
reads the bindings of the loops around it (`src.key`, `src.index`, `src.value.title`) the
same way: each read is written in as the literal of that member's value, a binding read
whole is `CEL_UNKNOWN_IDENTIFIER`, and so is a read reaching a resource or reference the
value holds. Everything else the kernel holds — `secrets`, `resources`,
`ports`, `request`, `inputs`, `steps`, `self`, `module` — is
`CEL_UNKNOWN_IDENTIFIER`, and no environment can admit it.

**What it may call.** Every pure function of the catalog, and the functions of the
libraries the environment names. One of a library it does not name, or names at an
earlier version than the function joined at, is `FUNCTION_CALL_UNBOUND`, naming the
library and the environment; so is a module's function.

**How it is typed.** A root is read as the plain JSON its evaluator holds: a
`Telo.Timestamp` member is its RFC 3339 string (`timestamp(row.at)`), while a
binding of the environment's own keeps its type (`clock.now` is an instant). A read
through a value that may be null needs its guard (`CEL_NULLABLE_ACCESS`). The field
takes the non-null part of the expression's type — a null is nothing, which the
consumer decides the meaning of — and an `optional` is refused (write
`.orValue(null)`). A result leaves the evaluator as plain JSON, and a string it
computes has no format: at a field declaring `format: date`, only a declared `date`
string fits.

**What it may be.** A map or a list to any depth the field's schema admits, with
`!cel` or `!interpolate` at any leaf; an `!interpolate` is the CEL it means.

### The environment

`Telo.CelEnvironment` declares an evaluator, never a kind: nothing instantiates or
references it, and it is written at the top level of a module. `libraries` names the
versioned function libraries it binds — an unknown library or version is
`SCHEMA_VIOLATION` — and `context` is a JSON Schema whose `properties` are the
bindings it puts in scope. A property named like a root the kernel binds is
`SCHEMA_VIOLATION`; `clock` may be declared, and only as the `Clock` fragment. Two
fragments are ready-made: `telo://manifest#/$defs/Clock` (`now`) and
`telo://manifest#/$defs/Locale` (`lang`, `timeZone`).

A library exports one through `exports.resources: [Painter]`, as it does a named
shape, and re-exports another's as `<Alias>.Painter`. `environment:` names one in
the scope of the module writing the annotation — `Self.Painter`, or an import's
exported one — so a kind of another library that reaches the annotation through a
named shape is judged against the same environment. A name that resolves to none,
or an `environment` beside another mode, is `EVAL_ENVIRONMENT_INVALID`.

### What the controller receives

| Written | Received |
| --- | --- |
| `!cel "row.count + 1"` | `{ expression: "row.count + 1", location }` |
| `!cel "row.title"` | `{ expression: "row.title", location, chain: { root: "row", path: ["title"] } }` |
| `!interpolate "Hi ${{ row.name }}"` | `{ expression: "\"Hi \" + string(row.name)", location }` |
| `{ a: !cel "row.id", b: 1 }` | `{ map: { a: { expression: … }, b: { value: 1 } } }` |
| `[!cel "row.id"]` | `{ list: [{ expression: … }] }` |
| `muted`, or any structure holding no expression | `{ value: … }` |

`expression` is canonical CEL source with each `variables` read, and each read of a loop binding, written in as the literal its path reaches, and is
never folded into a value, so `{ value }` means exactly "written as a literal".
`chain` is present exactly when the expression is a plain member chain, for a
decision that needs the place a value comes from. `location` is where the expression
was written: `{ module, file, line, column }`, the file relative to the module's root.

## Accessor fields

`x-telo-eval: accessor` is for a field that names a place: what its consumer does
with it is look it up, so anything but a path has no meaning there.

### Declaring one

```yaml
kind: Telo.Definition
metadata:
  name: Table
capability: Telo.Provider
schema:
  type: object
  properties:
    model:
      x-telo-ref: { kind: Telo.Type, use: schema }
    groupBy:
      type: string
      x-telo-eval: accessor
      x-telo-context:
        type: object
        properties:
          row:
            x-telo-context-ref-from: "model/schema"
```

Two annotations work together:

- `x-telo-eval: accessor` says the field is named, not evaluated.
- `x-telo-context` declares the **bindings** a chain may start at, and types
  each one. Here `row` is typed from the shape the resource's own `model` names,
  whether the author gave it inline or by `!ref`. The path after the reference
  may continue past further references: `x-telo-context-ref-from:
  "source/collection/model"` types `row` from the model of the collection the
  sibling `source` reads, each entry of a map from its own `source`. A path may
  start with data segments before its first reference, and a list of paths is
  read as ordered alternatives — see Referrer-typed bindings.

It wins over a provider's implicit compile-eval, as a delegated field does: the
field is left out of what the kernel evaluates when the resource is created, while
everything beside it is still evaluated.

A chain may start at a binding of every `x-telo-context` enclosing the place it
is written — the field's own and each one above it, an inner binding hiding an
outer one of the same name. The names are worked out at that concrete place, so
an accessor field inside a named shape the kind's schema `$ref`s, recursive ones
included, is an accessor field at every depth the data goes, each time with the
bindings the regions on the way to that depth declare: a chain in a node of a
list whose region binds `row` may start at `row`, and the same chain in a node
outside every such list may not.

A JSON Pointer `$ref` reads a member as if it were written in place: a member
of a named shape (`$ref: "telo://Self/MutationCall#/properties/inputs"`) or of a
local `$defs` entry (`$ref: "#/$defs/Column/properties/href"`) keeps every
annotation it declares — its eval mode, its regions, a reference slot with its
`inputs` and `completedWhen` siblings, its texts. That is how one closed shape's
members are reused in another closed shape: point at them, never copy the
annotations. A relative pointer written inside a named shape resolves within the
shape and is refused where it climbs above the shape's root, since nothing there
says what holds the shape.

Inside a `oneOf` / `anyOf`, a property two branches declare must have the same
eval mode in each — the same `x-telo-eval`, at the same paths beneath it, and the
same `x-telo-context` regions at and beneath it, since a region is an eval
meaning too, and a delegated field's environment is part of its mode — though its
type may differ. Every branch is read at one path before any value says
which one applies, so an accessor `text` in one branch would make `text` an
accessor in every branch. `telo check` refuses such a union where it is declared
and the kernel refuses every kind reaching it when it registers the kind, naming
both branches and what each declares. Give the other meaning another property name.
`allOf` is a conjunction and is not judged.

## Where a binding exists

`x-telo-context-eval` on a binding names the eval modes it exists at —
`compile`, `runtime`, `accessor`, `delegated`, or a list of them; absent, every mode. It is
how a kind declares a value only its consumer has — a row a page renders in the
browser — that nothing on the server can read, and a value only the server has —
the request — that its consumer must not be handed:

```yaml
x-telo-context:
  type: object
  properties:
    row:
      x-telo-context-eval: [delegated, accessor]
      type: object
      properties: { amount: { type: integer } }
    request:
      x-telo-context-eval: runtime
      type: object
      properties: { ip: { type: string } }
```

At a delegated or an accessor field `row.amount` is typed; in a `!cel` or
`!interpolate` the kernel evaluates in the same region, `row` is
`CEL_UNKNOWN_IDENTIFIER`. An
accessor chain rooted at `request` is `CEL_UNKNOWN_IDENTIFIER` too, and the
kernel refuses it when it creates the resource (`ERR_ACCESSOR_NOT_PLAIN_CHAIN`).
A value that is no mode, an empty list or a list naming a mode twice is
`SCHEMA_VIOLATION`, and the mark written anywhere but directly on a binding is
the warning `CONTEXT_EVAL_MISPLACED`.

### What an author may write

A **`!path`** — a name and the members read from it, rooted at one of the field's
bindings:

```yaml
kind: Reports.Table
metadata:
  name: todos
model: !ref Todo
groupBy: !path "row.status"
```

or a **literal**, where the kind gives one a meaning:

```yaml
groupBy: all
```

Nothing else. The chain is checked against the binding's type, so a member the
model does not declare is `CEL_UNKNOWN_FIELD`, a name nothing binds is
`CEL_UNKNOWN_IDENTIFIER`, and a chain whose type does not fit the field is
`CEL_TYPE_ERROR` — all before the application runs. A field declaring a `format`
(or a union whose every branch declares one) takes only a declared string of one
of those formats: `'data.plan.title' is a string with no format; the field takes a
string of format date or date-time` is `CEL_TYPE_ERROR` too. One rule is relaxed: reading
through a member that may be null needs no guard (`row.owner.name`), because no
evaluation happens here; the consumer resolves the path and a missing step yields
nothing.

Because nothing evaluates the field, anything that would need evaluating is
refused as `ACCESSOR_NOT_PLAIN_CHAIN`:

| Written | Why it is refused |
| --- | --- |
| `!path "row.text.upperAscii()"` | a call |
| `!path "row.tags[0]"` | an index that is no member name |
| `!cel "row.text"`, `!interpolate "${{ row.text }}"` | an expression, where a place is named — the editor rewrites a plain chain to `!path` |
| `{ label: !path "row.text" }` | a tag beneath the field — the path is the field's whole value |
| `!path "variables.style"` | a path rooted outside the field's bindings |

The kernel refuses the same values when the resource is created, as
`ERR_ACCESSOR_NOT_PLAIN_CHAIN`. A `!path` anywhere but an accessor field's value is
`PATH_OUTSIDE_ACCESSOR`: nothing resolves it there. It is judged where the value
ends up, so a wrapper may take one in a field it forwards to an accessor field.

### What the controller receives for one

A **binding**: a plain map, with no class and nothing to call.

| Written | Received |
| --- | --- |
| `!path "row.status"` | `{ root: "row", path: ["status"] }` |
| `!path "row.owner.name"` | `{ root: "row", path: ["owner", "name"] }` |
| `!path "row"` | `{ root: "row", path: [] }` |
| `all` | `{ value: "all" }` |
| `{ root: row, path: [text] }` | `{ value: { root: "row", path: ["text"] } }` |

A literal is always wrapped, so a literal that happens to look like a chain is
never mistaken for one: a controller tells the two apart by whether the map has
a `value` key.

```ts
function resolve(binding, bindings) {
  if ("value" in binding) return binding.value;
  let current = bindings[binding.root];
  for (const key of binding.path) current = current?.[key];
  return current;
}
```

The same seven lines work wherever the consumer runs, with no expression engine.

## A value held to a declared type

With `x-telo-value-schema-from: <location>` beside a delegated field, its structure
is judged against the type the location names: a literal that does not fit or a
missing member is `SCHEMA_VIOLATION` (`` `body` does not satisfy the type declared at
`model`: / is missing required property 'period' ``), and an expression whose type or
format does not fit its member is `CEL_TYPE_ERROR`. One that may be null is admitted
at a required member.

## What a rule reads

A [resource rule](./resource-rules.md) or a [referrer rule](./referrer-rules.md)
reads an accessor or a delegated field as what the controller receives — its
`location` aside — in every declaration it binds — so a rule over a resource that
fills such a field evaluates rather than being skipped for holding an expression,
and may state a relation over the place it names (`this.key.root == 'row'`,
`this.value.chain.path == ['id']`). An accessor field holding something other than a
path or a literal reads as `{ value: … }` with the expression still
inside it, and a rule reading that value is skipped. In a
[template body](./templated-definitions.md)'s entry, an expression reading only
`self` is read the same way — a literal whose value is not yet known.

## Typing a binding from a list the resource names

A kind that shows several lists lets each entry name its own rows with an
expression, and wants the columns beneath it typed by one row of *that* list.
`x-telo-context-element-from-item: "<relative pointer>"` types a binding as the
element of the collection the expression at another field produces. The pointer is a
[Relative JSON Pointer](https://datatracker.ietf.org/doc/html/draft-bhutton-relative-json-pointer-00)
from the object holding the field the region is declared on: a number of
levels to climb, then a JSON Pointer down from there.

```yaml
lists:
  type: array
  items:
    type: object
    properties:
      rows:
        type: array
        x-telo-eval: { mode: delegated, environment: Self.Painter }
        x-telo-context:
          type: object
          properties:
            result: { x-telo-context-from-root: "outputModel" }
      columns:
        type: array
        x-telo-context:
          type: object
          properties:
            result: { x-telo-context-from-root: "outputModel" }
            row: { x-telo-context-element-from-item: "0/rows" }
        items:
          type: object
          properties:
            value: { x-telo-eval: { mode: delegated, environment: Self.Painter } }
```

The context sits on the `columns` field, so the object holding it is the
`lists` item, and `0/rows` is that item's `rows`. With
`rows: !cel "result.files"`, `row` is one element of `files` as `outputModel`
declares it, and `value: !cel "row.pth"` is `CEL_UNKNOWN_FIELD` when a file has
no `pth`. A region on each column's own `value` field writes `2/rows` instead:
the column is the holder, one level up is the `columns` list, two levels up the
`lists` item.

The chain at the named field is typed exactly as at its own site, every region
covering it included — so `rows: !cel "data.items"`, rooted at a binding an
enclosing region declares, types `row` too. The element is an array's `items`,
or what an iterable value type declares as its element; computed rows
(`!cel "result.files.filter(f, f.size > 0)"`) give the element of the expression's
checked type. When nothing types a collection — the field is a literal or absent,
the root binding is untyped, a chain passes through an open object, the element is
`dyn` — the binding is untyped and nothing is reported.

A pointer outside the grammar is `SCHEMA_VIOLATION`. One that climbs above the
resource (or, in a named shape, above the shape), names a member the schema
does not declare, lands at or beneath the field the region is declared on, or
names a field that declares no `x-telo-eval` is `ELEMENT_FROM_ITEM_INVALID`,
reported where it is written. The bare field name earlier releases wrote
(`rows`) is rewritten to `0/rows` when the manifest is loaded, with the warning
`DEPRECATED_ELEMENT_FROM_ITEM_FIELD`; `telo migrate` writes the rewrite to the
file.

## Typing a binding from whoever references the resource

A field of a form, declared as a resource of its own, cannot name the form's
model: the field kind does not know which form holds it. Its condition still
reads the form's record. `x-telo-context-from-referrer: "<binding>"` types a
binding from the binding of that name in scope at each slot that references the
resource:

```yaml
# on the field kind
visible:
  type: boolean
  x-telo-eval: { mode: delegated, environment: Self.Painter }
  x-telo-context:
    type: object
    properties:
      values: { x-telo-context-from-referrer: values, x-telo-context-eval: delegated }
```

A form whose `fields` region binds `values` from its `model` then types
`visible: !cel "values.titel != ''"` in every field it lists — written inline or by
`!ref` — as `CEL_UNKNOWN_FIELD`. A kind forwarding the binding to what it
references in turn (a field's `options` slot) declares the same annotation on a
region over that slot, and the chain is followed. A field two forms list is
judged under each form's type: a finding both make is reported once, one only
some make names the forms it holds for. With no referrer the binding is what it
declares itself, untyped when it declares nothing, so a field nothing lists yet
is not refused. The editor offers a member only when every referrer's type
declares it.

The annotation is not limited to a delegated binding: it types an evaluated
binding, or a member beneath one, from a path through the referrer's scope, and
`x-telo-context-nullable-when` says where such a node may be null — see
[Referrer-typed bindings](./referrer-typed-bindings.md).

### Entries that fill a record

A list whose entries each enter one member of a record — a form's fields —
says so on the binding: `x-telo-context-item-fills: ["", "/property"]` names the
member an entry fills, the first pointer that yields a string (`""` the entry
itself, a bare property name; `/property` the entry's `property`, read through
the declaration a reference names). An entry whose condition, or whose option
source's filter, reads a member that another entry fills — anywhere in an
expression — depends on it; entries
depending on each other in a cycle — or one on the member it fills itself —
could never be entered first, and each read forming the cycle is
`CONTEXT_FILL_CYCLE`. The annotation is legal only on a binding of a region
declared on a list (`CONTEXT_ITEM_FILLS_INVALID`).

## Inside a template

A templated kind composing a kind with such fields writes the value in its body as
it would anywhere:

```yaml
resources:
  - kind: Reports.Table
    metadata: { name: table }
    model: !cel "self.model"
    title: !cel "'Report: ' + self.label"
    visible: !cel "row.status != 'done'"
    groupBy: !path "row.status"
```

The body is expanded against `self` before the entry is created, so an
expression reading only `self` has become a literal by then and is delivered as
`{ value: … }` — at an accessor field too, where it is the one `!cel` allowed. An
expression over the field's own bindings is left as written; one that reads `self`
beside them is refused, since nothing on the other side holds it.

## Limits

- An accessor field's whole value is one path or one literal. A map of accessors
  annotates the map's values (`additionalProperties`), a list its `items`.
- Under a provider's implicit compile-eval, only the field itself is left unevaluated: an expression beside it under the same top-level property is
  evaluated at creation. A `runtime` field still keeps its whole top-level
  property from being evaluated there.
- A kind that only forwards such a value into a template body does not annotate
  its own field — the entry that finally holds it does. Annotating both would
  deliver a binding into a field that then reads it as a literal.
- A field of either mode never holds text shown to a person: a `Text`,
  `Message` or `TextCatalog` at or beneath one — written there, or reached
  through a named shape — is refused at the kind, since the controller would
  receive a binding where it expects a text record. Text over data is a `Text`
  field of its own: an object marked `x-telo-text-values-for` whose entries are
  delegated or accessor fields is read as what they hold, a literal's `{ value }`
  judged as that value and the rest typed by `telo check`.

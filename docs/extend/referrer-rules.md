---
sidebar_label: Referrer Rules
slug: /extend/referrer-rules
description: "Let a kind state, as data, what must be true of whoever references one of its resources — checked by telo check on the referrer's own line instead of failing at boot."
---

# Referrer rules

[Resource rules](./resource-rules.md) relate the fields of one resource.
`x-telo-referrer-rules` relates a resource to **the one that references it**.

`Http.Reference` renders the OpenAPI document an `Http.Server` collects from its
routes. Mount it on a server that declares no `openapi:` block and there is
nothing to render — a disagreement neither kind can state on its own, and one
that otherwise surfaces at boot, after the port is bound.

## Writing a rule

The annotation goes inside the kind's `schema:` block, on the kind that **has**
the requirement:

```yaml
kind: Telo.Definition
metadata:
  name: Reference
extends: Telo.Mount
schema:
  type: object
  properties:
    title: { type: string }
  x-telo-referrer-rules:
    - referrer: Self.Server
      condition: !cel "has(referrer.openapi)"
      code: HTTP_REFERENCE_WITHOUT_OPENAPI
      message: >-
        The server mounts an Http.Reference and declares no `openapi:` block, so no
        OpenAPI document is collected and the reference has nothing to render.
        Declare `openapi.info` on this server.
```

A server mounting that reference without an `openapi:` block now fails
`telo check`, reported on the **server**, at the mount slot that reaches the
reference:

```
app.yaml:35:5  error  Http.Server/server at 'mounts[1].mount': required by
Http.Reference — The server mounts an Http.Reference and declares no `openapi:` block, …
REFERRER_RULE_VIOLATED
```

## Declared by the kind with the requirement

The requirement belongs to the kind that needs something, never to the kind that
must supply it. That is not a stylistic preference:

- **It scales.** A third-party mount can carry its own requirement without
  `Http.Server` knowing the kind exists. The alternative — a rule on the server
  listing every mount kind and what each one needs — has to be edited by someone
  else every time a kind is added.
- **It is sound.** Written on the referring side, the rule would have to name the
  mounted kind as a string, and a manifest spells a kind with the alias *its*
  author imported it under (`Http.Reference`, `Web.Reference`, …). A rule
  matching one spelling silently passes on every manifest using another. Written
  here, the subject is chosen by the reference itself, so no kind literal appears
  on that side at all.

## What is in scope

| Binding | Is |
| --- | --- |
| `self` | the resource the rule is declared for — the one being referenced |
| `referrer` | the resource that references it — with `resolve:`, its named reference slots replaced by the declarations they name |
| `self` with `resolveSelf:` | the referenced resource with its own named reference slots replaced the same way |
| `entry` | *(with `peers:`)* the referrer's own entry that reached me |
| `peers` | *(with `peers:`)* that collection's other entries |
| `coReferrers` | *(with `coReferrers:`)* the other declarations reaching me through the same slot of the referrer kind |
| `inputs` | *(with `resolveInputs:`)* what the slot reaching me passes, typed by my kind's `inputType` |
| `this`, `key` | *(with `in:`)* an element of my own collection, and its map key |
| `ancestors` | *(with `in:`)* every object around `this`, the resource first and the nearest last, lists left out — [as in a resource rule](./resource-rules.md#what-stands-around-an-element-ancestors) |
| `group` | *(with `groupBy:`)* every element sharing a key with `this`, itself included — [as in a resource rule](./resource-rules.md#comparing-the-elements-of-a-list-groupby) |

`this` exists only under `in:`, as on a resource rule: an *element* of a
collection, never a whole foreign manifest, so the word means one thing in both
families.

## `resolveInputs:` — what the call passes me

A field kind's fit depends on the `model` it is called with, not on which kind
holds it. `resolveInputs:` binds `inputs` to what the slot reaching the resource
passes — read off that slot's [`passes`](./reference-slot-outputs.md#arguments-the-holder-passes-from-its-own-data)
— as the target's controller receives it:

```yaml
x-telo-referrer-rules:
  - resolveInputs: [/model]
    condition: !cel >-
      !has(inputs.model.properties) || !(self.property in inputs.model.properties)
      || has(inputs.model.properties[self.property].maximum)
    code: RATING_UNBOUNDED
    message: The rated property declares no `maximum`.
```

How it differs from `resolve:`:

- `resolve:` reads the referrer's own declaration; `resolveInputs:` reads the
  values a call hands over, so it reaches a model the referrer does not hold
  itself — a layout's field is called with the update shape of the collection
  the layout's listing passes it.
- A schema reference anywhere in the binding is read as its effective JSON
  Schema, `extends` folded, so `inputs.model.properties` holds inherited
  properties, and each node of it is
  [read through the shape it names](./resource-rules.md#a-schema-is-read-through-the-shapes-it-names).
  Any other reference is read as its declaration, as `resolve:`
  reads one.
- `inputs` is typed by the declaring kind's own `inputType`, so a misspelled
  member (`inputs.modle`) is `CEL_UNKNOWN_FIELD` at the kind.
- `referrer:` may be omitted: the rule then judges every referrer whose slot
  passes a member it names. A slot passing none of them is outside the rule.
- A member the slot passes that cannot be read — it names a resource that is not
  declared, say — is reported as `REFERRER_RULE_SKIPPED` at the referrer's slot, as
  under `resolve:`, never dropped in silence.
- The `inputType` may be written inline, as `{ kind: Telo.JsonSchema, schema }` or
  as a reference to a named shape; all three type `inputs` alike.

Each distinct binding is judged once. A holder whose own inputs a location reads
(`{ inputs: }`) is bound once per caller, so a named layout used by two listings
judges its fields against each listing's collection, each finding naming the
listing it was called through.

`REFERRER_RULE_INVALID` at the kind: `resolveInputs:` that is not a list of JSON
Pointers, a pointer naming nothing the kind's `inputType` declares, or a kind
declaring no `inputType`.

## `in:` — one verdict per element of mine

`in:` names a collection of the DECLARING resource, as a resource rule's `in:`
does: the rule runs once per element, `this` bound to it, `key` to its map key
and `ancestors` to every object around it, and each verdict is anchored at its
element. A layout's rule over its
columns gives one finding per bad column rather than one at the listing's
`layout:` slot:

```yaml
x-telo-referrer-rules:
  - in: /columns
    resolveInputs: [/model, /collection]
    condition: !cel "!has(this.field) || has(inputs.collection.schemas.update)"
    code: COLUMN_UNWRITABLE
    message: A column edits a record whose collection declares no update shape.
```

Where a verdict lands depends on who wrote the resource:

- written inline at the referrer: the element's place under the referrer
  (`layout.columns[1]`);
- a named resource of the analysed modules: the element in its own document,
  the message naming the referrer — one finding per referrer and bad element;
- a resource a dependency wrote: the referrer's slot.

`groupBy:` beside `in:` groups those elements by the keys it answers and binds
`group`, as a resource rule's
[`groupBy:`](./resource-rules.md#comparing-the-elements-of-a-list-groupby) does; the
keys may read `referrer` and `inputs` too. Written without `in:`, without `!cel` or
answering no list, it is `REFERRER_RULE_INVALID` at the rule's `groupBy`.

`in:` is exclusive with `peers:`, which iterates the referrer's collection; a
pointer naming no collection of the kind, or one beside `peers:`, is
`REFERRER_RULE_INVALID` at the kind.

A `message` may be written as `!interpolate`, its holes reading these bindings
(`message: !interpolate "The server mounts '${{ self.metadata.name }}' without an openapi: block."`).
It behaves as a resource rule's interpolated message does
([A message naming the value](./resource-rules.md#a-message-naming-the-value-interpolate)):
the holes are checked at the kind (`REFERRER_RULE_INVALID` at the rule's
`message`), evaluated only on a violation, and a hole that fails is shown as
written while its failure is reported once as a defect in the rule.

## `peers:` — the declarations listed beside me

A rename marker is wrong only in relation to the *other* tables a schema
declares. An enum a column names is unlisted only in relation to the same set. A
resource rule sees one resource and a plain referrer rule sees a pair; neither can
state a relation between **siblings**.

`peers:` is a JSON Pointer naming a collection **of the referrer** to resolve:

```yaml
x-telo-referrer-rules:
  - referrer: Self.Schema
    peers: /tables
    condition: !cel "!has(self.renamedFrom) || !peers.exists(p, p.table == self.renamedFrom)"
    code: SQL_RENAME_SOURCE_STILL_DECLARED
    message: >-
      The schema also declares the table this one is renamed from. A rename's
      source is the table being retired, so declaring both would rename one live
      table onto another and retire neither.
```

`peers` binds the whole collection rather than one member at a time, which is what
lets a condition be an existential over the set (`peers.exists(…)`,
`peers.all(…)`).

### Entries bind as written, references resolved one level

A collection's items are not always references — a server's `mounts:` holds
`{mount, prefix}` — so each entry binds **as written**, with the references
*inside it* resolved: `p` is the declaration where the entry is a bare `!ref`, and
`p.mount` is the declaration with `p.prefix` beside it where it is not. Nothing is
guessed from the item schema, and there is no second pointer to write.

One level only. References inside a resolved declaration stay references, because
a self-referencing foreign key and a mutual pair are both cycles.

**Only what the condition reads is judged.** A member holding an expression, or a
reference the binding cannot resolve, does not stop the rule unless the condition
reads it. A server whose mount entries carry a guard's `inputs: !cel …` is still
judged by a rule reading `entry.authentication`. A bound declaration — `self`,
`referrer`, a peer, an entry's declaration — is equal only to itself: `==`, `!=`
and `in` decide it by which declaration it is, never by what it holds, so
`p == self` runs over peers holding expressions. Read whole any other way (handed
to a function, `size(p)`), a peer is read with everything it holds, nested
declarations included, so an expression anywhere in it skips the rule.

### One evaluation per entry

A rule declaring `peers:` evaluates **once per entry**, anchored at that entry's
slot path — a deliberate departure from the judge-once rule the family otherwise
follows. A rule reading `entry` is about the entry, so a resource listed twice has
two entries to answer for.

`self` is excluded from `peers` **by slot path**, not by identity: exact, cheap,
and correct when the same resource is listed twice. A `peers:` naming a collection
*other* than the one that reached me excludes nothing, because nothing there is
me — which is exactly what a rule over a schema's `enums:` wants while its own
entry sits in `tables:`.

### What is refused, and where

`peers:` must name a collection the `referrer:` kind declares whose items are, or
contain, a reference — a collection of plain data resolves nothing, so the rule
would silently never see a declaration. It also requires `referrer:`: without a
kind there is nothing to check the pointer against. Both are
`REFERRER_RULE_INVALID` at the kind that wrote the rule.

### A refused reference binds nothing, and reports nothing

Where an entry's reference names a resource of a kind its slot does not accept,
the referrer is already refused at that very slot (`REFERENCE_KIND_MISMATCH`) and
the condition would compare a shape it was never shown. The rule does not run and
**nothing about it is reported** — not even a skip, because coverage did not vary
invisibly: a second diagnostic would blame the kind's author for the manifest
author's mistake.

The check is Liskov in both directions. The filter is usually an abstract (one
rule serving every backend) while the collection is declared by the backends that
implement it, so a pointer resolving on any candidate resolves the rule.

### `peers:` needs a `requires:` floor at first adoption

The rule reader is lenient, so an analyzer released before `peers:` existed reads
the rule, ignores the unknown key, and evaluates the condition with `peers` and
`entry` unbound — cel-js throws, and the throw is reported as a rule defect
anchored on the module's own line, blaming an author who cannot act on it.

The first module to write `peers:` must therefore declare
`requires: telo: ">=<the release that carries it>"`, verified by execution:
strip the block, run the previous published CLI against the manifest, confirm it
rejects; restore it and confirm the same runtime reports
`MODULE_REQUIRES_NEWER_RUNTIME` instead. See
[Declaring runtime requirements](../release/runtime-requirements.md).

**Peers-by-kind across the analysis was rejected, not deferred.** A binding over
"every resource of this kind in the analysis" needs no resolution and is unsound: a
physical name is scoped by its namespace, so two schema resources over one
connection — which the schema design supports deliberately — would report a
conflict between objects that never meet. The reference collection is what defines
the scope. A binding scoped to the declaring MODULE does exist, as a resource rule's
[`coDeclared:`](./resource-rules.md#others-my-module-declares-codeclared), for the
names the runtime itself scopes by module — an instrument's name is unique within
its module's instrumentation scope, so the module is exactly the namespace there.

## `coReferrers:` — the others reaching me through the same slot

`peers:` relates entries a referrer LISTS. The other direction is the referrers
themselves: two stores that each name one table, and claim one name inside it, are
a conflict only in relation to each other — and only when the table they name is
the same declaration. A resource rule sees one store, a plain referrer rule sees
one store beside its table; neither sees the second store.

`coReferrers:` is a JSON Pointer naming the reference slot **of the referrer kind**
through which it reaches me:

```yaml
x-telo-referrer-rules:
  - referrer: Self.Queue
    coReferrers: /table
    condition: !cel "!coReferrers.exists(o, o.name == referrer.name)"
    code: QUEUE_NAME_DUPLICATE
    message: Another queue in this table has the same name.
```

`coReferrers` binds every **other** declaration of the filtered kind that reaches
this same resolved declaration through that slot. Each binds as written, with the
references inside it resolved one level — the per-reference resolution `peers:`
applies — so `o.connection` is the connection's declaration. The rule then applies
only to referrers reaching me **through that slot**, each judged once, itself
excluded. A table named by two stores is judged per table, so one name claimed in
two different tables is no conflict.

This form is declared on the REFERENCED kind. Where that kind is another module's
— a shared store every consumer names — the claimant declares the same check on
itself instead, as a resource rule's
[`coReferrers:`](./resource-rules.md#others-claiming-the-same-target-coreferrers),
with the same binding.

`coReferrers:` requires `referrer:`, and must name one reference slot that kind
(or an implementation of it) declares — a pointer naming none, or a collection,
matches no referrer, and is `REFERRER_RULE_INVALID` at the kind that wrote the
rule. A co-referrer's reference that cannot be resolved (or names a library's
`resources:` input, known by its kind alone) skips the rule for every referrer
whose condition reads it, reported as `REFERRER_RULE_SKIPPED`: a duplicate check
over a set missing a member would answer wrongly in silence. A value the
condition reads from a co-referrer that holds a `!cel` skips it the same way. A
member the condition does not read skips nothing.

Like `peers:`, the key is unknown to an analyzer released before it, which then
evaluates the condition with `coReferrers` unbound and reports a defect against
the module that wrote it — so the first module to write it declares a
`requires: telo:` floor at the release that carries it, verified by execution.

## `resolve:` — what the referrer's references name

A rule about a field's place in the form holding it reads the form's model, which
the form holds by reference. `resolve:` lists JSON Pointers to the REFERRER
kind's own reference slots; `referrer` binds with each one replaced by the
declaration it names, one level deep — the resource-rule
[`resolve:`](./resource-rules.md), pointed at the referrer:

```yaml
x-telo-referrer-rules:
  - referrer: Self.Form
    resolve: [/model]
    condition: !cel "self.name in referrer.model.columns"
    code: FIELD_NOT_IN_MODEL
    message: The form's model has no column of this name.
```

A slot that names a collection binds each reference in it the same way. The
binding is the one `peers:` and a resource rule's `resolve:` use, so a reference
that does not resolve — or names a library's kind-only `resources:` input —
makes the rule `REFERRER_RULE_SKIPPED` for that referrer where the condition
reads it, a slot refusing the kind
it names reports nothing, and a pointer resolving to nothing leaves the field
absent. `resolve:` requires `referrer:`, and each pointer must name a field that
kind (or one of its implementations) declares — `REFERRER_RULE_INVALID` at the
kind that wrote the rule otherwise.

A pointer may continue past a reference slot into what it names, range with
`*`, and follow a `$ref` to a named shape or a local `$defs` member as if the
shape were written inline, exactly as a resource rule's `resolve:` does —
`resolveSelf:` included — so a field declared through a shape gives the verdict
the same field written inline gives. The schema of a shape either one binds is
[read through the shapes it names](./resource-rules.md#a-schema-is-read-through-the-shapes-it-names).

A pointer to `resolve:` or `resolveSelf:` may also repeat a group `(…)*`, as
`in:` and a resource rule's `resolve:` do, so it reaches every level of a tree.
The group is taken as many times as the declaration's own data holds another
level, and may not step over a reference (`REFERRER_RULE_INVALID`): repeat it up
to the reference and continue past the reference after the group. A formula held
as a tree, each leaf naming a meter, checked against what the board holding it
groups by:

```yaml
x-telo-referrer-rules:
  - referrer: Self.Board
    resolveSelf: ["/expr(/left|/right)*/meter/tags"]
    in: "(/expr(/left|/right)*)*"
    condition: !cel "key != 'meter' || referrer.by in this.tags.names"
    code: METER_UNTAGGED
    message: The meter lacks the tag the board groups by.
```

`resolveInputs:`, `peers:` and `coReferrers:` take plain pointers only.

### `resolveSelf:` — what my own references name

`resolveSelf:` is the same view pointed at `self`: JSON Pointers to the
DECLARING kind's own reference slots, `self` bound with each replaced by the
declaration it names. A choice field judging its option source's value type
against the form's model needs both sides resolved:

```yaml
x-telo-referrer-rules:
  - referrer: Self.Form
    resolve: [/model]
    resolveSelf: [/options/model]
    condition: !cel "…self.options.model… against referrer.model…"
    code: OPTION_VALUE_MISMATCH
    message: The options offer values of another type than the property holds.
```

Each pointer must name a field this kind declares (`REFERRER_RULE_INVALID`
otherwise); a reference that does not resolve skips the rule for that referrer
where the condition reads it.

**A code names one rule per `referrer:` filter.** The same judgement declared
once per owner kind — `referrer: Self.Form` and `referrer: Self.Prompt` — keeps
one code, told apart by the referrer it judges; two rules sharing both a code
and a filter are refused.

An analyzer released before `resolve:` ignores the key and evaluates the
condition over the reference itself, which reports the rule as defective on the
module's own line — so, as for `peers:` below, the first module to write it
declares a `requires: telo:` floor, verified by execution.

### `kinds:` and `satisfies` — what kind a declaration is

As in [resource rules](./resource-rules.md#asking-what-kind-a-declaration-is-kinds-and-satisfies),
`kinds: { <name>: <Alias>.<Kind> | [...] }` names lists of kinds and
`satisfies(<bound declaration>, kinds.<name>)` holds when that declaration's kind
is, or extends, one listed — the declaration bound as `referrer`, through
`resolve:` / `resolveSelf:` or `coReferrers:`. A malformed block is
`REFERRER_RULE_INVALID` at its name.

```yaml
x-telo-referrer-rules:
  - referrer: Acme.Rate
    resolve: [/metric]
    kinds: { monotonic: [Self.Counter] }
    condition: !cel "satisfies(referrer.metric, kinds.monotonic)"
    code: RATE_OVER_GAUGE
    message: A rate reads a monotonic instrument.
    severity: warning
```

## `referrer:` — which references the rule is about

The filter names the kind a referring resource must be, in the alias-qualified
grammar `extends:` and `x-telo-ref` use — `Self.Server` for a kind in this
library, `<Alias>.<Kind>` for an imported one, `Telo.<Kind>` for a built-in. It
is canonicalized in the declaring module's scope, so evaluation compares
canonical kinds and never sees an alias. A child of the named kind matches, as it
does at a ref slot.

Omitting it applies the rule to **every** resource that references this one,
which conflates "references me" with the relation the rule is actually about.
Write it.

A filter that resolves to no kind is `REFERRER_RULE_INVALID` at the kind that
wrote it: it matches nothing, so the rule would pass everywhere while checking
nothing.

## Inheritance

Referrer rules inherit as [resource rules do](./resource-rules.md#inheritance):
an `extends` child without `base:` is judged by its ancestors' referrer rules
and its own, ancestors' first, and never loses one. A rule's identity is its
`code` under its `referrer:` filter, so a child declaring a rule with an
inherited code for the same filter is `REFERRER_RULE_INVALID` at the child's
`code`; the same code under another filter is a rule of its own. A `base:` child
inherits none.

## Polarity, restrictions, budget

Identical to resource rules, and for the same reasons: `condition` is TRUE when
the rule **holds**; a function only the running host supplies (`sha256`, but not
`plainSchema`, which Telo answers everywhere) or a non-deterministic one is refused at
the kind; a rule that throws is a defect in the rule, not in the manifest it ran
against, reported once per rule for the whole analysis; and each rule gets an evaluation
cost budget of 1,000,000 units per referrer it judges — an evaluation past it is
reported as a defect in the rule, which then judges nothing more of that
resource. A rule not checked to its end refuses a
[stored document](./resource-rules.md#in-a-stored-document), as
`REFERRER_RULE_INVALID` or `PREPARED_LIMIT_EXCEEDED`: at the list or element of the
resource the document wrote inline, else at the slot referencing it. See
[Resource rules](./resource-rules.md#restrictions).

Guard optional fields — `has(referrer.openapi)`, `referrer.?tls.orValue(false)` —
because an unguarded missing key throws rather than yielding false. A field the
referrer's, the entry's or the referenced resource's own schema requires needs no
guard: where it is missing, or its value is refused, the schema finding is the
report and the rule is not blamed
([where a failure lands](./resource-rules.md#where-a-failure-lands)).

Write `condition:` with the `!cel` tag. The reader is lenient and a bare string
still runs, but untagged the expression is not CEL to the editor's colouring,
completion or hover — so the strict half reports it while the rule keeps working.

## When a rule does not run

- **A value the condition reads holds a `!cel`, or an `!include-*` embed.** The
  verdict would be about a placeholder, so the referrer is skipped and the skip
  is reported (`REFERRER_RULE_SKIPPED`), naming the tag it found. `type(…)` alone
  is answered where the [tag fixes the type](./resource-rules.md#restrictions). An
  [accessor field](./accessor-fields.md) is not one: it is never evaluated, so
  `self`, `referrer`, `entry` and every peer read it as its binding
  (`{ root, path }` for a chain, `{ value }` for a literal). Only the nodes
  the condition actually reads count: a server carrying
  `port: !cel "ports.http"` does not disable a rule about its `openapi:` block.
  A member read through a comprehension's variable is a read of that member on
  each element — `referrer.mounts.all(m, m.prefix.startsWith("/"))` reads every
  mount's `prefix` and nothing else of a mount — while a variable used bare
  reads the whole element.

  **A `!ref` is not one of them.** It names a declaration — a value a rule
  compares perfectly well, and the one peer rules are built on — so a slot
  holding a reference never skips a rule.
- **Nothing matched.** If no resource of your kind was referenced by anything the
  filter matches, the rule never ran, and that is reported once
  (`REFERRER_RULE_UNEXERCISED`). This is what a typo in `referrer:` looks like
  from the outside — silence that reads exactly like passing.
- **A peer resolved to nothing, or the collection is absent.** A reference in the
  `peers:` collection naming a declaration the analysis does not hold would bind a
  peer to nothing. The entry is skipped and the skip is reported
  (`REFERRER_RULE_SKIPPED`) when the condition reads that peer — iterating
  `peers` reads every one.
- **Every peer set was empty.** A peer rule that only ever ran against an empty
  set proved nothing, and reports as `REFERRER_RULE_UNEXERCISED` — which is what a
  typo in `peers:` looks like from the outside.
- **Nothing reached me through the `coReferrers:` slot.** The rule judges only
  referrers reaching through that slot, so one never reached that way never ran,
  and reports as `REFERRER_RULE_UNEXERCISED`. An empty `coReferrers` set is not
  this case: one store per table is the ordinary manifest, and the rule ran.

## Diagnostics

| Code | Severity | Means |
| --- | --- | --- |
| `REFERRER_RULE_VIOLATED` | the rule's `severity` | a referrer broke the rule; reported on the **referrer**, `data.path` anchors the slot |
| `REFERRER_RULE_INVALID` | error for a malformed declaration, and for an evaluation failure in a rule this workspace declares; warning for an evaluation failure in a dependency's | the rule itself is malformed, names an unresolvable `referrer:`, throws, or exceeded its evaluation cost budget; at a stored document, always an error |
| `REFERRER_RULE_SKIPPED` | information | the rule could not run for this referrer |
| `REFERRER_RULE_UNEXERCISED` | information | the rule never ran anywhere |

A violation names the declaring kind in the message (`required by
Http.Reference`). Unlike a resource rule, the resource carrying the diagnostic is
not of the kind that wrote the rule, so without it the trail back would depend on
the author remembering to write it into their prose.

## Ownership

A **violation** is a fact about the referrer's data, so it is reported only when
that manifest belongs to the workspace being checked — a dependency's manifest is
not yours to fix.

An **evaluation-time defect in the rule** — it threw, or it exhausted its cost
budget — is reported **once per rule per analysis**, anchored where the reader can act
on it, with its severity following from whether that reader can fix it: a
**warning** at the `imports:` entry that brought the declaring kind in for a
dependency's kind, and an **error** at the rule's own declaration
(`schema.x-telo-referrer-rules[<n>]`) for one of this workspace's own modules,
where the reader is the author and a rule that cannot run is checking nothing.
The message names the first referrer it was seen at, as the example. Per
referrer, one upstream defect produced 107 diagnostics across 99 lines, every one
pointing at a line the reader does not own and cannot fix.

## Keep the runtime guard

As with resource rules, the check moves a failure earlier without replacing the
controller's own. `Http.Reference` still raises at startup — before the port is
bound — when it finds no document to render.

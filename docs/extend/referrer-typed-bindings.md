---
sidebar_label: Referrer-Typed Bindings
slug: /extend/referrer-typed-bindings
description: "Type a CEL binding from whoever references the resource, say where it may be null, make it some members of a record, or withhold it, so telo check refuses a read some referrer makes unsafe."
---

# Referrer-typed bindings

Some values in a kind's CEL context are decided by the resource that
**references** it, not by the kind. A field kind does not know which form lists
it, but its `values` binding is that form's record. A router does not know which
server mounts it, but its `request.principal` is whatever that mount
authenticated. Four annotations on an `x-telo-context` express this:

- `x-telo-context-from-referrer` types a node from the scope of each resource
  that references this one, or, as `"*"`, every root the kind does not declare;
- `x-telo-context-nullable-when` says where a node may be null, based on a value
  the resource holds;
- `x-telo-context-partial` says a node holds only some members of the record it
  is typed as;
- `x-telo-context-withheld` says a node is named at a site but holds no value
  there, and why, or, on a context itself, that every other root holds none.

All four are read only by the analyzer. Each referrer is judged on its own, so
a finding that only some referrers cause names them.

## `x-telo-context-from-referrer: "<binding>[/<member>…]"`

This annotation goes on a binding of an `x-telo-context`, or on a member beneath
one reached through `properties`, at any depth. Its value is a path through the
referrer's scope: the binding, then each member, joined by `/`.

At each slot that references the resource, the analyzer resolves the scope in
force there and takes the node the path names. It resolves that scope at the
annotated site's own eval mode, so an accessor field reads the referrer's
accessor bindings and an evaluated field reads its evaluated ones. That node's
type **replaces** the annotated node's own keywords.

```yaml
# a field kind: `values` is the record of the form listing it
visible:
  type: boolean
  x-telo-eval: { mode: delegated, environment: Self.Painter }
  x-telo-context:
    type: object
    properties:
      values:
        x-telo-context-from-referrer: values
        x-telo-context-eval: delegated
```

```yaml
# a router: each route's `request.principal` is what its mounts authenticated
inputs:
  x-telo-context:
    type: object
    properties:
      request:
        x-telo-context-from: request/schema
        type: object
        properties:
          principal:
            x-telo-context-from-referrer: request/principal
            type: [object, "null"]
```

Only the annotated node is typed from the referrer. Its siblings keep their own
typing. When a parent's `x-telo-context-from` merges a property map, it never
overwrites a member that carries its own typing annotation.

**More than one referrer.** The site is judged once for each distinct type the
referrers give, and a finding is reported once. If only some referrers cause a
finding, the message names them (`(as App.Server/open references it)`). The
editor offers a member only when every referrer's type declares it. A chain is
followed: if the referrer types its own node from *its* referrers, the analyzer
continues through them.

**No referrer.** When nothing references the resource, or a referrer's scope
lacks the path at that mode, the node keeps the keywords it declares itself, and
declaring none leaves it untyped. It keeps them too when every referrer in the
chain passes the root on and the last one is placed nowhere, as in the body of a
library's own kind. A referrer that withholds the root still refuses it. Declare the type that is safe when the
referrer is unknown. For a value that may be missing, that is a nullable type, so
an Api nothing mounts yet still has every unguarded `request.principal.subject`
refused. For a value that exists only where a referrer binds it, that is
`x-telo-context-withheld` beside the annotation (below): typed where a
referrer's scope holds the path, refused everywhere else.

**Referrers inside a template body.** A resource written as an entry of a
templated kind's `resources:` (inline at a sibling's slot, nested inside another
inline declaration, or named and referenced by a sibling's `!ref`) is typed from
the entries that reference it, each read in its own kind's scope at that slot.
The kind's own check judges the body this way, and a consumer judges what it
forwards through its view of each entry, so a chart or a destination placed in a
composite's body reads the `data`, `query` or `row` its holder binds, exactly as
on a page. What a `base:` mapping writes is read the same way, and a reference in a
body or a mapping also places a resource of the module it names: a mark the
library declares on its own reads the row of the chart its kind puts it in,
whether or not anything uses the kind. An entry nothing in the body references keeps the node's own reading; the
one the body's `invoke:` names is also refused what its kind withholds
([below](#x-telo-context-from-referrer-)).

**Misuse.** Written outside a binding's subtree, or beside another
`x-telo-context-from*` on the same node, the annotation is
`CONTEXT_FROM_REFERRER_INVALID`. A value that is not a path is
`SCHEMA_VIOLATION`.

## `x-telo-context-from-referrer: "*"`

A named path covers one root. A kind that can stand inside many holders, such as
a text drawn in a table row, a card or a page, would repeat a list that grows
with every holder, and a holder from another module could never add to it. Such a
kind reads **every** root its holders bind:

```yaml
kind: Telo.Abstract
metadata: { name: Element }
extends: Telo.Component
schema:
  type: object
  x-telo-context:
    type: object
    additionalProperties:
      x-telo-context-from-referrer: "*"
      x-telo-context-withheld: an element reads only the roots bound where it is placed.
```

`"*"` goes on the `additionalProperties` of an `x-telo-context` and nowhere else.
A root an expression reads that nothing at the site binds is read as if the
context declared it with a named `x-telo-context-from-referrer` and the keys
written beside `"*"`. Declared at the schema root of an abstract, as above, it is
inherited by every kind extending it, and a region the kind or one of its fields
declares adds its own bindings to it.

```yaml
kind: Acme.Table
metadata: { name: tasks }
data: !cel "tasks"
columns:
  - child:
      kind: Acme.Stack
      children:
        - { kind: Acme.Label, text: !cel "row.title" }  # bound by Acme.Table
        - { kind: Acme.Label, text: !cel "row.titel" }  # CEL_UNKNOWN_FIELD, here
        - { kind: Acme.Label, text: !cel "rwo.title" }  # CEL_UNKNOWN_IDENTIFIER, here
```

**What travels.** Only a root bound by an `x-telo-context` region covering the
slot the resource stands in. `variables`, `secrets`, `ports`, `needs`, `resources`,
`module`, `self`, `steps`, `clock` and what a `Telo.CelEnvironment` supplies
never do, so a library's own resource always reads its own module's values. At a
`!path` or delegated field `request` and `inputs` do not travel either.

**It passes through.** A holder that carries `"*"` itself hands on what it does
not bind, inline and by `!ref` alike, to any depth: `Acme.Stack` above binds
nothing and its labels read the table's `row`. A holder that does not carry it
stops every root it does not bind.

**The nearest binding wins.** A name the kind declares at the site shadows the
one its holders bind, and a nearer holder's shadows a farther one's.

**Eval modes hold.** The holders are read at the site's own eval mode, as for a
named path. `x-telo-context-eval` beside `"*"` names the modes that inherit at
all; written without it, every mode but `compile` does. A root a site cannot
inherit is refused with the reason beside `"*"`.

**A dropped input withholds its root.** An abstract whose `inputType` names
`request` is called with one, and what it binds under that name comes from the
call. A kind below it that is called without one has none to give. At every field
evaluated on each call, that root is then refused in the kind's own fields and in
everything standing inside it, whoever placed the kind. This holds for a named
`x-telo-context-from-referrer` as well as for `"*"`, in three cases:

- the kind's nearest `inputType` refuses other members and does not name it;
- the kind is a template, and its `inputs:` hands the entry its `invoke:` names
  no such member;
- the kind inherits its controller, and its `inputs:` hands it no such member.

```yaml
kind: Telo.Definition
metadata: { name: Card }
extends: Acme.Element # called with { request, roots }
schema:
  type: object
  properties: { child: { x-telo-ref: { kind: Acme.Element, use: dependency } } }
resources:
  - { kind: Acme.Stack, metadata: { name: root }, children: [!cel "self.child"] }
invoke: !ref root
inputs: { roots: !cel "inputs.roots" } # leaves `request` out
```

```
'request' is not available here — Acme.Card/card withholds it: its template's 'inputs:' hands the entry 'root' no 'request', which Acme.Stack takes.
```

A reason the kind declares itself with `x-telo-context-withheld` is printed
instead, and a binding of that name the kind declares at a slot of its own is
still read there. The usual repair is to remove `inputs:`: a template without it
hands on everything it is called with, an input the caller may leave out included.

**Every placement counts.** The site is judged once per distinct typing its
placements give. A root one placement does not bind is refused naming that
placement, and a root no placement binds, a misspelled one included, is refused
with the reason beside `"*"`:

```
'panel' is not available here — Acme.Page/home withholds it: an element reads only the roots bound where it is placed.
```

A resource nothing references has no placement, so every root it does not declare
is refused. A library therefore exports a **kind** where it wants an element its
importers bind roots for. An instance it exports is judged in the library where
the library places it, and at each slot an importer places it in.

**A choice places in the option it takes.** Where an `!if` or `!switch` decides
which elements stand in a list or a slot, in a page or in a templated kind's body
deciding by its library's `variables`, each element is judged in the
configurations its option is taken in, against what that option's holders bind,
and a message names them (`(when variables.compact is true)`). A resource one
option references is refused only for the placements it has; one no configuration
places is refused like any resource nothing references. A body's entry that the
option taken leaves out is called by nothing, so it withholds nothing from what
it holds.

**Inside a template body** what the body writes reads what its sibling entries
bind, never what the consumer's placement does. The entry `invoke:` names, or the
one a `base:` mapping builds, stands where the kind is called, so everything the
kind withholds is refused in it and beneath it, at the definition: a guarded read
(`request == null || …`) of a root the kind never has is refused too, since it
could only ever see null. Where the kind takes `request`, the read stays valid,
nullable as the entry's own kind declares it. What a consumer writes into a
templated kind's field stays the consumer's, through any number of bodies: it
reads what that field's own region binds and, where the templated kind itself
carries `"*"`, the roots bound where the consumer places it. An expression also
reads what the entries holding it bind; a declaration reads those where the
field's own region declares them. An entry on the way that withholds a root, or
carries no `"*"`, refuses that root there too, an entry written inline as one
with a name. A kind with a body or a `base:` of its own that a body writes inline
is opened the same way, at any depth, and a message names it by its place in the
body (`the Acme.Card entry 'root.children[0]'`).

What the body writes in another templated kind's field, a declaration or an
expression, is refused at your definition too, where that kind's own body or
mapping calls it without the input, holds it under a barrier or under an entry
handing no such root on, or evaluates it once, at creation.

**What a library wrote is refused in the library.** Everything above is judged at
the library's own lines: by its own `telo check`, by the check of an application
importing it by path, and, for a published version, as a warning at the import. An
application importing it still starts where the root is one the reading kind
names and a call or a barrier on the way withholds it, and where only the body of
the kind it is written in, or of one written inline under no name, refuses it. What the application writes
in a library's kind, and where it places a library's instance, stays an error at
the application's line.

**A kind with `base:` inherits it.** What a parent says of undeclared roots, `"*"`
or a barrier, passes through `base:` and any number of `extends:` steps, so a
facade over a stack draws elements reading the roots bound where it is placed,
and declares nothing. Its named bindings do not pass: they are read off the
parent's fields, which `base:` hides. An `additionalProperties` the kind writes on
its own root `x-telo-context` replaces the inherited one; `false`, or a barrier,
stops the roots. An element the mapping hands to a slot of its parent is read there as
if it were written in the slot: a barrier on the slot refuses the roots outside
it, and a root the slot binds has the slot's type.

**A field evaluated at creation reads none of them.** Nothing binds a root when a
resource is created, so a field with no `x-telo-eval` of a `Telo.Provider` or a
`base:` kind, or one marked `compile`, refuses it, naming the field:

```yaml
kind: Telo.Definition
metadata: { name: Price }
extends: Acme.Label
schema:
  type: object
  properties:
    # Without `x-telo-eval`, `amount: !cel "row.total"` is refused.
    amount: { type: string, x-telo-eval: { mode: delegated, environment: Acme.Renderer } }
base: { text: !cel "self.amount" }
```

```
'row' is not available here: 'amount' is evaluated once, when the resource is created, and a root bound where it is placed has no value then. A field that reads one declares `x-telo-eval` as `runtime` or delegated in the schema of Acme.Price.
```

**A barrier.** `x-telo-context-withheld` alone on the `additionalProperties`
refuses every root the region does not declare, one a region enclosing it binds
included. A slot whose contents are drawn over its own roots only declares it:

```yaml
answer:
  x-telo-ref: { kind: Self.Element, use: dependency }
  x-telo-context:
    type: object
    additionalProperties:
      x-telo-context-withheld: an answer reads only the result it is drawn over.
    properties:
      result: { x-telo-context-from-root: model }
```

**In the editor**, completion offers the roots every placement of the resource
binds, with the members each of them declares, and hover shows a root's type and
the kind binding it.

**Misuse.** `"*"` with no `x-telo-context-withheld` beside it, on a binding or a
member, anywhere outside a context's `additionalProperties`, or beside another
annotation typing the node is `CONTEXT_FROM_REFERRER_INVALID`, reported at the
kind.

## `x-telo-context-nullable-when: { at, matches, absent }`

This annotation also goes on a binding or a member beneath one. It makes the node
nullable wherever the resource's own value at `at` passes the JSON Schema
`matches`. With `absent: true`, it also does so where nothing is at `at`. The null is added to
whatever type the node resolves to: its own keywords, a referrer's type, or any
other typing annotation.

- `at` is a Relative JSON Pointer anchored at the **context holder**, in the
  grammar `x-telo-context-element-from-item` uses: a number of levels to climb,
  then a JSON Pointer to descend. For a region declared on a field, the holder
  is the object holding that field. For a region declared on a list's items, it
  is the item itself, so `0/authentication/anonymous` names a member of the
  entry in both cases.
- The pointer is resolved one segment at a time. A schema `default:` fills a
  member only when the object holding it is present, the way validation fills
  defaults. If the mount has no `authentication:`, nothing is at the pointer and
  `absent` decides. If it has `authentication: {}`, `anonymous` reads as its
  default.
- `matches` is judged as validation would judge the value, with three outcomes.
  The value passes: the node is nullable. The value fails for certain: the node
  is as typed. The verdict rests on a value not known before the resource runs
  (a computed `!cel`, a choice the analysis has not decided), anywhere in the
  value: in doubt, the node is nullable. Under `!if` / `!switch` the value is
  read in each configuration, so the node is nullable in every configuration
  that matches.
- `matches` is a self-contained JSON Schema: it compiles on its own and names
  no named shape. A listed value is `matches: { enum: [allow] }`; a list holding
  an item outside a set is `matches: { contains: { not: { enum: [a, b] } } }`.
- `absent` is required. `matches` may be omitted only when `absent: true`, and
  then a present value never makes the node nullable.

The server side of the router example declares the principal once, on its mount
entries. One region then covers both the mount's own CEL and the slot holding
the router:

```yaml
mounts:
  type: array
  items:
    type: object
    x-telo-context:
      type: object
      properties:
        request:
          type: object
          properties:
            principal:
              $ref: "telo://Self/Principal"
              x-telo-context-nullable-when: { at: "0/authentication/anonymous", matches: { enum: [allow] }, absent: true }
    properties:
      mount: { x-telo-ref: { kind: Self.Router, use: dependency } }
      authentication:
        type: object
        properties:
          anonymous: { type: string, enum: [allow, deny], default: deny }
```

A route adds its own override on top of the type its mounts give:

```yaml
principal:
  x-telo-context-from-referrer: request/principal
  type: [object, "null"]
  x-telo-context-nullable-when: { at: "0/authentication/anonymous", matches: { enum: [allow] }, absent: false }
```

`request.principal.subject` on a route is then refused (`CEL_NULLABLE_ACCESS`)
in these cases:

- some mount reaching the route has no `authentication:`;
- some mount reaching the route allows anonymous callers;
- the route itself says `authentication: { anonymous: allow }`;
- nothing mounts the router.

A `request.principal != null` guard proves the read, as with any nullable
value.

**Misuse.** A malformed value is `SCHEMA_VIOLATION`, and so is a `matches` that
does not compile on its own. The error
`CONTEXT_NULLABLE_WHEN_INVALID` is reported at the kind, for the entry's own
modules, in these cases:

- the annotation sits outside a binding's subtree;
- the pointer climbs above the resource, or above a named shape, whose holder is
  not known;
- the pointer names a member the schema does not declare on its path;
- `matches` lists a value (`enum` / `const`) the target's schema refuses;
- no value the target's schema admits can pass `matches` (its types are
  disjoint from the target's, it refuses every value the target lists, or its
  `contains` admits no item the target's items admit).

The earlier spelling, `equals: [a, b]`, is the schema `matches: { enum: [a, b] }`.
It still loads: the `DEPRECATED_NULLABLE_WHEN_EQUALS` migration rewrites it, and
`telo migrate` writes the new spelling back. `equals: []` — nullable only where
nothing is at `at` — is now `{ at, absent: true }`, written with no `matches`.

## `x-telo-context-partial: true`

This annotation also goes on a binding or a member beneath one. It says the node
holds **some** of a record's members: of the object type the node resolves to —
through its typing annotation (`x-telo-context-from`, `x-telo-context-from-root`,
`x-telo-context-from-referrer`, …) or the `properties` it declares itself —
every member becomes optional and nullable, and `required` is dropped. A member
the record does not declare is still `CEL_UNKNOWN_FIELD`, and a read beneath a
member is `CEL_NULLABLE_ACCESS` until a guard proves the member present. Only
the node's own members change; a member's members keep their type.

```yaml
# a listing's create press: `values` is what a layout proposes for a new record
create:
  x-telo-ref: { kind: Self.Destination, use: call }
  x-telo-context:
    type: object
    properties:
      values:
        x-telo-context-from: model
        x-telo-context-partial: true
        x-telo-context-eval: accessor
        type: object
        properties: {}
        additionalProperties: false
```

With `model` naming a task record of `title` and `owner`, `values.title` reads
`string` or null, `values.owner.name` is refused unguarded, and `values.nope` is
an unknown field.

It is a modifier, not a typing: it is applied after whatever typed the node, so
it composes with `x-telo-context-from-referrer`. A destination typing its own
`values` from that press receives the partial type already, and marking it
partial again changes nothing. Where the node resolves to no object (a referrer
whose scope lacks the path, beside `x-telo-context-withheld`), it changes
nothing either.

**Misuse.** A value other than `true` is `SCHEMA_VIOLATION`. The error
`CONTEXT_PARTIAL_INVALID` is reported at the kind, for the entry's own modules,
in these cases:

- the annotation sits outside a binding's subtree;
- nothing gives the node an object type: no typing annotation beside it and no
  `properties` of its own (a bare `$ref` is not followed here — type the node by
  an annotation, or declare its `properties`);
- the node declares a `type` that is not `object`;
- `x-telo-context-collection-from` types it, which yields a collection.

## `x-telo-context-withheld: "<reason>"`

This annotation goes on a binding, or on a member beneath one. It says the node
is **named** at the site and holds **no value** there. Every expression reading
it is refused, a null test, `has()` and an accessor chain included. A withheld
binding is `CEL_UNKNOWN_IDENTIFIER` and a withheld member is
`CEL_UNKNOWN_FIELD`. The message carries the reason:

```
'request' is not available here: <reason>
```

The mark travels through `x-telo-context-from-referrer` like any other typing:
the referrer's node replaces the annotated node's keywords, mark included, and
on through a chain of referrers. Then the message names the resource whose
scope withholds it, `the inline <Kind>` where the author gave it no name:

```
'request' is not available here — the inline Ui.SplitView withholds it: <reason>
```

A binding typed from its referrers is judged once per distinct typing, so one
kind is fully typed where one referrer places it and refused where another
withholds the node. A pane reads `request` in a page's children, where the page
types it, and is refused inside a composite, whose regions withhold it:

```yaml
# a composite: what its regions hold is resolved once, with no request
content:
  $ref: "telo://Self/Node"
  x-telo-context:
    type: object
    properties:
      request: { $ref: "#/$defs/NoRequest", x-telo-context-eval: runtime }
$defs:
  NoRequest:
    x-telo-context-withheld: >-
      a composite is resolved once, at its creation, with no request.
```

A binding naming a node by `$ref` is read as that node, its own keys over it,
so a reason shared by several regions is written once, in a `$defs` entry or
in a named shape the bindings point at.

**Beside `x-telo-context-from-referrer`.** Written on the same node, the mark is
the node's own reading: the node is typed where a referrer's scope holds the
path, and withheld where a referrer's scope lacks it or nothing references the
resource. `x-telo-context-partial` may stand beside the two. Where a referrer
lacks the path, the message names that referrer:

```yaml
# a destination: `row` is the row of the listing pressing it, and nothing elsewhere
schema:
  type: object
  x-telo-context:
    type: object
    properties:
      row:
        x-telo-context-from-referrer: row
        x-telo-context-withheld: a destination reads only the roots bound where it is written.
  properties:
    href: { type: string, x-telo-eval: runtime }
```

```
'row' is not available here — App.Page/home withholds it: a destination reads only the roots bound where it is written.
```

A resource referenced from a listing that binds `row` and a page that does not
is refused once, naming the page. Put `x-telo-context-from-referrer` on the
binding itself; the shared reason may still sit in a `$defs` entry the binding
names by `$ref`.

**Beside `x-telo-context-ref-from`.** That annotation types a node from what a
reference on the object holding the region names. Its value is a path read
from that object: data segments up to a reference slot, then on past each slot
into the declaration the slot names, ending at the field that types the node.
It may also be a list of paths, read as ordered alternatives. The kind's schema
decides which segments are slots.

A path **names nothing** when a segment before the last slot it crosses holds
nothing. It **names something** when every segment through that slot holds a
value, whether or not the field it ends on is there. A crossing that cannot be
followed counts as naming something and leaves the node open: a computed value,
a declaration outside the analysis, or a library's kind-only input.

The first alternative that names something types the node, and the later ones
are not read. Where it names something, the mark is dropped:

- the node is typed from that field: the last declaration's own field, then
  its kind's declaration, then, for a one-segment field, the contract the
  instance's value slot implies;
- where the field holds nothing after those fallbacks, the node keeps the JSON
  Schema keywords it declares itself, or is open when it declares none;
- where the field holds something no type can be read from, the node is open.

Where no alternative names anything, the node is withheld:

```yaml
# a lookup: `sheet` is the record of the sheet it names, and nothing where it names none
url:
  type: string
  x-telo-eval: runtime
  x-telo-context:
    type: object
    properties:
      sheet:
        x-telo-context-ref-from: sheet/model
        x-telo-context-withheld: the lookup names no sheet in `sheet`.
```

```
'sheet' is not available here: the lookup names no sheet in `sheet`.
```

A node typed by a list carries the keywords of its own reading. For example,
an answer that is closed and empty where the reached write declares none:

```yaml
result:
  x-telo-context-ref-from: [onSubmit/write/answer, record/view/feed/table/model]
  type: object
  properties: {}
  additionalProperties: false
```

The segments up to and including the first slot are judged against the schema
of the object holding the region, in any of its branches. A path that names a
segment that schema does not declare, or crosses no slot, is
`CONTEXT_REF_FROM_INVALID`, reported at the kind. The segments past the first
slot are not judged. A value that is not a path or a non-empty list of paths,
or that has an empty segment (`a//b`), is `SCHEMA_VIOLATION`.

**At the schema root, on an abstract.** An `x-telo-context` written at a
kind's schema root, as above, is in force at every CEL site of the resource: it
names what each site may read and marks no field as evaluated, which stays
`x-telo-eval`'s. Declared once on a `Telo.Abstract`, it is inherited by every
child extending it without `base:`; a child declaring a root context of its own
adds to it, a binding of the same name replacing the parent's. A `base:`
child inherits what the context says of undeclared roots (above) and none of its
named bindings, which it declares again where its fields read them.

Write the binding withheld rather than leaving it out, or typing it closed and
empty: a name nothing declares is reported as unknown, with no reason, and a
pane typed from its referrers would fall back to its own keywords.

The editor offers no withheld name, and hovering one shows the reason.

**Misuse.** The annotation is `CONTEXT_WITHHELD_INVALID`, reported at the
kind, when it is:

- written outside a binding's subtree, other than on the `additionalProperties`
  of an `x-telo-context` or in a `$defs` entry one of them may name;
- written beside anything but `x-telo-context-eval`,
  `x-telo-context-from-referrer`, `x-telo-context-partial`, `title` and
  `description`, which rules out a type keyword or another typing annotation.
  Beside `x-telo-context-ref-from`, the keywords of the node's own reading are
  allowed too;
- written beside both `x-telo-context-from-referrer` and
  `x-telo-context-ref-from`.

A value that is not a non-empty string is `SCHEMA_VIOLATION`.

## Runtime

The kernel types nothing by these annotations, and what the transport puts into a
binding is the controller's to supply. The static typing is what keeps a manifest
from reading a member that may be null. When it creates a resource, the kernel
reads only which roots a `!path` or a delegated expression may start at: under
`"*"` that is any root but the kernel's own, and under a barrier only the ones the
region declares.

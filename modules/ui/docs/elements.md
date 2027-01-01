# Elements

An element is anything that can stand in a node tree. `Ui.Element` is the
abstract `Telo.Component` every one extends: the [nodes](nodes.md) of this
module, every [composite](composite.md), every [pane](pane.md), and a kind of
your own. A slot holding a node is a slot holding an element, so an element of
any module stands wherever a built-in one does — a page's children, a tab, a
list's cell, a listing's record, a form's answer.

```yaml
children:
  - { kind: Ui.Text, text: Projects, style: heading }
  - { kind: Charts.Sparkline, values: !cel "data.weekly" }
  - !ref recentActivity
```

A slot of your own kind takes one with `$ref: "telo://Ui/Node"`.

An element is a part of what is shown: whatever places it calls it, and it is
never a step, a boot target or a request handler (`REFERENCE_KIND_MISMATCH`).

## Placing an element: `Ui.Placement`

The [nodes](nodes.md) take `style`, `when`, `visible` and `fill` themselves.
Any other element takes none of them and is wrapped where it needs one:

```yaml
- kind: Ui.Placement
  style: muted
  visible: !cel "data.signedIn"
  element: { kind: Ui.Listing, source: !ref todos }
```

| Key | |
| --- | --- |
| `element` | required: the element placed, a `!ref` or an inline declaration |
| `style` | joins the style of the node the element answers |
| `when` | whether the element is placed at all; it is not called for a request `when` is false for, and one whose `when` is never true is not called at all |
| `visible` | a [condition](conditions.md) over the roots in scope; a node with a condition of its own is wrapped, so both must hold |
| `fill` | [fills the room](nodes.md#filling-the-room), as on the node itself |

## The roots it reads

An element reads every root bound where it is placed: the page's `query` and
`params`, a query's `data`, a list's `row`, the `request` of a tree delivered
per request. Nothing is declared for it — `Ui.Element` says once, for every
kind extending it, that each name read is the placing one's
([`x-telo-context-from-referrer: "*"`](https://telo.run/docs/extend/referrer-typed-bindings)):

- Each placement is judged on its own. `row.nmae` is `CEL_UNKNOWN_FIELD` where
  the placement's rows have no such property, and a finding that only some
  placements cause names them.
- A name no placement binds, a misspelled one included, is
  `CEL_UNKNOWN_IDENTIFIER`, and so is any free name but `request` in a resource
  nothing places. A library therefore exports a **kind** where it wants a
  parameterised element, not an instance.
- `request` may be null in an element or a navigation entry nothing places — an
  instance a library exports, the body of a template — so a read of it there is
  guarded (`CEL_NULLABLE_ACCESS` otherwise): `request != null && 'x-role' in
  request.headers`. It holds the request the element is drawn for, and null where
  the tree is resolved once. Placed, the same field is typed by the placement and
  needs no guard.
- `variables`, `secrets`, `needs`, `resources` and `self` never travel: an element reads
  its own module's.
- A tree drawn over roots of its own, such as a form's answer, reads those alone,
  and a name from outside is refused with that reason.
- A [composite](composite.md) withholds `request`: it is not available in one.

## What an element implements

| Abstract | Called with | Answers | Resolved |
| --- | --- | --- | --- |
| `Ui.Element` | `request?`, `roots?` | `node?`, `assets?`, `delivery?`, `reason?` | as its answer says |
| [`Ui.Composite`](composite.md) | `request?`, `roots?` | `node?`, `assets`, `delivery?`, `reason?` | as its answer says; `static` when left out |
| [`Ui.Pane`](pane.md) | `request?`, `roots?` | `node?`, `assets?`, `delivery?`, `reason?` | as its answer says |

A kind built from other resources writes `invoke:`; one with a controller
implements `invoke()`. That is the whole contract:

```yaml
kind: Telo.Definition
metadata: { name: Card }
extends: Ui.Element
schema:
  type: object
  additionalProperties: false
  required: [title, children]
  properties:
    title: { type: string }
    children: { type: array, items: { $ref: "telo://Ui/Node" } }
resources:
  - kind: Ui.Stack
    metadata: { name: root }
    children:
      - { kind: Ui.Text, text: !cel "self.title", style: heading }
      - { kind: Ui.Box, children: !cel "self.children" }
invoke: !ref root
```

A page of an application then gives it any elements, and what they read of the
request is the page author's choice: the card follows it.

```yaml
- kind: Team.Card
  title: Rota
  children:
    - { kind: Ui.Text, text: Monday }
    - { kind: Ui.Text, text: Edit the rota, when: !cel "'x-role' in request.headers" }
```

One reading the request in its own body guards it, since nothing places what
stands there:

```yaml
kind: Telo.Definition
metadata: { name: Greeting }
extends: Ui.Element
schema: { type: object, additionalProperties: false }
resources:
  - kind: Ui.Text
    metadata: { name: root }
    text: !cel "request != null && 'x-name' in request.headers ? 'Hello ' + request.headers['x-name'] : 'Hello'"
invoke: !ref root
```

- `request` is `{ headers, ip?, lang? }`, the request the element is drawn for.
- `roots` maps each root bound where it is placed to its JSON Schema, so an
  element can show a value as its model says.
- `node` is the `Ui.SpecNode` drawn in its place. Absent, there is nothing to
  show and the element is left out, as one whose `when` is false is.
- `assets` are the files a browser must load for it: `{ digest, name, file,
  mediaType }` each. Every answer lists every file any node the element can
  answer names, whatever the request, an answer with no `node` included.
- `delivery` says whether the answer may differ on another delivery, and `reason`
  why one cannot be drawn yet.

An element is given the members its contract declares and no other, and only
draws: calling it one more time has no effect beyond its answer. A call that
fails while the holder is prepared fails the holder, at start.

### When it is called: `delivery`

Every element is called once while its holder is prepared, with no `request` and
before any target has started, and the files of that answer are the ones served:
a file named later that it did not list is refused (`ERR_OUTPUT_INVALID`),
naming it. What else the holder does is said by that answer:

| `delivery` | The answer | In a page or a layout region | In a tree resolved once |
| --- | --- | --- | --- |
| `static` | is the same on every delivery | kept, and the element is never called again | drawn |
| `dynamic`, or absent | is what is drawn now, and may differ on the next delivery | called again for each request | drawn |
| `deferred` | is its files alone: it cannot be drawn yet, for the `reason` given | called again for each request | `ERR_UI_DELIVERY_DEFERRED` at start, naming the element, its holder and the reason |

- An element is called again whether or not its contract takes a `request`. A
  page varies by every request header (`Vary: *`) only when it holds one called
  again whose contract does.
- `deferred` in answer to a call made for a request is an `error` node in its
  place, logged as `ERR_UI_DELIVERY_DEFERRED` with the reason.

A template is invisible: an element placed through one behaves as it does placed
directly. The elements of `ui` tell apart what an expression reads:

- `variables`, `secrets`, `ports`, `module` and `self` never change. An element
  whose every expression, and those of what it holds, reads these alone is
  `static`, and one of these expressions failing is an error at start.
- Anything else may change: the `request`, what a resource reports in its
  `status`, `clock.now`, a module function. An element reading any of it is
  `dynamic`, computed again for each request, and `deferred` when such an
  expression fails on the first call, as a status not reported yet does.

A template says nothing of it. Write no `inputs:`; `inputs.request` is absent on
the first call, and a template reading it is refused at start, naming it.

A controller answers `static` when its answer is the same for everyone, so that
it is called once. One that can draw something with no request answers that, so
that its element also stands in a composite, and `deferred` with a `reason` only
where there is nothing to draw yet.

### The fast path: `prepareElement`

A controller may also implement `prepareElement(placement)`, called once per
placement in place of every call of `invoke`. `invoke` alone is always enough;
`prepareElement` avoids a call per request, and lets a page vary by the headers
the element reads rather than by all of them.

`placement` is `{ roots, where }`, and the answer is:

| Member | |
| --- | --- |
| `deliver({ request }, context?)` | the node for one delivery, or nothing. `request` is `null` in a tree resolved once, where one that cannot be drawn yet throws `ERR_UI_DELIVERY_DEFERRED`. The holder checks the node and marks what [fills](nodes.md#filling-the-room). |
| `perRequest` | whether the node may differ on another delivery. One that does not is delivered once and stands for every request. |
| `headerReads` | the request headers the node is built from, a set of lower-case names, or `*` for any: what the document varies by |
| `assets` | every file any node it delivers can name |
| `title` | what the model calls the one value it draws, where it draws one: the header of a list column holding it |

An element holding others prepares its own slot with `prepareElements`:

```ts
import { prepareElements, type ElementPlacement, type PreparedElement } from "@telorun/ui";

async prepareElement({ roots, where }: ElementPlacement): Promise<PreparedElement> {
  const children = await prepareElements(this.resource.children, { at: "/children", roots, where: `${where}.children` }, this.ctx);
  return {
    perRequest: children.perRequest,
    headerReads: children.headerReads,
    assets: children.assets,
    deliver: async (bindings, context) => ({ type: "stack", press: null, children: await children.deliver(bindings, context) }),
  };
}
```

`prepareElements(value, slot, ctx)` takes what the slot holds, a list or one
element, and `{ at, roots, where }`: the slot's JSON Pointer in the resource's
own declaration, the roots bound there with their schemas — the ones the holder
was given, and any it binds itself — and a name for what is logged and refused.
Call it from `init()` on, never from `create()`. An element is asked for its
`prepareElement` where it has one and called through `invoke` elsewhere, so a
holder never asks what kind it holds. The `invoke` of such a holder delivers the
same children, and answers `delivery: static` where `perRequest` is false; with
no request, `deliver` throws `ERR_UI_DELIVERY_DEFERRED` where one of them cannot
be drawn yet, which is its cue to answer `deferred` with that error's `reason`.
Every delivered node is judged once per request against `Ui.SpecNode`: one that is not valid is replaced,
itself and not its holder, by an
[`error` node](nodes.md#what-a-renderer-receives).

# Panes

A pane is a piece of chrome: a navigation bar, a navigation column, an account
menu, a footer of links. `Ui.Pane` is the abstract [`Ui.Element`](elements.md)
every pane kind extends, and it is placed as any element is:

```yaml
children:
  - { kind: Ui.Text, text: Welcome back, style: title }
  - kind: Ui.Navbar
    title: Acme
    navigation:
      items:
        - { kind: Ui.NavigationPage, page: !ref home }
        - { kind: Ui.NavigationPage, page: !ref reports, when: !cel "'x-role' in request.headers" }
```

Wrapped in a [`Ui.Placement`](elements.md#placing-an-element-uiplacement) it
takes `when` — whether the pane is placed at all, a pane switched off never
being called — and a `visible` [condition](conditions.md) around what it
answers.

`ui`'s own panes are [`Ui.Navbar` and `Ui.NavigationColumn`](navigation.md#navigation-panes),
both navigation panes. A pane kind of another module is placed the same way,
with no change to `ui`.

## The contract

`Ui.Pane` adds nothing to [`Ui.Element`](elements.md#what-an-element-implements):
it names a piece of chrome, so a library says what a kind is for. A pane is
called with `{ request?, roots? }` and answers
`{ node?, assets?, delivery?, reason? }`:
the [`Ui.SpecNode`](nodes.md#what-a-renderer-receives) drawn in its place, or
nothing, in which case the pane is left out as a node switched off is, the
[files](#assets) it can name, and
[whether the answer may differ on another delivery](elements.md#when-it-is-called-delivery).
On the wire a pane is replaced by its node.

The node is checked against `Ui.SpecNode` by the contract on every answer, so
an answer that is not a node is refused there (`ERR_OUTPUT_INVALID`). Its
`fill` decided is the pane's: `ui`'s panes, like its composites, mark every
node of what they answer.

## Where a pane is resolved

**A pane is resolved where the tree that places it is resolved** — the rule
`when` already follows:

- In a page's children, or a region of a [page layout](page-layout.md), the
  tree is delivered per request: the pane is called for each with
  `{ request }`, after the tree's `when`s, and only when it is delivered. It is
  also called once before that, with no `request`, while its holder is
  prepared: the files of that answer are the ones served, and one answering
  `delivery: static` is not called again. A failure there fails the holder, at
  start.
- Inside a composite — a [`Ui.SplitView`](split-view.md)'s aside, a
  [`Ui.View`](view.md) — the tree is resolved once, when
  the composite is created: the pane is called once, with no `request`, and its
  answer stands for every request, however many pages place the composite. One
  that cannot be drawn yet fails the composite there (`ERR_UI_DELIVERY_DEFERRED`).

A page placing a pane that is called for each request varies by every request
header (`Vary: *`), since the pane is handed the whole of it. One implementing
[`prepareElement`](elements.md#the-fast-path-prepareelement), as `ui`'s own do,
says which headers it reads, and the page varies by those alone.

## `request` is typed from where the pane is placed

A pane kind declares no root to read `request`: like every root, it is the
placing one's ([the roots an element reads](elements.md#the-roots-it-reads)). A
field a request may compute is marked `x-telo-eval: runtime`, as any field
evaluated per call is.

- Placed in a page's children or a layout region, `request` is the place's —
  present — and reads need no guard.
- Placed inside a composite, `request` is withheld: every read of it, guarded or
  not, is `CEL_UNKNOWN_IDENTIFIER`, naming the composite and the reason —
  `'request' is not available here — the inline Ui.SplitView withholds it: a
  composite is resolved once, at its creation, with no request.` Place the pane
  in a page's children or a layout region, where it is resolved per request, or
  drop the read.
- Placed by nothing — an instance a library exports, the body of a templated
  kind — `ui`'s own elements, panes and navigation entries still take
  `request`, nullable, so a read of it is guarded (`CEL_NULLABLE_ACCESS`
  otherwise). A field of your own that must do the same declares it:

```yaml
x-telo-context:
  type: object
  properties:
    request:
      x-telo-context-eval: runtime
      x-telo-context-from-referrer: request
      type: [object, "null"]
      properties:
        headers: { type: object, additionalProperties: { type: string } }
        ip: { type: string }
        lang: { type: string }
```

Every composite kind, of any module, refuses `request` by extending
`Ui.Composite`. One with `base:` refuses it as any root no placement binds, and
says why once its own schema withholds it with
`telo://Ui/Node#/$defs/CompositeRequest`.

## `assets`

The files a pane's node can name — a glyph of an entry, an icon button's file —
travel in its answer, as every [element](elements.md#what-an-element-implements)'s
do: a list in `Ui.Composite`'s `assets` item shape (`{ digest, name, file,
mediaType }`), absent when it names none. Every answer lists every file any node
the pane can answer names, whatever the request and even where it draws nothing.
An application therefore serves each file from boot, before any request has
drawn it, and an answer for a request naming another file is
`ERR_OUTPUT_INVALID`, naming it. A node addresses a file by `{ digest, name }`,
as every file a node names.

A page and a [page layout](page-layout.md) publish, as their `assets` reading,
the files of everything they place.

## A pane of another module

A pane with no code is a template: `invoke:` names the element of its body that
is drawn.

```yaml
kind: Telo.Definition
metadata: { name: Desk }
extends: Ui.Pane
schema:
  type: object
  required: [person]
  properties: { person: { type: string } }
resources:
  - kind: Ui.Stack
    metadata: { name: root }
    children:
      - { kind: Ui.Text, text: !cel "self.person" }
      - kind: Ui.Link
        text: Keys
        to: { kind: Ui.Navigate, href: /keys }
        button: { kind: Ui.IconButton, icon: { kind: Ui.FileIcon, file: !module-path ./keys.svg } }
        when: !cel "request != null && 'x-role' in request.headers"
invoke: !ref root
```

It is invoked for each request, so the page placing it varies by every header.
`keys.svg` is served from boot, though only staff are drawn the link: a hidden
element's file is in every answer too.

With a controller, a pane kind is a `Telo.Definition` extending `Ui.Pane`, or
[`Ui.NavigationPane`](navigation.md#navigation-panes) for one drawing a
navigation tree, whose controller answers the contract above, and may implement
[`prepareElement`](elements.md#the-fast-path-prepareelement) to be called once
instead of for each request. `@telorun/ui` exports what `ui`'s own panes
are built with — `preparedNavigation` / `navigationFor`, `prepareElements` for
the elements it holds, `iconAsset` for a glyph's file, and the `ElementInputs` /
`ElementAnswer` types — see
[for a renderer's controller](composite.md#for-a-renderers-controller-telorunui).

```yaml
kind: Telo.Definition
metadata: { name: Links }
extends: Ui.NavigationPane
controllers: [pkg:telo/local/js?path=./nodejs/help.mjs&local_path=./nodejs/src/index.ts#LinksController]
schema:
  type: object
  properties:
    heading: { $ref: "telo://manifest#/$defs/Text", x-telo-text-values: {} }
```

Extended in merge form, as here, it inherits `navigation` and the `request` its
entries read. The navigation rules are the entries' own.

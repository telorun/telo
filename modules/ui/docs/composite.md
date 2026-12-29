# Ui.Composite

A piece of interface with its own configuration.
An abstract [`Ui.Element`](elements.md): `Ui.View`, `Ui.Listing`, `Ui.Form`,
`Ui.Filters`, `Ui.Chat`, `Ui.SplitView`, `Ui.Chart` and `Ui.Component`
extend it, and so can a kind of your own.

A composite is placed as any element is, inline or by `!ref`, and wrapped in a
[`Ui.Placement`](elements.md#placing-an-element-uiplacement) where it needs a
`style`, `when`, `visible` or `fill`. It reads no `request`, and is resolved once
unless its answer says `dynamic`. `ui`'s own composites resolve what they hold
once, when they are created. The values the browser reads — `data`, `row`,
`params`, whatever is bound where it is placed — are read there as in any
element. A kind with a controller implements `invoke()`; one built from other
resources writes `invoke:`.

It is called with `{ request?, roots? }`, as any element is, `roots` being the
JSON Schema of each root bound where it is placed, and answers:

| Field | |
| --- | --- |
| `node` | the `Ui.SpecNode` to draw. Optional: a composite with nothing to show answers none, and whoever placed it leaves it out, exactly like a node whose `when` is false. |
| `assets` | the files a browser must load for it: `{ digest, name, mediaType, file }` each, where `digest` is the hex SHA-256 the file is addressed by, `name` its path below that, and `file` its absolute path on the host. A file that is no file of the host has its bytes in `body` instead. |
| `delivery` | [whether the answer may differ on another delivery](elements.md#when-it-is-called-delivery): `static`, the same on every one, when left out. A kind declaring an `outputType` of its own that omits it counts as `dynamic`. |
| `reason` | why a `deferred` answer cannot be drawn yet |

A placed composite reading `request`, itself or through what it holds, is
`CEL_UNKNOWN_IDENTIFIER`, naming the reason: a piece drawn per request is a
[pane](pane.md).

## A composite with no controller

A templated kind invokes a view, so a library ships a ready section with no
code:

```yaml
kind: Telo.Definition
metadata: { name: Banner }
extends: Ui.Composite
schema:
  type: object
  required: [heading]
  properties:
    heading: { type: string }
resources:
  - kind: Ui.View
    metadata: { name: view }
    content:
      kind: Ui.Stack
      children:
        - { kind: Ui.Text, text: !cel "self.heading", style: heading }
invoke: !ref view
```

An application then writes `{ kind: Banners.Banner, heading: Hello }` among its nodes.

A kind that is one element preset extends that element and writes its nodes in
[`base:`](https://telo.run/docs/extend/kind-inheritance#base--the-super-mapping),
each made anew for every use of the kind:

```yaml
kind: Telo.Definition
metadata: { name: Notice }
extends: Ui.View
schema:
  type: object
  required: [message]
  properties: { message: { type: string } }
base:
  content:
    kind: Ui.Box
    children: [{ kind: Ui.Text, text: !cel "self.message" }]
```

## For a renderer's controller: `@telorun/ui`

A module that imports this one can import its code entry, `@telorun/ui`, from
its own controller. Among what it exports:

| Export | |
| --- | --- |
| `SpecTranslator` | `new SpecTranslator({ root, resolve }, translate)` over the registered `Ui.SpecNode` schema and a lookup of the shapes it names: `.node(node)` returns a provided node with every text record replaced by what `translate(record)` returns — found by following the schema, a `{ text, values }` text flattened to the translation with `values` beside it, a keyed text left as it is. See [Texts and translation](texts.md#what-a-renderer-receives). |
| `KeyedText` (type) | A keyed text as a provided node carries it, `{ set, key }`: `set` the canonical kind of a keyed translation set (`Ui.Translations` for `ui`'s own texts), `key` one of its keys. |
| `entryAssets(entry)` | Turns a built browser entry — what `ctx.resolveBrowserEntry` / `ctx.resolveControllerBrowserEntry` return — into `{ module, assets }`: the entry file and every file built beside it as `assets`, and the entry's own address as `module`. |
| `AssetFile` (type) | One file of `assets`: `{ digest, name, mediaType, file?, body? }`, as in the table above. |
| `ChartReader.read(value, at, ctx, owner)` / `ChartPart`, `ChartAnswer` (types) | A chart or a mark held by a slot that only reads it (`use: schema`), as a [`chart` node](nodes.md#chart) carries it: `part`, and in `assets` the files of the drawing functions and the outlines it names. `at` is the JSON Pointer of the slot, `owner` the resource a refusal names. |
| `AssetRef` (type) | An address, `{ digest, name }`. |
| `isPage(instance)` / `PageInstance` (type) | Recognises a [`Ui.Page`](page.md) a router holds: `invoke({ request, defaults? }, context?)` — `defaults` the application's `Ui.Defaults`, read for the width the page declares none of — answers the page for one request, `snapshot()` its `{ path, title, query, assets }` and `headerReads()` the request headers its expressions read — `*` when it places an element called through `invoke` for each request, whose contract takes one. |
| `isPageLayout(instance)` / `PageLayoutInstance`, `AssetsReading` (types) | Recognises a [`Ui.PageLayout`](page-layout.md): `invoke({ request, defaults? }, context?)` answers `{ width, header, aside?, footer }` for one request, `snapshot()` its `{ assets }`. |
| `isPane(instance)` / `PaneInstance` (type) | A [pane](pane.md), which is called and answers as any element is. |
| `prepareElements(value, slot, ctx)` / `PreparedElements` (type) | Prepares the elements a slot holds — a renderer's own nodes, a pane's sides, what a kind of yours lays out — once, whatever kinds they are: `slot` is `{ at, roots, where }`, and the answer's `deliver({ request }, context?)` gives the nodes for one delivery, `.assets` / `.headerReads` / `.perRequest` what they need and read. See [the fast path](elements.md#the-fast-path-prepareelement). |
| `ElementInstance`, `ElementInputs`, `ElementRequest`, `ElementAnswer`, `Delivery`, `ElementPlacement`, `PreparedElement` (types) | What an element's controller implements: `invoke({ request?, roots? }, context?)` answering `{ node?, assets?, delivery?, reason? }`, and optionally `prepareElement`. |
| `headerReads(...values)` / `unionReads(...reads)` | The request headers the expressions held in a value read — lower-case names, or `*` when any may be read. |
| `preparedNavigation(navigation, ctx, owner)` / `navigationFor(prepared, request, ctx, owner, context?)` | A [navigation](navigation.md) tree as a navigation pane draws it: prepared once, from `init()` — every entry prepared, each page entry read off its declaration, the navigation rules' runtime twins raised, each glyph's file in `assets` — and the `{ items }` one request is delivered, after each `when` is evaluated over the request and each menu drawn. |
| `prepareEntries(value, slot, ctx)` / `PreparedEntries` (type) | Prepares the [navigation entries](navigation.md#an-entry-of-another-module) a slot holds, whatever kinds they are: `slot` is `{ at, where }`, and the answer's `deliver({ request }, context?)` gives the keyed entries for one delivery. |
| `EntryInstance`, `EntryPlacement`, `PreparedEntry`, `EntryAnswer` (types) | What a navigation entry's controller implements: `invoke`, and optionally `prepareEntry`. |
| `asideFrame(aside, ctx, owner, at)` / `AsideSpec` (type) | The one filling of a [`Ui.Aside`](split-view.md#the-aside): every member but what it holds — its side, width, frame and compact surface left `null` for the application's defaults, its toggle filled — and the toggle glyph's file. |
| `resolvedSize` / `resolvedMember` / `resolvedPageWidth` / `resolvedDocument` / `fallbackSurface` / `ApplicationDefaults` (type) | The one reader of the application's [defaults](defaults.md): the control-step chain, every other member's chain, the page width, a whole page or layout document with every `null` a controller left filled, and the dialog a cold-loaded opened page falls back on. |
| `iconAsset(icon, owner, where)` | An icon's file as a node addresses it, `{ ref, asset }`: `ref` the `{ digest, name }` a node carries, `asset` the file to serve, refused when a browser could not draw it as a glyph. |
| `errorNode(code, message)` | The `error` node standing where one could not be produced. |

What `entryAssets` decides:

- **`digest`** — one for the whole entry: the hex SHA-256 of the entry's own
  build digest. Every file of the entry sits under it.
- **`name`** — each file's path below the deepest directory that holds all of
  them, with `/` separators, so an entry still reaches its chunks by the
  relative paths it was built with.
- **`mediaType`** — from the extension: `.js` and `.mjs` are `text/javascript`,
  `.css` is `text/css`, `.map` is `application/json`, anything else
  `application/octet-stream`.

A placed component's files are addressed by this function, so a renderer that
passes its own entries through it serves both under one scheme:

```ts
import { entryAssets } from "@telorun/ui";

const entry = await ctx.resolveControllerBrowserEntry("@acme/renderer");
const { module, assets } = entryAssets(entry);
```

The function reads no file. `file` is where the bytes are on this host; whoever
serves them reads them.

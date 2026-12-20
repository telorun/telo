# Ui.Composite

A piece of interface with its own configuration.
An abstract `Telo.Component`: `Ui.View`, `Ui.Listing`, `Ui.Form`, `Ui.Filters`,
`Ui.Chat`, `Ui.SplitView`, `Ui.TimeSeriesChart` and `Ui.Component` extend it, and
so can a kind of your own.

A component is a part of what is shown: whatever places it calls it, and it is
never a step, a boot target or a request handler (`telo check` reports
`REFERENCE_KIND_MISMATCH`). A composite is called once, when whatever places it
is created, with no arguments, so its fields are evaluated once, when it is
created itself. A kind with a controller implements `invoke()`; one built from
other resources writes `invoke:`.

A composite answers:

| Field | |
| --- | --- |
| `node` | the `Ui.SpecNode` to draw. Optional: a composite with nothing to show answers none, and whoever placed it leaves it out, exactly like a node whose `when` is false. |
| `assets` | the files a browser must load for it: `{ digest, name, file, mediaType }` each, where `digest` is the hex SHA-256 the file is addressed by, `name` its path below that, and `file` its absolute path on the host. |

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
      type: stack
      children:
        - { type: text, text: !cel "self.heading", style: heading }
invoke: !ref view
```

An application then places `{ type: composite, ref: { kind: Banners.Banner, heading: Hello } }`.

## For a renderer's controller: `@telorun/ui`

A module that imports this one can import its code entry, `@telorun/ui`, from
its own controller. Among what it exports:

| Export | |
| --- | --- |
| `SpecTranslator` | `new SpecTranslator({ root, resolve }, translate)` over the registered `Ui.SpecNode` schema and a lookup of the shapes it names: `.node(node)` returns a provided node with every text record replaced by what `translate(record)` returns — found by following the schema, a `{ text, values }` text flattened to the translation with `values` beside it, a keyed text left as it is. See [Texts and translation](texts.md#what-a-renderer-receives). |
| `KeyedText` (type) | A keyed text as a provided node carries it, `{ set, key }`: `set` the canonical kind of a keyed translation set (`Ui.Translations` for `ui`'s own texts), `key` one of its keys. |
| `entryAssets(entry)` | Turns a built browser entry — what `ctx.resolveBrowserEntry` / `ctx.resolveControllerBrowserEntry` return — into `{ module, assets }`: the entry file and every file built beside it as `assets`, and the entry's own address as `module`. |
| `AssetFile` (type) | One file of `assets`: `{ digest, name, file, mediaType }`, as in the table above. |
| `AssetRef` (type) | An address, `{ digest, name }`. |
| `isPage(instance)` / `PageInstance` (type) | Recognises a [`Ui.Page`](page.md) an application lists: `invoke({ request, defaults? }, context?)` — `defaults` the application's `Ui.Defaults`, read for the width the page declares none of — answers the page for one request, `snapshot()` its `{ path, title, query, assets }` and `headerReads()` the request headers its expressions read — `*` when it places a pane. |
| `isPageLayout(instance)` / `PageLayoutInstance` (type) | Recognises a [`Ui.PageLayout`](page-layout.md): `invoke({ request, defaults? }, context?)` answers `{ width, header, aside?, footer }` for one request, `snapshot()` its `{ assets }`. |
| `isPane(instance)` / `PaneInstance`, `PaneInputs`, `PaneAnswer`, `AssetsReading` (types) / `paneAssets(pane)` | The [pane](pane.md) contract: `invoke({ request? }, context?)` answers `{ node? }`, `snapshot()` publishes `{ assets? }`, and `paneAssets` reads it. |
| `RequestNodes` | `await RequestNodes.prepare(nodes, roots, ctx, where)` prepares nodes delivered per request — a renderer's own nodes, a pane's sides — as a page prepares its children: every composite resolved and judged once; `await .deliver(request, context?)` evaluates them for one request, invokes every pane delivered with it (with nothing when `request` is `null`), and produces them; `.assets` / `.headerReads` say what they need and read. |
| `headerReads(...values)` / `unionReads(...reads)` | The request headers the expressions held in a value read — lower-case names, or `*` when any may be read. |
| `preparedNavigation(navigation, ctx, owner)` / `deliveredNavigation(evaluated)` | A [navigation](navigation.md) tree as a navigation pane draws it: prepared once — every default filled, each page entry read off its declaration, the navigation rules' runtime twins raised, each glyph's file in `assets` — and the entries one request is delivered, after its `when`s are evaluated over the request. |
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

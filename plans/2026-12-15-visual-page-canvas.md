---
status: draft
priority: medium
depends-on: [2026-12-25-ui-nodes-as-kinds.md]
packages:
  [
    kernel,
    sdk,
    analyzer,
    cli,
    packages/resource-factory,
    packages/module-build,
    packages/canvas-host,
    packages/canvas-protocol,
    packages/editor-protocol,
    packages/language-server,
    modules/ui,
    modules/ui-react,
    apps/hub,
  ]
refinement: not-started
---

# Visual page canvas

## Problem

Studio cannot show a `ui` page, let alone edit one visually. A `Ui.Page` is a box on the module canvas and a form whose Children list nests one form per node, each node a kind. Most of what the page shows is not written on it:

- **Derived content.** A listing's columns are derived from its collection's model by `ui`'s controllers, and a form's controls come from its field kinds, some from other modules.
- **The look.** The theme, header, navigation and presentation defaults belong to the `UiReact.App` that lists the page.

Today the author sees none of this until they run the app and open it in a browser tab. In Edit only mode they cannot see it at all.

Editing is no better: moving a node means reordering items of a nested list, and adding one means choosing a kind in a form.

Example: a Todos page holds a heading and a `Ui.Listing` over a todo collection. Studio shows "Children: 2 items" and the listing's fields. The table's Task / Done / Due columns, the theme and the navigation never appear in the editor.

## Constraints

None.

## Surface

**Added**

- `canvas` — a key on `Telo.Definition`, `{ entry, export, shows? }`: the browser export that draws resources in an editor's detail panel, and the kinds it draws, by default the declaring kind.
- `telo_canvas-1` — the ABI family a canvas export is written against.
- `@telorun/sdk/canvas` — an SDK entry holding the types of a canvas export: `CanvasExport`, `Canvas`, `CanvasView`, `CanvasSubject`, `CanvasDrawing`, `CanvasOption`, `DrawnArea`, `SourceLocation`.
- `@telorun/ui-react-canvas` — a `ui-react` browser entry exporting `canvas`.
- `nodes` — a member of the `_telo/ui/page/locations` and `_telo/ui/layout/locations` answers: one `{ pointer, source: { module, name, pointer } }` per delivered node.
- `<bundle>.kinds.json` — a file beside each controller bundle in the `controller` layer. For each kind fragment it records the entry file and the host built-ins its static import graph reaches.
- `@telorun/resource-factory` — the kernel's resource creation pipeline, as a browser-safe package.
- `@telorun/module-build` — the controller-bundle and browser-entry build definition, as a browser-safe package.
- `@telorun/canvas-host` — the generic host a canvas frame runs, shipped with each telo release beside its language engine.
- `@telorun/canvas-protocol` — the messages between an editor and a canvas frame, with a vector set. Read by editors, never by canvas authors.
- `telo/canvasClosure` — an engine-served request: everything a canvas frame needs for one subject (declarations, creation order, bundles, browser entries, files).
- `telo/insertChoices` — an engine-served request: what may be dropped at a pointer of a resource.
- `telo/acceptedValues` — an engine-served request: which candidate values a drag may write at a field.
- `<version>/layers/sha256-<blob hex>` — an object in the hub's static cache, beside that version's `telo.yaml`: one published layer, byte for byte.
- `MODULE_LAYERS_MAX_BYTES` — an optional hub setting: the unpacked bytes of layers stored per version, 64 MiB by default and at most; `0` stores none.
- `telo module layers <ref>` — lists an artifact's layers; with `--browser --out <dir> --max-bytes <n>` writes the verified ones a browser can use.
- `layerCacheKey` — an analyzer export: a layer's key in the cache.
- `canvases` — a view-model member: each canvas subject of the module and the shown resources it reaches.
- `answerSampleRequest` — an `@telorun/ui` export that answers a renderer's read or write of `ui`'s wire with sample data.

**Changed**

- `UiReact.App` — declares a canvas that shows `Ui.Page`.
- `topology` on `Telo.Definition` — its description becomes "The editor's built-in view for this kind's body"; the old one now describes `canvas` as well.
- Controller bundles — one entry per kind, with shared chunks.
- `BrowserEntryFiles.file` (SDK) — a file its host can read, no longer necessarily an absolute path on disk.
- `Ui.Icon` — `file` is a file its host can read. Reading it, checking its format and digesting it move to the renderer's document assembly.
- `get_kinds` (hub MCP tool) — leaves `canvas` and `topology` out of a kind's document unless called with `implementation: true`.
- The hub's manifest cache — becomes the **module cache**, holding layers as well.
- `MANIFEST_CACHES` → `MODULE_CACHES`; a hub started with the old name is refused, naming the new one.
- `MANIFEST_BUCKET_NAME`, `_ENDPOINT`, `_ACCESS_KEY_ID`, `_SECRET_ACCESS_KEY`, `_FORCE_PATH_STYLE` → `MODULE_BUCKET_…`; the chart value `manifestCaches` → `moduleCaches`.
- `/.well-known/telo-hub` — gains `moduleCaches`; `manifestCaches` stays served with the same list, as the older name.
- `HubDiscovery.manifestCaches` (`@telorun/language-host`) → `moduleCaches`, read from either member.
- The public cache's address — `https://modules.telo.sh`; `https://manifests.telo.sh` keeps serving the same bucket.

**Removed**

None.

## Vocabulary

+1 −0

**`canvas` on `Telo.Definition`**

- **Need:** when a `Ui.Page` is selected, Studio must offer the canvas of the `UiReact.App` that lists it without naming `ui` or `ui-react`. `telo check` must also hold the named export to an entry and ABI the module ships. No manifest can say today "resources of this kind are drawn in an editor by this browser export".
- **Cheaper options, and why each loses:**
  - **Existing vocabulary:** `topology` promises the name of a view built into the editor, and a module's browser export breaks that promise.
  - **A module:** a key a module declares is read by nothing generic, so Studio would have to know that module.
  - **Widening an existing term:**
    - An `abi` family on an `exports.browser` entry alone cannot say which kind the entry draws or which kinds it opens at; that would live in an unchecked convention.
    - Widening `topology` to an object breaks its promise, as above.
  - **Replacing an existing term:** `topology` stays for views built into the editor, and neither term can express the other.
- **Future uses:**
  - `SvgChart.Render` declaring `canvas: { entry: "@telorun/svg-chart-canvas", export: canvas }`, so a chart is drawn over sample rows while its axes are edited (the example below).
  - `PdfMake.Document` declaring a canvas that draws its pages while its content is arranged.
- **Editor:**
  - VS Code and Studio complete and hover the key from `Telo.Definition`'s built-in schema through the generic schema reader, and Studio's form draws it with existing controls.
  - `export` is checked by the existing `x-telo-browser-export` reader (`BROWSER_ENTRY_UNKNOWN`, `BROWSER_EXPORT_UNKNOWN`, `BROWSER_ENTRY_ABI_UNSUPPORTED`, `BROWSER_ENTRY_IMPORT_UNSUPPLIED`).
  - New work: the definition reader resolves `shows` entries as kind names (an unknown one is `UNDEFINED_KIND` at the entry), applies the default when `shows` is left out, and the view model gains `canvases`.

## Impact

- **Performance:** None on the kernel's hot paths. Creation runs the same code from a package, and the kernel still loads one module entry per bundle. In Studio, a canvas rebuilds what the shown page reaches on each edit, inside its frame. Workspace controllers are compiled by esbuild-wasm once per input digest, and a published module's layers (about 600 KB for `ui-react`) are downloaded once per digest. The hub's storage grows with the library versions published from this feature on.
- **Complexity:**
  - Four new packages.
  - The creation pipeline and the module build each serve two hosts.
  - The canvas host keeps a served/refused list against the controller-protocol inventory, and a run–canvas agreement suite holds the two hosts equal.
  - The hub stores, limits and deletes layers beside manifests.
  - `ui-react`'s App splits into a portable core and Node serving adapters.

## Solution

The platform half — the canvas in Studio's detail panel, its toolbar, the frame and its isolation, and editing over the drawn page — is `plans/2026-12-15-visual-page-canvas.md` in telorun/platform.

### What an author gets

The author selects the Todos page and its canvas opens in the detail panel, beside the form. There is no second surface: the panel is where a resource is edited, and the canvas is the editor a module supplies for it. It works in every mode, Edit only included; nothing is run and no control plane is contacted.

**What the page shows**

- The page as the app draws it: `ui-react`'s own renderer, the App's theme, tokens, header and navigation.
- The listing's derived columns, over sample rows made from the `Todo` model. Property `examples` come first, then `default`, then a deterministic generator, so the same page always shows the same rows.

### Declaring and finding a canvas

**Declaring.** A kind declares `canvas: { entry, export, shows? }`:

- `entry` names one of the declaring module's `exports.browser` entries.
- `export` names that entry's export, written against `telo_canvas-1`.
- `shows` lists the kinds the canvas draws, judged by kind satisfaction, so an abstract is legal. Left out, the canvas draws resources of the declaring kind and of kinds extending it.
- The resource of the declaring kind is the canvas's **subject**.
- A kind extending one with a canvas inherits it unless it declares its own. Under a `base:` child the canvas receives the mapped configuration, so places in the subject itself are read-only and select the instance.

`UiReact.App` declares `shows: [Ui.Page]`. A second renderer declares its own canvas on its own App kind, with no change to `ui`.

**Finding.** The engine's view model lists, per module, each canvas subject and the resources of a `shows` kind it reaches. The reach is the walk `UI_PAGE_UNROUTED` already makes, through dependency and call references.

**Who reads it.** Only the author of a drawable kind writes `canvas`; an application author, person or agent, never does. The hub's `get_kinds` therefore cuts `canvas` and `topology` as it cuts `controllers`, and returns them with `implementation: true`.

### Building the page with no app

The frame runs `@telorun/canvas-host`, a second host of the controller protocol.

**Code shared with the kernel**

- The kernel's creation pipeline moves into `@telorun/resource-factory`, which the Node kernel and the canvas host both use:
  - materialization (compile-time values, text records, delegated values, accessor bindings, `base:` mappings, expanded template bodies);
  - reference resolution and injection;
  - the create and init effect frames;
  - contract binding.
- Facilities only a host has (host-path checks, file reads) are a seam of that package, which the kernel answers from disk and the canvas host from the files Studio handed in.
- The canvas host runs no init loop, services, `run()`, sinks, holds or durable machinery.

**What the canvas host creates.** It never creates the subject: the subject's canvas export stands in for the subject's controller and resolves what it needs through a design-time `ResourceContext` scoped to the subject's module. The canvas host creates each resource so resolved, and what those resolve in turn:

- in the analyzer's dependency order, calling `create()` then `init()`, plus the `invoke` / `provide` calls their holders make while creating;
- with each resource running its own kind's controller;
- answering `use: schema` sites from declarations, as the kernel does.

**Hostability.** A kind is hostable when its controller has a candidate the canvas host loads. Today that is a `js` controller whose kind entry's static import graph reaches no host built-in, as recorded in `<bundle>.kinds.json`; later it can be a `wasm` candidate.

**Stand-ins.** A resource that cannot be built in the canvas becomes a stand-in. That happens when:

- its kind is not hostable;
- its build fails (`ERR_CONTROLLER_BUILD_FAILED`);
- its creation reaches an operation the canvas host does not serve (`ERR_CONTROLLER_HOST_INCOMPATIBLE`);
- it throws, including on a network attempt the sandbox refuses.

A stand-in behaves as follows:

- It answers only its kind's declared outputs (`invoke` against `outputType`, `provide` against its provided type), each with the Empty sample of that shape.
- Every other member, `snapshot()` included, refuses with the original failure.
- A holder that cannot build on a stand-in becomes one in turn. A failure therefore climbs to the nearest holder that reaches it only through a declared output, and stops there.

**How a stand-in is shown**

- The canvas export draws a placeholder where the authored node placed it, naming the resource, its kind and the reason, for example "Acme.Gallery 'photos' cannot be built in the canvas: its controller imports node:fs". The placeholder offers Select.

**Requests.** The page is invoked per request through the subject's portable core, with the author's options as the request.

**`ui-react`'s portable core.** `ui-react`'s App splits into a portable core and Node serving adapters (HTTP, asset store, event streams), which the serving controller and `@telorun/ui-react-canvas` both use. The core:

- resolves pages, layout, theme, tokens and translations;
- invokes the page;
- translates and fills defaults with `@telorun/ui`'s own exports;
- assembles the application, page and layout documents.

The canvas export mounts `ui-react`'s renderer and answers every renderer fetch in the frame:

- documents, assets and the locations resource from the core;
- reads and writes from `@telorun/ui`'s `answerSampleRequest`, over the canvas host's one sample generator, at the request's own `limit`.

It offers these options: the language, the time zone, a field per `request` member the page and layout read, and **Data** — Sample, Empty, Loading or Failure (401, 404, 412, 500, no answer) — for the whole page and, while a read node is selected, for that node. Data belongs to `ui-react` and not to the editor, because an HTTP failure means nothing to a chart or a PDF.

**Node imports.** `@telorun/ui` and `ui-react`'s core reach no host built-in from a creation path: digests use Web Crypto and addresses use URL arithmetic.

**Values that never enter the frame.** Secrets are always samples. No env file, sensitive or not, is ever read into the frame, because the frame runs third-party code.

### Mapping drawn nodes to the YAML

While delivering, `ui` records for every node its source location, `{ module, name, pointer }`: the module and declaration it was written in and its place there. The export hands it on as an item's `source`, and an editor's selection carries the same three. A served document never holds it: it rides in the locations resource as `nodes`, keyed by the node's pointer in the served document, so a document's digest does not move with its source. A node built by a template-generated resource is read-only, and selecting it opens the template instance.

### Editing

The frame describes what it drew, and Studio does all the editing. The export names elements; the canvas host measures them and keeps the boxes right through scrolling, resizing and animation.

**What the canvas export reports**, each entry with the place it is written at:

- `items` — each drawn thing;
- `dropZones` — every node list and every reference slot placing an element, with a list's entries;
- `texts` — each text that can be edited in place;
- `resizeHandles` — each edge that can be dragged: the field it sets, and `stops`, the size the item has at each value of that field. With a `step`, values between two stops are legal too, rounded to a multiple of it. A corner is two handles.

`telo/insertChoices` answers the palette and the validity of a drop: the kinds an `x-telo-ref` slot accepts from the module's imports, a node slot of a page included, since every node is an element kind and none is a union branch.

`telo/acceptedValues` keeps a drag type safe. Given a field and candidate values, the engine answers those that may be written there: values valid against the field's own schema, and only a number or an enum member. It answers none for a field holding a tagged value or in a read-only declaration. An editor draws a handle only when at least two stops are accepted, and asks again for the released value before writing it.

**Handles `ui-react` reports:** the `size` of `Ui.Aside`, `Ui.Dialog`, `Ui.Drawer`, `Ui.Panel` and `Ui.CardLayout`, a page's `width`, and a grid cell's column spans once `Ui.Grid` ships. `Ui.Columns` (equal by design), a listing's columns (no width field) and control sizes (not widths) get none.

### The export contract

An export is a function of an empty root element. Its types come from `@telorun/sdk/canvas`, which holds types only, so an export imports nothing from it at run time.

```ts
export type CanvasExport = (root: HTMLElement) => Canvas;

export interface Canvas {
  /** Draw this view. Called first after opening, then on every change. */
  update(view: CanvasView): void | Promise<void>;
  /** Called once, last. */
  dispose(): void | Promise<void>;
}

export interface CanvasView {
  /** The resource whose kind declares the canvas. */
  readonly subject: CanvasSubject;
  /** The resource to draw; the subject itself where `shows` is left out. */
  readonly shown: { module: string; name: string };
  /** What the author has selected: make it visible (open its tab or dialog). */
  readonly selected?: SourceLocation;
  /** Design-time context in the subject's module. */
  readonly ctx: ResourceContext;
  /** The author's choices for offered options; a key never set is absent. */
  readonly options: Readonly<Record<string, unknown>>;
  /** A deterministic sample of a schema; `items` is the length of its arrays. */
  sample(schema: Record<string, unknown>, options?: { items?: number }): unknown;
  /** Why this resource could not be built, or undefined when it was. */
  standIn(resource: { module: string; name: string }): { kind: string; reason: string } | undefined;
  /** What the author may choose about this drawing. Replaces the last list. */
  offerOptions(options: CanvasOption[]): void;
  /** What is drawn now. Replaces the last report; call again when it changes. */
  report(drawing: CanvasDrawing): void;
}

export interface CanvasSubject {
  module: string;
  name: string;
  /** The declaration as the kind's controller receives it. */
  manifest: Record<string, unknown>;
  /** The resolved input contract, where the kind has one. */
  inputType?: Record<string, unknown>;
}

/** Where something drawn is written. */
export interface SourceLocation { module: string; name: string; pointer: string }

/** An element, or a box in one when many things share it (a bitmap page). */
export type DrawnArea =
  | Element
  | { in: Element; x: number; y: number; width: number; height: number };

export interface CanvasDrawing {
  /** In drawing order, a parent before its children. One source may repeat. */
  items: { source: SourceLocation; at: DrawnArea }[];
  /** A list or a slot things can be dropped in; `entries` only for a list. */
  dropZones?: {
    source: SourceLocation;
    at: DrawnArea;
    entries?: { index: number; at: DrawnArea }[];
  }[];
  texts?: { source: SourceLocation; at: DrawnArea }[];
  resizeHandles?: {
    source: SourceLocation;
    at: DrawnArea;
    edge: "left" | "right" | "top" | "bottom";
    /** The item's size in CSS pixels, across that edge, at each value. */
    stops: { value: string | number; size: number }[];
    step?: number;
  }[];
}

export interface CanvasOption {
  key: string;
  /** Title, type, enum and default; drawn by the generated form. */
  schema: Record<string, unknown>;
  /** Offered only while this is selected; otherwise always in the toolbar. */
  source?: SourceLocation;
}
```

**Lifecycle**

- **Open:** the host calls the export once per subject, then `update`.
- **Change:** a changed declaration, shown resource, selection or option calls `update`. A member that did not change is the same object. Updates never overlap, and quick changes are merged into the latest.
- **Reports** from an older view are dropped once a newer update starts.
- **Context:** a view's `ctx` and what it resolved stay valid until the next `update` settles, then the host releases them.
- **Failure:** a rejected `update` shows its message in the panel, and the next change tries again. When the shown resource itself is a stand-in, the host lists the failures and does not call `update`.
- **Close or another subject:** `dispose`, once.

**What the host keeps**, so no export writes it: measuring, the gaps between a list's entries, text style, zoom and viewport width, time (`ctx.now()`, `ctx.clock`), variables, and Design / Interact.

**Imports.** The host supplies `@telorun/sdk` and `@telorun/cel`. Any other `external` specifier is a browser entry of the module declaring the canvas, as `ui-react`'s `react` is; else `BROWSER_ENTRY_IMPORT_UNSUPPLIED`.

**Growth.** `telo_canvas-1` only gains members an export may ignore. A new required behaviour is `telo_canvas-2`.

### Isolation

- **Its bytes:** everything arrives over one transferred message port and becomes `blob:` URLs inside the frame. That covers the canvas host, `@telorun/sdk` and `@telorun/cel` (one copy each), controller entries, browser entries and module files.

### Workspace controllers

The language engine of the module's telo version builds workspace controller bundles and browser entries with esbuild-wasm, using `@telorun/module-build`.

- **One build definition.** The Node kernel and the publish path use the same package with native esbuild, so the canvas runs the bundle the kernel runs. The definition writes `<bundle>.kinds.json` and per-kind entries with shared chunks; the Node kernel still loads the module entry.
- **Inputs.** The engine reads sources and installed dependencies through the file reads it already makes through Studio.
- **Caching.** Bundles are cached in Cache Storage under the kernel's own key, a digest of every input plus the options, so an edit rebuilds only what it touched.
- **Published modules** are not built: their layers come from the module cache (next section).
- **Failures.** A build that fails is that resource's stand-in, carrying esbuild's message.

### Published modules: the module cache

**Before.** A web page cannot read a registry: `ghcr.io` answers without the header that allows it. What a browser editor can read, the hub's static cache, holds only `telo.yaml`. **After.** The cache holds each version's browser-usable layers too, and an editor reads them there, on web and desktop alike. Install and run never read it; they go to the module's origin.

**What is stored**

- The `controller` and `library` layers whose `format` the canvas host loads (today `js`) and that name no platform, every `browser` layer, `common` and `assets`. Never `native`, `sbom` or a platform format. One analyzer function decides this over the `layers:` index, and the hub writes by it and editors read by it.
- Each layer as published, at `<transport>/<host>/<path…>/<version>/layers/sha256-<blob hex>`, served as `application/octet-stream` with no `Content-Encoding`. Unpacked files could not be verified, since the index holds no digest per file, and the domain would then serve runnable scripts.

**Reading.** The editor takes the `layers:` index from the `telo.yaml` the analysis already verified, checks `blob` before unpacking and `integrity` before use, and stops at 64 MiB unpacked per version. `telo/canvasClosure` names a published module's layers by ref, `blob` and `integrity`, not their bytes. A layer is asked only of the cache that served the version's `telo.yaml`, so a private module's name never reaches a cache listed second. A mismatch is final. An unpinned import is verified against the `telo.yaml` served, so its trust is the cache's.

**Which versions**

- Every tracked library version, stored in the ingest run that caches its manifest: layers first, then `telo.yaml`. Raising `INGEST_REV` backfills once. Applications, the built-in vocabulary and modules on transports with no `layers:` index have none.
- A version whose `js` controller layer holds no `<bundle>.kinds.json` keeps neither its controller nor its library layer: the canvas host cannot judge its kinds. **Every module published before this feature is such a version**, so it draws only once it is released again and the import is upgraded.
- Under the limit, layers are taken in the order `common`, `controller`, `library`, `browser`, `assets`, and one that would pass it is left out. Without `common`, which carries the licence, nothing is stored.
- A version its origin no longer lists, in a complete and successful enumeration, loses its layers; so does a module the origin has refused for 7 days. `telo.yaml` stays, as today.

**A missing layer.** A resource whose controller, library or asset layer is missing becomes a stand-in with this reason; a renderer missing one has no canvas, and the panel shows the same sentence:

```text
Acme.Gallery 'photos' cannot be built in the canvas: https://modules.telo.sh holds no controller layer for oci://ghcr.io/acme/gallery@1.2.0. The version predates the canvas or is over the hub's size limit; try a newer version.
```

A cache that fails (a 5xx, no answer) says so, with Retry, and never reads as missing.

**What an operator sets**

```sh
# Before
MANIFEST_BUCKET_NAME=acme-telo
MANIFEST_CACHES='["https://manifests.acme.dev/"]'

# After
MODULE_BUCKET_NAME=acme-telo
MODULE_CACHES='["https://modules.acme.dev/"]'
MODULE_LAYERS_MAX_BYTES=67108864   # optional
```

```json
GET /.well-known/telo-hub
{ "moduleCaches": ["https://modules.acme.dev/"], "manifestCaches": ["https://modules.acme.dev/"] }
```

**The public address.** The cache moves to `https://modules.telo.sh`, a second domain on the same bucket, and the public hub announces it. `https://manifests.telo.sh` keeps answering, because Studios released before discovery have it built in.

**Security**

- The hub vouches for nothing: it proves only that the bytes are the ones the publisher's `telo.yaml` names. The canvas frame is the boundary, for pinned code as well, and Studio's own origin handles layers only as data.
- The cache holds archives and YAML, never a file a browser can run, sets no cookies, and is named as a script source by no content-security policy.
- Anyone who can reach a cache can download the code of every module in it. A private hub's cache must be reachable only from its users' network, or store no layers.

### Packages and contracts

- **`@telorun/resource-factory`, `@telorun/module-build`, `@telorun/canvas-host`.** All three are on the telo version line, are MIT and are browser-safe.
- **The canvas host's role in the controller protocol.** It runs the controller-protocol vectors for every message it serves, and keeps a list stating every message of the inventory as served or refused (`ERR_CONTROLLER_HOST_INCOMPATIBLE`).
- **`@telorun/canvas-protocol`.** MIT, its own release unit, with its README as the spec and a vector set. It carries:
  - **Studio → frame:** open (subject, shown resource), selection, options, viewport, scroll, mode, and reload at a revision.
  - **Frame → Studio:** drawn reports with every area as a measured box, options offered, failures, and log.
- **`@telorun/sdk/canvas`.** The export contract, with a vector set of its own that the canvas host passes. The report shapes both sides share are declared once, in `canvas-protocol`; `@telorun/canvas-host` turns elements into its boxes.
- **Host neutrality.** The protocol is host-neutral; the platform half builds Studio's host.

### Verify

**Building without an app**

- A page over a CRUD collection draws with real derived columns in Edit only, with no control plane, and the collection's database connection is never created.
- An invented composite whose controller imports `node:fs` (`Acme.Gallery`) draws as one placeholder naming `node:fs`, and the rest of the page draws.
- The run–canvas agreement suite: for each `ui-react` fixture, the page and layout documents `telo run` serves deep-equal those the canvas host and `@telorun/ui-react-canvas` build, for the same request, variables and translations.
- The controller-protocol vectors pass against the canvas host, and every inventory message appears in its served or refused list.
- For a fixture module, the bundle the language engine builds is byte-identical to the one the kernel builds.

**Published modules**

- For `ui-react`, the version's directory holds exactly the library, controller, browser, assets and common layers, and each hashes to its file name.
- A flipped byte is refused, naming the cache. A missing layer causes no request to another cache.
- A version deleted at a test registry loses its layers within one pass and keeps its `telo.yaml`; a temporary enumeration failure deletes nothing.
- A manifest fetched during ingest never precedes its layers.
- A hub with the new settings serves both members with equal lists, and one started with `MANIFEST_CACHES` does not boot.
- A released Studio resolves imports against the new hub.

**Generality**

- An invented second renderer (`Acme.App` with `shows: [Ui.Page]`), written without React, draws a page using only the canvas host, `@telorun/sdk/canvas` and `@telorun/ui`.
- The bar chart canvas of the example runs under the same host, unchanged. It opens on a `SvgChart.Bar` although it declares no `shows`.
- A renderer listing an abstract in `shows` opens on a kind extending it.

**The export contract**

- Scrolling the frame moves the reported boxes with no new `report` call.
- A report made for an older view is dropped.
- Selecting a node inside a closed dialog opens the dialog in the drawing.
- `telo/acceptedValues` answers `[8]` for the candidates `[8, 13]` on an integer field of 1 to 12, and `[]` for a string field and for a field holding `!cel`.
- `pnpm run check:module-mentions` stays clean over the new core packages.

**What an agent reads**

- `get_kinds` for `UiReact.App` returns no `canvas`, and for `HttpServer.Api` no `topology`; with `implementation: true` it returns both.
- `docs/authoring-primer.md` and the hub's guides do not mention `canvas`.
- `telo builtins Definition` prints the key with its description and the guide's address.

### Documentation and release

- `docs/extend/` gains a guide to writing a canvas export, built on the bar chart example and saying that `canvas` is the only place a module supplies editing UI, and a note on keeping a kind's creation path free of host built-ins.
- `ui-react`'s docs gain a canvas page; its locations section documents `nodes`.
- The module-artifact spec lists `<bundle>.kinds.json`; the controller-protocol spec names the canvas host as a second host.
- `docs/guides/what-you-get.md` gains "A visual page editor".
- The `canvas` key's description in `Telo.Definition`'s built-in schema says what it is for and links the `docs/extend/` guide, so a library author finds it by completion, hover or `telo builtins Definition`. The authoring primer and the hub's guides say nothing about `canvas`: an application author cannot act on it, and the primer is in every authoring session's context.
- The hub's README, guide, chart and MCP instructions drop "never artifact payloads" for "install and run resolve against the module's own host, never the hub", use the module cache's names, and state who can download a private hub's code. The module-artifact spec gains the static cache: key, stored roles, verification. The hub's fragment lists every rename.
- The hub's README and the `get_kinds` tool description list `canvas` and `topology` among the keys left out by default.
- The root `CLAUDE.md` (Monorepo Structure, licence list) and `kernel/nodejs/CLAUDE.md` are updated.
- Each new directory carries its `LICENSE` and joins `release.units` (the three telo-line packages join `release.groups.telo`).
- Every touched unit ships a fragment, and `telo release floor` is measured for `ui-react`.

## Decisions

- **Draw with the module's real renderer and controllers in the browser, not a live preview of the running app.** A preview that needs a running app adds nothing over running the app.
- **No kernel in the browser, only its creation pipeline, shared as a package.**
  - A canvas context that answered the controllers by hand would be a second copy of materialization and would drift.
  - Running the whole kernel brings a lifecycle the canvas never uses.
- **No design-time page builder.** A renderer design mode or a per-module Studio builder would be a second implementation of `ui`'s rules, owed by every module whose kind can sit on a page.
- **Stand-ins answer only declared outputs.** Answering a resource from its declared configuration draws what the app never draws, because `snapshot()` is controller-defined.
- **A static copy, not a proxy and not the registry.** A proxy is compute and an open relay on the read path, and through a control plane it breaks Edit only mode. Reading registries directly works only on desktop, and depends on each registry's policy.
- **Layers are kept per version, not in one store shared by digest.** Deleting a version would otherwise need a reference count across every module.
- **Every tracked version, not the latest only.** A working canvas would disappear when the module's author publishes.
- **The cache is renamed.** "Manifest bucket" tells an operator the bucket is harmless to expose, which is no longer true. "Mirror" is taken by `TELO_OCI_MIRRORS` and promises the registry protocol.
- **Hostability is recorded at build time** (`<bundle>.kinds.json`). Stubbing `node:*` or trying an import and catching learns at run time, opaquely, what the build already knows.
- **The subject is the App, not the page.** The look belongs to the App, and `ui` stays renderer-neutral and ships no browser code.
- **A key of its own, not `topology`, not an annotation and not a member of an `editor` group.** `topology` names built-in views, and annotations type fields while a canvas is a property of a kind. A group would hold one member, and what might join it later, such as a summary for a kind's box on the module graph, is read by more than editors.
- **The canvas is the detail panel's, not a view of its own.** Two surfaces would own one selection, and going from a drawn node to its field would mean leaving the page.
- **`canvas` is the only place a module supplies editing UI; a field's control comes from its schema.** No set of field controls lets an author drag kinds around a screen, and each would be a sandboxed frame of its own, so a form of twenty fields would run twenty. A value many kinds share gets a built-in control chosen from its type.
- **An export reports elements, and the host measures.** Reporting rectangles would have every canvas solve scrolling, resizing and fonts again.
- **An export is a function with `update` and `dispose`, not a React component.** A component would fix one framework and its version for every kind.
- **A handle states sizes, and the engine accepts values.** A frame stating the allowed values itself could offer any value for any field.
- **A node's source location is `{ module, name, pointer }`, not file, line and column.** A line breaks on any edit above it, and the AST operations take pointers.
- **Studio owns every edit; the frame reports what it drew and, for a handle, how large each value is.** The frame proposes no edit. Edit meaning comes from schemas the engine reads generically, and every write starts from a user gesture in trusted DOM.
- **Sample data from the models; no backend, no recorded fixtures.** The read answerer lives in `@telorun/ui` because only `ui` knows its wire, and the generator in the canvas host so data rows and inputs agree.
- **Workspace controllers are compiled by the language engine with the kernel's build definition.** Building in the frame rebuilds on every open (an opaque origin has no storage). Building in Studio proper uses Studio's version, not the module's. Prebuilt-only bundles need a build after every edit.
- **`@telorun/canvas-protocol` is its own package, outside `editor-protocol`.** It is a contract between editors and the canvas frame, not bound to one telo generation. The export contract is in the SDK instead, so a canvas author reads one package they already have.

## Complete example after the change

**A renderer** declares its canvas once. An application author writes nothing new: selecting a page opens its canvas.

```yaml
kind: Telo.Library
metadata: { name: UiReact, version: 0.22.0 }
imports: { Ui: ../ui, SseCodec: ../sse-codec }
exports:
  kinds: [App, Theme, Controls]
  resources: [defaultTheme]
  browser:
    - specifier: "@telorun/ui-react-canvas"
      path: ./browser/canvas.js
      source: ./nodejs/src/browser/canvas-entry.tsx
      abi: telo_canvas-1
      external: [react, react/jsx-runtime, react-dom, react-dom/client, "@telorun/cel", "@telorun/sdk"]
      exports: [canvas]
---
kind: Telo.Definition
metadata: { name: App }
extends: Telo.Mount
controllers: [pkg:telo/local/js?path=./nodejs/ui-react.mjs&local_path=./nodejs/src/index.ts#AppController]
canvas: { entry: "@telorun/ui-react-canvas", export: canvas, shows: [Ui.Page] }
schema:
  type: object
  # …unchanged
```

**A chart that draws itself.** The kind leaves `shows` out, so its canvas opens on the chart. The module lists the entry:

```yaml
exports:
  browser:
    - specifier: "@telorun/svg-chart-canvas"
      path: ./browser/canvas.js
      source: ./nodejs/src/browser/canvas-entry.ts
      abi: telo_canvas-1
      external: ["@telorun/cel", "@telorun/sdk"]
      exports: [canvas]
```

and `SvgChart.Bar`'s definition gains `canvas: { entry: "@telorun/svg-chart-canvas", export: canvas }`. The whole export:

```ts
import type { CanvasExport } from "@telorun/sdk/canvas";
import { create } from "../bar-chart.js";

export const canvas: CanvasExport = (root) => ({
  async update(view) {
    const { subject, ctx, options } = view;
    view.offerOptions([
      { key: "rows", schema: { title: "Sample rows", type: "integer", minimum: 0, maximum: 50, default: 8 } },
    ]);

    const items = Number(options.rows ?? 8);
    const inputs = view.sample(subject.inputType ?? { type: "object" }, { items });
    const chart = await create(subject.manifest as never, ctx);
    root.innerHTML = (await chart.invoke(inputs as Record<string, unknown>)).svg;

    const at = root.querySelector("svg")!;
    const place = (pointer: string) => ({ module: subject.module, name: subject.name, pointer });
    const stops = [{ value: 160, size: 160 }, { value: 2000, size: 2000 }];
    view.report({
      items: [{ source: place(""), at }],
      resizeHandles: [
        { source: place("/width"), at, edge: "right", stops, step: 10 },
        { source: place("/height"), at, edge: "bottom", stops, step: 10 },
      ],
    });
  },
  dispose() {
    root.replaceChildren();
  },
});
```

Selecting the chart draws it over eight sample rows. Dragging its right edge writes `width: 720` once, on release.

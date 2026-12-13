---
status: draft
priority: medium
depends-on: []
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
    apps/studio,
    modules/ui,
    modules/ui-react,
  ]
refinement: not-started
---

# Visual page canvas

## Problem

Studio cannot show a `ui` page, let alone edit one visually. A `Ui.Page` is a box on the module canvas and a form whose Children list nests one form per node. Most of what the page shows is not written on it:

- **Derived content.** A listing's columns are derived from its collection's model by `ui`'s controllers, and a form's controls come from its field kinds, some from other modules.
- **The look.** The theme, header, navigation and presentation defaults belong to the `UiReact.App` that lists the page.

Today the author sees none of this until they run the app and open it in a browser tab. In Edit only mode they cannot see it at all.

Editing is no better: moving a node means reordering items of a nested list, and adding one means choosing a union branch in a form.

Example: a Todos page holds a heading and a `Ui.Listing` over a todo collection. Studio shows "Children: 2 items" and the listing's fields. The table's Task / Done / Due columns, the theme and the navigation never appear in the editor.

## Constraints

None.

## Surface

**Added**

- `canvas` — a key on `Telo.Definition`, `{ entry, export, shows }`: the browser export that draws resources of the kind in an editor, and the kinds it opens at.
- `telo_canvas-1` — the ABI family a canvas export is written against.
- `@telorun/ui-react-canvas` — a `ui-react` browser entry exporting `canvas`.
- `nodes` — a member of the `_telo/ui/page/locations` and `_telo/ui/layout/locations` answers: one `{ pointer, declaration: { module, name, pointer } }` per delivered node.
- `<bundle>.kinds.json` — a file beside each controller bundle in the `controller` layer. For each kind fragment it records the entry file and the host built-ins its static import graph reaches.
- `@telorun/resource-factory` — the kernel's resource creation pipeline, as a browser-safe package.
- `@telorun/module-build` — the controller-bundle and browser-entry build definition, as a browser-safe package.
- `@telorun/canvas-host` — the generic host a canvas frame runs, shipped with each telo release beside its language engine.
- `@telorun/canvas-protocol` — the messages between an editor and a canvas frame and the `telo_canvas-1` export contract, with a vector set.
- `telo/canvasClosure` — an engine-served request: everything a canvas frame needs for one subject (declarations, creation order, bundles, browser entries, files).
- `telo/insertChoices` — an engine-served request: what may be dropped at a pointer of a resource.
- `canvases` — a view-model member: each canvas subject of the module and the shown resources it reaches.
- `answerSampleRequest` — an `@telorun/ui` export that answers a renderer's read or write of `ui`'s wire with sample data.
- Studio's **Canvas** view and its toolbar: Design / Interact, App, Data (Sample, Empty, Loading, Failure), Time, Width, a field per variable the page reads, and the options the canvas export offers.

**Changed**

- `UiReact.App` — declares a canvas that shows `Ui.Page`.
- Controller bundles — one entry per kind, with shared chunks.
- `BrowserEntryFiles.file` (SDK) — a file its host can read, no longer necessarily an absolute path on disk.
- `Ui.Icon` — `file` is a file its host can read. Reading it, checking its format and digesting it move to the renderer's document assembly.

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
  - `SvgChart.Bar` declaring `canvas: { entry: "@telorun/svg-chart-canvas", export: canvas, shows: [Self.Bar] }`, so a chart is drawn over sample rows while its axes are edited.
  - `PdfMake.Document` declaring a canvas that draws its pages while its content is arranged.
- **Editor:**
  - VS Code and Studio complete and hover the key from `Telo.Definition`'s built-in schema through the generic schema reader, and Studio's form draws it with existing controls.
  - `export` is checked by the existing `x-telo-browser-export` reader (`BROWSER_ENTRY_UNKNOWN`, `BROWSER_EXPORT_UNKNOWN`, `BROWSER_ENTRY_ABI_UNSUPPORTED`).
  - New work: the definition reader resolves `shows` entries as kind names (an unknown one is `UNDEFINED_KIND` at the entry), and the view model gains `canvases`.

## Impact

- **Performance:** None on the kernel's hot paths. Creation runs the same code from a package, and the kernel still loads one module entry per bundle. In Studio, a canvas rebuilds what the shown page reaches on each edit, inside its frame. Workspace controllers are compiled by esbuild-wasm once per input digest.
- **Complexity:**
  - Four new packages.
  - The creation pipeline and the module build each serve two hosts.
  - The canvas host keeps a served/refused list against the controller-protocol inventory, and a run–canvas agreement suite holds the two hosts equal.
  - `ui-react`'s App splits into a portable core and Node serving adapters.

## Solution

### What an author gets

The author selects the Todos page and opens the **Canvas** tab. It works in every mode, Edit only included; nothing is run and no control plane is contacted.

**What the page shows**

- The page as the app draws it: `ui-react`'s own renderer, the App's theme, tokens, header and navigation.
- The listing's derived columns, over sample rows made from the `Todo` model. Property `examples` come first, then `default`, then a deterministic generator, so the same page always shows the same rows.

**The toolbar**

- **Design / Interact.**
- **App** — shown when several apps list the page. It defaults to one in the page's own module, else the first in workspace order, and the choice is remembered per workspace and resource.
- **Data** — Sample, Empty, Loading, or Failure (401, 404, 412, 500, no answer). It applies to the whole canvas and can be overridden for a selected read node.
- **Time** — live or a fixed instant.
- **Width** — presets and free resize.
- **Variables** — a field per root variable the page's compile-time expressions read, starting at its `default:`.
- **Options the canvas export offers** — for `ui-react`: the language, from the App's translation catalogs; the time zone; and a field per `request` member the page's and layout's per-request expressions read. For example, an `x-role` field appears when a node's `when:` reads that header, and typing `admin` shows the node.

**Design mode**

- **Select:** hovering outlines a node, and clicking selects it in the detail panel, as a selection on the module canvas does.
- **Move:** dragging a node to another place in any node list moves it in the YAML, across files when the target list is written elsewhere.
- **Insert:** the palette offers only what fits the spot under the pointer: the node branches the schema allows there and the composite kinds a reference slot accepts, other modules' kinds included. A dropped composite is written inline at its slot.
- **Edit text:** double-clicking a plain authored text edits it in place. A text with placeholders or selectors opens its form instead.
- **Resources off the canvas:** selecting a resource the page reaches, such as a listing, opens the canvas at a page that places it, with its drawn items selected.

Every change is an ordinary YAML edit through Studio's existing operations: one history entry per file, judged by `telo check`. The canvas redraws from the new text.

**Interact mode**

The page works: dialogs open, forms validate, and a write is answered from the sample data or the chosen failure. Nothing leaves the frame.

### Declaring and finding a canvas

**Declaring.** A kind declares `canvas: { entry, export, shows }`:

- `entry` names one of the declaring module's `exports.browser` entries.
- `export` names that entry's export, written against `telo_canvas-1`.
- `shows` lists the kinds the canvas opens at.
- The resource of the declaring kind is the canvas's **subject**.
- A kind extending one with a canvas inherits it unless it declares its own.

`UiReact.App` declares `shows: [Ui.Page]`. A second renderer declares its own canvas on its own App kind, with no change to `ui`.

**Finding.** The engine's view model lists, per module, each canvas subject and the resources of a `shows` kind it reaches. The reach is the walk `UI_PAGE_UNROUTED` already makes, through dependency and call references. Studio offers the Canvas view for:

- a subject, opened at its first shown resource;
- a shown resource;
- a resource a shown resource reaches.

When no subject reaches a selected page, the view names the kinds whose `canvas.shows` accepts its kind.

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
- When the shown resource itself cannot be built, the view lists each failed declaration with its reason.
- These are canvas notices and never enter the Problems list.

**Requests.** The page is invoked per request through the subject's portable core, with the toolbar's options as the request.

**`ui-react`'s portable core.** `ui-react`'s App splits into a portable core and Node serving adapters (HTTP, asset store, event streams), which the serving controller and `@telorun/ui-react-canvas` both use. The core:

- resolves pages, layout, theme, tokens and translations;
- invokes the page;
- translates and fills defaults with `@telorun/ui`'s own exports;
- assembles the application, page and layout documents.

The canvas export mounts `ui-react`'s renderer and answers every renderer fetch in the frame:

- documents, assets and the locations resource from the core;
- reads and writes from `@telorun/ui`'s `answerSampleRequest`, over the canvas host's one sample generator, at the request's own `limit`.

**Node imports.** `@telorun/ui` and `ui-react`'s core reach no host built-in from a creation path: digests use Web Crypto and addresses use URL arithmetic.

**Values that never enter the frame.** Secrets are always samples. No env file, sensitive or not, is ever read into the frame, because the frame runs third-party code.

### Mapping drawn nodes to the YAML

While delivering, `ui` records for every node the declaration and pointer it was written at, `{ module, name, pointer }`, which equals a Studio `Selection`. A served document never holds it: it rides in the locations resource as `nodes`, keyed by the node's pointer in the served document, so a document's digest does not move with its source. A node built by a template-generated resource is read-only, and selecting it opens the template instance.

### Editing

The frame describes what it drew, and Studio does all the editing.

**What the canvas export reports**, in frame coordinates with its scroll offset:

- each drawn item: its declaration, pointer and rectangle;
- each drop zone, meaning every node list and every reference slot placing a composite: its declaration, pointer, axis, and the rectangles of its items and gaps;
- each editable text: its declaration, pointer, rectangle, computed text style and drawn value.

**What Studio does**

- It draws an overlay above the frame in Design mode and removes it in Interact mode.
- It asks the engine `telo/insertChoices` for the palette and the validity of a drop: the union branches the analyzer's branch selection allows at that pointer, and the kinds an `x-telo-ref` slot accepts from the module's imports.
- It applies every drop as a move, relocate or insert by pointer.
- It draws its own text editor over an editable text and commits an ordinary field update.

The frame never proposes an edit; a message posing as one changes nothing.

### Isolation

- **The frame:** `sandbox="allow-scripts"` only, an opaque origin, delivered as `srcdoc` with its own content-security policy:
  - `connect-src 'none'`, `form-action 'none'`, `base-uri 'none'`;
  - scripts, styles, fonts and images from `blob:` and `data:` only.
- **Its bytes:** everything arrives over one transferred message port and becomes `blob:` URLs inside the frame. That covers the canvas host, `@telorun/sdk` and `@telorun/cel` (one copy each), controller entries, browser entries and module files.
- **Message checks:** Studio checks that every message comes from that frame's window and validates it against `@telorun/canvas-protocol`.
- **What the frame cannot do:** it reaches no server, no storage of Studio's, no cookie, no top navigation, and on the desktop no shell command.

### Workspace controllers

The language engine of the module's telo version builds workspace controller bundles and browser entries with esbuild-wasm, using `@telorun/module-build`.

- **One build definition.** The Node kernel and the publish path use the same package with native esbuild, so the canvas runs the bundle the kernel runs. The definition writes `<bundle>.kinds.json` and per-kind entries with shared chunks; the Node kernel still loads the module entry.
- **Inputs.** The engine reads sources and installed dependencies through the file reads it already makes through Studio.
- **Caching.** Bundles are cached in Cache Storage under the kernel's own key, a digest of every input plus the options, so an edit rebuilds only what it touched.
- **Published modules.** Their `controller` and `browser` layers are fetched and verified by digest.
- **Failures.** A build that fails is that resource's stand-in, carrying esbuild's message.

### Packages and contracts

- **`@telorun/resource-factory`, `@telorun/module-build`, `@telorun/canvas-host`.** All three are on the telo version line, are MIT and are browser-safe. The canvas host is fetched, verified and cached by Studio like the language engine, for the version the module is edited against.
- **The canvas host's role in the controller protocol.** It runs the controller-protocol vectors for every message it serves, and keeps a list stating every message of the inventory as served or refused (`ERR_CONTROLLER_HOST_INCOMPATIBLE`).
- **`@telorun/canvas-protocol`.** MIT, its own release unit, with its README as the spec and a vector set. It carries:
  - **Studio → frame:** open (subject, shown resource), options, viewport, scroll, mode, and reload at a revision.
  - **Frame → Studio:** drawn reports, options offered, failures, and log.
  - **The export contract the canvas host calls**, handing the export: the subject's materialized declaration, the design-time `ResourceContext`, the shown declaration, the options, the sample generator and the report channel.
- **Host neutrality.** The protocol is host-neutral; this plan builds Studio's host.

### Verify

**Building without an app**

- A page over a CRUD collection draws with real derived columns in Edit only, with no control plane, and the collection's database connection is never created.
- An invented composite whose controller imports `node:fs` (`Acme.Gallery`) draws as one placeholder naming `node:fs`, and the rest of the page draws.
- The run–canvas agreement suite: for each `ui-react` fixture, the page and layout documents `telo run` serves deep-equal those the canvas host and `@telorun/ui-react-canvas` build, for the same request, variables and translations.
- The controller-protocol vectors pass against the canvas host, and every inventory message appears in its served or refused list.
- For a fixture module, the bundle the language engine builds is byte-identical to the one the kernel builds.

**Editing**

- Dragging a node into a composite's children written in another file yields two file edits that pass `telo check`.
- A node or composite kind declared in an invented test library appears in the palette and drops correctly, with no change to Studio, `ui` or `ui-react`.
- A forged edit message from the frame changes nothing.
- A node behind `when:` on a request header appears and disappears as that header's field changes.
- Switching Data to Failure draws each read node's `failure` tree, and Sample draws byte-identical rows across reloads.

**Isolation and generality**

- From inside the frame:
  - `fetch` to any origin is refused;
  - storage throws;
  - `top.location` cannot be set;
  - on the desktop, no shell command succeeds.
- No env-file read is issued while a canvas is open, and a page reading `secrets.x` draws with a sample.
- An invented second renderer (`Acme.App` with `shows: [Ui.Page]`) draws a page using only the canvas host, `@telorun/canvas-protocol` and `@telorun/ui`.
- `pnpm run check:module-mentions` stays clean over the new core packages, and Studio names no `Ui` or `UiReact` kind.

### Documentation and release

- `docs/extend/` gains a guide to writing a canvas export and a note on keeping a kind's creation path free of host built-ins.
- `ui-react`'s docs gain a canvas page; its locations section documents `nodes`.
- The module-artifact spec lists `<bundle>.kinds.json`; the controller-protocol spec names the canvas host as a second host.
- `docs/guides/what-you-get.md` gains "A visual page editor".
- The authoring-agent primer and the hub UI guide describe `canvas:`.
- The root `CLAUDE.md` (Monorepo Structure, licence list), `kernel/nodejs/CLAUDE.md` and `apps/studio/CLAUDE.md` are updated.
- Each new directory carries its `LICENSE` and joins `release.units` (the three telo-line packages join `release.groups.telo`).
- Every touched unit ships a fragment, and `telo release floor` is measured for `ui-react`.

## Decisions

- **Draw with the module's real renderer and controllers in the browser, not a live preview of the running app.** A preview that needs a running app adds nothing over running the app.
- **No kernel in the browser, only its creation pipeline, shared as a package.**
  - A canvas context that answered the controllers by hand would be a second copy of materialization and would drift.
  - Running the whole kernel brings a lifecycle the canvas never uses.
- **No design-time page builder.** A renderer design mode or a per-module Studio builder would be a second implementation of `ui`'s rules, owed by every module whose kind can sit on a page.
- **Stand-ins answer only declared outputs.** Answering a resource from its declared configuration draws what the app never draws, because `snapshot()` is controller-defined.
- **Hostability is recorded at build time** (`<bundle>.kinds.json`). Stubbing `node:*` or trying an import and catching learns at run time, opaquely, what the build already knows.
- **The subject is the App, not the page.** The look belongs to the App, and `ui` stays renderer-neutral and ships no browser code.
- **A key of its own, not `topology` and not an annotation.** `topology` names built-in views, and annotations type fields while a canvas is a property of a kind.
- **Node identity is `{ module, name, pointer }`, not file, line and column.** A line breaks on any edit above it, and the AST operations take pointers.
- **Studio owns every edit; the frame only reports geometry.** Edit meaning comes from schemas the engine reads generically, and every write starts from a user gesture in trusted DOM.
- **Sample data from the models; no backend, no recorded fixtures.** The read answerer lives in `@telorun/ui` because only `ui` knows its wire, and the generator in the canvas host so data rows and inputs agree.
- **An opaque, networkless frame, not a separate user-content origin.** It gives the same separation from Studio's credentials without a wildcard host and certificate for every Studio deployment.
- **Workspace controllers are compiled by the language engine with the kernel's build definition.** Building in the frame rebuilds on every open (an opaque origin has no storage). Building in Studio proper uses Studio's version, not the module's. Prebuilt-only bundles need a build after every edit.
- **`@telorun/canvas-protocol` is its own package, outside `editor-protocol`.** It is a contract between editors and module code, versioned by its ABI rather than by telo generation.

## Complete example after the change

A renderer module declares its canvas once. An application author writes nothing new: selecting a page opens its canvas.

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
capability: Telo.Mount
controllers: [pkg:telo/local/js?path=./nodejs/ui-react.mjs&local_path=./nodejs/src/index.ts#AppController]
canvas: { entry: "@telorun/ui-react-canvas", export: canvas, shows: [Ui.Page] }
schema:
  type: object
  # …unchanged
```

With this in place, the author of a Todos app selects the `todos` page:

- The Canvas tab draws it with the App's theme and navigation, and the listing's Task / Done / Due columns over sample todos.
- Dragging the heading below the table reorders the page's `children`.
- Dropping a `button` from the palette inserts it with its form open.
- Setting the `x-role` field to `admin` shows the admin-only node.

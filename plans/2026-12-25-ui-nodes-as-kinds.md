---
status: done
priority: medium
depends-on: []
packages:
  [
    analyzer,
    kernel,
    packages/ide-support,
    packages/language-server,
    modules/ui,
    modules/ui-react,
    modules/ui-react-conformance,
    modules/crud-ui,
    modules/crawl-ui,
    modules/alerting-ui,
    modules/alert-rules-ui,
    modules/metrics-ui,
    apps/hub,
    blueprints,
    examples,
    starters,
    docs,
  ]
refinement: not-started
---

# UI nodes as kinds

## Problem

A page is written in two syntaxes. Its nodes are data told apart by `type:`, and anything with a configuration of its own is a kind, reachable from the tree only through a `composite` or `pane` node holding it under `ref:`.

```yaml
children:
  - { type: text, text: Projects, style: heading }
  - type: query
    query: !ref summary
    content:
      - { type: value, value: !cel "data.totalHours" }
  - { type: composite, ref: { kind: Ui.Listing, source: !ref projectSource } }
  - { type: composite, ref: !ref recentActivity, style: muted }
```

- **Two ways to edit.** An editor shows a reference slot by offering the kinds it accepts. A node list is a union of about twenty branches instead, with the real kinds one level further down.
- **A closed set.** Another module cannot add a node. It can only hide behind `composite`.
- **Wrappers that say nothing.** This repository's manifests hold over 500 `composite` nodes.
- **The same defect nearby.** Navigation entries (`type: page | link | group | menu`) and the columns of a `list` node (`type: value | time`) are told apart the same way.

Writing nodes as kinds is not possible today, because a kind reads only the CEL roots it names itself:

```yaml
kind: Ui.QueryView
query: !ref summary
content:
  - { kind: Ui.Value, value: !cel "data.totalHours" }   # `data` is bound by the query view, not by Ui.Value
```

`Ui.Value` would have to list every root any container of `ui` binds, and so would every other kind that can stand in a tree, in every module. Destinations carry such a list already, and it has drifted: the docs say a destination in `onFailure` reads `error`, and `Ui.Destination` does not list it.

## Constraints

None.

## Surface

**Added**

*Kinds and shapes of `ui`*

- `Ui.Element` — abstract: anything that can stand in a node tree.
- `Ui.Box`, `Ui.Stack`, `Ui.Columns`, `Ui.Text`, `Ui.Badge`, `Ui.Link`, `Ui.Menu`, `Ui.Tabs`, `Ui.Image`, `Ui.Svg`, `Ui.Value`, `Ui.Time`, `Ui.Markdown`, `Ui.List`, `Ui.Button`, `Ui.Bar` — one kind per node type of the same name.
- `Ui.CommandButton` — was `type: command`.
- `Ui.QueryView` — was `type: query`.
- `Ui.Placement` — `element`, `style`, `when`, `visible`, `fill`: places an element that does not take these keys itself.
- `Ui.Time.to` — draws a time as a link, as a `time` list column does today.
- `Ui.ListColumn` — shape: `header`, `content`, `visible`, `style`.
- `Ui.MenuItem` — shape: `text`, `to`, `style`, `when`, `visible`.
- `Ui.AsideAction` — shape: `text`, `to`, `button`, `style`, `when`, `visible`.
- `Ui.NavigationEntry` — abstract: one entry of a navigation tree.
- `Ui.NavigationPage`, `Ui.NavigationLink`, `Ui.NavigationGroup`, `Ui.NavigationMenu` — one kind per entry type.
- `Ui.NavigationEntryAnswer` — shape: what a navigation entry answers.
- `delivery` — `static`, `dynamic` or `deferred`, in the answer of an element and of a navigation entry: whether the answer may differ on another delivery.
- `reason` — text beside it: why a `deferred` answer cannot be drawn yet.

*Code exports of `@telorun/ui`*

- `prepareElements`, `PreparedElements` — prepares and delivers the elements of a slot; what it answers.
- `ElementInstance`, `ElementInputs`, `ElementRequest`, `ElementAnswer`, `Delivery`, `ElementPlacement`, `PreparedElement` — types of what an element's controller implements.
- `prepareElement` — optional method of an element's instance.
- `prepareEntries`, `PreparedEntries` — prepares and delivers the navigation entries of a slot; what it answers.
- `EntryInstance`, `EntryPlacement`, `PreparedEntry`, `EntryAnswer` — types of what a navigation entry's controller implements.
- `prepareEntry` — optional method of a navigation entry's instance.
- The controller of each kind above, by which its definition names it.

*Diagnostics*

- `ERR_UI_DELIVERY_DEFERRED` — runtime: an element or entry that cannot be drawn yet stands in a tree resolved once, or answers so for a request.
- `UI_NODE_IS_KIND` — migration warning: nodes, list columns, menu items and aside actions.
- `UI_NAVIGATION_ITEM_IS_KIND` — migration warning: navigation entries.

**Changed**

- `x-telo-context-from-referrer` — takes `"*"`, on the `additionalProperties` of an `x-telo-context`.
- `x-telo-context-from-referrer` — stops, named and `"*"`, at a holder whose contract, or whose `inputs:`, drops the input of that name: `CEL_UNKNOWN_IDENTIFIER` at the read.
- `x-telo-context` — its `additionalProperties` may hold `x-telo-context-withheld`, and is inherited through `base:`.
- `migrations.<CODE>.rules[].move` — a destination may be `""`, the whole node.
- `TEMPLATE_TARGET_MISMATCH` — also covers a template's `invoke:` / `provide:` with no `result:`, and the inputs handed on with no `inputs:`.
- `Ui.Node` — a reference slot on `Ui.Element`, no longer a union on `type:`.
- `Ui.NavigationItem` — a reference slot on `Ui.NavigationEntry`, no longer a union on `type:`.
- `Ui.Composite`, `Ui.Pane` — extend `Ui.Element` and inherit its input, `{ request?, roots? }`.
- `Ui.Pane` — answers `assets`.
- `Ui.Effect`, `Ui.Destination`, `Ui.Toast` — read every root in scope where they are written.
- `Ui.Aside.actions` — a list of `Ui.AsideAction`.
- `Ui.SpecNode`, `list` branch — a column is `{ header, content, visible?, style? }`.

**Removed**

- `type:` on every authored node, list column, menu item, aside action and navigation entry; `composite` and `pane` with it.
- `RequestNodes`, `EvaluatedNode`, `AuthoredNode` — exports of `@telorun/ui`, replaced by `prepareElements` over the elements a slot holds.
- `RootShapes` — export of `@telorun/ui`, replaced by `ElementPlacement`'s `roots`.
- `deliveredMenu`, `placed`, `presented`, `withDestinations`, `placedMutationCall` — exports of `@telorun/ui`; the built-in elements do this, and `prepareElements` delivers them.
- `deliveredNavigation` — export of `@telorun/ui`, replaced by `preparedNavigation` and `navigationFor`.
- `paneAssets`, `PaneAnswer` — exports of `@telorun/ui`, replaced by the `assets` of an answer and `ElementAnswer`.
- `PaneInputs`, `PaneRequest` — types of `@telorun/ui`, replaced by `ElementInputs` and `ElementRequest`.
- The `assets` reading of an element and a navigation entry — the files are in the `assets` of the answer.

## Vocabulary

+0 −0, two terms widened.

**`x-telo-context-from-referrer: "*"`**

- **Need:** the second manifest of the Problem. `Ui.Value` reads `data`, which the kind holding it binds.
- **Cheaper options, and why each loses:**
  - **Existing vocabulary:** a named `x-telo-context-from-referrer` covers one root, so each kind repeats a list that grows with every container.
  - **A module:** scope is decided by the analyzer and no module can supply it.
  - **Widening an existing term:** this is that option.
  - **Replacing one:** the named form stays, since a rename (`values` from `row`) and a fallback type for an unplaced resource cannot be said with `"*"`.
- **Future uses:**
  - `Dashboards.TextPanel` reading the dashboard's `parameters` root without listing it.
  - An `HttpDispatch` response part, written as a kind, reading its route's `request` and `result`.
- **Editor:** completion offers every root bound at all of the resource's placements, and hover shows the type and the kind binding it. Both come from the existing scope query, which is extended to answer names read through `"*"`.

**`move: { <member>: "" }` in a library migration**

- **Need:** `{ type: composite, ref: X }` must become `X`. Published modules hold that spelling and cannot be edited.
- **Cheaper options, and why each loses:**
  - **Existing vocabulary:** every operation is positional inside the matched node, so the best result is a wrapper around `X` that stays in every author's file for good.
  - **A module:** migrations run before any controller exists.
  - **Widening an existing term:** this is that option; `""` is already the JSON Pointer for the whole value.
  - **Replacing one:** no existing operation becomes unnecessary.
- **Future uses:** a library dropping a wrapper it no longer needs, such as `cache: { store: !ref memory }` becoming `cache: !ref memory`.
- **Editor:** the migration's warning and its quick fix come from the existing migration reader. Nothing is drawn: a migration is written by a library author as text.

## Impact

- **Performance:** None measured per request, at boot or in `telo check` on a page set of about 885 nodes converted in a throwaway prototype; memory at the first page was 5–22% higher, since each node is a resource.
- **Complexity:** one prepare/deliver contract replaces the walk over node types in `ui`; the analyzer gains one wildcard in its scope rule and one whole-node case in its migration rules, each with a Rust twin where Rust reads the term.

## Solution

### What an author writes

A node is a kind, written inline or referenced. The page of the Problem becomes:

```yaml
children:
  - { kind: Ui.Text, text: Projects, style: heading }
  - kind: Ui.QueryView
    query: !ref summary
    content:
      - { kind: Ui.Value, value: !cel "data.totalHours" }
  - { kind: Ui.Listing, source: !ref projectSource }
  - { kind: Ui.Placement, element: !ref recentActivity, style: muted }
```

- **Any element fits any node slot**, whichever module declares it. A listing, a form, a navigation bar and a text are placed the same way.
- **Placement keys.** `when`, `visible` and `fill` are fields of all eighteen node kinds, and `style` of all but `Ui.Tabs`. Every other element takes none of them and is wrapped in `Ui.Placement` when it needs one. A placement means what a `composite` node with those keys means today: its style merges into the element's, `fill` moves onto it, and an element whose `when` is false is not called.
- **List columns.** A column's `content` is any node over `row`, so a cell can hold a badge, a link, a button or another module's component. A column with no `header` takes the title the model gives the value its content draws.
- **Menu items, tabs and aside actions** stay data, because each has one form. Menu items and aside actions only lose `type:`.
- **Navigation entries** are kinds under `Ui.NavigationEntry`. They are not elements: they answer data that a header, a column or a tab bar draws. The rules on an untitled page, a page with path variables and a router without navigation move onto the kind holding the field.

After this change no authored `type:` discriminator is left in `ui`. `Ui.SpecNode`, the document a renderer receives, keeps its `type:` and stays closed.

### Which roots a node reads

`Ui.Element` declares the scope once, for every kind extending it:

```yaml
x-telo-context:
  type: object
  additionalProperties:
    x-telo-context-from-referrer: "*"
    x-telo-context-withheld: a node reads only the roots bound where it is placed
```

- **Meaning.** Each name an expression reads that nothing at the site binds is read as if it were declared with a named `x-telo-context-from-referrer` and the keys beside `"*"`.
- **What travels.** Only roots bound by `x-telo-context` regions covering the slot. `variables`, `secrets`, `resources`, `self`, `steps`, `clock` and an environment's own context never travel, so a library's node always reads its own module's values.
- **Own bindings win.** A name a covering region of the kind declares shadows the inherited one, innermost first.
- **Eval modes hold.** The scope is read at the site's own mode. `x-telo-context-eval` beside `"*"` limits which modes inherit.
- **A misspelled root is always an error.** `x-telo-context-withheld` is mandatory beside `"*"`; without it, or with `"*"` anywhere else, the definition is `CONTEXT_FROM_REFERRER_INVALID`.
- **Each placement is judged separately.** A finding only some placements cause names them. A free root of a resource nothing references is refused, so a library exports a kind where it wants a parameterised node, not an instance.
- **It passes through** every kind that carries `"*"`, inline and `!ref` alike, and stops at one that does not. An entry of a template body inherits from its sibling entries, never from the consumer. The entry `invoke:` names is also refused what its kind withholds.
- **A kind with `base:` inherits this too:** what a parent says of undeclared roots passes through `base:`, its named bindings do not. A named binding beneath such a kind keeps its own type where nothing further out binds or withholds the root.
- **A barrier.** `x-telo-context-withheld` alone in the same position refuses every other name. A slot whose tree is drawn over its own roots only, such as a form's answer, declares it.
- **At creation** the kernel accepts a delegated or accessor root under `"*"` that is no kernel root, so what `telo check` accepts also boots.

`Ui.Composite` declares `request` withheld and limits inheritance to the values a browser reads, since it is resolved once. `Ui.Effect` declares `"*"` for destinations and toasts, whose hand-written lists are deleted; `error` then reads in `onFailure`, as documented. Fields a request may compute (`when`, `text`, `style` and the like) keep a `request` region on the field itself.

### What an element implements

| Abstract | Called with | Answers | Resolved |
| --- | --- | --- | --- |
| `Ui.Element` | `request?`, `roots?` | `node?`, `assets?`, `delivery?`, `reason?` | as its answer says |
| `Ui.Composite` | `request?`, `roots?` | `node?`, `assets?`, `delivery?`, `reason?` | as its answer says; `static` when left out |
| `Ui.Pane` | `request?`, `roots?` | `node?`, `assets?`, `delivery?`, `reason?` | as its answer says |

`assets` is every file any node it can answer names, whatever the request.An element called through `invoke` alone is called once with no request while its holder prepares it. That answer's files are the ones served, and its `delivery` says the rest. `static`: the answer stands, and the element is not called again. `dynamic`, or absent: it is called again for each request; the first answer is drawn where the tree is resolved once. `deferred`: it cannot be drawn yet, for the `reason` given; it is called for each request, and is `ERR_UI_DELIVERY_DEFERRED` at start in a tree resolved once.

`ui`'s own elements answer `static` when every expression reads only what never changes, and `deferred` when any other expression fails on that first call. A failing expression over what never changes fails the holder at start.

- `roots` maps each root bound at the placement to its JSON Schema.
- `invoke` is the whole contract. A templated kind or one in another language writes nothing more.
- An instance may also implement `prepareElement`, called once per placement. It answers what delivers the node for a set of bindings, the files and request headers it needs, whether it depends on the request at all, and the title of the value it draws.
- `prepareElements` is what a holder calls. It uses `prepareElement` where there is one and adapts `invoke` elsewhere: called by the rule above and passed only the members the contract declares. It names no kind.
- Each element evaluates its own fields in its own module's context, never the holder's.
- A request is one walk over the prepared tree. Subtrees that do not read the request are answered from preparation, and each delivered node is validated once.
- Each navigation entry implements `invoke` and may implement `prepareEntry`, on the same terms.

### Migration

Every old spelling is rewritten at load, published modules included, and written back by `telo migrate`.

- A node, menu item or aside action drops `type:`; a node takes the kind instead.
- `{ type: composite, ref: X }` and `{ type: pane, ref: X }` become `X`. One carrying `style`, `when`, `visible` or `fill` becomes a `Ui.Placement`.
- A list column moves `value`, `to`, `relative` and `timeZone` under `content`, as `Ui.Time` for `type: time` and `Ui.Value` otherwise.
- A navigation entry takes its kind.

A `move:` to `""` replaces the matched node by the moved value as written, comments and tags kept. It is the only change besides `remove:` its rule may make (`SCHEMA_VIOLATION` at the library otherwise), and a member neither removed nor moved is `MIGRATION_FAILED`, so nothing is dropped silently. The value is then migrated as one written there, its own library's migrations included. The existing `UI_DATA_REPLACED` rule on nodes gains `kind: false`, so it stays disjoint from the new shape and an old `Ui.Data` page passes through both. An inline `Ui.Data` under a `composite` becomes one `Ui.QueryView` carrying the node's placement keys; any other becomes a `Ui.View` holding one.

Inside a node with no `kind:` at a reference slot, an own kind's inline declaration is migrated first, so a rule reading it with `before` finds it.

The ids of inline queries, mutations and forms change, because they are built from the path. Nothing a browser stores is keyed by them.

### Other plans

- `2026-11-05-ui-grid-node.md` depends on this plan: `type: grid` becomes `Ui.Grid`, its cells stay data and their `content` is a node.
- `2026-12-15-visual-page-canvas.md` depends on this plan: its palette for a page reads only the kinds a slot accepts.
- `2026-12-25-dashboards.md` reaches it through the grid plan; its placements become the elements themselves.
- Every other draft showing an authored `type:` node is respelled, with no dependency.

### Documentation and release

- `ui`'s docs: nodes, composites, panes, navigation, presses, page layout, split view and the code exports; `ui-react`'s where they show a page.
- The guides on referrer-typed bindings and manifest migrations, the diagnostics reference, `docs/authoring-primer.md`, the hub guides `build-ui` and `design-library`, and the `CLAUDE.md` of each package changed.
- Every kind has a searchable description, and what is now a comment on a union branch becomes a field's title or description.
- Every manifest in the listed packages is written in the new spelling, with a migration fixture per code.
- The entry on building screens in `docs/guides/what-you-get.md` says that another module's elements stand anywhere a built-in one does.
- A changelog fragment per released unit, and a measured `telo release floor` for every module that adopts the new spellings.

### Verify

**Scope**

- `Ui.Value` reads `data` in a query view, and `row` and `data` together in a list inside one.
- `data.scor` is reported at its own line; a misspelled root and a root bound nowhere are refused with the withheld message, inline and by `!ref`.
- An element exported by a library and placed twice, once where the root is not bound, is refused at that placement only.
- `request` inside a composite is refused with the composite's reason, and a root outside a form's answer is refused in it.
- A library's element reading its own `variables` draws its module's value.
- Each refusal and each accepted case agrees between `telo check` and boot in `tests/check-run-agreement.yaml`.
- `{ kind: Acme.Price, amount: !cel "data.total" }`, a `base:` kind in a holder binding `data`, is accepted and boots where `amount` is delegated; with no `x-telo-eval` it is refused, saying `amount` is evaluated once, when the resource is created.
- A `base:` card over `Ui.Stack` declaring no scope draws an element reading `data` inside a `Ui.QueryView`.
- `base:` over `base:` inherits the scope; a barrier or `additionalProperties: false` of the kind's own stops it.
- Completion inside a node offers the roots of its placements; hover names the kind binding one.

**Elements**

- A fixture module's element, once with only `invoke` and once with `prepareElement`, stands in a page, a tab and a query view with no change to `ui`.
- A badge and another module's composite draw in a list cell over `row`; a cell whose content is not delivered leaves its column out.
- A navigation entry kind from a fixture module draws in the header, the column and the tab bar.
- `style` on a composite that declares none is `SCHEMA_VIOLATION`.
- Validations per request equal the nodes delivered, at depth 3 and at depth 30, and a page reading nothing of the request evaluates nothing on the second one.
- The rule on a page no router holds still finds a page named in an inline navigation entry.

**Migration**

- For every combination of `style`, `when`, `visible` and `fill`, the page document equals the one the old spelling served, ids and digests aside; so do all pages of `examples/ui-gallery`.
- `ref` as a `!ref`, an inline declaration, an `!if` of the two, and another library's kind with migrations of its own; a node with an unknown key is `MIGRATION_FAILED`.
- The published `crawl-ui` loads unchanged, and a second `telo migrate` changes nothing.
- The Rust reader accepts a library declaring `move:` to `""`, and refuses what the Node one refuses.

**Scale and look**

- `telo check`, boot, request time and memory measured at about 900 and 5,000 nodes grow linearly, and generated names 30 levels deep stay within every limit that reads them.
- Converted screens are drawn in a browser under both built-in themes, and `UiReactConformance.CheckTheme` passes.

## Decisions

- **Every node is a kind, leaves included.** Making only containers kinds would keep the `type:` union, and another module still could not add a leaf.
- **`"*"` is declared by the kind that reads, not by the slot.** Only the kind knows whether its controller can carry any root, and a rule on the slot would make naming an inline node change what it reads.
- **No single conventional root such as `item`.** Two nested containers would hide each other's.
- **`Ui.Node` and `Ui.NavigationItem` keep their names.** A removed shape cannot be a migration's target, so published modules would stop loading.
- **`Ui.Composite` and `Ui.Pane` stay.** No migration can rewrite a kind another library names in `extends:`, and a composite withholds `request` and defaults to `static`; an element does neither.
- **`Ui.Element` takes an optional `request`, composites included.** Whether content reads it is the page author's choice, made after the library is published; a composite accepts it and withholds the root.
- **Placement keys are not on the abstract.** Another module's element would accept `style` and ignore it, with nothing to report.
- **`Ui.Placement`, not a `Ui.Box`.** A box around an element neither restyles nor fills it, so migrated pages would look different.
- **`invoke` alone is enough, `prepareElement` is the fast path.** With `invoke` only, a tree would be validated again at every level of every request.
- **List columns hold a node, not column kinds of their own.** A second set of kinds would repeat every way an element already draws a value.
- **Navigation entries move in the same change.** They have the same defect, and leaving them would cost their authors a second respelling. This replaces the router plan's choice to tell entries apart by `type:`; its menu stays a variant of its own, `Ui.NavigationMenu`.
- **Another module's browser component gets no way to draw child nodes over a root it binds.** `ui_react-1` has none today, and it would fix a permanent browser contract with nothing yet to hold it to. The host object can gain it later without a break.
- **After the router, before the grid, the canvas and dashboards.** Each of those would otherwise build on the union this plan removes.

## Complete example after the change

`Stars` is an invented library exporting a browser component that takes a number.

```yaml
kind: Telo.JsonSchema
metadata: { name: Review }
schema:
  type: object
  required: [author, score]
  properties: { author: { type: string, title: Author }, score: { type: number } }
---
kind: Telo.JsonSchema
metadata: { name: Product }
schema:
  type: object
  required: [name, score, reviews]
  properties:
    name: { type: string }
    score: { type: number }
    reviews: { type: array, items: { $ref: "telo://Self/Review" } }
---
kind: Ui.Page
metadata: { name: product }
path: /product
title: Product
children:
  - kind: Ui.QueryView
    query: { kind: Ui.Query, model: !ref Product, url: /api/products/42 }
    content:
      - { kind: Ui.Value, value: !cel "data.name", style: title }
      - { kind: Ui.Component, component: !ref Stars.stars, props: { value: !cel "data.score" } }
      - kind: Ui.List
        rows: !cel "data.reviews"
        columns:
          - content: { kind: Ui.Value, value: !cel "row.author" }
          - header: Score
            content:
              kind: Ui.Component
              component: !ref Stars.stars
              model: !ref Review
              props: { value: !cel "row.score" }
  - kind: Ui.Placement
    element: !ref recentActivity
    style: muted
    when: !cel "request.lang == 'en'"
```

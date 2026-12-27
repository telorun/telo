---
status: draft
priority: low
depends-on: []
packages: [modules/ui, modules/ui-react, examples/ui-gallery, apps/hub, apps/authoring-agent, docs]
refinement: not-ready
---

# Conditions on the viewer's screen

## Problem

A screen cannot change what it draws by the device it is on. `compactBelow` switches the renderer's own pieces — surfaces become drawers, the navigation a menu or tab bar, a listing its `compact` layout — but an author's own nodes have no such switch: a page cannot show a short summary on a phone and a full breakdown on a desk, add a side panel only on a wide screen, or draw a dark-scheme logo in dark mode. The server cannot decide it either: a node's `when` runs per request, where the viewport is unknown.

Home Assistant's `screen` condition takes a media query string per card. A string media query is opaque to static analysis; a fixed set of typed facts is not.

## Constraints

None.

## Surface

**Added**

- CEL root `viewport` — in scope at every site delegated to `Ui.Renderer` (`visible`, `enabled`, `Ui.BoundText` values, `value` / `list` nodes), beside `clock` and `locale`.
- `viewport.compact` — whether the renderer's compact layout applies.
- `viewport.width` — the viewport's width in whole CSS pixels.
- `viewport.prefersColorScheme` — `light` or `dark`, the colour scheme the viewer prefers.
- `modules/ui/conformance/viewport.json` — the vectors every renderer passes for the root.

**Changed**

- `Ui.Renderer` `context` — every renderer now supplies `viewport`.

**Removed**

None.

## Vocabulary

`+1`

- **`viewport`** (a CEL root of the `ui` module's `Ui.Renderer` environment, not a core root).
  - **Need**: the Problem's page — a summary shown with `visible: !cel "viewport.compact"`, a breakdown with `!cel "!viewport.compact"`, a side panel with `!cel "viewport.width >= 1200"` and a logo with `!cel "viewport.prefersColorScheme == 'dark'"` — cannot be written without a root holding the viewer's screen.
  - **Cheaper options lose**: existing vocabulary — `clock` and `locale` carry no screen facts, and `when` runs per request where the viewport is unknown; a module — it is one, the `ui` module's own environment; widening an existing term — `locale` is fixed per document and says nothing of layout, so adding size and scheme to it would make "locale" mean "everything about the viewer"; replacing one — nothing covers it; a media-query string — opaque to the checker.
  - **Future uses**: a `list` node dropping its secondary columns below a width of the author's own (a column's `visible: !cel "viewport.width >= 900"`); an `enabled` condition holding a drag-to-reorder action off on compact screens with a reason (`enabled: [{ condition: !cel "!viewport.compact", message: Reorder on a wider screen }]`).
  - **Editor**: completion and hover for `viewport.` and its three members, in VS Code and studio's CEL field, read the analyzer's scope at the delegated site, which already includes the environment's `context` roots once the members are in `Ui.Renderer`'s `context` schema with a description each. No editor code changes; no test pins completion of an environment root today, so the plan adds one in `packages/ide-support`.

## Impact

**Performance**: nothing on the init loop, server-side CEL or resource resolution; in the browser, one resize listener and one `prefers-color-scheme` listener per page, during a resize every drawn site reading `viewport` — including those reading only `compact` — is re-evaluated once per animation frame, and redrawn only when its result changes.

**Complexity**: one inline member of `Ui.Renderer`'s `context`; one viewport store in the renderer beside `clock`'s, which the renderer's own compact slots now read too (replacing their current hook, so they also paint right first); one conformance file; one editor test; docs. Nothing in the analyzer.

## Solution

**A third root of `Ui.Renderer`.** `viewport` joins `clock` and `locale` in the `context` of `Ui.Renderer`, the `Telo.CelEnvironment` every delegated site evaluates in, as a closed object written inline in the `ui` module with every member required. It is therefore in scope wherever a condition or delegated value is written — a page's own children, inside a `query` node's `content`, a composite declared as its own resource, an `enabled`, a `Ui.BoundText` value, a `value` or `list` node — with no analyzer change and no change to the rule that a root is in scope only where something binds it.

| Member | Type | Is |
| --- | --- | --- |
| `compact` | boolean | the viewport is narrower than the renderer's one compact breakpoint — in `UiReact.App`, `compactBelow` |
| `width` | integer, ≥ 0 | the layout viewport's width in CSS pixels, scrollbar included, as a media query's `width` counts it, rounded down — so `viewport.width < N` agrees with the media test for every integer `N` |
| `prefersColorScheme` | `light` \| `dark` | the colour scheme the viewer prefers (`prefers-color-scheme`), not the scheme a theme draws |

`prefersColorScheme` is the viewer's preference, which the default and Radix themes draw (both declare `color-scheme: light dark` and follow it). An app that picks its palette per request — a `UiReact.App.tokens` entry chosen by `when` on a cookie — conditions its logo with `when` on the same request fact; `conditions.md` shows that recipe. The name `colorScheme` stays free under `viewport` for the scheme actually drawn, should a viewer scheme choice ever define one.

**Refusals reuse the checker's codes.** `viewport.widht` is `CEL_UNKNOWN_FIELD`; `viewport` in a `when` (evaluated per request on the server) is `CEL_UNKNOWN_IDENTIFIER`, with the hint that `Ui.Renderer` supplies it at the fields delegated to it — as `locale` is today. No code is added.

**Behaviour.** The renderer keeps one viewport store, measured before the first render, so the first paint already shows the right branch; its own compact slots read the same store, so a navigation drawer and an author's node swap in the same frame. Tracking is per root, as for `clock`: any change to `viewport` — a resize, a scheme change — re-evaluates in one batch every drawn site reading the root, at most once per animation frame, and redraws a site only when its result changes. A site under hidden content is not evaluated until drawn, and no batch runs while the document is hidden, exactly as `clock`'s ticks. Content a condition hides stays mounted, keeps its state and starts no request, as every `visible` does; two alternatives both stay mounted, at the cost of their memory.

On the wire a delegated expression reading `viewport` is the same `{ expression, location?, chain? }` as any other; the spec needs no new shape. `modules/ui/conformance/viewport.json`, mirroring `clock.json`, pins the tracking scenarios on a fake viewport (a continuous resize across a threshold, many sites in one frame, hidden content, a hidden document) and each member's meaning: `compact` against a breakpoint given in CSS pixels (converting `compactBelow`'s `rem` and `em` stays a `ui-react` test), `width` rounded down from a fractional media width and delivered as a CEL integer (`viewport.width == 1200`, `viewport.width / 2 == 600`), and `prefersColorScheme` from the system preference.

**Before / After.** Before, none of the Example's conditions can be written: a page shows its breakdown on a phone or not at all, and a logo has one colour on every scheme. After, `visible: !cel "viewport.compact"` on a summary and `!cel "!viewport.compact"` on the breakdown draw one or the other, a side panel appears at `viewport.width >= 1200`, and the dark logo follows the viewer's preferred scheme.

## Decisions

- **Typed members, not a media query string.** A media query cannot be type-checked; three named facts cover what an author's own nodes need from the screen — size and scheme. Rejected: `screen: "(min-width: 768px)"`. Rejected: `pointer` and `reducedMotion` (and `hover`, which follows from `pointer`) — touch-target size and motion are adaptations of the renderer's own controls and animations, which follow the platform through the theme; as author conditions they could only duplicate stateful subtrees. A member is added later without breaking anything.
- **`width` stays beside `compact`**: `compactBelow` is the one breakpoint the renderer has, set on the App where an expression cannot read it, and `width` is the only way an author draws at another. It is an integer because breakpoints are written as integer literals.
- **Bound in `Ui.Renderer`'s `context`, not on the condition shape.** The renderer's context already puts `clock` and `locale` in scope at every delegated site. Rejected: an accessor-only binding in a region on `Ui.Condition` — a condition is a delegated value, not an accessor site, and that binding would need a new region walk and an exception to the scope rule while still missing `value` nodes and `Ui.BoundText`. Rejected: an exported `Ui.Viewport` shape, which nothing but the context would reference.
- **Per-root tracking, not per member.** A compound expression has no per-member read set on the wire, and `clock` already sets the per-root contract. Rejected: re-evaluating only the conditions reading the changed member.
- **`prefersColorScheme` is the viewer's preference, named for it.** It is what both shipped themes draw, and its change is observable. Rejected: reading the root element's `color-scheme` to follow a viewer-chosen scheme — no such choice exists, both themes set `light dark` so the branch would never apply, and the browser fires no event when the root's `color-scheme` changes. Rejected: calling the member `colorScheme`, which promises the drawn scheme and is wrong wherever an app picks its palette per request. Rejected: dropping the member, which leaves the dark logo unwritable for the apps whose theme follows the preference.
- **Browser-side only.** A per-request `when` cannot know the viewport, and guessing it from the user agent is wrong for every resized window. A node hidden by viewport is still delivered, so this is never a way to keep content from a viewer.

Bookkeeping: docs (`ui` `conditions.md` — the roots section and table become `clock`, `locale` and `viewport`, with `prefersColorScheme` stated as the viewer's preference and the per-request palette recipe; `nodes.md`; `ui-react` `app.md` § `compactBelow` naming `viewport.compact`); the conformance file and its README row; an `packages/ide-support` test that completion and hover at a delegated site offer `viewport`'s members; a `viewport` section on the gallery's conditions page (`examples/ui-gallery/pages/conditions.yaml`) with a page-document test; the hub `build-ui` guide's condition paragraph (within its 32768-byte bound), the primer, and `modules/CLAUDE.md`'s `context: { clock, locale }`; the ledger's "Screens that follow their data" entry extended with the viewer's screen; `Added` fragments for `ui` and `ui-react`; `requires:` floors measured with `telo release floor` for the manifests that write `viewport`.

## Verify

- `viewport.compact` type-checks in `visible` on a page's own child, inside a `query` node's `content`, inside a composite declared as its own resource, in an action's `enabled`, and in a `Ui.BoundText` value — with no analyzer change.
- `viewport.widht`, `viewport.pointer` and `viewport.colorScheme` are `CEL_UNKNOWN_FIELD`; `viewport` in a `when` is `CEL_UNKNOWN_IDENTIFIER` — each refused by `telo check`.
- Typing `viewport.` in a `visible` field offers `compact`, `width` and `prefersColorScheme`, each with its description on hover (the last read as the viewer's preference), in VS Code and in studio.
- Two nodes conditioned on `viewport.compact` swap when the window crosses `compactBelow`, without a request, without unmounting either, and in the same frame as the App's navigation turns into its compact form; a cold load at phone width paints the phone branch and the compact navigation first.
- A node under `viewport.width >= 1200` redraws once when a continuous resize crosses 1200, and at most one evaluation batch runs per frame.
- An `image` under `viewport.prefersColorScheme == 'dark'` appears when the viewer's preference turns dark under the default theme, with no reload.
- The renderer passes `modules/ui/conformance/viewport.json`.

## Example

```yaml
kind: Telo.Application
metadata: { name: TaskBoard, version: 1.0.0 }
lang: en
imports:
  Http: ../../modules/http-server
  Ui: ../../modules/ui
  UiReact: ../../modules/ui-react
ports: { http: { env: PORT, default: 8080, protocol: http } }
targets: [!ref boardServer]
---
kind: Ui.Page
metadata: { name: board }
path: /
title: Board
children:
  - kind: Ui.Image
    src: https://acme.example/brand/logo-light.svg
    alt: Acme
    visible: !cel "viewport.prefersColorScheme == 'light'"
  - kind: Ui.Image
    src: https://acme.example/brand/logo-dark.svg
    alt: Acme
    visible: !cel "viewport.prefersColorScheme == 'dark'"
  # A phone gets one line; a desk gets the breakdown.
  - kind: Ui.Text
    text: 12 open, 3 overdue
    visible: !cel "viewport.compact"
  - kind: Ui.Stack
    visible: !cel "!viewport.compact"
    children:
      - { kind: Ui.Text, text: Open tasks, style: heading }
      - { kind: Ui.Text, text: "Design: 5 open, 1 overdue" }
      - { kind: Ui.Text, text: "Build: 4 open, 2 overdue" }
      - { kind: Ui.Text, text: "Review: 3 open" }
  # A breakpoint of the author's own, wider than compactBelow.
  - kind: Ui.Stack
    visible: !cel "viewport.width >= 1200"
    children:
      - { kind: Ui.Text, text: This week, style: heading }
      - { kind: Ui.Text, text: 7 tasks closed, style: muted }
      # Any delegated value reads the root, not only a condition.
      - kind: Ui.Text
        style: muted
        text:
          text: "Drawn {$width} pixels wide."
          values: { width: !cel "viewport.width" }
---
kind: UiReact.App
metadata: { name: boardUi }
title: Board
theme: !ref UiReact.defaultTheme
compactBelow: 48rem
pages: [!ref board]
---
kind: Http.Server
metadata: { name: boardServer }
listen: { port: !cel "ports.http" }
mounts:
  - { path: /, mount: !ref boardUi }
```

Refused by `telo check` before the app runs — a misspelt member, and the viewport read on the server:

```yaml
kind: Telo.Application
metadata: { name: TaskBoard, version: 1.0.0 }
lang: en
imports:
  Http: ../../modules/http-server
  Ui: ../../modules/ui
  UiReact: ../../modules/ui-react
ports: { http: { env: PORT, default: 8080, protocol: http } }
targets: [!ref boardServer]
---
kind: Ui.Page
metadata: { name: board }
path: /
title: Board
children:
  # CEL_UNKNOWN_FIELD on `widht` — viewport is a closed object.
  - kind: Ui.Text
    text: This week
    visible: !cel "viewport.widht >= 1200"
  # CEL_UNKNOWN_IDENTIFIER — ('viewport' is supplied by 'Ui.Renderer', at the fields delegated to it.)
  - kind: Ui.Text
    text: 12 open, 3 overdue
    when: !cel "viewport.compact"
---
kind: UiReact.App
metadata: { name: boardUi }
title: Board
theme: !ref UiReact.defaultTheme
pages: [!ref board]
---
kind: Http.Server
metadata: { name: boardServer }
listen: { port: !cel "ports.http" }
mounts:
  - { path: /, mount: !ref boardUi }
```

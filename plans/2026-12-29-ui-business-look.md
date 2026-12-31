---
status: done
priority: high
depends-on: []
packages: [modules/ui, modules/ui-react, modules/ui-react-radix, modules/ui-react-conformance, modules/crud-ui, examples, starters, apps/hub, docs]
refinement: not-started
---

# Screens that look finished: spacing, one title, cards and a business theme

## Problem

An agent that follows the `build-ui` guide to the letter gets a screen that looks unfinished. A small CRM written that way, rendered at 1280×800 with `UiReact.defaultTheme`, shows:

**The title twice.** `Ui.Page` draws no heading (since `ui-react` 0.14.0), and the guide says to write one as `Ui.Text` of style `title`. The same page opened with `Ui.OpenPage` also gets a `surface-title`: the page's `title`, else the label of what opened it. A "New customer" dialog therefore says "New customer" twice. Leaving the written title out, as `examples/todo-app` does on its form pages, leaves the page with no heading at its own address. Nothing in the manifest shows the second title.

**Spacing that is missing or too small.**

- `surface-body` and `query` have no gap: a title touches the label under it.
- `Ui.Box` has no padding, gap or frame, and no element draws a framed section, so KPI tiles and sections are bare text.
- A heading has 16px above and below, so it belongs to neither section.
- Table cells have 8px, dialogs 16px, and the application header is 40px tall.
- A `Ui.Button` or `Ui.Badge` in a page or a stack is as wide as the page: "Connect Google" in `examples/report-console` is 1024px wide.
- The square corners of a dialog's action footer stick out of the rounded dialog.
- The create button takes a line of its own although the filter row has room.

**Things drawn that the manifest does not say.** Surface titles, Save and Cancel, the pager and its count, a filter bar's Reset, and one filter, field and column per property. `CrudUi.Admin` always offers delete and has no key to turn it off.

**A theme with no character.** Every colour but the three status ones is a pure grey, the accent is near-black, the background equals the surface so nothing has depth, and the first chart series is black while others reuse the status colours. The theme names the `Geist` typeface and ships no face, so the text falls back to whatever the machine has.

## Constraints

None.

## Surface

**Added**

- `Ui.Card`: an element drawing a padded, framed section: `children` (required), `press`, `style`, `when`, `visible`, `fill`.
- `stat` in `style` of `Ui.Text`, `Ui.Value` and `Ui.Time`: one large figure, such as a KPI.
- `Ui.TextStyle`: the named shape those three take: the names every `style` takes, and `stat`.
- `spacing.css`: a stylesheet every application serves after `renderer.css`, holding the spacing rules.
- `--ui-react-flow-gap`, `--ui-react-heading-above`, `--ui-react-heading-below`, `--ui-react-subtitle-above`, `--ui-react-block-above`: the measures a theme gives the renderer's spacing rules.
- `delete` on `CrudUi.Admin`: whether each record offers a confirmed delete, in the shape of `Ui.Listing.delete`; `false` when omitted.
- `card` node type in the page document: what `Ui.Card` answers.

**Changed**

- `data-telo-part="card"`: the `Ui.Card` element; it was one record of `Ui.CardLayout`.
- `data-telo-part="card-item"`: the new name of the part drawing one record of `Ui.CardLayout`.
- `ui_react_layouts-3`: the generation of the listing layout contract, was `ui_react_layouts-2`, because of the renamed part.
- `data-telo-part="surface-title"`: on an opened page, drawn only when the page holds no text of style `title`.
- `data-telo-part="listing-toolbar"`: the create button joins the filter row under every placement that draws its controls above the content, not only folding ones.
- `overflow-y` on `table-frame`, `markdown-table-frame`, `markdown-code-pre` and `board-layout`: reserved, so `CheckTheme` reports a theme declaring it (`overflow-x` too on `board-layout`).
- `UiReact.defaultTheme`: new token values, light and dark, and new spacing.
- `theme` of `ui-react-radix`: the same spacing.
- `data-series` 1 to 7: fixed chart colours in both themes, no longer the status colours.
- `CrudUi.Admin`: offers no delete unless `delete` is written.

**Removed**

- `Geist` and `Geist Mono` from the font stacks of both themes.
- `ui_react_layouts-2`.

## Vocabulary

None.

## Impact

**Performance**: the spacing rules add about 60 ms (about 15%) to the first style pass of a 1,000-row table.

**Complexity**: one more element kind and part, one search of an opened page's document for its title, and a contrast test over both themes.

## Solution

### One title

What the author writes is drawn once, where it is written, at the page's own address and in every surface. An opened surface draws `surface-title` only when the delivered page document holds no `Ui.Text` of style `title`. The search covers the whole tree the page would show, including tabs, nodes with a `visible` and the `content` of a `Ui.QueryView`, but not its `loading` or `failure`.

- While the page document loads, the surface shows its close button and no title, so a generic title never flashes and disappears.
- The surface is named for assistive technology by the first text of style `title`, in document order, that is drawn in its own body. One under a false `visible`, an inactive tab or a fold is skipped, as is one of a nested surface, and the name follows as they change. While none is drawn, the name is the page's `title`, else the opener's label, held in an element with `hidden` that `aria-labelledby` points at.
- Whether `surface-title` is drawn is decided by the document, never by what is visible: a page whose only title is hidden shows its body and the close button, so no second title appears and vanishes. A title withheld by `when` is not in the document, so `surface-title` is drawn, as it is when the document failed to load. The heading of the built-in not-found page counts as the title.
- With no `surface-title`, the row holding the first title leaves room for the close button, a `Ui.Bar` included. A body that starts with anything else starts below the button, so it never covers content.
- Inside a surface, a text of style `title` takes the size of a surface title.
- Surfaces that hold no page (a confirmation, a prompt, a filter overlay, a picker) keep their title as today.

The guide then has one rule: every page writes its title, form pages included. `Ui.Navbar.title` is documented as the application's name, never a page's.

### `Ui.Card`

A card stacks its children with padding, a border, the surface colour and a small shadow. It has no `title` or `footer` key: a heading is a `Ui.Text`, a header row a `Ui.Bar`. A listing, table or list that is a direct child of a card drops its own frame, so there is no frame inside a frame. `press`, `style`, `when`, `visible` and `fill` mean what they mean on `Ui.Stack`. `Ui.Box` stays a plain group with no padding.

### `stat`

A KPI's number is a figure, not a heading. `style: stat` draws it at 1.5 times `font-size.xl` (30px), 1.2 times (24px) below `compactBelow`, in the heading typeface at weight 600 with tabular numerals. A `Ui.Text` of it is a paragraph; a heading name in the same list still picks the element. It sets no colour, so `muted`, `accent` or `success` combine with it, and it takes no heading space. A muted text directly before or after it is its label or note, 4px away; a muted `stat` is never a label or a subtitle. Everywhere else a `style` is written, `Ui.Placement`, badges and row and column rules included, `stat` is `SCHEMA_VIOLATION`.

### Spacing

The rules of the themes change; the `space.*` scale, the body size (14px) and `control-height.md` (32px) keep their values. Every length is expressed through the existing tokens, so a brand still moves it.

| Where | Value |
| --- | --- |
| Between a page's children | 24px |
| Text of style `heading` | 32px above, 12px below; nothing above when first |
| Inside a stack or a card | 12px between children |
| Inside a surface body, a query or a form | 16px between children |
| Blocks after the first in a box | 12px above; inline parts keep flowing |
| Card, dialog and drawer padding | 24px, 16px below `compactBelow` |
| Main | 32px block, 24px inline |
| Table cell | 10px block, 12px inline, 16px at the outer edges |
| Application header and footer | 48px |
| Text of style `title` / `heading` | 24px / 18px, as ratios of `font-size.xl` / `font-size.lg` |
| Navigation text | 14px |

- **Where a heading takes its space.** Only a `Ui.Text` of style `heading` does; a `Ui.Value` of that style is a figure and never does. It takes it in a page, stack, card, box, surface body, query, tab panel, collapsible content and split content, and a fragment passes its container's on. It takes none in a form, a bar region, a column, a record or a header. The first drawn child gets nothing above; the last drawn child gets neither margin; one directly after a muted text that is itself the first drawn child, a KPI's label, gets nothing above. A child that is not drawn, and the element of a `press`, never count as a sibling.
- A muted text directly after a title or a heading is its subtitle: 4px below it. After a heading the subtitle takes over the 12px below.
- Buttons, commands, badges and links drawn as buttons keep their own width in every column container, unless they `fill`. This is layout, so it belongs to the renderer's base layer and holds under every theme.
- A dialog's action footer takes the dialog's bottom corners.
- Cards side by side in one `Ui.Columns` are as tall as the tallest, where each is all its column holds.
- 16px stand between a filter bar and what it filters.
- A row that scrolls sideways never scrolls vertically, whatever the theme. A tab row draws its line inside itself, so no tab is pulled over its edge.
- A table's header cells are 12px, semibold and muted. A surface's title is semibold, as every heading.
- The create button is the last item of the row holding Reset, and wraps only when that row has no room. That is so under `Ui.AbovePlacement`, `Ui.SearchBoxPlacement`, `Ui.CollapsiblePlacement` and `Ui.OverlayPlacement`, whether or not anything folds. Under `Ui.AsidePlacement` the listing keeps its own toolbar. It moves only where the bar's content is directly a listing with `create` and no `visible`; a filling bar keeps it out of the row under the two folding placements. Summary chips stay a row of their own below. The placement drawn decides, `compact` included.

The Radix theme gets the same spacing and keeps its own colours, apart from the chart series.

### The default theme

`UiReact.defaultTheme` is restyled in place: a tinted background, white cards, tables and header on it, cool neutrals and an indigo-blue accent.

| Token | Light | Dark |
| --- | --- | --- |
| `color.background` | `oklch(0.985 0.003 264)` | `oklch(0.17 0.015 264)` |
| `color.surface` | `oklch(1 0 0)` | `oklch(0.21 0.018 264)` |
| `color.text` | `oklch(0.21 0.02 264)` | `oklch(0.96 0.005 264)` |
| `color.muted` | `oklch(0.50 0.02 264)` | `oklch(0.72 0.02 264)` |
| `color.border` | `oklch(0.91 0.008 264)` | `oklch(0.32 0.02 264)` |
| `color.accent` | `oklch(0.50 0.19 264)` | `oklch(0.72 0.14 264)` |
| `color.accent-text` | `oklch(1 0 0)` | `oklch(0.17 0.03 264)` |
| `color.danger` | `oklch(0.53 0.21 27)` | `oklch(0.70 0.19 22)` |
| `color.warning` | `oklch(0.53 0.14 50)` | unchanged |
| `color.success` | `oklch(0.49 0.12 165)` | unchanged |

- The current navigation entry, selected rows and focus rings use a tint of `color.accent`, so a brand that sets only its accent recolours them.
- Cards carry `shadow.sm`; tables keep a border and no shadow.
- Chart series 0 is the accent; 1 to 7 are teal, amber, violet, rose, sky, lime and slate, with a value per scheme. A status colour never stands for a series.
- The font stack is the system's own. A brand sets `font.body` for a typeface.
- The values above were chosen by estimate. A contrast test decides: 4.5:1 for text, on tinted fills too, and 3:1 for the borders of controls and for chart series, in both schemes and both themes. Where one fails, only its lightness moves. A control border that needs more contrast than `color.border` is derived from the tokens, so dividers stay light. It is a blue grey just past 3:1, not darker.
- Every derived fill (table heads, board columns, footers, segmented tracks) is tinted with the neutrals' hue and told apart from the background it stands on.

### What is drawn without being written

One rule for `ui` and `crud-ui`: a key whose omission still draws something says what in its `description`, and has a value that turns it off or replaces it. The descriptions reach an agent through the hub's `get_kinds` and an author through hover and the form. The work is a pass over every kind of both modules; a key found without such a value is brought to the user before one is added.

The `build-ui` guide gains one table, "Drawn without being written", listing each such thing, where it appears and the key that changes it. It covers surface titles, Save and Cancel, the pager and count, Reset, the create button's label, the filters, fields and columns taken from a model, and a chat's header.

`CrudUi.Admin` gains `delete`, forwarded to its listing. Omitted, no delete is offered, as omitted `create` and `edit` offer none.

## Decisions

- **The written title wins; the surface's is the fallback.** Rejected: `Ui.Page` drawing its `title`, as before 0.14.0, since `title` holds no data value and the heading is again one the manifest does not show; hiding the written title in a surface, which keeps the generic one and drops the specific one; moving the written title into the surface's header, which breaks one standing in a `Ui.Bar` and jumps when a query answers; a diagnostic, which makes every author manage our duplicate.
- **A new kind, not a padded `Ui.Box`.** A box wraps every `press` and `visible` region, so padding it shifts all of them. Rejected: a `frame` key on `Ui.Box`, which elsewhere only sets an outline and would here also switch on padding and gaps.
- **`stat` is the name**, Telo's own word for one large figure (`Visualization.Stat`). Rejected: `metric`, which means recorded telemetry; `figure`, which reads as an illustration; a name every `style` accepts, which would pass `telo check` and draw nothing.
- **`Ui.Card` is the name**, the one Material, Ant, Bootstrap and shadcn use. The element takes the `card` part, and a layout's record becomes `card-item`, beside `list-item` and `tree-item`.
- **Rules change, the token scale does not.** `space.*` also sizes chips and controls, so raising it inflates everything and still leaves headings evenly spaced. New tokens would be knobs every brand must learn.
- **The default theme changes in place.** Rejected: a second theme, which leaves the dull one as what everyone gets.
- **No typeface is shipped.** It adds a download and a font licence to an MIT module, and `Font.Family` serves weights 400 and 700 while the theme uses 500 and 600.
- **Descriptions and a guide table, not a rendered outline from the CLI or the hub.** The core packages name no module, and an outline helps only after the mistake.
- **`delete` is off when omitted, with no migration.** A destructive action should be asked for, and a load-time rewrite could not tell an old manifest from a new one.
- **One plan.** Titles, cards, spacing and colours change the same stylesheets, guide and screens. The plans for the viewer's theme choice, the grid and dashboards stay separate; token names do not change, so none of them is affected.

Bookkeeping:

- `ui` docs: `nodes.md` (`Ui.Card`), `page.md`, `surfaces.md` and `presses.md` (which title is drawn), `listing-layouts.md`, `filter-placement.md`. `ui-react` docs: `styling.md` (parts, the contrast promise), `layouts-abi.md`, `theme.md`, `app.md`. `ui-react-radix` `theme.md`. `crud-ui` `admin.md` and its README.
- `ui-react-conformance`: scenes for `card`, `card-item` and an opened page with and without a title.
- Every in-repo layout component moves to `ui_react_layouts-3`, and every in-repo stylesheet selecting the record part `card` to `card-item`.
- `examples/todo-app`, `examples/collect-web-data`, `examples/ui-gallery`, `starters/apps/todo` and the module test fixtures: a title on each form page, `delete: true` where a screen deletes, and `Ui.Card` where one groups a section. The gallery shows a card page.
- The `build-ui` guide, within its size limit: the title rule, `Ui.Card` in the node table, a short recipe for an overview page, the new table, `delete`, the layout generation. `docs/authoring-primer.md` the same; `docs/extend/templated-definitions.md` where it shows `CrudUi.Admin`; `modules/CLAUDE.md`; the ledger entry for the built-in look in `docs/guides/what-you-get.md`.
- `Added` fragments for `ui`, `ui-react`, `ui-react-radix`, `ui-react-conformance` and `crud-ui`, naming the breaks: `delete: true` to keep a delete, `card-item` for a record's part, `ui_react_layouts-3` for a layout component. `telo release floor`.

## Verify

- A page with a written title shows it once at its own address and once in a dialog, a drawer, a panel, a popover and inline, and it names each surface.
- A page with no written title shows its `title` in a surface, and the opener's label when it has none.
- A page whose title stands in the `content` of a `Ui.QueryView` shows no other title before the query answers, and the surface still has an accessible name meanwhile.
- A confirmation, a prompt and a filter overlay keep their titles.
- In the CRM below at 1280px and 390px wide: no text touches another, no button or badge spans the page, every KPI stands in a frame, and a heading is further from what precedes it than from what follows it.
- A listing directly in a `Ui.Card` draws one frame, not two; `press` on a card makes it one press region; a button inside it stays a target of its own.
- The create button shares Reset's row at 1280px under all four placements that take it, and opening a `Ui.Panel` from it still finds its listing.
- A KPI card shows its value 4px under its label, and no KPI is a heading; `stat` on a `Ui.Badge` is `SCHEMA_VIOLATION`; "€148,200" stays on one line at 390px in a half-width card; a heading after a hidden sibling gets no space above; switching tabs in a dialog renames it without drawing a title.
- The corners of a dialog holding a form are round at the bottom.
- With always-visible scrollbars, no tab row, table, code block or board shows a vertical one it does not need, under both themes and the gallery's brand; a tab row too long for its page scrolls sideways.
- The contrast test passes for both themes in light and dark, and fails when `color.muted` is lightened to `oklch(0.70 0.02 264)`.
- `CheckTheme` passes for both themes and the gallery's brand; a layout component declaring `ui_react_layouts-2` is refused with a message naming `ui_react_layouts-3`.
- An application setting only `color.accent` recolours buttons, the current navigation entry, selected rows, focus rings and chart series 0.
- `CrudUi.Admin` without `delete` offers none; with `delete: true` it offers what it offers today; with `delete: { onSuccess: [...] }` the effects run.
- Each row of the guide's table names a key whose `description` says the same.

## Example

The overview and customer pages of a CRM after the change. Each title is written once and shown once, wherever the page is opened:

```yaml
kind: Ui.PageRouter
metadata: { name: pages }
layout:
  kind: Ui.PageLayout
  header:
    - kind: Ui.Navbar
      title: Acme CRM
      navigation:
        items:
          - { kind: Ui.NavigationPage, page: !ref overview }
          - { kind: Ui.NavigationPage, page: !ref customers }
pages:
  - kind: Ui.Page
    metadata: { name: overview }
    path: /
    title: Overview
    children:
      - { kind: Ui.Text, text: Overview, style: title }
      - kind: Ui.Columns
        children:
          - kind: Ui.Card
            children:
              - { kind: Ui.Text, text: Revenue, style: muted }
              - { kind: Ui.Text, text: "€48,200", style: stat }
          - kind: Ui.Card
            children:
              - { kind: Ui.Text, text: Active customers, style: muted }
              - { kind: Ui.Text, text: "132", style: stat }
      - { kind: Ui.Text, text: Latest customers, style: heading }
      - { kind: Ui.Listing, source: !ref customersSource, model: !ref Customer, pageSize: 5 }
  - kind: Ui.Page
    metadata: { name: customers }
    path: /customers
    title: Customers
    children:
      - { kind: Ui.Text, text: Customers, style: title }
      - kind: CrudUi.Admin
        source: !ref customersSource
        create: { to: { kind: Ui.OpenPage, page: !ref newCustomer } }
        delete: true
  - kind: Ui.Page
    metadata: { name: newCustomer }
    path: /customers/new
    title: New customer
    children:
      - { kind: Ui.Text, text: New customer, style: title }
      - { kind: Ui.Form, model: !ref NewCustomer, record: { source: !ref customersSource } }
```

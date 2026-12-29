---
status: done
priority: low
depends-on: [2026-12-25-ui-nodes-as-kinds.md]
packages: [modules/ui, modules/ui-react, modules/ui-react-radix, modules/ui-react-conformance, examples/ui-gallery, apps/hub, docs]
refinement: not-started
---

# A grid whose cells say how wide they are

## Problem

A page lays out content with `Ui.Box`, `Ui.Stack` and `Ui.Columns`. `Ui.Columns` puts its children side by side at equal widths and wraps them; there is no width, gap or alignment key, by design. So a dashboard cannot say "the chart is two thirds, the totals a third", nor "three summary tiles, then a full-width table", without a custom component. On a narrow screen `Ui.Columns` wraps by content size, so where a child lands depends on its text.

Home Assistant's sections view is a grid in which each card declares its size in grid units and the grid reflows on narrow screens. That is also the shape a visual editor needs: resizing a card changes one number, reordering changes the list order.

## Constraints

None.

## Surface

**Added**

- `Ui.Grid` — kind: a page element laying cells out on twelve columns; takes `cells`, `style`, `when`, `visible`, `fill`.
- `Ui.GridCell` — shape of one cell, exported.
- `cells`, `content`, `columns`, `compactColumns` — keys of the grid and its cell; both spans 1–12, default 12.
- `grid` — wire node type: `cells` of `columns`, `compactColumns` and `content`, both spans always written.
- `gridSpans` — export of `@telorun/ui` filling both spans of a cell.
- `grid`, `grid-cell` — styling parts.
- `data-columns` — state of `grid-cell`, `1`–`12`: the span in force.
- `data-fill` — now also carried by `grid` and `grid-cell`.
- Reserved properties — `display`, `grid-template-columns`, `grid-auto-flow`, `column-gap`, `align-items` on `grid`; `grid-column`, `align-self`, `order` on `grid-cell`; `display`, `flex-direction` on a filling `grid-cell`.

**Changed**

- `space.lg` — a token the renderer's own layer now reads: the cap of a grid's column gap.
- `gap`, `grid-gap`, `grid-column-gap`, `grid`, `place-self` — shorthands `UiReactConformance.CheckTheme` now counts against the reserved properties.
- `compactBelow` — also the width below which a cell takes its `compactColumns`.

**Removed**

None.

## Vocabulary

None.

## Impact

- **Performance:** None.
- **Complexity:** one more node type, which every walk over a delivered tree (filling, hosted components, what an answer reads) must enter through `cells`.

## Solution

**A `Ui.Grid` element.** `{ kind: Ui.Grid, cells }`, `cells` at least one, each a `Ui.GridCell`: a closed object `{ content, columns?, compactColumns? }`.

- The grid is twelve tracks wide at every width. `columns` (an integer 1–12, default 12) is how many tracks a cell spans; cells fill rows in list order and wrap to a new row when the next does not fit, so a row whose spans do not reach twelve leaves its remainder empty and never pulls a later cell back.
- `compactColumns` (an integer 1–12, default 12) is the span below `compactBelow`, the only other state. Left out it is 12 whatever `columns` says, so every cell stacks on a narrow screen, and an author keeps two tiles side by side with `compactColumns: 6`. The two spans are independent — a cell may be wider when compact.
- `content` is any element, a composite or another grid included. `style`, `when`, `visible` and `fill` apply to the grid as to every node. A cell is not a node: a conditional cell is one whose content carries `when` or `visible`, content that takes neither being wrapped in `Ui.Placement`.
- A cell whose content is not delivered is not sent; one whose content is hidden by `visible` is not laid out while hidden, also where two conditions are stacked. Either way it takes no track, and the cells after it move up. A grid with no delivered cell is left out, as `Ui.Tabs` is.
- A row is as tall as its tallest cell and every cell stretches to that height. A cell is a room of its own: `fill: true` on its content stretches it to the row and marks nothing above the cell. `fill: true` on the grid fills the page's room, its rows sharing the spare height; it scrolls inside itself only when no cell's content fills.
- There is no placement, order or position key, no gap key and no `press` — a pressed grid is a `Ui.Box` with `press` around it. The order cells are written in is the order they are drawn, read and reached by keyboard. The grid is layout and carries no ARIA role: `role="grid"` would promise keyboard navigation it does not have.

The contract a renderer implements is those rules, not CSS; `ui-react` realises them with CSS grid. The renderer owns the column gap, capped at a share of the grid's width so eleven gaps never overflow a narrow grid, and the theme spaces the rows with `row-gap`. A theme styles a grid's look and never its geometry.

On the wire: `{ type: grid, cells: [{ columns, compactColumns, content }], fill, style?, visible? }`, the defaults filled by `ui` so no renderer re-implements them. There is no migration entry, since `{ type: grid }` never existed, and no ABI or `specVersion` change.

**Before / after.** Before, a dashboard row of a two-thirds chart and a one-third summary is a custom component. After, it is a grid with cells of `columns: 8` and `columns: 4`, stacking on a phone.

## Decisions

- **Twelve tracks, spans as integers.** The convention every grid system uses, divisible by 2, 3, 4 and 6, and one number a visual editor changes by dragging. Rejected: named sizes, which cannot express two thirds plus one third.
- **No row spans.** A cell's height is its content's, which is data-driven; a span of fixed-height rows would clip a listing or a reader's answer.
- **One breakpoint, `compactBelow`, against the viewport**, like every other compact slot in the renderer. Rejected: a tablet tier, which no other compact slot has; and container queries, which would make the grid change at a different width from the rest of the page. A grid inside a narrow aside is given `columns: 12` by its author.
- **A separate node, `Ui.Columns` unchanged.** Equal columns that wrap by content remain the right tool for a row of like items.
- **No explicit placement.** Positions would let visual order differ from reading and keyboard order.
- **Cells are not nodes.** A span is a property of a place in a grid, not of what is placed.
- **The spans are defined once**, in `Ui.GridCell`, and filled once, by `gridSpans`, so a module writing grid nodes of its own reuses both.

## Verify

- Cells of `8` and `4` share a row at two thirds and one third, and stack below `compactBelow`; with `compactColumns: 6` on both they stay side by side, also inside a drawer on a narrow screen.
- A cell without spans carries `12` and `12` on the wire.
- `columns: 0`, `columns: 13`, an extra cell key and `press` on the grid are each `SCHEMA_VIOLATION`.
- Content with `when: false` is absent from the page document; content hidden by `visible` leaves no gap and returns to its place, also through a `Ui.Placement` around content with its own `visible`. A grid whose cells are all undelivered is absent.
- `fill: true` in one cell reaches the row's height, and the page document does not mark the grid as filling.
- A grid nested in a 3-wide cell does not overflow.
- `CheckTheme` reports `gap` on `grid` as `property-reserved` and passes `row-gap`; the built-in and gallery themes pass it.

## Example after the change

```yaml
- kind: Ui.Grid
  cells:
    - { columns: 4, compactColumns: 6, content: !ref openCount }
    - { columns: 4, compactColumns: 6, content: !ref overdueCount }
    - { columns: 4, content: !ref doneThisWeek }
    - { columns: 8, content: !ref throughputChart }
    - { columns: 4, content: !ref recentActivity }
    - { content: !ref taskTable }
```

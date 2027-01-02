# The theme and its controls

`ui-react-radix` exports two resources and nothing else: a
[`UiReact.Theme`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui-react/) named `theme`, and the
[`UiReact.Controls`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui-react/) set named
`controls` that the theme draws with. It imports `ui-react` and `ui`; neither
imports it.

```yaml
imports:
  UiReact: oci://ghcr.io/telorun/ui-react
  Radix: oci://ghcr.io/telorun/ui-react-radix
---
kind: UiReact.App
metadata: { name: console }
theme: !ref Radix.theme
router: # …
```

## The theme

`Radix.theme` is Studio's look: neutral surfaces, the brand blue as the
accent, outlined and slightly raised fields and buttons, bordered popups, a
quiet header and footer holding the navbar's title in the accent colour, a
layout's aside and a bottom tab bar in the header's tint, tabs underlined in the accent, table
headings in small uppercase letters, a `button` node outlined like a link
drawn as a button, the controls on Markdown items compact with their count
beside them, a relative time underlined with dots over its exact time, a
button whose `enabled` fails (`aria-disabled`, focusable, its reason in a tooltip) dimmed but still reached by the pointer, a
computed value that failed (`value-error`) quiet, muted and italic in the size
of the text around it, and a pressed node or record ringed in the text colour while its press has the
keyboard focus. Its type is the system's own, its chart series are the fixed
teal, amber, violet, rose, sky, lime and slate after the accent, and it spaces a
screen as the default theme does, a `stat` figure and the 16px under a filter
bar included
([spacing](https://hub.telo.run/module/oci/ghcr.io/telorun/ui-react/)). In both
schemes text stands at 4.5:1 or more against what it is written on, and control
borders, the focus ring and chart series at 3:1 or more. It holds:

- `tokens` — the design tokens' light values, a `Ui.DesignTokens` set, a
  contained page's measure (`width.page`) `72rem`, the page inset
  (`space.page`) `1.5rem`, the width scale of surfaces and asides (`width.sm`,
  `width.md`, `width.lg`: `20rem`, `26rem`, `36rem`), the eight chart colours (`color.chart-1` … `color.chart-8`) and the five control heights (`control-height.xs` …
  `xl`, `md` being `2rem`) among them;
- `stylesheets` — one stylesheet, `themes/radix-theme.css`, styling every part but
  `grid-cell` of [the styling contract](https://hub.telo.run/module/oci/ghcr.io/telorun/ui-react/), giving the
  typeface tokens and every dark-scheme value, and declaring no reserved
  property, holding no literal length or colour outside a token's value and
  styling all five control steps through `data-size`;
- `controls` — `Radix.controls`.

Inline fields are styled as parts of their own: `row-fields` holds a record's inline controls ahead of its row actions, `row-field` holds one control with its `saving` text and failure, dimmed while its write is awaited, and `row-field-trigger` is the button of an object or key–value field that opens its popover, styled as the other triggers (`picker-trigger`, `range-trigger`).

On a narrow screen (`data-compact="true"` on the `app` part) the stylesheet
fits the same parts to the width: the header scrolls away with the page, and
its menu button, title, start and end share one row; filter bounds and controls shrink and wrap; and a table's frame
shows a shadow at an edge while more columns lie beyond it.

An application's own `tokens:` apply after all of it, so its brand wins over
the theme's values in both schemes. The theme's own custom properties are
`--ui-react-radix-*`, derived from the tokens; `--telo-*` are the design
tokens only.

## The controls

`Radix.controls` implements fifteen controls of
[`ui_react_controls-7`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui-react/) in one browser
entry, `@telorun/ui-react-radix`, which leaves only `react`,
`react/jsx-runtime` and `react-dom` to the page:

Every control that has a size takes it as the required `size` prop and carries it as `data-size` on its root and on each layer root it draws (`select-content`, `combobox-content`, `menu`, `nav-panel`, `toaster`), so a stylesheet draws each step from that attribute alone.

| Control | Drawn with |
| --- | --- |
| `Select` | Radix's select, placed against its trigger |
| `MultiSelect` | Radix's dropdown menu of checkbox items, open while choices are made |
| `Combobox` | the search box's input, its list Radix's popover placed against the box (or the chips' container) without taking the focus |
| `Listbox` | the list a picker shows, one option per entry |
| `Checkbox` | Radix's checkbox |
| `Dialog`, `Drawer` | Radix's dialog; the mechanics place a drawer at its edge |
| `Popover` | Radix's popover, placed against the renderer's anchor |
| `Confirmation` | Radix's alert dialog |
| `Menu` | Radix's dropdown menu, opened from the renderer's button; a disabled entry stays focusable (`aria-disabled`, never Radix's `disabled`) and the hint of the highlighted entry is a `tooltip` drawn through a popover placed beside it |
| `Tooltip` | Radix's tooltip; the element it describes keeps its own `data-state` (a preset's `on` / `off`) |
| `Toaster` | the set's own region at the end of `<body>`, drawn on the DOM beside the primitives' stack — not Radix's toast, whose every toast is a layer of that stack (see [the toaster](#the-toaster)) |
| `Navigation` | in a row or a rail, Radix's navigation menu, each open group's panel at the end of `<body>` placed by the primitives' popper, a nested group a submenu of its own; in a column, each group's entries in place beneath its button, with no portal or popper |
| `Tabs` | Radix's tabs, chosen by Enter, Space or a press |
| `Icon` | Lucide's glyphs |

An option's `hint` is drawn under its label in `Select`, `MultiSelect`, `Combobox` and `Listbox`, and in the built-in option group, whose options then stand one under another. A closed `Select` or `MultiSelect` reads the labels alone.

Every other control — the text boxes, dates and times, tags, file fields, ranges,
switches, sliders and option groups — is the renderer's built-in; the theme
styles the file field's parts all the same. The
mechanics the fifteen need (where a list, a panel or a dialog sits, its
stacking and size) are the stylesheet the entry builds, which the application places in
the `telo.control` layer in place of the built-ins' own.

### One stack of layers

The eleven [layer controls](https://hub.telo.run/module/oci/ghcr.io/telorun/ui-react/) —
`Select`, `MultiSelect`, `Combobox`, `Dialog`, `Drawer`, `Popover`,
`Confirmation`, `Menu`, `Tooltip`, `Toaster`, `Navigation` — are all here, drawn by one copy of the primitives, which
keeps one stack of every layer a page opens:

- Escape closes only the top layer.
- A press outside the top layer reaches each layer from the top down, as far
  as the first that shields what is beneath it: a modal dialog or drawer, a
  confirmation, an open select, multi-select or menu list. A popover, a
  combobox list, a non-modal dialog or drawer and a tooltip do not shield, so a press on the
  page closes a filter chip's popover and the popover holding the chip
  together.
- A combobox list never takes the focus: it stays in the search box, and a
  press or the focus on the box or the chips holding it is not one outside
  the list.
- A press or the focus inside a layer drawn after one is never one outside it.
- The root of every live layer at the end of `<body>` carries
  `data-telo-layer` — the element Radix places a list, a menu, a popover or a
  tooltip in, a dialog's surface and its overlay — and keeps it while a later
  modal layer covers it. The copy left behind for a closing animation carries
  none.
- A modal layer holds the focus inside it and gives it back as it closes.

A layer something else draws — a custom component's own — gets none of the
built-in stack's guarantees under this set: Radix cancels Escape in the
capture phase, and a modal layer traps the focus and stops pointer events on
the rest of the page.

### The toaster

The toaster is drawn by the set itself, not by Radix's toast: every Radix
toast is a layer of the primitives' stack, so a toast posted over an open
dialog would take Escape from it, and one posted before a modal dialog opened
would stop taking presses. The set's region stays out of the stack as the
[controls contract](https://hub.telo.run/module/oci/ghcr.io/telorun/ui-react/)
requires:

- Every other layer control lets a key, a press or the focus inside the
  toaster pass: its Escape, outside-press and outside-focus handlers cancel
  such an event for the primitive, which then neither closes nor counts it as
  outside, and the toaster still handles its own Escape.
- The region carries `aria-live="off"`, which keeps it and everything in it
  out of the `aria-hidden` a modal dialog sets on the rest of the page; each
  toast carries `pointer-events: auto`, since a modal dialog turns presses off
  on `<body>`.
- While a visit F8 started lasts, a focus move into the toaster stops at
  `<body>`, so a modal dialog's trap, which listens on the document, lets it
  in; the field F8 left still hears its own blur. A Tab or a press leaves the
  focus in the dialog.

## A theme of your own over these controls

A module wanting its own look with these controls declares a theme that
references the set whole and brings a complete stylesheet of its own:

```yaml
kind: Telo.Library
metadata: { name: AcmeTheme, version: 1.0.0 }
imports:
  UiReact: oci://ghcr.io/telorun/ui-react
  Radix: oci://ghcr.io/telorun/ui-react-radix
exports:
  resources: [theme]
---
kind: UiReact.Theme
metadata: { name: theme }
stylesheets: [!module-path ./acme.css]
controls: [!ref Radix.controls]
```

The theme's stylesheet styles every part but `grid-cell` and gives every token a value, as
any theme's must; nothing of `Radix.theme`'s look is inherited. A set of its
own may add controls `Radix.controls` does not implement — the entries, the
switch, the slider, the option group — bundling whatever it uses. It cannot
replace one of the eleven layer controls beside `Radix.controls`: two entries
of a theme's `controls` implementing one control are refused
(`UI_THEME_CONTROL_DUPLICATE`), and a set
implementing one layer control implements all eleven
(`UI_CONTROLS_LAYERS_PARTIAL`). A theme wanting other layer controls ships all
eleven in a set of its own and does not list `Radix.controls`.

## Checking it

The module's tests run `UiReactConformance.CheckTheme` on `Radix.theme` and
on a theme of another module built as above, and
`UiReactConformance.CheckControls` on `Radix.controls`, each answering no
problem. A theme built on these controls runs `CheckTheme` on itself the same
way.

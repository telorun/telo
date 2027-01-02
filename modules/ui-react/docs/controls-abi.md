# The controls contract — `ui_react_controls-7`

What a theme's controls are written against. The renderer draws every
interactive leaf of a page — every text box, choice, list, overlay, menu,
navigation, tab list, tooltip, toast and glyph — through one control set: a theme's control where the
theme implements it, this module's built-in everywhere else. The built-ins are
the reference implementation; they meet this contract the way any other
implementation must.

A control is a **named export** of a browser entry: a React function
component, exported under the control's name. A module ships its controls as a
[`UiReact.Controls`](theme.md#control-sets) set — the entry and the controls
it implements — and a theme lists the sets it draws with. Composition stays the
renderer's — tables, pagers, filter bars, forms, pickers, in-flow surfaces,
buttons, links and labels are drawn by the renderer and styled with CSS only.

## The control set

The set is closed. A control's **root part** is the part its outermost element
carries; where it has several, the renderer passes the one it draws
(`part`, or `parts.root` with the names of the other parts it gives). A
control's **sub-parts** are the only other parts it may draw.

| Control | Group | Root part | Sub-parts |
| --- | --- | --- | --- |
| `TextInput` | Entry | `input`, `filter-input`, `picker-search`, `range-search` | — |
| `PasswordInput` | Entry | `input`, `filter-input` | — |
| `NumberInput` | Entry | `input`, `filter-input` | — |
| `TextArea` | Entry | `textarea` | — |
| `DateInput` | Entry | `input`, `filter-input` | — |
| `DateTimeInput` | Entry | `input` | — |
| `TimeInput` | Entry | `input` | — |
| `TagsInput` | Entry | `tags`, `filter-tags` | `tag`, `filter-tag`, `tag-remove`, `filter-tag-remove`, `input`, `filter-input`, `icon` |
| `FileInput` | Entry | `files` | `files-choose`, `files-dropzone`, `files-drop`, `file`, `file-name`, `file-size`, `file-remove`, `icon` |
| `DateRangeInput` | Entry | `date-range` | `date-range-from`, `date-range-to`, `label` |
| `RangeCalendar` | Entry | `range-calendar` | `range-calendar-header`, `range-calendar-previous`, `range-calendar-next`, `range-calendar-month-select`, `range-calendar-year-select`, `range-calendar-months`, `range-calendar-month-option`, `range-calendar-month`, `range-calendar-title`, `range-calendar-grid`, `range-calendar-weekday`, `range-calendar-week`, `range-calendar-day`, `icon` |
| `Checkbox` | Choice | `checkbox` | `icon` |
| `Switch` | Choice | `switch`, `filter-toggle` | — |
| `Slider` | Choice | `slider`, `filter-slider` | `slider-value`, `filter-slider-value` |
| `OptionGroup` | Choice | `options`, `filter-options`, `filters-presets` | `option`, `filter-option`, `filters-preset`, `option-hint` |
| `Select` | Choice | `select`, `filter-select` | `select-content`, `select-item`, `icon`, `option-hint` |
| `MultiSelect` | Choice | `select`, `filter-select` | `select-content`, `select-item`, `icon`, `option-hint` |
| `Combobox` | Choice | `search-input` | `combobox-content`, `combobox-group`, `combobox-item`, `icon`, `option-hint` |
| `Listbox` | Choice | `picker-list` | `picker-option`, `option-hint` |
| `Dialog` | Overlay | `surface` | `surface-overlay` |
| `Drawer` | Overlay | `surface` | `surface-overlay` |
| `Popover` | Overlay | `surface` | — |
| `Confirmation` | Overlay | `surface` | `surface-overlay` |
| `Menu` | Overlay | `menu` | `menu-item`, `tooltip` |
| `Tooltip` | Overlay | `tooltip` | — |
| `Toaster` | Overlay | `toaster` | `toast`, `icon` |
| `Navigation` | Navigation | `navigation` | `nav-item`, `nav-toggle`, `nav-group`, `nav-panel`, `icon` |
| `Tabs` | Navigation | `tabs` | `tab-list`, `tab`, `tab-panel` |
| `Icon` | Glyph | `icon` | — |

The glyph names an `Icon` is drawn with are closed too: `add`, `alert`,
`attach`, `close`, `collapse`, `copy`, `delete`, `done`, `edit`, `expand`, `export`,
`filter`, `go`, `loading`, `maximize`, `menu`, `more`, `next`, `panel-close`, `panel-open`,
`previous`, `regenerate`, `remove`, `reset`, `send`, `sort-ascending`,
`sort-descending`, `sortable`, `stop`. A glyph inside a
control — a select's chevron, a checkbox's mark, a tag's × — is that control's
`icon` sub-part, not an `Icon`.

`collapse` and `expand` are disclosure chevrons (open and closed);
`panel-close` and `panel-open` draw a side panel shown and folded away; `go` is
an arrow toward a destination; `maximize` is a button's glyph for
opening what it belongs to larger, in a dialog; `done` is a check mark, drawn in place of a
button's own glyph while it shows that a press succeeded. A look mirrors the two panel glyphs for a panel
at the end edge and `go` in a right-to-left page.

A `Slider` may draw its position as text — `valueText` where it is given, else
`value` — in the optional sub-part `slider-value` under `slider` and
`filter-slider-value` under `filter-slider`, marked `aria-hidden`, since the
thumb already announces it. A slider that does not draw it is still complete.

An option's `hint` is drawn in the optional sub-part `option-hint`, under its
label: the label alone names the option and the hint describes it, and a
select's trigger reads the label alone. A control that does not draw it is still
complete, unless the contract gave that control `hint` before.

## What a control receives and what it owns

| | The renderer | The control |
| --- | --- | --- |
| State | every value and every open state | reports intents only, and draws what its props say |
| Data | validation (it passes `invalid`); reading options, paging, searching, labelling chosen values | never fetches; receives `options`, `loading`, `hasMore` |
| Dismissal | the policy: what may close a surface, the unsaved-input question, nothing closing while a form is sent | reports why it would close |
| Text | every formatting: it passes finished strings, `lang` and `weekStart` | never sees a text record |
| Semantics | `id`, the label, the description and error relations, `required`, `disabled` | forwards them to the element a person focuses |
| Interaction | the composition around the control | its role's pattern: keyboard, roving focus or an active descendant, the focus trap and the focus's return for a modal overlay, drawing a layer at the end of `<body>` with its root marked (see [Layers](#layers)), placement and collision |
| Parts | the part its root draws | its sub-parts and states; anything else it draws carries no `data-telo-part` |

Placement and collision — where an overlay or a list lands, and how it avoids
the viewport's edge — are a control's to provide and are not terms of the
contract: no check can observe them without a layout engine. The built-in
`Select` opens over its trigger, the chosen entry's text on the trigger's (the
first entry's while nothing is chosen), cut to the viewport and scrolled; it
opens beside the trigger by touch, where too little of the list would show, and
while options are `loading` or `hasMore`. Every other built-in list opens beside
what it is placed against.

## Passwords

`PasswordInput` draws a password box: its text is masked unless `revealed`. The
button showing the text, its words and the `revealed` state are the renderer's,
so a set draws only the box, and a set without `PasswordInput` — whatever its
`TextInput` — leaves the built-in one drawing it. A shown password is still one:
the box is not corrected, capitalized or spell-checked.

`TextInput` and `PasswordInput` receive `autocomplete`, an HTML autofill token,
where the field names one; absent, the box turns autofill off. A `TextInput`
ignoring it keeps autofill off.

## Values

Values cross in the renderer's wire forms: text as a string, a number as its
typed text, a day as `YYYY-MM-DD`, a day and a time as `YYYY-MM-DDTHH:mm`, a
time as `HH:mm`, a date range as `{ from, to }` of two days, a month as
`YYYY-MM`, an option by the string key the renderer issued for it, and a chosen
file as `{ key, name, sizeText, removeLabel }`: a key the renderer issues and
the finished texts shown for it.

## Intents

A control is fully controlled: it reports what a person did, and the renderer
decides what changes.

- `onChange(value)` — a new value, in its wire form.
- `onOpenChange(open, reason)` — the control would open, or close: `reason` is
  `escape`, `outside` (a press or the focus outside it) or `close` (anything of
  its own, a chosen entry included), and is given only when closing. Until the
  renderer passes `open: false`, the control stays open.
- `onEndReached()` — a list was scrolled to its end: the renderer reads more
  where there is more.
- `onCommit()` — the entry is meant: Enter or leaving a text box, letting go of
  a slider. Reported after the `onChange` it means. A text box given
  `onCommit` does nothing else with Enter. What Enter does beyond the commit is
  the renderer's: in a form it [submits](app.md#forms), so a control using Enter
  for something else reports no `onCommit` for that press.
- `onDismiss(key, reason)` — a toast would go: `reason` is `escape`, or
  `close` for its dismiss button and a swipe, never `outside`. The toast stays
  until the renderer drops it from `items`.
- `onPauseChange(paused)` — `true` while the pointer is over the toaster or
  the focus is inside it, `false` once neither holds.
- `onFiles(files)` — files were picked or dropped on a file input: the browser's
  `File`s, in order. The renderer admits or refuses them; the control judges none.
- `onMonthChange(month)` — a calendar would show another month first.
- `onPick(day)` and `onPickWeek(start)` — a calendar's day, or a week's number,
  was pressed. What a press means — the start of a range, its end — is the
  renderer's.

| Control | Intents, and the prop each sets |
| --- | --- |
| `TextInput` | `onChange` → `value`, `onCommit` |
| `PasswordInput` | `onChange` → `value`, `onCommit` |
| `NumberInput` | `onChange` → `value`, `onCommit` |
| `TextArea` | `onChange` → `value` |
| `DateInput` | `onChange` → `value`, `onCommit` |
| `DateTimeInput` | `onChange` → `value` |
| `TimeInput` | `onChange` → `value` |
| `TagsInput` | `onChange` → `values` |
| `FileInput` | `onFiles`, `onChange` → `files` |
| `DateRangeInput` | `onChange` → `value` |
| `RangeCalendar` | `onMonthChange` → `month`, `onPick`, `onPickWeek` |
| `Checkbox` | `onChange` → `checked` |
| `Switch` | `onChange` → `checked` |
| `Slider` | `onChange` → `value`, `onCommit` |
| `OptionGroup` | `onChange` → `value` |
| `Select` | `onChange` → `value`, `onOpenChange` → `open`, `onEndReached` |
| `MultiSelect` | `onChange` → `value`, `onOpenChange` → `open`, `onEndReached` |
| `Combobox` | `onChange` → `value`, `onOpenChange` → `open`, `onHighlight` → `highlighted`, `onPick`, `onBackspace` |
| `Listbox` | `onChange` → `value`, `onEndReached` |
| `Dialog` | `onOpenChange` → `open` |
| `Drawer` | `onOpenChange` → `open` |
| `Popover` | `onOpenChange` → `open` |
| `Confirmation` | `onOpenChange` → `open` |
| `Menu` | `onOpenChange` → `open`, `onChange` |
| `Tooltip` | `onOpenChange` → `open` |
| `Toaster` | `onDismiss`, `onPauseChange` |
| `Navigation` | `onOpenChange` → `open`, `onChange` |
| `Tabs` | `onChange` → `value` |

## Settling entered values

Where entered values drive something — a filter bar's list, a form's record and
the queries and listings that follow it, a picker's search — the renderer applies
one rule, stated here once. A value **settles** when:

- it is a **choice** (a pick from `Select`, `OptionGroup`, `Checkbox`, `Switch`,
  a date from a picker, a date range's preset, completed calendar range or step) or a **commit** (`onCommit`: Enter, leaving a text box,
  letting go of a slider): at once;
- it is **typed text**: after the typing pause — 300 milliseconds — with no other
  change. Each typed change starts the pause again, and a settle ends whatever
  pause was waiting.

A control only reports `onChange` and `onCommit`; the renderer owns the pause.
`conformance/form-writes.json` in `ui` pins the rule (its `settle` rows), which
a filter bar under `apply: typing` and a form's settled record both follow.

## Overlays and anchored controls

An overlay — `Dialog`, `Drawer`, `Popover`, `Confirmation` — is given the
renderer's content as its children: the surface's header and title, its body
and its form's actions. It sets `attributes` on its root as given (the
`data-surface`, `data-side`, `data-size`, `data-align` and `data-modal` the
styling contract documents on `surface`), names itself by `labelledBy` and
`describedBy`, and draws its root, and a modal one's `surface-overlay`, at the
end of `<body>` — outside the `app` part — each a layer root carrying
`data-telo-layer`. A modal overlay holds the focus
inside it while it is open and gives it back to what had it when it closes; a
confirmation is answered only by Escape or by one of the renderer's buttons.

`Menu` and `Tooltip` are given the renderer's own element as their only child
— the filter bar's add button, an icon button — and draw it as their trigger,
carrying no state of theirs on it. `Menu` is a list of things to do
(`role="menu"`), never a list of places to go: links are `Navigation`'s.
`Popover` is placed against `anchor`, an element the renderer drew.

While `Tooltip` is `open`, the renderer's element carries `aria-describedby`
naming the `tooltip` part, which has `role="tooltip"`.

## Menu

Every `menu-item` takes the focus by the arrow keys, Home, End and typing,
whether or not it is disabled. A disabled one carries `aria-disabled="true"`,
never the `disabled` attribute. Enter, Space or a press on a disabled entry
reports no intent and leaves the menu open; a press also highlights the entry,
which is how touch reaches its hint.

While an entry that has a `hint` is highlighted, the control draws a `tooltip`
part holding the hint: `role="tooltip"`, a layer root at the end of `<body>`
carrying `data-telo-layer`, `data-state` `delayed-open` or `instant-open`. The
entry's `aria-describedby` names it. It opens at once for a key or a press; for
a moving pointer it may wait as `Tooltip` does. It is placed beside the entry,
so it covers no other entry where the viewport has room; nothing is drawn
inside or beside the entry, which carries neither `title` nor
`aria-description`. Escape while it shows closes the tooltip alone and reports
nothing, and it stays closed until an entry is highlighted anew; the next
Escape reports `onOpenChange(false, "escape")`.

## Combobox

`Combobox` is a text box with a list of suggestions that opens under it, in
the WAI-ARIA combobox pattern with a list popup: the box (`role="combobox"`,
the `search-input` part, carrying `id` and the semantics) **keeps the focus**
the whole time, and names the highlighted entry as its
`aria-activedescendant`, so the list is never tabbed into or focused. The
renderer draws what surrounds the box — the chips of a search box, and those of
a list field's [chosen values](styling.md#form), sit before
it, inside the element `anchor` names, which the list is placed against; the
box itself is the anchor when it is not given.

The list is a `combobox-content` (`role="listbox"`, a layer at the end of
`<body>`) of `combobox-group` sections (`role="group"`), each named by its
`label` where it has one, each holding `combobox-item` entries
(`role="option"`). An entry given `checked` is checkable: it carries
`aria-checked` and `data-state="checked"` or `"unchecked"`, with its `icon`
while checked, and the list is `aria-multiselectable`; one without it is only
picked. The highlighted entry carries `data-highlighted` and `aria-selected`.
No list is drawn while `open` is false or no group holds an entry.

The control reports, and the renderer decides:

- typing: `onChange(text)`, and `onOpenChange(true)` after it where the list
  is closed; a press on the box and ArrowDown or ArrowUp while it is closed ask
  to open too;
- `onHighlight(key)` for ArrowDown and ArrowUp — through the entries of every
  section in order, round from the last to the first — and for a pointer moving
  over an entry other than the highlighted one;
- `onPick(key)` for Enter while an entry is highlighted and for a press on an
  entry; the list stays as the renderer leaves it, so a checkable entry can be
  picked again;
- `onBackspace()` for Backspace while the box holds no text;
- `onOpenChange(false, reason)` for Escape (`escape`) and a press or the focus
  outside the list, the box and the anchor (`outside`).

A press on the list does not take the focus from the box. Entries' keys are
issued by the renderer and unique in the whole list.

## Navigation

`Navigation` draws a tree of links in the WAI-ARIA disclosure navigation
pattern: every entry with an `href` is a real link (`a`, the `nav-item` part)
and every entry with `items` is a button (`nav-toggle`) disclosing them, with
`aria-expanded` and, while open, `aria-controls` naming the element its
entries are drawn in.

- **The tree.** `layout` draws the top-level entries in a row
  (`horizontal`), in a column (`vertical`), or in a column of each top-level
  entry's glyph — its first letter when it has none — (`rail`), the entry
  still named by its whole label. The root carries the layout as
  `data-layout`, and `attributes` as given.
- **Icons.** An entry's `icon` is an element the renderer drew — a `glyph`
  hidden from assistive technology — and the control places it as given,
  never copying or restyling it: before the label of the entry's link or
  button, and in a rail as the whole text of a top-level entry.
- **A landmark only when named.** Given `label`, the root is a `nav` named by
  it; without one it is no landmark — a menu node's one group is not the
  page's navigation.
- **Groups in a column open in place.** In `vertical`, an open group's
  entries are drawn in a `nav-group` right after its button, inside the
  navigation, at every depth. A `nav-group` is no layer and carries no
  `data-telo-layer`; Tab reaches its entries in the order they are drawn.
- **Groups in a row or a rail float.** In `horizontal` and `rail`, an open
  group's entries are drawn in a `nav-panel` at the end of `<body>`, a layer
  root carrying `data-telo-layer`, placed against its button: below it for a
  top-level group of a row, beside it otherwise — a rail's top-level group
  beside the rail, and a nested group beside its button in the panel holding
  it. A panel stays inside the viewport. Tab moves from an open group's button
  into its panel, and from the panel's last entry on to the entry after the
  group; Shift+Tab moves back the same way.
- **Entries opening a dialog.** An entry given `opens: "dialog"` has
  neither `href` nor `items`: it is a button (`nav-toggle`) carrying
  `aria-haspopup="dialog"`, and `aria-expanded` and `data-state` by whether
  its key is listed in `open`. It draws nothing of its own when open and has
  no `aria-controls`: a press asks for its key as a group's button would, and
  the renderer draws the dialog.
- **What does not fit.** Given `more`, a row of several top-level entries
  moves those that do not fit its width, from the end, into one more group
  drawn last, keyed and labelled by `more`; without it, every entry stays in
  the row. Like placement, this needs a layout engine to observe and is the
  control's to provide, not a term the vectors check.
- **Open groups.** `open` is the set of the open groups' keys, in any order. A
  group is drawn open when its key is listed and every group holding it is
  open, so a listed group inside a closed one stays closed until that one
  opens. `onOpenChange` reports the set a person asks for, which depends on
  the layout:
  - in `vertical`, a press on a group's button asks for the set with that one
    key added or taken out, so several groups may be open at once. Nothing
    else closes a group in place: Escape, a press or the focus outside and
    following a link ask for no change;
  - in `horizontal` and `rail`, opening a group asks for its chain — its key
    and those of the groups holding it — so every group beside it and beneath
    them closes, and a press on an open group's button asks for the groups
    holding it. Escape asks to close the innermost open group, and a press or
    the focus outside every panel and outside the navigation asks to close
    what it lies outside of in one report; closing a panel with the focus in
    it gives the focus to its button.
- **Following a link.** A plain press on a link — no modifier key, the main
  button — is reported as `onChange` with the link's key; the control keeps
  the browser from following it, and the renderer goes where the entry leads
  — the page it names, or its destination. In
  `horizontal` and `rail` it is followed, while a panel is open, by
  `onOpenChange([], "close")`; in `vertical` by nothing — closing whatever
  holds the navigation is the renderer's. Any other press on a link is the
  browser's.
- **Current.** An entry given `current` carries it as `data-current`, and a
  link as `aria-current` too: `page` for the page being shown, `true` for the
  current choice of a set, such as the language in use. The More group
  carries `data-current="true"` while an entry it holds is current.

## Range calendar

`RangeCalendar` draws one or two months — `months`, from `month` on — in the
WAI-ARIA grid pattern, and is what a date range's panel picks days on. The root
(`range-calendar`, a `group` named by `label`) holds a `range-calendar-header`
with the buttons stepping the month shown back and forward
(`range-calendar-previous` and `range-calendar-next`, named by `previousLabel`
and `nextLabel`, each drawing an `icon` and reporting `onMonthChange` with the month beside it) and
the month and year pickers, named by `monthLabel` and `yearLabel`: the month's
button (`range-calendar-month-select`), which lists the twelve months
in place while it is `aria-expanded` (`range-calendar-months`, a `group` of
`range-calendar-month-option` buttons, the shown month `aria-pressed`), and the
year typed as a number (`range-calendar-year-select`), reported once it has
four digits. Neither is a layer: the control draws nothing at the end of
`<body>`. Then a `range-calendar-month` per month: its `range-calendar-title` and a
`range-calendar-grid` (`role="grid"`, named by the title) of
`range-calendar-weekday` column headers, starting on `weekStart`, and rows of
`range-calendar-day` cells (`role="gridcell"`). A row's days outside its month
are empty cells, with no part. Month and weekday names are drawn in `lang`.

- **The range.** A day inside `value` carries `data-state="on"` and
  `aria-selected="true"`, any other `off` and `false`; an end left `""` is
  open, so every day on its side is inside, and with both `""` no day is. The
  first day carries `data-edge="start"`, the last `end`, a day both `both`.
  `today` carries `data-today="true"` and `aria-current="date"`.
- **The focus.** One cell takes the Tab key: the first day of `value` while it
  is shown, else `today`, else the first day shown. The arrow keys move it a day
  or a week, Home and End to the row's first and last day, Page Up and Page Down
  a month, with Shift a year; moving past the months shown reports
  `onMonthChange` with the month to show first, and the focus follows into it.
- **Picking.** Enter, Space or a press on a day reports `onPick(day)`.
- **Week numbers.** Given `weeks`, a row starting on a listed week's `start`
  begins with a `range-calendar-week` cell (`role="gridcell"`) holding its
  `label`; Enter, Space or a press reports `onPickWeek(start)`. Left Arrow on a
  row's first day reaches it, Right Arrow leaves it for the row's first day of
  the month, Up and Down move between the weeks. Without `weeks` no such cell
  is drawn.

The renderer draws the rest of the panel — presets, pins, the typed dates as
`DateRangeInput`, inside the `Popover` or `Drawer` its surface names — so a set
may replace `RangeCalendar` alone, like any control drawing no layer.

## Tabs

`Tabs` draws content under tabs in the WAI-ARIA tabs pattern with manual
activation: a `tab-list` (`role="tablist"`, named by `label`) of `tab`
buttons (`role="tab"`, `aria-selected` on the chosen one), then one
`tab-panel` (`role="tabpanel"`, reached by Tab) holding `children`: the chosen
tab's content, and out of sight that of every tab chosen before, which keeps its
state there. The panel is one element for every tab and stays mounted as the
choice changes: a control that draws it anew per tab loses what a form in one
holds. The arrow keys, Home and End move the focus among the tabs and
the chosen one is the one Tab reaches; Enter, Space or a press on a tab other
than the chosen one is reported as `onChange` with its key. With `fill` true
the root and the shown `tab-panel` carry `data-fill="true"`, and the panel
passes the room it is given on to what it holds (a flex column); with `fill`
false neither carries it. The renderer
draws a [`tabs` node](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) with it, keying each tab by
the key the page document gives it and holding which one is chosen; its parts are in the
[styling contract](styling.md#tabs)'s list.

## Toaster

`Toaster` draws the application's notifications. The renderer draws it once
for the whole application, for as long as the application is shown — with
`items` empty while no toast is up, so its live regions exist before the first
toast arrives. Each item is a `toast` part (`data-state="open"`, `data-tone`
its tone) holding the renderer's `children` — the `toast-text`, and where the
toast offers a link or a button the `toast-actions` holding them — followed by
a dismiss button of the control's own, named by `dismissLabel`, its glyph the
control's `icon` sub-part. What a toast offers, how long it stays, how many
are shown and which are equal is the renderer's; the control draws the
toasts in the order of `items`.

- **The region.** The `toaster` part is a layer root at the end of `<body>`
  carrying `data-telo-layer`, `role="region"` named by `label`, and `data-side`
  and `data-align` as `side` and `align` say. It sits at that edge; below the
  application's breakpoint it spans the width at its edge, above a tab bar,
  whose height the renderer keeps in `--ui-react-tab-bar-height` on the
  document's root element while one is drawn.
- **Announcements.** Each toast is announced once, as it first appears in
  `items`, with the text of its buttons: a `danger` toast in an assertive live
  region (`role="alert"`), any other in a polite one (`role="status"`), both
  inside the region. The toasts themselves are no live region.
- **The focus.** Posting a toast moves no focus. F8 moves the focus to the
  region while a toast is shown; Tab and Shift+Tab walk the buttons of the
  toasts in order, and moving past either end gives the focus back where F8
  took it from. Escape dismisses the toast holding the focus
  (`onDismiss(key, "escape")`), the focus moving to the next toast, else the
  one before, else back where F8 took it from; Escape on the region itself
  gives the focus back and dismisses nothing.
- **Dismissal.** The dismiss button reports `onDismiss(key, "close")`, and so
  does a swipe — a toast dragged sideways far enough and let go. The toast
  moves with the pointer while it is dragged, except where the person prefers
  reduced motion, which moves nothing.
- **The pause.** `onPauseChange(true)` once the pointer is over the region or
  the focus is inside it, `onPauseChange(false)` once neither holds.

### Outside the stack

The toaster is drawn as a layer and is never a member of the stack the other
layer controls form, which every implementation meets as these terms:

1. Escape outside the toaster goes to the stack as usual: with a dialog open,
   Escape in the dialog closes the dialog and the toast stays.
2. Escape inside the toaster dismisses the focused toast and never reaches the
   stack; the focus moves on as above, back into a dialog included.
3. A press or the focus inside the toaster closes no layer: a press on a
   toast's button with a non-modal drawer, a popover or an open `Select` list
   leaves each of them open.
4. A modal layer never sets `inert` or `aria-hidden` on the toaster, a toast or
   any of their ancestors; while one is open every `toast` and every button in it
   keeps a computed `pointer-events` other than `none`, so its buttons stay
   pressable; and its focus trap admits the focus into the toaster only
   through F8 — Tab and a press leave the focus inside the modal layer.

The scenes hold the first, the second and the fourth across one stack; each
set's own tests hold the rest.

## File input

`FileInput` draws a file field. Its root part `files` holds one look and the
files chosen: `files-choose` (the `button` look, a button reading `chooseLabel`)
or `files-dropzone` (the `dropzone` look, a larger target reading the same, which
also opens the picker when pressed). Which look is active is which part is
drawn, from `display`; the focusable element carrying `id` and the
[semantics](#what-a-control-receives-and-what-it-owns) is that button. Each
chosen file is a `file` row — `file-name`, `file-size` (the finished `sizeText`)
and `file-remove`, a button named by the file's `removeLabel`.

The control opens the browser's picker (filtered by `accept`, taking several
files where `multiple`) and takes files dropped anywhere on its root; it reports
what was picked or dropped as `onFiles(files)` and judges nothing — the media
type, the size and the number of files are the renderer's to check. Removing a
file reports `onChange(files)`, the whole list left, each entry as given.

`files-drop`, carrying `dropLabel`, is drawn only while dragged files would land
on this field: while files are held over the control itself, or while the
renderer passes `dropping` for a drop elsewhere on the window that it sends
here. A disabled control takes no file and shows no drop mark. A vector or scene
reports a picked or dropped `File` as `{ name, type, size }`.

The renderer owns what the control does not. It admits what `onFiles` reports —
the media type each file is worked out to, `mediaTypes`, `maxBytes` and the model's
`maxItems`, held to `conformance/file-admission.json` — and draws the refusals
after the field's findings with `invalid`. It owns the one document-level
listener of dragged and dropped files, attached only while a file field is
drawn: it chooses the target field (the topmost interactive layer's, the one
focused or used last, else the first), passes `dropping` to it, and leaves a drop
that was already `preventDefault`ed alone. A control that takes a drop on its own
root `preventDefault`s it without stopping its propagation, and draws
`files-drop` itself while files are held over it.

## Layers

`Select`, `MultiSelect`, `Combobox`, `Dialog`, `Drawer`, `Popover`,
`Confirmation`, `Menu`, `Tooltip`, `Toaster` and `Navigation` are the **layer
controls**: each draws a layer at the end of `<body>` — an overlay's `surface`
and a modal one's `surface-overlay`, a choice list's `select-content`, a
combobox's `combobox-content`, a `menu`, a `tooltip`, the `toaster`, a row's or
a rail's `nav-panel`. The contract data marks each of them `layer: true`. The
toaster is a layer outside the stack the others form (see
[Outside the stack](#outside-the-stack)), and it is in the unit because it must
come from the same implementation as the stack it stays out of.

- **The marker.** The root of every layer a control draws at the end of
  `<body>` carries `data-telo-layer`. A closing copy is a child of `<body>`
  that is `inert`, carries no `data-telo-layer`, and is neither the
  application's element nor a supplied one: nothing in it is an element of
  the page. A live layer root keeps `data-telo-layer` while a later modal
  layer makes it `inert`, and stays an element of the page.
- **One unit.** A set implementing any layer control implements all eleven
  (`UI_CONTROLS_LAYERS_PARTIAL`), so every layer on a page comes from one
  implementation. A primitive library keeps one stack of the layers it draws,
  and two stacks cannot be made to cooperate — one cancels the Escape or traps
  the focus another needs — so the contract guarantees instead that a page
  holds one stack. The other seventeen controls draw no layer and may be
  replaced in any subset.
- **Composition within the stack.** How one implementation's layers compose
  — a list opened in a dialog, a drawer or a popover, the confirmation over a
  dialog or a drawer, the menu in a filter overlay, a tooltip over a surface
  or over a navigation panel —
  is its own, and the scenes hold it to one rule. Escape closes only the top
  layer. A press outside the top layer is offered to each layer from the top
  down: each layer it lies outside of may close, as its own `dismiss.outside`
  says (a confirmation never closes this way). The press stops at the first
  layer it lies inside of; otherwise it stops after the first **shielding**
  layer, which is still offered it. A modal dialog or drawer, a confirmation,
  and an open `Select`, `MultiSelect`, `Combobox` or `Menu` list shield; a
  popover, a non-modal dialog or drawer, a navigation panel and a tooltip do
  not. So a press on the page
  closes a chip's popover and the non-modal popover holding the chip
  together, while one made with a list open in that popover closes only the
  list.

### The built-in stack and other layers

A layer something else draws — a [component](component-abi.md)'s own —
is above the built-in layers when it opens after them. Toward such a layer,
the built-ins:

- leave the focus inside it: a modal dialog's trap admits it;
- report no `outside` close for a press or the focus inside it, and no
  `escape` for a key inside it;
- cancel and stop none of its events — pointer, key, focus, wheel: they listen
  on the document in the bubble phase and return before acting on an event
  targeted inside it;
- make only what was beneath them at opening unreachable: a modal one sets
  `inert` on that, and never `inert`, `aria-hidden` or `pointer-events: none`
  on a later layer or any of its ancestors, and it locks the page's scroll
  without cancelling `wheel` or `touchmove`.

This is the built-ins' tested behaviour, not a term every implementation
meets. A layer built on Radix's overlays cannot meet it — they cancel Escape in
the capture phase, and a modal one traps the focus and sets `pointer-events:
none` on `<body>` — which is why the eleven are one unit.

Toward the toaster, the built-ins also never set `pointer-events: none` on the
toaster or any of its ancestors.

## States

A control carries only these, and only on its own parts. Attributes a
primitive sets for its own placement (`data-side`, `data-align` on a list) are
no terms of the contract.

| Control | Attribute | Values | On |
| --- | --- | --- | --- |
| `TextInput` | `data-size` | `xs`, `sm`, `md`, `lg`, `xl` | its root |
| `TextInput` | `data-invalid` | `true` | its root |
| `PasswordInput` | `data-size` | `xs`, `sm`, `md`, `lg`, `xl` | its root |
| `PasswordInput` | `data-invalid` | `true` | its root |
| `NumberInput` | `data-size` | `xs`, `sm`, `md`, `lg`, `xl` | its root |
| `NumberInput` | `data-invalid` | `true` | its root |
| `TextArea` | `data-size` | `xs`, `sm`, `md`, `lg`, `xl` | its root |
| `TextArea` | `data-invalid` | `true` | its root |
| `DateInput` | `data-size` | `xs`, `sm`, `md`, `lg`, `xl` | its root |
| `DateInput` | `data-invalid` | `true` | its root |
| `DateTimeInput` | `data-size` | `xs`, `sm`, `md`, `lg`, `xl` | its root |
| `DateTimeInput` | `data-invalid` | `true` | its root |
| `TimeInput` | `data-size` | `xs`, `sm`, `md`, `lg`, `xl` | its root |
| `TimeInput` | `data-invalid` | `true` | its root |
| `TagsInput` | `data-size` | `xs`, `sm`, `md`, `lg`, `xl` | its root |
| `TagsInput` | `data-invalid` | `true` | its root |
| `FileInput` | `data-size` | `xs`, `sm`, `md`, `lg`, `xl` | its root |
| `FileInput` | `data-invalid` | `true` | its root |
| `DateRangeInput` | `data-size` | `xs`, `sm`, `md`, `lg`, `xl` | its root |
| `DateRangeInput` | `data-invalid` | `true` | its root |
| `RangeCalendar` | `data-state` | `on`, `off` | `range-calendar-day` |
| `RangeCalendar` | `data-edge` | `start`, `end`, `both` | `range-calendar-day` |
| `RangeCalendar` | `data-today` | `true` | `range-calendar-day` |
| `Checkbox` | `data-size` | `xs`, `sm`, `md`, `lg`, `xl` | its root |
| `Checkbox` | `data-state` | `checked`, `unchecked` | its root |
| `Checkbox` | `data-invalid` | `true` | its root |
| `Switch` | `data-size` | `xs`, `sm`, `md`, `lg`, `xl` | its root |
| `Switch` | `data-state` | `checked`, `unchecked` | its root |
| `Switch` | `data-invalid` | `true` | its root |
| `Slider` | `data-size` | `xs`, `sm`, `md`, `lg`, `xl` | its root |
| `Slider` | `data-invalid` | `true` | its root |
| `OptionGroup` | `data-size` | `xs`, `sm`, `md`, `lg`, `xl` | its root |
| `OptionGroup` | `data-invalid` | `true` | its root |
| `OptionGroup` | `data-state` | `on`, `off` | its `option` part |
| `Select` | `data-size` | `xs`, `sm`, `md`, `lg`, `xl` | its root, `select-content` |
| `Select` | `data-state` | `open`, `closed` | its root, `select-content` |
| `Select` | `data-placeholder` | present | its root |
| `Select` | `data-invalid` | `true` | its root |
| `Select` | `data-state` | `checked`, `unchecked` | `select-item` |
| `Select` | `data-highlighted` | present | `select-item` |
| `MultiSelect` | `data-size` | `xs`, `sm`, `md`, `lg`, `xl` | its root, `select-content` |
| `MultiSelect` | `data-state` | `open`, `closed` | its root, `select-content` |
| `MultiSelect` | `data-placeholder` | present | its root |
| `MultiSelect` | `data-invalid` | `true` | its root |
| `MultiSelect` | `data-state` | `checked`, `unchecked` | `select-item` |
| `MultiSelect` | `data-highlighted` | present | `select-item` |
| `Combobox` | `data-size` | `xs`, `sm`, `md`, `lg`, `xl` | its root, `combobox-content` |
| `Combobox` | `data-state` | `open`, `closed` | its root, `combobox-content` |
| `Combobox` | `data-invalid` | `true` | its root |
| `Combobox` | `data-state` | `checked`, `unchecked` | `combobox-item` |
| `Combobox` | `data-highlighted` | present | `combobox-item` |
| `Listbox` | `data-size` | `xs`, `sm`, `md`, `lg`, `xl` | its root |
| `Listbox` | `data-state` | `idle`, `loading` | its root |
| `Listbox` | `data-state` | `on`, `off` | `picker-option` |
| `Dialog` | `data-state` | `open`, `closed` | its root, `surface-overlay` |
| `Drawer` | `data-state` | `open`, `closed` | its root, `surface-overlay` |
| `Popover` | `data-state` | `open`, `closed` | its root |
| `Confirmation` | `data-state` | `open`, `closed` | its root, `surface-overlay` |
| `Menu` | `data-size` | `xs`, `sm`, `md`, `lg`, `xl` | its root |
| `Menu` | `data-state` | `open`, `closed` | its root |
| `Menu` | `data-highlighted` | present | `menu-item` |
| `Menu` | `data-state` | `delayed-open`, `instant-open`, `closed` | `tooltip` |
| `Tooltip` | `data-state` | `closed`, `delayed-open`, `instant-open` | its root |
| `Toaster` | `data-size` | `xs`, `sm`, `md`, `lg`, `xl` | its root |
| `Toaster` | `data-state` | `open`, `closed` | `toast` |
| `Toaster` | `data-tone` | `info`, `success`, `warning`, `danger` | `toast` |
| `Navigation` | `data-size` | `xs`, `sm`, `md`, `lg`, `xl` | its root, `nav-panel` |
| `Navigation` | `data-layout` | `horizontal`, `vertical`, `rail` | its root |
| `Navigation` | `data-state` | `open`, `closed` | `nav-toggle` |
| `Navigation` | `data-state` | `open`, `closed` | `nav-panel` |
| `Navigation` | `data-current` | `page`, `true` | `nav-item`, `nav-toggle` |
| `Tabs` | `data-size` | `xs`, `sm`, `md`, `lg`, `xl` | its root |
| `Tabs` | `data-state` | `active`, `inactive` | `tab` |
| `Tabs` | `data-state` | `active` | `tab-panel` |
| `Tabs` | `data-fill` | `true` | its root, `tab-panel` |

## The declaration

What an implementation can type-check against:

```ts
import type { ComponentType, ReactElement, ReactNode } from "react";

/** Why a list, a menu, a tooltip or an overlay would close, or a toast is dismissed. */
export type CloseReason = "escape" | "outside" | "close";

/** One option: a key the renderer issues, and the finished text shown for it. */
export interface Option {
  key: string;
  label: string;
}

/** One of the five control sizes: a step of the `control-height.<step>` tokens.
 *  A control puts it as `data-size` on its root parts and on every layer root it draws. */
export type Size = "xs" | "sm" | "md" | "lg" | "xl";

/** What the renderer says of the element a person focuses; the control
 *  forwards each to that element. */
export interface Semantics {
  /** How big the control is drawn. */
  size: Size;
  /** Set on the focusable element: what a label's `for` points at. */
  id: string;
  /** The accessible name, where no label element names the control. */
  label?: string;
  /** Ids of the elements describing the control, space-separated: its hint, its error. */
  describedBy?: string;
  invalid: boolean;
  required: boolean;
  disabled: boolean;
}

export interface TextInputProps extends Semantics {
  part: "input" | "filter-input" | "picker-search" | "range-search";
  name?: string;
  type: "text" | "search";
  value: string;
  onChange(value: string): void;
  /** Given, the text is meant on Enter and on leaving the control, and Enter does nothing else. */
  onCommit?(): void;
  /** The HTML autofill token of what is typed; absent, autofill is off. */
  autocomplete?: string;
}

/** A password box: the text is masked unless `revealed`. The button showing it is the renderer's. */
export interface PasswordInputProps extends Semantics {
  part: "input" | "filter-input";
  name?: string;
  value: string;
  onChange(value: string): void;
  onCommit?(): void;
  autocomplete?: string;
  /** Whether the text is shown. */
  revealed: boolean;
}

export interface NumberInputProps extends Semantics {
  part: "input" | "filter-input";
  name?: string;
  /** Whether only whole numbers are entered. */
  integer: boolean;
  /** The number as its typed text, or `""`. */
  value: string;
  onChange(value: string): void;
  onCommit?(): void;
}

export interface TextAreaProps extends Semantics {
  name?: string;
  value: string;
  onChange(value: string): void;
}

export interface DateInputProps extends Semantics {
  part: "input" | "filter-input";
  name?: string;
  /** The language the page is in. */
  lang: string;
  /** `YYYY-MM-DD`, or `""`. */
  value: string;
  onChange(value: string): void;
  onCommit?(): void;
}

export interface DateTimeInputProps extends Semantics {
  name?: string;
  lang: string;
  /** `YYYY-MM-DDTHH:mm`, or `""`. */
  value: string;
  onChange(value: string): void;
}

export interface TimeInputProps extends Semantics {
  name?: string;
  lang: string;
  /** `HH:mm`, or `""`. */
  value: string;
  onChange(value: string): void;
}

export interface TagsInputProps extends Semantics {
  /** The parts of the box, of one value, of its remove button and of what is typed into. */
  parts: {
    root: "tags" | "filter-tags";
    tag: "tag" | "filter-tag";
    remove: "tag-remove" | "filter-tag-remove";
    input: "input" | "filter-input";
  };
  /** What one value is typed as. */
  type: "text" | "number" | "date" | "datetime-local" | "time";
  values: string[];
  /** The accessible name of each value's remove button, in the order of `values`. */
  removeLabels: string[];
  onChange(values: string[]): void;
}

/** A file the control lists: a key the renderer issues, and the finished texts shown for it. */
export interface ChosenFile {
  key: string;
  name: string;
  /** Its size as a person reads it, in the page's language. */
  sizeText: string;
  /** The accessible name of its remove button. */
  removeLabel: string;
}

export interface FileInputProps extends Semantics {
  /** The look: a button choosing files, or a dropzone that also chooses when pressed. */
  display: "button" | "dropzone";
  /** Whether several files are chosen at once. */
  multiple: boolean;
  /** The picker's filter, as an `<input accept>` reads it, or `""` for none. */
  accept: string;
  /** The files chosen so far, in order. */
  files: ChosenFile[];
  /** What the choosing button or the dropzone reads. */
  chooseLabel: string;
  /** What the drop mark reads while files would land on this field. */
  dropLabel: string;
  /** Whether files dragged anywhere on the window would land on this field. */
  dropping: boolean;
  /** Files the person picked or dropped, to admit or refuse: the renderer judges them. */
  onFiles(files: File[]): void;
  /** The files left after one is removed, as given. */
  onChange(files: ChosenFile[]): void;
}

/** A range as its two dates hold it: `YYYY-MM-DD`, or `""`. */
export interface DateRange {
  from: string;
  to: string;
}

export interface DateRangeInputProps {
  /** How big the control is drawn. */
  size: Size;
  /** Set on the group; the two dates carry `<id>-from` and `<id>-to`. */
  id: string;
  /** The group's accessible name. */
  label: string;
  describedBy?: string;
  invalid: boolean;
  required: boolean;
  disabled: boolean;
  /** What labels the first date and the second. */
  fromLabel: string;
  toLabel: string;
  lang: string;
  value: DateRange;
  onChange(value: DateRange): void;
}

/** A week a calendar draws its number beside, and picks whole. */
export interface CalendarWeek {
  /** Its first day, `YYYY-MM-DD`: the row starting on it carries its number. */
  start: string;
  /** Its number as finished text. */
  label: string;
}

export interface RangeCalendarProps {
  /** Set on the root. */
  id: string;
  /** The calendar's accessible name. */
  label: string;
  /** The language the page is in: month and weekday names are drawn in it. */
  lang: string;
  /** The weekday each row starts on. */
  weekStart: "monday" | "saturday" | "sunday";
  /** The first month shown, `YYYY-MM`. */
  month: string;
  /** How many months are shown side by side, from `month` on. */
  months: 1 | 2;
  /** Today, `YYYY-MM-DD`: marked, and where the focus starts while no chosen day is shown. */
  today: string;
  /** The range drawn as chosen: either end `""` where it is open, both for none. */
  value: DateRange;
  /** The weeks shown with their numbers, each picking its week; left out, none is drawn. */
  weeks?: CalendarWeek[];
  /** The accessible names of the month picker and the year picker. */
  monthLabel: string;
  yearLabel: string;
  /** The accessible names of the buttons stepping the month shown back and forward. */
  previousLabel: string;
  nextLabel: string;
  /** Another month is to be shown first: picked, or reached by the keyboard. */
  onMonthChange(month: string): void;
  /** A day is pressed. */
  onPick(day: string): void;
  /** A week's number is pressed: the week is picked whole. */
  onPickWeek(start: string): void;
}

export interface CheckboxProps extends Semantics {
  name?: string;
  checked: boolean;
  onChange(checked: boolean): void;
}

export interface SwitchProps extends Semantics {
  part: "switch" | "filter-toggle";
  checked: boolean;
  onChange(checked: boolean): void;
}

export interface SliderProps extends Semantics {
  /** The root's part; the position drawn as text is `slider-value` or `filter-slider-value`. */
  part: "slider" | "filter-slider";
  min: number;
  max: number;
  step: number;
  /** The position as a number's typed text. */
  value: string;
  /** What the position is read out as, where its number alone is not it. */
  valueText?: string;
  onChange(value: string): void;
  /** The position is let go. */
  onCommit(): void;
}

export interface OptionGroupProps extends Semantics {
  parts: {
    root: "options" | "filter-options" | "filters-presets";
    option: "option" | "filter-option" | "filters-preset";
  };
  /** Any number chosen, or at most one. */
  multiple: boolean;
  /** `hint`: finished text drawn under the label. */
  options: (Option & { hint?: string })[];
  /** The chosen keys. */
  value: string[];
  onChange(value: string[]): void;
}

export interface SelectProps extends Semantics {
  part: "select" | "filter-select";
  /** `hint`: finished text drawn under the label in the list, never in the trigger. */
  options: (Option & { hint?: string })[];
  /** The chosen key, or `""`. */
  value: string;
  /** Shown while nothing is chosen. */
  placeholder: string;
  /** The entry choosing nothing, which reports `""`. */
  noneLabel: string;
  open: boolean;
  /** Whether more options are being read. */
  loading: boolean;
  /** Whether a further page of options exists. */
  hasMore: boolean;
  onOpenChange(open: boolean, reason?: CloseReason): void;
  onChange(value: string): void;
  /** The list is scrolled to its end. */
  onEndReached?(): void;
}

export interface MultiSelectProps extends Semantics {
  part: "select" | "filter-select";
  /** `hint`: finished text drawn under the label in the list, never in the trigger. */
  options: (Option & { hint?: string })[];
  /** The chosen keys, in the options' order. */
  value: string[];
  placeholder: string;
  open: boolean;
  loading: boolean;
  hasMore: boolean;
  onOpenChange(open: boolean, reason?: CloseReason): void;
  onChange(value: string[]): void;
  onEndReached?(): void;
}

/** One entry of a combobox's list. */
export interface ComboboxEntry extends Option {
  /** Finished text drawn with the label. */
  hint?: string;
  /** Given, the entry is checkable and says whether it is checked; without it, it is picked and nothing more. */
  checked?: boolean;
}

/** A labelled section of a combobox's list. */
export interface ComboboxGroup {
  /** Issued by the renderer, unique in the list. */
  key: string;
  /** The section's heading; without it, the section is unlabelled. */
  label?: string;
  entries: ComboboxEntry[];
}

export interface ComboboxProps extends Semantics {
  /** What is typed. */
  value: string;
  placeholder: string;
  /** The list is shown; it is drawn only while it has an entry. */
  open: boolean;
  /** What the list is placed against, where it is not the box itself. */
  anchor?: HTMLElement | null;
  /** The sections, in order; an entry's key is unique in the whole list. */
  groups: ComboboxGroup[];
  /** The key of the entry the box announces as highlighted, or `""`. */
  highlighted: string;
  onChange(value: string): void;
  onOpenChange(open: boolean, reason?: CloseReason): void;
  /** The arrow keys, or the pointer over an entry, move the highlight to this key. */
  onHighlight(key: string): void;
  /** Enter on the highlighted entry, or a press on an entry. */
  onPick(key: string): void;
  /** Backspace in a box with nothing typed. */
  onBackspace(): void;
}

export interface ListboxProps {
  /** How big the control is drawn. */
  size: Size;
  /** The list's accessible name. */
  label: string;
  multiple: boolean;
  options: (Option & { hint?: string })[];
  value: string[];
  loading: boolean;
  hasMore: boolean;
  onChange(value: string[]): void;
  onEndReached?(): void;
}

/** What every overlay is given beside its own props. */
export interface OverlayProps {
  open: boolean;
  /** Set on the root as given: what the styling contract documents on `surface`. */
  attributes: Record<string, string>;
  onOpenChange(open: boolean, reason?: CloseReason): void;
  /** What the renderer draws inside: header, body, actions. */
  children: ReactNode;
}

export interface DialogProps extends OverlayProps {
  modal: boolean;
  /** The id of the title the renderer draws. */
  labelledBy: string;
  describedBy?: string;
}

export interface DrawerProps extends DialogProps {
  side: "start" | "end" | "top" | "bottom";
}

export interface PopoverProps extends OverlayProps {
  /** What it is placed against. */
  anchor: HTMLElement | null;
  side: "start" | "end" | "top" | "bottom";
  align?: "start" | "center" | "end";
  labelledBy?: string;
}

export interface ConfirmationProps extends OverlayProps {
  labelledBy: string;
  describedBy: string;
}

/** One thing a menu offers. */
export interface MenuItem extends Option {
  /** The entry cannot be chosen: it is drawn and focusable, with `aria-disabled`, and reports nothing. */
  disabled?: boolean;
  /** Why or what, as finished text: shown in a `tooltip` while the entry is highlighted. */
  hint?: string;
}

export interface MenuProps {
  /** How big the menu is drawn: the step of the button it opens from. */
  size: Size;
  open: boolean;
  /** The things to do, each a key and its finished text. */
  items: MenuItem[];
  onOpenChange(open: boolean, reason?: CloseReason): void;
  /** An entry is chosen. */
  onChange(key: string): void;
  /** The renderer's button it opens from: rendered as the menu's trigger. */
  children: ReactElement;
}

/** One entry of a navigation: a link, a group of entries, or a button
 *  opening a dialog the renderer draws. */
export interface NavigationEntry {
  /** Issued by the renderer, unique in the navigation. */
  key: string;
  label: string;
  /** The address a link leads to; a group has none. */
  href?: string;
  /** A group's entries, in order; a link has none. */
  items?: NavigationEntry[];
  /** Given, the entry has neither `href` nor `items`: its button opens a
   *  dialog the renderer draws, and is expanded while its key is in `open`. */
  opens?: "dialog";
  /** The entry is current: a link carries it as `aria-current` and
   *  `data-current`, a group's button as `data-current`. */
  current?: "page" | "true";
  /** The renderer's glyph for the entry, hidden from assistive technology:
   *  drawn before the label, and in a rail in place of its first letter. */
  icon?: ReactElement;
}

export interface NavigationProps {
  /** How big the navigation and its panels are drawn. */
  size: Size;
  /** Given, the navigation is a landmark this names; without it, none. */
  label?: string;
  /** In a row, in a column, or in a column of each top-level entry's first
   *  letter. A group opens a panel over the page in a row or a rail, and in
   *  place beneath its button in a column. */
  layout: "horizontal" | "vertical" | "rail";
  items: NavigationEntry[];
  /** Given, the group what does not fit a horizontal row moves into;
   *  without it, every entry stays in the row. */
  more?: { key: string; label: string };
  /** The keys of the open groups, in any order: a group is drawn open when its
   *  key is listed and every group holding it is open. */
  open: string[];
  /** Set on the root as given. */
  attributes?: Record<string, string>;
  onOpenChange(open: string[], reason?: CloseReason): void;
  /** A link is followed: the renderer moves to it. */
  onChange(key: string): void;
}

export interface TabsProps {
  /** How big the tabs are drawn. */
  size: Size;
  /** The tab list's accessible name. */
  label?: string;
  /** The tabs, in order, each a key and its finished text. */
  tabs: Option[];
  /** The chosen tab's key. */
  value: string;
  /** Whether the tabs fill the room they are in: the root and the shown panel then carry `data-fill="true"`. */
  fill: boolean;
  onChange(value: string): void;
  /** The chosen tab's content, and out of sight that of every tab chosen before: drawn in the one panel, which stays mounted as the choice changes. */
  children: ReactNode;
}

export interface TooltipProps {
  open: boolean;
  /** What it says. */
  label: string;
  onOpenChange(open: boolean, reason?: CloseReason): void;
  /** The renderer's element it names: rendered as the tooltip's trigger. */
  children: ReactElement;
}

/** How a toast is announced: `danger` assertively, the others politely. */
export type ToastTone = "info" | "success" | "warning" | "danger";

/** One toast the toaster shows. */
export interface ToastItem {
  /** Issued by the renderer, unique among the items. */
  key: string;
  tone: ToastTone;
  /** The renderer's text and buttons: its `toast-text` and `toast-actions`. */
  children: ReactNode;
}

export interface ToasterProps {
  /** How big the toaster and its toasts are drawn. */
  size: Size;
  /** The toasts shown, oldest first; empty while none is up. */
  items: ToastItem[];
  /** The edge it sits at, and where along it. */
  side: "top" | "bottom";
  align: "start" | "center" | "end";
  /** The region's accessible name. */
  label: string;
  /** The accessible name of every toast's dismiss button. */
  dismissLabel: string;
  /** A toast is dismissed: `escape`, or `close` for its dismiss button and a swipe. */
  onDismiss(key: string, reason: CloseReason): void;
  /** True while the pointer is over the toaster or the focus is inside it. */
  onPauseChange(paused: boolean): void;
}

/** The semantic names of the glyphs the renderer draws. */
export type IconName =
  | "add"
  | "alert"
  | "attach"
  | "close"
  | "collapse"
  | "copy"
  | "delete"
  | "done"
  | "edit"
  | "expand"
  | "export"
  | "filter"
  | "go"
  | "loading"
  | "maximize"
  | "menu"
  | "more"
  | "next"
  | "panel-close"
  | "panel-open"
  | "previous"
  | "regenerate"
  | "remove"
  | "reset"
  | "send"
  | "sort-ascending"
  | "sort-descending"
  | "sortable"
  | "stop";

export interface IconProps {
  name: IconName;
}

/** The control set of `ui_react_controls-7`: a module implementing any of them
 *  exports each under its name. */
export interface Controls {
  TextInput: ComponentType<TextInputProps>;
  PasswordInput: ComponentType<PasswordInputProps>;
  NumberInput: ComponentType<NumberInputProps>;
  TextArea: ComponentType<TextAreaProps>;
  DateInput: ComponentType<DateInputProps>;
  DateTimeInput: ComponentType<DateTimeInputProps>;
  TimeInput: ComponentType<TimeInputProps>;
  TagsInput: ComponentType<TagsInputProps>;
  FileInput: ComponentType<FileInputProps>;
  DateRangeInput: ComponentType<DateRangeInputProps>;
  RangeCalendar: ComponentType<RangeCalendarProps>;
  Checkbox: ComponentType<CheckboxProps>;
  Switch: ComponentType<SwitchProps>;
  Slider: ComponentType<SliderProps>;
  OptionGroup: ComponentType<OptionGroupProps>;
  Select: ComponentType<SelectProps>;
  MultiSelect: ComponentType<MultiSelectProps>;
  Combobox: ComponentType<ComboboxProps>;
  Listbox: ComponentType<ListboxProps>;
  Dialog: ComponentType<DialogProps>;
  Drawer: ComponentType<DrawerProps>;
  Popover: ComponentType<PopoverProps>;
  Confirmation: ComponentType<ConfirmationProps>;
  Menu: ComponentType<MenuProps>;
  Tooltip: ComponentType<TooltipProps>;
  Toaster: ComponentType<ToasterProps>;
  Navigation: ComponentType<NavigationProps>;
  Tabs: ComponentType<TabsProps>;
  Icon: ComponentType<IconProps>;
}

export type ControlName = keyof Controls;
```

## What a module may leave to the page

A controls module may list as `external` only these; the page supplies each
through its import map. Anything else is bundled into the module.

| Specifier | Is |
| --- | --- |
| `react` | React |
| `react/jsx-runtime` | the JSX runtime |
| `react-dom` | `createPortal` and the rest of `react-dom` |

`@telorun/ui-react` is not among them: a control cannot fetch, navigate or read
the page's address.

## A control's mechanics

The layout a control's own elements need to work — a select list's stacking
and size, a slider's track, a switch's thumb, where a dialog or a drawer
sits — is its mechanics, in the `telo.control` layer. Each built-in's
mechanics is a stylesheet of its own, which the application document names by
control (`controls.stylesheets`) and leaves out for a control a set replaces;
a set brings its own as the stylesheet its entry builds, which the application
places in the same layer. The base layer holds the renderer's composition only
and names no part only a control draws.

## In the browser

The application document's `controls` names each set of controls in use —
the module's URL and the controls it exports — and the renderer loads each
through its module loader before it draws the page. The first set naming a
control is the one drawn; a control no set names is the built-in. A control
that cannot be drawn is never replaced by the built-in: it is an `error` node
in the place of the node that was drawing it, coded
`ERR_UI_THEME_CONTROL_LOAD_FAILED` (its module did not load, or does not
export it) or `ERR_UI_THEME_CONTROL_FAILED` (it threw).

## Vectors, scenes and the interpreter

The contract ships as data in the code entry `@telorun/ui-react-contract` of
this module, beside the interpreter that runs it:

- `controls` — this set: each control's props, root part, sub-parts, intents
  and states;
- `vectors` — per control, the props every vector starts from and each
  behaviour vector: props, the steps a person takes and what must follow;
- `parts` — the part list, the renderer's states, the reserved properties and
  the design tokens the renderer's own layer reads (`rendererTokens`) (see
  [the styling contract](styling.md));
- `scenes` — applications that between them draw every part: their documents —
  application, layouts and pages —
  the answers their requests get, and the steps taken on them, with `texts`, the
  application document's keyed texts they are drawn with, which `runScene`
  takes as its `texts` option;
- `runVector` and `runScene` — the interpreter, which drives a DOM window and
  touches nothing else: a host draws the control, or mounts the renderer;
- `tokenProperty` — how a design token is spelled as the custom property the
  page sets (`color.accent` → `--telo-color-accent`), the one projection the
  application's token stylesheet uses;
- `layouts`, `layoutVectors` and `runLayoutVector` — the
  [layout contract](layouts-abi.md), its vectors and their runner.

A step is one of `click`, `press` (a pointer pressed down, `mouse` or
`touch`), `hover` (a mouse pointer moved onto the element), `leave` (a mouse
pointer moved off the element, out of the page), `key` (with
`shift`), `fill`, `focus`, `blur`, `scroll` (the element and everything in it
scrolled to its end), `drop` (files — a name, a type and a size — dragged over
the element and, unless held over it, dropped on it), `wait`, `props` (a
vector's props changed), `respond` (a scene's answers changed) and `expect`. A
scene's answer is a JSON `body`, a `stream` of server-sent events as text, or
`pending`, which never answers; an upload is answered from the same list. An element is named by its `part`,
`text`, `role`, `tag`, `id`, `attributes`, `within` and `index`.
An expectation names the exact intents reported since the last one, where the
focus is, which element the focused one names as its `aria-activedescendant`
(or that it names none), which element describes another through
`aria-describedby` (or that none does), what is drawn and what is not,
attributes, text, and what is drawn outside the application. A scene's
expectation that does not hold yet is looked at again for up to two seconds
before it fails, since a scene's timers race real time on a loaded host; a
vector's is looked at once. The interpreter applies each intent to the prop it
sets, as the renderer would, unless the vector holds that prop; after every
step it also holds the control to its documented parts and states, to the
semantics on the element carrying `id`, and to drawing its overlay parts
outside the application, each in a layer whose root at the end of `<body>`
carries `data-telo-layer`. A closing copy is a child of `<body>` that is
`inert`, carries no `data-telo-layer`, and is neither the application's
element nor a supplied one: nothing in it is an element of the page. A live
layer root keeps `data-telo-layer` while a later modal layer makes it
`inert`, and stays an element of the page.

The built-ins meet every vector and every scene in a
[happy-dom](https://github.com/capricorn86/happy-dom) window, at the one
version the workspace pins, and
[`ui-react-conformance`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui-react-conformance/) holds every
other control set to the same vectors and scenes in the same DOM: the DOM
implementation and its version are part of the contract's oracle.

## How the generation grows

A generation may change until the first release publishing it, candidates
included; from then on, for the life of `ui_react_controls-7`:

- the control set only grows;
- a prop is added only where an implementation ignoring it still meets the
  contract;
- the supplied specifiers only grow.

Anything else — a new value form, a state, a required part, an intent — is
`ui_react_controls-8`. A renderer may host several generations at once; this
one hosts `ui_react_controls-7` alone.

`ui_react_controls-2` differs from `ui_react_controls-1` in:

- two controls, `Navigation` — a ninth layer control, so a set implementing
  the eight of generation 1 is refused — and `Tabs`;
- the parts `navigation`, `nav-toggle`, `nav-item`, `nav-group` (a column's
  group opened in place) and `nav-panel` (a row's or a rail's group, a layer);
- four glyph names, `menu`, `more`, `collapse` and `expand`;
- `Menu`'s entries, which carry no `current`, and its `menu-item`, which
  carries no `data-current`: a menu node is drawn by `Navigation`;
- two interpreter terms, the `hover` step and the `tag` of a target.

`ui_react_controls-3` differs from `ui_react_controls-2` in:

- six glyph names, `attach`, `copy`, `export`, `regenerate`, `send` and
  `stop` — a glyph name is a new prop value, so an `Icon` written for the
  eighteen of generation 2 is a different generation, not a set that draws
  nothing for a chat's icon buttons;
- `Menu`'s entries, which may carry `disabled` and a `hint`: a listing's
  record menu offers an action whose condition does not hold as a disabled
  entry whose hint says why. A disabled entry has `aria-disabled="true"` and
  reports nothing when chosen; a hint is the entry's `title` and
  `aria-description`.
- `Tabs`'s required `fill`, marking its root and the shown `tab-panel` with
  `data-fill="true"` while the `tabs` node fills the room it is in.

`ui_react_controls-4` differs from `ui_react_controls-3` in:

- one control, `Combobox` — a tenth layer control, so a set implementing the
  nine of generation 3 is refused;
- the parts `search-input` (its root), `combobox-content`, `combobox-group` and
  `combobox-item`;
- one interpreter term, the `activeDescendant` of an expectation.

`ui_react_controls-5` differs from `ui_react_controls-4` in:

- one control, `Toaster` — an eleventh layer control, drawn outside the stack,
  so a set implementing the ten of generation 4 is refused;
- the parts `toaster` and `toast` (carrying `data-state` and the new state
  `data-tone`), and the renderer's `toast-text` and `toast-actions` it holds;
- two intents, `onDismiss` and `onPauseChange`;
- one interpreter term, the `leave` step;
- `Menu`'s entries, which take the focus whether or not they are disabled (a
  disabled one is `aria-disabled`, never `disabled`) and show a `hint` in a
  `tooltip` part, in place of the `title` and `aria-description` generation 3
  gave it, with the new `tooltip` sub-part and its `data-state`;
- `Tooltip`'s `aria-describedby` while open;
- one interpreter term, the `describedBy` of an expectation.

`ui_react_controls-6` differs from `ui_react_controls-5` in:

- one control, `RangeCalendar` — not a layer control, so the eleven replaced
  as one unit are unchanged;
- `DateRangeInput`, which is the two typed days alone: its `presets` and
  `weekStart` props, its `date-range-presets` and `date-range-preset` parts and
  their `data-state` are gone, the presets being drawn by the renderer;
- `TextInput`'s root part `range-search`, the search over a date range's presets;
- the parts `range-calendar`, `range-calendar-header`,
  `range-calendar-previous`, `range-calendar-next`, `range-calendar-month-select`, `range-calendar-year-select`,
  `range-calendar-months`, `range-calendar-month-option`,
  `range-calendar-month`, `range-calendar-title`, `range-calendar-grid`,
  `range-calendar-weekday`, `range-calendar-week` and `range-calendar-day`, and
  the states `data-edge` and `data-today`;
- three intents, `onMonthChange`, `onPick` and `onPickWeek`, and a month's
  value form `YYYY-MM`.
- a required `size` prop (`xs`, `sm`, `md`, `lg` or `xl`) on the twenty controls
  that have a size — every entry, choice, picker and list control, `Menu`,
  `Toaster`, `Navigation` and `Tabs`, but no overlay, `Tooltip` or `Icon` — and
  the state `data-size` it is carried on, on the root and on every layer root
  the control draws (`select-content`, `combobox-content`, `menu`, `nav-panel`,
  `toaster`). A control draws every length that depends on it from that
  attribute and draws no size of its own; a set declaring `ui_react_controls-5`
  is refused.

`ui_react_controls-7` differs from `ui_react_controls-6` in:

- one control, `FileInput` — not a layer control, so the eleven replaced as one
  unit are unchanged — and a set implementing the twenty-seven of generation 6
  is refused;
- the parts `files`, `files-choose`, `files-dropzone`, `files-drop`, `file`,
  `file-name`, `file-size` and `file-remove`, and the states `data-size` and
  `data-invalid` on its root;
- two intents, `onFiles` and `onChange`, and a chosen file's value form;
- the interpreter's report of an intent argument that is a `File`, as
  `{ name, type, size }`.

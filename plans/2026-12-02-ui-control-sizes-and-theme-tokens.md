---
status: done
priority: medium
depends-on: []
packages: [modules/ui, modules/ui-react, modules/ui-react-radix, modules/ui-react-conformance, modules/crud-ui, examples/ui-showcase, apps/hub, apps/authoring-agent, docs]
refinement: not-started
tracking: feat/ui-control-sizes
---

# Five control sizes, and a theme configured in one place

## Problem

A theme cannot be configured in one place, and nothing can be drawn at another size.

- **The token set does not reach most of the look.** `Ui.DesignTokens` holds colours, spacing, three radii, four type sizes and two shadows, but `UiReact.defaultTheme`'s stylesheet hard-codes about 97 lengths — a button is `2rem`, a command `1.75rem`, an icon `1rem`, a badge `1.25rem`, a tab bar label `0.6875rem` — and the modal backdrop's colour. Changing a token leaves most of the look as it was, and nothing holds a theme to reading the tokens.
- **Nothing has a size.** A button, an input, a select, a filter bar or a listing's controls are drawn at one size. MUI, Mantine, Chakra and Ant Design let an author pick a control size per component and set an application default.
- **The word `size` already means width** on `Ui.Dialog`, `Ui.Drawer`, `Ui.Panel`, the `Ui.Aside` shape and `Ui.CardLayout`, spelled `small | medium | large [| full]`, while the token scales are spelled `xs … xl`.

## Constraints

None.

## Surface

**Added**

- `Ui.Size` — named shape in `ui`: the five steps `xs | sm | md | lg | xl`.
- `size` on `Ui.ButtonDisplay` (inherited by `Ui.TextButton` and `Ui.IconButton`) — how big a button is drawn, wherever a button display is written.
- `size` on the `badge`, `menu`, `tabs`, `list` and `markdown` nodes — how big the controls the node draws are.
- `size` on `Ui.Form`, `Ui.Prompt`, `Ui.Filters`, `Ui.Listing`, `Ui.Chat` and `Ui.NavigationPane` (inherited by `Ui.Navbar` and `Ui.NavigationColumn`) — how big everything the composite or pane draws itself is.
- `size` on `CrudUi.Admin` — forwarded to its listing and its filter bar, no default.
- `Ui.Defaults` — named shape in `ui`: the application's values for the presentation members an element omits; application-wide members at its top level, one entry per element under `elements`; closed, every member optional.
- `UiReact.App.defaults` — a plain object of the `Ui.Defaults` shape; omitted, every member takes its documented default.
- `defaults.size` — the step (`Ui.Size`) of every control-sized element nothing else sets; reaches only members typed `Ui.Size`, never a width; documented `default: md`.
- `defaults.elements` — the closed map of per-element entries.
- `defaults.elements.button.size`, `defaults.elements.badge.size`, `defaults.elements.menu.size`, `defaults.elements.tabs.size`, `defaults.elements.list.size`, `defaults.elements.markdown.size`, `defaults.elements.form.size`, `defaults.elements.prompt.size`, `defaults.elements.filters.size`, `defaults.elements.listing.size`, `defaults.elements.chat.size`, `defaults.elements.navigationPane.size` — the step of each element that sets none, above `defaults.size`.
- `defaults.elements.page.width` — the width of every page and layout declaring none (a `Ui.PageWidth`); documented `default: full`.
- `defaults.elements.listing.rowActionsDisplay`, `defaults.elements.listing.show.count`, `defaults.elements.list.rowActionsDisplay` — how row actions are drawn and whether a listing shows its count, for every element writing none; documented `auto`, `true`, `auto`.
- `defaults.elements.listLayout.frame`, `defaults.elements.cardLayout.size` — a list layout's frame and a card layout's card width; documented `framed`, `md`.
- `defaults.elements.dialog.size`, `defaults.elements.drawer.side`, `defaults.elements.drawer.size`, `defaults.elements.panel.side`, `defaults.elements.panel.size`, `defaults.elements.popover.side`, `defaults.elements.popover.align` — the placement and width of every surface of that kind writing none, implicit ones included; documented `md`, `end`, `md`, `end`, `md`, `bottom`, `start`.
- `defaults.elements.aside.side`, `defaults.elements.aside.size`, `defaults.elements.aside.frame` — every split view's and page layout's aside; documented `start`, `md`, `flush`.
- `defaults.elements.time.relative` — every `time` node and list time column; documented `false`.
- `fallbackSurface` — the resolved dialog in `UiReact.App`'s application document, which a cold-loaded opened page falls back on.
- `modules/ui/conformance/defaults.json` — rows of (member, own, holder, element entry, application) → value every renderer's resolution answers alike.
- `Ui.DesignTokens` tokens `control-height.xs`, `control-height.sm`, `control-height.md`, `control-height.lg`, `control-height.xl` — the height an entry and a button of one step share; a `px` or `rem` length.
- `Ui.DesignTokens` tokens `font-size.xs`, `radius.xs`, `radius.xl`, `radius.full`, `color.scrim` — the type and corner scales completed to five steps, a pill corner, and the backdrop behind a modal.
- `Ui.DesignTokens` tokens `width.sm`, `width.md`, `width.lg` — the width a surface, side drawer, panel or aside of that step takes; a `px` or `rem` length, as `width.page`.
- `--telo-width-sm`, `--telo-width-md`, `--telo-width-lg` — the custom properties those tokens project to.
- `--telo-control-height-xs` … `--telo-control-height-xl`, `--telo-font-size-xs`, `--telo-radius-xs`, `--telo-radius-xl`, `--telo-radius-full`, `--telo-color-scrim` — the custom properties those tokens project to.
- `ui_react_controls-6` — the controls contract generation the renderer hosts, alone.
- `size` prop on twenty controls of `ui_react_controls-6`: `TextInput`, `NumberInput`, `TextArea`, `DateInput`, `DateTimeInput`, `TimeInput`, `TagsInput`, `DateRangeInput`, `Checkbox`, `Switch`, `Slider`, `OptionGroup`, `Select`, `MultiSelect`, `Combobox`, `Listbox`, `Menu`, `Toaster`, `Navigation`, `Tabs`.
- `data-size="xs|sm|md|lg|xl"` — state on each sized control's root parts and on the layer roots it draws (`select-content`, `combobox-content`, `menu`, `nav-panel`, `toaster`), on every part the renderer draws as a button, and on the roots of `form`, `filters`, `listing`, `chat`, `navbar`, `nav-column` and `badge`.
- `size` prop of the layout contract `ui_react_layouts-2` — the listing's step, additive.
- `size` member of every sized `Ui.SpecNode` branch on the wire — a concrete step in every served document.
- `UiReactConformance.CheckTheme` problems `length-literal`, `color-literal`, `size-unstyled`.
- `UI_SIZE_RESPELLED` — the `ui` library migration rewriting the old width words.
- `UI_PAGE_WIDTH_MOVED` — the `ui-react` library migration moving `UiReact.App`'s `/pageWidth` to `/defaults/elements/page/width` (a `move`, missing containers created).

**Changed**

- `Ui.Dialog.size`, `Ui.Drawer.size` — `small | medium | large | full` → `sm | md | lg | full`, default `md`.
- `Ui.Panel.size`, `Ui.Aside.size`, `Ui.CardLayout.size` — `small | medium | large` → `sm | md | lg`, default `md`.
- `data-size` on `surface`, `aside` and `cards-layout` — values respelled the same way.
- the `badge` node — its own branch of `Ui.Node` / `Ui.SpecNode`, split from `text`.
- the width of a page and a layout declaring none, with no application default written — `contained` → `full`.
- `Ui.Dialog.size`, `Ui.Drawer.side` / `size`, `Ui.Panel.side` / `size`, `Ui.Popover.side` / `align`, `Ui.Aside.side` / `size` / `frame`, `Ui.ListLayout.frame`, `Ui.CardLayout.size`, `Ui.Listing.rowActionsDisplay` / `show.count`, the `list` node's `rowActionsDisplay`, the `time` node's and time column's `relative` — when omitted, take `defaults.elements.<entry>.<member>` first, then the documented default.
- `Ui.OverlaySpec`, `Ui.SurfaceSpec`, `Ui.ListingLayoutSpec`, `Ui.SpecNode` — each application-resolved member also admits `null` ("the application's") in a creation-time result; no served document holds one.

**Removed**

- `ui_react_controls-5` — no longer hosted; a set declaring it is refused.
- `UiReact.App.pageWidth` — replaced by `defaults.elements.page.width`, same meaning; an App still writing it loads through the `UI_PAGE_WIDTH_MOVED` migration.

## Solution

**One scale, one spelling.** The five steps are `xs`, `sm`, `md`, `lg` and `xl`, the named shape `Ui.Size`, spelled as the token scales are. The width sizes of surfaces, asides and card layouts are respelled to the same words (`full` kept where it exists), so a step is written one way in a token name, a node, a kind and a state attribute. A manifest still writing `small`, `medium` or `large` there loads through the `ui` library's `UI_SIZE_RESPELLED` migration — one rewrite per value for `Self.Dialog`, `Self.Drawer`, `Self.Panel`, `Self.Aside` and `Self.CardLayout` — and `telo migrate` writes the new word.

**`size` is how big the element itself is drawn.** It covers what the element draws itself and never the nodes written inside it:

- On `Ui.ButtonDisplay`, so every authored button takes it at one home: a `button` node, a `link` drawn as a button, a `command`, a split view's or layout aside's `toggle` and `actions`, a chat's button displays. A `button` or `command` node written with no `button:` is filled by `ui` as `Ui.TextButton`'s spec, as now. A plain inline `link` has no size.
- On the `badge`, `menu`, `tabs`, `list` (its row actions) and `markdown` (its annotation controls) nodes.
- On `Ui.Form` and `Ui.Prompt` (their fields and actions), `Ui.Filters` (every filter control, chip, toggle, apply and reset button), `Ui.Listing` (toolbar, sort, pager, row actions, delete, the empty state's and create buttons, and its layout's `size` prop), `Ui.Chat`, and `Ui.NavigationPane`.
- Field kinds (`Ui.InputField`, `Ui.ChoiceField`, `Ui.PickerField`, `Ui.DateRangeField`) take none: their holder's size governs them, so one form's fields align. Structure nodes (`box`, `stack`, `columns`, `bar`, `query`) and surfaces pass nothing down. `size` anywhere else is `SCHEMA_VIOLATION`.

**The application's defaults are one object on the App.** `UiReact.App.defaults` holds, at its top level, the application-wide `size`, and under `elements` one entry per element:

| Entry | Members |
| --- | --- |
| `button`, `badge`, `menu`, `tabs`, `markdown`, `form`, `prompt`, `filters`, `chat`, `navigationPane` | `size` |
| `listing` | `size`, `rowActionsDisplay`, `show.count` |
| `list` | `size`, `rowActionsDisplay` |
| `listLayout` | `frame` |
| `cardLayout` | `size` (card width) |
| `dialog` | `size` (width) |
| `drawer`, `panel` | `side`, `size` (width) |
| `popover` | `side`, `align` |
| `aside` | `side`, `size` (width), `frame` |
| `time` | `relative` |
| `page` | `width`, taking over `UiReact.App.pageWidth` with the same meaning |

An entry is named by what the author writes at the element: a node's `type` tag (`button`, `list`, `time`), a kind's name in lowerCamel (`listing`, `listLayout`, `dialog`; an abstract's covers every kind under it, `navigationPane`), a named shape's name (`aside`); a member keeps the element's own key path (`listing.show.count`). Its schema is the `Ui.Defaults` shape `ui` owns, so every element, member and value is closed and typed, a misspelling is refused before the app runs, and a second renderer's App takes the same shape. What each entry covers:

- `button` — every button display: the `button` and `command` nodes, a link drawn as a button, aside toggles and actions.
- `navigationPane` — `Ui.Navbar` and `Ui.NavigationColumn`; `page` — every `Ui.Page` and `Ui.PageLayout`; `aside` — `Ui.SplitView`'s aside and `Ui.PageLayout`'s; `time` — the `time` node and a `list` time column.
- `dialog` — every dialog in a served document: a written `Ui.Dialog`, an `Ui.OpenPage` or `Ui.PickerField` with no `surface`, a dialog `compact`, an overlay filter placement's dialog, and the cold-load fallback.
- `drawer` — every drawer: a written `Ui.Drawer`, a drawer `compact`, and the implicit drawers of the navigation placements (whose `side` the placement fixes, so only `size` resolves) and of an aside's omitted `compact` (whose `side` follows the aside).
- Each kind entry covers every kind extending it; a kind of another module extending `Ui.Surface` directly, like a custom component, has no entry and fills its own members.

- **What may join an element entry:** only a member that is pure presentation resolved in the served document — nothing a request, a write, navigation, a read plan, creation or a static rule reads. Every member above passes: no resource or referrer rule reads one, no read plan or request carries one, and `show.count` only decides whether the pager status and group counts are drawn — the read and its `total` are the same either way. `paging`, `afterSubmit`, `unsaved`, a filter bar's `policy`, and a dialog's `modal` and `dismiss` never join.
- **What may join the top level:** only the application-wide value of a same-named member of the same named shape on element entries, applied below every entry. The top-level `size` is a `Ui.Size`, so it never reaches a surface's, an aside's or a card layout's width; a member of one element, such as a page's `width`, stays in its entry. Nothing else joins the top level: widths and sides are per-kind enums, not one named shape; `frame` draws a different picture on an aside and on a list, with different defaults; and `rowActionsDisplay` would reach only two entries. A `ui` test holds every top-level member to the named shape of each entry member it reaches.

**A page is `full` width unless something says otherwise.** A page's chain stays its own `width`, then `defaults.elements.page.width`, and a layout's its own `width`, then `defaults.elements.page.width`, but the last step of both is now `full` instead of `contained`. A page whose content reads as text or a form — where `width.page` keeps lines readable and inputs from stretching — writes `width: contained`, or an application of such pages writes `defaults: { elements: { page: { width: contained } } }`.

A design system's density is not a default: it is what its token values make each step measure.

**The authoring guidance reaches for defaults first.** Every guide that teaches building a UI presents the ways to change the look in one order, and tells the author to stop at the first that does the job:

1. **The element's own key** — `size`, `width`, `side`, `frame`, … on the one element that differs.
2. **`defaults`** — the same key for every element of a kind in the application (`defaults: { size: sm }`, `defaults: { elements: { dialog: { size: lg } } }`). Typed, checked before the app runs, shown in a visual editor, and kept when the theme changes.
3. **`tokens`** — what a step, a colour or a corner measures, for the brand (`control-height.md`, `color.accent`, `radius.md`); never to make one kind of element bigger or smaller, which is a default.
4. **A stylesheet** — only for what no key or token expresses, and written against the parts and tokens, never literal lengths or colours.

The guides' own examples follow the order: a compact screen is shown with `defaults`, never with a token or CSS rule, and a stylesheet example appears only for a change no key can make.

**`ui` resolves every step; the renderer reads none.** The chain is:

1. the element's own `size`;
2. for a part a sized composite or pane draws itself (a listing's toolbar, create, pager and row actions; a form's fields and actions; a chat's button displays), that holder's resolved step;
3. `defaults.elements.<element>.size` of the App serving the document;
4. `defaults.size`;
5. `md`.

A holder's own step resolves through 1, 3, 4 and 5, so a listing's toolbar button follows the listing (`defaults.elements.listing`), never `defaults.elements.button`; nodes written inside a composite's trees are not its parts and resolve on their own; `CrudUi.Admin` has no entry, since it forwards `size` to its listing and filter bar. `ui` controllers fill what they know at creation and leave `null` — "the application's" — where nothing above them says; `UiReact.App` replaces every `null` from its `defaults` in each page and layout document it serves, in the pass that translates the document. One reader in `@telorun/ui` holds the chain and the page-width chain (replacing `resolvedPageWidth`'s reading of `pageWidth`), with the `md` and `full` constants beside it, held to the shape's documented `default:` values by a test and to `conformance/defaults.json`. A served document holds only concrete steps, so a custom layout component receives a step, never an unresolved value, and a composite placed in two applications is drawn at each application's step.

**Every other member resolves through its entry.** Its own value, then `defaults.elements.<entry>.<member>`, then its documented default — no holder step and no top-level step, which exist for `size` alone. The same reader holds this chain, with the documented defaults as constants held to the schema's `default:` values and to `conformance/defaults.json` (whose rows for these members carry no holder or application column). At creation the surface controllers (`Ui.Dialog`, `Ui.Drawer`, `Ui.Popover`, `Ui.Panel`), the listing, `Ui.ListLayout`, `Ui.CardLayout`, the aside's filling and node resolution (`time`, the `list` node) write a written value as is and leave an omitted one `null`; a dialog's `modal` and `dismiss` are still filled at creation. An implicit surface is exactly what its written form produces, so an omitted `Ui.OpenPage` or `Ui.PickerField` surface stays byte-equal to `{ kind: Ui.Dialog }` before and after serving, and a navigation placement's drawer equals `{ kind: Ui.Drawer, side: start | bottom }`. An aside's omitted `compact` is `null` at creation and is served as the drawer from the aside's resolved side, sized by `defaults.elements.drawer.size` — never from `drawer.side`. `UiReact.App` fills every `null` in the same serving pass, wherever an overlay or surface spec sits (a destination, a field, a compact, a filter or navigation placement), and serves the resolved `{ kind: Ui.Dialog }` as `fallbackSurface` in its application document, which replaces the renderer's built-in cold-load dialog. A fixed part width the renderer chooses itself — the chat's detail viewer dialog, respelled `lg` — is no default and stays.

**The tokens size everything.** `Ui.DesignTokens` gains `control-height.{xs,sm,md,lg,xl}` (a `px` or `rem` length; anything else is `SCHEMA_VIOLATION`, as for `width.page`), `font-size.xs`, `radius.xs`, `radius.xl`, `radius.full` and `color.scrim`. A theme derives every box metric of a step from them — padding, gap, icon and type size as fractions of `--telo-control-height-<step>` or steps of the type scale — so an application's brand moves every control. The `DESIGN_TOKENS` export grows with the kind, held equal by its test. A later viewer "density" choice is a token set chosen per request through `UiReact.App.tokens: [{ tokens, when }]`: it changes what each step measures, never which step is drawn. `Ui.DesignTokens` also gains `width.sm`, `width.md` and `width.lg`, the width scale: a surface's or aside's width step reads `width.<step>`, a measure counted in controls reads the control height of the step in force, and only page composition reads `width.page` / `space.page`.

**`CheckTheme` holds a theme to the tokens.** Over a theme's stylesheets and its control sets' stylesheets:

- `length-literal` — an absolute length (`px`, `rem`, `pt`, …) in any declaration outside the value of a `--telo-*` token: box metrics, spacing, gaps, insets, type size, radius, flex and grid tracks, transforms, and a theme's private custom properties. `0` is allowed; border and outline widths and offsets, shadows and text decoration are exempt.
- `color-literal` — a colour other than `transparent`, `currentColor` or `inherit` outside a `--telo-*` token's value.
- `size-unstyled` — one problem per step no rule selects through `data-size`.

The existing "token never read" problem makes a theme read every new token. `UiReact.defaultTheme`, the `ui-react-radix` theme and the built-in controls' mechanics stylesheets are rewritten to pass; `ui-react`'s tests hold the mechanics to the same two literal rules. The default theme keeps `md` at its current look — `2rem` entries and buttons — and draws its quieter buttons (commands, row actions, pager) at their resolved step too, so at `md` they are `2rem`; an author wanting the compact look writes `size: sm` on the listing.

**A control learns its size as a prop.** `ui_react_controls-6` gives the twenty controls under Surface a required `size` prop. Each puts `data-size` on its root parts and on every layer root it draws, so a select's list is the size of its trigger and a menu the size of the button the renderer opens it from — a layer is drawn at the end of `<body>`, where no ancestor's attribute reaches. `Dialog`, `Drawer`, `Popover` and `Confirmation` take none (they draw renderer content carrying its own steps, and their `surface`'s `data-size` is its width), nor do `Tooltip` (not tied to its trigger) and `Icon` (sized by the part holding it). The renderer marks its own parts the same way; a button outside every sized element (`surface-close`, a toast's action) takes `defaults.elements.button.size`, else `defaults.size`. `data-size` is read with its part, as `data-state` is: on `surface`, `aside` and `cards-layout` it is the width, on every other part the step, and no part carries both. The renderer hosts `-6` alone, and a set declaring `ui_react_controls-5` is `BROWSER_ENTRY_ABI_UNSUPPORTED`. `ui-react-radix`'s set moves to `-6`. The layout contract `ui_react_layouts-2` gains `size` additively, which its growth rule admits; the component ABI `ui_react-1` is unchanged, since a component's size is a prop it declares itself.

**Before / after.** Before, a compact admin screen is a stylesheet overriding a dozen part heights, which the next theme ignores, and a brand cannot change how tall a control is. After, `defaults: { size: sm }` on the App, `defaults: { elements: { listing: { size: sm } } }` for every listing, or `size: sm` on one listing, draws that screen compact under any theme passing `CheckTheme`, and `control-height.sm: 1.75rem` in the brand's token set changes it everywhere.

## Decisions

- **Five t-shirt steps.** Mantine's five control sizes and Material 3 Expressive's XS–XL button sizes, spelled as Telo's `space.` scale already is; numeric steps (Radix Themes) do not say which is the default, and `extra-small …` words would split one scale into two spellings.
- **The width sizes are respelled, not left.** Otherwise one vocabulary spells a step two ways and `size: small` on a button would be refused beside a dialog that accepts it.
- **The key is `size`**, the term MUI, Mantine, Chakra, Ant and Radix converge on; no element carries both a width and a control step, so `controlSize` per element would be a synonym.
- **No cascade through containers.** It would fail at layers, make a composite's look depend on where it is placed, and give `size` two meanings, since a dialog's or an aside's `size` is its width and never flows into what it holds. A composite's `size` covers only what it draws itself — Ant's `Form size`, not its `ConfigProvider` subtree.
- **Application-wide members at the top, one entry per element under `elements`, closed.** The shape of MUI's, Mantine's, Chakra's and Ant's theme objects (top-level values beside `components`) and Arco's `size` beside `componentConfig`; Vuetify's `global` would put a key that is no element among the elements. A top-level member reaches only same-named members of the same named shape, so the control step never reaches a width. The map is `elements`, not `components`: in `ui` a component is a custom browser component, which has no entry, while every entry is a built-in node or kind. Keyed by element rather than kind name because half the sized elements are nodes; closed rather than MUI's any-prop `defaultProps` because a member that creation or a static rule reads cannot be "the application's" when a library composite is checked.
- **Defaults on the App, not the theme.** The theme is the look, chosen per request under the viewer-theme plan; a default on it would re-lay-out the application when a viewer switches look.
- **Pages are full width by default.** `ui`'s screens are app-shaped — listings, tables, boards, calendars, admin — which is what dashboard frameworks default to full width for (Ant Design Pro's `contentWidth: 'Fluid'`, react-admin, Refine); `contained` exists for readable line length and stays one key away on a text or form page.
- **A plain object, not a resource.** A step names a size only against one design system's token values, so a design system's "compact" is its tokens, not a step choice; a shareable defaults resource would carry nothing worth sharing.
- **No component-scoped tokens and no palette expansion now.** Component tokens would make the renderer-neutral vocabulary name one renderer's components — the theme stylesheet against the parts contract is Telo's `styleOverrides` — and `secondary` / `info` / per-role contrast tokens would be reported unread, as no part draws with them.
- **The literal rules are checked, not conventional.** One theme with literal heights would silently ignore `size` and the brand for every application using it.

Bookkeeping: docs (`ui` `design-tokens.md` with the new tokens, `nodes.md`, `form.md`, `listing.md`, `filters.md`, `surfaces.md`, `split-view.md`, `listing-layouts.md`, `chat.md`, `navigation.md` with `size` and the respelled widths, a new `sizes.md` with the step chain, a new `defaults.md` with the `Ui.Defaults` shape, every entry, both chains and the top-level reach rule; `surfaces.md`, `split-view.md`, `listing.md`, `listing-layouts.md` and `nodes.md` with what an omitted member now takes; `ui` `page.md` and `page-layout.md` with `full` as the width a page declaring none takes; `ui-react` `app.md` with `defaults` replacing `pageWidth`, the layout width chain rewritten and `fallbackSurface`, `theme.md`, `styling.md` § Tokens and the state table, `controls-abi.md` with its "differs from `-5`" section, `layouts-abi.md`; `ui-react-conformance` `checks.md` with the three problems); the controls contract data (`controls.json` prop and state rows, the `Size` type in `ui-react-controls.d.ts`, `-6` in `abi.json`), vectors with `size` in every base prop set, scenes drawing each sized part at all five steps, the interpreter's state check; the layout contract data and its declaration; the showcase gaining a sizes page and every `small` / `medium` / `large` it writes respelled, with tests under its `tests/`; every other manifest under `examples/`, `starters/`, `blueprints/` and `modules/` writing an old width word migrated with `telo migrate`; the authoring guidance rewritten to the order above — the hub's `apps/hub/guides/build-ui.md` (served as `guide_build_ui` and rendered as the site's "Building a user interface" page; its App key list replacing `pageWidth` with `defaults`, and its "Themes, styling and custom components" section reordered to defaults, then tokens, then stylesheets, within its byte bound), the authoring-agent primer's UI section, `ui` `defaults.md` and `design-tokens.md` (each pointing to the other in that order), and `ui-react` `theme.md`, `styling.md` and `app.md` (a stylesheet presented as the last resort after `defaults` and `tokens`) — and the "Declarative UI" paragraph of `modules/CLAUDE.md` (its "the `ui` side owns every default" rewritten: surface and layout controllers leave the application-resolved members `null`, the omitted-surface byte-equality holds before and after serving, an aside's omitted compact is served from its resolved side); the benefits ledger's "Swappable themes" entry extended with a brand's token set sizing every control; `Added` fragments for `ui`, `ui-react`, `ui-react-radix`, `ui-react-conformance` and `crud-ui`, each body naming its break (the respelled widths, `pageWidth` moved to `defaults.elements.page.width`, the `-6` rebuild, the literal rules); every manifest in the repo writing `pageWidth` rewritten with `telo migrate`; every page under `examples/`, `starters/`, `blueprints/` and `modules/` holding a form or reading text that relied on the old default given `width: contained` (or its App `defaults: { elements: { page: { width: contained } } }`), and the `ui-react` fragment naming the new default; `telo release floor` on the change.

## Verify

- An App with `defaults: { size: sm }` serves page and layout documents in which every sized element holds `sm` unless it, its holder or its element entry says otherwise, and no served document holds `null`.
- With `defaults: { elements: { listing: { size: lg }, button: { size: xs } } }`, a listing with no `size` draws its toolbar, create, pager and row-action buttons with `data-size="lg"`, and a `button` node on a page draws with `data-size="xs"`.
- An App with no `defaults` serves documents byte-equal to one with `defaults: {}` and to one with `defaults: { elements: {} }` — `md` everywhere, pages and layouts `full`; `defaults: { elements: { page: { width: contained } } }` draws every page and layout declaring no width within `width.page`, and a page writing `width: contained` is drawn contained under either default.
- `defaults: { size: xl }` leaves every dialog, drawer, panel, aside and card layout declaring no `size` at `defaults.elements.<entry>.size`, else `md` width.
- With every entry of the table set to a value other than its documented default, each element declaring none draws it (`data-size`, `data-side`, `data-align`, `data-frame`, row actions in a menu, no `pager-status`, relative times), and each element writing its own keeps its own.
- Under `defaults: { elements: { dialog: { size: lg } } }`, an `Ui.OpenPage` with no `surface` and one with `surface: { kind: Ui.Dialog }` serve byte-equal specs, and a cold-loaded opened page falls back on an `lg` dialog from `fallbackSurface`.
- Under `defaults: { elements: { aside: { side: end }, drawer: { side: start, size: lg } } }`, an aside with no `compact` folds into a drawer from `end` at `lg`.
- A listing with `show: { count: false }` sends the same requests as one without it.
- `defaults: { elements: { listng: … } }`, `defaults: { elements: { listing: { paging: more } } }`, `defaults: { elements: { dialog: { modal: false } } }`, `defaults: { elements: { drawer: { dismiss: … } } }`, `defaults: { size: huge }`, `defaults: { side: end }`, `defaults: { frame: flush }`, `defaults: { rowActionsDisplay: menu }`, `defaults: { listing: { size: sm } }`, `defaults: { global: { size: sm } }` and `defaults: { components: … }` are each `SCHEMA_VIOLATION`; an App writing `pageWidth: full` loads with `UI_PAGE_WIDTH_MOVED`, draws as `defaults: { elements: { page: { width: full } } }`, and `telo migrate` writes that.
- A `ui` test holds every top-level member of `Ui.Defaults` to the named shape of each same-named entry member it reaches.
- `build-ui.md`, the primer and the `ui` / `ui-react` styling docs present the element key, `defaults`, `tokens` and a stylesheet in that order; none shows a size, width, side or frame change made with a token or CSS rule that a key or `defaults` expresses; the authoring agent, asked for "a compact admin screen" and "bigger dialogs", answers with `defaults` and no stylesheet.
- A composite placed in two Apps with different `defaults` is drawn at each App's step; `conformance/defaults.json` passes through the one reader, and no `ui-react` source holds a constant resolving a default of an authored element.
- A `Select` in a `Ui.Form { size: lg }` draws its trigger and its `select-content` both with `data-size="lg"`; a `Menu` opened from a `sm` row action draws its `menu` with `data-size="sm"`.
- Setting `control-height.md` in an App's `tokens` changes the height of every `md` entry and button in the showcase.
- `size` on `Ui.InputField`, on a `box` or on a plain `link` is `SCHEMA_VIOLATION`; `Ui.TextButton { size: xl }` is accepted at every button display slot; `control-height.md: 2em` is `SCHEMA_VIOLATION`.
- A manifest writing `Ui.Dialog { size: small }` loads with `UI_SIZE_RESPELLED`, and `telo migrate` writes `sm`; `size: small` on a sized element after migration is `SCHEMA_VIOLATION`.
- `CheckTheme` passes on `UiReact.defaultTheme` and the `ui-react-radix` theme, and on a fixture theme reports `length-literal` for `height: 2rem`, `color-literal` for `rgb(0 0 0 / 25%)` and `size-unstyled` for a step no rule selects.
- `ui-react-radix`'s set passes `CheckControls` at `-6`; a set declaring `abi: ui_react_controls-5` is refused at `telo check` with `BROWSER_ENTRY_ABI_UNSUPPORTED`.

## Example after the change

The brand's values in one token set, the look (per-part styling and swapped controls) in a theme, and the defaults per element on the application.

```yaml
# The brand: every value a theme reads, in one place.
kind: Ui.DesignTokens
metadata: { name: brand }
# palette
color.background: "#ffffff"
color.surface: "#f8fafc"
color.text: "#0f172a"
color.muted: "#64748b"
color.border: "#e2e8f0"
color.accent: "#1f8fff"
color.accent-text: "#ffffff"
color.danger: "#c4341b"
color.warning: "#b45309"
color.success: "#15803d"
color.scrim: "rgb(15 23 42 / 40%)"
# typography
font.body: !ref inter
font.heading: !ref inter
font.mono: { kind: Font.Family, family: JetBrains Mono }
font-size.xs: 0.75rem
font-size.sm: 0.8125rem
font-size.md: 0.9375rem
font-size.lg: 1.125rem
font-size.xl: 1.375rem
line-height.body: "1.6"
line-height.heading: "1.2"
# spacing
space.xs: 0.25rem
space.sm: 0.5rem
space.md: 0.75rem
space.lg: 1rem
space.xl: 1.5rem
space.page: 1.5rem
width.page: 72rem
# the width scale of surfaces and asides
width.sm: 20rem
width.md: 26rem
width.lg: 36rem
# shape
radius.xs: 2px
radius.sm: 4px
radius.md: 6px
radius.lg: 10px
radius.xl: 16px
radius.full: 9999px
# shadows
shadow.sm: "0 1px 2px rgb(15 23 42 / 8%)"
shadow.md: "0 8px 24px rgb(15 23 42 / 14%)"
# the five control steps
control-height.xs: 1.5rem
control-height.sm: 1.75rem
control-height.md: 2.25rem
control-height.lg: 2.75rem
control-height.xl: 3.25rem
---
kind: Font.Family
metadata: { name: inter }
family: Inter
---
# The look: per-part styling and swapped control implementations.
# Its stylesheet reads only tokens, which CheckTheme enforces.
kind: UiReact.Theme
metadata: { name: look }
stylesheets: [!module-path ./look.css]
controls: [!ref Radix.controls]
---
kind: UiReact.App
metadata: { name: app }
title: Orders
theme: !ref look
tokens: !ref brand
# one application-wide step, then each element's defaults
defaults:
  size: md
  elements:
    button: { size: lg }
    listing: { size: sm, rowActionsDisplay: menu, show: { count: true } }
    listLayout: { frame: flush }
    dialog: { size: lg }
    drawer: { side: end, size: md }
    popover: { side: bottom, align: start }
    aside: { side: end, size: sm, frame: framed }
    time: { relative: true }
    page: { width: full }
pages: [!ref orders]
---
kind: Ui.Page
metadata: { name: orders }
path: /orders
title: Orders
children:
  - type: button
    action: { mutation: !ref refresh, inputs: {}, label: Refresh }
    button: { kind: Ui.TextButton, size: lg }
  - type: composite
    ref:
      kind: Ui.Listing
      presentation: !ref orderPresentation
      model: !ref Order
      size: sm
      layout: { kind: Ui.TableLayout }
```

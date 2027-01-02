# Changelog

## 0.26.0 - 2027-01-02
### Added
* The `theme` of `ui-react-radix` has the new spacing, styles `Ui.Card` and `style: stat`, and draws chart series in fixed colours.

  - A tab row no longer shows a vertical scrollbar it does not need.
  - Chart series 1 to 7 no longer reuse the status colours, and `Geist` is gone from the font stacks.
  - Breaking: the part of one `Ui.CardLayout` record is `card-item`, not `card`.
  - Breaking: a layout component declares `ui_react_layouts-3`, not `ui_react_layouts-2`.
* The theme styles a subagent's steps inside its tool card, the part `chat-tool-steps`.

## 0.25.0 - 2026-12-31
### Added
* The theme styles charts, collapsible sections and forms kept in the address, gives `color.chart-1` to `color.chart-8` for light and dark, and spaces the rows of a `Ui.Grid`.

## 0.24.0 - 2026-12-29
### Added
* A chat shows background tasks: their state on each call, a list with Stop, a line when the model is told, and it follows turns the server starts; texts chatTask*, parts chat-task*.
* Its screens and docs write page nodes as `ui` kinds (`Ui.Value`, `Ui.QueryView`, `Ui.NavigationPage`), so they need the `ui` release that declares them.

## 0.23.0 - 2026-12-26
### Fixed
* The documented application example holds its page in a `Ui.PageRouter`, as `UiReact.App` now requires.
  - Headers and asides of nested layouts stick beneath each other.

## 0.21.0 - 2026-12-21
### Added
* Requires the telo release its imported modules now require; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.
### Fixed
* The date range calendar is more compact.

## 0.18.0 - 2026-12-13
### Added
* Its theme styles the inline-field parts `row-field`, `row-fields` and `row-field-trigger` (the button opening an object or key-value field's popover), which `CheckTheme` now requires.

## 0.17.0 - 2026-12-07
### Added
* The theme styles the file field's parts (a button or a dashed drop target, the chosen files beneath, the drop mark) and the controls entry moves to `ui_react_controls-7`, so it needs a `ui-react` that hosts that generation. The file field itself is drawn by the renderer's built-in.
* The time series chart node is drawn as plain SVG with a legend, drag and keyboard zoom, a hover and keyboard readout and fifteen new styled parts, in the built-in look and in the Radix look.

## 0.16.0 - 2026-12-05
### Added
* The default theme and the Radix theme, and the renderer's own mechanics stylesheets, read only tokens: a control step's lengths are derived from `--telo-control-height-<step>` (`md` keeps the look, `2rem` entries and buttons; commands, row actions and the pager are drawn at their resolved step too), all five steps are styled through `data-size`, the modal backdrop is `color.scrim`, and a bar is one control and two medium spaces tall. A dialog, side drawer, panel and aside of step `sm`, `md` or `lg` measures the new `width.sm`, `width.md` and `width.lg` tokens (a popover, confirmation and toaster the `sm` one), a measure counted in controls (a menu's minimum width, the chat's height) is a multiple of the control height of the step in force, and only page composition reads `width.page` and `space.page`. Breaking: a theme must give `width.sm`, `width.md` and `width.lg` defaults and no longer reads `width.page` for a dialog, menu or drawer; a theme of another module with literal lengths or colours fails `CheckTheme`.
* The Radix control set meets `ui_react_controls-6` and its theme styles the date range parts. A tooltip keeps the `data-state` of the child it wraps instead of overwriting it. A control set built for `ui_react_controls-5` is refused.
* The Radix control set takes the required size prop of ui_react_controls-6 and carries it as data-size on the root of each sized control and on the select, combobox, menu, navigation panel and toaster layers it draws.

## 0.15.0 - 2026-11-29
### Added
* Its controls set and theme implement Toaster, drawn on the DOM beside the Radix layer stack, and move to ui_react_controls-5. Breaking: a controls set written against ui_react_controls-4 is refused, since that generation is no longer hosted.
* The last published version, which pins ui 0.17.0, now stops reading at the telo release this change ships in, through a restrictions: entry: that ui declares an accessor-template field the new telo refuses when the kind registers. An application importing it moves to the new release of the module.
* The menu's entries stay focusable while disabled, carrying aria-disabled instead of the disabled attribute and reporting nothing when chosen, and the hint of the highlighted entry is a tooltip placed beside it and tied to it by aria-describedby; the tooltip control is tied to its element by aria-describedby naming the tooltip part. The theme dims a disabled menu entry, highlighted or not.
* The radix theme styles the `value-error` part the renderer draws in place of a value that failed to evaluate.
* The theme dims a button that is `aria-disabled` without taking the pointer from it, so its reason's tooltip opens, draws `value-error` muted and italic in the size of the text around it, and no longer styles the removed `disabled-text` part.

## 0.14.0 - 2026-11-27
### Added
* Requires the telo release that checks format: path-template, as the ui module it is built with does: an older telo no longer selects this version.
* The Radix theme styles the renamed mutation answer parts (mutation-result, mutation-failure) and the new saving and retry parts of a form autosave; the action, action-result, action-failure, row-answer and row-failure parts it styled before are gone.

## 0.12.0 - 2026-11-22
### Added
* The theme styles the query part, the renderer's query node, in place of the data part it replaces.
### Security
* Refreshed locked dependency versions within their declared ranges, as part of a workspace-wide refresh that clears known security advisories.

## 0.11.0 - 2026-11-19
### Added
* The Radix theme rings a pressed node or record in the text colour while its `press` has the keyboard focus, so the theme styles the renderer's new `press` part and passes `CheckTheme` against it.

## 0.10.0 - 2026-11-15
### Added
* The Radix theme styles the composable-page parts: footer, footer-content, navbar and nav-column, and the aside parts a split view and a page layout share, renamed from split-aside, split-bar, split-actions and split-toggle, with navbar-title, navbar-start and navbar-end renamed from app-title, header-start and header-end. A layout's aside is a chrome column under the sticky header, and a text of the title style is the page's heading. The Navigation control is unchanged: a navigation column in an aside draws it as a column, or as a rail while the aside is folded.

## 0.9.0 - 2026-11-12
### Added
* Styles for the markdown annotation control, the button node and the time element.

## 0.8.0 - 2026-11-09
### Added
* Draws Combobox on Radix at ui_react_controls-4, the search box's suggestion list on Radix's popover, and styles the search box, its chips and the suggestion list.
* Draws the maximize glyph of the controls contract's closed glyph set.
### Fixed
* `requires.telo` now holds the measured floor, raised to the highest floor among the workspace modules this module imports.

## 0.7.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.7.0 - 2026-11-06
### Added
* Draws the controls of ui_react_controls-3, its Icon control gaining the attach, copy, export, regenerate, send and stop glyphs, and styles the chat composer's frame when the buttons sit inside the message box.
* Draws the go, panel-close and panel-open glyphs, draws expand and collapse as chevrons, and styles the frame of a split view's aside and of a list layout, the split toggle's mirrored glyph and a link drawn as a button in the Radix theme.
* Its Tabs control takes the fill prop, marking its root and the shown panel with data-fill and passing the room on to the panel's content, and the theme styles the bar and command parts, draws a chat header's bar at the header's height, and scopes its button, badge and bar heights and a flush split's vertical clipping to parts that do not fill.
* Styles a flush split view as one panel with a rail when folded, the data-embedded frames, the split-bar part, the shared bar height --ui-react-bar-height and the one-line list record with its hover fill in the Radix theme.
* Styles the chat-* parts the ui-react renderer draws for a chat node — the transcript, tool and approval cards, attachments and the message box — with the existing design tokens.
* Styles the markdown-* parts the ui-react renderer draws for a markdown node, tables, task lists and highlighted code blocks included, with the existing design tokens.
* Styles the split, split-aside, split-content and split-toggle parts of the split view in the Radix theme.
* The Icon control draws the done glyph (a check mark), shown on a chat button while it confirms a press.
* The Menu control draws disabled entries with a hint, and the theme styles the record actions menu button.
* The theme draws a chat message's buttons under its card, and rounds and clips a flush split view's content to the split's outer corners.
* The theme lays a split view's aside actions out under the bar as a row with a gap, and as a column in the rail.
* The theme styles the chat's picture thumbnails (chat-attachment-thumbnail) and the media viewer's parts.
* The theme styles the current location: a link with aria-current="page" is emphasised and a record with data-selected is filled.
### Fixed
* No longer styles the chat-earlier part, which the renderer no longer draws: earlier messages are read as the transcript is scrolled.

## 0.5.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.5.0 - 2026-11-01
### Added
* The theme styles a listing's parts and the Load more button and a list's empty cell. Breaking: its rules for the table's toolbar, create button, main area, empty and loading cells now select listing-toolbar, listing-create, listing-main, listing-empty, listing-loading and list-empty, and the panel beside the records sits in listing.
* The theme styles the listing layouts: the sort control, list items, cards, board columns and cards, the calendar's header, days and events, the timeline's axis, lanes and bars, the tree's items and levels, a record's Move to and create buttons and its inline form's place.

## 0.3.0 - 2026-10-23
### Added
* The theme sets its page measure and inset as the `width.page` (`72rem`) and `space.page` (`1.5rem`) design tokens instead of `max-width` and inline padding on the `page`, `main` and `header` parts, and styles the header's row through the new `header-content` part, so a full-width page and a header lined up with a contained page work under it.

## 0.2.0 - 2026-10-23
### Added
* Draws Navigation — in a row or a rail on Radix's navigation menu, each open group's panel at the end of <body>, placed against its button by the primitives' popper, a nested group a submenu of its own; in a column each group's entries in place beneath its button, with no portal or popper; a group's button naming its panel by aria-controls only while it is open, and an entry opening a dialog drawn as a button (aria-haspopup="dialog") expanded while its key is open — and Tabs on Radix's tabs, and styles the navigation parts, nav-group included.
* New module: ui-react-radix exports theme, a UiReact.Theme in Studio's look that styles every part light and dark with the brand's token defaults, and controls, a UiReact.Controls set drawing Select, MultiSelect, Listbox, Checkbox, Dialog, Drawer, Popover, Confirmation, Menu, Tooltip, Navigation, Tabs and Icon on one copy of Radix's primitives and Lucide's icons (browser entry @telorun/ui-react-radix, ui_react_controls-2). An application switches to it with theme: !ref Radix.theme; a theme of another module takes controls whole beside a stylesheet of its own. Its tests hold both to the renderer's contract with UiReactConformance.
* On a narrow screen (`data-compact="true"` on the `app` part) the theme fits the same parts to the width: the header scrolls away with the page and its title, start and end share one row; filter bounds and controls shrink and wrap so no filter is wider than the screen; and a table frame shows an edge shadow while more columns lie beyond it.
* Radix's Navigation draws an entry's icon before its label in a row, a column and a panel, and in a rail in place of the first letter; the Radix theme sizes the glyph and stacks a tab's glyph over its text.
* The Radix theme's header spans the full window width with tighter spacing, so the title, the navigation and the header's own nodes fit one row.
* The Radix theme styles the nav-menu button opening the navigation on a narrow screen, and drops its nav-link rules: the header's navigation is drawn by the Navigation control.
* The Radix theme styles the sidebar, its toggle and its rail, the bottom tab bar, and the tabs of a tabs node.
### Fixed
* The theme draws a chosen picker value that links somewhere in the accent colour with an underline, wraps long unbroken text, values and links inside their box, cuts a long filter chip with an ellipsis, insets sliders so the thumb stays inside its column at either end, and spaces the controls of a filter bar further apart.

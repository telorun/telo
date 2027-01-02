# Changelog

## 0.26.0 - 2027-01-02
### Added
* `UiReactConformance.CheckTheme` checks the `card` and `card-item` parts and an opened page with and without a title.

  - Breaking: a theme styles a `Ui.CardLayout` record as `card-item`; `card` is the `Ui.Card` element.
  - Breaking: a layout component declares `ui_react_layouts-3`, not `ui_react_layouts-2`.
  - Breaking: a theme declaring `overflow-y` on a part that scrolls sideways is reported.

## 0.25.0 - 2026-12-31
### Added
* `CheckTheme` checks the parts of charts, fragments and grids. A theme styling `time-series-*` parts styles the `chart-*` parts instead.
  - `gap`, `grid` or `place-self` setting a property the renderer reserves is reported.
  - `color.chart-1` to `color.chart-8` need a value in every theme.
### Fixed
* A vulnerability scan of the module no longer reports CVE-2026-162252 or CVE-2026-162253 in the `ws` it embeds.

## 0.24.0 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.23.0 - 2026-12-26
### Added
* Works with `ui` pages held by routers; break: `requires.telo` is raised to the first telo release after 0.149.0.

## 0.21.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.18.0 - 2026-12-13
### Added
* `CheckTheme` draws a scene of inline fields — a table column's field and a record's `row-fields`, an object field's and a key-value field's popover opened — and reports a theme that leaves `row-field`, `row-fields` or `row-field-trigger` unstyled.

## 0.17.0 - 2026-12-07
### Added
* Checks the `FileInput` vectors and file scenes of `ui_react_controls-7` against a control set, and judges a theme's file field parts; the supplied-packages check follows the new generation.
* Requires the next telo release: a module it imports now declares grammar only that release reads, so older runtimes refuse it at load.

## 0.16.0 - 2026-12-05
### Added
* `CheckTheme` holds a theme's stylesheets, and its control sets', to the tokens: an absolute non-zero length other than a one-pixel hairline in any declaration is `length-literal`, a colour other than `transparent`, `currentColor` and `inherit` — a colour function with a variable only in its channels and a CSS system colour (`Canvas`, `ButtonFace`, …) included, only a colour written relative to another (`rgb(from var(--token) r g b / 50%)`) excepted — is `color-literal`, and a control step (`xs` … `xl`) no rule selects through `[data-size]` is `size-unstyled`. Only the value of a design token's own custom property in a `:root` rule is exempt; any other `--telo-*` declaration is held to the same rules. Breaking: a theme with literal lengths or colours, a `--telo-*` declaration outside a root rule, or an unstyled step now fails `CheckTheme`, and a theme must give `width.sm`, `width.md` and `width.lg` defaults (otherwise `token-default-missing`).
* `CheckTheme` holds a theme to the date range parts and the `RangeCalendar` control, and the control vectors and scenes are those of `ui_react_controls-6`. Breaking: a stylesheet that leaves the new parts unstyled now reports `part-unstyled`.

## 0.15.0 - 2026-11-29
### Added
* A check's window supplies the renderer the running telo's CEL engine as `@telorun/cel`, resolved through `ctx.resolveBuiltinBrowserEntry`, and draws the `value-error` part among the scenes of the styling contract.
* The checks judge the Toaster layer control and the ui_react_controls-5 generation, with their vectors and scenes moved to it. Breaking: a controls set written against ui_react_controls-4 is refused by these checks, since that generation is no longer hosted.
* The control checks hold a menu to focusing every entry, disabled ones included, and to showing the hint of the highlighted entry as a tooltip linked by aria-describedby, and hold a tooltip to aria-describedby while it is open.
* The last published version, which pins ui 0.17.0, now stops reading at the telo release this change ships in, through a restrictions: entry: that ui declares an accessor-template field the new telo refuses when the kind registers. An application importing it moves to the new release of the module.
* The styling contract's part list no longer holds `disabled-text`, so a theme is not reported for leaving it unstyled, and the scene of a form whose submit condition does not hold expects the submit button `aria-disabled` instead. The module is restricted to a telo that has `ctx.resolveBuiltinBrowserEntry`.

## 0.14.0 - 2026-11-27
### Added
* Requires the telo release carrying the widened context reading that ui now uses, since the module imports ui.
* Requires the telo release that checks format: path-template, as the ui module it is built with does: an older telo no longer selects this version.

## 0.12.0 - 2026-11-22
### Added
* Requires the telo release the `ui` module it imports needs.

## 0.11.0 - 2026-11-19
### Added
* `CheckTheme` reports `property-reserved` for a reservation in a relation to a part, as the renderer's contract now declares them: `position` on any part holding a `press` (in a table, the first `table-cell` of a pressed `table-row`) and on the interactive content after a `press` inside the element it covers, named `holding press: position` and `after press: position`.

## 0.8.0 - 2026-11-09
### Added
* Holds a control set to the Combobox vectors of ui_react_controls-4, and counts Combobox among the layer controls a set implements as one unit (ten).
### Fixed
* `requires.telo` now holds the measured floor, raised to the highest floor among the workspace modules this module imports.

## 0.7.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.7.0 - 2026-11-06
### Added
* A reserved property qualified by a state (a part's, or any part's) is judged only where a theme rule matched a part carrying that state in some scene, so a rule written with :not() of the state keeps the property at rest; property-reserved names the state in its subject and message, and flex, flex-flow, block-size and place-items count as setting the longhands they set.
* Holds control sets to the ui_react_controls-3 contract, whose Icon control draws six more glyph names.
* The reserved-property check counts margin, margin-block, margin-block-start and margin-block-end as setting margin-top and margin-bottom, so a theme cannot set a chat message's block margins through a shorthand or a logical name.

## 0.6.0 - 2026-11-04
### Fixed
* CheckTheme runs the renderer's scenes with their keyed texts (`scenes.texts`), the shape the renderer now reads.

## 0.5.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.3.0 - 2026-10-23
### Added
* `CheckTheme` counts a token the renderer itself reads (the contract's `rendererTokens`) as read, still asking the theme for its default, and treats `padding`, `padding-left`, `padding-right`, `padding-inline-start` / `-end` as setting a reserved `padding-inline`, `margin`, `margin-left`, `margin-right`, `margin-inline-start` / `-end` as setting a reserved `margin-inline`, `grid-area` and `grid-column-start` / `-end` as setting a reserved `grid-column`, and `max-inline-size` as setting a reserved `max-width`.

## 0.2.0 - 2026-10-23
### Added
* A rule setting background, mask, -webkit-mask or -webkit-mask-image on a part is held to that part's reserved background-color or mask-image, and the vector host turns an element spec at any depth of a prop into an element, so a Navigation vector hands an entry its icon.
* Checks against ui_react_controls-2: a set's nine layer controls, the Navigation and Tabs vectors, and a tooltip opened over a menu node's navigation panel that Escape closes alone.
* New module: UiReactConformance.CheckTheme and UiReactConformance.CheckControls hold a ui-react theme or control set to the renderer's contract from the publishing module's own tests, answering { problems: [{ check, subject, message }] } — unstyled parts, stale unstyled entries, reserved layout properties, design tokens the theme gives no default or never reads, unparseable stylesheets, scenes that break under the theme's controls, failed behaviour vectors (each layer drawn in a root marked data-telo-layer) and sets that do not load — in a happy-dom window, one worker per check. The token names come from ui's @telorun/ui entry and their CSS spelling from ui-react's @telorun/ui-react-contract.

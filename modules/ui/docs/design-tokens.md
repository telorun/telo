# Ui.DesignTokens

An interface's brand: its colours, radii, spacing, shadows, type sizes,
typefaces, the height of a control at each size and page measure and inset, by name. Where a value is left to the application rather than one resource, see [the application's defaults](defaults.md) first. It says nothing about how anything is drawn — a renderer's
theme reads the tokens, so one token set works under any theme, and changing
the theme keeps the brand.

Each token is a field of the resource itself:

```yaml
kind: Ui.DesignTokens
metadata: { name: brand }
color.accent: "#1f8fff"
color.danger: "#c4341b"
radius.md: 6px
font.body: !ref inter
```

## Tokens

The set is closed: a name outside it is refused (`SCHEMA_VIOLATION`), so a
misspelled token never silently does nothing.

| Group | Tokens |
| --- | --- |
| `color.` | `background`, `surface`, `text`, `muted`, `border`, `accent`, `accent-text`, `danger`, `warning`, `success`, `scrim`, `chart-1` to `chart-8` |
| `radius.` | `xs`, `sm`, `md`, `lg`, `xl`, `full` |
| `space.` | `xs`, `sm`, `md`, `lg`, `xl`, `page` |
| `shadow.` | `sm`, `md` |
| `font.` | `body`, `heading`, `mono` |
| `font-size.` | `xs`, `sm`, `md`, `lg`, `xl` |
| `control-height.` | `xs`, `sm`, `md`, `lg`, `xl` |
| `line-height.` | `body`, `heading` |
| `width.` | `page`, `sm`, `md`, `lg` |

A `font.` token is a `!ref` to a `Font.Family`; every other value is a CSS
value, written as a string. `width.page` is the widest a
[contained page](page.md#width)'s content is drawn, a CSS length in `px` or
`rem` (`64rem`); `none`, an `em` length or any other value is refused
(`SCHEMA_VIOLATION`) — a page with no maximum is a `full` one, and an `em`
length would resolve against the font size of each part using it, so a page
and a header in different type sizes would not line up. `space.page` is the
inline space between the edge of the room a page has and its content — and
the header's — in the same grammar (`1.5rem`, `0`). A token left out keeps
the theme's value.

The names are also code: the module's code entry `@telorun/ui` exports them as
`DESIGN_TOKENS`, spelled as above, for whatever reads a token set by name — a
check that a theme gives every token a value reads them there rather than
copying the list. A unit test holds the export equal to the kind's schema.

A renderer projects each token to a CSS custom property named
`--telo-<token with dots as hyphens>` — `color.accent-text` is
`--telo-color-accent-text`, the spelling `ui-react` exports as `tokenProperty`
from its `@telorun/ui-react-contract` entry — and serves a family's faces from
its declaration.

## Where a token set is used

`ui` declares the vocabulary only. With `ui-react`, a token set is a theme's
defaults (`UiReact.Theme.tokens`) or an application's brand
(`UiReact.App.tokens`, one set or a list chosen per request); see
[the application](https://hub.telo.run/module/oci/ghcr.io/telorun/ui-react/) and
[themes](https://hub.telo.run/module/oci/ghcr.io/telorun/ui-react/).

## The width scale

`width.sm`, `width.md` and `width.lg` are the width a dialog, side drawer,
panel or aside of that step takes (`full` is the viewport, never a token). Each
is a CSS length in `px` or `rem`, in the grammar of `width.page`; an `em` length
or any other value is refused (`SCHEMA_VIOLATION`). Card tracks are a proportion
of the step's width, so a `Ui.CardLayout` of step `md` follows `width.md` too.
They project to `--telo-width-sm`, `--telo-width-md` and `--telo-width-lg`.

Dialogs bigger everywhere is a `defaults` change — the application's
`defaults.elements.dialog.size: lg` ([defaults](defaults.md)) — while what `md`
itself measures is `width.md`, which moves every surface and aside of that step
together. A measure counted in controls reads the control height of the step in
force, and only page composition reads `width.page` and `space.page`.

## Control heights

`control-height.<step>` is the height an entry and a button of that
[control step](sizes.md) share, so a button sits level with an input beside it at
every size. Each is a CSS length in `px` or `rem`; an `em` length would resolve
against each part's own font size, so it is refused (`SCHEMA_VIOLATION`).
`color.scrim` is the backdrop behind a modal surface.

## Chart colours

`color.chart-1` to `color.chart-8` are the series of a [chart](chart.md), in order; the ninth series starts over. Give all eight, for light and for dark:

- Each at least 3:1 against `color.surface` and `color.background`, so a thin line is seen.
- Any two apart in lightness as well as in hue, so people who do not tell red from green still tell the series apart.
- `chart-3` and `chart-6` well apart in lightness: they stand for a rise and a fall.

A heatmap runs from a pale `chart-1` to `chart-1`, and a scale around a middle from `chart-2` to `chart-1`. A colour is never the only sign of anything: every series is named in the legend, the tooltip and the table.

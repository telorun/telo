# Drawing a picture

`SvgChart.Render` is an operation: its `inputType` says what one picture is drawn from, `rows` is a path to the list drawn, and `chart` any chart of the `visualization` module. An element of that list is `row` in every expression of the chart, so a misspelt column is `CEL_UNKNOWN_FIELD` in `telo check`.

Beside `row`, a chart reads the application's `variables`, and `data`, the inputs of the call. An axis can follow a period, and a rule a target, that comes with it:

```yaml
kind: SvgChart.Render
metadata: { name: picture }
inputType: !ref LoadPicture # { from, to, target, points }
rows: !path "inputs.points"
chart:
  kind: Visualization.Plot
  scales: { x: { kind: Visualization.TimeScale, domain: { min: !cel "data.from", max: !cel "data.to" } } }
  marks:
    - { kind: Visualization.LineMark, x: !cel "row.time", y: !cel "row.value" }
    - { kind: Visualization.RuleMark, y: !cel "data.target", label: Target }
```

A target left out of the call draws no line. Inside the chart the inputs are called `data`, as on a page. `rows` and the settings below read them as `inputs`.

## Other rows over it

`overlays` draw rows of another list on the same axes. Each names its rows, and `row` is one of them:

```yaml
overlays:
  - rows: !path "inputs.releases"
    marks: [{ kind: Visualization.RuleMark, x: !cel "row.releasedAt", label: Release }]
```

Only a `Plot` has axes to share: over any other chart it is `VISUALIZATION_SCALE_MISMATCH`. The outlines of a map over a plot that is none are `VISUALIZATION_COORDINATES_MISMATCH`.

## What each call decides

`title`, `description`, `width`, `height`, `locale`, `timeZone` and `weekStart` may each be computed from `inputs`:

```yaml
title: Revenue by region
locale: !cel "inputs.customer.language"
timeZone: !cel "inputs.customer.timeZone"
```

| Field | Omitted |
| --- | --- |
| `locale` | the application's `lang` |
| `timeZone` | `UTC` |
| `weekStart` | `monday` |
| `width` | 640 |
| `height` | the chart's own, at most 360: a `Stat`, a table, a `Funnel` and a `Gauge` are as high as what they hold, every other chart is 360 |

The locale writes numbers and dates, and shows every text in it that the application's `translations` have. The words the chart writes itself, such as "3 more rows", are in fifteen languages, and in English for any other.

`title` and `description` are not drawn. They are what a screen reader says of the picture, so write a visible heading where you place it.

A legend with more entries than it has room for ends in a count of those left out, such as `+12`. A higher picture holds more of them.

## Its type

Without `font` the picture names `sans-serif` and is laid out by average widths, which leaves labels a little more or less room than they need. Measured in the typeface it is shown in, it fits:

```yaml
font:
  size: 11
  metrics: { kind: Font.Measure, family: !ref brand }
```

An SVG holds the name of a typeface, never its file. Whatever shows the picture has to have it: a PDF embeds it, a page serves it. [Sharing one typeface](https://hub.telo.run/module/oci/ghcr.io/telorun/pdfmake/) between a chart and a PDF takes one `Font.Family`.

`palette` replaces the colours of the categories, each `#rrggbb`. Scales of amounts are then shades of the first two.

## What the markup holds

The document is complete in itself. It loads no image, style or font, runs no script, and paints no background, so it takes the colour of what it stands on. Every text out of a row is written as text, whatever it holds, and a colour that would load something, such as `url(…)`, fails the call. Several pictures can stand in one page.

A picture holds a shape per row. 10,000 points are about 900 KB of markup and 85 KB compressed, and a line through as many rows 130 KB. Group rows that fall on one pixel before you draw them.

## What fails a call

| Code | Where |
| --- | --- |
| `ERR_VISUALIZATION_SCALE_MISMATCH` | a value has no place on its scale; `data` holds `channel`, `value` and `scale` |
| `ERR_VISUALIZATION_COORDINATES_MISMATCH` | outlines are drawn over a plot that is no map |
| `ERR_VISUALIZATION_LIMIT_EXCEEDED` | the chart is larger than one is drawn: more than 400 `panels` of a `facet`, 1,000 `things` in a `Network` or 100,000 `places` in a plot or pivot table, or expressions past their `evaluation` budget; `data` holds `limit`, `maximum` and, where counted, `actual` |
| `ERR_CHART_DATA_INVALID` | an expression fails on a row, a published drawing function fails, a colour is none, or a computed setting does not fit |

A list without rows is no failure: the axes are drawn, and nothing on them.

# Ui.TimeSeriesChart

An interactive chart of time series over a range: lines or filled areas, stacked
or not. The viewer drags across it to zoom, clicks a legend entry to hide or show
a series, and reads every shown series' value at one instant with the pointer or
the arrow keys. It is a [composite](composite.md), so it is placed with
`{ type: composite, ref: … }`, and it names no source of data: it draws the
series a [query](query.md) answers, whatever served them.

```yaml
- type: query
  query: !ref cpu
  content:
    - type: composite
      ref:
        kind: Ui.TimeSeriesChart
        series: !cel "data.series"
        label: !cel "series.labels.host"
        from: !cel "query.from"
        to: !cel "query.to"
        mode: area
        format: percent
        zoom: { from: from, to: to }
```

## The series

`series` is a [delegated](conditions.md) value over the roots where the chart is
placed — `data` inside a query node, `query`, `params` — yielding a list. Each
entry is a series: `labels` (a map of strings) and `points`, each point a `time`
(a `date-time` string) and a `value`.

```json
{ "series": [{ "labels": { "host": "a" }, "points": [{ "time": "2026-11-05T10:00:00Z", "value": 0.4 }] }] }
```

A value that is not a finite number — `NaN`, `+Inf`, `-Inf` (as the number or as
that text), `null` — is a **gap**: the line breaks there, a run of one point is
drawn as a dot, and the readout says there is no value. A point whose `time` is
no date is left out. `telo check` types `series` against the shape above, so a
member the answer lacks, or something that is not a list, is refused before the
app runs.

`label` names a series in the legend and the readout. It is an expression over
`series` — the one series being named — beside the roots where the chart is
placed; omitted, a series is named by its labels as `name=value` pairs in name
order, and `Series 1`, `Series 2` … when it has none.

## The range

`from` and `to` (each a `date-time` string, an expression over the placing
roots) say the range drawn. Either omitted is the data's own earliest or latest
point. A chart with no value inside the range draws a notice instead of a plot.

## Zoom

Dragging across the plot zooms to the span dragged; with the keyboard, `+` halves
the range around the readout (or the middle) and `-` doubles it. A *Reset zoom*
button appears while the chart is zoomed. Without `zoom` a zoom lasts as long as
the chart is shown.

`zoom: { from, to }` names two query parameters of the page address. A zoom is
**written there**, replacing the entry and never adding one, and removed when the
zoom is reset; the page reads the parameters back as its `query` and gives them
to the chart as its `from` and `to`, which is how one range drives the chart, the
query that reads the series, and anything else on the page. A chart whose `from`
or `to` changes — the page's range moved — shows that range again.

```yaml
kind: Ui.Query
metadata: { name: cpu }
model: !ref CpuAnswer
query: { from: { type: string, format: date-time }, to: { type: string, format: date-time } }
url:
  path: /api/cpu
  queryParams: { from: !cel "query.from", to: !cel "query.to" }
```

The page declares the same two parameters under its own `query`. The names must
not begin with `_telo`, which the renderer keeps.

## Drawing

| Field | | |
| --- | --- | --- |
| `mode` | `line` | `line` or `area`; an area is filled down to zero |
| `stacked` | `false` | each series is drawn on top of those before it, added at the instants they share (a range query's series share all of them); the readout still shows each series' own value |
| `format` | `number` | `number`; `percent`, a ratio where `1` is 100 %; `bytes`, binary units (`KiB`, `MiB` …); `duration`, seconds written as `ms`, `s`, `min`, `h` or `d`. All in the viewer's language |
| `unit` | none | a `Text` written after every value on the axis and in the readout, as in `req/s` |

Times are written in the viewer's zone — the one the server delivered, never the
browser's own. Colours come from the theme's design tokens, eight in turn, the
same in the legend, the plot and the readout; a series hidden from the legend
keeps its colour.

## Using it without a mouse

The plot takes the focus. `←` and `→` move the readout from one instant to the
next, `Home` and `End` to the first and last, `Escape` clears it, `+` and `-`
zoom. The readout is a live region; the legend entries are buttons with
`aria-pressed`. Its texts are [ui's own](texts.md) and translated with the rest.

## What a renderer receives

A `time-series-chart` node: `series` (a binding), `label`, `from` and `to` (a
binding or `null`), `mode`, `stacked`, `format`, `unit` (a text or `null`), `zoom`
(`{ from, to }` or `null`) and `fill`; every member present. `fill` has no effect
on a chart, whose height is fixed. The renderer is described in
[`ui-react`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui-react/).

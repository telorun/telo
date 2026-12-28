# Ui.Chart

A chart of the rows a page reads: bars, lines, areas, points, heatmaps, pies, maps, treemaps, tables, single figures and charts of your own. It is a [composite](composite.md), placed like any [element](elements.md). What is drawn is declared with the kinds of [`visualization`](https://hub.telo.run/module/oci/ghcr.io/telorun/visualization/); `Ui.Chart` gives them the page's rows and lets a viewer use them.

```yaml
- kind: Ui.QueryView
  query: !ref sales
  content:
    - kind: Ui.Chart
      title: Revenue by region
      model: !ref RegionRevenue
      rows: !cel "data.regions"
      chart:
        kind: Visualization.Plot
        marks: [{ kind: Visualization.BarMark, x: !cel "row.revenue", y: !cel "row.region" }]
```

| Field | | |
| --- | --- | --- |
| `title` | | what the chart is called, a text or `{ text, values }` over the roots where the chart is placed |
| `description` | | a line under the title, over the same roots |
| `model` | required | the shape of one row, which types `row` in the chart |
| `rows` | required | the rows, a [delegated](conditions.md) value over the roots where the chart is placed: `data` inside a query view, `query`, `params`. It is a list of `model`, so reshape an answer here |
| `chart` | required | any `Visualization.Chart`, written in place or named with `!ref` |
| `overlays` | | marks of other rows over the same axes: a list of `{ model, rows, marks }` |
| `to` | | the [destination](presses.md) pressing one of the rows opens, over that `row` |
| `timeZone` | the viewer's | the zone dates are written and ticks are placed in, a listed name such as `Europe/Warsaw` |
| `weekStart` | `monday` | `monday`, `saturday` or `sunday` |

The title stands above the chart, its menu at the end of the same row. It also names the chart: to a screen reader, on the whole screen, in the picture downloaded and in the names of the files. A chart without one is announced and saved as a chart alone.

A chart is as high as what it draws: a `Stat`, a funnel or a gauge takes the height it needs, a plot 260 pixels, or what the theme gives the `chart-frame` part. With [`fill: true`](nodes.md#filling-the-room) it takes all the height its container leaves.

An axis is titled by its scale's `title`, or by the `title` of the property its channel reads. A `title` written on the scale is translated like any text of the page; one that comes from the model is shown as written.

## Rows of another source

Each overlay's marks read the `row` of its own `model`:

```yaml
overlays:
  - model: !ref Release
    rows: !cel "data.releases"
    marks: [{ kind: Visualization.RuleMark, x: !cel "row.releasedAt", label: { text: "{$version}", values: { version: !cel "row.version" } } }]
```

Only a `Plot` has axes to share. `telo check` refuses overlays on any other chart (`VISUALIZATION_SCALE_MISMATCH`), and a `ShapeMark` over a plot without `GeographicCoordinates` (`VISUALIZATION_COORDINATES_MISMATCH`).

## Selecting and zooming

The `selections` of a plot name query parameters of the page. A press writes the value pressed, and pressing it again clears it. Where a form of the page starts the parameter with a value, that value is the selection until another is made, and clearing writes an empty one, `region=`. A drag writes the two ends of the range dragged over, and *Reset zoom* takes them out; it is offered while both hold a place on the axis, not for a period the page is set to by its name. The address is replaced, so *Back* still leaves the page. Whatever reads the parameters follows: the query behind the chart, a table beside it, another chart.

```yaml
kind: Ui.Page
path: /cpu
title: CPU
query: { from: { type: string, format: date-time }, to: { type: string, format: date-time } }
children: [!ref cpuView]
```

with `selections: [{ kind: Visualization.IntervalSelection, channel: x, from: from, to: to }]` in the chart, and a query whose `url` sends `query.from` and `query.to`. The page declares the parameters under `query`; their names must not begin with `_telo`.

An axis covers its data. To keep it at what the page asks for, whether or not there is data for all of it, write the ends of its scale's `domain` over the same roots as `rows`:

```yaml
scales:
  x: { kind: Visualization.TimeScale, domain: { min: !cel "query.from", max: !cel "query.to" } }
```

An end that is null or not in the address is the data's own, so the axis covers the data until the address holds a range. A mark at such a value, `y: !cel "query.goal"`, is not drawn until the address holds one. A scale covers the whole chart, so its ends read no `row`.

## Opening a row

```yaml
- kind: Ui.Chart
  model: !ref RegionRevenue
  rows: !cel "data.regions"
  chart:
    kind: Visualization.Plot
    marks: [{ kind: Visualization.BarMark, x: !cel "row.revenue", y: !cel "row.region" }]
  to: { kind: Ui.Navigate, href: { path: "/regions/{region}", pathParams: { region: !cel "row.region" } } }
```

Pressing a bar, a point or a line of the table opens the place of its row, and so does `Enter` on the value being read. What stands for several rows, such as the box of a box plot, or for none, such as a goal's line, opens nothing, and neither do the marks of an overlay. `row` and the roots around the chart are read; `previous` is null, since `Ui.Chart` compares its rows with nothing.

Where a press could also select, because the plot has a `PointSelection`, a small menu asks which: *Select*, or *Clear selection* on what is selected, and *Open*. A drag still zooms.

## What a viewer has

- A tooltip with the value of every series at the place read. Charts on one page that share a time axis mark the same instant.
- A legend whose entries hide and show a series.
- Every value from the keyboard, said aloud: the arrow keys read, `Enter` selects or opens, `Shift` with the arrows marks a range, `+` and `-` zoom, `Escape` stops.
- A menu, before the picture in the tab order: the values as a table, a CSV file, an SVG picture, the whole screen.

A `Table` and a `PivotTable` are drawn as tables, with every row. A chart with no rows says there is nothing to show, under its title. One that cannot be drawn, such as a zero on a logarithmic scale, shows why in its place, and the rest of the page stands. A chart too large to draw, or whose expressions cost too much, shows `ERR_VISUALIZATION_LIMIT_EXCEEDED` in its place.

## In a kind of your own

In the body of a kind, write the chart inline, as on a page:

```yaml
kind: Telo.Definition
metadata: { name: LoadChart }
extends: Ui.Composite
schema: { type: object }
resources:
  - kind: Ui.Chart
    metadata: { name: view }
    model: !ref LoadPoint
    rows: !cel "data.points"
    chart:
      kind: Visualization.Plot
      marks: [{ kind: Visualization.LineMark, x: !cel "row.time", y: !cel "row.value" }]
invoke: !ref view
```

A channel may mix the row with `variables`, and may be text written with `!interpolate`.

## From Ui.TimeSeriesChart

`Ui.TimeSeriesChart` is gone. Before:

```yaml
- kind: Ui.TimeSeriesChart
  series: !cel "data.series"
  label: !cel "series.labels.host"
  mode: area
  stacked: true
  format: percent
  zoom: { from: from, to: to }
```

After, with `visualization` among the imports:

```yaml
- kind: Ui.Chart
  model:
    kind: Telo.JsonSchema
    schema:
      type: object
      required: [host, time, value]
      additionalProperties: false
      properties: { host: { type: string }, time: { type: string, format: date-time }, value: { type: number } }
  rows: !cel "flatten(data.series.map(s, s.points.map(p, {'host': s.labels.host, 'time': p.time, 'value': p.value})))"
  chart:
    kind: Visualization.Plot
    scales: { y: { kind: Visualization.LinearScale, format: { unit: percent } } }
    marks: [{ kind: Visualization.AreaMark, x: !cel "row.time", y: !cel "row.value", color: !cel "row.host" }]
    selections: [{ kind: Visualization.IntervalSelection, channel: x, from: from, to: to }]
```

| Before | Now |
| --- | --- |
| `series`, `label` | `rows`, one per point, each with the name of its series |
| `mode: line` | a `LineMark` |
| `mode: area` | an `AreaMark`, stacked; `stack: none` when it was not |
| `format`, `unit` | the `format` of the scale: `unit` is `percent`, `bytes` or `duration`, and `suffix` is a text after the number |
| `zoom` | an `IntervalSelection`. Without one a chart does not zoom |
| `from`, `to` | the points given. A time axis covers them, unless its scale's `domain` says otherwise: `domain: { min: !cel "query.from", max: !cel "query.to" }` |
| a value that is no number | `null` in a row leaves a gap |

## What a renderer receives

A [`chart` node](nodes.md#chart).

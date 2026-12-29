# From the earlier kinds

`SvgChart.Pie`, `Donut`, `Bar`, `Line`, `Area` and `Scatter`, and the abstracts `Chart` and `Cartesian`, are replaced by `SvgChart.Render` with a chart of the `visualization` module. Nothing rewrites them for you: a series list and a format string have no literal counterpart.

Before:

```yaml
kind: SvgChart.Donut
metadata: { name: revenueByRegion }
inputType: !ref RegionRevenue
rows: !cel "inputs.rows"
category: !cel "row.region"
value: !cel "row.revenue"
title: Revenue by region
innerRadius: 0.62
width: 480
height: 260
```

After:

```yaml
kind: SvgChart.Render
metadata: { name: revenueByRegion }
inputType: !ref RegionRevenue
rows: !path "inputs.rows"
title: Revenue by region
width: 480
height: 260
chart:
  kind: Visualization.Plot
  coordinates: { kind: Visualization.PolarCoordinates, innerRadius: 0.62 }
  marks: [{ kind: Visualization.SectorMark, angle: !cel "row.revenue", color: !cel "row.region" }]
```

Stacked bars, before:

```yaml
kind: SvgChart.Bar
metadata: { name: revenueByChannel }
inputType: !ref SalesRows
rows: !cel "inputs.rows"
x: { value: !cel "row.region", scale: band, title: Region }
y: { value: !cel "row.revenue", title: Revenue, tickFormat: "$.2s" }
series: !cel "row.channel"
stacked: true
legend: { placement: bottom }
```

After:

```yaml
kind: SvgChart.Render
metadata: { name: revenueByChannel }
inputType: !ref SalesRows
rows: !path "inputs.rows"
chart:
  kind: Visualization.Plot
  legend: bottom
  scales: { y: { kind: Visualization.LinearScale, format: { unit: USD, compact: true } } }
  marks: [{ kind: Visualization.BarMark, x: !cel "row.region", y: !cel "row.revenue", color: !cel "row.channel" }]
```

| Before | After |
| --- | --- |
| no `inputType` | required |
| `rows: !cel "inputs.rows"` | `rows: !path "inputs.rows"` |
| `Pie`, `Donut` | a `SectorMark`, `innerRadius` on `PolarCoordinates` |
| `Bar`, `Line`, `Area`, `Scatter` | a `BarMark`, `LineMark`, `AreaMark`, `PointMark` |
| `series` | the mark's `color` |
| `stacked: false` | `stack: none` on the mark |
| `size` of a scatter | the mark's `size` |
| `x.scale`, `x.domain` | a scale of `scales.x`, such as `LogarithmicScale`, its `domain` ends reading the inputs as `data` |
| an axis or legend `title` | the `title` of the property it reads, or of the scale |
| `tickFormat`, a label's format | `format` of the scale or the mark, a `NumberFormat` |
| `labels` | a `TextMark` |
| `title`, drawn above the plot | read out by a screen reader; write the heading where the picture stands |
| `index` and `rows` in an expression | a column of the row |
| an instant as epoch milliseconds | a `date-time` text |

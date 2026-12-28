# visualization

Charts described as data: layers of marks over shared axes, and the charts no mark can draw. A chart says what each visual property reads of a row, and whatever holds it says what a row is, so a misspelt property is refused before anything is drawn. The module draws nothing itself: a chart is one declaration, and whoever holds it draws it.

```yaml
imports:
  Visualization: oci://ghcr.io/telorun/visualization@<version>
```

## Why use this

- **One grammar, not one kind per picture.** A target line, an error band or last year's figures are another layer on the chart you have, never another chart kind.
- **Typed channels.** `x: !cel "row.revenue"` is checked against the row, so a renamed field is an error at the mark, not an empty chart.
- **Your own marks.** A library publishes a drawing function, and every chart can use it.

## Example

Revenue per month and region as stacked bars, with a target line:

```yaml
kind: Visualization.Plot
scales: { y: { kind: Visualization.LinearScale, domain: { min: 0 } } }
marks:
  - { kind: Visualization.BarMark, x: !cel "row.orderedAt", y: !cel "row.revenue", color: !cel "row.region" }
  - { kind: Visualization.RuleMark, y: 100000, label: Target }
```

## Kinds

| Kinds | What they are |
| --- | --- |
| `Plot` | Layers of marks over shared axes |
| `Treemap`, `Sunburst`, `Sankey`, `Network`, `Funnel`, `Gauge`, `Stat`, `Table`, `PivotTable` | Charts no mark over one row can draw |
| `BarMark`, `LineMark`, `AreaMark`, `PointMark`, `RuleMark`, `RectangleMark`, `SectorMark`, `TextMark`, `ShapeMark`, `BoxPlotMark`, `CandlestickMark` | The layers of a plot |
| `LinearScale`, `LogarithmicScale`, `TimeScale`, `BandScale`, `PointScale`, `OrdinalScale`, `SequentialScale`, `DivergingScale`, `ThresholdScale` | How values become positions, colours and sizes |
| `PolarCoordinates`, `GeographicCoordinates` | A circle or a map in place of two axes |
| `PointSelection`, `IntervalSelection` | What pressing or brushing a plot writes |
| `MarkExport`, `ChartExport` | A drawing function a library ships |
| `CustomMark`, `CustomChart` | A layer, or a whole chart, drawn by such a function |
| `GeographicShapes` | The outlines a map is drawn from |

`Chart`, `Mark`, `Coordinates` and `Selection` are the abstracts they extend; a scale of a library's own extends one of the nine. The shapes `Channel`, `BoundText`, `Column` and `Threshold` are exported for kinds built on them, and `Renderer` is the environment every chart expression is evaluated in.

## Documentation

- [Plots](docs/plots.md) — marks, scales, small multiples, maps and overlays
- [Charts without axes](docs/charts.md) — treemaps, flows, funnels, gauges, single figures and tables
- [Marks of your own](docs/marks-of-your-own.md) — publishing a drawing function
- [The scene](docs/scene.md) — what a chart is laid out as, and what a drawing function is called with and answers

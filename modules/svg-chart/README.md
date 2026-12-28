# SvgChart

Draws rows as a chart and answers it as SVG markup, for a PDF, an HTML page, an email or a file. What can be drawn is any chart of the [`visualization`](https://hub.telo.run/module/oci/ghcr.io/telorun/visualization/) module: bars, lines, areas, points, pies, heatmaps, maps, treemaps, sankeys, gauges, tables and marks a library ships. The same chart, in a page, is interactive.

```yaml
kind: Telo.Library
metadata: { name: RegionReport, version: 1.0.0 }
imports:
  SvgChart: oci://ghcr.io/telorun/svg-chart@<version>
  Visualization: oci://ghcr.io/telorun/visualization@<version>
exports: { resources: [revenueByRegion] }
---
kind: SvgChart.Render
metadata: { name: revenueByRegion }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [rows]
    additionalProperties: false
    properties:
      rows:
        type: array
        items:
          type: object
          required: [region, revenue]
          properties: { region: { type: string, title: Region }, revenue: { type: number, title: Revenue } }
rows: !path "inputs.rows"
title: Revenue by region
chart:
  kind: Visualization.Plot
  marks: [{ kind: Visualization.BarMark, x: !cel "row.revenue", y: !cel "row.region" }]
```

A step calls it with `inputs: { rows: … }` and reads `steps.<name>.result.svg`, beside `width`, `height` and `mediaType`.

- [Drawing a picture](docs/pictures.md): its rows, language, size and type, and what fails it.
- [Drawing in a controller](docs/drawing-in-a-controller.md): the same drawing for a module of your own.
- [From the earlier kinds](docs/from-the-earlier-kinds.md): `Donut`, `Bar`, `Line` and the rest, before and after.

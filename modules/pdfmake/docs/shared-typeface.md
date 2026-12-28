---
description: "Declare one typeface and let a chart and a PDF document share it, so labels are measured in the font the page embeds. A runnable report that renders a chart into a PDF."
sidebar_label: One typeface for chart and page
---

# One typeface for a chart and its page

A report that draws a chart into a PDF has two renderers that both set type: the chart lays out its legend and labels, and the document typesets the page around it. If each is told its font separately, the two are strings that can silently disagree, and the only symptom is labels that clip.

Declare the typeface **once**, as a `Font.Family`, and reference it from both. The chart then measures its text against the font the PDF actually embeds, so the layout it computed is the layout that renders.

> Examples assume the modules are imported under the aliases shown. Kind references follow your own aliases.

```yaml
kind: Telo.Application
metadata:
  name: SalesReport
  version: 1.0.0
imports:
  SvgChart: oci://ghcr.io/telorun/svg-chart@<version>
  Visualization: oci://ghcr.io/telorun/visualization@<version>
  Font: oci://ghcr.io/telorun/font@<version>
  PdfMake: oci://ghcr.io/telorun/pdfmake@<version>
  Fs: oci://ghcr.io/telorun/fs@<version>
  Console: oci://ghcr.io/telorun/console@<version>
variables:
  quarter: { env: QUARTER, type: string, default: 2026-Q1 }
  outputDir: { env: OUTPUT_DIR, type: string, default: ./reports }
targets:
  - !ref buildReport
---
kind: Font.Family
metadata: { name: brand }
family: Brand Sans
faces:
  normal: !include-bytes assets/Brand-Regular.ttf
---
kind: Telo.Sequence
metadata: { name: buildReport }
steps:
  - name: chart
    invoke:
      kind: SvgChart.Render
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
                properties: { region: { type: string, title: Region }, revenue: { type: number } }
      rows: !path "inputs.rows"
      chart:
        kind: Visualization.Plot
        coordinates: { kind: Visualization.PolarCoordinates, innerRadius: 0.62 }
        marks: [{ kind: Visualization.SectorMark, angle: !cel "row.revenue", color: !cel "row.region" }]
      title: Revenue by region
      description: Share of quarterly revenue contributed by each region.
      width: 480
      height: 260
      font:
        size: 11
        metrics: { kind: Font.Measure, family: !ref brand }
    inputs:
      rows:
        - { region: North, revenue: 580000 }
        - { region: EMEA, revenue: 741500 }

  - name: render
    invoke:
      kind: PdfMake.Document
      pageSize: A4
      fonts: { Brand: !ref brand }
      defaultStyle: { font: Brand, fontSize: 10 }
      styles:
        heading: { fontSize: 20, bold: true, color: "#0072B2" }
      content:
        - text: !cel "'Sales report — ' + inputs.quarter"
          style: heading
        - svg: !cel "inputs.chart"
          width: 460
    inputs:
      quarter: !cel "variables.quarter"
      chart: !cel "steps.chart.result.svg"

  - name: write
    invoke: { kind: Fs.FileWrite }
    inputs:
      path: !cel "variables.outputDir + '/sales-' + variables.quarter + '.pdf'"
      content: !cel "steps.render.result.bytes"
      createParents: true

  - name: report
    invoke: { kind: Console.WriteLine }
    inputs:
      output: !cel "'Wrote ' + string(steps.write.result.bytesWritten) + ' bytes'"
```

Put any TrueType file at `assets/Brand-Regular.ttf` beside the manifest, run it, and open `./reports/sales-2026-Q1.pdf`.

## Why it is shaped this way

- **One `Font.Family`, two references.** `brand` is the only place the typeface is named. The chart reads it through `Font.Measure` (its `font.metrics`), and the document reads it through `fonts:` and `defaultStyle.font`. Change the file and both follow.
- **The font ships with the module.** `!include-bytes` embeds the file, so nothing is looked up at runtime and the PDF never falls back to a different face.
- **The chart returns markup, the document takes it by value.** The chart's `svg` result goes into an `svg` node through an expression. `PdfMake.Document` never learns what produced the picture, so any chart, or a stored asset, composes the same way.
- **The bytes go straight to the file.** `Fs.FileWrite` accepts the document's raw bytes, so there is no encoding step, and `createParents` makes the output directory if it is missing.
- **Rows stay flat.** A chart takes one row per drawn mark and maps it with expressions (`row.region`, `row.revenue`). A donut draws one slice per category, so rows that repeat a category are rolled up first (for example with `Collection.GroupBy`) rather than reshaped inside the chart.

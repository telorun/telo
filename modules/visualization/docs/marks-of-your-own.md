# Marks of your own

A library publishes a drawing function as a `MarkExport`, or a whole chart as a `ChartExport`. The function is in one of the library's [browser entries](https://telo.run/docs/extend/browser-entries), written against the scene contract `visualization_scene-1`. It is pure: it takes rows, scales and settings and answers paths, rectangles, texts and groups, touching no page and importing nothing its host would supply.

```yaml
kind: Telo.Library
metadata: { name: AcmeMarks, version: 1.0.0 }
imports: { Visualization: oci://ghcr.io/telorun/visualization@<version> }
exports:
  resources: [lollipop]
  browser:
    - specifier: "@acme/marks"
      path: ./browser/marks.js
      source: ./browser/src/marks.ts
      abi: visualization_scene-1
      exports: [lollipop]
---
kind: Visualization.MarkExport
metadata: { name: lollipop }
entry: "@acme/marks"
export: lollipop
props:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    properties: { radius: { type: number, default: 4 } }
```

The function answers the shapes, each naming by `datum` which of the rows it draws:

```ts
import type { DrawMark } from "@telorun/visualization";

/** A stem from zero to a dot, one per row. Where the axis shows no zero, it starts at the edge nearest to it. */
export const lollipop: DrawMark = ({ rows, scales, props, color, height }) => {
  const radius = Number(props.radius ?? 4);
  const foot = Math.min(height, Math.max(0, scales.y(0)));
  return rows.map((row, datum) => {
    const x = scales.x(row.x);
    const y = scales.y(row.y);
    return {
      type: "group",
      datum,
      children: [
        { type: "path", d: `M${x},${foot}V${y}`, stroke: color },
        { type: "path", d: `M${x - radius},${y}a${radius},${radius} 0 1 0 ${2 * radius},0a${radius},${radius} 0 1 0 ${-2 * radius},0Z`, fill: color },
      ],
    };
  });
};
```

What it is called with and what it may answer is in [The scene](scene.md#a-drawing-function).

An application draws with it by reference. `channels` gives the values the function reads of a row, each with an optional `header` and `format`, and `props` its settings, which are held to what it declares:

```yaml
kind: Visualization.CustomMark
mark: !ref AcmeMarks.lollipop
channels: { x: { value: !cel "row.team" }, y: { value: !cel "row.score" } }
props: { radius: 6 }
```

An export the entry does not list is `BROWSER_EXPORT_UNKNOWN`, and an entry written against another contract `BROWSER_ENTRY_ABI_UNSUPPORTED`.

A `ChartExport` is held by a `CustomChart`, with `chart:` in place of `mark:`. Its function has the whole chart to draw in and no scales:

```yaml
kind: Visualization.CustomChart
chart: !ref AcmeMarks.calendar
channels: { day: { value: !cel "row.day" }, value: { value: !cel "row.visits" } }
```

## A friendlier name

A library may also give the mark a kind of its own, whose fields it chooses. The library that owns the export extends `CustomMark` through `base:`:

```yaml
kind: Telo.Definition
metadata: { name: LollipopMark }
extends: Visualization.CustomMark
schema:
  type: object
  additionalProperties: false
  required: [x, y]
  properties:
    x: { $ref: "telo://Visualization/Channel" }
    y: { $ref: "telo://Visualization/Channel" }
base:
  mark: !ref lollipop
  channels: { x: { value: !cel "self.x" }, y: { value: !cel "self.y" } }
```

`row` stays typed inside it, as in any mark. A whole chart is named the same way, by extending `Plot`: what its marks read of a row comes through `self`, so give each channel a field.

## A panel of your own

A whole panel of a dashboard is given a kind the same way, by extending `Dashboards.ChartPanel`. The library writes the question and the chart, and a dashboard only names the panel and its dataset:

```yaml
kind: Telo.Library
metadata: { name: OwnPanels, version: 1.0.0 }
variables: { most: { type: integer } }
imports:
  Dashboards: oci://ghcr.io/telorun/dashboard@<version>
  SemanticLayer: oci://ghcr.io/telorun/semantic-layer@<version>
  Visualization: oci://ghcr.io/telorun/visualization@<version>
exports: { kinds: [Ranking] }
---
kind: Telo.Definition
metadata: { name: Ranking, description: The first sellers by orders. }
extends: Dashboards.ChartPanel
schema:
  type: object
  additionalProperties: false
  required: [name, dataset]
  properties:
    name: { type: string }
    dataset: { x-telo-ref: { kind: SemanticLayer.Dataset, use: dependency } }
base:
  name: !cel "self.name"
  query: { dataset: !cel "self.dataset", dimensions: [seller], measures: [orders], limit: !cel "variables.most" }
  chart:
    kind: Visualization.Plot
    marks: [{ kind: Visualization.BarMark, x: !cel "row.seller", y: !cel "row.orders" }]
```

```yaml
cells:
  - { panel: { kind: OwnPanels.Ranking, name: sellers, dataset: !ref sales } }
```

The chart is written in place and reads `row` as on a dashboard: here `seller` and `orders` of the answer. The page and `RenderDashboard` draw the panel like any other chart panel.

## Holding a chart

A controller that draws holds a chart through a slot whose `use` is `schema`, and reads it with `readDeclaration` from `@telorun/visualization`:

```ts
const chart = readDeclaration(resource.chart, "/chart", ctx, `Acme.Poster '${resource.metadata.name}'`);
```

It answers what the chart declares, whatever kind of a library's own it was written as: `kind` is the name the engine draws, every part stands in its place, a channel is `{ expression, chain? }` or `{ value }`, and a text a `TextRecord`. A `mark`, `chart` or `shapes` is the live export. Each such resource answers the same through its `declaration()`.

## Holding an export

A controller that draws resolves the export through a slot whose `use` is `dependency` and calls `provide()`. It answers the function's module as a `file:` URL with its `siblings` and `digest`, its `abi`, the `export` name and the JSON Schema of its `props`. The file is always the one of the library that declares the export.

A controller drawing in its own process loads it instead with `loadPublished`, which takes the instance of a `MarkExport`, a `ChartExport` or a `GeographicShapes`:

```ts
import { isPublished, loadPublished } from "@telorun/visualization";

if (isPublished(part.mark)) {
  const { value, defaults } = await loadPublished(part.mark, `AcmePng.Draw '${name}'`);
  part = { ...part, mark: value, props: { ...defaults, ...part.props } };
}
```

`value` is the function, or the outlines `prepareChart` takes for a map, and `defaults` what the function's settings are where none is given. `readDeclaration` leaves each such instance live in its place. A function written against another scene, or missing from its file, is `ERR_INVALID_VALUE` naming who holds it. In a browser none of this applies: a page loads the files `provide()` names.

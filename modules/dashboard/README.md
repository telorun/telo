# dashboard

Dashboards declared as data: charts, figures, notes and parts of your interface on a grid, all following the parameters a viewer changes. Every name a panel, control, filter or chart uses is checked before the application runs, and a dashboard saved as text is judged by the same rules as one written in a manifest.

Import it as `Dashboards`:

```yaml
imports:
  Dashboards: oci://ghcr.io/telorun/dashboard@<version>
```

## Why use this

- **One mechanism for interaction.** Controls and pressed charts write parameters, filters bind parameters to datasets, and everything reading them follows.
- **Checked as a whole.** A misspelt dimension, a control writing the wrong type or two panels of one name never reaches a viewer.
- **Data, not code.** A dashboard is one document, the same in a manifest and in a store.
- **On paper too.** The same dashboard is drawn for a report or an email, with no browser.
- **Dashboards of your users.** They save, restore and remove their own, every version kept, within what the catalog offers and its policy allows.

## Kinds

| Kind | What it is |
| --- | --- |
| `Dashboards.Dashboard` | A title, `parameters`, `controls`, `filters` and a grid of `cells` |
| `Dashboards.ChartPanel` | A question to a dataset and the chart of its answer |
| `Dashboards.TextPanel` | A note in Markdown |
| `Dashboards.CompositePanel` | Any `Ui.Composite` |
| `Dashboards.SectionPanel`, `Dashboards.TabsPanel` | Panels under a foldable title, or under tabs |
| `Dashboards.RepeatPanel` | One panel once per value of a dimension |
| `Dashboards.DateRangeControl`, `ChoiceControl`, `TextControl`, `NumberControl`, `ToggleControl` | What a viewer changes a parameter with |
| `Dashboards.Catalog` | The dashboards an application offers, what a saved one may name, who may, and where they are kept |
| `Dashboards.SaveDashboard`, `RestoreVersion`, `RemoveDashboard` | Creates, changes, takes back and removes a saved dashboard |
| `Dashboards.GetDashboard`, `ListDashboards`, `ListVersions` | Reads one with its document, all a caller may view, and one's versions |
| `Dashboards.RenderDashboard` | Draws one without a page: each panel's place, chart as SVG, rows and texts |

`Dashboards.Panel` and `Dashboards.Control` are the abstracts the panels and controls extend, `Dashboards.Store` the one of a store, `Dashboards.Cell` the shape of one cell, `Dashboards.Actor` of who saved and `Dashboards.DrawnPanel` of one drawn panel. [`dashboard-sqlite`](https://hub.telo.run/module/oci/ghcr.io/telorun/dashboard-sqlite/) and [`dashboard-postgres`](https://hub.telo.run/module/oci/ghcr.io/telorun/dashboard-postgres/) hold the stores; one import of either gives these kinds too.

## Example

```yaml
kind: Dashboards.Dashboard
metadata: { name: overview }
name: sales-overview
title: Sales overview
parameters: { region: { type: string } }
controls: [{ kind: Dashboards.ChoiceControl, parameter: region, dataset: !ref sales, dimension: region }]
filters: [{ dataset: !ref sales, dimension: region, operator: eq, parameter: region }]
cells:
  - columns: 6
    panel:
      kind: Dashboards.ChartPanel
      name: revenueByRegion
      title: Revenue by region
      unfilteredBy: [region]
      query: { dataset: !ref sales, dimensions: [region], measures: [revenue] }
      chart:
        kind: Visualization.Plot
        marks: [{ kind: Visualization.BarMark, x: !cel "row.revenue", y: !cel "row.region" }]
        selections: [{ kind: Visualization.PointSelection, value: !cel "row.region", parameter: region }]
```

`sales` is a dataset of the [`semantic-layer`](https://hub.telo.run/module/oci/ghcr.io/telorun/semantic-layer/) module, and the chart is one of [`visualization`](https://hub.telo.run/module/oci/ghcr.io/telorun/visualization/)'s. Pressing a region filters every other panel on `sales`, while this one keeps all its bars.

## Documentation

- [Writing a dashboard](docs/writing-a-dashboard.md) — parameters, panels, overlays and repeats
- [What is refused](docs/what-is-refused.md) — every check and its code
- [Dashboards users save](docs/saving-dashboards.md) — operations, versions, permission and codes
- [Drawing a dashboard without a page](docs/drawing-a-dashboard.md) — for a report or an email
- [Reading a dashboard](docs/reading-a-dashboard.md) — for a module that serves or draws them
- [What a store implements](docs/store-contract.md) — for a store of your own

# Writing a dashboard

## Titles

A dashboard's `title` is a fixed text: a list shows it, where no parameter has a value, and its page and a report show the same words. The title and description of a panel, a section or a tab, and the text of a `TextPanel`, may read `parameters`:

```yaml
kind: Dashboards.SectionPanel
name: perQueue
title: { text: "Queues, {$queue}", values: { queue: !cel "parameters.queue != null ? parameters.queue : 'all queues'" } }
cells: [{ panel: !ref eachQueue }]
```

## Parameters, controls and filters

`parameters` are the values a viewer changes, each a `string`, `integer`, `number` or `boolean` with an optional `default`. An instant is `{ type: string, format: date-time }`. A viewer may clear any of them, so an expression over `parameters` reads a value that may be null.

`controls` write them, in the order they are shown:

```yaml
parameters:
  from: { type: string, format: date-time }
  to: { type: string, format: date-time }
  region: { type: string }
controls:
  - { kind: Dashboards.DateRangeControl, from: from, to: to, presets: !ref periods }
  - { kind: Dashboards.ChoiceControl, parameter: region, dataset: !ref sales, dimension: region }
```

Each parameter has at most one control. A control says its `label`, without one the parameter's `title`, and without either its name; a period says "Period".

A `DateRangeControl` writes the start of the period and the instant after its end. Its presets are a `Ui.DateRangePresets`, whose `weekStart` must be the dashboard's own. Without them it offers `last60Minutes`, `last4Hours`, `last24Hours`, `today`, `yesterday`, `last7Days`, `last30Days`, `thisWeek`, `lastWeek`, `thisMonth`, `lastMonth`, `thisQuarter`, `thisYear` and `lastYear`. The first three end with the minute or the hour now, and are kept by name like the others, so they move on with every read.

### What a parameter holds

A parameter arrives from the page address, a report or a link, and is resolved the same way for each:

| Given | Holds |
| --- | --- |
| a value that fits its schema, or a text spelling one | that value |
| the name of a period its `DateRangeControl` offers, `from=thisYear&to=thisYear` | an instant: the start of the period, or the one after its end, as of now |
| an empty text, or null | nothing: it is cleared |
| nothing, a value of the wrong type, or a period nobody offers | its default; on a page the control says that what the address asks for is ignored |

A saved link thus never freezes at the day it was made, and an expression over `parameters` always reads an instant, never a name. Days begin in the dashboard's `timeZone`, or without one in the viewer's.

The default is the first there is of the control's `default`, the parameter's own `default`, and the default of the control's presets. With none, the parameter holds nothing. A default must be a value the parameter can hold or a period its control offers; anything else is [refused](what-is-refused.md).

`filters` bind a parameter to a dimension of a dataset. Each reaches every question asked of that dataset, an overlay's as much as a panel's, and none while the parameter is empty:

```yaml
filters:
  - { dataset: !ref sales, dimension: orderedAt, operator: gte, parameter: from }
  - { dataset: !ref sales, dimension: orderedAt, operator: lt, parameter: to }
  - { dataset: !ref sales, dimension: region, operator: eq, parameter: region }
```

A panel leaves filters out, for its overlays too, with `unfilteredBy: [from, to]`.

## Cells

`cells` are a grid of 12 columns. Each says how many its panel takes, `columns`, and on a small screen `compactColumns`. Both are 12 unless written.

A panel's `name` is unique among the panels beside it: in the dashboard, in one section, or across the tabs of one panel. Two sections may each hold a `revenue`. The names from the dashboard down, joined with `.`, are the panel's path, such as `perQueue.eachQueue.depth`, so moving a panel to another holder gives it another path. It stays the same while its title changes.

## Sections

A `SectionPanel` groups cells under a title that folds them. It starts unfolded; with `open: false` it starts folded, and what it holds is read only once a viewer opens it:

```yaml
kind: Dashboards.SectionPanel
name: perQueue
title: Queues
open: false
cells: [{ panel: !ref eachQueue }]
```

A report draws every section whole.

## Chart panels

`query` is a question to one dataset, as [`semantic-layer`](https://hub.telo.run/module/oci/ghcr.io/telorun/semantic-layer/) defines it. In `chart`, `row` is one row of the answer and holds exactly the names asked for. With a `comparison`, `previous` is the same row in the earlier period, or null:

```yaml
kind: Dashboards.ChartPanel
name: revenue
title: Revenue
query:
  dataset: !ref sales
  measures: [revenue]
  comparison: { dimension: orderedAt, offset: { unit: year, count: 1 } }
chart:
  kind: Visualization.Stat
  value: !cel "row.revenue"
  comparedTo: !cel "previous != null ? previous.revenue : null"
```

`overlays` draw the answers of other questions over the same axes. The `row` of an overlay's marks is a row of its own question. A panel has at most ten:

```yaml
overlays:
  - query: { dataset: !ref campaigns, dimensions: [name, startsAt] }
    marks: [{ kind: Visualization.RuleMark, x: !cel "row.startsAt", label: { text: "{$name}", values: { name: !cel "row.name" } } }]
```

A chart's `selections` name the dashboard's parameters: pressing a bar or brushing a range writes them as a control does. `to` leads elsewhere, over the pressed `row`.

A question's `grains`, `limit` and filter values may be expressions over `parameters`. A grain that holds nothing is as one left out, so a question that compares along the times it asks for is then refused: give its parameter a default.

A time axis over a dimension the question asks for spans the period its filters ask for, whole buckets of its grain, whether or not records fill it. Write a `domain` on the scale to span something else.

## One panel per value

A `RepeatPanel` draws its panel once for each value of a dimension, filtered to that value, which the panel reads as `repeat.<dimension>`. Values come in ascending order, records without one giving none, and past `limit`, 20 unless written and 100 at most, the rest is left out and the panel says so. Repeats nest: each filters every question on its dataset inside it, and `repeat` is always the nearest one's:

```yaml
kind: Dashboards.RepeatPanel
name: eachQueue
dataset: !ref queues
dimension: queue
limit: 6
columns: 6
panel:
  kind: Dashboards.ChartPanel
  name: depth
  title: { text: "{$queue}", values: { queue: !cel "repeat.queue" } }
  query: { dataset: !ref queues, dimensions: [time], grains: { time: auto }, measures: [depth] }
  chart:
    kind: Visualization.Plot
    marks: [{ kind: Visualization.AreaMark, x: !cel "row.time", y: !cel "row.depth" }]
```

Each value is a cell `columns` wide, and on a small screen `compactColumns`, of a grid that fills the repeat's own cell. Both are 12 unless written, so values stand one below another; with `columns: 6` two stand side by side. Inside another repeat, the columns are shares of the outer value's cell.

One answer draws at most 500 panels, whether it is a page's repeat, a preview, a report or a PDF, and every panel counts, those of a nested repeat and those holding others too. Panels written outside every repeat always have their place. Repeats share the rest in reading order, one value at a time, each begun only where all it writes still fits. One cut short says that only the first are shown; one left with no room for a single value says that, never that nothing was found. A filter on the dimension chooses other values than the first.

## The catalog

A `Catalog` lists the dashboards an application offers, and everything one saved by its users may name, each under a key: `datasets`, `composites`, `marks`, `charts` and `shapes`. In a saved document such a slot holds the key, `dataset: sales`, where a manifest writes `!ref sales`. A `policy` decides who may view, edit and use them, asked `dashboards.view`, `dashboards.edit` and `dashboards.use`.

```yaml
kind: Dashboards.Catalog
metadata: { name: catalog }
dashboards: [!ref overview]
datasets: { sales: !ref sales, campaigns: !ref campaigns }
marks: { lollipop: !ref AcmeMarks.lollipop }
```

With a `store`, its users save dashboards of their own: [Dashboards users save](saving-dashboards.md).

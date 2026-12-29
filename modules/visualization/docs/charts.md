# Charts without axes

Where no mark over one row can draw a picture, a chart of its own does. Each reads `row` as a mark does, writes numbers with a `format`, and answers the same tooltip, keyboard order and table alternative as a `Plot`.

## Parts of a whole

A `Treemap` and a `Sunburst` take `levels`, the outermost first, and the `value` that is shared out:

```yaml
kind: Visualization.Treemap
levels: [!cel "row.origin", !cel "row.landing"]
value: !cel "row.visits"
```

Rows of one name are added up. A row whose next level is null counts for the branch it got to, and its part is left open. A colour stands for an outermost name, which a viewer hides in the legend. An amount below zero, or amounts no number is large enough to add up, are `ERR_VISUALIZATION_SCALE_MISMATCH`.

## Flows and links

A `Sankey` and a `Network` read a `source`, a `target` and a `value` per row. A name is one thing wherever it stands, so a target of one row is the source of another. Rows between the same two are one link.

- **`Sankey`** puts each thing past everything it is reached from. A flow back to an earlier thing is drawn as a band running back.
- **`Network`** draws linked things close together, without `value` every link as strong. A row naming one end alone is a thing without a link. The same rows give the same picture on a page and in a report. Names are drawn where they cover nothing; the rest are in the tooltips. It holds 1,000 things at most: with more it is `ERR_VISUALIZATION_LIMIT_EXCEEDED`, since a network with links missing is a false picture. Keep fewer names, for instance with a `limit` on the query.

## A funnel

```yaml
kind: Visualization.Funnel
category: !cel "row.step"
value: !cel "row.visitors"
```

A step per row, in the order of the rows, with the share it keeps of the step before. A row without an amount is no step.

## One figure

A `Gauge` and a `Stat` read the first row.

```yaml
kind: Visualization.Stat
value: !cel "row.revenue"
comparedTo: !cel "previous != null ? previous.revenue : null"
```

The change is written in words beside an arrow and a colour, "25% more than €1,200". Against zero the difference is said, since a share of nothing is no number. No value is drawn as a dash.

`thresholds` names the bands a figure can fall in, for one that has good and bad ranges but no upper bound:

```yaml
kind: Visualization.Stat
value: !cel "row.errorRate"
format: { unit: percent, decimals: 1 }
thresholds:
  - { from: 0, color: "#2b8a3e", label: Healthy }
  - { from: 0.02, color: "#c92a2a", label: Failing }
```

The name of the band stands under the figure beside its colour, and the change below it. A figure below the first band has none.

A `Gauge` fills an arc between `min` and `max`. Its `thresholds` colour it, and the name of the band the value is in is written under the figure. A value past a bound fills the arc to that end and is written as it is.

## How high a chart is

A `Stat`, a `Table`, a `PivotTable`, a `Funnel` and a `Gauge` are as high as what they hold, and no higher than a plot in the same place. Every other chart, one drawn by a library's function too, takes all the height it is offered. There is no key for it: where a height is written, as in `SvgChart.Render`, or a `Ui.Chart` fills its container, the chart has that one.

A `Stat` is drawn from the top. Figures side by side stand on one line, whether or not one of them has a band or a change under it.

## Tables

A `Table` draws a line per row. A `PivotTable` crosses two sets of names:

```yaml
kind: Visualization.PivotTable
rows: [{ value: !cel "row.region" }]
columns: [{ value: !cel "row.month" }]
values: [{ value: !cel "row.revenue" }]
```

Names stand in the order the rows bring them; numbers and dates that come out of order are sorted. A pivot table adds nothing up, since it cannot know that a share or an average may be added: where two rows fall on one cell, both values are written. Group the query by the names of the table to have one.

A picture has room for so many lines and says how many more there are. A renderer with a table of its own shows them all.

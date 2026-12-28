# Plots

A `Plot` draws its `marks` in order over shared scales. Each mark reads one row at a time: a channel such as `x`, `y` or `color` is an expression over `row`, or a fixed value.

## Combinations instead of kinds

| To draw | Write |
| --- | --- |
| Bars with a target | a `BarMark` and a `RuleMark` with a fixed `y` |
| Lying bars | a `BarMark` whose `x` is the number and `y` the category |
| Side by side | `stack: none` on the `BarMark` |
| Shares of a whole | `stack: normalize` |
| An error band | an `AreaMark` with `y` and `y2`, a `LineMark` over it |
| A heatmap | a `RectangleMark` with a `color`, and a `SequentialScale` |
| Over and under target | the same with a `DivergingScale` |
| A pie or a ring | a `SectorMark` in `PolarCoordinates`, `innerRadius` for the ring |
| A map | a `ShapeMark` in `GeographicCoordinates` |

Bars and boxes grow from the categorical or time channel; between two numbers, from `x`. A bar or area with a `color` is stacked from zero unless `stack` says otherwise. On a logarithmic axis, which has no zero, bars and areas grow from the power of its `base` below the smallest value, or from the `min` written on it. What lies outside a pinned domain is cut off at the edge of the plot.

## Scales

A value with no place on its scale, such as zero on a logarithmic one, is `ERR_VISUALIZATION_SCALE_MISMATCH`, naming the channel and the value: the chart is then not drawn at all. So are amounts an axis cannot hold: two further apart than about 1.8e308, or all of them within about 1e-307 of each other.

Dates are drawn in the years 1 to 9999. An instant that the time zone of the chart already counts to another year, such as `9999-12-31T23:59:59Z` in Tokyo, stands at the first or last second of those.

A scale follows the type of its channel, so one is written only to change something: pin the `domain`, choose another kind, set the number of `ticks`, or put an axis on the other side with `opposite: true`. Each channel takes the kinds it can draw, and any other is `REFERENCE_KIND_MISMATCH`:

| Channel | Scales |
| --- | --- |
| `x`, `y` | `LinearScale`, `LogarithmicScale`, `TimeScale`, `BandScale`, `PointScale` |
| `color` | `OrdinalScale`, `SequentialScale`, `DivergingScale`, `ThresholdScale` |
| `size` | `LinearScale`, `LogarithmicScale` |

A library's own scale extends one of the nine and stands wherever that one does.

```yaml
scales:
  y: { kind: Visualization.LinearScale, domain: { min: 0, max: 100 }, format: { unit: percent } }
  color:
    kind: Visualization.OrdinalScale
    colors: { North: "#0b7285", South: "#e67700" }
```

An end of a `domain`, `min` or `max`, may be an expression, as may the `midpoint` of a `DivergingScale`. It is evaluated once for the chart and reads what is bound where the chart is placed, such as the `query` of a page or the `data` of a picture, but no `row`. An end left out or null is the data's own, and so is one that is a plain path, such as `query.from`, to a member that is not there:

```yaml
scales:
  x: { kind: Visualization.TimeScale, domain: { min: !cel "query.from", max: !cel "query.to" } }
```

The axis then spans the hour asked for, even where the rows cover ten minutes of it. Two ends written the wrong way round are read in order; two equal ones leave room after the first. On `color` and `size` a value past an end has the colour or the size of that end. A `DivergingScale` always reaches its `midpoint`: where all values, or both ends, are on one side of it, the chart has the colours of that side alone, the stronger the further from the midpoint, and the legend runs from the midpoint to the far end.

A channel follows the same rule where it reads no row: a target line at `query.goal` or `data.target` is not drawn while there is none. Computed from a missing member, as in `data.target / 2`, it fails, and so does a member a `row` lacks: a row holds null where it has no value.

A `format` is an [`I18n.NumberFormat`](https://hub.telo.run/module/oci/ghcr.io/telorun/i18n/). The nearest one wins whole: the one written on a scale, a stat or a table column over the one the figure was declared with. A number shown without a scale takes a `format` of its own: a `Stat`'s or a treemap's value, the angle of a `SectorMark`, the text of a `TextMark`, a column. Two marks on one axis that disagree about its format or title leave it plain. A `ThresholdScale` names every band, since colour is never the only sign of anything.

## Words on a chart

A `RuleMark`'s `label` is a text, translated like any other. To name a value of the row, write a placeholder and give it one:

```yaml
- { kind: Visualization.RuleMark, y: 100000, label: Target }
- { kind: Visualization.RuleMark, x: !cel "row.startsAt", label: { text: "Start of {$name}", values: { name: !cel "row.name" } } }
```

Over a horizontal and a vertical axis these labels stand outside the plot, so they cover no data. A rule at an `x` is named above the plot, one at a `y` beside it, and one at both above it. With the axis itself at the top or at the right, its labels go to the other side. Labels that would cover each other above the plot take up to three lanes, each rule drawn on to its own; beside it they move apart. One that still finds no place is left out of the picture. It stays in the tooltip, in what a screen reader says and in the table. In a circle and on a map a label stands at the end of its rule, and is left out where it would cover another.

A `TextMark` draws a value rather than words, so its `text` is a channel.

## The legend

`legend` puts the legend of a `color` at the `right` of the plot, at the `bottom` or nowhere with `none`. It takes at most two fifths of the width at the right and three tenths of the height at the bottom, so that the plot stays readable. Entries it has no room for are left out, the last ones first, and `+12` in their place says how many. A page lists those below the chart, each beside its colour. A picture and a PDF have the count alone: draw fewer series, or give the chart more height, where a reader has to tell every one of them apart.

## Tables

A table of its own, rather than a layer of a plot. The other charts without axes are in [Charts without axes](charts.md).

Each entry of a `Table`'s `columns`, and of a `PivotTable`'s `rows`, `columns` and `values`, is a `value` with an optional `header` and `format`:

```yaml
kind: Visualization.Table
columns:
  - { value: !cel "row.region" }
  - { value: !cel "row.revenue - row.cost", header: Margin, format: { unit: EUR, decimals: 0 } }
```

A `PivotTable` has a place for each value where a line and a column cross, 100,000 at most, those of an empty crossing included. A larger one is `ERR_VISUALIZATION_LIMIT_EXCEEDED`.

A column without a `header` is headed by the title of the property its `value` reads, and one computing something else by nothing.

## Small multiples

`facet` repeats the plot for each value of its `row` or `column` channel, all sharing their scales:

```yaml
facet: { column: !cel "row.year" }
```

A plot is repeated 400 times at most: the values of `row` times those of `column`, whether or not a row is in every one. With more, it is `ERR_VISUALIZATION_LIMIT_EXCEEDED`.

## How much a plot holds

A plot has 100,000 places at most, all its marks together. A mark has one for each of its rows. A stacked `AreaMark` has one for each series at every `x` of its panel, since a series without a value there still holds the ones above it apart: 20 series over 365 days are 7,300. A mark drawn over the plot has its rows in every panel.

Past that the plot is refused with `ERR_VISUALIZATION_LIMIT_EXCEEDED`, since part of a stack shows a wrong sum. Draw fewer series, a coarser grain or fewer rows. The bound is the same at every size, on a page and in a report, and no setting changes it.

## Maps

`GeographicShapes` holds GeoJSON and names the property that identifies an outline. A row is matched by the mark's `key`:

```yaml
kind: Visualization.Plot
coordinates: { kind: Visualization.GeographicCoordinates, projection: equal-earth }
marks:
  - kind: Visualization.ShapeMark
    shapes: { kind: Visualization.GeographicShapes, data: !include-text ./countries.geojson, key: iso }
    key: !cel "row.country"
    color: !cel "row.sales"
```

`projection` is `mercator` when left out, `equal-earth` where areas are compared, `equirectangular` or `natural-earth`. The map is fitted to all the outlines, those no row names drawn pale. Outlines around a wide gap, such as those of the Pacific, are turned to the middle, so a country over the antimeridian is drawn whole. A row naming no outline is in the table alternative alone.

Other marks stand on the map by longitude and latitude: `{ kind: Visualization.PointMark, x: !cel "row.longitude", y: !cel "row.latitude" }`. Both are in degrees: a longitude past 360, a latitude past 90, an instant or a name is `ERR_VISUALIZATION_SCALE_MISMATCH`, and a scale of time or of categories on a map `VISUALIZATION_SCALE_MISMATCH`.

A `ShapeMark` in other coordinates, in an overlay too, is refused as `VISUALIZATION_COORDINATES_MISMATCH`.

The text must be a GeoJSON feature collection of polygons in degrees, every feature with the `key` property. One that is not refuses the application's start with `ERR_VISUALIZATION_SHAPES_INVALID`, naming the feature; `telo check` reads no shipped file.

## Drawing other rows over a chart

Rows of another source, such as releases or campaigns, are drawn over the same axes by whatever holds the chart, as its `overlays`. Each entry's marks read the `row` of that entry. Only a `Plot` has axes to share: an overlay on any other chart is refused as `VISUALIZATION_SCALE_MISMATCH`. A `ShapeMark` needs a plot in `GeographicCoordinates` here as well.

## Pressing and brushing

`selections` say what a press writes. A `PointSelection` writes one value of the pressed datum, an `IntervalSelection` the two ends of a brushed range. Each names the parameters it writes; whoever holds the chart says what those are.

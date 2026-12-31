# Changelog

## 0.2.0 - 2026-12-31
### Added
* New module: charts described as data, drawn the same on a page and on a server.

  - `Plot` layers marks over shared scales, with small multiples, circles, selections and maps in four projections over `GeographicShapes`.
  - `Treemap`, `Sunburst`, `Sankey`, `Network`, `Funnel`, `Gauge`, `Stat`, `Table` and `PivotTable` draw what no mark over one row can.
  - The ends of a scale's `domain` may be expressions, so an axis spans the period a page asks for; a null or absent end is the data's own.
  - A `Stat`, a table, a `Funnel` and a `Gauge` are as high as what they hold, and figures side by side stand on one line.
  - The label of a `RuleMark` stands beside or above the plot, where it covers no data and no other label.
  - `scales` takes at each channel the kinds it can draw: a colour scale on `x` is `REFERENCE_KIND_MISMATCH`.
  - A `Plot` holds 400 facet panels and 100,000 places, a `Network` 1,000 things; past that, or past what expressions may cost, it is `ERR_VISUALIZATION_LIMIT_EXCEEDED`.
  - A legend leaves the plot room to be read, and counts the entries it has no place for, as in `+12`.
  - `thresholds` of a `Gauge` or a `Stat` name the band its figure is in.
  - A library publishes marks and charts of its own with `MarkExport` and `ChartExport`.
  - Every channel is checked against the row, so a misspelt field is refused by `telo check`.
  - A `ShapeMark` in a plot that is no map is refused as `VISUALIZATION_COORDINATES_MISMATCH`.
  - `prepareChart` from `@telorun/visualization` lays a chart out as a scene; `readDeclaration` reads the chart a slot holds, and `loadPublished` loads the marks and charts a library exports.
  - GeoJSON that does not fit is refused at the start with `ERR_VISUALIZATION_SHAPES_INVALID`.

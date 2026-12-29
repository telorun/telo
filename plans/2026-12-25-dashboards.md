---
status: done
priority: medium
depends-on: [2026-11-05-ui-grid-node.md, 2026-12-24-ui-router.md]
packages:
  [
    kernel,
    sdk,
    analyzer,
    modules/visualization,
    modules/i18n,
    modules/semantic-layer,
    modules/semantic-layer-sql,
    modules/semantic-layer-metrics,
    modules/dashboard,
    modules/dashboard-sql,
    modules/dashboard-sqlite,
    modules/dashboard-postgres,
    modules/dashboard-ui,
    modules/dashboard-pdf,
    modules/ui,
    modules/ui-react,
    modules/ui-react-radix,
    modules/ui-react-conformance,
    modules/svg-chart,
    modules/pdfmake,
    modules/sql,
    modules/sqlite,
    modules/postgres,
    modules/metrics,
    modules/metrics-sql,
    modules/metrics-sqlite,
    modules/metrics-postgres,
    modules/metrics-ui,
    modules/prometheus,
    blueprints,
    examples,
    starters,
    apps/hub,
    docs,
  ]
refinement: ready
---

# Dashboards

## Problem

An application cannot offer a dashboard. Four parts are missing:

- **Charts.** `Ui.TimeSeriesChart` is the only interactive chart and draws lines and areas over time. `svg-chart` draws bars, lines, areas, scatters, pies and donuts, but only as a static picture and in a second syntax. Neither can put a target line on a bar chart or draw a heatmap, a map or a treemap.
- **Totals.** Nothing declares "revenue by month and region". `DataModel.Collection` describes lists of records. An author writes SQL, a route, a model and a query for each chart, and "revenue" is defined again in each.
- **Shared state.** A `Ui.Filters` bar filters listings of one collection. A period or region chosen once cannot drive every chart, and pressing a bar cannot filter the others.
- **Dashboards users build.** An application's users cannot compose and save one, although the controller protocol already names a dashboard as a document an application may store.

Example: a sales application wants revenue by month with a target line, revenue by region, a KPI against last year and the latest orders, all following one period, with a press on a region filtering the rest. Today that is a custom React component, four hand-written SQL routes and hand-written state. Its users cannot change any of it, and emailing it as a PDF means drawing it all again in `svg-chart`.

## Constraints

None.

## Surface

A new kind stands for its keys and an operation for its inputs, each shown under Examples; only keys an existing kind gains are listed.

**Added**

*`visualization`*

- `Visualization.Chart` — abstract: anything drawn from rows.
- `Visualization.Plot` — a chart with shared axes: `marks`, `scales`, `coordinates`, `facet`, `legend`, `selections`.
- `Visualization.Treemap`, `Sunburst`, `Sankey`, `Network`, `Funnel`, `Gauge`, `Stat`, `Table`, `PivotTable` — charts no mark over one row can draw.
- `Visualization.Mark` — abstract; `BarMark`, `LineMark`, `AreaMark`, `PointMark`, `RuleMark`, `RectangleMark`, `SectorMark`, `TextMark`, `ShapeMark`, `BoxPlotMark`, `CandlestickMark`.
- `Visualization.BoundText` — a text, or `{ text, values }` with an expression per value: a `RuleMark`'s `label`. A `TextMark` draws its `text` channel, and a column is `{ value, header?, format? }`.
- `Visualization.LinearScale`, `LogarithmicScale`, `TimeScale`, `BandScale`, `PointScale` for `x` and `y`; `OrdinalScale`, `SequentialScale`, `DivergingScale`, `ThresholdScale` for `color`; `LinearScale` and `LogarithmicScale` for `size`. Another one there is `REFERENCE_KIND_MISMATCH`. A `domain`'s ends take expressions, null being the data's own.
- `Visualization.Coordinates` — abstract; `PolarCoordinates`, `GeographicCoordinates`. Left out, a plot is Cartesian.
- `Visualization.Selection` — abstract; `PointSelection`, `IntervalSelection`.
- `Visualization.MarkExport`, `Visualization.ChartExport` — publish a drawing function a library ships.
- `Visualization.CustomMark`, `Visualization.CustomChart` — draw with a published function.
- `Visualization.GeographicShapes` — GeoJSON shapes and the property that identifies one, drawn by `ShapeMark`.
- `visualization_scene-1` — the ABI family of such a function's browser entry.
- `Visualization.Renderer` — the `Telo.CelEnvironment` chart expressions are evaluated in.
- `modules/visualization/conformance/` — vectors from a chart and rows to the scene drawn.
- `VISUALIZATION_SCALE_MISMATCH` — scales that cannot serve: an overlay on a chart with no axes to share, or a scale of time or categories on a plot in `GeographicCoordinates`.
- `VISUALIZATION_COORDINATES_MISMATCH` — a `ShapeMark`, in a plot or an overlay, where the plot has no `GeographicCoordinates`.
- `ERR_VISUALIZATION_COORDINATES_MISMATCH` — the same when drawn, for what no rule sees, shown in place of the chart.
- `ERR_VISUALIZATION_SCALE_MISMATCH` — a scale that cannot place a value a channel yields, shown in place of the chart.
- `ERR_VISUALIZATION_LIMIT_EXCEEDED` — a chart of more than 400 facet panels, 1,000 things in a `Network` or 100,000 places, shown in place of the chart; `SvgChart.Render` throws it. Its expressions have a cost budget too. `data` holds `limit` (`panels`, `things`, `places` or `evaluation`), `maximum` and, where counted, `actual`.
- `ERR_VISUALIZATION_SHAPES_INVALID` — shapes that are no GeoJSON, or lack the identifying property.

*`semantic-layer` and its backends*

- `SemanticLayer.Dataset` — abstract: `model`, `timeDimension`, `dimensions`, `measures`, `restriction`, `limits`, `cache`.
- `SemanticLayer.Measure` — abstract; `AggregateMeasure`, `RatioMeasure`, `CumulativeMeasure`.
- `SemanticLayer.Query` — an operation answering measures grouped by dimensions: configured with `dataset`, `dimensions`, `measures`, `grains`, `filters`, `sort`, `limit`, `comparison`; called with `principal`, `filters`, `timeZone`, `weekStart`.
- `SemanticLayer.Evaluate` — an operation answering one measure at an instant as `{ samples }`: `dataset`, `measure`, `dimensions`, `window`, `filters`, `principal`.
- `SemanticLayer.RowsDataset` — a dataset over the rows of any operation.
- `SemanticLayerSql.TableDataset` — a dataset over a declared table: `connection`, `schema`, `table`.
- `SemanticLayerSql.SelectDataset` — a dataset over a written SELECT: `connection`, `select`.
- `SemanticLayerMetrics.Dataset` — a dataset over a `Metrics.Source`.
- `SemanticLayerMetrics.ExpressionMeasure` — a measure computed by a metrics expression.
- `Metrics.RuntimeCounter`, `Metrics.RuntimeUpDownCounter`, `Metrics.RuntimeHistogram` — the kinds of the runtime's own instruments, now importable; their `name` starts with `telo.`.
- `range: window` — in `Metrics.Expression`: the window of whoever evaluates it, a dataset's bucket.
- `METRICS_RANGE_INVALID` — `range: window` where nothing gives a window.
- `SEMANTIC_LAYER_MEASURE_RANGE_INVALID` — a measure's range written as a duration instead of `window`.
- `SEMANTIC_LAYER_MEASURE_NOT_AGGREGATED` — a measure's expression that can leave several series in a group.
- `SEMANTIC_LAYER_DIMENSION_UNKNOWN_LABEL` — a dimension that is no label of a metric the dataset's measures read.
- `ERR_` before each of these three `SEMANTIC_LAYER_` codes — the same when the app starts.
- `SEMANTIC_LAYER_TABLE_NOT_IN_SCHEMA` — a `TableDataset` over a table its `schema` does not list.
- `SEMANTIC_LAYER_SCHEMA_CONNECTION_MISMATCH` — a `schema` that runs on another connection than its dataset.
- `SEMANTIC_LAYER_DIMENSION_UNKNOWN_COLUMN`, `SEMANTIC_LAYER_MEASURE_UNKNOWN_COLUMN` — a `field` naming no column of its dataset's table.
- `SEMANTIC_LAYER_DIMENSION_FIELD_INVALID`, `SEMANTIC_LAYER_MEASURE_FIELD_INVALID` — an `!sql` `field` on a `RowsDataset`.
- `ERR_` before each of these five but the first — the same when the app starts.
- `SEMANTIC_LAYER_FIELD_UNKNOWN` — a name the dataset does not declare, in a dashboard filter, an overlay's query or a measure, or a `sort` by a field the query does not select. Elsewhere such a name is the existing `VALUE_UNKNOWN`.
- `SEMANTIC_LAYER_GRAIN_INVALID` — a grain on an unselected or non-time dimension.
- `SEMANTIC_LAYER_COMPARISON_INVALID` — a comparison over a dimension that is no time, or one that groups by single instants without a grain.
- `SEMANTIC_LAYER_MEASURE_NOT_NULLABLE` — a measure other than a count whose `model` property does not admit null.
- `SEMANTIC_LAYER_TIME_DIMENSION_INVALID` — a time dimension is needed and this is none: a dataset's `timeDimension`, a cumulative measure's `over`, or `Evaluate` with a `window` over a dataset without one.
- `SEMANTIC_LAYER_MEASURE_BASIS_INVALID` — a ratio over a ratio, or a cumulative measure over anything but a count, a sum or a backend's own measure that can be added up.
- `SEMANTIC_LAYER_LIMIT_EXCEEDED` — a written query naming more dimensions or measures than its dataset's `limits`.
- `SEMANTIC_LAYER_FIELD_TYPE_UNSUPPORTED` — a dimension or measure whose `model` type no dataset can hold; `ERR_` before it when the app starts.
- `METRICS_HISTOGRAM_NOT_REDUCED` — an expression reading a histogram's buckets where a number is needed; `ERR_` before it when the app starts.
- `SEMANTIC_LAYER_CACHE_NAME_DUPLICATE` — two datasets of one `cache.name` on one store.
- `ERR_SEMANTIC_LAYER_TIME_DIMENSION_INVALID`, `ERR_SEMANTIC_LAYER_MEASURE_BASIS_INVALID`, `ERR_SEMANTIC_LAYER_CACHE_NAME_DUPLICATE` — the same when the app starts, for what no rule sees.
- `cache.name` — the name replicas share a dataset's answers under.
- `ERR_SEMANTIC_LAYER_LIMIT_EXCEEDED`, `ERR_SEMANTIC_LAYER_TIMEOUT` — a query past the dataset's `limits`, the first also past its source's own.

*`dashboard` and its backends*

- `Dashboards.Dashboard` — a dashboard: `name`, `title`, `tags`, `parameters`, `controls`, `filters`, `cells`, `reloadEvery`, `timeZone`, `weekStart`.
- `Dashboards.Panel` — abstract, with `name`, `title`, `description`; `ChartPanel` (`query`, `chart`, `overlays` up to 10, `unfilteredBy`, `to`), `TextPanel`, `CompositePanel`, `SectionPanel` (`title`, `open`, `cells`), `TabsPanel`, `RepeatPanel` (`dataset`, `dimension`, `limit` of 1 to 100, `columns`, `compactColumns`, `panel`).
- `Dashboards.Control` — abstract; `DateRangeControl`, `ChoiceControl`, `TextControl`, `NumberControl`, `ToggleControl`.
- `Dashboards.Catalog` — `dashboards`, `datasets`, `composites`, `marks`, `charts`, `shapes`, `store?`, `policy?`.
- `Dashboards.Store` — abstract; `DashboardSql.Store`, `DashboardSqlite.Store`, `DashboardPostgres.Store`, with `DashboardTable` and `VersionTable` in each engine module. A store takes `connection`, `schema`, `dashboards` and `versions`.
- `Dashboards.Actor` — who saved a version or owns a dashboard: `kind` (`user` or `system`), `issuer`, `id`.
- `Dashboards.SaveDashboard`, `RemoveDashboard`, `ListDashboards`, `GetDashboard`, `ListVersions`, `RestoreVersion` — operations on a catalog; `ListDashboards` and `RenderDashboard` take `locale`, the language texts are written in, the application's own when omitted.
- `Dashboards.RenderDashboard` — an operation answering a dashboard laid out as SVG, rows and text.
- `Dashboards.DrawnPanel` — one panel of that answer: `path`, `kind`, `repeat`, `parent`, `grid`, `row`, `column`, `columns`, `title`, `description`, `tabs`, `truncated`, `text`, `picture`, `rows`, `previous`, `drawable`, `failure`.
- `dashboards.view`, `dashboards.edit`, `dashboards.use` — the actions a catalog's `policy` decides, each asked with a `resource` whose `type` is the catalog's own key for it: `dashboards`, or for `use` `datasets`, `composites`, `marks`, `charts` or `shapes`.
- `DASHBOARD_PARAMETER_UNKNOWN` — a control, a selection or `unfilteredBy` naming an undeclared parameter; a filter's is the existing `VALUE_UNKNOWN`.
- `DASHBOARD_PARAMETER_TYPE_MISMATCH` — a control or filter whose field does not fit its parameter.
- `DASHBOARD_PARAMETER_DEFAULT_INVALID` — a parameter's `default` that neither fits its schema nor names a period its control offers.
- `DASHBOARD_WEEK_START_MISMATCH` — a period control whose presets start the week on another day than the dashboard.
- `DASHBOARD_NAME_DUPLICATE`, `DASHBOARD_PANEL_NAME_DUPLICATE` — two dashboards of a catalog, or two panels side by side in one holder (a dashboard, a section, all tabs of a `TabsPanel`), with one name.
- `DASHBOARD_UNKNOWN` — a `DashboardUi.View` naming a dashboard its catalog, which has no store, does not hold.
- `DASHBOARD_TABLE_NOT_IN_SCHEMA`, `DASHBOARD_SCHEMA_CONNECTION_MISMATCH` — a store whose tables its `schema` does not list, or whose `schema` runs on another connection; `ERR_DASHBOARD_SCHEMA_CONNECTION_MISMATCH` when the app starts.
- `ERR_DASHBOARD_INVALID` — a refused save, or a dashboard that cannot be drawn when opened, its `data.issues` the errors, each `{ pointer, code, rule?, message }`.
- `ERR_DASHBOARD_VERSION_CONFLICT` — a save, removal or restore over a version other than the one read, or a new dashboard whose name is taken.
- `ERR_DASHBOARD_FORBIDDEN` — an action the policy denies, or a save by an anonymous caller where no policy is declared.
- `ERR_DASHBOARD_READ_ONLY` — a save, removal or restore over a declared dashboard, which is copied instead, or a save into a catalog with no `store`.
- `ERR_DASHBOARD_NOT_FOUND` — no dashboard, version, panel or control of that name.
- `ERR_DASHBOARD_PART_FAILED` — something of the application a panel or control rests on failed; only the log says why.
- `ERR_DASHBOARD_LIMIT_EXCEEDED` — a document past 256 KiB, aliases followed, 200 panels, 1,000 parts, 30,000 values, 5,000 expressions or 300 questions, or a drawing past its bounds; `data` holds `limit` (`bytes`, `values`, `expressions`, `panels`, `parts`, `queries`, `rows` or `evaluation`), `maximum` and, where counted, `actual`. `DASHBOARD_LIMIT_EXCEEDED` is the same in `issues`, and `DASHBOARD_FORBIDDEN` is `ERR_DASHBOARD_FORBIDDEN` there.
- `ERR_DASHBOARD_CURSOR_INVALID` — a `cursor` this listing did not give.
- `ERR_DASHBOARD_STORE_UNAVAILABLE` — the store failed.
- `ERR_DASHBOARD_POLICY_UNAVAILABLE` — the policy failed, so nothing was decided.

*`dashboard-ui` and `dashboard-pdf`*

- `DashboardUi.Api` — an HTTP mount over a catalog, serving the routes under Wire.
- `region=North` — on the page address, each parameter under its own name.
- `/dashboards/…`, `/preview`, `/kinds` — the routes below the mount, with the query keys, headers and JSON members shown under On the wire.
- `permissions` — in the answer of `GET /dashboards` (`create`) and `GET /dashboards/{dashboard}` (`edit`, `create`): what a page may offer the caller; every write is still judged.
- `/-/edit`, `/-/edit/{dashboard}`, `/-/copy/{dashboard}` — the editor's pages; `-dashboard` in their address says which dashboard was made there.
- `palette`, `mayEdit` — members of a catalog in `@telorun/dashboard`: what an editor may offer a caller, and whether the caller may edit.
- `DashboardUi.View` — a composite drawing one dashboard.
- `DashboardUi.Editor` — a composite building and saving one; `copy` saves what is opened as a new dashboard.
- `DashboardUi.DashboardPages` — a router: the list, a page per dashboard and the editor.
- `DashboardPdf.Render` — an operation answering a dashboard as PDF bytes: `catalog`, `pageSize`, `pageOrientation`, `pageMargins`, `header`, `footer`, `font`, `locale`.
- `DashboardPdf.Translations` — the report's own texts in one language.
- `FONT_LANGUAGE_UNSUPPORTED` — a report whose typeface holds no letter of its language; `ERR_FONT_LANGUAGE_UNSUPPORTED` when it starts or is called.

*Existing modules and the kernel*

- `@telorun/pdfmake` — the code export that turns `PdfMake.Node` values into a PDF.
- `missingCharacters` — in the answer of `DashboardPdf.Render` and `PdfMake.Document`: what the embedded fonts have no glyph for.
- `truncated` — in the answer of `DashboardPdf.Render`: whether a table or a repeat leaves something out.
- `ERR_RENDER_LIMIT_EXCEEDED`, `ERR_RENDER_OVERLOADED` — a PDF past its time or memory, or with too many before it, in `DashboardPdf.Render` and `PdfMake.Document`; `data` holds `maximum` and, for the first, `limit` (`time` or `memory`).
- `FONT_FACE_MISSING` — a typeface without face bytes in `DashboardPdf.Render` or `PdfMake.Document`; `ERR_FONT_FACE_MISSING` when the app starts, in place of `ERR_INVALID_FONT`.
- `ERR_EVALUATION_LIMIT_EXCEEDED` — a stored document's expressions cost more than their budget; `data` holds `limit` and `maximum`.
- `ERR_EVALUATION_FAILED` — a stored document's expression that fails while the document is prepared, at the expression.
- `PREPARED_LIMIT_EXCEEDED` — a stored document holding more than 256 KiB, aliases followed, 30,000 values, 5,000 expressions or 1,000 declarations, or too much for a rule of its kind.
- `ctx.readDeclaration(text)`, `Declaration.Read` — what a stored document's text holds, unjudged, or why it cannot be read.
- `data` — on a prepared declaration's diagnostic: `limit`, `maximum` and, for the text, `actual`.
- `groupBy`, `group` — in a kind's rule that has `in:`: the keys an element is grouped by, and the elements sharing one with it.
- `budget` — an optional third argument of a prepared declaration's `expandValue`, 1,000,000 units a call without it; `maxCost` and `cost` of `Value.Expand` in the controller protocol.
- `readPointsWithin`, `listSeriesWithin` — optional members of a metrics source (`MetricsBoundedReadSource`, guard `boundsSourceReads`): a read or a listing ended at a time limit or when its caller leaves.
- `Ui.Form.parameters` — the page's query parameter each property of a form is written to, or one per member of an object property.
- `Ui.EndpointOptions` — an option source read from a route: `url`, `query`, `pageSize`; the route takes `search`, `limit` and `cursor` and answers `{ choices, next }`.
- `Ui.DateRangeField.timeZone` — the zone a range of instants is cut in; left out, the page's.
- `Ui.Collapsible` — a composite whose title folds its content: `text`, `children`, `open`. Folded content is not read.
- `collapsible`, `endpoint` — the `Ui.SpecNode` type of the one and the option source type of the other; `form` gains `parameters`, `dateRange` gains `timeZone`.
- `UI_FORM_PARAMETER_UNKNOWN_PROPERTY`, `UI_FORM_PARAMETER_UNSUPPORTED`, `UI_FORM_PARAMETER_DUPLICATE`, `UI_OPTION_PARAMETER_RESERVED` — a form's parameter that names nothing, holds what an address cannot, or is written twice; an option route writing `search`, `limit` or `cursor` itself. `ERR_` before each is the same when the app starts.
- `UI_FORM_PARAMETER_NOT_ENTERED`, `UI_FORM_PARAMETER_RANGE_HALF` — a form's parameter for a property or member no field enters; one end of a period without the other. `ERR_` before each is the same when the app starts.
- `draw(nodes)`, `holdUnsaved(discard?)` — on the host object of `ui_react-1`: draws nodes a component holds, as a `fragment` would, and asks before leaving a page with unsaved work. The ABI's document marks each member with the version that brought it, and a component checks for a later one.
- `UI_DATE_RANGE_PRESET_FINER_THAN_DAY` — a preset of minutes or hours over a property holding dates; `ERR_` before it when the app starts.
- `dashboards`, `operations`, `processes` — exported by `blueprints/monitoring`: its dashboard's catalog and the two datasets under it.
- `lastRead`, `parameterIgnored` — `Ui.Translations`: when rows kept after a failed refresh were read, and that an address asks for a value not offered.
- `Telo-Mount-Path` — the request header a page names its application's path prefix in when it reads a `fragment`.
- `pageAddresses`, `path.page` — the application document's address of each page and router by `<Module>.<name>`, null for a name several have, and the link to one in a fragment's answer.
- `modules/ui/conformance/form-parameters.json` — vectors from an address to a form's values and back.
- `DASHBOARD_PARAMETER_CONTROL_DUPLICATE` — two controls of one dashboard writing one parameter; `ERR_` before it when the app starts.
- `Ui.Chart` — a composite: `model`, `rows`, `chart`, `overlays`, `to`, `title`, `description`, `timeZone`, `weekStart`.
- `ERR_UI_CHART_SELECTION_INVALID` — a selection yielding a value its parameter does not take, shown on the chart pressed.
- `chart`, `fragment` — `Ui.SpecNode` types: a chart with its title and description, and a reference to nodes read from `url`, a same-origin address.
- `color.chart-1` … `color.chart-8` — `Ui.DesignTokens`: the categorical palette.
- `SvgChart.Render` — an operation drawing any `Visualization.Chart` as SVG: `rows`, `chart`, `overlays`, `inputType`, `title`, `description`, `width`, `height`, `palette`, `locale`, `font`, `timeZone`, `weekStart`; its chart reads the call's inputs as `data`, and a `height` left out is the chart's own.
- `I18n.NumberFormat` — a shape: `unit`, `decimals`, `compact`, `suffix`.
- `Ui.Grid`, `Ui.GridCell`, the `grid` spec node — a page's twelve-track grid, built here from `2026-11-05-ui-grid-node.md`; a dashboard's cells take their spans from `Ui.GridCell`.
- `renderTimeBucket`, `renderInstantComparison`, `renderInstantMillis` — members of the SQL engines' dialect (`SqlTimeBucketDialect`, guard `rendersTimeBuckets`): the index of the bucket a time value falls in, and instants compared and read alike on every engine.
- `executeBoundedRead` — an optional member of a SQL connection (`SqlBoundedReadConnection`, guard `boundsReads`): a read ended at a time limit or when its caller leaves.
- `renderCodePointCollation` — a member of the SQL engines' dialect (`SqlCodePointCollationDialect`, guard `rendersCodePointCollation`): text compared by code point, alike on every engine.
- `SqlSchema.connection` — the connection a schema runs on.
- `SqlFragments.fromTemplate` — the fragments of an `!sql` value.
- `sqlite-interrupt` — a `native:` entry of `sqlite`, format `sqlite-extension`, ending a statement past its limit.
- `ctx.resolveDeclarationKinds(kind)` and `Declaration.Kinds` — the kinds a stored document of `kind` may hold inline, with their schemas.

*CEL bindings of the new kinds, none of them built-in roots*

- `row` — in a chart: one row of the nearest query or `rows`.
- `previous` — beside `row`: the same row in the compared period, or null.
- `parameters` — in a dashboard: the parameter values.
- `page`, `pageCount` — in a `header` or `footer` of `PdfMake.Document` and `DashboardPdf.Render`: the page's number and how many there are.
- `repeat.<dimension>` — in a `RepeatPanel`: the value the panel is drawn for.
- `principal` — in a dataset's `restriction`: the caller, or null.

**Changed**

- `MANIFEST_PARSE_FAILED` — also an alias inside the value its own anchor names.
- `RESOURCE_RULE_INVALID`, `REFERRER_RULE_INVALID` — also an error at a stored document whose rule fails.
- `PREPARED_TAG_UNSUPPORTED` — also `!!omap`, `!!set`, `!!pairs`, `!!binary`, `!!timestamp` and any unknown tag.
- `ancestors` — in a rule of `x-telo-resource-rules` or `x-telo-referrer-rules` that has `in:`: the objects around `this`, the resource first.
- `x-telo-referrer-rules` — `resolve:` and `resolveSelf:` take repeated groups `(…)*`, as a resource rule's `resolve:` does.
- `Ui.DateRangeField` — also enters two instants: the start of the first day and the start of the day after the last. `UI_DATE_RANGE_PROPERTY_INVALID` admits a property of two `date-time` members.
- `UI_STATE_FIELD_NOT_KEPT` — also a `state.fields` name that `parameters` already keeps in the address.
- `failure` of a `Ui.QueryView` — reads `data`, nullable: the answer kept beneath it.
- A `Ui.Query` whose refresh fails — keeps its rows under the failure with the time they were read; 401, 403, 404 and 410 hide them, on an interval too.
- A `Ui.Listing` whose read is refused with 401, 403, 404 or 410 — its records go until an answer comes; any other failure keeps them, as before.
- `Ui.DateRangePresets` — a bound's `period` may be `minute` or `hour`, and the common list gains `last60Minutes`, `last4Hours` and `last24Hours`.
- `UI_DATE_RANGE_PRESET_UNKNOWN` — also a `DateRangeControl` whose `default` names no period it offers.
- `rule` — on a prepared declaration's diagnostic, a `ctx.runtime.check` diagnostic and each entry of `telo check -o json`: the violated rule's own code. `telo check` and `telo run` print it before the diagnostic's code.
- `type(…)` in a kind's rule — answers for a value whose tag fixes its type, such as `!sql`, instead of skipping the rule.
- `startOfMonth`, `addMonths` — take the earlier instant where a clock repeats, as documented; east of UTC they took the later.
- `MetricsUi.Explorer` — draws with `Ui.Chart`; its behaviour is unchanged.

**Removed**

- `Ui.TimeSeriesChart` and the `time-series-chart` spec node — written as `Ui.Chart` with a `Plot`.
- `chartSeries`, `chartReadout`, `chartSeriesUntitled` — texts of `Ui.Translations` only that chart showed; a translation naming one drops it.
- `SvgChart.Chart`, `Cartesian`, `Pie`, `Donut`, `Bar`, `Line`, `Area`, `Scatter` — written as `SvgChart.Render` with a `Plot`.

## Vocabulary

`+2 −0`, one term widened.

**`ancestors`, a binding of a rule that has `in:`**: every object around `this`, the resource first and the nearest last, in `x-telo-resource-rules` and `x-telo-referrer-rules`.

- **Need:** an `ExpressionMeasure` of `sum(increase(latency))` over a histogram, which can answer nothing, while the same expression inside `histogram_quantile` is right. Both hold the same node; only what stands above it differs.
- **Cheaper options:** `in:` and `resolve:` reach the node but not what is above it, and spelling the nesting out stops at a fixed depth. Rules are read by the analyzer, so no module can add a binding. Nothing is there to replace.
- **Future uses:** a nested panel reading `repeat.region` outside every repeat over it; a nested navigation entry judged by the group holding it; a step inside a kind that forbids it.
- **Editor:** a violation shows through the existing rule diagnostics; hover and completion inside a rule's condition list the name beside `this`.

**`groupBy` with the binding `group`, in a rule that has `in:`**: `groupBy` answers an element's keys, and `group` is every element of the list sharing one with `this`.

- **Need:** a dashboard of 400 controls, two of which write one parameter. The rule compares each with all, so it spends its budget and the repetition goes untold.
- **Cheaper options:** `distinct` is linear but points at no element, and a larger budget stays quadratic. Rules are read by the analyzer, so no module can add this. Widening `resolve:` compares nothing, and nothing is there to replace.
- **Future uses:** columns of a table with one name; at most one default per group of choices; two routes of an API with one method and path.
- **Editor:** a violation shows through the existing rule diagnostics; completion and hover come from the annotation keyword table and the list of rule bindings, each gaining an entry.

**`x-telo-referrer-rules`: `resolve:` and `resolveSelf:` take repeated groups `(…)*`**, as `in:` there and `resolve:` of a resource rule already do.

- **Need:** a `SemanticLayerMetrics.Dataset` with the dimension `quue` over the measure `sum(max by (queue) (queueDepth))`. The misspelled label can only be refused by reading the attributes of the instrument, which stands at any depth of the measure's expression. No plain pointer names it.
- **Cheaper options:** a resource rule on the dataset cannot repeat past the reference to a measure, and `reachable:` leaves the instrument's `attributes` unresolved. Rules are read by the analyzer, so no module can add this. Widening `reachable:` would need a new key and would also visit the dataset's source. Nothing is there to replace: the grammar is the one resource rules have, so a difference between the two rule families goes away.
- **Future uses:** a form's nested sections, whose option sources are judged against the model of the page holding the form; a dashboard's nested panels, whose datasets are judged against the catalog holding the dashboard; a recording rule's `Metrics.Expression`, judged against the labels of the gauge it writes.
- **Editor:** a violation shows in VS Code and studio through the existing rule diagnostics. Module authors write the annotation inside a kind's schema, so no form control shows it. Hover and completion come from the existing annotation keyword table, whose text for the two keys changes.

Everything else uses existing annotations: `row` by `x-telo-synthesized-schema` on the query, read down to the marks by `x-telo-context-from-referrer`; an overlay's `row` the same way from its own entry; `previous` by the same schema with `x-telo-context-nullable-when`; `parameters` by `x-telo-context-from`, each nullable since a viewer can clear one; `repeat` by a synthesized `pick`; `principal` by `Auth.Principal`. Names of fields are completed and checked by `x-telo-known-values`. Rules read written data only, never the type an expression yields.

## Impact

- **Performance:** a declared dashboard creates one trivial instance per panel, mark, scale and control at boot, an estimated 100–200 for 20 panels, and a saved one none; a page sends one bounded read per visible panel and one more per repeat and for titles that follow a parameter, each with one indexed store read for a saved dashboard and one more statement where a period is open; a changed parameter re-reads only the panels that depend on it. `telo check` resolves one more reference per metric a measure names. A chart at its bound is laid out within about a second of one core; a preview or a report draws at most 500 panels, handing the thread back between them; a draft is judged in one piece, about 50 ms for a small one and 3 to 7 seconds of one core at the bounds, as measured on a busy machine; a preview or a report asks at most four questions at once.
- **Complexity:** ten new modules; one layout engine of our own with its scene vectors, drawn by two renderers; a visual editor; a store of versioned documents with two engines and a permission check in each operation; time buckets in two SQL engines; the viewer's texts in every language `ui` ships; one pointer grammar and one check for both rule families; two bundles that must load without the SDK in a worker thread; one reader of untrusted documents.

## Solution

### Charts: `visualization`

A chart is written inline in a library's kind as on a page, in its body or its `base:`.

**A plot is layered marks over shared scales.** `Plot.marks` is a list, drawn in order. Each mark maps a row to channels (`x`, `y`, `color`, `size`, `label`, …) with `!cel` over the typed `row`. A combo chart, a target line, an error band, a heatmap (`RectangleMark` with a `SequentialScale`), a histogram, a pie (`SectorMark` in `PolarCoordinates`) and a choropleth (`ShapeMark` in `GeographicCoordinates`) are combinations, not kinds. A chart is a kind of its own only where no mark over one row can draw it: a gauge needs declared bounds, a funnel the step between consecutive rows, a sunburst or treemap a hierarchy, a sankey or network its links. A network's force layout is a fixed algorithm: start positions from the order of the rows, a set number of steps, no random source and only operations every platform rounds alike, so the page and the PDF show one picture.

- **Scales** default from the type of each channel. An author writes one only to pin a domain, pick a scale kind, set ticks or place an axis on the other side. A domain's ends may be expressions over anything but a row, and a null end is the data's own. Two ends written the wrong way round are read in order; two equal ones leave room after the first. An end, or a channel reading no row, that is a plain path to a member not there is null too, so a target line without its target is not drawn.
- **Direction.** Bars and boxes grow from the categorical or time channel; between two numbers, from `x`.
- **Bars on a time axis** start at their row's instant and are as wide as the smallest distance between two instants of their own rows, up to a fixed maximum. The axis stays a time scale, so an overlay at 14 March falls inside March's bar.
- **`facet`** repeats the plot per value of its `row` or `column` channel: small multiples with shared scales.
- **`stack`** on a bar or area mark is `zero` (the default where the mark has a `color` channel), `normalize`, or `none`, which sets bars side by side.
- **Columns** of a `Table`, and the `rows`, `columns` and `values` of a `PivotTable`, are `{ value, header?, format? }`, `value` a channel as a mark's is, so a misspelt one is refused rather than drawn empty. Left out, `header` is the title of the property that `value` reads.
- **Words** in a chart are translatable: a label naming a value is `{ text: "{$name}", values: { name: !cel "row.name" } }`.
- **Bands.** A `Gauge` and a `Stat` take `thresholds`, `{ from, color, label }`: the label of the band the value is in stands under the figure, and a `Stat` needs no bounds for it.
- **Labels of rules** stand outside the plot, above it for a value along the bottom and beside it for one up the side, so they cover no data. Where they would cover each other they take up to three lanes, and one without a place is left to the tooltip and the table.
- **Overlays** draw rows of another source over the same scales: deploys, incidents, a forecast. The holder of the chart takes them, `overlays: [{ query, marks }]` on a `ChartPanel` and `overlays: [{ rows, marks }]` on `Ui.Chart` and `SvgChart.Render`, so `row` is always the row of the nearest entry and is typed by it. An overlay never widens the domain: what falls outside is not drawn. Its failure is its panel's failure.
- **Maps.** `GeographicShapes` holds GeoJSON shipped with the module and names the property identifying a shape. `ShapeMark` takes `shapes` and a `key` channel. Shapes are served once, as a cached asset. A file that does not fit is found when the app starts, not by `telo check`, which reads no embedded file. A row matching no shape stays in the table alternative. A `ShapeMark` outside `GeographicCoordinates` is refused by `telo check`, in an overlay too; every other mark is drawn in any coordinates. Tiled street maps are out: they load from a third party inside what is otherwise a pure picture, and a custom component in a `CompositePanel` draws them.
- **`format`** is an `I18n.NumberFormat`: `unit` is `percent`, `bytes`, `duration` or a currency code such as `EUR`, beside `decimals`, `compact` (1.2M) and a `suffix` text. `percent` takes a ratio, 1 being 100 %, and `duration` seconds. A measure declares it once; a scale, or a single value such as a `Stat`'s or a table column's, may write its own, and the nearest wins whole. Tooltip, legend and table alternative follow the scale of their channel. Marks of different measure formats on one axis leave the axis plain. Beside the scales, `format` stands wherever a number is shown without one: the `value` of a `Treemap`, `Sunburst`, `Sankey`, `Network` or `Funnel`, a `SectorMark`, `TextMark` or `RuleMark`, and each entry of a custom mark's or chart's `channels`, which is written as a column is. A measure's format counts where every place a channel's result may come from is a property with that format, literals such as null aside, so `row.revenue != null ? row.revenue : 0` keeps it and `row.revenue * 2` is plain; a channel reading no row claims none. Numbers are written in the viewer's language, the formatter compiled once per axis. An axis title defaults to the `title` of the property its channel reads.

**One engine, one scene.** The layout engine, built on the d3 packages `svg-chart` already uses, turns a chart, its rows, a size, a locale and a theme into a scene: a closed set of paths, rectangles, texts and groups, each with its datum and accessible name. It first answers the texts it needs measured and lays out from the widths it is given: `ui-react` measures in the font it draws with, and again once that font has loaded; `SvgChart.Render` and the PDF use `Font.Measure`, which falls back to the average widths `font` already has. `ui-react` draws the scene as SVG and moves dense marks to a canvas by itself; `svg-chart` serializes it. No renderer decides layout, and the vectors in `modules/visualization/conformance/` pin the scene for given widths, coordinates rounded. A renderer in another language matches those vectors and owes nothing about how a browser measures. The engine and the CEL backend the browser runs compile no code, so charts draw under a CSP without `unsafe-eval`.

**What multiplies is bounded.** A plot has at most 400 facet panels, a `Network` 1,000 things, and a plot or pivot table 100,000 places. The engine counts them from the rows before it lays anything out, whatever the size, so page, SVG and PDF draw or refuse the same chart. Past a bound the chart is refused whole, since part of a stack or a network is a false picture. Nobody sets the bounds.

**A chart asks for its height.** A figure, a table, a funnel and a gauge are as high as what they hold, at most the height offered; every other chart takes the offer. Figures side by side share one baseline.

**Every interactive chart** has a tooltip, a legend that hides series, keyboard reading of each datum, a live readout and a table alternative. Colour is never the only carrier: a threshold also carries its label.

**Third-party drawing.** A library exports a `MarkExport` or `ChartExport` naming one of its browser entries, the function and the `props` it takes. `CustomMark` and `CustomChart` name that instance. The function is pure, with no DOM and no externals: it takes rows, scales and props and answers scene primitives. The browser loads the entry as an asset, and the static renderer imports the same built file in Node. A scale that cannot place a drawn value fails its chart with `ERR_VISUALIZATION_SCALE_MISMATCH`, naming the channel, the value and the scale. A library may give it a friendlier name with a kind extending `CustomMark` through `base:`, usable in manifests; saved dashboards use `CustomMark` with a catalog key.

**Outside dashboards.** `Ui.Chart` draws any chart over `data` of a `Ui.Query`, so one chart on one page needs no dataset. It names the `model` of one row, as `Ui.Listing` does, because rows reshaped in CEL have no member types of their own; each of its overlays does the same. There a selection writes the page's query parameters of the names it gives, as a time chart's zoom does today, and `to` opens a destination over the pressed `row`, as on a `ChartPanel`. `SvgChart.Render` takes the same chart with size, locale, palette and font; its `inputType` is required and `rows` is a `!path` into it, so `row` is typed there too, and the chart reads the rest of it as `data`, so an axis follows a period given with the call. The removed kinds have no migration: a series list or a d3 format has no literal rewrite, and a migration may write only kinds its own library exports. The release notes and docs show each before and after.

### Data: `semantic-layer`

**A dataset declares fields once.**

- `model` is a `Telo.Type` giving every field's type, title and format, as `DataModel.Collection`'s does.
- `dimensions` and `measures` are maps keyed by property of `model`. Each says in `field` what the source calls it — a column or an `!sql` expression, a metric label, a property of the rows — and may leave it out where the names agree. An `!sql` expression is for SQL datasets only. A dimension may name the `parent` it is drilled down from. A measure is a kind. A ratio rests on any measure but a ratio, a cumulative one on a count, a sum or a backend's own measure that can be added up.
- `timeDimension` names the dimension that is the dataset's own time, which `Evaluate` reads at an instant.
- `restriction` is CEL over the caller's `principal` answering the filters every query carries. It is applied on the server, and nothing a dashboard says can widen it. Its dates are days in the application's `timeZone`, never in the caller's.
- `limits` bounds rows, time buckets, dimensions, measures and duration. Each has a default, so an unbounded query cannot be written.
- `cache` names a `Cache.Store`, a TTL and optionally a `name`. The key holds the dataset, the query, everything a call brings but its `principal` — filters, `timeZone`, `weekStart` — and the result of `restriction`, so neither rows nor day boundaries cross callers. Without a `name` each running application keeps its own answers. With one, every replica shares them, and two datasets of one name on one store are refused. Inside a transaction the cache is neither read nor written.

A dataset is a provider with a method contract, as `Metrics.Source` is, and every read goes through the one entry of `semantic-layer` that applies `restriction`, `limits` and `cache`.

**A query** is `{ dataset, dimensions, measures, grains, filters, sort, limit, comparison }`: what is asked, the same in a panel, an overlay and `SemanticLayer.Query`. Who asks, and in which calendar, comes with each call: `principal`, required and nullable, `timeZone` (`UTC` unless given), `weekStart` (`monday`) and further `filters`, which narrow the written ones and never replace them. A dashboard passes its own filters and calendar this way, so its panels cannot disagree on where a day or week starts.

- `dimensions` and `measures` are lists of names, and `row` is the `model` narrowed to them, in a panel and in the operation's answer.
- `grains` maps a selected time dimension to `minute`, `hour`, `day`, `week`, `month`, `quarter`, `year` or `auto`, which picks the finest grain giving at most 300 buckets, or the dataset's own limit where that is lower. Whoever wants more writes the grain.
- `comparison: { dimension, offset: { unit, count } }` binds a second root, `previous`, of the shape of `row` and nullable. A list of days or instants moves value by value; compared days without a grain are cut by day, and compared instants that are grouped by need one. The compared period is the range that the filters reaching the query put on that dimension, the dashboard's and its own, both ends moved back by the offset. On a day a shorter month lacks, a start becomes its last day and an end the month's end. Where an end is open, `previous` is null on every row. `restriction` applies to both periods. Without a grain the two periods are compared whole. With one, a compared bucket begins at its bucket's start moved back, so a week a year back begins on another weekday. It ends where the next begins or the period does, and one of a week or less is never wider than its grain. Where two starts meet the first keeps the place, and what falls between two buckets is left out, except from a cumulative measure. A key only in the compared period gives a row with the current bucket's start, null measures and counts of 0; `sort` and `limit` act on current values.
- A day, week, month, quarter or year starts at the earliest instant whose local date is that day or later; a minute or hour at every instant whose wall clock reads a whole one, so a repeated hour is two buckets and a skipped one none.
- Bucket boundaries are computed once, by `semantic-layer`, in the call's `timeZone` and from its `weekStart`, and each backend looks an instant up in them. SQLite and PostgreSQL therefore agree across a daylight-saving change. An open end is the data's own minimum or maximum under the same filters.

A name the dataset does not declare is refused where it is written. A panel's own query completes names in editors; a dashboard filter and an overlay's query, whose dataset is named inside a list entry, are checked but not completed in YAML, and chosen from a list in the dashboard editor. A name refused there raises no second finding where `row` is read.

**Backends.** Text sorts and compares by code point everywhere. SQL reads a declared table through the `schema` listing it, or a SELECT, plain or `!sql` with bound holes, and needs a connection that can end a read: PostgreSQL's server ends the statement, and on SQLite, where a running read holds up the application, a native watchdog interrupts it. Bun on macOS loads no such extension, so a dataset over SQLite is refused there when the app starts. Metrics reads a `Metrics.Source`. A measure is an expression that aggregates, evaluated for each group over the series the question leaves in it. Its ranges are written `window`, the bucket itself. A gauge answers its level at the group's last sample in the bucket, a counter its growth in it. Every dimension is a label of every metric the measures read. It needs a source that can end a read, as SQL does. `RowsDataset` groups the rows of any operation in memory, and refuses the query when it reads past `limits.rows`.

### Dashboards: `dashboard`

**A dashboard is data.** `Dashboards.Dashboard` does nothing and holds everything below at slots that are only read, so the document in a manifest and the one a user saves have one grammar.

- **`parameters`** are typed as an Application's `variables` are, with an optional `default`, and read as `parameters.<name>` in the titles of panels, sections and tabs, in texts, panel queries and links. A dashboard's own `title` is a fixed text: it names the dashboard in lists, before a parameter has a value. Each reads nullable, since a viewer can clear it. Their values live in the page address under their own names, so a link can set them and a page's own query may share one on purpose. An absent value is the default, an empty one is cleared, and one of the wrong type is dropped.
- **`controls`** is an ordered list of what a viewer changes parameters with. A `DateRangeControl` writes two parameters and takes `Ui.DateRangePresets`; a chosen preset is kept by name in the address and in API input (`from=thisYear&to=thisYear`), so a saved link never freezes at yesterday. The common list runs from the last 60 minutes to last year. Names are resolved before anything reads `parameters`, which always holds instants: `from` the period's start, `to` the instant after its end. A name starts with a letter and an instant with a digit, and an unknown name in an address is ignored, its control saying so, and refused as a `default`. The dashboard's `weekStart` and its presets' must agree. A `ChoiceControl` lists the values of a dimension, narrowed by the filters on other parameters.
- **`filters`** bind a parameter to a dataset: `{ dataset, dimension, operator, parameter }`. Each reaches every query on that dataset, an overlay's as much as a panel's, and is dropped while the parameter holds nothing. A panel leaves filters out, for its overlays too, with `unfilteredBy: [<parameter>]`.
- **`cells`** are the grid's cells, each `{ columns, compactColumns, panel }`.

**Interaction is one mechanism.** A chart's `selections` write parameters: a `PointSelection` the pressed value, an `IntervalSelection` the two ends of a brushed range. Everything reading the parameter follows, so cross-filtering, brushing and time zoom are the same thing. The selected value is highlighted in the chart that wrote it. A chart that should keep all its bars while filtering the others says `unfilteredBy: [region]`, which the editor writes when it adds a point selection; a brushed time chart leaves it out and zooms: its axis spans the asked period, not the rows found. The same key makes an all-time KPI beside filtered charts. A selection yielding a value its parameter does not take is `ERR_UI_CHART_SELECTION_INVALID`, shown on that chart with the address left alone, never a press that does nothing. Where a press could both select and open, it asks which. Pressing the selected value again clears it. The hovered position on a time axis is shown on every panel sharing that dimension.

**Panels** take a `name`, `title` and `description`. A name is unique among its siblings, and a panel is addressed by its path, the names from the dashboard down joined with `.` (`perQueue.eachQueue.depth`); a tab adds nothing to it.

- `ChartPanel` holds a `query`, a `chart`, `overlays`, and `to`, a `Ui` destination over the pressed `row` that opens a page, or an address as `Ui.Navigate` accepts one.
- `TextPanel` holds Markdown, drawn as `ui`'s `Ui.Markdown` draws it, never raw HTML.
- `CompositePanel` places any `Ui.Composite`, such as a listing. Dashboard filters do not reach it; a composite that should follow a parameter reads it from the page's `query`.
- `SectionPanel` groups cells under a title that folds them, `open` until its author or a viewer folds it, and `TabsPanel` under tabs. Content that is folded or not chosen is not read.
- `RepeatPanel` draws its panel once per value of a dimension, `columns` wide each and up to a `limit`, filtered to that value and reading it as `repeat.<dimension>`. Repeats nest: every enclosing one filters the queries on its dataset, and `repeat.<dimension>` is the nearest repeat's. Values come in ascending order; one answer draws at most 500 panels, of which those written outside a repeat always have their place and repeats share the rest in reading order; a preview or a report holds at most 100,000 rows. Past `limit`, or past that room, the panel says that only the first ones are shown, and with none it shows its empty state.

**States.** Each panel reads on its own and shows its own loading, empty, failed and stale state; a failed refresh keeps the last rows and says when they were read, unless the viewer may no longer read them; a changed parameter whose read fails shows only the failure. A `Ui.QueryView`'s `failure` can read `data`, the answer still shown beneath it, null when there is none. A changed parameter cancels the reads it supersedes, and a late answer never replaces a newer one. A panel outside the viewport is read when it nears it. Every chart panel offers its rows as a table, CSV, the picture as SVG, and full screen, from a menu in the row of its title.

### Serving: `dashboard-ui`

`Dashboards.Catalog` is the wiring: the declared dashboards, and what a saved one may name. `DashboardUi.Api` mounts it. `DashboardUi.View` takes `{ catalog, basePath, dashboard }`, where `dashboard` is a dashboard's `name`, fixed or read from `params`.

The view places a `fragment` node. The API answers `{ children }`, as a page document holds its nodes: the title, a form writing the dashboard's parameters to the page's address, and the grid, with a query and a chart per panel. `ui` therefore learns nothing about dashboards, a second renderer draws them once it draws `ui`'s nodes, and a dashboard saved a moment ago is drawn without a restart. A repeat is a nested `fragment` over its own `view` route, whose answer holds the panel's nodes once per value with `repeat` already written in, so the browser knows no such root. It carries only the parameters filtering its dataset, so it is read again only for them, and a value that remains keeps its rows.

**The server alone resolves `parameters`.** The page address holds them as typed or chosen, without defaults and with a preset by its name, so an expression over `parameters` reaches the browser reading the answer of the nearest query instead: `data.parameters.<name>`. A panel's `rows` answers the resolved parameters its chart and `to` read beside the rows. A chart's title reads them from its panel's `rows`; any other title or text sits under a query of its own over `…/parameters`, one read however many texts there are; a fixed text needs none. Each read sends only what it depends on — for `rows`, what its filters, query, overlays, chart and `to` read — so a changed parameter re-reads exactly the panels that follow it, and `view` never.

**The `chart` node has one form,** in a panel and in `Ui.Chart`: its `rows` are plain rows, a comparison's stand beside them as `previous`, a list of the same length and order with null where a row has no counterpart, and `row` is their schema, so an integer reaches an expression as one, `formats` the number format of each property that has one, and `domains` the range the query's filters put on each selected time dimension, which an axis of that dimension spans unless its scale writes a `domain`; an overlay carries its own `formats`. `parameters` holds the type of each parameter its selections write, and `to` what a press opens; every member that does not apply is absent. The node also holds `weekStart` and, where it is not the zone the page was delivered in, `timeZone`; a panel reads that from its `rows` answer, so rows and ticks are always cut in one zone. An overlay's `query` may have a `comparison`; `previous` in its marks is always its own, null without one. `SemanticLayer.Query` answers `rows` and `previous` the same way.

**Addresses belong to the page.** An application under a path prefix needs no setting: a page names the prefix in `Telo-Mount-Path` when it reads a `fragment`, and the API writes its addresses under it. A `to` or a composite's link by `!ref` crosses the wire as the page's name, `{"page": "Shop.orderPage"}`, and the application document's `pageAddresses` gives its path, so moving a page edits nothing else.

The view publishes the assets of every composite, mark and chart its catalog lists or its declared dashboards use.

A panel's read names the dashboard, the panel and the parameter values, never a query. Only the editor's preview carries one, and it needs `dashboards.edit`; an entry of the catalog the caller may not use is refused at its panel, and never read. A draft is stored nowhere, so its preview is answered whole, with the rows and parameters written into the nodes, repeats expanded, the first 20 choices of a control without search, and a failing panel's error in its place. Each edit or control change asks again, and the newest answer wins.

**Wire.** Below the mount:

| Route | |
| --- | --- |
| `GET /dashboards`, `POST /dashboards` | the dashboards the caller may view, by `limit` and `cursor`; a new one |
| `GET`, `PUT`, `DELETE /dashboards/{dashboard}` | the document; save; remove |
| `GET /dashboards/{dashboard}/view` | its nodes, for the `fragment` |
| `GET /dashboards/{dashboard}/parameters` | the resolved parameters that the titles and texts inside it read |
| `GET /dashboards/{dashboard}/panels/{panel}/view` | a repeat's panel as nodes, once per value, or a note that reads parameters |
| `GET /dashboards/{dashboard}/panels/{panel}/rows` | a panel's rows, with its overlays' and the resolved parameters it reads beside them |
| `GET /dashboards/{dashboard}/controls/{parameter}/choices` | what a choice control offers, by `search`, `limit`, `cursor` |
| `GET /dashboards/{dashboard}/versions`, `…/versions/{version}` | history, by `limit` and `cursor`; one version's document |
| `POST /dashboards/{dashboard}/versions/{version}/restore` | a new version equal to an old one |
| `POST /preview` | a document and parameters, answered as nodes that already hold their rows |
| `GET /kinds` | the editor's palette: the kinds a document may hold, and the catalog's entries the caller may use, a dataset with its dimensions, each with its name, title and type, and its measures, each with its name and title; in the reader's language |

A read takes each parameter as `parameters.<name>`, left out for its default and empty when cleared, beside `version` and `repeat`, so no parameter name meets a route's own; any other key is a 400 `ERR_INPUT_INVALID`, as on every route. Every read answers `Cache-Control: no-store`, since it differs by caller. A dashboard with no `timeZone` of its own is read in the viewer's, which `Http.Server` already resolves for each request. `{panel}` is a panel's path. `repeat` is a JSON object from the path of each enclosing repeat to its value, and a read lacking one, or naming another, is the same 400 rather than a total over every value. `/view` writes a saved dashboard's `version` into every read it hands out, so a page left open stays whole after someone saves, until it is reloaded. A declared dashboard has none: each replica answers from its own declaration, one it lacks a panel of is a 404 on that panel, and a chart reading a field its rows lack shows the panel's failed state; permission is judged on the current owner and tags each time. `PUT`, `DELETE` and restore require `If-Match`; over a declared dashboard they are refused before it is read. Failures are problem documents: 403 `ERR_DASHBOARD_FORBIDDEN` or `ERR_DASHBOARD_READ_ONLY`, 404 `ERR_DASHBOARD_NOT_FOUND`, `ERR_DASHBOARD_VERSION_CONFLICT` as 409 for a new dashboard and 412 against `If-Match`, 413 `ERR_SEMANTIC_LAYER_LIMIT_EXCEEDED` or `ERR_DASHBOARD_LIMIT_EXCEEDED`, 422 `ERR_DASHBOARD_INVALID`, 503 `ERR_DASHBOARD_STORE_UNAVAILABLE` or `ERR_DASHBOARD_POLICY_UNAVAILABLE`, 504 `ERR_SEMANTIC_LAYER_TIMEOUT`.

### Dashboards users save

- **Bounds.** A document is measured before it is judged, an alias counting at each place it stands. The runtime alone reads a stored document's text, holds it to 256 KiB, 30,000 values, 5,000 expressions, 1,000 declarations and 100 levels, and answers a diagnostic for every mistake in it, a failing expression included. An expression a user wrote is evaluated under a cost budget: the preparation seam has one by default, and a dashboard panel, a chart, an alert rule's evaluation and a crawled page each share one. A preview of a saved rule has one budget for all its evaluations, and past it is `PREVIEW_INVALID`. A declared dashboard is held to neither, since `telo check` reads it. Nobody sets these bounds; one on the application's own data is set on its dataset.
- **What one answer holds.** A panel holds at most 100,000 rows, its overlays' included, and at most four questions run at once. What the panels of one answer write, rows and pictures aside, is at most 4 MiB; a panel past either fails alone.
- **Failures.** A viewer reads what the dashboard, its question or its chart did wrong. What failed in the application itself is told in its log, under one code.
- **Save.** `SaveDashboard` prepares the document through `ctx.prepareDeclaration`. A dataset, composite, set of shapes, `MarkExport` or `ChartExport` is written as its catalog key, and the catalog fills the slot by `references`. A document holds only kinds of `visualization` and `dashboard`, whose slots of this sort `dashboard` lists; anything but a key at one is refused, so `dashboards.use` is asked for everything a document reaches. Another module's marks and charts reach it as exported instances. A refused document answers `ERR_DASHBOARD_INVALID` with the diagnostics `telo check` would give, at the same pointers, without the declaration's name in front. Each replica keeps the 64 most recently used versions of a catalog prepared; a version never changes, so nothing is invalidated.
- **No inline composite in a saved document.** It could carry a mutation or an address, and one user's dashboard would then act with another viewer's session. The existing rule for call slots already refuses it.
- **Versions.** Each save adds a version naming its actor. A save states the `expectedVersion` it read, or none to create; one equal to what is stored changes nothing and answers `changed: false`; a restore is a new version. The store follows the conventions of `alert-rules`: all versions are kept, `title` is the dashboard's text whole, which a store keeps and never reads, and the stored `actor` is derived from the caller, null where nobody is signed in; an owner matches by `kind`, `issuer` and `id`, and null matches nobody. A number is never used twice for one name: a dashboard created again after a removal continues its numbers. `name` is fixed once saved: a document naming another is refused at `/name`, and renaming is copying and removing. Removing a dashboard removes its versions. A saved dashboard that no longer fits its catalog, for instance after a measure is renamed, still opens in the editor with its diagnostics; its view names the failing panel and draws the rest.
- **Copy, import and export.** A declared dashboard is read-only and copied to be edited. Export gives the document as YAML, which can be pasted into a manifest with catalog keys replaced by `!ref`.
- **Editor.** Drag and resize on the grid, a palette of panels, charts, marks and controls, a form per kind, and a live preview. The palette and forms come from `ctx.resolveDeclarationKinds` and the catalog, a third-party mark's form from its `props`, so neither is listed twice; its forms are in the reader's language, from the same catalogs as its own texts, and name fields by their titles. Every chart kind and common combination is offered as a starting template. A composite panel shows as a titled placeholder.

**Permissions** are one optional `policy` on the catalog, an `Auth.Policy` asked `dashboards.view`, `dashboards.edit` and `dashboards.use`. The resource is `{ type: dashboards, name, owner, tags, declared }`, or for `use` `{ type, key }`, `type` being the catalog's map the key stands in, so one key in two maps is allowed apart. Without a policy, whoever the mount admits may view and use, a signed-in caller may save, and only its owner may edit a saved dashboard; an anonymous caller may not save. An application without sign-in that wants saving says so with a policy that allows it.

- The operations enforce it, so a second transport cannot forget to.
- A policy that fails allows nothing and denies nothing: the call is `ERR_DASHBOARD_POLICY_UNAVAILABLE`, a listing whole, with the policy's own failure only in the log.
- The server sets the owner from the caller; a declared dashboard has none.
- An edit is judged against the stored and the new version, so changing tags gains no rights.
- Rows are always read as the viewer, never as the author.

### Reports and alerts

- **`Dashboards.RenderDashboard`** takes `{ dashboard, parameters, principal, timeZone, locale }` and answers the laid-out panels as SVG, rows or text, in one list in reading order, each with its `parent` and its place on the grid, a failure standing on its own panel. A composite panel is answered as not drawable, never left out silently.
- **`DashboardPdf.Render`** turns that into a PDF with page size, header, footer, both able to number the pages, and page breaks between grid rows. Both ask the policy as any caller does, with the `principal` they are given. A nightly emailed report is a schedule, this operation and `Mail`. A PDF is laid out in worker threads the application shares, at most 4 at once and 100 waiting, so requests are answered meanwhile. A report writes at most 5,000 table lines; a cut table says how many of how many it shows.
- **`SemanticLayer.Evaluate`** takes `{ dataset, measure, dimensions, window, filters }` and answers `{ samples }` for the window ending at the instant it is called with, which is what an alert rule's `source` takes. All but the instant is configuration, `principal` included: it reads as nobody unless one is written, and as an input a saved rule could name anyone. So "revenue below target" is an alert over the same measure the chart draws.

### Order of work

Four seams carry the rest and are proven first, each with what exists today:

1. `row` typed from a synthesized schema through panel, plot and mark, in a manifest and in a prepared document, with the boot cost of a 20-panel dashboard measured.
2. Node importing a built browser entry, in the single-file executable too.
3. A `fragment`'s bindings, assets and refusals when its nodes arrive after the page.
4. `PdfMake.Document` content laid out from computed panels.

Then: the scene and its vectors; `Plot` and both renderers, with the old kinds removed; the semantic layer; dashboards and their API; the store and editor; the remaining charts, maps and reports.

### Bookkeeping

- Docs and README of every module touched, and a guide `docs/guides/dashboards.md`.
- Every new kind but the operations, the composites and the router extends `Telo.Provider` and shares one empty controller, held at `use: schema` slots, so a saved document may hold it inline; every shape has an `examples:` entry.
- `i18n` gains the number writer behind `NumberFormat` and a writer of dates and times, one set of vectors each.
- The hub guide `build-ui`, the authoring primer, `modules/CLAUDE.md` (whose line calling interactive charts a separate vocabulary goes), the root `CLAUDE.md`, and the kernel and SDK guides.
- The controller protocol spec and inventory gain `Declaration.Kinds`. The Rust kernel serves no prepared declarations, hosts no browser entries and imports none, so it draws no `CustomMark`, and it has no layout engine for `SvgChart.Render` and `DashboardPdf.Render`; each is recorded as parity debt.
- Translations of every new viewer text in the languages `ui` ships.
- `examples/sales-dashboard`, listed in `examples/examples.json`, with a declared and a saved dashboard; the `report-generator` starter and `metrics-ui` move to the new charts; the monitoring blueprint gains a dashboard, and exports its catalog and its two datasets.
- Ledger entries: "Charts", "Dashboards", "Dashboards your users build", "Scheduled PDF reports".
- `LICENSE` and a `release.units` entry per new module, fragments per unit, measured floors.

## Verify

**Charts**

- One `Plot` with a bar and a rule mark gives the same scene through `Ui.Chart` and `SvgChart.Render` for equal size and text widths; both renderers pass every vector, a `Network`'s positions and time bars over uneven months included.
- `Ui.Chart` and a panel draw one scene from equal rows, and `row.visits + 1` over an integer measure evaluates in the browser.
- A library's chart panel kind whose `base:` writes its chart draws, inline and by `!ref`.
- A mark written inline in a library's kind draws as one named by `!ref`, and a misspelled `row` member is `CEL_UNKNOWN_FIELD` in both.
- `domain: { min: !cel "row.time" }` is refused by `telo check`.
- A `RuleMark` at `query.goal` is drawn when the address holds a goal and left out, with the chart drawn, when it does not; the same through an optional input of `SvgChart.Render`.
- A misspelled `row` member in a channel is `CEL_UNKNOWN_FIELD`; a `LogarithmicScale` over a string draws `ERR_VISUALIZATION_SCALE_MISMATCH` in place of the chart.
- A measure in `EUR` reads the same on the stat, the axis, the tooltip and the table, in English and Polish.
- A mark exported by a third module draws in a manifest dashboard, a saved one and a PDF, with no change to `visualization` or `dashboard`.
- Charts draw under a CSP without `unsafe-eval`; every datum is reached and announced from the keyboard.
- A map with a row matching no shape draws the rest and lists that row in the table.
- A `ShapeMark` without `GeographicCoordinates` is refused at the mark, inline, by `!ref`, through a `base:` kind and in an overlay, and a `SectorMark` without coordinates is not.
- An overlay's `row` is typed by its own query: a member of the panel's query read there is `CEL_UNKNOWN_FIELD`.
- `metrics-ui` and `report-generator` draw what they drew before; no manifest here names a removed kind.
- In VS Code and studio, `row.` completes exactly the selected dimensions and measures, and a `Plot`'s form offers every mark and scale kind.

**Data**

- One query gives equal rows on SQLite, PostgreSQL and `RowsDataset`, including text sorted with a limit, "yesterday" compared on 31 March, a day bucket across a daylight-saving change, a week grain compared a year back, daily February against January with no spike on the 28th, daily March against February with nothing to compare on the 29th to 31st, an open range, and a comparison with a key in only one period.
- A caller's `timeZone` moves no limit of a `restriction`; a question asked inside a transaction that is rolled back leaves nothing in the cache.
- Two principals with different restrictions never read each other's rows, and viewers in Warsaw and Tokyo each get their own days, with the cache on.
- `auto` over a year answers weeks, not 365 days, and months where the dataset's own bucket limit is 50.
- A query past `limits.rows` is refused with `ERR_SEMANTIC_LAYER_LIMIT_EXCEEDED`. One past `limits.duration` is `ERR_SEMANTIC_LAYER_TIMEOUT`, and its statement no longer runs: on PostgreSQL `pg_stat_activity` shows it gone; on SQLite the next statement is served within a second of the limit. A read whose caller has left is cancelled on PostgreSQL, and on SQLite is not started if it had not begun.
- Filters written in a `SemanticLayer.Query` and filters it is called with both narrow; `timeZone` written in a panel's `query` is `SCHEMA_VIOLATION`.
- A counter exported every 60 s fills every one-minute bucket, and the buckets of every grain add up to the period's increase, also where a series starts in one minute and is first exported in the next, and across a gap in exports. A gauge over a day with restarts counts each replica once. Two replicas reporting one queue give one depth.
- A question past a metrics store's `maxSamples` is `ERR_SEMANTIC_LAYER_LIMIT_EXCEEDED` with `limit: source`, and one past `limits.duration` ends the store's statement.

**Dashboards**

- Pressing a region re-reads every panel on that dataset but the one leaving `region` out, which highlights it; reloading the address gives the same picture.
- `from=thisYear` reads as an instant in a title, a filter and a query, and selects the new year after midnight on 1 January in the dashboard's time zone, or in the viewer's where it has none.
- With `weekStart: sunday`, "This week" covers exactly the last weekly bar.
- `revenueByMonth` over `thisYear` with rows for two months shows twelve months, in the browser and in the PDF; brushed over 10 March to 20 April it runs from 1 March to 1 May. Clearing the period shows the data's own range.
- A selection of the wrong type leaves the address alone and the chart drawn, with the message above it until the next selection.
- A press or Enter on a line of `latestOrders` opens that order; a bar with a point selection and `to` offers both by mouse, touch and keyboard.
- Brushing `revenueByMonth` narrows its bars and last year's line alike; with `unfilteredBy: [region]` both keep every region.
- A brushed chart follows the period control, and the control shows the brushed range.
- Of two quick parameter changes, only the second's rows are drawn, whichever answers last.
- A repeat over regions holding one over queues draws each pair's own rows, and a read leaving one of the two out is `ERR_INPUT_INVALID`.
- Filtering the operations dashboard to one queue leaves one repeated panel without reading the dashboard's `view` again; a seventh queue shows the note.
- Changing `threshold` in the operations dashboard moves the line in every repetition and re-reads only their rows; changing `queue` rewrites the title of the section around them.
- Choosing *This month* puts `from=thisMonth&to=thisMonth` in the address and sends one request per panel; Back restores a brushed range, and an opened link shows the same.
- The region control searches, pages, clears and resets by keyboard alone; `abc` typed as a threshold sends nothing, and `?from=sometime&to=sometime` shows the default period with one warning.
- A section with `open: false` sends no `/rows` until its title is pressed, then one per panel; folded and opened again it keeps its charts.
- A 503 on a refresh keeps the bars and shows when they were read; a 403 removes them. So does a listing's: its records go, and a 503 after it does not bring them back.
- An application at `/team` draws its dashboard, controls and repeats, also behind a proxy that strips `/team`.
- A `to` by `!ref` to a page opens `/orders/42` from a bar; a page in no router fails in its panel only.
- Two figures side by side share a baseline, with and without a trend, on the page and in the PDF; a chart's title and its menu share one row, also at 390 px.
- At 390 px the campaigns' labels and the target's in `revenueByMonth` cover neither each other nor a bar.
- A monitoring dashboard five minutes after the first start draws lines of several points over the last hour.
- At 1200 px the operations page shows two queues a row, at 390 px one; in a PDF no queue's chart is split across pages.
- One panel's failing query leaves the others drawn; a panel below the fold sends nothing until scrolled near.
- A control or selection naming an unknown parameter is `DASHBOARD_PARAMETER_UNKNOWN` in `telo check`, and a filter `VALUE_UNKNOWN`; each refuses a save with the same code at the same pointer.
- Two panels of one name are refused side by side, five sections down and in two tabs of one panel, and in two different sections are each served their own rows.

**Saved dashboards**

- A document saved in the editor, exported and pasted into a manifest draws the same scenes.
- A saved document with an inline composite is refused; the same composite by catalog key is drawn.
- A panel read carrying a query is `ERR_INPUT_INVALID`; a draft with a repeat, a title reading a parameter, a choice control and a panel that fails previews with one request, the failure in that panel's place; a preview without `dashboards.edit` is a 403. One naming a dataset the caller may not use answers its other panels, never reads that dataset, and saving it is a 403.
- A document past 256 KiB is refused within 5 ms, and one past another bound after one parse, within 200 ms, with no permission asked, no key looked up and no rule run; one with repeats nested three deep previews at most 500 panels while other requests are served; another request waits no longer than one judging takes, about 100 ms for a small draft or a rule group and up to 7 seconds for a document at its bounds, and about 500 ms for the first after a start or a reload; a hundred panels with a failing name give a hundred issues; a rule too costly for a document refuses it, never skips; 900 controls, the last two writing one parameter, are refused at the control; an expression counting to 100 million fails its panel alone.
- Eleven overlays are refused by `telo check` and by a save. A source failing with an address and a password in its message shows neither on a page, in a preview or in a PDF, and the log holds both; the panels beside it are drawn.
- Without a policy, an anonymous save is a 403 and a signed-in one is stored under its owner.
- A viewer without access to a dataset sees the panel refused, although its author could read it; an edit that adds a tag granting the editor rights is refused.
- Two saves over one version: the second is `ERR_DASHBOARD_VERSION_CONFLICT`.
- A `MarkExport` added to the catalog appears in the editor's palette with a form of its `props`; an inline dataset in a saved document is refused.
- A page opened at version 3 keeps drawing after version 4 is saved, and stops when its viewer loses access.
- A deploy that edits only a declared dashboard's title fails no open panel.
- A dashboard named `kinds` saves and opens. Opening a dashboard loads no file of the editor; copying one saves a new dashboard and leaves the first as it is.
- After 1,000 dashboards are opened, a replica holds 64 prepared.
- In an editor, `measures: [ ]` offers the dataset's measures.

**Reports**

- The example's nightly report produces a PDF whose charts match the page's scenes, with no grid row split across pages. A report of three pages reads 1 / 3, 2 / 3 and 3 / 3. While a table of 5,000 long lines is laid out, the application's longest stop is under 100 ms; one of 6,000 lines shows 5,000 and says so; a report cancelled while it is drawn leaves no thread.
- A report in Japanese without a typeface holding it is refused; one Japanese name in an English report is drawn as boxes, named in `missingCharacters`.
- An alert rule over `SemanticLayer.Evaluate` fires when the measure crosses its threshold.

## Decisions

- **A layered grammar, not one kind per chart type.** Adding a target line must add a mark, not change the kind. Presets such as `BarChart` are left out: they would be a second spelling that must be rewritten at the first addition. The editor's templates and the docs give the shortcuts.
- **Not a Vega-Lite or ECharts specification in the manifest.** Neither can be checked against the row type, and both would fix the engine for good.
- **Our own engine, not ECharts behind the grammar.** Typed channels and one scene for page, SVG and PDF would stop at its API, and third-party marks would be written to it for good. The cost is that we build treemaps, sankeys and maps ourselves.
- **`visualization` belongs to neither `ui` nor `svg-chart`.** `Ui.Chart` uses the grammar, so in `ui`, `svg-chart` would depend on the page vocabulary to draw one picture; in `svg-chart`, the grammar would carry an output format's name. `dashboard` does import `ui`, for composites, presets and destinations, and `ui` holds no renderer.
- **The old charts are removed, not kept beside the new, and not migrated.** Three syntaxes for one chart is the present problem, and re-exporting `Plot` from `ui` and `svg-chart` for a rewrite would give it two more names for good.
- **A semantic layer, not SQL per chart.** A shared filter cannot reach hand-written SQL, and users could otherwise build charts only by writing it. Not an extension of `DataModel.Collection`, which describes a list of records.
- **`dimensions` is a list of names, with `grains` beside it.** That lets the existing schema synthesis type `row` with no new annotation.
- **The calendar is an input, not a member of a query.** Written per panel, two panels could cut one week differently. `inputs` in written filters would need an author's `inputType` in place of the operation's own.
- **Controls are an ordinary form, not a component of their own.** A second set of controls would sit outside the theme and be rebuilt for every renderer.
- **A repeat's width is its own `columns`, not its cell's.** Values are read after the page is laid out, so sharing the enclosing grid would move the neighbours on every filter change.
- **The page names its prefix; the API is not configured with one.** Only the renderer knows it, and comparing prefixes in the browser is wrong for an application at `/api`.
- **`repeat` is keyed by panel path, not by dimension**, since two datasets may share a dimension name.
- **Panel names are unique among siblings, not in the dashboard.** A rule cannot collect names at any depth, so a flat rule would miss a deep duplicate until it was served.
- **A repeat is a fragment, not a node repeating children over rows.** That node, and a `repeat` root in the browser, would be new to `ui`; listing the values in the dashboard's own `view` would re-read everything on each filter change.
- **`parameters` is resolved on the server, not read by the browser from the page's `query`**, which holds plain texts with no defaults and presets by name. Moving a target line therefore re-reads its panel.
- **`auto` has a fixed budget, not the drawn width.** A query's address cannot read a width without a new root in `ui`, and a budget taken from the cell would change the grain on a layout edit.
- **A preview is one whole answer.** Reads of a draft would each carry the document and need a route per kind of read, and a hidden stored draft needs cleaning up. The slowest panel delays the preview.
- **`previous` is a root, not extra columns.** Suffixed columns would invent names no `model` declares.
- **`parameters`, not `variables`**, which already means what a host supplies; not "filters", which is untrue of a grain chooser.
- **Selections write parameters, not links between charts.** Links grow with the square of the panels, and automatic cross-filtering cannot be seen or switched off.
- **`unfilteredBy` is written on the panel, not inferred from its selections.** Inferred, a brushed chart would ignore the period control for good, and no other panel could opt out. Judging by where the value came from changes on reload, and separate brush parameters would duplicate every filter.
- **Overlays belong to what holds the chart, not to a mark.** A query on a mark would make `visualization` depend on `semantic-layer`, and a query named by a string could not type `row`.
- **A dataset's answers are shared only under a written name.** No identity computed from a declaration tells two connections apart.
- **An open period compares with nothing.** It has no honest answer, so `previous` is null rather than refused or guessed. Buckets pair by start, not by position, which would set a Monday beside a Sunday.
- **A time limit is a capability of the connection, not of `execute`.** SQLite can arm no timer while a statement runs, so the read must know its limit first; checking between rows cannot stop an aggregate, and a second connection in a worker makes unrelated writes fail.
- **One place computes time buckets.** Each engine cutting its own would differ, SQLite knowing no time zones.
- **Widths are given to the engine, not known by it.** One built-in width table would make page and PDF equal and labels collide with every other font.
- **A table and a SELECT are two dataset kinds.** Only a table has a schema and declared columns to check.
- **A dataset is a provider, not an operation.** As an operation it could be called past its restriction and limits.
- **A scale's and a selection's types are judged when drawn and pressed.** A rule reads no inferred type, and a new rule function for it would be built-in vocabulary every author carries for two checks.
- **A language the typeface cannot write is refused, a single character is reported.** Refusing both would let one customer's name cancel a report.
- **A metric measure writes `window`, never a duration.** A duration would be ignored, or would describe another span than its bucket.
- **A picture's chart reads `data`, never `inputs`.** A chart's expressions are evaluated outside the kernel, where `inputs` does not exist, and `data` is what a page already calls what its rows come from.
- **An axis spans the asked period.** Spanning the rows found, an hour with ten minutes of data looks full.
- **`Ui.Chart` names its row's `model`.** Rows reshaped in CEL are maps of mixed values, so a misspelt member would draw an empty chart.
- **A measure's format travels in `formats`, beside `row`.** JSON Schema's `format` is taken, and an annotation in the schema would be built-in vocabulary for one reader.
- **Zone rules come from the host, language texts do not.** Offsets are published facts and CEL on the page already reads them there; month names differ between hosts.
- **A number format is a shape, not a list of names.** A list has no currency, decimals or compact form, and a currency branch would add a key only it takes.
- **Presets are names outside and instants inside.** A range as one parameter would have every filter take it apart.
- **`weekStart` is written, not fixed at Monday.** Weekly totals would be wrong wherever the week starts on Sunday or Saturday.
- **Shapes are shipped, not carried in rows,** which would send every polygon again on each read.
- **An anonymous caller never saves without a policy.** One shared anonymous owner would let every visitor rewrite every dashboard.
- **One read per panel, not one batched request.** Batching ties every panel's state and failure to the slowest and needs a dashboard protocol in `ui`.
- **`fragment` and `chart` nodes, not a `dashboard` node.** `ui` would otherwise know a concept that sits above it.
- **The wiring is a catalog, not keys of the mount.** Rendering a report needs the same wiring with no HTTP server.
- **Third-party marks are exported instances, not kinds with fixed entry names.** The browser-export check reads the module declaring the resource, so an application using a library's mark kind would be checked against its own entries.
- **The kernel answers the editor's kinds; the catalog does not list them.** Copied schemas would drift from the kinds.
- **A store of its own, with `alert-rules`' conventions.** Only a version table could be shared: a rule group's row also holds its due time, lease and rule state, written in one transaction.
- **A declared dashboard has no version.** A digest would break every open page at each deploy.
- **An open page of a saved dashboard is answered from its own version.** Answering from the newest would fail panels in mid-view, and refusing would need a re-read protocol in `ui`.
- **A policy's resource names its `type` by the catalog's own key.** Nothing checks the words of a policy, and a rule denying a misspelt type would allow.
- **Enforcement in the operations, one policy, three actions.** A sharing list per dashboard would be a second permission system beside `authz`.
- **`Evaluate` beside `Query`, for alerts.** `SemanticLayer.Query` answers several measures and has no instant; bending it to an alert source would break its contract.
- **`dashboard-ui` and `dashboard-pdf` are modules of their own**, so a report worker imports no HTTP server and a web application no PDF library.
- **A PDF is laid out in a worker thread.** pdfmake lays a document out in one piece, so in the application's own thread a long table would leave every request and lease waiting.

## Examples

### A sales application

One declared dashboard, which its users may copy or build beside. Campaigns and last year's total are drawn over the revenue chart, and the latest orders follow the same filters as everything else. Nobody signs in, so a policy says that everyone may save.

```yaml
kind: Telo.Application
metadata: { name: Sales, version: 1.0.0 }
lang: en
imports:
  Http: ../../modules/http-server
  SQLite: ../../modules/sqlite
  Authz: ../../modules/authz
  SemanticLayer: ../../modules/semantic-layer
  SemanticLayerSql: ../../modules/semantic-layer-sql
  Visualization: ../../modules/visualization
  Dashboards: ../../modules/dashboard
  DashboardSqlite: ../../modules/dashboard-sqlite
  DashboardUi: ../../modules/dashboard-ui
  Ui: ../../modules/ui
  UiReact: ../../modules/ui-react
targets: [!ref migrate, !ref server]
ports: { http: { env: PORT, protocol: http, default: 8080 } }
variables:
  dbFile:
    env: DB_FILE
    type: string
    x-telo-type: { name: Telo.HostPath, entry: file }
    default: sales.db
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.dbFile"
---
kind: SQLite.Table
metadata: { name: ordersTable }
table: orders
columns:
  id: { type: integer, primaryKey: true, identity: always }
  ordered_at: { type: text, nullable: false }
  region: { type: text, nullable: false }
  amount: { type: real, nullable: false }
---
kind: SQLite.Table
metadata: { name: campaignsTable }
table: campaigns
columns:
  name: { type: text, primaryKey: true }
  starts_at: { type: text, nullable: false }
---
kind: DashboardSqlite.DashboardTable
metadata: { name: dashboardsTable }
---
kind: DashboardSqlite.VersionTable
metadata: { name: versionsTable }
---
kind: SQLite.Schema
metadata: { name: migrate }
connection: !ref db
tables: [!ref ordersTable, !ref campaignsTable, !ref dashboardsTable, !ref versionsTable]
---
kind: SemanticLayerSql.TableDataset
metadata: { name: sales }
connection: !ref db
schema: !ref migrate
table: !ref ordersTable
model:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [orderId, orderedAt, region, orders, revenue, averageOrder, revenueToDate]
    additionalProperties: false
    properties:
      orderId: { type: integer, title: Order }
      orderedAt: { type: string, title: Ordered, format: date-time }
      region: { type: string, title: Region }
      orders: { type: integer, title: Orders }
      revenue: { type: [number, "null"], title: Revenue }
      averageOrder: { type: [number, "null"], title: Average order }
      revenueToDate: { type: [number, "null"], title: Revenue to date }
timeDimension: orderedAt
dimensions:
  orderId: { field: id }
  orderedAt: { field: ordered_at }
  region: {}
measures:
  orders: { kind: SemanticLayer.AggregateMeasure, aggregate: count }
  revenue: { kind: SemanticLayer.AggregateMeasure, aggregate: sum, field: amount, format: { unit: EUR, decimals: 0 } }
  averageOrder: { kind: SemanticLayer.RatioMeasure, numerator: revenue, denominator: orders }
  revenueToDate: { kind: SemanticLayer.CumulativeMeasure, measure: revenue, over: orderedAt }
limits: { rows: 5000, duration: 10s }
---
kind: SemanticLayerSql.TableDataset
metadata: { name: campaigns }
connection: !ref db
schema: !ref migrate
table: !ref campaignsTable
model:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [name, startsAt]
    additionalProperties: false
    properties:
      name: { type: string, title: Campaign }
      startsAt: { type: string, title: Starts, format: date-time }
dimensions:
  name: {}
  startsAt: { field: starts_at }
measures: {}
---
kind: Dashboards.Catalog
metadata: { name: catalog }
datasets: { sales: !ref sales, campaigns: !ref campaigns }
store:
  kind: DashboardSqlite.Store
  connection: !ref db
  schema: !ref migrate
  dashboards: !ref dashboardsTable
  versions: !ref versionsTable
policy: { kind: Authz.CelPolicy, rules: [{ when: !cel "true" }] }
dashboards:
  - kind: Dashboards.Dashboard
    name: sales-overview
    title: Sales overview
    parameters:
      from: { type: string, format: date-time }
      to: { type: string, format: date-time }
      region: { type: string, title: Region }
    controls:
      - kind: Dashboards.DateRangeControl
        from: from
        to: to
        default: thisYear
        presets:
          kind: Ui.DateRangePresets
          items:
            - { name: thisMonth, label: This month, from: { period: month }, to: { period: month } }
            - { name: thisYear, label: This year, from: { period: year }, to: { period: year } }
      - { kind: Dashboards.ChoiceControl, parameter: region, dataset: !ref sales, dimension: region }
    filters:
      - { dataset: !ref sales, dimension: orderedAt, operator: gte, parameter: from }
      - { dataset: !ref sales, dimension: orderedAt, operator: lt, parameter: to }
      - { dataset: !ref sales, dimension: region, operator: eq, parameter: region }
    cells:
      - columns: 3
        compactColumns: 6
        panel:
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
            thresholds: [{ from: 0, color: "#c92a2a", label: Behind }, { from: 750000, color: "#2b8a3e", label: On track }]
      - columns: 3
        compactColumns: 6
        panel:
          kind: Dashboards.ChartPanel
          name: allTimeRevenue
          title: Revenue, all time
          unfilteredBy: [from, to]
          query: { dataset: !ref sales, measures: [revenue] }
          chart: { kind: Visualization.Stat, value: !cel "row.revenue" }
      - columns: 6
        panel:
          kind: Dashboards.ChartPanel
          name: revenueByRegion
          title: Revenue by region
          unfilteredBy: [region]
          query: { dataset: !ref sales, dimensions: [region], measures: [revenue] }
          chart:
            kind: Visualization.Plot
            marks:
              - { kind: Visualization.BarMark, x: !cel "row.revenue", y: !cel "row.region" }
            selections:
              - { kind: Visualization.PointSelection, value: !cel "row.region", parameter: region }
      - columns: 12
        panel:
          kind: Dashboards.ChartPanel
          name: revenueByMonth
          title: Revenue by month
          query:
            dataset: !ref sales
            dimensions: [orderedAt, region]
            grains: { orderedAt: month }
            measures: [revenue]
          chart:
            kind: Visualization.Plot
            marks:
              - { kind: Visualization.BarMark, x: !cel "row.orderedAt", y: !cel "row.revenue", color: !cel "row.region" }
              - { kind: Visualization.RuleMark, y: 100000, label: Target }
            selections:
              - { kind: Visualization.IntervalSelection, channel: x, from: from, to: to }
          overlays:
            - query: { dataset: !ref campaigns, dimensions: [name, startsAt] }
              marks:
                - { kind: Visualization.RuleMark, x: !cel "row.startsAt", label: { text: "{$name}", values: { name: !cel "row.name" } } }
            # Last year's total over this year's regions.
            - query:
                dataset: !ref sales
                dimensions: [orderedAt]
                grains: { orderedAt: month }
                measures: [revenue]
                comparison: { dimension: orderedAt, offset: { unit: year, count: 1 } }
              marks:
                - { kind: Visualization.LineMark, x: !cel "row.orderedAt", y: !cel "previous != null ? previous.revenue : null" }
      - columns: 12
        panel:
          kind: Dashboards.ChartPanel
          name: latestOrders
          title: Latest orders
          query:
            dataset: !ref sales
            dimensions: [orderId, orderedAt, region]
            measures: [revenue]
            sort: [{ property: orderedAt, direction: descending }]
            limit: 10
          chart:
            kind: Visualization.Table
            columns: [{ value: !cel "row.orderId" }, { value: !cel "row.orderedAt" }, { value: !cel "row.region" }, { value: !cel "row.revenue", format: { unit: EUR, decimals: 2 } }]
          # A page the application adds to its router.
          to: { kind: Ui.Navigate, href: { path: "/orders/{orderId}", pathParams: { orderId: !cel "row.orderId" } } }
---
kind: UiReact.App
metadata: { name: ui }
title: Sales
theme: !ref UiReact.defaultTheme
router:
  kind: Ui.PageRouter
  mounts:
    - { path: /, router: { kind: DashboardUi.DashboardPages, catalog: !ref catalog, basePath: /api/analytics } }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - path: /api/analytics
    mount: { kind: DashboardUi.Api, catalog: !ref catalog }
    authentication: { anonymous: allow }
  - { path: /, mount: !ref ui, authentication: { anonymous: allow } }
```

Pressing "North" in Revenue by region writes `region=North` to the address. Every other panel on `sales` is read again; Revenue by region keeps all its bars and highlights North. Brushing March to May in Revenue by month narrows that chart and every panel but the all-time one, and the period control shows the brushed range.

**Saved.** What a user saves for one region. The dataset is written as its catalog key; everything else is as in a manifest. On PostgreSQL the application imports `dashboard-postgres` in place of `dashboard-sqlite`, whose `Store`, `DashboardTable` and `VersionTable` are written alike.

```yaml
kind: Dashboards.Dashboard
name: north
title: North
tags: [regional]
cells:
  - columns: 12
    panel:
      kind: Dashboards.ChartPanel
      name: revenueToDate
      title: Revenue to date
      query:
        dataset: sales
        dimensions: [orderedAt]
        grains: { orderedAt: week }
        measures: [revenueToDate]
        filters: [{ dimension: region, operator: eq, value: North }]
      chart:
        kind: Visualization.Plot
        marks: [{ kind: Visualization.LineMark, x: !cel "row.orderedAt", y: !cel "row.revenueToDate" }]
```

### Signing in, metrics, alerts and a nightly PDF

An operations team's application. Everyone signed in may look, only Ada edits, and costs of other teams are hidden from everyone else. The queue panel repeats per queue. A rule watches the measure the chart draws, and the dashboard is mailed every morning.

```yaml
kind: Telo.Application
metadata: { name: Operations, version: 1.0.0 }
lang: en
imports:
  Monitoring:
    source: ../../blueprints/monitoring
    resources: { connection: !ref db, mail: !ref mail }
    variables: { port: !cel "ports.monitoring", recipient: !cel "variables.recipient" }
  Metrics: ../../modules/metrics-sqlite
  AlertRules: ../../modules/alert-rules-sqlite
  SQLite: ../../modules/sqlite
  Mail: ../../modules/mail
  Schedule: ../../modules/scheduler
  AuthBasic: ../../modules/auth-basic
  Identity: ../../modules/identity
  Crypto: ../../modules/crypto
  Authz: ../../modules/authz
  Http: ../../modules/http-server
  SemanticLayer: ../../modules/semantic-layer
  SemanticLayerMetrics: ../../modules/semantic-layer-metrics
  Visualization: ../../modules/visualization
  Dashboards: ../../modules/dashboard
  DashboardSqlite: ../../modules/dashboard-sqlite
  DashboardUi: ../../modules/dashboard-ui
  DashboardPdf: ../../modules/dashboard-pdf
  MetricsUi: ../../modules/metrics-ui
  Ui: ../../modules/ui
  UiReact: ../../modules/ui-react
targets: [!ref Monitoring.stack, !ref migrate, !ref server, !ref morningReport]
ports:
  http: { env: PORT, protocol: http, default: 8080 }
  monitoring: { env: MONITORING_PORT, protocol: http, default: 8081 }
variables:
  recipient: { env: RECIPIENT, type: string, default: oncall@example.com }
  dbFile:
    env: DB_FILE
    type: string
    x-telo-type: { name: Telo.HostPath, entry: file }
    default: operations.db
secrets:
  adaHash: { env: ADA_PASSWORD_HASH, type: string }
  bobHash: { env: BOB_PASSWORD_HASH, type: string }
metrics:
  sinks: [{ kind: Metrics.StoreSink, store: !ref Monitoring.metricsStore, interval: 15s }]
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.dbFile"
---
kind: Mail.Capture
metadata: { name: mail }
---
kind: DashboardSqlite.DashboardTable
metadata: { name: dashboardsTable }
---
kind: DashboardSqlite.VersionTable
metadata: { name: versionsTable }
---
kind: SQLite.Schema
metadata: { name: migrate }
connection: !ref db
tables: [!ref dashboardsTable, !ref versionsTable]
---
kind: Metrics.ObservableGauge
metadata: { name: queueDepth }
name: operations.queue.depth
unit: "{message}"
description: Messages waiting, by queue.
attributes:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    required: [queue]
    properties: { queue: { type: string } }
observe:
  kind: Telo.Sequence
  steps: []
  outputs:
    measurements:
      - { attributes: { queue: orders }, value: 12 }
      - { attributes: { queue: refunds }, value: 3 }
---
kind: SemanticLayerMetrics.Dataset
metadata: { name: queues }
source: !ref Monitoring.metricsStore
model:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [time, queue, depth]
    additionalProperties: false
    properties:
      time: { type: string, title: Time, format: date-time }
      queue: { type: string, title: Queue }
      depth: { type: [number, "null"], title: Waiting }
timeDimension: time
dimensions: { time: {}, queue: {} }
measures:
  # Every replica reports the same queue: one value per queue first, then the queues added.
  depth:
    kind: SemanticLayerMetrics.ExpressionMeasure
    expr: { aggregate: sum, expr: { aggregate: max, by: [queue], expr: { metric: !ref queueDepth } } }
---
kind: SemanticLayer.RowsDataset
metadata: { name: costs }
source:
  kind: Telo.Sequence
  steps: []
  outputs:
    rows:
      - { team: shared, monthly: 1200 }
      - { team: payments, monthly: 5400 }
rows: !cel "result.rows"
model:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [team, cost]
    additionalProperties: false
    properties:
      team: { type: string, title: Team }
      cost: { type: [number, "null"], title: Monthly cost }
dimensions: { team: {} }
measures:
  cost: { kind: SemanticLayer.AggregateMeasure, aggregate: sum, field: monthly }
restriction: !cel >-
  principal != null && principal.subject == 'ada' ? [] : [{'dimension': 'team', 'operator': 'eq', 'value': 'shared'}]
---
kind: Dashboards.Catalog
metadata: { name: catalog }
datasets: { queues: !ref queues, costs: !ref costs }
composites: { metricsExplorer: !ref metricsExplorer }
store:
  kind: DashboardSqlite.Store
  connection: !ref db
  schema: !ref migrate
  dashboards: !ref dashboardsTable
  versions: !ref versionsTable
policy:
  kind: Authz.CelPolicy
  rules:
    - { when: !cel "principal != null && principal.subject == 'ada'" }
    # The mounts below admit nobody unsigned, so a null caller is the morning report.
    - { when: !cel "action != 'dashboards.edit'" }
dashboards:
  - kind: Dashboards.Dashboard
    name: operations
    title: Operations
    timeZone: Europe/Warsaw
    weekStart: monday
    reloadEvery: 30s
    parameters:
      queue: { type: string, title: Queue }
      threshold: { type: integer, title: Threshold, default: 25 }
      detailed: { type: boolean, title: Detailed, default: false }
    controls:
      - { kind: Dashboards.TextControl, parameter: queue }
      - { kind: Dashboards.NumberControl, parameter: threshold }
      - { kind: Dashboards.ToggleControl, parameter: detailed }
    filters:
      - { dataset: !ref queues, dimension: queue, operator: contains, parameter: queue }
    cells:
      - columns: 12
        panel:
          kind: Dashboards.SectionPanel
          name: perQueue
          title: { text: "Queues, {$queue}", values: { queue: !cel "parameters.queue != null ? parameters.queue : 'all queues'" } }
          cells:
            - columns: 12
              panel:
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
                  query:
                    dataset: !ref queues
                    dimensions: [time]
                    grains: { time: auto }
                    measures: [depth]
                  chart:
                    kind: Visualization.Plot
                    marks:
                      - { kind: Visualization.AreaMark, x: !cel "row.time", y: !cel "row.depth" }
                      - { kind: Visualization.RuleMark, y: !cel "parameters.threshold", label: Alert }
      - columns: 12
        panel:
          kind: Dashboards.TabsPanel
          name: more
          tabs:
            - title: Costs
              cells:
                - columns: 8
                  panel:
                    kind: Dashboards.ChartPanel
                    name: costs
                    title: Monthly cost by team
                    query: { dataset: !ref costs, dimensions: [team], measures: [cost] }
                    chart:
                      kind: Visualization.Plot
                      coordinates: { kind: Visualization.PolarCoordinates, innerRadius: 0.6 }
                      marks: [{ kind: Visualization.SectorMark, angle: !cel "row.cost", color: !cel "row.team" }]
                - columns: 4
                  panel: { kind: Dashboards.TextPanel, name: note, title: About, text: "Costs come from **last month's** invoice." }
            - title: Metrics
              cells:
                - columns: 12
                  panel: { kind: Dashboards.CompositePanel, name: explorer, title: Metrics, composite: !ref metricsExplorer }
---
kind: MetricsUi.Explorer
metadata: { name: metricsExplorer }
basePath: /api/metrics
---
kind: AlertRules.RuleGroup
metadata: { name: queueRules }
store: !ref Monitoring.ruleStore
name: queues
interval: 1m
rules:
  - kind: AlertRules.AlertingRule
    name: QueueBacklog
    source: { kind: SemanticLayer.Evaluate, dataset: !ref queues, measure: depth, dimensions: [queue], window: 5m, principal: null }
    condition: !cel "type(sample.value) == double && sample.value > 25.0"
    annotations: { summary: "Queue {$queue} holds {$value} messages" }
---
kind: Schedule.Cron
metadata: { name: morningReport }
cron: "0 7 * * *"
timezone: Europe/Warsaw
invoke:
  kind: Telo.Sequence
  steps:
    - name: report
      invoke:
        kind: DashboardPdf.Render
        catalog: !ref catalog
        pageSize: A4
        pageOrientation: landscape
        footer: [{ text: !interpolate "${{ page }} / ${{ pageCount }}", alignment: center }]
      inputs: { dashboard: operations, parameters: { threshold: 25 }, principal: null, timeZone: Europe/Warsaw }
    - name: send
      invoke: !ref mail
      inputs:
        from: reports@example.com
        to: !cel "variables.recipient"
        subject: Operations this morning
        text: The dashboard is attached.
        attachments: [{ filename: operations.pdf, content: !cel "steps.report.result.bytes" }]
---
kind: AuthBasic.Verifier
metadata: { name: staff }
realm: Operations
passwords:
  kind: Identity.PasswordVerifier
  hasher: { kind: Crypto.PasswordHash, algorithm: bcrypt }
  lookups:
    - kind: Identity.DeclaredUsers
      users:
        ada: { passwordHash: !cel "secrets.adaHash" }
        bob: { passwordHash: !cel "secrets.bobHash" }
---
kind: UiReact.App
metadata: { name: ui }
title: Operations
theme: !ref UiReact.defaultTheme
router:
  kind: Ui.PageRouter
  pages:
    - kind: Ui.Page
      path: /
      title: Operations
      children:
        - { kind: DashboardUi.View, catalog: !ref catalog, basePath: /api/analytics, dashboard: operations }
    - kind: Ui.Page
      path: /edit/{dashboard}
      title: Edit
      children:
        - { kind: DashboardUi.Editor, catalog: !ref catalog, basePath: /api/analytics, dashboard: !cel "params.dashboard" }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - path: /api/analytics
    mount: { kind: DashboardUi.Api, catalog: !ref catalog }
    authentication: { verifiers: [{ verifier: !ref staff, from: { kind: Http.FromBasic } }] }
  - path: /api/metrics
    mount: { kind: MetricsUi.Api, source: !ref Monitoring.metricsStore }
    authentication: { verifiers: [{ verifier: !ref staff, from: { kind: Http.FromBasic } }] }
  - path: /
    mount: !ref ui
    authentication: { verifiers: [{ verifier: !ref staff, from: { kind: Http.FromBasic } }] }
```

### A third-party mark, a map and small multiples, without a dashboard

The library ships a mark and a whole chart:

```yaml
kind: Telo.Library
metadata: { name: AcmeMarks, version: 1.0.0 }
imports: { Visualization: ../../modules/visualization }
exports:
  resources: [lollipop, calendar]
  browser:
    - specifier: "@acme/marks"
      path: ./browser/marks.js
      source: ./browser/src/marks.ts
      abi: visualization_scene-1
      exports: [lollipop, calendar]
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
---
kind: Visualization.ChartExport
metadata: { name: calendar }
entry: "@acme/marks"
export: calendar
props: { kind: Telo.JsonSchema, schema: { type: object, additionalProperties: false, properties: {} } }
```

An application draws it, a map and small multiples as SVG files:

```yaml
kind: Telo.Application
metadata: { name: Pictures, version: 1.0.0 }
lang: en
imports:
  AcmeMarks: ../acme-marks
  Visualization: ../../modules/visualization
  SvgChart: ../../modules/svg-chart
  Fs: ../../modules/fs
variables:
  outputDir:
    env: OUTPUT_DIR
    type: string
    x-telo-type: { name: Telo.HostPath, entry: directory }
    default: pictures
targets:
  - name: scores
    invoke:
      kind: SvgChart.Render
      title: Scores
      width: 480
      height: 260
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
                required: [team, year, score]
                additionalProperties: false
                properties: { team: { type: string }, year: { type: string }, score: { type: number } }
      rows: !path "inputs.rows"
      chart:
        kind: Visualization.Plot
        facet: { column: !cel "row.year" }
        scales: { y: { kind: Visualization.LinearScale, domain: { min: 0, max: 100 } } }
        marks:
          - kind: Visualization.CustomMark
            mark: !ref AcmeMarks.lollipop
            channels: { x: { value: !cel "row.team" }, y: { value: !cel "row.score" } }
            props: { radius: 6 }
    inputs:
      rows:
        - { team: Red, year: "2025", score: 61 }
        - { team: Red, year: "2026", score: 74 }
        - { team: Blue, year: "2025", score: 58 }
        - { team: Blue, year: "2026", score: 80 }
  - name: map
    invoke:
      kind: SvgChart.Render
      title: Sales by country
      width: 640
      height: 480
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
                required: [country, sales]
                additionalProperties: false
                properties: { country: { type: string }, sales: { type: number } }
      rows: !path "inputs.rows"
      chart:
        kind: Visualization.Plot
        coordinates: { kind: Visualization.GeographicCoordinates, projection: mercator }
        scales:
          color:
            kind: Visualization.ThresholdScale
            thresholds: [{ from: 0, color: "#cfe8f3", label: Low }, { from: 500, color: "#1696d2", label: High }]
        marks:
          - kind: Visualization.ShapeMark
            shapes: { kind: Visualization.GeographicShapes, data: !include-text ./countries.geojson, key: iso }
            key: !cel "row.country"
            color: !cel "row.sales"
    inputs: { rows: [{ country: PL, sales: 640 }, { country: DE, sales: 310 }] }
  - name: saveScores
    invoke: { kind: Fs.FileWrite }
    inputs: { path: !cel "variables.outputDir.joinPath('scores.svg')", createParents: true, content: !cel "steps.scores.result.svg" }
  - name: saveMap
    invoke: { kind: Fs.FileWrite }
    inputs: { path: !cel "variables.outputDir.joinPath('map.svg')", createParents: true, content: !cel "steps.map.result.svg" }
```

`countries.geojson`, shipped beside the manifest:

```json
{ "type": "FeatureCollection", "features": [
  { "type": "Feature", "properties": { "iso": "PL" }, "geometry": { "type": "Polygon", "coordinates": [[[14.1, 53.9], [23.5, 54.3], [24.1, 50.5], [22.6, 49.1], [15.0, 51.1], [14.1, 53.9]]] } },
  { "type": "Feature", "properties": { "iso": "DE" }, "geometry": { "type": "Polygon", "coordinates": [[[6.0, 51.8], [8.6, 54.9], [14.1, 53.9], [15.0, 51.1], [13.0, 47.7], [7.6, 47.6], [6.0, 51.8]]] } }
] }
```

In a dashboard application the same mark is offered to users with `marks: { lollipop: !ref AcmeMarks.lollipop }` on the catalog; a saved document then writes `mark: lollipop`.

### The other charts

A dashboard over rows any operation answers, with no store, so nothing can be saved. It draws every chart and mark the examples above leave out, in the brand's colours.

```yaml
kind: Telo.Application
metadata: { name: Journeys, version: 1.0.0 }
lang: en
imports:
  AcmeMarks: ../acme-marks
  Http: ../../modules/http-server
  SemanticLayer: ../../modules/semantic-layer
  Visualization: ../../modules/visualization
  Dashboards: ../../modules/dashboard
  DashboardUi: ../../modules/dashboard-ui
  Ui: ../../modules/ui
  UiReact: ../../modules/ui-react
targets: [!ref server]
ports: { http: { env: PORT, protocol: http, default: 8080 } }
---
kind: SemanticLayer.RowsDataset
metadata: { name: visits }
source:
  kind: Telo.Sequence
  steps: []
  outputs:
    rows:
      - { origin: Search, landing: Pricing, day: "2026-12-01", count: 420, target: 400 }
      - { origin: Search, landing: Docs, day: "2026-12-02", count: 310, target: 330 }
      - { origin: Email, landing: Pricing, day: "2026-12-02", count: 150, target: 120 }
rows: !cel "result.rows"
model:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [origin, landing, day, visits, target]
    additionalProperties: false
    properties:
      origin: { type: string, title: Origin }
      landing: { type: string, title: Landing page }
      day: { type: string, title: Day, format: date }
      visits: { type: [integer, "null"], title: Visits }
      target: { type: [integer, "null"], title: Target }
dimensions: { origin: {}, landing: { parent: origin }, day: {} }
measures:
  visits: { kind: SemanticLayer.AggregateMeasure, aggregate: sum, field: count }
  target: { kind: SemanticLayer.AggregateMeasure, aggregate: sum }
---
kind: SemanticLayer.RowsDataset
metadata: { name: prices }
source:
  kind: Telo.Sequence
  steps: []
  outputs:
    rows:
      - { day: "2026-12-01", open: 10, high: 14, low: 9, close: 12 }
      - { day: "2026-12-02", open: 12, high: 13, low: 8, close: 9 }
rows: !cel "result.rows"
model:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [day, open, high, low, close]
    additionalProperties: false
    properties:
      day: { type: string, title: Day, format: date }
      open: { type: [number, "null"], title: Open }
      high: { type: [number, "null"], title: High }
      low: { type: [number, "null"], title: Low }
      close: { type: [number, "null"], title: Close }
dimensions: { day: {} }
measures:
  open: { kind: SemanticLayer.AggregateMeasure, aggregate: sum }
  high: { kind: SemanticLayer.AggregateMeasure, aggregate: max }
  low: { kind: SemanticLayer.AggregateMeasure, aggregate: min }
  close: { kind: SemanticLayer.AggregateMeasure, aggregate: sum }
---
kind: Dashboards.Catalog
metadata: { name: catalog }
dashboards:
  - kind: Dashboards.Dashboard
    name: journeys
    title: Journeys
    cells:
      - columns: 4
        panel:
          kind: Dashboards.ChartPanel
          name: goal
          title: Visits against the goal
          query: { dataset: !ref visits, measures: [visits] }
          chart:
            kind: Visualization.Gauge
            value: !cel "row.visits"
            min: 0
            max: 1000
            thresholds: [{ from: 0, color: "#c92a2a", label: Behind }, { from: 800, color: "#2b8a3e", label: On track }]
      - columns: 4
        panel:
          kind: Dashboards.ChartPanel
          name: funnel
          title: By landing page
          query: { dataset: !ref visits, dimensions: [landing], measures: [visits], sort: [{ property: visits, direction: descending }] }
          chart: { kind: Visualization.Funnel, category: !cel "row.landing", value: !cel "row.visits" }
      - columns: 4
        panel:
          kind: Dashboards.ChartPanel
          name: treemap
          title: Share
          query: { dataset: !ref visits, dimensions: [origin, landing], measures: [visits] }
          chart: { kind: Visualization.Treemap, levels: [!cel "row.origin", !cel "row.landing"], value: !cel "row.visits" }
      - columns: 4
        panel:
          kind: Dashboards.ChartPanel
          name: sunburst
          title: Share, as rings
          query: { dataset: !ref visits, dimensions: [origin, landing], measures: [visits] }
          chart: { kind: Visualization.Sunburst, levels: [!cel "row.origin", !cel "row.landing"], value: !cel "row.visits" }
      - columns: 4
        panel:
          kind: Dashboards.ChartPanel
          name: flow
          title: From origin to page
          query: { dataset: !ref visits, dimensions: [origin, landing], measures: [visits] }
          chart: { kind: Visualization.Sankey, source: !cel "row.origin", target: !cel "row.landing", value: !cel "row.visits" }
      - columns: 4
        panel:
          kind: Dashboards.ChartPanel
          name: network
          title: Links
          query: { dataset: !ref visits, dimensions: [origin, landing], measures: [visits] }
          chart: { kind: Visualization.Network, source: !cel "row.origin", target: !cel "row.landing", value: !cel "row.visits" }
      - columns: 6
        panel:
          kind: Dashboards.ChartPanel
          name: pivot
          title: Origin by day
          query: { dataset: !ref visits, dimensions: [origin, day], measures: [visits] }
          chart: { kind: Visualization.PivotTable, rows: [{ value: !cel "row.origin" }], columns: [{ value: !cel "row.day" }], values: [{ value: !cel "row.visits" }] }
      - columns: 6
        panel:
          kind: Dashboards.ChartPanel
          name: heatmap
          title: Above and below target
          query: { dataset: !ref visits, dimensions: [origin, day], measures: [visits, target] }
          chart:
            kind: Visualization.Plot
            scales:
              x: { kind: Visualization.BandScale, padding: 0.1 }
              color: { kind: Visualization.DivergingScale, domain: { min: -100, midpoint: 0, max: 100 } }
            marks:
              - { kind: Visualization.RectangleMark, x: !cel "row.day", y: !cel "row.origin", color: !cel "row.visits != null && row.target != null ? row.visits - row.target : null" }
              - { kind: Visualization.TextMark, x: !cel "row.day", y: !cel "row.origin", text: !cel "row.visits" }
      - columns: 12
        panel:
          kind: Dashboards.ChartPanel
          name: density
          title: Visits
          query: { dataset: !ref visits, dimensions: [landing, day], measures: [visits] }
          chart:
            kind: Visualization.Plot
            scales: { color: { kind: Visualization.SequentialScale, domain: { min: 0 } } }
            marks: [{ kind: Visualization.RectangleMark, x: !cel "row.day", y: !cel "row.landing", color: !cel "row.visits" }]
      - columns: 4
        panel:
          kind: Dashboards.ChartPanel
          name: spread
          title: Spread
          query: { dataset: !ref visits, dimensions: [origin, day], measures: [visits] }
          chart:
            kind: Visualization.Plot
            scales:
              x: { kind: Visualization.LogarithmicScale, base: 10 }
              y: { kind: Visualization.PointScale }
              color: { kind: Visualization.OrdinalScale, colors: { Search: "#0b7285", Email: "#e67700" } }
            marks: [{ kind: Visualization.BoxPlotMark, x: !cel "row.visits", y: !cel "row.origin", color: !cel "row.origin" }]
      - columns: 4
        panel:
          kind: Dashboards.ChartPanel
          name: prices
          title: Price
          query: { dataset: !ref prices, dimensions: [day], measures: [open, high, low, close] }
          chart:
            kind: Visualization.Plot
            scales: { x: { kind: Visualization.TimeScale, ticks: 7 } }
            marks: [{ kind: Visualization.CandlestickMark, x: !cel "row.day", open: !cel "row.open", high: !cel "row.high", low: !cel "row.low", close: !cel "row.close" }]
      - columns: 4
        panel:
          kind: Dashboards.ChartPanel
          name: calendar
          title: Calendar
          query: { dataset: !ref visits, dimensions: [day], measures: [visits] }
          chart: { kind: Visualization.CustomChart, chart: !ref AcmeMarks.calendar, channels: { day: { value: !cel "row.day" }, value: { value: !cel "row.visits" } }, props: {} }
---
kind: UiReact.App
metadata: { name: ui }
title: Journeys
theme: !ref UiReact.defaultTheme
tokens: { kind: Ui.DesignTokens, color.chart-1: "#0b7285", color.chart-2: "#e67700" }
router:
  kind: Ui.PageRouter
  pages:
    - kind: Ui.Page
      path: /
      title: Journeys
      children:
        - { kind: DashboardUi.View, catalog: !ref catalog, basePath: /api/analytics, dashboard: journeys }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - path: /api/analytics
    mount: { kind: DashboardUi.Api, catalog: !ref catalog }
    authentication: { anonymous: allow }
  - { path: /, mount: !ref ui, authentication: { anonymous: allow } }
```

### Dashboards without a page

A one-shot job that saves a dashboard for a team, lists what there is, undoes the change and reads the numbers itself:

```yaml
kind: Telo.Application
metadata: { name: DashboardJob, version: 1.0.0 }
lang: en
imports:
  SQLite: ../../modules/sqlite
  Authz: ../../modules/authz
  SemanticLayer: ../../modules/semantic-layer
  Dashboards: ../../modules/dashboard
  DashboardSqlite: ../../modules/dashboard-sqlite
variables:
  dbFile:
    env: DB_FILE
    type: string
    x-telo-type: { name: Telo.HostPath, entry: file }
    default: job.db
targets:
  - !ref migrate
  - name: saved
    invoke: { kind: Dashboards.SaveDashboard, catalog: !ref catalog }
    inputs:
      dashboard: team
      principal: null
      document: |
        kind: Dashboards.Dashboard
        name: team
        title: Team
        cells:
          - columns: 12
            panel:
              kind: Dashboards.TextPanel
              name: welcome
              title: Welcome
              text: Add your charts here.
  - name: listed
    invoke: { kind: Dashboards.ListDashboards, catalog: !ref catalog }
    inputs: { principal: null, limit: 50 }
  - name: read
    invoke: { kind: Dashboards.GetDashboard, catalog: !ref catalog }
    inputs: { dashboard: team, principal: null }
  - name: history
    invoke: { kind: Dashboards.ListVersions, catalog: !ref catalog }
    inputs: { dashboard: team, principal: null, limit: 50 }
  - name: restored
    invoke: { kind: Dashboards.RestoreVersion, catalog: !ref catalog }
    inputs: { dashboard: team, version: 1, expectedVersion: !cel "steps.saved.result.version", principal: null }
  - name: drawn
    invoke: { kind: Dashboards.RenderDashboard, catalog: !ref catalog }
    inputs: { dashboard: team, parameters: {}, principal: null, timeZone: UTC }
  - name: numbers
    invoke: { kind: SemanticLayer.Query, dataset: !ref scores, dimensions: [team], measures: [score] }
    inputs: { principal: null, timeZone: UTC, filters: [{ dimension: team, operator: eq, value: Red }] }
  - name: removed
    invoke: { kind: Dashboards.RemoveDashboard, catalog: !ref catalog }
    inputs: { dashboard: team, expectedVersion: !cel "steps.restored.result.version", principal: null }
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.dbFile"
---
kind: DashboardSqlite.DashboardTable
metadata: { name: dashboardsTable }
---
kind: DashboardSqlite.VersionTable
metadata: { name: versionsTable }
---
kind: SQLite.Schema
metadata: { name: migrate }
connection: !ref db
tables: [!ref dashboardsTable, !ref versionsTable]
---
kind: SemanticLayer.RowsDataset
metadata: { name: scores }
source:
  kind: Telo.Sequence
  steps: []
  outputs: { rows: [{ team: Red, points: 3 }, { team: Red, points: 4 }, { team: Blue, points: 5 }] }
rows: !cel "result.rows"
model:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [team, score]
    additionalProperties: false
    properties: { team: { type: string, title: Team }, score: { type: [integer, "null"], title: Score } }
dimensions: { team: {} }
measures:
  score: { kind: SemanticLayer.AggregateMeasure, aggregate: sum, field: points }
---
kind: Dashboards.Catalog
metadata: { name: catalog }
datasets: { scores: !ref scores }
store:
  kind: DashboardSqlite.Store
  connection: !ref db
  schema: !ref migrate
  dashboards: !ref dashboardsTable
  versions: !ref versionsTable
policy: { kind: Authz.CelPolicy, rules: [{ when: !cel "true" }] }
```

### Charts that change

**Before**, a page draws series with `Ui.TimeSeriesChart`:

```yaml
kind: Telo.Library
metadata: { name: CpuUi, version: 1.0.0 }
imports: { Ui: ../../modules/ui }
exports: { resources: [cpuView] }
---
kind: Ui.View
metadata: { name: cpuView }
content:
  kind: Ui.QueryView
  query:
    kind: Ui.Query
    model:
      kind: Telo.JsonSchema
      schema:
        type: object
        required: [series]
        additionalProperties: false
        properties:
          series:
            type: array
            items:
              type: object
              required: [labels, points]
              additionalProperties: false
              properties:
                labels: { type: object, required: [host], properties: { host: { type: string } } }
                points:
                  type: array
                  items:
                    type: object
                    required: [time, value]
                    properties: { time: { type: string, format: date-time }, value: { type: number } }
    query: { from: { type: string, format: date-time }, to: { type: string, format: date-time } }
    url: { path: /api/cpu, queryParams: { from: !cel "query.from", to: !cel "query.to" } }
  content:
    - kind: Ui.TimeSeriesChart
      series: !cel "data.series"
      label: !cel "series.labels.host"
      mode: area
      stacked: true
      format: percent
      zoom: { from: from, to: to }
```

**After**, the view's chart is a plot, and the rest of the file is as it was:

```yaml
kind: Telo.Library
metadata: { name: CpuUi, version: 1.0.0 }
imports: { Ui: ../../modules/ui, Visualization: ../../modules/visualization }
exports: { resources: [cpuView] }
---
kind: Ui.View
metadata: { name: cpuView }
content:
  kind: Ui.QueryView
  query:
    kind: Ui.Query
    model:
      kind: Telo.JsonSchema
      schema:
        type: object
        required: [series]
        additionalProperties: false
        properties:
          series:
            type: array
            items:
              type: object
              required: [labels, points]
              additionalProperties: false
              properties:
                labels: { type: object, required: [host], properties: { host: { type: string } } }
                points:
                  type: array
                  items:
                    type: object
                    required: [time, value]
                    properties: { time: { type: string, format: date-time }, value: { type: number } }
    query: { from: { type: string, format: date-time }, to: { type: string, format: date-time } }
    url: { path: /api/cpu, queryParams: { from: !cel "query.from", to: !cel "query.to" } }
  content:
    - kind: Ui.Chart
      model:
        kind: Telo.JsonSchema
        schema:
          type: object
          required: [host, time, value]
          additionalProperties: false
          properties: { host: { type: string }, time: { type: string, format: date-time }, value: { type: number } }
      rows: !cel "flatten(data.series.map(s, s.points.map(p, {'host': s.labels.host, 'time': p.time, 'value': p.value})))"
      chart:
        kind: Visualization.Plot
        scales: { y: { kind: Visualization.LinearScale, format: { unit: percent } } }
        marks:
          - { kind: Visualization.AreaMark, x: !cel "row.time", y: !cel "row.value", color: !cel "row.host" }
        selections:
          - { kind: Visualization.IntervalSelection, channel: x, from: from, to: to }
      # New here: each host's latest point, drawn over the areas.
      overlays:
        - model:
            kind: Telo.JsonSchema
            schema:
              type: object
              required: [time, value]
              additionalProperties: false
              properties: { time: { type: string, format: date-time }, value: { type: number } }
          rows: !cel "data.series.filter(s, size(s.points) > 0).map(s, {'time': s.points[size(s.points) - 1].time, 'value': s.points[size(s.points) - 1].value})"
          marks: [{ kind: Visualization.PointMark, x: !cel "row.time", y: !cel "row.value" }]
```

**Before**, a donut as SVG:

```yaml
kind: Telo.Library
metadata: { name: RegionReport, version: 1.0.0 }
imports: { SvgChart: ../../modules/svg-chart }
exports: { resources: [revenueByRegion] }
---
kind: SvgChart.Donut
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
          properties: { region: { type: string }, revenue: { type: number } }
rows: !cel "inputs.rows"
category: !cel "row.region"
value: !cel "row.revenue"
title: Revenue by region
innerRadius: 0.62
width: 480
height: 260
```

**After:**

```yaml
kind: Telo.Library
metadata: { name: RegionReport, version: 1.0.0 }
imports: { SvgChart: ../../modules/svg-chart, Visualization: ../../modules/visualization }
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
          properties: { region: { type: string }, revenue: { type: number } }
rows: !path "inputs.rows"
title: Revenue by region
width: 480
height: 260
chart:
  kind: Visualization.Plot
  coordinates: { kind: Visualization.PolarCoordinates, innerRadius: 0.62 }
  marks: [{ kind: Visualization.SectorMark, angle: !cel "row.revenue", color: !cel "row.region" }]
```

### Refused before the app runs

The sales application with one mistake at a time. A rule's own code is in `data.rule`. The diagnostic is `RESOURCE_RULE_VIOLATED`, or `REFERRER_RULE_VIOLATED` where the rule stands on a control or a measure and is judged against the dashboard or dataset holding it.

| Written | Refused as |
| --- | --- |
| `measures: [revenu]` in the panel `revenue` | `VALUE_UNKNOWN`, no rule |
| `dimension: regoin` in the dashboard's `filters` | `SEMANTIC_LAYER_FIELD_UNKNOWN` |
| `grains: { region: month }` in `revenueByMonth` | `SEMANTIC_LAYER_GRAIN_INVALID` |
| `dimension: region` in the comparison of `revenue` | `SEMANTIC_LAYER_COMPARISON_INVALID` |
| `connection: !ref archive` in `sales`, its schema on `db` | `SEMANTIC_LAYER_SCHEMA_CONNECTION_MISMATCH` |
| `connection: !ref archive` in the catalog's store | `DASHBOARD_SCHEMA_CONNECTION_MISMATCH` |
| `field: amout` in `revenue` | `SEMANTIC_LAYER_MEASURE_UNKNOWN_COLUMN` |
| `field: regoin` in the dimension `region` | `SEMANTIC_LAYER_DIMENSION_UNKNOWN_COLUMN` |
| `field: !sql "count * 2"` in `visits` of the Journeys application | `SEMANTIC_LAYER_MEASURE_FIELD_INVALID` |
| `timeDimension: region` in `sales` | `SEMANTIC_LAYER_TIME_DIMENSION_INVALID` |
| `measure: averageOrder` in `revenueToDate` | `SEMANTIC_LAYER_MEASURE_BASIS_INVALID` |
| `range: 5m` in a measure over metrics | `SEMANTIC_LAYER_MEASURE_RANGE_INVALID` |
| `expr: { metric: !ref queueDepth }` in `depth` | `SEMANTIC_LAYER_MEASURE_NOT_AGGREGATED` |
| `quue: {}` as a dimension the model has | `SEMANTIC_LAYER_DIMENSION_UNKNOWN_LABEL` |
| a cumulative measure over `depth` | `SEMANTIC_LAYER_MEASURE_BASIS_INVALID` |
| `limits: { measures: 1 }` in `sales` and two measures in one panel | `SEMANTIC_LAYER_LIMIT_EXCEEDED` |
| `revenue: { type: number }` in the model of `sales` | `SEMANTIC_LAYER_MEASURE_NOT_NULLABLE` |
| an overlay of `revenueByMonth` moved to `latestOrders`, a `Table` | `VISUALIZATION_SCALE_MISMATCH` |
| the map's `coordinates` left out | `VISUALIZATION_COORDINATES_MISMATCH` |
| a `ShapeMark` in an overlay of `revenueByMonth` | `VISUALIZATION_COORDINATES_MISMATCH` |
| `parameter: regoin` in the point selection | `DASHBOARD_PARAMETER_UNKNOWN` |
| a dashboard's `title` as `{ text, values }` | `SCHEMA_VIOLATION` |
| a dashboard's `title: "Sales, {$region}"` | `MESSAGE_PLACEHOLDER_UNBOUND` |
| `scales: { color: { kind: Visualization.LinearScale } }` | `REFERENCE_KIND_MISMATCH` |
| two controls with `parameter: region` | `DASHBOARD_PARAMETER_CONTROL_DUPLICATE` |
| a `SectionPanel` without a `title` | `SCHEMA_VIOLATION` |
| `parameter: regoin` in the dashboard's `filters` | `VALUE_UNKNOWN`, no rule |
| `parameter: from` in the choice control over `region` | `DASHBOARD_PARAMETER_TYPE_MISMATCH` |
| `weekStart: sunday` on the dashboard, its presets left at Monday | `DASHBOARD_WEEK_START_MISMATCH` |
| two panels side by side named `revenue` | `DASHBOARD_PANEL_NAME_DUPLICATE` |
| two dashboards named `sales-overview` | `DASHBOARD_NAME_DUPLICATE` |
| `dashboard: journey` in the view of the Journeys application | `DASHBOARD_UNKNOWN` |
| `timeZone: UTC` in a panel's `query` | `SCHEMA_VIOLATION`, no rule |
| `y: !cel "row.revenu"` in a mark | `CEL_UNKNOWN_FIELD`, no rule |
| `countries.geojson` holding a feature with no `iso` | `ERR_VISUALIZATION_SHAPES_INVALID`, when the app starts |

```shell
$ telo check ./sales/telo.yaml
telo.yaml:145:24  error  `revenu` is not a measure of `sales`. It has orders, revenue, averageOrder and revenueToDate.  VALUE_UNKNOWN
```

A manifest still naming a removed kind:

```shell
$ telo check ./region-report/telo.yaml
telo.yaml:6:7  error  No Telo.Definition found for kind "SvgChart.Donut".  UNDEFINED_KIND
```

### Refused while it runs

A point selection writing a number into the string parameter `region` leaves the address alone and shows on its panel: "This chart selects a number, and `region` takes text." (`ERR_UI_CHART_SELECTION_INVALID`). A logarithmic scale over a revenue of 0 shows in place of the chart: "The value 0 of `y` has no place on a logarithmic scale." (`ERR_VISUALIZATION_SCALE_MISMATCH`).

### On the wire

A panel's rows, for the year chosen by name:

```http
GET /api/analytics/dashboards/sales-overview/panels/revenue/rows?parameters.from=thisYear&parameters.to=thisYear HTTP/1.1
Accept: application/json
Cookie: telo-time-zone=Europe/Warsaw

HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: no-store

{"timeZone":"Europe/Warsaw","parameters":{},"rows":[{"revenue":812400.5}],"previous":[{"revenue":640100}],"overlays":[]}
```

Saving over version 3, first with a mistake, then after someone else saved version 4:

```http
PUT /api/analytics/dashboards/north HTTP/1.1
If-Match: "3"
Content-Type: application/json

{"document":"kind: Dashboards.Dashboard\nname: north\ntitle: North\ncells:\n  - columns: 12\n    panel:\n      kind: Dashboards.ChartPanel\n      name: orders\n      title: Orders\n      query: { dataset: sales, measures: [order] }\n      chart: { kind: Visualization.Stat, value: !cel \"row.order\" }\n"}

HTTP/1.1 422 Unprocessable Content
Content-Type: application/problem+json

{"type":"about:blank","title":"Unprocessable Content","status":422,"code":"ERR_DASHBOARD_INVALID","detail":"The dashboard north is not valid.","data":{"issues":[{"pointer":"/cells/0/panel/query/measures/0","code":"VALUE_UNKNOWN","message":"\"order\" is not one of orders, revenue, averageOrder, revenueToDate."}]}}
```

```http
PUT /api/analytics/dashboards/north HTTP/1.1
If-Match: "3"
Content-Type: application/json

{"document":"kind: Dashboards.Dashboard\nname: north\ntitle: North\ncells:\n  - columns: 12\n    panel:\n      kind: Dashboards.ChartPanel\n      name: orders\n      title: Orders\n      query: { dataset: sales, measures: [orders] }\n      chart: { kind: Visualization.Stat, value: !cel \"row.orders\" }\n"}

HTTP/1.1 412 Precondition Failed
Content-Type: application/problem+json

{"type":"about:blank","title":"Precondition Failed","status":412,"code":"ERR_DASHBOARD_VERSION_CONFLICT","detail":"The dashboard north is at version 4, not 3.","data":{"dashboard":"north","expected":3,"current":4}}
```

Bob, who may look but not edit, deleting it in the operations application:

```http
DELETE /api/analytics/dashboards/north HTTP/1.1
Authorization: Basic Ym9iOnMzY3JldA==
If-Match: "4"

HTTP/1.1 403 Forbidden
Content-Type: application/problem+json

{"type":"about:blank","title":"Forbidden","status":403,"code":"ERR_DASHBOARD_FORBIDDEN","detail":"You may not edit the dashboard north."}
```

What the page holds for the view, and what the browser reads from it, the dashboard as nodes:

```json
{"type":"fragment","url":{"path":{"value":"/api/analytics/dashboards/north/view"},"pathParams":{},"queryParams":{}},"fill":false}
```

```http
GET /api/analytics/dashboards/north/view HTTP/1.1
Accept: application/json

HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: no-store
ETag: "4"

{"children":[{"type":"text","fill":false,"text":{"text":"North","context":null,"lang":"en","computed":false},"style":"heading"},{"type":"grid","fill":false,"cells":[{"columns":12,"compactColumns":12,"content":{"type":"stack","fill":false,"press":null,"children":[{"type":"query","fill":false,"query":{"id":"Sales/catalog/north/orders","form":null,"schema":{"type":"object","required":["timeZone","parameters","rows","overlays"],"properties":{"timeZone":{"type":"string"},"parameters":{"type":"object","properties":{}},"rows":{"type":"array"},"overlays":{"type":"array"}}},"method":"GET","url":{"path":{"value":"/api/analytics/dashboards/north/panels/orders/rows"},"pathParams":{},"queryParams":{"version":{"value":"4"}}},"input":null,"query":{},"reloadOn":[]},"content":[{"type":"chart","fill":false,"title":{"text":"Orders","context":null,"lang":"en","computed":false},"chart":{"kind":"Visualization.Stat","value":{"expression":"row.orders","chain":{"root":"row","path":["orders"]}}},"row":{"type":"object","required":["orders"],"additionalProperties":false,"properties":{"orders":{"type":"integer","title":"Orders"}}},"rows":{"expression":"data.rows","chain":{"root":"data","path":["rows"]}},"overlays":[],"timeZone":{"expression":"data.timeZone","chain":{"root":"data","path":["timeZone"]}},"weekStart":"monday"}],"loading":[{"type":"text","fill":false,"text":{"text":"Orders","context":null,"lang":"en","computed":false},"style":"subheading"},{"type":"text","fill":false,"text":{"set":"Ui.Translations","key":"loading"},"style":"muted"}],"failure":[{"type":"text","fill":false,"text":{"text":"Orders","context":null,"lang":"en","computed":false},"style":"subheading","visible":{"expression":"data == null"}},{"type":"stack","fill":false,"press":null,"style":"danger","children":[{"type":"value","fill":false,"value":{"expression":"error.code","chain":{"root":"error","path":["code"]}},"present":{"type":"string"},"labels":[],"style":"strong"},{"type":"value","fill":false,"value":{"expression":"error.message","chain":{"root":"error","path":["message"]}},"present":{"type":"string"},"labels":[]}]}]}]}}]}]}
```

The chart nodes of three panels of the sales dashboard, `revenue` with its compared period, `revenueByRegion` with a point selection and `revenueByMonth` with its overlays, the member `latestOrders` gains from its `to`, and the rows `revenueByMonth` reads:

```json
{"type":"chart","fill":false,"chart":{"kind":"Visualization.Stat","value":{"expression":"row.revenue","chain":{"root":"row","path":["revenue"]}},"comparedTo":{"expression":"previous != null ? previous.revenue : null"},"thresholds":[{"from":0,"color":"#c92a2a","label":{"text":"Behind","context":null,"lang":"en","computed":false}},{"from":750000,"color":"#2b8a3e","label":{"text":"On track","context":null,"lang":"en","computed":false}}]},"row":{"type":"object","required":["revenue"],"additionalProperties":false,"properties":{"revenue":{"type":["number","null"],"title":"Revenue"}}},"formats":{"revenue":{"unit":"EUR","decimals":0}},"rows":{"expression":"data.rows","chain":{"root":"data","path":["rows"]}},"previous":{"expression":"data.previous","chain":{"root":"data","path":["previous"]}},"overlays":[],"timeZone":{"expression":"data.timeZone","chain":{"root":"data","path":["timeZone"]}},"weekStart":"monday"}
```

```json
{"type":"chart","fill":false,"chart":{"kind":"Visualization.Plot","marks":[{"kind":"Visualization.BarMark","x":{"expression":"row.revenue","chain":{"root":"row","path":["revenue"]}},"y":{"expression":"row.region","chain":{"root":"row","path":["region"]}}}],"selections":[{"kind":"Visualization.PointSelection","value":{"expression":"row.region","chain":{"root":"row","path":["region"]}},"parameter":"region"}]},"parameters":{"region":{"type":"string"}},"row":{"type":"object","required":["region","revenue"],"additionalProperties":false,"properties":{"region":{"type":"string","title":"Region"},"revenue":{"type":["number","null"],"title":"Revenue"}}},"formats":{"revenue":{"unit":"EUR","decimals":0}},"rows":{"expression":"data.rows","chain":{"root":"data","path":["rows"]}},"overlays":[],"timeZone":{"expression":"data.timeZone","chain":{"root":"data","path":["timeZone"]}},"weekStart":"monday"}
```

```json
{"type":"chart","fill":false,"chart":{"kind":"Visualization.Plot","marks":[{"kind":"Visualization.BarMark","x":{"expression":"row.orderedAt","chain":{"root":"row","path":["orderedAt"]}},"y":{"expression":"row.revenue","chain":{"root":"row","path":["revenue"]}},"color":{"expression":"row.region","chain":{"root":"row","path":["region"]}}},{"kind":"Visualization.RuleMark","y":{"value":100000},"label":{"text":"Target","context":null,"lang":"en","computed":false}}],"selections":[{"kind":"Visualization.IntervalSelection","channel":"x","from":"from","to":"to"}]},"row":{"type":"object","required":["orderedAt","region","revenue"],"additionalProperties":false,"properties":{"orderedAt":{"type":"string","title":"Ordered","format":"date-time"},"region":{"type":"string","title":"Region"},"revenue":{"type":["number","null"],"title":"Revenue"}}},"formats":{"revenue":{"unit":"EUR","decimals":0}},"domains":{"expression":"data.domains","chain":{"root":"data","path":["domains"]}},"rows":{"expression":"data.rows","chain":{"root":"data","path":["rows"]}},"overlays":[{"row":{"type":"object","required":["name","startsAt"],"additionalProperties":false,"properties":{"name":{"type":"string","title":"Campaign"},"startsAt":{"type":"string","title":"Starts","format":"date-time"}}},"rows":{"expression":"data.overlays[0].rows"},"marks":[{"kind":"Visualization.RuleMark","x":{"expression":"row.startsAt","chain":{"root":"row","path":["startsAt"]}},"label":{"text":{"text":"{$name}","context":null,"lang":"en","computed":false},"values":{"name":{"expression":"row.name","chain":{"root":"row","path":["name"]}}}}}]},{"row":{"type":"object","required":["orderedAt","revenue"],"additionalProperties":false,"properties":{"orderedAt":{"type":"string","title":"Ordered","format":"date-time"},"revenue":{"type":["number","null"],"title":"Revenue"}}},"formats":{"revenue":{"unit":"EUR","decimals":0}},"rows":{"expression":"data.overlays[1].rows"},"previous":{"expression":"data.overlays[1].previous"},"marks":[{"kind":"Visualization.LineMark","x":{"expression":"row.orderedAt","chain":{"root":"row","path":["orderedAt"]}},"y":{"expression":"previous != null ? previous.revenue : null"}}]}],"timeZone":{"expression":"data.timeZone","chain":{"root":"data","path":["timeZone"]}},"weekStart":"monday","parameters":{"from":{"type":"string","format":"date-time"},"to":{"type":"string","format":"date-time"}}}
```

```json
{"to":{"type":"navigate","href":{"path":{"value":"/orders/{orderId}"},"pathParams":{"orderId":{"expression":"row.orderId","chain":{"root":"row","path":["orderId"]}}},"queryParams":{}}}}
```

```http
GET /api/analytics/dashboards/sales-overview/panels/revenueByMonth/rows?parameters.from=2026-01-01T00%3A00%3A00Z&parameters.to=2026-02-01T00%3A00%3A00Z HTTP/1.1
Cookie: telo-time-zone=UTC

HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: no-store

{"timeZone":"UTC","parameters":{},"domains":{"orderedAt":{"min":"2026-01-01T00:00:00Z","max":"2026-02-01T00:00:00Z"}},"rows":[{"orderedAt":"2026-01-01T00:00:00Z","region":"North","revenue":81200},{"orderedAt":"2026-01-01T00:00:00Z","region":"South","revenue":40310.5}],"overlays":[{"rows":[{"name":"Winter sale","startsAt":"2026-01-12T08:00:00Z"}]},{"rows":[{"orderedAt":"2026-01-01T00:00:00Z","revenue":121510.5}],"previous":[{"orderedAt":"2025-01-01T00:00:00Z","revenue":98020}]}]}
```

A choice control's values, a dashboard's history, and a version brought back:

```http
GET /api/analytics/dashboards/sales-overview/controls/region/choices?search=no&limit=20 HTTP/1.1

HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: no-store

{"choices":[{"value":"North"},{"value":"Northwest"}],"next":null}
```

```http
GET /api/analytics/dashboards/north/versions?limit=2 HTTP/1.1

HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: no-store

{"versions":[{"version":4,"savedAt":"2026-12-24T09:12:00Z","actor":{"kind":"user","issuer":null,"id":"ada"}},{"version":3,"savedAt":"2026-12-23T16:40:00Z","actor":{"kind":"user","issuer":null,"id":"ada"}}],"next":"Mw"}
```

```http
POST /api/analytics/dashboards/north/versions/3/restore HTTP/1.1
If-Match: "4"

HTTP/1.1 200 OK
Content-Type: application/json
ETag: "5"

{"dashboard":"north","version":5,"changed":true}
```

The editor's palette, its kinds and their schemas abridged, and its live preview:

```http
GET /api/analytics/kinds HTTP/1.1

HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: no-store

{"kinds":[{"kind":"Visualization.RuleMark","title":"Rule mark","extends":["Visualization.Mark"],"description":"A straight line at a value.","schema":{"type":"object","properties":{"x":{"title":"X"},"y":{"title":"Y"},"label":{"title":"Label"}}}}],"datasets":[{"key":"campaigns","dimensions":[{"name":"name","title":"Campaign","type":"text"},{"name":"startsAt","title":"Starts","type":"instant"}],"measures":[]},{"key":"sales","dimensions":[{"name":"orderId","title":"Order","type":"integer"},{"name":"orderedAt","title":"Ordered","type":"instant"},{"name":"region","title":"Region","type":"text"}],"measures":[{"name":"orders","title":"Orders"},{"name":"revenue","title":"Revenue"},{"name":"averageOrder","title":"Average order"},{"name":"revenueToDate","title":"Revenue to date"}]}],"composites":[],"marks":[],"charts":[],"shapes":[]}
```

```http
POST /api/analytics/preview HTTP/1.1
Content-Type: application/json

{"document":"kind: Dashboards.Dashboard\nname: draft\ntitle: Draft\ncells:\n  - columns: 12\n    panel:\n      kind: Dashboards.ChartPanel\n      name: orders\n      title: Orders\n      query: { dataset: sales, measures: [orders] }\n      chart: { kind: Visualization.Stat, value: !cel \"row.orders\" }\n","parameters":{}}

HTTP/1.1 200 OK
Content-Type: application/json

{"children":[{"type":"text","fill":false,"text":{"text":"Draft","context":null,"lang":"en","computed":false},"style":"heading"},{"type":"grid","fill":false,"cells":[{"columns":12,"compactColumns":12,"content":{"type":"stack","fill":false,"press":null,"children":[{"type":"chart","fill":false,"title":{"text":"Orders","context":null,"lang":"en","computed":false},"chart":{"kind":"Visualization.Stat","value":{"expression":"row.orders","chain":{"root":"row","path":["orders"]}}},"row":{"type":"object","required":["orders"],"additionalProperties":false,"properties":{"orders":{"type":"integer","title":"Orders"}}},"rows":{"value":[{"orders":5132}]},"overlays":[],"timeZone":{"value":"UTC"},"weekStart":"monday"}]}}]}]}
```

A question too large, one too slow, and a dashboard that is not there:

```http
GET /api/analytics/dashboards/sales-overview/panels/revenueByMonth/rows HTTP/1.1

HTTP/1.1 413 Content Too Large
Content-Type: application/problem+json

{"type":"about:blank","title":"Content Too Large","status":413,"code":"ERR_SEMANTIC_LAYER_LIMIT_EXCEEDED","detail":"The dataset sales reads or answers at most 5000 rows for one question, and this one needs more.","data":{"limit":"rows","maximum":5000}}
```

```http
GET /api/analytics/dashboards/sales-overview/panels/allTimeRevenue/rows HTTP/1.1

HTTP/1.1 504 Gateway Timeout
Content-Type: application/problem+json

{"type":"about:blank","title":"Gateway Timeout","status":504,"code":"ERR_SEMANTIC_LAYER_TIMEOUT","detail":"The dataset sales did not answer within its limit of 10 s."}
```

```http
GET /api/analytics/dashboards/west HTTP/1.1

HTTP/1.1 404 Not Found
Content-Type: application/problem+json

{"type":"about:blank","title":"Not Found","status":404,"code":"ERR_DASHBOARD_NOT_FOUND","detail":"There is no dashboard west."}
```

Creating a dashboard, a second one of that name, saving it again unchanged, reading it and an old version of it, listing and removing:

```http
POST /api/analytics/dashboards HTTP/1.1
Content-Type: application/json

{"document":"kind: Dashboards.Dashboard\nname: south\ntitle: South\ncells:\n  - columns: 12\n    panel: { kind: Dashboards.TextPanel, name: note, title: Note, text: Soon. }\n"}

HTTP/1.1 201 Created
Content-Type: application/json
Location: /api/analytics/dashboards/south
ETag: "1"

{"dashboard":"south","version":1,"changed":true}
```

```http
POST /api/analytics/dashboards HTTP/1.1
Content-Type: application/json

{"document":"kind: Dashboards.Dashboard\nname: south\ntitle: Another south\ncells:\n  - columns: 12\n    panel: { kind: Dashboards.TextPanel, name: note, title: Note, text: Mine. }\n"}

HTTP/1.1 409 Conflict
Content-Type: application/problem+json

{"type":"about:blank","title":"Conflict","status":409,"code":"ERR_DASHBOARD_VERSION_CONFLICT","detail":"There is a dashboard south already.","data":{"dashboard":"south","expected":null,"current":1}}
```

```http
PUT /api/analytics/dashboards/south HTTP/1.1
If-Match: "1"
Content-Type: application/json

{"document":"kind: Dashboards.Dashboard\nname: south\ntitle: South\ncells:\n  - columns: 12\n    panel: { kind: Dashboards.TextPanel, name: note, title: Note, text: Soon. }\n"}

HTTP/1.1 200 OK
Content-Type: application/json
ETag: "1"

{"dashboard":"south","version":1,"changed":false}
```

```http
GET /api/analytics/dashboards/south HTTP/1.1

HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: no-store
ETag: "1"

{"dashboard":"south","version":1,"declared":false,"owner":null,"tags":[],"document":"kind: Dashboards.Dashboard\nname: south\ntitle: South\ncells:\n  - columns: 12\n    panel: { kind: Dashboards.TextPanel, name: note, title: Note, text: Soon. }\n","issues":[],"permissions":{"edit":true,"create":true}}
```

```http
GET /api/analytics/dashboards/south/versions/1 HTTP/1.1

HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: no-store

{"dashboard":"south","version":1,"savedAt":"2026-12-25T08:00:00Z","actor":null,"document":"kind: Dashboards.Dashboard\nname: south\ntitle: South\ncells:\n  - columns: 12\n    panel: { kind: Dashboards.TextPanel, name: note, title: Note, text: Soon. }\n"}
```

```http
GET /api/analytics/dashboards?limit=20 HTTP/1.1

HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: no-store

{"dashboards":[{"dashboard":"sales-overview","title":"Sales overview","version":null,"declared":true,"owner":null,"tags":[]},{"dashboard":"south","title":"South","version":1,"declared":false,"owner":null,"tags":[]}],"next":null,"permissions":{"create":true}}
```

```http
DELETE /api/analytics/dashboards/south HTTP/1.1
If-Match: "1"

HTTP/1.1 204 No Content
```

Saving over a declared dashboard:

```http
PUT /api/analytics/dashboards/sales-overview HTTP/1.1
Content-Type: application/json

{"document":"kind: Dashboards.Dashboard\nname: sales-overview\ntitle: Mine\ncells:\n  - columns: 12\n    panel: { kind: Dashboards.TextPanel, name: note, title: Note, text: Mine. }\n"}

HTTP/1.1 403 Forbidden
Content-Type: application/problem+json

{"type":"about:blank","title":"Forbidden","status":403,"code":"ERR_DASHBOARD_READ_ONLY","detail":"The dashboard sales-overview is declared by the application. Copy it to change it."}
```

A repeated panel in the operations application, narrowed to the queues whose name holds `ord`, the rows of its one repetition once the threshold is moved to 30, and what its section's title reads:

```http
GET /api/analytics/dashboards/operations/panels/perQueue.eachQueue/view?parameters.queue=ord HTTP/1.1
Authorization: Basic Ym9iOnMzY3JldA==

HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: no-store

{"children":[{"type":"grid","fill":false,"cells":[{"columns":6,"compactColumns":12,"content":{"type":"stack","fill":false,"press":null,"children":[{"type":"query","fill":false,"query":{"id":"Operations/catalog/operations/depth","form":null,"schema":{"type":"object","required":["timeZone","parameters","domains","rows","overlays"],"properties":{"timeZone":{"type":"string"},"parameters":{"type":"object","required":["threshold"],"properties":{"threshold":{"type":["integer","null"]}}},"domains":{"type":"object"},"rows":{"type":"array"},"overlays":{"type":"array"}}},"method":"GET","url":{"path":{"value":"/api/analytics/dashboards/operations/panels/perQueue.eachQueue.depth/rows"},"pathParams":{},"queryParams":{"parameters.queue":{"expression":"query.queue","chain":{"root":"query","path":["queue"]}},"parameters.threshold":{"expression":"query.threshold","chain":{"root":"query","path":["threshold"]}},"repeat":{"value":"{\"perQueue.eachQueue\":\"orders\"}"}}},"input":null,"query":{"queue":{"type":"string"},"threshold":{"type":"string"}},"reloadOn":[],"reloadEvery":30000},"content":[{"type":"chart","fill":false,"title":{"text":"orders","context":null,"lang":"und","computed":false},"chart":{"kind":"Visualization.Plot","marks":[{"kind":"Visualization.AreaMark","x":{"expression":"row.time","chain":{"root":"row","path":["time"]}},"y":{"expression":"row.depth","chain":{"root":"row","path":["depth"]}}},{"kind":"Visualization.RuleMark","y":{"expression":"data.parameters.threshold","chain":{"root":"data","path":["parameters","threshold"]}},"label":{"text":"Alert","context":null,"lang":"en","computed":false}}]},"row":{"type":"object","required":["time","depth"],"additionalProperties":false,"properties":{"time":{"type":"string","title":"Time","format":"date-time"},"depth":{"type":["number","null"],"title":"Waiting"}}},"domains":{"expression":"data.domains","chain":{"root":"data","path":["domains"]}},"rows":{"expression":"data.rows","chain":{"root":"data","path":["rows"]}},"overlays":[],"timeZone":{"expression":"data.timeZone","chain":{"root":"data","path":["timeZone"]}},"weekStart":"monday"}],"loading":[{"type":"text","fill":false,"text":{"text":"orders","context":null,"lang":"und","computed":false},"style":"subheading"},{"type":"text","fill":false,"text":{"set":"Ui.Translations","key":"loading"},"style":"muted"}],"failure":[{"type":"text","fill":false,"text":{"text":"orders","context":null,"lang":"und","computed":false},"style":"subheading","visible":{"expression":"data == null"}},{"type":"stack","fill":false,"press":null,"style":"danger","children":[{"type":"value","fill":false,"value":{"expression":"error.code","chain":{"root":"error","path":["code"]}},"present":{"type":"string"},"labels":[],"style":"strong"},{"type":"value","fill":false,"value":{"expression":"error.message","chain":{"root":"error","path":["message"]}},"present":{"type":"string"},"labels":[]}]}]}]}}]}]}
```

```http
GET /api/analytics/dashboards/operations/panels/perQueue.eachQueue.depth/rows?parameters.queue=ord&parameters.threshold=30&repeat=%7B%22perQueue.eachQueue%22%3A%22orders%22%7D HTTP/1.1
Authorization: Basic Ym9iOnMzY3JldA==

HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: no-store

{"timeZone":"Europe/Warsaw","parameters":{"threshold":30},"domains":{"time":{"min":null,"max":null}},"rows":[{"time":"2026-12-25T07:00:00Z","depth":12},{"time":"2026-12-25T07:01:00Z","depth":14}],"overlays":[]}
```

```http
GET /api/analytics/dashboards/operations/parameters?parameters.queue=ord HTTP/1.1
Authorization: Basic Ym9iOnMzY3JldA==

HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: no-store

{"parameters":{"queue":"ord"}}
```

A read of a repeated panel naming a repeat that is not there, and not the one that is:

```http
GET /api/analytics/dashboards/operations/panels/perQueue.eachQueue.depth/rows?repeat=%7B%22eachTeam%22%3A%22orders%22%7D HTTP/1.1
Authorization: Basic Ym9iOnMzY3JldA==

HTTP/1.1 400 Bad Request
Content-Type: application/problem+json

{"type":"about:blank","title":"Bad Request","status":400,"detail":"The request is not valid.","code":"ERR_INPUT_INVALID","data":{"issues":[{"pointer":"/query/repeat/perQueue.eachQueue","keyword":"required","params":{"missingProperty":"perQueue.eachQueue"}},{"pointer":"/query/repeat/eachTeam","keyword":"additionalProperties","params":{"additionalProperty":"eachTeam"}}]}}
```

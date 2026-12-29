# Reading a dashboard from a controller

Whatever draws or serves dashboards reads them through the catalog it holds, never through the store: `open` of `DashboardCatalog`, exported by `@telorun/dashboard` with its guard `isDashboardCatalog`.

```ts
import { isDashboardCatalog, type DashboardCatalog } from "@telorun/dashboard";

const catalog: DashboardCatalog = ctx.resolveRef(resource.catalog, isDashboardCatalog, () => "'catalog'", "Dashboards.Catalog");
const opened = await catalog.open({ dashboard: "north", version: 3, principal }, invokeCtx);
try {
  const reading = opened.read({ parameters: { from: "thisYear", to: "thisYear" }, timeZone: "Europe/Warsaw" });
  const { rows } = await reading.rows("perQueue.eachQueue.depth", { "perQueue.eachQueue": "billing" }, invokeCtx);
} finally {
  await opened.release();
}
```

`open` asks `dashboards.view` of the dashboard as it stands now, whatever `version` is read, and raises the module's own codes: `ERR_DASHBOARD_NOT_FOUND`, `ERR_DASHBOARD_FORBIDDEN`, `ERR_DASHBOARD_INVALID` for one of which nothing can be drawn, a declared one with a [default it cannot start with](what-is-refused.md) among them, `ERR_DASHBOARD_LIMIT_EXCEEDED` for a saved one [larger than a dashboard may be](saving-dashboards.md#how-large-one-may-be), `ERR_DASHBOARD_STORE_UNAVAILABLE`, `ERR_DASHBOARD_POLICY_UNAVAILABLE`.

The catalog itself has an `id`, `<module>/<resource>`, one for every replica, and `assets()`: the files that the composites, marks, charts and shapes it lists and those its declared dashboards use are drawn with, for a page to publish. `documentName(text, ctx)` is the `name` a document gives its dashboard, or `undefined`; a text that is no document is `ERR_DASHBOARD_INVALID`, with what is wrong with it.

## An open dashboard

| Member | |
| --- | --- |
| `name`, `version`, `declared`, `owner`, `tags` | `version` is null for a declared dashboard and a draft; `owner` and `tags` are the current ones |
| `declaration` | the dashboard whole, every panel, chart and control in its place |
| `parameterSchemas` | the declared parameters, each as its JSON Schema |
| `failing` | the panels that no longer fit, `{ pointer, issues, code, message }`, the last two saying it as a failure of the panel; an empty `TextPanel` of its name stands in for each. Where the caller may not use what a panel names, that is all it says |
| `outline` | its panels, and the parameters each read depends on |
| `read({ parameters, timeZone })` | the reads of one request |
| `held(pointer, invokeCtx)` | what a slot names, live: a dataset, a composite, a mark, a chart, shapes |
| `pageChart(place, invokeCtx)`, `pageElement(place, invokeCtx)` | what a page draws a panel of `outline.panels` with, [below](#drawing-it-on-a-page) |
| `release()` | ends the use; call it once done |

A declared and a saved dashboard have one form. Each part is of the kind this module or `visualization` gives it, whatever kind of a library's own it was written as. A text is a record, `to` is what `Ui.Navigate` or `Ui.OpenPage` answers, `presets` what `Ui.DateRangePresets` does, and an expression a page evaluates, such as `row.orders` or a title over `parameters`, is `{ expression, … }`. A query's own expressions are still compiled; `read` evaluates them.

`held` asks `dashboards.use` of the caller for a saved dashboard's key, each time, so a viewer without access to a dataset is refused although the author had it. A declared dashboard's own references are the application's and ask nothing.

## Reads

`read` resolves the parameters, and is the only place that does: [what a parameter holds](writing-a-dashboard.md#what-a-parameter-holds). Every read of its answer is over the same values, in the same `timeZone` and `weekStart`. An unknown parameter is `ERR_INPUT_INVALID` at `/parameters/<name>`.

| Read | Answers |
| --- | --- |
| `parameters` | every parameter's value, an integer as a `bigint`, null for a cleared one |
| `rows(path, repeat)` | the rows of a chart panel and of its overlays |
| `repeated(path, repeat)` | `{ values, truncated }`: what a repeat draws its panel for, as many as fit in one answer |
| `choices(parameter, { search, limit, cursor })` | `{ choices: [{ value }], next }`: what a `ChoiceControl` offers, narrowed by the filters on the other parameters |

`rows` answers what a chart is drawn from:

| Member | |
| --- | --- |
| `rows`, `previous` | the rows, and with a `comparison` the row of the compared period beside each, or null |
| `row`, `formats` | the JSON Schema of a row, and the number format of each measure that has one |
| `domains` | by each time asked for, the period the filters ask for, as [`askDataset`](https://hub.telo.run/module/oci/ghcr.io/telorun/semantic-layer/) answers it |
| `overlays` | the same for each overlay, without `domains` |
| `roots` | `parameters`, those the title, description, marks, scales and `to` read, and in a repeat `repeat`, each `{ value, schema }` |
| `timeZone`, `weekStart` | the calendar the rows are cut in |

The questions of a panel start in reading order, its own before those of its overlays, at most four at once. Their rows are counted in that order whatever order the answers arrive in, those of a compared period too. Past 100,000 the read is `ERR_DASHBOARD_LIMIT_EXCEEDED` with `limit: rows`, and what the panel still asks is cancelled.

Two more members write texts, over the parameters as resolved: `note(path, lang, repeat)` is the Markdown of a `TextPanel`, and `writeText(part, lang, place, repeat)` any text of a panel, `place` being the panel and `part` which one: `title`, `description`, `text`, or `tabs/0/title` for that of its first tab. The dashboard's own title reads nothing.

What a panel writes is counted, each part once in an answer, and past 4 MiB for all of them the panel is refused with `limit: bytes`: `writeText` counts the text, `sendText(part, place, repeat)` one a page writes itself, and `sendChart(place, repeat)` the chart with its overlays' marks and `to`. `writeEach(panels, write)` calls `write` for each `{ place, repeat }` in order before anything is drawn, which decides in reading order which panels fit.

`pageControls()` answers what a page offers its viewer, one entry for each control, in order:

| Member | |
| --- | --- |
| `declaration` | the control as the dashboard declares it |
| `parameters` | the parameters it writes, `{ name, schema }`: one, or the two ends of a period |
| `default` | what it starts at: a value, null for nothing, or the name of a period. Of a period whose ends start at different ones, `{ from, to }` as instants of now |
| `presets` | the periods it offers by name |

`repeat` holds the value of each repeat around the panel, by the repeat's path. One missing, or one that is not around it, is `ERR_INPUT_INVALID`, since a total over every value would pass for one value's. A search looks at up to 10,000 values at a time in either case, so a page of choices may hold fewer than its limit while `next` leads on.

A reading is for one answer: the texts and queries of each panel may cost [so much](drawing-a-dashboard.md), and those of all its panels ten times that. Of whole numbers past what JSON holds exactly, `repeat` takes the text.

Each read fails on its own: with a code of `semantic-layer`, with `ERR_DASHBOARD_LIMIT_EXCEEDED` past a bound, with `ERR_DASHBOARD_FORBIDDEN` where the caller may not use the dataset, with `ERR_DASHBOARD_INVALID` for a failing panel or an expression that fails, and with `ERR_DASHBOARD_NOT_FOUND` for a panel or a control that is not there. Whatever a dataset, a composite or a drawing function itself throws is `ERR_DASHBOARD_PART_FAILED`, the original its `cause`.

## What a viewer may be told of a failure

A failure of the application may name an address or a table, so whoever shows one passes it through `partFailure(error, { what, log })`, `what` naming the part for the log, such as `The panel sales of the dashboard north`. It answers an error whose `code` and `message` a viewer may read:

| What failed | |
| --- | --- |
| a code of this module, `ERR_SEMANTIC_LAYER_LIMIT_EXCEEDED`, `ERR_SEMANTIC_LAYER_TIMEOUT`, `ERR_INPUT_INVALID` | as it is |
| a chart that cannot be laid out | its message, and its code where it has one |
| anything else | `ERR_DASHBOARD_PART_FAILED`, with one warning in the log holding what failed |

It throws a cancellation, a suspension and `ERR_DASHBOARD_POLICY_UNAVAILABLE`, which end the whole answer: where nothing could be decided, nothing is drawn.

## What a read depends on

`outline.panels` lists every panel with its `path`, its `pointer` in the declaration and the `repeats` around it. For each read `outline` says which parameters decide it, so a page sends only those and reads again only when one of them changes:

| Method | For |
| --- | --- |
| `rowParameters(panel)` | `rows`: the filters on its datasets but those of `unfilteredBy`, and what its queries, marks, scales and `to` read |
| `drawingParameters(panel)` | the ones among them `rows` answers in `roots.parameters` |
| `repeatedParameters(panel)` | `repeated` |
| `choiceParameters(parameter)` | `choices` |
| `textParameters()` | the titles, descriptions and notes of its panels |
| `parametersRead(value)` | any part of the declaration |

## Drawing it on a page

A page draws a panel before its rows are there, and asks its dataset nothing for that. `pageChart(place)` answers the chart of a `ChartPanel` as `ui`'s `chart` node takes it:

| Member | |
| --- | --- |
| `chart` | the chart, its expressions left for the page |
| `row`, `formats` | the row's JSON Schema and the number format of each measure that has one |
| `compared` | whether `rows` answers `previous` |
| `timed` | whether a time is among the dimensions, so that `rows` answers `domains` |
| `overlays` | `marks`, `row`, `formats` and `compared` of each overlay |

`pageElement(place)` answers the composite of a `CompositePanel`, ready to be delivered. For a saved dashboard both ask `dashboards.use` of the marks, charts, shapes or composite named, never of a dataset: a caller without that is refused the rows. `nullableParameterSchema(schema)` types a parameter as an answer holds it, null included.

## A draft

`openDraft({ document, principal })` opens a document that is stored nowhere, for a preview, with the same reads. It asks `dashboards.edit` as for a new dashboard of the caller's own, and `dashboards.use` with each read. `version` is null. A document past a bound is `ERR_DASHBOARD_LIMIT_EXCEEDED` before anything is asked.

## What to build one from

`palette(principal)` answers what the caller may build a dashboard from, for an editor:

| Member | |
| --- | --- |
| `kinds` | the kinds a saved document may hold, `{ kind, title, extends, description, schema }`, as it writes them; the schema holds what a form is made of |
| `datasets` | `{ key, dimensions, measures }` of each: a dimension `{ name, title, type }`, `type` being `text`, `integer`, `number`, `boolean`, `date` or `instant`, and a measure `{ name, title }`. The title is that of the dataset's model, else the name |
| `marks`, `charts` | `{ key, props }`, `props` being the JSON Schema of its settings |
| `composites`, `shapes` | `{ key }` |

An entry the caller may not use is left out. Its texts are as they are written; whoever shows them translates them. `mayEdit({ dashboard, principal })` says whether the caller may change that dashboard, and without `dashboard` whether they may create one of their own. It is false for a declared dashboard and for a catalog without a `store`.

## Drawing it

`drawDashboard(opened, request, options, ctx, invokeCtx)` is what [`RenderDashboard`](drawing-a-dashboard.md) answers, for a grid as wide, charts at most as high and texts measured as `options` says: `{ width, gap, height, fontSize, palette, measure, lang, onTable }`. `lang` is the language written in, the application's own when omitted. A chart that is itself a table (`Table`, `PivotTable`) is also handed, every line of it, to `onTable(panel, cells)`, `panel` being its place in `panels`. `gridRows(cells)` places the cells of one grid, row by row.

Whoever draws a whole dashboard another way keeps the same bounds with `DrawingBudget.of(opened, reading, ctx, invokeCtx)`, which reads every repeat once, in reading order:

| Member | |
| --- | --- |
| `repeated(place, repeat)` | what that repeat draws its panel for beside all the others; it throws why it draws nothing |
| `write(write)` | awaited before anything is drawn, writes each panel `{ place, repeat }` in reading order, as `writeEach` does, and evaluates its queries |
| `rows(place, repeat)` | the rows of a chart panel; the first call asks for those of every panel, in reading order and four questions at once, and a panel that no longer fits in 100,000 rows fails while those after it go on |
| `turn()` | awaited between two panels, hands the thread back to other requests |
| `close()` | awaited in the end, drawn or not: cancels what is still asked |

## What is kept

Every read asks the store, so a removed dashboard is gone on every replica at once. Each catalog keeps the 64 most recently used versions prepared, a version it just saved among them; two reads of one version share one, and `release` lets the cache drop it.

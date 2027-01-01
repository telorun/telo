# The API

`DashboardUi.Api` serves these routes below the path it is mounted at, `/api/analytics` in the examples. Bodies are JSON.

| Route | |
| --- | --- |
| `GET /dashboards` | the dashboards the caller may view, each with its title in the reader's language, by `limit` (1 to 200) and `cursor` |
| `POST /dashboards` | saves a new one under the `name` in its document |
| `GET /dashboards/{dashboard}` | one with its document, and in `issues` what no longer fits |
| `PUT /dashboards/{dashboard}` | saves a new version |
| `DELETE /dashboards/{dashboard}` | removes it with its versions |
| `GET /dashboards/{dashboard}/view` | the nodes a page draws it with, by `version` |
| `GET /dashboards/{dashboard}/parameters` | the parameters the titles, descriptions and notes of its panels read, resolved |
| `GET /dashboards/{dashboard}/panels/{panel}/view` | a repeat's panel as nodes, once for each value on one grid, or a note that reads parameters |
| `GET /dashboards/{dashboard}/panels/{panel}/rows` | the rows of a chart panel |
| `GET /dashboards/{dashboard}/controls/{parameter}/choices` | what a choice control offers, by `search`, `limit` and `cursor` |
| `GET /dashboards/{dashboard}/versions` | its versions, newest first, by `limit` and `cursor` |
| `GET /dashboards/{dashboard}/versions/{version}` | one version with its document |
| `POST /dashboards/{dashboard}/versions/{version}/restore` | saves an old version again as the newest |
| `GET /kinds` | what the caller may build a dashboard from |
| `POST /preview` | a document and parameters, answered as nodes that already hold their rows |

`{panel}` is a panel's path: its name after those of the panels around it, joined by dots, as in `perQueue.eachQueue.depth`.

## Reading

```http
GET /api/analytics/dashboards/operations/panels/perQueue.eachQueue.depth/rows?parameters.queue=ord&parameters.threshold=30&repeat=%7B%22perQueue.eachQueue%22%3A%22orders%22%7D

{"timeZone":"Europe/Warsaw","parameters":{"threshold":30},"domains":{"time":{"min":null,"max":null}},"rows":[{"time":"2026-12-25T07:00:00Z","depth":12},{"time":"2026-12-25T07:01:00Z","depth":14}],"overlays":[]}
```

- **`parameters.<name>`** is one parameter as text. Left out, it has its default; empty, it is cleared. A period may be given by its name, as `parameters.from=thisYear`.
- **`version`** reads a saved dashboard as it stood then. It is a whole number from 1 to 9007199254740991 wherever a request names one, in `If-Match` too, and any other is `ERR_INPUT_INVALID`. Permission is judged on its owner and tags of today.
- **`repeat`** is a JSON object from the path of each repeat around the panel to its value, a whole number past 9,007,199,254,740,991 as text. One missing, or one that is not around it, is refused rather than answered with a total over every value.
- **Any other key** is a 400.

No read is kept by a cache: each answers `Cache-Control: no-store`, since a policy may judge the next request otherwise.

`rows` holds the rows, `previous` the row of the compared period beside each where the query compares, `domains` the period the filters ask for by each time dimension, `overlays` the same for each overlay, and `parameters` those the chart itself, its title and its description read. A dashboard with no `timeZone` of its own is read in the viewer's, which the server takes from the request; `timeZone` says which it was.

`/view` answers `{ "children": [ … ] }`, the nodes of a [`fragment`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/). Each read of a saved dashboard it holds carries the `version`, so a page left open stays whole after someone saves. The texts are in the viewer's language. The nodes are the title (of style `title`, and `heading` in a draft's preview), a `form` where the dashboard has controls, and the grid. A `ChartPanel` writes its title and description into its `chart` node, and the query reading its rows writes the same texts into its `loading` and `failure`, so the title stands throughout. In `failure` each is `visible` where `data == null`: rows that stay after a refresh in vain are drawn under the chart's own. Every other panel is a stack beginning with them. The form's `parameters` say which key of the page's address each field writes, and a choice is read from `/controls/{parameter}/choices`:

```json
{"type":"form","id":"Sales/catalog/sales-overview/controls","parameters":{"from":{"from":"from","to":"to"},"region":"region"}, … }
```

A repeat's `/view` answers one grid with a cell for each value, then how many are shown where some are left out, or that nothing was found. One answer draws at most 500 panels, so a repeat of large ones shows fewer values than its `limit`:

```json
{"children":[{"type":"grid","fill":false,"cells":[{"columns":6,"compactColumns":12,"content":{"type":"stack", … }}]}]}
```

**`Telo-Mount-Path`** is the request header a page names its application's prefix in, `/team`. The addresses answered are then those of the application, `/api/analytics/…`, whether the request came to `/team/api/analytics/…` or a proxy took the prefix off. The answer varies by it. A link by reference names its page, `"path": { "page": "Sales.orderPage" }`, whose address the application's own document holds. Both are part of the [`fragment` contract](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/).

## Saving

The document is the dashboard as YAML, its datasets and other parts named by their keys in the catalog:

```http
POST /api/analytics/dashboards
Content-Type: application/json

{"document":"kind: Dashboards.Dashboard\nname: south\ntitle: South\ncells:\n  - columns: 12\n    panel: { kind: Dashboards.TextPanel, name: note, title: Note, text: Soon. }\n"}
```

It answers 201 with `Location` and the version as `ETag: "1"`, or 200 where that very dashboard is there already.

`PUT`, `DELETE` and `restore` take the version that was read in `If-Match`, so nobody overwrites a save they have not seen. A document equal to what is stored makes no version and answers `"changed":false`. A text that is no YAML document is the same 422 for a `POST` as for a `PUT`. A dashboard the application declares cannot be changed: 403 `ERR_DASHBOARD_READ_ONLY`.

`permissions` in the two reads says what a page may offer the caller:

```http
GET /api/analytics/dashboards

{"dashboards":[ … ],"next":null,"permissions":{"create":true}}
```

`GET /dashboards/{dashboard}` answers `{ "edit", "create" }`: `edit` covers saving, removing and taking a version back, and is false for a dashboard the application declares and where the catalog has no store. Both are what the policy answers `dashboards.edit`, and every write is judged again.

## Building one

`GET /kinds` answers the `kinds` a document may hold, each with its `title`, the JSON Schema a form is made from and the kinds it `extends`, and by section the entries of the catalog the caller may use: `datasets`, `composites`, `marks` and `charts` with the schema of their `props`, and `shapes`.

```json
{"datasets":[{"key":"sales","dimensions":[{"name":"orderedAt","title":"Ordered","type":"instant"},{"name":"region","title":"Region","type":"text"}],"measures":[{"name":"revenue","title":"Revenue"}]}], … }
```

- **A `name`** is what a query writes, and the `title` what its dataset's model calls it, else the name.
- **`type`** is `text`, `integer`, `number`, `boolean`, `date` or `instant`. The last two take a grain.
- **Titles and descriptions** are in the reader's language, the ones of an application translated by its own catalogs. A name, a kind and a key never are.
- **A list of values** is a `oneOf` of `{ "const", "title" }`, where the kind itself writes an `enum`.

`POST /preview` draws a document that is stored nowhere. It needs `dashboards.edit`, as for a new dashboard, and every dataset is asked as the caller:

```http
POST /api/analytics/preview
Content-Type: application/json

{"document":"kind: Dashboards.Dashboard\nname: draft\ntitle: Draft\ncells:\n  - columns: 12\n    panel:\n      kind: Dashboards.ChartPanel\n      name: orders\n      title: Orders\n      query: { dataset: sales, measures: [orders] }\n      chart: { kind: Visualization.Stat, value: !cel \"row.orders\" }\n","parameters":{}}
```

It answers `{ "children": [ … ] }` as `/view` does, but whole: the rows and the `parameters` are written into the nodes, a repeat is expanded within the 500 panels one answer draws, at most 100,000 rows are held, and a choice control is a field over its first 20 values. A panel that fails holds its error in its place. So does one naming a dataset, composite, mark, chart or shapes the caller may not use, `ERR_DASHBOARD_FORBIDDEN`, which is not asked; saving that document is refused whole. A panel that is wrong does too, and `issues` lists every mistake as a refused save does. Where a mistake lies outside every panel nothing can be drawn: 422 `ERR_DASHBOARD_INVALID`.

## Failures

Every failure is a problem document, `application/problem+json`, with its `code`, and in `data` what the code holds:

| Status | `code` | |
| --- | --- | --- |
| 400 | `ERR_INPUT_INVALID` | `data.issues` names the key or member, such as `/query/parameters.threshold` or `/headers/if-match` |
| 400 | `ERR_DASHBOARD_CURSOR_INVALID` | a `cursor` this list did not give |
| 403 | `ERR_DASHBOARD_FORBIDDEN` | the policy denies the dashboard, or a dataset of the panel read |
| 403 | `ERR_DASHBOARD_READ_ONLY` | a change of a declared dashboard |
| 404 | `ERR_DASHBOARD_NOT_FOUND` | no such dashboard, version, panel or control |
| 409 | `ERR_DASHBOARD_VERSION_CONFLICT` | a new dashboard whose name is taken |
| 412 | `ERR_DASHBOARD_VERSION_CONFLICT` | the dashboard has another version than `If-Match` |
| 413 | `ERR_SEMANTIC_LAYER_LIMIT_EXCEEDED` | the panel asks for more than its dataset allows |
| 413 | `ERR_DASHBOARD_LIMIT_EXCEEDED` | the document is past 256 KiB, 30,000 values, 5,000 expressions, 200 panels, 1,000 parts or 300 questions, the panel read answers more than 100,000 rows with those of its overlays, or its texts and queries cost more than one may; `data` holds `limit`, `maximum` and, where counted, `actual` |
| 422 | `ERR_DASHBOARD_INVALID` | `data.issues` holds each error with its `pointer`, `code` and `message`, as `telo check` words them |
| 500 | `ERR_DASHBOARD_PART_FAILED` | what the application gives the panel or control read failed, such as a lost database; the log says why |
| 503 | `ERR_DASHBOARD_STORE_UNAVAILABLE`, `ERR_DASHBOARD_POLICY_UNAVAILABLE` | the store or the policy failed; the application's log says why |
| 504 | `ERR_SEMANTIC_LAYER_TIMEOUT` | the dataset did not answer within its limit |

Within `/view` and `/preview`, a panel that cannot be drawn is an error in its place, with the same codes, and the others are answered. So is each panel past the 4 MiB of texts and charts one answer writes, `ERR_DASHBOARD_LIMIT_EXCEEDED` with `limit: bytes`. Only a policy that fails refuses it whole.

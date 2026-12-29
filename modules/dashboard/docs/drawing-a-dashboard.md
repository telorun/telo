# Drawing a dashboard without a page

`Dashboards.RenderDashboard` draws a dashboard whole, for a nightly email, a report or a chat message. No browser takes part.

```yaml
- name: drawn
  invoke: { kind: Dashboards.RenderDashboard, catalog: !ref catalog }
  inputs: { dashboard: sales-overview, parameters: { from: lastMonth, to: lastMonth }, principal: null, timeZone: Europe/Warsaw }
- name: pictures
  value: !cel "steps.drawn.result.panels.filter(p, p.picture != null).map(p, { 'title': p.title, 'svg': p.picture.?svg })"
```

| Input | |
| --- | --- |
| `dashboard` | its `name`, declared or saved |
| `parameters` | as a page's address holds them: one left out has its default, a period may be named, and null or an empty text clears one |
| `principal` | whose dashboard it is: the catalog's `policy` is asked, and every dataset read, as them; null for nobody signed in |
| `timeZone` | where days begin, `UTC` without one; a dashboard with a `timeZone` of its own keeps it |
| `locale` | the language texts, numbers and dates are written in, such as `de`; the application's `lang` without one |

A text is translated by the application's `translations`, and stays as written where they do not have it.

## What it answers

`dashboard`, `version`, `title`, `timeZone`, and `panels`: every panel in reading order, each after the one holding it, those of folded sections and of every tab too.

| Member of a panel | |
| --- | --- |
| `path`, `kind` | the names from the dashboard down to it, and what sort of panel it is |
| `title`, `description` | written out, null without one |
| `picture` | a chart as standalone SVG, `{ svg, width, height }` in pixels |
| `rows`, `previous` | the rows under the chart, and beside each the one of the compared period |
| `text` | the Markdown of a note |
| `tabs` | what the tabs of a panel of tabs say |
| `repeat` | the value it is drawn for, by the path of each repeat around it |
| `truncated` | on a `RepeatPanel`, whether values were left out, past its `limit` or for want of room |
| `drawable` | false for a `CompositePanel`, which only a page can show |
| `failure` | why it shows nothing, `{ code, message }` |

**A failure stays on its panel.** A dataset the caller may not use, a question past its limits, a value with no place on a logarithmic axis: the panel says so in `failure`, and the others are drawn. A failure of the application itself, such as a lost database, is `ERR_DASHBOARD_PART_FAILED` and is named only in the log. `code` is null for a chart that cannot be laid out and has none. A policy that fails is no panel's failure: nothing is drawn.

**A picture is as on a page 1200 pixels wide:** as wide as the panel's columns give it and 260 pixels high. A `Stat`, a table, a `Funnel` or a `Gauge` that needs less is as high as what it holds.

**One drawing has bounds**, none of them a setting. A panel past one fails with `ERR_DASHBOARD_LIMIT_EXCEEDED`, and the others are drawn:

- **500 panels**, a repeated one once for each value: [how repeats share them](writing-a-dashboard.md).
- **100,000 rows**, of one panel and of all together, counted in reading order, those of overlays and of a compared period too. A panel past it holds none, and those after it go on.
- **4 MiB** of titles, descriptions, notes and charts as they are declared, counted in reading order, a repeated panel's once for each value. Rows and pictures are not counted.
- **What expressions cost**: the texts and queries of one panel share 1,000,000 units, and those of all panels 10,000,000. A unit is about one step of an evaluation, so only an expression that walks large lists, one within another, comes near. What a query of a declared dashboard computes is not counted.

## Where a panel stands

| Member | |
| --- | --- |
| `parent` | the place in `panels` of the one holding it, null on the dashboard's own grid |
| `grid` | which of the holder's grids it is in: a panel of tabs has one for each tab, a section and a repeat one, 0 |
| `row`, `column` | where in that grid it starts |
| `columns` | how many of the 12 columns it takes |

An index into a list of the answer counts from 0, a position on the grid from 1. `parent` is a place in the whole of `panels`, not in a filtered copy, so a tab's title is `panels[p.parent].tabs[p.grid]`.

A cell that no longer fits its row starts the next one, as on a page. `compactColumns` plays no part. Of a repeat every value is a cell of the repeat's `columns`, so with `columns: 6` the third starts row 2.

## Codes

| Code | |
| --- | --- |
| `ERR_DASHBOARD_NOT_FOUND` | no dashboard of that name |
| `ERR_DASHBOARD_FORBIDDEN` | the policy denies viewing it |
| `ERR_DASHBOARD_INVALID` | it no longer fits its catalog outside of every panel, or it is declared with a [default it cannot start with](what-is-refused.md) |
| `ERR_DASHBOARD_LIMIT_EXCEEDED` | a saved one is [larger than a dashboard may be](saving-dashboards.md#how-large-one-may-be) |
| `ERR_DASHBOARD_STORE_UNAVAILABLE`, `ERR_DASHBOARD_POLICY_UNAVAILABLE` | the store or the policy failed |

A parameter the dashboard does not have is `ERR_INPUT_INVALID`, at its name.

# The explorer

`MetricsUi.Explorer` is a `Ui.Composite`: place it as a page child.

```yaml
kind: Ui.Page
metadata: { name: metricsPage }
path: /metrics
title: Metrics
children:
  - { kind: Ui.Text, text: Metrics, style: title }
  - { kind: MetricsUi.Explorer, basePath: /api/metrics, traceUrl: "/traces/{traceId}" }
```

| Key | |
| --- | --- |
| `basePath` | required; where a `MetricsUi.Api` is mounted |
| `traceUrl` | optional; see [trace links](trace-links.md) |

The page holds a form (PromQL expression, step, label name) whose state is kept in the page address under `metricsExplorer`, so a view can be shared. The expression is checked as it settles through `PUT <basePath>/expression`: text that is not PromQL lands on the field. Below it, drawn from the routes:

- a `Ui.Chart` of the expression, a line per series, over `GET <basePath>/range`, between the page's `from` / `to` query parameters (default: the last hour); its time axis spans the whole period asked for, however few points answer it, and that of the points where the address names none; selecting a span on the chart zooms the page by writing `from` and `to`;
- the latest value of each series over the same range;
- the label names, and the values of the label typed in the form;
- each metric's type, help and unit;
- the exemplars of the expression.

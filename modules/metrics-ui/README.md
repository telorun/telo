# metrics-ui

A metrics explorer page and a PromQL form field for `ui` pages, over any `metrics` source.

- `MetricsUi.Explorer` — a composite: a PromQL field with a step, a time series chart of the expression over the page's range, the latest value of each series, label names and the values of one label, each metric's type, help and unit, and the exemplars of the expression with their trace address.
- `MetricsUi.Api` — the JSON routes the explorer reads, mounted on an `Http.Server`.
- `MetricsUi.ExpressionField` — a field for a `Metrics.Expression` property shown as PromQL text in any form: the record holds the expression tree.
- `MetricsUi.ParseExpression` / `MetricsUi.PrintExpression` — PromQL text to the expression tree and back.

Imports `metrics`, `ui` and `http-server`; no core module imports it.

Docs: [explorer](docs/explorer.md), [expression field](docs/expression-field.md), [mounting](docs/mounting.md), [trace links](docs/trace-links.md).

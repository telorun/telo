# Ui.View

One node tree, declared once and placed wherever it is needed.

| Field | | |
| --- | --- | --- |
| `content` | required | one [node](nodes.md) |

```yaml
kind: Ui.View
metadata: { name: summary }
content:
  kind: Ui.Stack
  children:
    - { kind: Ui.Text, text: This week, style: heading }
    - !ref weeklyTable
```

Expressions in a view are evaluated once, when the application starts. What
the view draws reads every root bound where it is placed — the page's
[`params`](page.md#params) and [query
parameters](conditions.md#query-parameters), a [query
view](nodes.md#query-views)'s `data`, a list's `row` — in the browser, typed from
each place it is drawn in: a read one of them does not declare is
`CEL_UNKNOWN_FIELD`, and one none of them binds `CEL_UNKNOWN_IDENTIFIER`. A view
whose `content` is switched off by its own `when` answers no node, so the
node that placed it is left out.

A view is what a kind with no controller is drawn through — see
[Ui.Composite](composite.md).

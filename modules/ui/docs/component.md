# Ui.Component

Places a custom browser component — anywhere an [element](elements.md) stands, or
in a table layout's cell.

| Field | | |
| --- | --- | --- |
| `component` | required | a `!ref` to a [`Ui.ComponentExport`](component-export.md) |
| `props` | | what the component receives, by name |
| `model` | | the shape of the row, when a property reads one |

```yaml
kind: Ui.Component
metadata: { name: pill }
component: !ref Badges.statusPill
model: !ref Todo
props:
  done: !cel "row.isDone"     # read from the row the cell is drawn for
  label: Finished             # the same for every row
```

Each property is a delegated value: a fixed value, or an expression over `row`,
typed from `model`. The whole `props` map is checked against the properties
the export declares, so a missing, unknown or mistyped one is an error at
`telo check`.

A row-bound property resolves only where a row is bound — a table layout's
cell, a list's, a listing's record; anywhere else the component receives
nothing for it.

What the component is — how it is written, what it may import, what the host
gives it — is the renderer's contract: see `ui-react`'s component ABI.

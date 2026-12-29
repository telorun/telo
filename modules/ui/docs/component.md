# Ui.Component

Places a custom browser component — anywhere an [element](elements.md) stands, or
in a table layout's cell.

| Field | | |
| --- | --- | --- |
| `component` | required | a `!ref` to a [`Ui.ComponentExport`](component-export.md) |
| `props` | | what the component receives, by name |

```yaml
- kind: Ui.ComponentColumn
  cell:
    kind: Ui.Component
    component: !ref Badges.statusPill
    props:
      done: !cel "row.isDone"     # read from the row the cell is drawn for
      label: Finished             # the same for every row
```

The whole `props` map is checked against the properties the export declares, so
a missing, unknown or mistyped one is an error at `telo check`.

## What a property reads

Each property is a delegated value: a fixed value, or an expression over what
the place holding the component binds, typed by that place.

| Root | Bound |
| --- | --- |
| `row` | where a record is drawn: a table cell, a list's cell, a record layout's item `content` |
| `data` | in a [query view](nodes.md#query-views)'s `content`, and in its `failure`, where it is null when no answer stays drawn |
| `form` | in a query view whose query [names a form](form.md#a-query-that-follows-a-form) |
| `result`, `input`, `values` | in [what a call or a form's write answers](mutation.md#the-answer): `result` on success only, `values` of a form's write only |
| `query` | the query parameters declared where the component is: a query view's query, a listing, else the page |
| `params` | on a page, its [path variables](page.md#params) |

A member the place does not declare is `CEL_UNKNOWN_FIELD` (`row.nope`), and a
root it does not bind is `CEL_UNKNOWN_IDENTIFIER`, the message saying where that
root is bound.

A component declared once under a name is typed from every place holding it. In a
library that exports a named `Ui.Component`, nothing places it, so one reading
`row` is refused there: [export its `Ui.ComponentExport`](component-export.md#sharing-a-component-that-reads-a-record)
and let the importer map the record.

## An address as a property

A property the export declares as [`Ui.RequestTarget`](component-export.md#an-address-as-a-property)
is written as any address of the application is — a path, or a `path` with its
`pathParams` and `queryParams` — and the component receives the text it
resolves to:

```yaml
kind: Ui.Page
metadata: { name: documentPage }
path: /documents/{id}
children:
  - kind: Ui.Placement
    fill: true
    element:
      kind: Ui.Component
      component: !ref Desk.editor
      props:
        url: { path: "/api/documents/{id}", pathParams: { id: !cel "params.id" } }
```

On `/documents/a%20b` the component receives `/api/documents/a%20b`. A variable
of the path with no entry in `pathParams` is `PATH_PARAMETER_UNBOUND`.

## Filling the room

[`fill: true`](nodes.md#filling-the-room) on the `Ui.Placement` holding a
component stretches the component's box to the bottom of the room it is in, as
above. A component whose own root takes the height of its box fills it.

What the component is — how it is written, what it may import, what the host
gives it — is the renderer's contract: see `ui-react`'s component ABI.

## How the component surface grows

The fields of `Ui.Component`, the roots a `props` value reads and the delivery
of a property declared `Ui.RequestTarget` only gain things; a change that would
break one is a new kind. The [whole promise](component-export.md#how-the-component-surface-grows)
is on the export's page.

## A component written with `model`

`model` is removed: `row` is typed by the record layout the component is drawn
in. A manifest holding one still loads, with the warning
`UI_COMPONENT_MODEL_REMOVED`; `telo migrate` removes the key.

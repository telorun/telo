# CrudUi

A ready admin screen over a CRUD collection from one declaration: a filter bar, a paged listing, create and edit buttons opening the pages you declare, and an optional confirmed delete (`delete: true`), generated from the collection's shapes and drawn by whichever `ui` renderer the application mounts.

## Why use this

- **One declaration, a whole screen** — columns and filters come from the collection, so a property added to it appears with no edit.
- **Exactly the queries the API accepts** — the bar offers the collection's declared filters and a column sorts where the collection sorts.
- **Related records by name** — the source's `relations` label a related record in the listing and offer it by name in the filter bar, read from the related collection's endpoint.
- **Drawn any way** — a table by default, or cards, a board, a calendar, a timeline or a tree, with another layout on narrow screens and a pager, "Load more" or infinite scroll. A property is edited where it is shown with an inline field, judged against the collection's update shape.
- **Checked where written** — a misspelled key, a value outside a set and a layout the collection cannot read are reported by `telo check` at the admin.
- **Nothing hidden** — the screen is ordinary `ui` resources, so ejecting it to edit by hand renders the same page.

## Kinds

| Kind | Purpose |
| --- | --- |
| `CrudUi.CollectionSource` | Where a browser reads a `Crud.Collection` from: the collection, its API's `basePath` and the `relations` of its related records. A `Ui.CollectionSource`. |
| `CrudUi.Admin` | The admin screen over one source. See [Admin](docs/admin.md). |

## Example

```yaml
kind: CrudUi.CollectionSource
metadata: { name: postsSource }
collection: !ref posts
basePath: /api/posts
relations:
  authorId:
    endpoint: { kind: Ui.CollectionEndpoint, collection: !ref authors, basePath: /api/authors }
    label: !cel "row.name"
---
kind: CrudUi.Admin
metadata: { name: postsAdmin }
source: !ref postsSource
layout: { kind: Ui.BoardLayout, groups: { property: status } }
```

## Documentation

- [Admin](docs/admin.md) — the fields, what the screen does, what it expands into and how to eject it

The collection and its API are [`Crud.Collection`](https://hub.telo.run/module/oci/ghcr.io/telorun/crud/) and [`Crud.Api`](https://hub.telo.run/module/oci/ghcr.io/telorun/crud/); the listing and its layouts are [`Ui.Listing`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) and [the listing layouts](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/).

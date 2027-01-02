# Ui.CollectionSource

What a screen works on: a collection of records, the address of its list
endpoint, and how the records its properties point at are shown. A
[listing](listing.md), a [filter bar](filters.md) and a [form](form.md) over
the same records name one source, and adding a first relation edits that one
declaration: every screen over it follows.

| Field | | |
| --- | --- | --- |
| `collection` | required | the `DataModel.Collection` read — or a kind extending it — `!ref` or inline |
| `basePath` | required | where it is read: a literal [app-relative](nodes.md#addresses) URL, `{ path, pathParams }` — see [A templated base path](collection-endpoint.md#a-templated-base-path) — or a [`Ui.CollectionEndpoint`](collection-endpoint.md), `!ref` or inline |
| `relations` | none | `<property>: { endpoint, label?, hint?, to?, search?, pageSize? }`, the shape `Ui.Relation` |

```yaml
kind: Ui.CollectionSource
metadata: { name: todosSource }
collection: !ref todos
basePath: /api/todos
```

A plain application declares no endpoint. A source reading its records
through an endpoint still writes `collection`, and the endpoint must be of the
same collection (`UI_SOURCE_ENDPOINT_MISMATCH`, at start
`ERR_UI_SOURCE_ENDPOINT_MISMATCH`). A whole expression at `basePath` is
`REF_SLOT_COMPUTED` on a source; declare it on an endpoint.

A write, a delete, a row action, `notifyChanged(basePath)` and a mutation's
`invalidates` resolving to the source's path reload every listing over it, and
every facet request over it.

A kind narrowing `collection` to a kind extending `DataModel.Collection`
extends this one.

## Relations

Which properties point at another collection's records is the collection's own
[`relations`](https://hub.telo.run/module/oci/ghcr.io/telorun/data-model/); a source says only
how those records are shown. A relation's value is never written here: it is
always the target's `key`, which the collection guarantees can be looked up
with `in`.

```yaml
kind: Ui.CollectionEndpoint
metadata: { name: authorsEndpoint }
collection: !ref authors
basePath: /api/authors
---
kind: Ui.CollectionSource
metadata: { name: postsSource }
collection: !ref posts
basePath: /api/posts
relations:
  authorId: { endpoint: !ref authorsEndpoint, hint: !cel "row.email" }
```

An entry is a `Ui.Relation`:

| Field | | |
| --- | --- | --- |
| `endpoint` | required | the [`Ui.CollectionEndpoint`](collection-endpoint.md) the related records are read from; its collection is the relation's target |
| `label` | the target's | how a related record is shown: a path into it (`row.name`) or a fixed text. Omitted, the target collection's `label` property |
| `hint` | none | what the related record is, a path into it, shown muted under its label wherever it is chosen and never once it is chosen |
| `to` | none | where a related record's label goes: a [destination](presses.md) over `row`, the related record, such as `{ kind: Ui.OpenPage, page: !ref authorPage, pathParams: { id: !cel "row.id" } }` |
| `search` | the target's | the filter what the viewer types is sent as when choosing one: a `{ property, operator }` pair the target collection accepts. Omitted, the text is sent as `search=<text>` where the target declares `query.search`, and the choices are not searched otherwise |
| `pageSize` | `25` | related records per request, 1–100: a page of choices, and at most this many keys per label lookup |

From one relation:

- a [listing](listing.md#related-records) column, or a `Ui.Value`, over
  `row.<property>` shows the related record's label instead of its key;
- a [filter bar](filters.md#related-records-and-present-values) field over the property offers
  the related records, by label;
- a [form](form.md) enters the property with a picker of the related records,
  unless a field is written for it.

A relation the source does not present is shown, filtered and entered by its
key; it is never implied by the collection, since a collection served at two
addresses has no single answer. `label`, `hint` and `to` read `row`, the
related record, typed from the `model` of the entry's endpoint's collection:
`row.nmae` is refused by `telo check` where it is written, naming the members
the record has.

### A record's name

"An author is shown by its name" is a fact about authors, so it is declared on
the collection: `label: name` on the `DataModel.Collection` is the default
wherever it is pointed at, delivered exactly as `label: !cel "row.name"` would
be. A relation overrides it with an expression over `row`. `hint`, `to` and
`pageSize` have no default on the target: they depend on where the relation is
drawn. A relation with no `label` whose collection declares none is
`UI_RELATION_LABEL_UNDECLARED`.

### Self and mutual relations

An endpoint points at nothing but its collection, so a relation to the same
collection, or to one that relates back, starts without a dependency cycle:

```yaml
kind: Ui.CollectionEndpoint
metadata: { name: employeesEndpoint }
collection: !ref employees
basePath: /api/employees
---
kind: Ui.CollectionEndpoint
metadata: { name: departmentsEndpoint }
collection: !ref departments
basePath: /api/departments
---
kind: Ui.CollectionSource
metadata: { name: employeesSource }
collection: !ref employees
basePath: !ref employeesEndpoint
relations:
  managerId: { endpoint: !ref employeesEndpoint, hint: !cel "row.title" }
  departmentId: { endpoint: !ref departmentsEndpoint }
---
kind: Ui.CollectionSource
metadata: { name: departmentsSource }
collection: !ref departments
basePath: !ref departmentsEndpoint
relations:
  managerId: { endpoint: !ref employeesEndpoint, label: !cel "row.name + ' (' + row.email + ')'" }
```

## Refused

| Rule (`RESOURCE_RULE_VIOLATED`, in `data.rule`) | When |
| --- | --- |
| `UI_RELATION_UNDECLARED` | `relations` names a property the collection declares no relation for |
| `UI_RELATION_TARGET_MISMATCH` | an entry's `endpoint` reads another collection than the relation's target |
| `UI_RELATION_SEARCH_NOT_ACCEPTED` | an entry's written `search` is not a filter pair the target collection declares |
| `UI_RELATION_LABEL_UNDECLARED` | an entry writes no `label` and the target collection declares none |
| `UI_SOURCE_ENDPOINT_MISMATCH` | `basePath` names an endpoint of another collection than `collection` |
| `UI_WRITE_SHAPE_MISMATCH` | a form with `record.key` has a `model` property the collection's `schemas.update` does not declare or types otherwise |

The source refuses the same things itself when it starts
(`ERR_UI_RELATION_UNDECLARED`, `ERR_UI_RELATION_TARGET_MISMATCH`,
`ERR_UI_RELATION_SEARCH_NOT_ACCEPTED`, `ERR_UI_RELATION_LABEL_UNDECLARED`,
`ERR_UI_SOURCE_ENDPOINT_MISMATCH`), for a manifest that never passed
`telo check`. A relation whose target the collection names through an import
of its own module is judged at start only when the source's module can name
that target too; `telo check` judges every one.

## Page variables

A templated address — the source's own `basePath` or an endpoint's — reads the
`params` and `query` of the page placing the source, and a page is refused
(`CEL_UNKNOWN_FIELD`) for a variable its own source or that source's endpoints
read that it lacks.

## From `Ui.CollectionPresentation`

`Ui.CollectionPresentation` is removed. A manifest written against it still
loads: `telo check` reports each rewrite as `UI_COLLECTION_PRESENTATION_REMOVED`,
and `telo migrate` writes it into the file.

| Written | Becomes |
| --- | --- |
| `presentation:` on a `Ui.Listing` or `Ui.Filters`, `record.presentation` on a `Ui.Form` | `source:`, `record.source` |
| a `Ui.CollectionPresentation`, named or inline | a `Ui.CollectionSource` under the same name, holding its source's `collection` and `basePath` and its own `relations` |
| a relation's `source`, a `Ui.CollectionOptions`'s `source` | an inline `endpoint: { kind: Ui.CollectionEndpoint }` holding that source's `collection` and `basePath` |
| a library `resources:` input of kind `Ui.CollectionPresentation` | the same input of kind `Ui.CollectionSource` |

```yaml
# Before, beside `postsSource` and `authorsSource`, sources of `posts` at
# /api/posts and `authors` at /api/authors
kind: Ui.CollectionPresentation
metadata: { name: postsPresentation }
source: !ref postsSource
relations:
  authorId: { source: !ref authorsSource, label: !cel "row.name" }
---
# After
kind: Ui.CollectionSource
metadata: { name: postsPresentation }
collection: !ref posts
basePath: /api/posts
relations:
  authorId:
    label: !cel "row.name"
    endpoint: { kind: Ui.CollectionEndpoint, collection: !ref authors, basePath: /api/authors }
```

The sources a presentation, a relation or an option source named stay
declared; remove them once nothing else names them, or declare the address
once as a `Ui.CollectionEndpoint` and point each `endpoint` and `basePath` at
it.

A source is copied only from the module that writes the presentation. Where
the source is another module's export or a library's `resources:` input, or a
kind's body computes it (`source: !cel "self.source"`), the node is left as
written and reported as `MIGRATION_FAILED`; rewrite it by hand, or upgrade the
library whose body computes it to a release written against
`Ui.CollectionSource`.

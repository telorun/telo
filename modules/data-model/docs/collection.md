# DataModel.Collection

One list endpoint of records, described independently of what serves it or
what draws it. An API enforces it, a screen offers exactly what it declares,
and `telo check` refuses a declaration that contradicts the record shape.

| Field | | |
| --- | --- | --- |
| `model` | required | the shape of one record as it is read (a `Telo.JsonSchema`) |
| `key` | `id` | the property identifying a record; the model declares it and lists it as required |
| `schemas.create` | none | the body `POST <basePath>` accepts (a `Telo.Type`); left out, the collection accepts no create |
| `schemas.update` | none | the shape a record holds once a merge patch is applied, `PATCH <basePath>/<key value>` (a `Telo.Type`); left out, the collection accepts no update |
| `label` | none | the property naming a record (`name` for an author): a string, number or boolean property of `model`; wherever the collection is pointed at, a record is shown by it |
| `query.filters` | required | the accepted filters: `{ property, operator }` each, no pair twice; `[]` for none |
| `query.sort` | required | the properties a list may be sorted by: `{ property }` each; `[]` for none |
| `query.facets` | none | properties whose present values, with counts, the endpoint answers: `{ property }` each |
| `query.search` | none | `{ properties }`, at least one string property: one `search` text matches a record when any of them contains it, ignoring case |
| `relations` | none | `<property>: { collection }`, where `collection` is another `DataModel.Collection` |

`operator` is one of `eq`, `contains`, `gt`, `gte`, `lt`, `lte`, `in`, `absent`.
The wire spelling of each, and the facet request, are in
[the collection contract](collection-contract.md).

```yaml
kind: Telo.JsonSchema
metadata: { name: Post }
schema:
  type: object
  required: [id, title, authorId]
  properties:
    id: { type: integer }
    title: { type: string }
    authorId: { type: integer }
    publishedOn: { type: [string, "null"], format: date }
---
kind: DataModel.Collection
metadata: { name: posts }
model: !ref Post
schemas: { create: !ref PostDraft, update: !ref PostDraft }
query:
  filters:
    - { property: id, operator: in }
    - { property: title, operator: contains }
    - { property: authorId, operator: eq }
    - { property: publishedOn, operator: absent }
  sort: [{ property: title }]
  facets: [{ property: authorId }]
  search: { properties: [title] }
relations:
  authorId: { collection: !ref authors }
```

## Write shapes

`schemas` says what a write accepts, so a screen over any collection can be
checked against what its API takes: `create` is the body of `POST <basePath>`
and `update` the shape a record must hold once a `PATCH` is applied. A write
left out is one the collection does not accept. Both are bodies, so they leave
the key out; the update shape is what a merge patch is held to, so a property
it requires cannot be cleared. The declaration adds no rule of its own — a kind
that serves the collection checks the shapes against what it stores — and the
published reading carries each declared one as `resources.<name>.schemas.create`
and `.update`, beside `model`.

## Label

`label` belongs to the collection because "an author is shown by its name" is a
fact about authors, not about each place that points at them. It is a property
name, never an expression: this module knows no renderer, and a computed name
is the business of whatever points at the collection. The published reading
carries it as `resources.<name>.label`, absent when the collection declares
none.

## Relations

A relation's property holds the target's `key` (a list property holds a list of
keys); the entry never restates which property of the target it matches. The
reference reads the target's declaration only, so a collection may relate to
itself (`employees.managerId`) and two may relate to each other without an
initialization cycle.

## Search

`query.search` lists the string properties one text is looked for in. It is
not a filter: a request sends `search=<text>` and gets the records any listed
property contains it in, ignoring case, together with whatever the other
filters select. A collection that declares none accepts no `search`.

## Operators

`eq` and `in` fit a string, number, integer or boolean property, `contains` a
string, `gt` / `gte` / `lt` / `lte` a string or a number. A property declaring
no type takes any of these. `absent` matches records whose property is null or
missing, and fits a property the model leaves out of `required` or admits
`null`; on any other property it is refused, because the model says it can
never be absent. No operator applies to an object or a list.

## What is refused

Each is reported by `telo check` where the collection is declared, and again,
with an `ERR_` prefix, when the collection is created.

| Code | When |
| --- | --- |
| `DATA_MODEL_KEY_UNDECLARED` | the model does not declare `key`, or does not list it as required |
| `DATA_MODEL_FILTER_UNKNOWN_PROPERTY` | a filter names a property the model does not declare |
| `DATA_MODEL_FILTER_OPERATOR_UNSUPPORTED` | the operator does not fit the property's type |
| `DATA_MODEL_FILTER_RESERVED_NAME` | a filter property is a reserved query name: `limit`, `cursor`, `sort`, `facet`, `search`, or anything starting `_telo` |
| `DATA_MODEL_SORT_UNKNOWN_PROPERTY` | a sort names a property the model does not declare |
| `DATA_MODEL_SORT_UNSUPPORTED` | the sorted property does not hold one plain value |
| `DATA_MODEL_FACET_UNKNOWN_PROPERTY` | a facet names a property the model does not declare |
| `DATA_MODEL_FACET_UNSUPPORTED` | the faceted property does not hold one plain value |
| `DATA_MODEL_SEARCH_UNKNOWN_PROPERTY` | a search property is not declared by the model |
| `DATA_MODEL_SEARCH_UNSUPPORTED` | a search property is not a string (`null` aside) |
| `DATA_MODEL_LABEL_UNKNOWN_PROPERTY` | `label` names a property the model does not declare |
| `DATA_MODEL_LABEL_UNSUPPORTED` | `label` names a property that holds an object or a list |
| `DATA_MODEL_RELATION_UNKNOWN_PROPERTY` | a relation names a property the model does not declare |
| `DATA_MODEL_RELATION_VALUE_MISMATCH` | the property's type (`null` aside, by item type for a list) differs from the type of the target's key |
| `DATA_MODEL_RELATION_KEY_NOT_FILTERABLE` | the target does not accept `{ property: <its key>, operator: in }`, so related records cannot be fetched in one batched request |

A relation whose target lives in another module is checked when the collection
is created; `telo check` reports `RESOURCE_RULE_SKIPPED` for the type rule
there, since it cannot read the other module's model.

## Extending it

A kind that serves a collection `extends` this one, so a single resource is
both what the API enforces and what the screen offers: any slot that accepts a
`DataModel.Collection` accepts it. The rules above are inherited and added to,
never redeclared. Its controller runs the same guards through the module's code
library, `@telorun/data-model`: `readCollection` reads a collection's model,
query and relation targets, and `collectionProblems` returns what the table
above refuses, each as `{ code, message }`, to be raised as `ERR_<code>`.

[`Crud.Collection`](https://hub.telo.run/module/oci/ghcr.io/telorun/crud/) is the SQL-backed one and
[`Crud.Api`](https://hub.telo.run/module/oci/ghcr.io/telorun/crud/) serves it.

## Reading it

`resources.<name>.model.schema`, `resources.<name>.key` and
`resources.<name>.query` are the declared blocks, and `resources.<name>.schemas` holds the write shapes declared.

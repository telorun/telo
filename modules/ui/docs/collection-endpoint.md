# Ui.CollectionEndpoint

A collection at an address: the declared
[collection](https://hub.telo.run/module/oci/ghcr.io/telorun/data-model/) — what a record is, its key,
and the filters, sort orders and facets its list request accepts — and where
its list endpoint is. An endpoint points at nothing but its collection, so
anything can read it and it never leads back: a self relation (employees →
their manager) and a mutual pair (employees ⇄ departments) both start.

| Field | | |
| --- | --- | --- |
| `collection` | required | the `DataModel.Collection` read — or a kind extending it — `!ref` or inline |
| `basePath` | required | [app-relative](nodes.md#addresses) URL of the collection: a literal with no `{` or `}`, `{ path, pathParams }` — see [A templated base path](#a-templated-base-path) — or a whole `!cel` expression |

```yaml
kind: Ui.CollectionEndpoint
metadata: { name: authorsEndpoint }
collection: !ref authors
basePath: /api/authors
```

Whatever serves `basePath` speaks
[the collection contract](https://hub.telo.run/module/oci/ghcr.io/telorun/data-model/).

## Who reads an endpoint

A screen names a [source](collection-source.md); anything that only reads
another collection's records names its endpoint:

- a source's [`relations`](collection-source.md#relations), one `endpoint` per
  related property;
- a [`Ui.CollectionOptions`](field-kinds.md#option-sources), as `endpoint`;
- a source whose collection is also listed or edited, as `basePath: !ref …`,
  so the address is written once.

A collection that is both pointed at and listed declares its address once, as
an endpoint, and its source reads it:

```yaml
kind: Ui.CollectionEndpoint
metadata: { name: authorsEndpoint }
collection: !ref authors
basePath: /api/authors
---
kind: Ui.CollectionSource
metadata: { name: authorsSource }
collection: !ref authors
basePath: !ref authorsEndpoint
```

A source at an `endpoint` slot is `REFERENCE_KIND_MISMATCH`: a source can
point at other collections, an endpoint cannot, and that is what keeps the
loop out of start-up order.

A kind narrowing `collection` to a kind extending `DataModel.Collection`
extends this one.

## A templated base path

A collection served under another record — a runner's commands — is addressed
by a template whose `{name}` segments `pathParams` fills from the page's
[`params`](page.md#params) or `query`; an endpoint has no row.

```yaml
kind: Ui.CollectionEndpoint
metadata: { name: runnerCommands }
collection: !ref commands
basePath:
  path: "/api/runners/{name}/commands"
  pathParams: { name: !cel "params.name" }
```

- Every `{name}` has exactly one entry in `pathParams` and every entry names a
  `{name}` (`PATH_PARAMETER_UNBOUND`, `PATH_PARAMETER_UNUSED`). A read of a
  variable a page placing the endpoint lacks is `CEL_UNKNOWN_FIELD` naming
  that page, through the listing, source or relation placing it.
- The browser resolves the template as it resolves an
  [address](nodes.md#addresses). A value that holds nothing sends no request,
  and the node reading it draws its `failure`.
- Invalidation matches the resolved path: a write under
  `/api/runners/a/commands` reloads runner `a`'s listing and not runner `b`'s.

## A computed base path

An endpoint's `basePath` may be one expression, such as
`!cel "variables.base"`, resolved when the application starts. A source does
not accept one at `basePath`: it names an endpoint holding the expression
instead (`REF_SLOT_COMPUTED`).

## Reloading

A write, a delete, a row action, `notifyChanged(basePath)` and a mutation's
`invalidates` resolving to the endpoint's path reload every listing and picker
over it, and every facet request over it — whether the address is written on
the endpoint or on a source reading it: the specs a renderer receives carry
the resolved `basePath` either way.

What a renderer receives as `basePath` — on a listing, a form, a filter bar
and an option source — is the literal string, or `{ path, pathParams }` with
`path` the template and each parameter a binding. A literal written on a
source and the same one behind an endpoint deliver identical specs.

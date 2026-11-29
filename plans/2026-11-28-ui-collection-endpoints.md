---
status: draft
priority: medium
depends-on: [2026-11-27-ui-browser-cel.md]
packages: [analyzer/nodejs, modules/data-model, modules/crud, modules/ui, modules/ui-react, modules/crud-ui, examples, starters, apps/hub, apps/authoring-agent, docs]
refinement: not-started
---

# Collection sources without presentations

## Problem

A listing, a filter bar and a form accept only a `Ui.CollectionPresentation`, whose one required field is a `Ui.CollectionSource`. Its purpose is `relations`: how the records a property points at are read, labelled and searched. Without relations it says nothing its source does not: of the 15 presentations in the shipped examples and starters, 13 only pass a source through.

```yaml
kind: Ui.CollectionPresentation
metadata: { name: todosPresentation }
source: !ref todosSource
```

The kind exists because relations form loops. Employees point at their manager, and employees and departments point at each other. A source holding a reference to another source would make that loop a startup dependency, which is refused. A mandatory second kind is not the only way to break it.

How a record is named is also written on the wrong side. "An author is shown by its name" is a fact about authors, but every collection pointing at authors states it again, and two of them can disagree.

Last, a relation's `source` and `CrudUi.Admin.source` declare no `params` / `query` region, so a misspelled page variable in a templated related address is not refused through them.

## Constraints

None.

## Surface

**Added**

- `Ui.CollectionEndpoint` — kind, `{ collection, basePath }`: a collection at an address; exported and extensible.
- `Ui.CollectionSource.relations` — map keyed by a property the collection declares a relation for.
- `Ui.Relation` — exported shape of one entry: `endpoint` (required), `label`, `hint`, `to`, `search`, `pageSize`.
- `source` — key on `Ui.Listing` and `Ui.Filters`, and `record.source` on `Ui.Form`; each takes a `Ui.CollectionSource`.
- `Ui.CollectionOptions.endpoint` — the `Ui.CollectionEndpoint` options are read from.
- `DataModel.Collection.label` — optional: the property naming a record; part of the published reading and inherited by `Crud.Collection`.
- `DATA_MODEL_LABEL_UNKNOWN_PROPERTY` / `ERR_DATA_MODEL_LABEL_UNKNOWN_PROPERTY` — `label` names no property of `model`.
- `DATA_MODEL_LABEL_UNSUPPORTED` / `ERR_DATA_MODEL_LABEL_UNSUPPORTED` — `label` names a property holding an object or a list.
- `CRUD_COLLECTION_LABEL_NOT_LISTED` / `ERR_CRUD_COLLECTION_LABEL_NOT_LISTED` — `schemas.list` omits the `label` property.
- `UI_RELATION_LABEL_UNDECLARED` / `ERR_UI_RELATION_LABEL_UNDECLARED` — a relation writes no `label` and its target collection declares none.
- `UI_SOURCE_ENDPOINT_MISMATCH` / `ERR_UI_SOURCE_ENDPOINT_MISMATCH` — a source's `basePath` names an endpoint of another collection.
- `UI_COLLECTION_PRESENTATION_REMOVED` — migration declared by `ui`.
- `CRUD_UI_ADMIN_RELATIONS_MOVED` — migration declared by `crud-ui`.

**Changed**

- `Ui.CollectionSource.basePath` — a literal, a template, or a `Ui.CollectionEndpoint` (`!ref` or inline). A wholly computed `basePath: !cel …` on a source becomes `REF_SLOT_COMPUTED`; an endpoint accepts one.
- A relation's `label` — optional; omitted, the target collection's `label`.
- `search` of a relation and of `Ui.CollectionOptions` — omitted, what the viewer types is sent as `search=<text>` where the target declares `query.search`.
- `Ui.OptionSourceSpec.search` (wire) — `{ type: filter, property, operator }` or `{ type: text }`.
- `UI_RELATION_UNDECLARED`, `UI_RELATION_TARGET_MISMATCH`, `UI_RELATION_SEARCH_NOT_ACCEPTED`, `UI_WRITE_SHAPE_MISMATCH` (its update half), and their `ERR_` twins — reported for `Ui.CollectionSource`.
- `UI_SOURCE_FILTER_NOT_ACCEPTED`, `UI_OPTION_SEARCH_NOT_ACCEPTED`, `UI_OPTION_VALUE_NOT_FILTERABLE` on `Ui.CollectionOptions` — judged through `endpoint`.
- `x-telo-resource-rules` / `x-telo-referrer-rules` — a `resolve:` or `resolveSelf:` pointer follows a `$ref` to a named shape, as if the shape were written inline.
- `CEL_UNKNOWN_FIELD` — also reported for a page variable read in a templated address reached through a relation's `endpoint`, a source's `basePath` endpoint or `CrudUi.Admin.source`.

**Removed**

- `Ui.CollectionPresentation`.
- `Ui.Relations`.
- `presentation` on `Ui.Listing` and `Ui.Filters`, and `record.presentation` on `Ui.Form`.
- `Ui.CollectionOptions.source`.
- `CrudUi.Admin.relations`.

## Solution

**One rule for authors.** A screen names a source. Anything that only reads another collection's records names its endpoint.

**A source is what a screen works on**: the collection, its address, and how the records it points at are shown. Adding a first relation edits that one declaration; every screen over it follows. A plain application declares no endpoint.

**An endpoint is an address that points at nothing but its collection.** It is today's `Ui.CollectionSource` under a narrower name. Relations, option sources and other sources can all reference it, and it never leads back, so a self relation and a mutual pair both start. Its `basePath` may be a literal, a template over the page's `params` and `query`, or computed. A collection that is both listed and pointed at declares its address once as an endpoint, and its source writes `basePath: !ref <endpoint>`. That source still writes `collection`, so every rule reads one path, and `UI_SOURCE_ENDPOINT_MISMATCH` holds the two together.

**A record's name belongs to its collection.** `label: name` on a collection is the default wherever it is pointed at. A relation may override it with an expression over `row`. `hint`, `to` and `pageSize` have no default on the target: they depend on where the relation is drawn. Search follows the same order: the relation's own pair, else the target's `query.search`, else none.

**Typing.** In a relation entry `row` is typed from `endpoint/collection/model`. `params` and `query` regions are declared on `basePath`, each `endpoint` slot and `CrudUi.Admin.source`, so each is typed from the page placing it, one level deep.

**`crud-ui`.** `CrudUi.CollectionSource` keeps narrowing `collection` to `Crud.Collection` and inherits `relations` and the widened `basePath`. `CrudUi.Admin` hands its `source` to the listing and the filter bar directly.

**Migration.** `ui` and `crud-ui` rewrite published manifests at load and through `telo migrate`:

| Written today | Becomes |
| --- | --- |
| `presentation` on a listing or filter bar, `record.presentation` on a form | `source`, `record.source` |
| a presentation, inline or named, exported ones included, whose source is inline or in its module | a `Ui.CollectionSource` in place, under its own name, with the source's `collection` and `basePath` |
| a relation's `source`, `Ui.CollectionOptions.source` | an inline `endpoint` with that source's `collection` and `basePath` |
| `CrudUi.Admin.relations` | `relations` of an inline `source` |
| a library input of the kind | retyped to `Ui.CollectionSource` |
| a source that is another module's or a library input | `MIGRATION_FAILED`, rewritten by hand |
| a template body computing a presentation's `source` | `MIGRATION_FAILED` until its module is republished |

The last row is what an application meets when it combines the new `ui` with a published `crud-ui`; both modules release together. A third-party library whose kind schema names `Ui.CollectionPresentation` must be republished.

## Complete example after the change

```yaml
# Plain: no relation points at todos.
kind: Ui.CollectionSource
metadata: { name: todosSource }
collection: !ref todos
basePath: /api/todos
---
kind: Ui.Listing
metadata: { name: todosListing }
source: !ref todosSource
model: !ref Todo
---
kind: Ui.Form
metadata: { name: todoForm }
model: !ref TodoDraft
record: { source: !ref todosSource, key: !cel "data.id" }
initialValues: !cel "data"
---
# Related: posts → authors. `authors` declares `label: name` and `query.search`.
kind: Ui.CollectionEndpoint
metadata: { name: authorsEndpoint }
collection: !ref authors
basePath: /api/authors
---
kind: Ui.CollectionSource
metadata: { name: authorsSource }
collection: !ref authors
basePath: !ref authorsEndpoint
---
kind: Ui.CollectionSource
metadata: { name: postsSource }
collection: !ref posts
basePath: /api/posts
relations:
  authorId: { endpoint: !ref authorsEndpoint, hint: !cel "row.email" }
---
# Self and mutual: employees → manager, employees ⇄ departments.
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

## Decisions

- **A referenced endpoint, not a URL on the relation.** Nothing relates a bare path to a route: a wrong one that answers shows raw keys with no error, a copy that drifts also stops refreshing after a write, and a rename is a search and replace.
- **Not a reference from source to source.** As a dependency it refuses employees ⇄ departments with `DEPENDENCY_CYCLE`. As a declaration read it yields neither a computed `basePath` nor delegated `pathParams`.
- **Not an optional presentation beside the source.** Every rule would need two paths, and a screen on a bare source would silently show keys.
- **Not relations on each screen.** The listing, bar and form would each restate them, and the one that forgets shows keys.
- **`relations` is never implied by the collection.** A collection served at two addresses has no single answer, and choosing the only endpoint in sight would change meaning when a second is declared. An unpresented relation is shown, filtered and entered by key.
- **`label` is a property name, not an expression.** `data-model` knows no renderer; a computed name is the relation's override.
- **`label`, not `title`.** Relations and option sources already use the word for this; `title` names a schema or a page.
- **`Endpoint`.** It is the established word for where something is reached. "Resource", used elsewhere for a collection with its screens, means every declaration in Telo.
- **No deprecated twin.** The migration converts every spelling it can read; keeping the old kind would keep two slots on every screen.
- **`Ui.OptionSource.label`, `value` and `model` stay required.** The abstract also covers options that come from no collection.

## Verify

- Every manifest of the example checks and boots; the self and mutual relations report no `DEPENDENCY_CYCLE`.
- A literal `basePath` and the same one behind an endpoint deliver byte-equal listing, filter and form specs.
- A relation with no `label` over `label: name` delivers the same option spec, its source location aside, as `label: !cel "row.name"`; with neither, `UI_RELATION_LABEL_UNDECLARED`, and the twin fails a run.
- `authorId: { endpoint: !ref departmentsEndpoint }` is `UI_RELATION_TARGET_MISMATCH`; an authors source with `basePath: !ref departmentsEndpoint` is `UI_SOURCE_ENDPOINT_MISMATCH`; a source at an `endpoint` slot is `REFERENCE_KIND_MISMATCH`.
- `basePath: !cel "variables.base"` is refused on a source with `REF_SLOT_COMPUTED`, and checks and boots on an endpoint.
- A picker over a collection with `query.search` requests `?search=…`; with a written pair, `?name.contains=…`; with neither, it draws no search input.
- A crud collection whose `label` is missing from `schemas.list` is refused by check and at start.
- A page is refused for a path variable its own source or that source's endpoints read, and not for one only a source two relations away reads.
- A write under an endpoint's path reloads every listing and picker over it.
- Adding a relation to the showcase's posts source changes no screen declaration, and each listing, bar and form over it shows the label.
- A rule reading through a shape reached by `$ref` gives the verdict it gives with the shape inline.
- Each migration row has a fixture: the rewritten manifest checks and boots, `telo migrate` writes it, and the two failing rows report `MIGRATION_FAILED` at the author's line or `imports:` entry.

## Bookkeeping

- **Documentation:** remove `collection-presentation.md`; add `collection-endpoint.md`; update `collection-source.md`, `listing.md`, `filters.md`, `form.md`, `field-kinds.md` and the `ui` README; the data-model and crud docs; crud-ui `admin.md`; the resource-rule and referrer-rule guides.
- **Guides:** the hub `build-ui` guide within its size bound, the authoring primer, `modules/CLAUDE.md`, `analyzer/nodejs/CLAUDE.md`, the root `CLAUDE.md` where it names the rules' `resolve:`.
- **Ledger:** extend "Filter and pick by related record".
- **Manifests:** every example, starter and fixture moves to the new spelling; the showcase's posts and employees show the default label and search.
- **Plans:** page sets (`presentation` → `source`, with `relations` on the source) and inline edits (`presentation` → `source`) are updated in this change.
- **Release:** `telo release floor`; `Added` fragments, stating the break, for `analyzer`, `data-model`, `crud`, `ui`, `ui-react` and `crud-ui`.

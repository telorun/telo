# Changelog

## 0.48.0 - 2026-12-31
### Added
* Breaking: this version needs the telo release it ships with, because the modules it imports do; upgrade telo before upgrading this module.

## 0.47.0 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.45.0 - 2026-12-21
### Added
* A Crud patcher sets a property to the update shape's default: where it declares one.
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.42.0 - 2026-12-07
### Added
* A shape slot that is an inline declaration (or reference) of a derived data-shape kind is read as the shape it stands for.
* `Crud.Collection` inherits `label`, the property naming a record, and refuses a `label` that `schemas.list` omits as CRUD_COLLECTION_LABEL_NOT_LISTED, at check and at start.
* Docs and README examples declare each port's protocol (protocol: http), and the testing guidance supplies port 0 and reads status.ports.

## 0.41.0 - 2026-11-29
### Added
* Requires the telo release that resolves the viewer's time zone, which the HTTP server it builds on now needs.

## 0.40.0 - 2026-11-27
### Added
* Requires the telo release that checks an HTTP route's request and response schemas before the app runs, as the http-server module it is built with does: an older telo no longer selects this version.

## 0.39.0 - 2026-11-24
### Added
* Crud.Api serves PATCH <prefix>/{id} (operationId update<Singular>), a JSON Merge Patch (application/merge-patch+json, which the server reads with no contentTypeParsers entry) that sets the properties it names, clears those it holds null for and leaves the rest, answering 200 with the stored record; the merged record is held to the update shape, so clearing a required property is a 400 required issue and an unknown member a 400 additionalProperties. Read-one and every write answer carry a strong ETag, and PATCH, PUT and DELETE honour If-Match inside the write's own transaction with the row read under its write lock, answering a stale validator with 412 (ERR_CRUD_PRECONDITION_FAILED). The PUT route stays as operationId replace<Singular>, now outside the collection contract, so the operationId update<Singular> names the merge. Crud.Collection still requires list, create and update, create and update now also declared by DataModel.Collection. The delete route is now rendered through the connection dialect and runs on PostgreSQL as well as SQLite.

## 0.37.0 - 2026-11-12
### Added
* Crud.Reader is exported: it lists a DataModel.Collection over a table or one fixed SELECT with joined or computed columns, through the same list contract as Crud.Api, with a `scope` input that fixes property values no client can filter by or widen. A reader names its collection instead of a model, and its row and query default from it.

## 0.36.0 - 2026-11-09
### Added
* The list route answers `search=<text>` on a collection that declares `query.search`: a row matches when any declared property contains the text, ignoring case, together with the other filters, and a facet request counts under the search too. A collection that declares none refuses `search` as any undeclared parameter.
### Fixed
* `requires.telo` now holds the measured floor, raised to the highest floor among the workspace modules this module imports.

## 0.35.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.34.0 - 2026-11-04
### Added
* Declares lang: en, so the module's one text (the list request refusal) is written in a known language and an English application is no longer warned that it lacks a translation.

## 0.33.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.33.0 - 2026-11-01
### Added
* Breaking: `Crud.Model` is now `Crud.Collection` and `Crud.Resource` is now `Crud.Api`, whose `model` key becomes `collection`; the `CRUD_MODEL_*` rules (and `ERR_CRUD_MODEL_*`) are renamed `CRUD_COLLECTION_*`. A collection extends `DataModel.Collection`: `schemas.read` is replaced by its `model`, leaving `schemas: { list, create, update }`, its `key` is always `id`, and its filter and sort rules are the data model's. It now requires `table`, the `Sql.Table` its records are stored in, and the API's `table` is removed, its schema refusing any undeclared key. A collection refuses a property with no snake_case column (`CRUD_COLLECTION_PROPERTY_UNKNOWN_COLUMN`), a table whose primary key is not `id` (`CRUD_COLLECTION_TABLE_KEY_NOT_PRIMARY`) and a relation the foreign key on its column contradicts (`CRUD_COLLECTION_RELATION_FOREIGN_KEY_MISMATCH`), before the app runs and at start. The list route answers a facet request (`facet=<property>`, each present value with its count under the filters, paged by `limit` / `cursor`) and the `absent` filter (`<property>.absent=true|false`). `Crud.Ui` is removed: the admin screen moves to the `crud-ui` module, and `crud` no longer imports `ui`.

## 0.31.0 - 2026-10-25
### Added
* A list query the reader refuses is answered as a 400 problem (application/problem+json) with code ERR_CRUD_QUERY_INVALID, the declared detail The list request is not valid., and data.issues, one { pointer, keyword, params } per refused parameter with its pointer under /query. Breaking: the hand-written ValidationError envelope and its details[] are gone, and the reader's error data carries issues instead of details.

## 0.29.0 - 2026-10-23
### Added
* Crud.Ui's generated filter bar now carries its kept fields in its state, following ui's shared state record; nothing it generates changes otherwise.
### Fixed
* The create and edit openers' afterSubmit description now says again returns the form to the values a new record starts from, rather than emptying it.
* The documented UiReact.App examples declare the words: the application now requires.
* The documented UiReact.App examples list their pages as Ui.Page.

## 0.27.1 - 2026-10-13
### Fixed
* The README's application example no longer binds its server to 127.0.0.1, which made it unreachable in a container or a runner session.

## 0.24.0 - 2026-10-08
### Added
* Crud.Model: a record's shape for each operation, as four named shapes - schemas.read, schemas.list, schemas.create and schemas.update - shared by Crud.Resource and Crud.Ui. A create body is validated against create and an update body against update; read-one and both writes answer in the read shape, and each list row holds the list shape, while a list is filtered and sorted by what the model's query declares, typed by read. POST and PUT answer with the stored record, taken from the write itself: the id the table assigned and every value it filled in. PUT replaces the columns the update shape declares and leaves every other column as it was. The create route is rendered through the connection's dialect and names only the columns its shape declares. The generated OpenAPI document states each operation's shape, and the id path parameter takes the type read declares. Six rules relate the shapes, each reported by telo check as RESOURCE_RULE_VIOLATED and refused when the model is created as the same name prefixed ERR_: CRUD_MODEL_KEY_UNDECLARED, CRUD_MODEL_KEY_WRITABLE, CRUD_MODEL_WRITE_SHAPE_OPEN, CRUD_MODEL_PROPERTY_NOT_READABLE, CRUD_MODEL_PROPERTY_TYPE_DIFFERS and CRUD_MODEL_UPDATE_REQUIRES_OPTIONAL. A seventh, CRUD_MODEL_FILTER_RESERVED_NAME, refuses a declared filter by a property named limit, cursor or sort, or beginning _telo: a filter is sent under its property's name, and those are the list route's own parameters. Crud.Ui draws the table from list and the filter bar from read, the create form from create and a separate edit form from update. BREAKING: model on Crud.Resource and Crud.Ui takes a Crud.Model, no longer a Telo.JsonSchema - declare the four shapes and name the model. BREAKING: id is declared, required in the read and list shapes and absent from the write shapes; it was implicit. BREAKING: POST and PUT answer with the stored record instead of echoing the request body. BREAKING: a write needs INSERT / UPDATE ... RETURNING (SQLite 3.35 or later, PostgreSQL). BREAKING: a response is validated against its shape, so a stored row the shape refuses is a 500 naming the property; a column holding NULL whose property declares listed values without null is read as a typed property is - left out where optional, the empty value of its listed type where required - instead of null.
* Crud.Model declares the filters and sorts its list accepts, in a required query block: query.filters, each a property with one operator, and query.sort. Breaking: every Crud.Model must add query (empty lists accept none), and the list route refuses whatever it does not declare with a 400 naming the parameter. A filter whose property and operator are not a declared pair answers 'is not a filter this collection accepts', replacing the unknown-property, unknown-operator and operator-does-not-apply messages; a sort by an unlisted property answers 'is not a property this collection sorts by'. id is no longer filterable or sortable unless declared; reading one record by its key is unaffected. Four rules hold query within the read shape: CRUD_MODEL_FILTER_UNKNOWN_PROPERTY, CRUD_MODEL_FILTER_OPERATOR_UNSUPPORTED, CRUD_MODEL_SORT_UNKNOWN_PROPERTY and CRUD_MODEL_SORT_UNSUPPORTED. Crud.Model is a Ui.Collection, and Crud.Ui shows exactly the declared filters and sortable columns instead of one filter per scalar property.
* Crud.Ui takes three optional keys that say how the generated screen behaves: `filters` is the filter bar's whole policy (what is on show, placement, controls, when a change applies, the summary, where state is kept), and `create` / `edit` each hold the `surface` their form opens in, `afterSubmit` and `unsaved`. Each is passed on as written to the generated bar and table, so a key left out takes their default and Crud.Ui declares none of its own; a wrong key, value or kind is reported at the Crud.Ui that wrote it.
* Crud.Ui writes its table create and edit in the object form the ui module now requires ({ form: ... }); the generated screen is unchanged. BREAKING for an ejected screen: a hand-written Ui.Table copied from the expansion listing must change create: !ref <form> and edit: !ref <form> to create: { form: !ref <form> } and edit: { form: !ref <form> }.
* The list route is a collection: limit (1-100, default 25), an opaque stateless cursor, a one-property sort with nulls last and id as tiebreaker, and filters by equality, contains, gt / gte / lt / lte and in, each read by the property's model type; limit, cursor and sort are typed in the request schema, and a bad query is the 400 request-validation envelope naming the parameter. Crud.Ui adds a filter bar, table and create / edit form over a model and a base path, and expands into hand-writable Ui.Filters, Ui.Table and Ui.Form. Every route returns values in the model's declared JSON types, so a boolean is true / false on SQLite; both read routes and the update route run through the connection's dialect. Requires telo 0.112.0 or newer (requires: telo: ">=0.112.0"). BREAKING: GET on the collection answers { rows, total, next } instead of a bare array, and returns at most 100 rows per request. BREAKING: PUT replaces the row instead of updating the columns present - its body is a whole record validated against the full model, as a POST body is, and a property it leaves out is set to NULL; a body missing a required property is a 400 naming it. A write body holds the properties that have a value: a null at a typed property, like a value of another JSON type, is a 400 naming the property, so a property is cleared by leaving it out. BREAKING: a read returns a record valid against the model, on read-one and in every list row, so the record read (less id) is accepted when sent back. A column holding NULL is no longer always null: it is null where the property admits null (its type lists "null", or it declares no type), left out of the record where the property is optional, and the type's empty value where it is required ("" for string, 0 for integer / number, false for boolean, [] for array, {} for object). The empty value is the type's alone and may not satisfy a further constraint on the property (minLength, enum, minimum). A client that tested a cleared property against null must test for its absence.

## 0.23.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.16.0 - 2026-09-10
### Added
* A template body now has ONE reference spelling: every `resources:` entry is named by a literal and every dispatch slot is a `!ref` to one. The `{ kind, name }` object form and the CEL-computed entry name it existed to reach are removed — each template instance owns its children in a child context of its own, so a per-instance suffix bought nothing, while a `!ref` is looked up verbatim and so could never name such an entry. `crud` and `sql-repository` are rewritten to it. `http-client` drops the raw-manifest fallback in `Http.Request`: a client is resolved through `ctx.resolveRef` like every other slot, so a reference that does not resolve says so instead of being explained as a rule about scopes. `assert` gains `Assert.Manifest.expect.runFails`, which runs the manifest as well and asserts it fails — pinning a static verdict to the runtime one in a single test.

## 0.9.0 - 2026-08-09
### Added
* metadata.name is now CRUD, so the module contributes its kinds under the `CRUD.<Kind>` canonical prefix instead of `crud.<Kind>` — a name rather than a slug, in the PascalCase form the manifest grammar asks for. Importers are unaffected: a kind is always written through the import alias the consumer picks (`<Alias>.<Kind>`), and the `exports.kinds` list is unchanged. Only a manifest that names the canonical `<module>.<Kind>` form directly — a legacy bare-string `x-telo-ref`, or a diagnostic matched by its text — sees the new prefix.## 0.8.0 - 2026-08-08
### Added
* Every `x-telo-ref` slot now declares what this module does with the target: `use: dependency` (held and read), `call` (control transfers during the invocation and returns), `detached`, `trigger.inbound`, `trigger.consumer`, or `schema` for a slot that only names a shape. Slots that accepted `Telo.Invocable | Telo.Runnable` through an `anyOf` now say `Telo.Executable`, the new built-in parent of both. Wiring manifests are unchanged — this is schema metadata, and it is what lets `telo check` answer whether control reaches a referenced resource, and when.## 0.7.0 - 2026-07-31
### Added
* Data shapes are declared with the kernel built-in `Telo.JsonSchema` instead of `Type.JsonSchema`, so the module no longer imports `std/type` to describe its own contracts. Identical behaviour; `Type.JsonSchema` still resolves for anyone who prefers it, though the `type` module is now deprecated.## 0.6.0 - 2026-07-27
### Added
* Reference slots name their target as an alias-qualified kind (`<Alias>.<Kind>`, `Self.<Kind>`, `Telo.<Kind>`) instead of the `<namespace>/<module>#<Kind>` identity string, so a constraint resolves through this module's own `imports:` map and stays pinned to the version it imports. `metadata.namespace` is dropped — a module's location is the ref it is published under, never anything it declares about itself.## 0.5.1 - 2026-07-27
### Fixed
* Rewrite the library and kind descriptions for the hub's semantic search: each one now states what it does in a single paragraph, without kind names, references to the modules that implement it, or wording that only made sense against the module's history. Kinds that carried no description at all now have one. The README is corrected alongside: reference and CEL syntax the analyzer no longer accepts, unpinned version tags, and examples that named fields or kinds that do not exist.
Declare `metadata.categories` — the domain labels the hub groups its browse view by and the editor filters its resource picker with.## 0.5.0 - 2026-07-19
### Added
* Declare repository and license in module metadata, published as org.opencontainers.image.* annotations on OCI.## 0.4.0 - 2026-07-12
### Added
* Describe exported resource kinds via metadata.description for semantic discovery.## 0.3.0 - 2026-06-23
### Added
* Add a required `model` (a `Type.JsonSchema`) to `Crud.Resource` that validates request bodies — POST against the full schema, PUT against a partial where nothing is required.
* Add `singular`/`plural` names to `Crud.Resource`. `table` now defaults from `plural` and the item path parameter from `<singular>Id` (overridable via `idParam`, renaming only the URL parameter — the PK column stays `id`); the generated OpenAPI operations are named from the singular/plural nouns and tagged with `plural`.
* Translate between camelCase model properties and snake_case database columns — writes map `dueDate` → `due_date`, reads alias `due_date AS dueDate` so responses stay camelCase. `Crud.Resource` now builds its SQL directly (no longer via `sql-repository`).## 0.2.0 - 2026-06-20
### Added
* New module `std/crud`. `Crud.Resource` is a single declarative Telo.Mount that exposes a full REST CRUD API (list / read / create / update / delete) over a SQL table — point it at a `Sql.Connection` and a table, then mount it on an `Http.Server`. Purely templated: it composes sql-repository's SQL handlers with an http-server `Http.Api` via the new `mount:` template dispatch, no controller code.## 0.1.0

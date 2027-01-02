# Changelog

## 0.21.0 - 2027-01-02
### Added
* `CrudUi.Admin` takes `delete`, offering a confirmed delete on each record.
  - Breaking: no delete is offered unless written; add `delete: true` to keep it.

## 0.19.0 - 2026-12-29
### Added
* Its screens and docs write page nodes as `ui` kinds (`Ui.Value`, `Ui.QueryView`, `Ui.NavigationPage`), so they need the `ui` release that declares them.

## 0.18.0 - 2026-12-26
### Fixed
* The documented application example holds its page in a `Ui.PageRouter`, as `UiReact.App` now requires.

## 0.17.0 - 2026-12-21
### Added
* Breaking: its drawn kinds are `Telo.Component`s, placed as before and refused as a step, boot target or route (REFERENCE_KIND_MISMATCH).
* `CrudUi.Admin.filters` takes `fields`, `search`, `presets` and `policy`: write `placement`, `apply` and `state` under `filters.policy`, or run `telo migrate`.
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.15.0 - 2026-12-13
### Added
* An inline field in a layout written at a `CrudUi.Admin`, or in a named layout it references, is forwarded with it and judged against the collection's update shape: `telo check` reports one the shape does not declare, or whose control its property cannot be entered with, at the entry, naming the listing that calls it, and the listing refuses it again when first read.

## 0.14.0 - 2026-12-07
### Added
* CrudUi.Admin no longer takes `relations`: write them on its source, a CrudUi.CollectionSource, which inherits `relations` and a `basePath` that may be a path template or a collection endpoint. The admin hands its source straight to the listing and the filter bar, and a page variable read in the source's templated address is checked against the page placing the admin. Breaking: an admin written with `relations` is rewritten at load (CRUD_UI_ADMIN_RELATIONS_MOVED) into an inline source, and `telo migrate` writes it back.

## 0.13.0 - 2026-12-05
### Added
* CrudUi.Admin takes size, a Ui.Size forwarded to its listing and its filter bar; omitted, the application's defaults decide.
* Republished over the new `ui`, whose date range surface changed: `CrudUi.Admin` itself is unchanged, and its filter bar still derives plain filters only.

## 0.12.0 - 2026-11-29
### Added
* CrudUi.Admin follows the ui module's delegated vocabulary: its create, edit, layout and press regions bind their roots at delegated sites, and the documents it generates carry delivered expressions.
* Requires the telo release that resolves the viewer's time zone, which the HTTP server it builds on now needs.
* The last published version, which pins ui 0.17.0, now stops reading at the telo release this change ships in, through a restrictions: entry: that ui declares an accessor-template field the new telo refuses when the kind registers. An application importing it moves to the new release of the module.

## 0.11.0 - 2026-11-27
### Added
* CrudUi.Admin tests and docs follow the mutation vocabulary of ui: a board move names a Ui.Mutation the application declares, and an admin whose create page is a record form can go to the new record with an onSuccess effect over result.id, since the collection now answers a POST with the stored record.
* Requires the telo release that checks format: path-template, as the ui module it is built with does: an older telo no longer selects this version.

## 0.10.0 - 2026-11-24
### Added
* CrudUi.Admin no longer generates forms: its create and edit are Ui.Press values forwarded whole to the listing, so each points at a page the application declares (a Ui.OpenPage to a page holding a Ui.Form with record), and the previous { surface, afterSubmit, unsaved } objects are refused. An omitted create draws no create button. There is no migration, since a composite cannot add routes: write the create and edit pages and press them from the admin.

## 0.9.0 - 2026-11-22
### Added
* The admin docs draw reads with the `query` node over a `Ui.Query`, and the module requires the telo release the `ui` module it imports needs.

## 0.8.0 - 2026-11-19
### Added
* `CrudUi.Admin.press` says what pressing a record does — `{ to, label }`, the `ui` module's press — and is handed to the admin's listing whole, its `row` one record of the collection's list shape as a layout's is. With `press` written, editing a record is its edit button; without it, pressing a record opens the edit form as before. Related records' `relations` entries take `to` where they took `href`.

## 0.5.0 - 2026-11-09
### Added
* Breaking: the `filters` policy takes `show`, `controls` and `summary` on its `placement` instead of beside it, following `ui`; a bar over a collection declaring `query.search` gains a search.
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.4.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.2.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.2.0 - 2026-11-01
### Added
* New module: CrudUi.CollectionSource is where a browser reads a Crud.Collection from, and CrudUi.Admin is an admin screen over one — a filter bar, a sortable paged listing, create and edit forms and a confirmed delete, generated from the collection's shapes. relations shows related records by name in the listing, the filter bar and the forms' pickers; filters, create, edit, paging, layout and compact are handed to the generated bar and listing as written, so the screen can be drawn as a table, cards, a board, a calendar, a timeline or a tree, with another layout below the breakpoint. The expansion is ordinary ui resources, and ejecting it renders the same page.

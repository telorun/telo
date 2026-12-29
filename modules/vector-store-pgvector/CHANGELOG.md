# Changelog

## 0.24.2 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.24.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.22.0 - 2026-12-13
### Added
* Re-exports the vector-store operations (Record, Match, Removal), so an application imports this module alone and writes them under its alias.

## 0.20.5 - 2026-11-22
### Security
* Refreshed locked dependency versions within their declared ranges, as part of a workspace-wide refresh that clears known security advisories.

## 0.20.2 - 2026-11-09
### Fixed
* `requires.telo` now holds the measured floor, raised to the highest floor among the workspace modules this module imports.

## 0.20.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.18.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.17.2 - 2026-10-23
### Fixed
* VectorStorePgvector.Store accepts a computed CEL integer for 'dimensions' and bounds vectors exactly as the same literal does; before, every vector was refused as the wrong length. A value no JS number holds exactly is refused at creation, naming the store.

## 0.16.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.15.0 - 2026-10-03
### Added
* A match now returns the true nearest rows the metadata filter admits: every match runs as an iterative HNSW scan in strict distance order, scoped to its own statement, so an entry the filter excludes never takes a match's place and a topK above hnsw.ef_search is met (a plain HNSW scan filtered only its first 40 candidates and could return fewer rows or none). Breaking: pgvector 0.8.0 or later is now required; start-up refuses an older extension, naming the installed version and the remedy (ALTER EXTENSION vector UPDATE after installing pgvector 0.8.0+). The connection must expose a kysely instance, as Postgres.Connection does.

## 0.11.0 - 2026-08-23
### Added
* Drops the retired `teardown()` from the surface: ai's model, image and embedding handle interfaces no longer declare it, and the run and vector-store-pgvector controllers no longer implement an empty one. Cleanup is what a controller returns from `init()` / `run()`. Nothing called these, so no behaviour changes; a third-party handle implementing `teardown()` simply has a method nobody invokes.

## 0.9.3 - 2026-08-16
### Fixed
* Controllers ship as one bundle per module, selected by PURL fragment, and a module-owned library is resolved at load through the import graph instead of being copied into each dependent's bundle. A shared source file compiled into two bundles was two module scopes, so state a module kept beside its instances silently became two of them.

## 0.9.1 - 2026-08-12
### Fixed
* Statements this store runs against Postgres now emit a `debug` log record each, plus records for transaction start, commit and rollback. The behaviour comes from `SqlConnectionBase` in the shared sql library, whose source is inlined into this module's bundled controller — so the published artifact changed without any file under this module changing. Bound parameters are never logged, so an embedding vector never reaches a log. Republished so an import pinned to this module resolves to bytes that match the shared library it was built from.## 0.9.0 - 2026-08-09
### Added
* metadata.name is now VectorStorePgvector, so the module contributes its kinds under the `VectorStorePgvector.<Kind>` canonical prefix instead of `vector-store-pgvector.<Kind>` — a name rather than a slug, in the PascalCase form the manifest grammar asks for. Importers are unaffected: a kind is always written through the import alias the consumer picks (`<Alias>.<Kind>`), and the `exports.kinds` list is unchanged. Only a manifest that names the canonical `<module>.<Kind>` form directly — a legacy bare-string `x-telo-ref`, or a diagnostic matched by its text — sees the new prefix.## 0.8.0 - 2026-08-08
### Added
* Every `x-telo-ref` slot now declares what this module does with the target: `use: dependency` (held and read), `call` (control transfers during the invocation and returns), `detached`, `trigger.inbound`, `trigger.consumer`, or `schema` for a slot that only names a shape. Slots that accepted `Telo.Invocable | Telo.Runnable` through an `anyOf` now say `Telo.Executable`, the new built-in parent of both. Wiring manifests are unchanged — this is schema metadata, and it is what lets `telo check` answer whether control reaches a referenced resource, and when.## 0.7.0 - 2026-08-01
### Added
* The controller now ships inside the module artifact as a bundle (pkg:telo/local/js) instead of being fetched from npm at load. Importing this module needs no npm registry at run time, and its version is a single number again: metadata.version. The kernel builds the controller from source while the module is a working copy, so a checkout needs no build step.## 0.6.0 - 2026-07-29
### Added
* Update controller @telorun/vector-store-pgvector to 0.4.0.## 0.5.0 - 2026-07-27
### Added
* Reference slots name their target as an alias-qualified kind (`<Alias>.<Kind>`, `Self.<Kind>`, `Telo.<Kind>`) instead of the `<namespace>/<module>#<Kind>` identity string, so a constraint resolves through this module's own `imports:` map and stays pinned to the version it imports. `metadata.namespace` is dropped — a module's location is the ref it is published under, never anything it declares about itself.## 0.4.1 - 2026-07-27
### Fixed
* Rewrite the library and kind descriptions for the hub's semantic search: each one now states what it does in a single paragraph, without kind names, references to the modules that implement it, or wording that only made sense against the module's history. The README is corrected alongside: reference and CEL syntax the analyzer no longer accepts, unpinned version tags, and examples that named fields or kinds that do not exist.
Declare `metadata.categories` — the domain labels the hub groups its browse view by and the editor filters its resource picker with.## 0.4.0 - 2026-07-27
### Added
* Update controller @telorun/vector-store-pgvector to 0.3.0.## 0.3.0 - 2026-07-19
### Added
* Declare repository and license in module metadata, published as org.opencontainers.image.* annotations on OCI.## 0.2.0 - 2026-07-18
### Added
* Update controller @telorun/vector-store-pgvector to 0.2.0.## 0.1.0

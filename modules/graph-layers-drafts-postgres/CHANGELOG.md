# Changelog

## 0.11.2 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.11.0 - 2026-12-21
### Added
* A table declared by this module accepts `collation` on a `text`, `varchar`, `char` or `citext` column, as the Postgres table kind does.
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.9.0 - 2026-12-13
### Added
* Re-exports the graph operations and the layering kinds this strategy supports, so an application imports this module alone and writes them under its alias.

## 0.7.0 - 2026-11-19
### Added
* Requires the telo release that applies library migrations, since the SQL module it imports now declares the `beforeMigrations:` → `prepare:` rename as a migration of its own.

## 0.6.2 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.6.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.4.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.2.0 - 2026-10-10
### Added
* New PostgreSQL module: the drafts strategy for layered knowledge graphs. NodeTable and RelationshipTable extend the engine's Table, taking the author's columns and adding the draft bookkeeping as internal columns with their indexes; LayersTable and DraftsTable are the two bookkeeping tables, of which the author names only the physical table; Node, Relationship and Store declare the types and one layer each, optionally built on an ordered list of base layers. A layer keeps one published row and at most one draft row per key, one open draft at a time - enforced by the database - and only its current revision. Changes are staged in a draft and published together, conditionally on the revision the draft stands on; conflicts are compared row against row, so two sides changing different properties of one key collide. A write that changes nothing the layer states advances no revision, and a read never writes. A table kind is held to its engine table's rules, restated on its own fields under the engine's codes, and reserves the graph_ prefix for column and index names in its schema. A merge or create of a key the store's view does not show - never stated, or hidden by the layer's own removal - stores the given properties plus the declared default of every other one.

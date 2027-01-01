# Changelog

## 0.21.0 - 2026-12-31
### Added
* A connection can end a read at a time limit, and groups instants stored as text and orders text the same as PostgreSQL.

  - `executeBoundedRead` interrupts a running read at its limit on Node, and on Bun everywhere but macOS.
  - Instants spelled with `Z`, an offset, no offset or as a date alone compare as instants; other text fails the query.
  - `renderCodePointCollation` compares text by code point whatever the column's collation.

## 0.20.3 - 2026-12-29
### Fixed
* An app using SQLite no longer aborts with `Assertion failed: (env) != nullptr` on Alpine and other musl systems when memory is garbage-collected.

## 0.20.2 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.20.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.
* Schema.ledger is evaluated at creation, so a library can name its ledger from a variable (ledger: !cel "variables.name").

## 0.18.1 - 2026-12-16
### Fixed
* On musl Linux the SQLite connection now opens with only musl's libc installed; a bare Alpine no longer fails with a missing libstdc++.so.6.

## 0.18.0 - 2026-12-13
### Added
* Re-exports the sql operations (Query, Command, Selection, Transaction), so an application imports this module alone and writes them under its alias.
* The connection's dialect classifies unique-index and primary-key violations (`isUniqueViolation`), so `@telorun/sql`'s `isUniqueViolation(connection, error)` answers for SQLite.
* The musl better-sqlite3 addons are now built by Telo with the C++ runtime linked in (modules/sqlite/scripts/build-musl-addons.mjs), so a musl Telo that has nothing but musl's libc opens a database; upstream's musl prebuilds named libstdc++.so.6. A native file may need nothing its platform's runtime does not itself need.

## 0.17.0 - 2026-12-07
### Added
* SQLite.Schema renders `textInList(expression, values)` as `IN (SELECT value FROM json_each(?))` with the list bound as one JSON text, so a list longer than SQLite's bound-parameter limit still runs.

## 0.16.0 - 2026-11-22
### Added
* Each staged source declares the package its files are a release of (`purl` in `sources:`), the identity a software bill of materials lists.
* The better-sqlite3 source declares the SQLite it links (`contains`, with its CPE), so the embedded code is named.
* The SQLite that better-sqlite3 embeds is declared with the commit of its tag version-3.51.3 in github.com/sqlite/sqlite, so telo audit and the hub check it against OSV by commit.
### Security
* Refreshed locked dependency versions within their declared ranges, as part of a workspace-wide refresh that clears known security advisories.

## 0.15.0 - 2026-11-19
### Added
* The module declares the rename of `beforeMigrations:` to `prepare:` itself (`SQL_BEFORE_MIGRATIONS_RENAMED`), so a manifest using the old key is migrated under any import alias, reported at its own line, and rewritten by `telo migrate`; it requires a telo release that reads library `migrations:`.

## 0.14.2 - 2026-11-09
### Fixed
* `requires.telo` now holds the measured floor, raised to the highest floor among the workspace modules this module imports.

## 0.14.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.14.0 - 2026-11-06
### Fixed
* Two connections to one database file inside one process (for example applications started with App.Instance) no longer fail with 'database is locked' when their writes overlap. A statement that finds the file locked now waits for up to 5 seconds between event-loop turns instead of blocking the thread in the driver, which had stopped the connection holding the lock from ever releasing it.

## 0.13.0 - 2026-11-04
### Added
* SQLite.Schema renders currentInstantPlus(duration) — the current instant shifted by a bound date modifier, in the same fixed-width UTC text to the millisecond, refusing a shift that leaves years 0000–9999 — and instantParameter(timestamp) — a bound Telo.Timestamp as that text, to the millisecond — and its skipLockedClause() is empty, since SQLite has a single writer.

## 0.12.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.12.0 - 2026-11-01
### Fixed
* A table whose foreign key references itself boots, and the slot's schema comment says why.
* Foreign keys are documented: the foreignKeys entry of SQLite.Table, and what SQLite allows of a key after its table is created.

## 0.11.0 - 2026-10-23
### Added
* File slots declare entry: file, so telo check refuses a directory wired where a file is wanted (HOST_PATH_ENTRY_MISMATCH) and the kernel refuses an existing directory there when the resource is created. Requires telo 0.121.0.
* The README shows a database kept in a durable directory (`file: !cel "resources.data.path.joinPath('app.db')"` over a `Telo.DurableDirectory` need) and states that SQLite is safe only on a `single-writer` one.

## 0.10.0 - 2026-10-10
### Added
* An engine Schema instance renders the current instant: SqlInstantSchema.currentInstant() answers the SQL expression for the moment the statement holding it runs, in the storage form of that engine's timestamp column - clock_timestamp() for a PostgreSQL timestamptz, fixed-width UTC text (YYYY-MM-DDTHH:MM:SS.sssZ) on SQLite, so a plain comparison of the column is chronological. A consumer recording database time writes instants only through it and refuses a schema instance without the member (rendersCurrentInstant). The sql code library also exports readInt64Column, which reads a 64-bit integer column exactly whether the driver hands it over as a number, a bigint or decimal text, readTimestampColumn, which reads a driver date or that fixed-width text, and what builds the fragments-and-values argument of a connection's executeTemplate: SqlFragments (statement text with a bound value in every gap), sqlComparison (one comparison over eq, ne, lt, lte, gt and gte, where a null value under eq or ne renders IS NULL or IS NOT NULL) and sqlWhere (the WHERE joiner). The PostgreSQL docs state which storage classes the driver does not return as the type a table projects - date, timestamp, timestamptz and interval as host objects, bigint and numeric as text - and that a consumer typed from the projection refuses them.
* Tables take 'internalColumns': a second column map, in the engine's own column vocabulary, for columns outside the row contract. The schema pass creates, compares, tombstones and reclaims an internal column exactly as a declared one, and an index or foreign key may name columns of either map; no contract typed from the table and no seed row sees one. 'columns' is still always written, and may now be the empty map beside a non-empty 'internalColumns' - a table with no row contract, which nothing typed from it can name a column of; an empty 'columns' alone, and an empty 'internalColumns', are schema violations. Three rules are the internal map's own, each reported by telo check and refused again at creation: SQL_COLUMN_DECLARED_TWICE (one name in both maps), SQL_INTERNAL_COLUMN_RENAME_FROM_SELF and SQL_INTERNAL_COLUMN_RENAME_SOURCE_STILL_DECLARED (an internal column renamed from itself, or from a column either map still declares).

## 0.9.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.8.0 - 2026-09-29
### Added
* An engine schema resource addresses the tables it lists for consumers: its instance renders the qualified, quoted name of a listed table from its own namespace and the engine's quoting (PostgreSQL qualifies with the schema's namespace, SQLite names the bare table), so a consumer reading or writing those tables no longer depends on the connection's search_path. Engine implementers add the new required member to their schema instance.
* SQLite.Connection enforces declared foreign keys on every host: under Bun, where they were not enforced, a write that violates one is now refused and its onDelete action now runs, as under Node.
### Fixed
* A primary-key or identity column now projects non-nullable, as the table creates it: 'nullable' defaults to false on such a column and to true on any other, and 'nullable: true' beside 'identity' is refused as it already was beside 'primaryKey'. A null written for a key column — a seed row, a derived contract such as a graph node key — is a 'telo check' error rather than a database error or, on an SQLite INTEGER PRIMARY KEY, a generated rowid.

## 0.7.0 - 2026-09-25
### Added
* The SQLite dialect supplies renderCurrentTimeMillis(), the database clock in epoch milliseconds (julianday-based).

## 0.6.0 - 2026-09-22
### Added
* Breaking: Connection `file` is `:memory:` or a Telo.HostPath: an absolute database path, usually read from a variable declared x-telo-type: Telo.HostPath, which resolves a relative value against the working directory. A relative literal is refused (HOST_PATH_RELATIVE) instead of being opened wherever the process happened to start. Requires telo >=0.98.0.

## 0.5.1 - 2026-09-19
### Fixed
* An application whose table has a text primary key can boot against its own database again. SQLite backs such a key with an implicit index, which introspection read back as a column-level unique flag the declaration never carried; the second boot diffed unique true to false, called it an in-place constraint change and refused. The application worked once and failed every time after.
* Binding a boolean now works on both drivers: SQLite has no boolean storage class, so `true`/`false` are bound as 1 and 0 — the same convention a declared column DEFAULT already renders. Previously bun:sqlite coerced the value while better-sqlite3 refused it ("SQLite3 can only bind numbers, strings, bigints, buffers, and null"), so the same manifest wrote the row under Bun and failed under Node.
* Two applications can boot against one database file. A schema pass opened a deferred transaction, and SQLite refuses the read-to-write upgrade immediately rather than running the busy handler, so the second application to start failed with 'database is locked' whatever timeout was set. The pass now takes the write lock up front, and both drivers set an explicit busy timeout.

## 0.5.0 - 2026-09-15
### Added
* Breaking: the controllers ship inside the module artifact and better-sqlite3's addon in per-platform native layers, instead of being installed from npm at load. On Node, a host needs linux (amd64, arm64, arm; gnu or musl), darwin (amd64, arm64) or windows (amd64, arm64) at Node 24 or 25; any other host fails with ERR_NATIVE_FILE_UNAVAILABLE naming the platforms the module ships. Bun keeps using bun:sqlite. Requires telo >=0.90.0.

## 0.4.0 - 2026-08-26
### Added
* 'beforeMigrations:' is now 'prepare:', named for what it is FOR — data preparation for a narrowing the reconciliation pass is about to attempt — which is what every refusal already tells the author to write. The old spelling still loads: a manifest migration rewrites the key, and nothing re-runs because the ledger stores the migration key alone.
* Declared enum types: a Sql.Enum abstract with Postgres.Enum and SQLite.Enum backends, listed by the schema that owns them in 'enums:', referenced from a column's 'type:', and projected into the row contract as an enum on either engine. A column naming an enum its schema does not list fails 'telo check'.
* Named check constraints ('checks:', keyed by constraint name, raw engine SQL;
PostgreSQL adds 'validate: deferred' for NOT VALID, SQLite emits them at create
time and refuses a later change), native table and enum renames ('renamedFrom:',
applied in a phase ahead of everything else and rewriting the ledger entry),
declared seed rows ('seeds:' with a durable 'key', typed against the table's own
columns and reclaimed under the ordinary policy when removed), and PostgreSQL
'extensions:' as a reconciled object. Removing a check is immediate — a dropped
constraint loses nothing — while a removed enum value is recorded and kept,
because no engine can drop one.

Seed keys are checked at 'telo check' in both directions: a key naming a column
the table does not declare, and a row supplying no value for one. Both were
previously decidable only at boot, against a real database — the position
SQL_INDEX_UNKNOWN_COLUMN already took one field over. A structured seed value is
serialized as JSON rather than stringified, which used to write '[object Object]'
into a jsonb column silently.

Whether a reconciliation phase may share a transaction is now the driver's
answer ('transactionalPhase'), not a PostgreSQL rule written into the shared
phase list. Renaming a table now carries its checks and seed rows to the new
ledger key — two hand-written lists of "what belongs to a table" had drifted, so
a rename tombstoned them and the seed-row reclamation later failed on every
boot. A ledger record that cannot be read is refused rather than treated as
absent, which had let a changed enum declaration pass while every existing table
went on enforcing the old values.

## 0.3.0 - 2026-08-23
### Added
* Controllers return their effects from `init()` / `run()` instead of implementing `teardown()`: each allocation is written beside the inverse that undoes it, and the runtime unwinds them last-in-first-out. A failure part-way through startup now recovers what it already allocated — a bound port releases the kernel hold and unregisters the routes, a connection that fails its health check destroys its pool — and the retry starts from a freshly constructed resource. Declares `requires: telo: '>=0.82.0'`, since an older runtime discards what a controller returns and would allocate nothing.

## 0.2.1 - 2026-08-21
### Fixed
* A foreign key's 'references.table' was read while the table resource was still being created, and the kernel replaces a reference with the instance it names only when that instance already exists — so on the pass where it did not, every cross-table foreign key failed with "'references.table' does not name a table". The target is now resolved to its DECLARATION, which carries the physical name whether or not the table has been constructed, so the slot needs no ordering edge.
* A SQLite table declaring a foreign key could be created once and never booted again. SQLite emits a key only as part of CREATE TABLE and reports it back unnamed, so the reconciler planned an ADD CONSTRAINT alongside the CREATE that already carried it, and every later boot read the table's own key as missing and refused to add what the engine cannot add. A driver now declares that its CREATE TABLE carries the keys, and an unnamed key is matched by its columns, target and referential actions instead of by name.

## 0.2.0 - 2026-08-20
### Added
* Table and Schema kinds: declare the table, not the DDL. The boot pass creates what is absent, applies imperative migrations before and after it, and records a removal instead of executing it — a tombstoned object is dropped only once the declared number of released versions and the declared time have passed, so the version still running keeps reading it. A change that cannot be applied safely to existing data fails hard naming the table, column and reason. Each type vocabulary is the engine's own, and projects to JSON Schema so consumers can type the rows they read.
### Fixed
* Schema safety hardening. Every ledger row is now scoped to the schema resource that wrote it, so a namespace reached by two schema resources keeps two independent sets of objects, clocks and migration histories — previously the second boot recorded its own declaration as the whole truth and would tombstone, then drop, the other owner's tables. A primary key or identity column is non-nullable whether or not the declaration says so, which stops every boot after the first planning a DROP NOT NULL on a key. A tombstoned object the engine cannot drop is reported with a reason instead of attempted, since attempting it would fail that boot and every boot after it. A rename that changes the column's type is refused with the reason rather than reaching the engine as a raw assignment error or, on SQLite, silently storing unconverted values. Declarations that cannot mean anything are refused at resource creation, naming the field.
* The six table-structure rules — an index or foreign key naming an undeclared column, foreign-key arity, renamedFrom naming itself or a column still declared, and a composite primary key — are declared once on Sql.Table instead of per backend. They check relationships the shared reconciler already enforces at boot for every backend, so declaring them per backend meant each new engine shipped without them: the identical table was two telo check errors on Postgres and clean on SQLite. The abstract now carries the structural half of the declaration (the fields the reconciler reads) so the rules' pointers resolve there; each engine still owns its whole type vocabulary.
* telo publish now pushes the module's own npm package before the manifest that names it, and refuses when the manifest pin, the package and the module disagree about the version. A module delivering its controller from npm had no publisher after those packages moved to the module ledger, so it could ship a manifest naming a version of itself npm had never seen; telo release apply now moves that pin with the rest of the module's version.

## 0.1.0
### Added
* Initial release. Replaces `sql-sqlite`, which is deprecated: the `sql-` prefix restated the abstract this module implements, which `extends` already records, and it stops being true now the module owns SQLite-specific surface that is not a `sql` kind. The `Connection` kind and its schema are unchanged — consumers change one `imports:` entry and keep their alias and every `kind:` spelling.

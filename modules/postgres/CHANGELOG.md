# Changelog

## 0.18.0 - 2026-12-31
### Added
* A connection can end a read at a time limit or when its caller leaves, and groups instants and orders text the same as SQLite.

  - `executeBoundedRead` has the server end the statement, also when the pool has no other connection.
  - In such a read, text holding an instant with no offset is UTC whatever the server's `TimeZone`.
  - `renderCodePointCollation` compares text by code point whatever the database's collation, enums and `uuid`s included.

## 0.17.2 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.17.0 - 2026-12-21
### Added
* A text, varchar, char or citext column takes collation (collation: C), and Schema.ledger is evaluated at creation so a library can name it from a variable.
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.16.0 - 2026-12-20
### Added
* Requires the telo release whose kernel-clock waits keep an application running; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME instead of ending mid-wait.
### Fixed
* Waits, timeouts and retries run on the application clock (ctx.clock), so a host stepping its time drives them, and housekeeping timers never keep a finished app alive.

## 0.15.0 - 2026-12-13
### Added
* Re-exports the sql operations (Query, Command, Selection, Transaction), so an application imports this module alone and writes them under its alias.
* The connection's dialect classifies unique-index violations (SQLSTATE 23505, `isUniqueViolation`), so `@telorun/sql`'s `isUniqueViolation(connection, error)` answers for PostgreSQL.

## 0.14.0 - 2026-12-07
### Added
* Postgres.Schema renders `textInList(expression, values)` as `= ANY(CAST(? AS text[]))` with the list bound as one array value.
### Fixed
* The connection example writes the URL's object-form query as a list of values (`query: { sslmode: [require] }`), the form `Telo.Url` now reads.

## 0.13.1 - 2026-11-22
### Security
* Refreshed locked dependency versions within their declared ranges, as part of a workspace-wide refresh that clears known security advisories.

## 0.13.0 - 2026-11-19
### Added
* The module declares the rename of `beforeMigrations:` to `prepare:` itself (`SQL_BEFORE_MIGRATIONS_RENAMED`), so a manifest using the old key is migrated under any import alias, reported at its own line, and rewritten by `telo migrate`; it requires a telo release that reads library `migrations:`.

## 0.12.2 - 2026-11-09
### Fixed
* `requires.telo` now holds the measured floor, raised to the highest floor among the workspace modules this module imports.

## 0.12.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.12.0 - 2026-11-06
### Added
* Postgres.Connection's listen(channel, onNotify) takes an optional third argument { onReconnect }, called once a dropped listening connection has been re-established and every subscription replayed, so a listener learns that notifications sent in between were not delivered. Existing calls are unchanged.

## 0.11.0 - 2026-11-04
### Added
* Postgres.Schema renders currentInstantPlus(duration) — clock_timestamp() plus an interval cast from a bound value in whole hours and seconds, to the microsecond — and instantParameter(timestamp) — a timestamptz cast from bound UTC text, to the microsecond — and its skipLockedClause() is FOR UPDATE SKIP LOCKED.

## 0.10.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.10.0 - 2026-11-01
### Fixed
* Foreign keys are documented: the foreignKeys entry of Postgres.Table, and how a key is added, matched and dropped.

## 0.9.2 - 2026-10-23
### Fixed
* Postgres.Connection accepts computed CEL integers for every 'pool' setting (min, max, idleTimeoutMs, connectionTimeoutMs, maxLifetimeMs, healthCheckMs) and configures the pool and its liveness sweep exactly as the same literals do; before, the connection failed to start or its timers threw. A value no JS number holds exactly is refused at creation, naming the connection and the field.

## 0.9.0 - 2026-10-17
### Added
* A connection is opened over a typed database-access need: Postgres.DatabaseAccess (url, a sensitive Telo.Url restricted to the postgres and postgresql schemes; version: semver; features: pgvector, postgis), referenced by Postgres.Connection.access, which is now required. When the connection starts it reports the server's version (from server_version_num) and the features whose extensions are available (pg_available_extensions), so a need asking for a newer server or a missing extension is refused at start-up with ERR_NEED_UNMET. Breaking: connectionString is removed. A connection writing it, or omitting access, is refused with SCHEMA_VIOLATION at telo check and when it is created; write access: { kind: Postgres.DatabaseAccess, fields: { url: <the same URL> } } instead, or reference a need. Requires telo >=0.117.0.

## 0.8.0 - 2026-10-10
### Added
* An engine Schema instance renders the current instant: SqlInstantSchema.currentInstant() answers the SQL expression for the moment the statement holding it runs, in the storage form of that engine's timestamp column - clock_timestamp() for a PostgreSQL timestamptz, fixed-width UTC text (YYYY-MM-DDTHH:MM:SS.sssZ) on SQLite, so a plain comparison of the column is chronological. A consumer recording database time writes instants only through it and refuses a schema instance without the member (rendersCurrentInstant). The sql code library also exports readInt64Column, which reads a 64-bit integer column exactly whether the driver hands it over as a number, a bigint or decimal text, readTimestampColumn, which reads a driver date or that fixed-width text, and what builds the fragments-and-values argument of a connection's executeTemplate: SqlFragments (statement text with a bound value in every gap), sqlComparison (one comparison over eq, ne, lt, lte, gt and gte, where a null value under eq or ne renders IS NULL or IS NOT NULL) and sqlWhere (the WHERE joiner). The PostgreSQL docs state which storage classes the driver does not return as the type a table projects - date, timestamp, timestamptz and interval as host objects, bigint and numeric as text - and that a consumer typed from the projection refuses them.
* Tables take 'internalColumns': a second column map, in the engine's own column vocabulary, for columns outside the row contract. The schema pass creates, compares, tombstones and reclaims an internal column exactly as a declared one, and an index or foreign key may name columns of either map; no contract typed from the table and no seed row sees one. 'columns' is still always written, and may now be the empty map beside a non-empty 'internalColumns' - a table with no row contract, which nothing typed from it can name a column of; an empty 'columns' alone, and an empty 'internalColumns', are schema violations. Three rules are the internal map's own, each reported by telo check and refused again at creation: SQL_COLUMN_DECLARED_TWICE (one name in both maps), SQL_INTERNAL_COLUMN_RENAME_FROM_SELF and SQL_INTERNAL_COLUMN_RENAME_SOURCE_STILL_DECLARED (an internal column renamed from itself, or from a column either map still declares).

## 0.7.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.6.0 - 2026-09-29
### Added
* An engine schema resource addresses the tables it lists for consumers: its instance renders the qualified, quoted name of a listed table from its own namespace and the engine's quoting (PostgreSQL qualifies with the schema's namespace, SQLite names the bare table), so a consumer reading or writing those tables no longer depends on the connection's search_path. Engine implementers add the new required member to their schema instance.
### Fixed
* A primary-key or identity column now projects non-nullable, as the table creates it: 'nullable' defaults to false on such a column and to true on any other, and 'nullable: true' beside 'identity' is refused as it already was beside 'primaryKey'. A null written for a key column — a seed row, a derived contract such as a graph node key — is a 'telo check' error rather than a database error or, on an SQLite INTEGER PRIMARY KEY, a generated rowid.

## 0.5.0 - 2026-09-25
### Added
* The PostgreSQL dialect supplies renderCurrentTimeMillis(), the database clock in epoch milliseconds (clock_timestamp-based, so it is read at the statement rather than at the transaction's start).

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
* Introspection read back index and foreign-key column lists as a raw string instead of an array, so every existing primary key, single-column unique and index compared as absent. A second boot then refused to start, demanding a primary key be added in a 'beforeMigrations:' entry — on the constraint the first boot had created. The column arrays are cast to text[], which node-postgres parses; pg_attribute.attname is of type name, whose array type it has no parser for.

## 0.2.0 - 2026-08-20
### Added
* A connection can subscribe to a PostgreSQL notification channel and send on one (listen / notify). The subscription gets its own connection rather than a pooled one — a listener holds its connection for as long as it is subscribed — and replays every subscription after a reconnect, since LISTEN is a property of the connection that carried it. Reported rather than raised on a drop: a lost notification is a lost optimisation, and a poller is what makes recovery certain.
* Table and Schema declare their cross-field invariants as resource rules, so an index naming a column the table does not declare, a foreign key whose two sides differ in length, a renamedFrom still declared, and a composite primaryKey are reported by `telo check` instead of at boot — several of them previously failed only after `beforeMigrations:` had already changed the database. `reclaim.afterDuration: 0ms` is now a warning rather than passing silently. The controllers keep every guard: a library caller reaching `runSchemaPass` directly never passed through `telo check`.
* Table and Schema kinds: declare the table, not the DDL. The boot pass creates what is absent, applies imperative migrations before and after it, and records a removal instead of executing it — a tombstoned object is dropped only once the declared number of released versions and the declared time have passed, so the version still running keeps reading it. A change that cannot be applied safely to existing data fails hard naming the table, column and reason. Each type vocabulary is the engine's own, and projects to JSON Schema so consumers can type the rows they read.
### Fixed
* Schema safety hardening. Every ledger row is now scoped to the schema resource that wrote it, so a namespace reached by two schema resources keeps two independent sets of objects, clocks and migration histories — previously the second boot recorded its own declaration as the whole truth and would tombstone, then drop, the other owner's tables. A primary key or identity column is non-nullable whether or not the declaration says so, which stops every boot after the first planning a DROP NOT NULL on a key. A tombstoned object the engine cannot drop is reported with a reason instead of attempted, since attempting it would fail that boot and every boot after it. A rename that changes the column's type is refused with the reason rather than reaching the engine as a raw assignment error or, on SQLite, silently storing unconverted values. Declarations that cannot mean anything are refused at resource creation, naming the field.
* The six table-structure rules — an index or foreign key naming an undeclared column, foreign-key arity, renamedFrom naming itself or a column still declared, and a composite primary key — are declared once on Sql.Table instead of per backend. They check relationships the shared reconciler already enforces at boot for every backend, so declaring them per backend meant each new engine shipped without them: the identical table was two telo check errors on Postgres and clean on SQLite. The abstract now carries the structural half of the declaration (the fields the reconciler reads) so the rules' pointers resolve there; each engine still owns its whole type vocabulary.

## 0.1.0
### Added
* Initial release. Replaces `sql-postgres`, which is deprecated: the `sql-` prefix restated the abstract this module implements, which `extends` already records, and it stops being true now the module owns PostgreSQL-specific surface that is not a `sql` kind. The `Connection` kind and its schema are unchanged — consumers change one `imports:` entry and keep their alias and every `kind:` spelling.

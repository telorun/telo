# Changelog

## 0.36.0 - 2026-12-31
### Added
* A SQL backend can offer reads that end at a time limit, time buckets and text ordered by code point, and a consumer can build on an author's `!sql` SELECT.

  - `SqlBoundedReadConnection` adds `executeBoundedRead`; `boundsReads` tells a connection that has it.
  - `SqlTimeBucketDialect` adds `renderTimeBucket`, `renderInstantComparison` and `renderInstantMillis`; `rendersTimeBuckets` tells a dialect that has them.
  - `SqlCodePointCollationDialect` adds `renderCodePointCollation`; `rendersCodePointCollation` tells a dialect that has it.
  - `SqlFragments.fromTemplate` turns an `!sql` value into a statement with its holes still bound.
  - Breaking: `SqlSchema` requires `connection`, the connection the schema runs on; a schema controller of your own answers it as a member.
### Fixed
* A sweep started during a request no longer logs its later warnings under that request's trace.

## 0.35.2 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.35.0 - 2026-12-21
### Added
* A SQL dialect states isMissingTable(error), and the exported isMissingTable(connection, error) tells a table not yet created from a database that cannot be reached; a dialect without it fails telo check.
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.34.0 - 2026-12-20
### Added
* Requires the telo release that provides the kernel clock its timers run on; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.
### Fixed
* Waits, timeouts and retries run on the application clock (ctx.clock), so a host stepping its time drives them, and housekeeping timers never keep a finished app alive.

## 0.33.0 - 2026-12-13
### Added
* `SqlConnection.runInNestedTransaction` runs statements in a savepoint of the caller's open transaction (rolled back alone on failure) or in a transaction of its own when none is open, and `isUniqueViolation` reads an engine failure as a unique-index violation; both work on SQLite and PostgreSQL. A block holds the open transaction alone from its savepoint to its release: sibling blocks run one at a time, and any other statement on that transaction runs wholly before or after a block, never inside its savepoint, so a block's rollback never discards a sibling step's write.

## 0.32.0 - 2026-12-07
### Added
* A statement on a connection inside an `atomic` zone keyed on that connection which the connection never opened a transaction for is refused with `ERR_SQL_ZONE_FOREIGN` rather than run outside the zone; a store binding its transaction to the zone it is handed is unaffected.
* The engine schema contract gains `SqlTextListSchema` — `textInList(expression, values)`, a test that a text expression is one of a list bound as one value, so a list of any length stays within the engine's parameter limit — and the guard `rendersTextListMembership` a consumer refuses an older schema with.

## 0.31.5 - 2026-11-22
### Security
* Refreshed locked dependency versions within their declared ranges, as part of a workspace-wide refresh that clears known security advisories.

## 0.31.4 - 2026-11-11
### Fixed
* The restriction's lower bound named telo 0.130.0, which was never published; it now names 0.131.0, the first published release at or above it.

## 0.31.3 - 2026-11-09
### Fixed
* The restriction's lower bound named telo 0.130.0, which was never published; it now names 0.131.0, the first published release at or above it.

## 0.31.2 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.31.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.31.0 - 2026-11-06
### Added
* `reclaim.afterDuration` on a schema is a `Telo.Duration`: `30d`, `12h`, `1w` and `1h30m` are read, a malformed literal is refused by `telo check`, an integer is milliseconds, and a zero value still reports the disabled-backstop warning. Text with a space before the unit (`5 m`) or around the value is now refused. Requires telo >=0.130.0.
* `Sql.Transaction` declares `inputs` with `default: {}`, so `telo check` judges a body wired without `inputs:` as receiving `{}`, and refuses one whose contract requires an argument.
* @telorun/sql exports RowSweep, the background reclaimer of rows whose retention has passed: bounded, lock-skipping delete batches (at most twenty of 500 per pass), each in a short transaction of its own, a pass every retention clamped to between one and sixty seconds, a failed pass logged as a warning and retried, started once at its owner's first use and stopped at teardown after any pass in flight.

## 0.30.0 - 2026-11-04
### Added
* The engine schema contract gains SqlInstantArithmeticSchema beside SqlInstantSchema — currentInstantPlus(duration), the store's current instant shifted by a signed bound Telo.Duration, and instantParameter(timestamp), a bound Telo.Timestamp in the column's storage form, guarded by rendersInstantArithmetic — and SqlLockSchema, whose skipLockedClause() lets a row selection pass over rows another transaction holds, guarded by rendersLockSkipping. rendersCurrentInstant still asks for currentInstant alone. The library also exports the helpers an engine uses to read and spell a bound duration or timestamp.

## 0.29.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.29.0 - 2026-11-01
### Added
* A Table's foreignKeys entry is typed on the Sql.Table abstract — { columns, references: { table, columns }, onDelete?, onUpdate? }, with references.table a reference to a table of any engine — so something reading foreign keys through a Sql.Table reference needs no knowledge of the backend; the entry is documented.
* The declarative-schema guide now states that a module's tables join a schema only by the schema's own tables: list, and that a library contributing tables exports them for the application's schema to list rather than borrowing that schema.
### Fixed
* A foreign key's 'references.table' and a column's enum 'type:' are read from the referenced declaration alone, so a table referencing itself or a pair referencing each other boots; the docs no longer list it as a limitation.
* The documentation no longer recommends the deprecated JavaScript script kind; its examples use the step grammar with CEL instead.

## 0.28.1 - 2026-10-18
### Fixed
* The backend-authoring guide shows a connection opened over a need-typed access slot that observes the server's version and features, instead of a connection string.

## 0.28.0 - 2026-10-10
### Added
* An engine Schema instance renders the current instant: SqlInstantSchema.currentInstant() answers the SQL expression for the moment the statement holding it runs, in the storage form of that engine's timestamp column - clock_timestamp() for a PostgreSQL timestamptz, fixed-width UTC text (YYYY-MM-DDTHH:MM:SS.sssZ) on SQLite, so a plain comparison of the column is chronological. A consumer recording database time writes instants only through it and refuses a schema instance without the member (rendersCurrentInstant). The sql code library also exports readInt64Column, which reads a 64-bit integer column exactly whether the driver hands it over as a number, a bigint or decimal text, readTimestampColumn, which reads a driver date or that fixed-width text, and what builds the fragments-and-values argument of a connection's executeTemplate: SqlFragments (statement text with a bound value in every gap), sqlComparison (one comparison over eq, ne, lt, lte, gt and gte, where a null value under eq or ne renders IS NULL or IS NOT NULL) and sqlWhere (the WHERE joiner). The PostgreSQL docs state which storage classes the driver does not return as the type a table projects - date, timestamp, timestamptz and interval as host objects, bigint and numeric as text - and that a consumer typed from the projection refuses them.
* Tables take 'internalColumns': a second column map, in the engine's own column vocabulary, for columns outside the row contract. The schema pass creates, compares, tombstones and reclaims an internal column exactly as a declared one, and an index or foreign key may name columns of either map; no contract typed from the table and no seed row sees one. 'columns' is still always written, and may now be the empty map beside a non-empty 'internalColumns' - a table with no row contract, which nothing typed from it can name a column of; an empty 'columns' alone, and an empty 'internalColumns', are schema violations. Three rules are the internal map's own, each reported by telo check and refused again at creation: SQL_COLUMN_DECLARED_TWICE (one name in both maps), SQL_INTERNAL_COLUMN_RENAME_FROM_SELF and SQL_INTERNAL_COLUMN_RENAME_SOURCE_STILL_DECLARED (an internal column renamed from itself, or from a column either map still declares).

## 0.27.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.26.1 - 2026-10-03
### Fixed
* A structured throw inside a Sql.Transaction body can be named in a route's catches: list. The transaction now declares throws: { inherit: true }, so its throw union is its body's: telo check no longer reports UNDECLARED_THROW_CODE for such an entry, and the run renders the throw after rolling back every write made before it.

## 0.26.0 - 2026-09-29
### Added
* An engine schema resource addresses the tables it lists for consumers: its instance renders the qualified, quoted name of a listed table from its own namespace and the engine's quoting (PostgreSQL qualifies with the schema's namespace, SQLite names the bare table), so a consumer reading or writing those tables no longer depends on the connection's search_path. Engine implementers add the new required member to their schema instance.
* Sql.Schema declares the connection its tables live on, so a consumer holding any engine's schema can read which connection that is.
* SQLite.Connection enforces declared foreign keys on every host: under Bun, where they were not enforced, a write that violates one is now refused and its onDelete action now runs, as under Node.

## 0.25.0 - 2026-09-25
### Added
* The SQL dialect gains a required member, renderCurrentTimeMillis(): an SQL expression for the database's current wall-clock time in integer epoch milliseconds, read when the statement runs. It lets a consumer measure ages on the database's one clock rather than each host's. Breaking for third-party SQL backends: a dialect must now supply it, and a consumer that needs it (the SQL journal store) refuses a connection whose dialect lacks it.

## 0.24.0 - 2026-08-26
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

## 0.23.0 - 2026-08-23
### Added
* Controllers return their effects from `init()` / `run()` instead of implementing `teardown()`: each allocation is written beside the inverse that undoes it, and the runtime unwinds them last-in-first-out. A failure part-way through startup now recovers what it already allocated — a bound port releases the kernel hold and unregisters the routes, a connection that fails its health check destroys its pool — and the retry starts from a freshly constructed resource. Declares `requires: telo: '>=0.82.0'`, since an older runtime discards what a controller returns and would allocate nothing.

## 0.22.1 - 2026-08-21
### Fixed
* A foreign key's 'references.table' was read while the table resource was still being created, and the kernel replaces a reference with the instance it names only when that instance already exists — so on the pass where it did not, every cross-table foreign key failed with "'references.table' does not name a table". The target is now resolved to its DECLARATION, which carries the physical name whether or not the table has been constructed, so the slot needs no ordering edge.
* A SQLite table declaring a foreign key could be created once and never booted again. SQLite emits a key only as part of CREATE TABLE and reports it back unnamed, so the reconciler planned an ADD CONSTRAINT alongside the CREATE that already carried it, and every later boot read the table's own key as missing and refused to add what the engine cannot add. A driver now declares that its CREATE TABLE carries the keys, and an unnamed key is matched by its columns, target and referential actions instead of by name.

## 0.22.0 - 2026-08-20
### Added
* Body slots that establish an execution zone now declare what the region guarantees about its contents, in the new closed zone-attribute vocabulary: Sql.Transaction.steps declares atomic and noSuspend, Idempotency.Once.invoke declares idempotent and noSuspend, and Lease.Critical.invoke declares noSuspend. Lease.Critical and Idempotency.Once become zone providers, opening their zone around the dispatched body. Each attribute's value is the author's reason, which whatever enforces it quotes verbatim.
* Declarative schema. Sql.Table and Sql.Schema are the backend-neutral contracts behind it: Sql.Table for a declared table whose row shape projects to JSON Schema, and Sql.Schema for the grace-window surface — the version clock an irreversible drop is gated on, the reclamation policy gating it, and the observed state reporting what is still held. The shared runner ships through the module library: the diff, the ledger, the tombstones and the ordering are here, while every type vocabulary, DDL rendering, introspection and lock is the backend's. Sql.Migrations and Sql.Migration are removed and absorbed into each backend's Schema kind, which owns both migration phases as well as the declared tables, so the order between imperative and declarative schema change is defined rather than left to the author's targets list.
* Declares requires.telo >=0.79.0. The zone-attribute object form of x-telo-provides-zone is syntax an older analyzer reads as a malformed annotation, so without the bound this module would be rejected on an older runtime with a message blaming its own author; the bound turns that into one message naming the cause.
* Sql.Connection gains two methods. `bindsZone(zone)`: does THIS connection hold the
open executor for THAT zone. `hasOpenTransaction` answers the dispatch-time question —
is there one to execute on — while an attestation needs the membership question, and
an ambient check would claim membership of a region a caller's writes may not be in.
`executeUncommitted(sql, params)` runs a statement on the connection and never on an
ambient transaction, for a write that is a record ABOUT the work rather than part of
it and so must survive whatever the work was doing — a durable journal settling a run,
or releasing a claim. Joining stays the default, and is what makes exactly-once work.
* Table and Schema declare their cross-field invariants as resource rules, so an index naming a column the table does not declare, a foreign key whose two sides differ in length, a renamedFrom still declared, and a composite primaryKey are reported by `telo check` instead of at boot — several of them previously failed only after `beforeMigrations:` had already changed the database. `reclaim.afterDuration: 0ms` is now a warning rather than passing silently. The controllers keep every guard: a library caller reaching `runSchemaPass` directly never passed through `telo check`.
### Fixed
* Schema safety hardening. Every ledger row is now scoped to the schema resource that wrote it, so a namespace reached by two schema resources keeps two independent sets of objects, clocks and migration histories — previously the second boot recorded its own declaration as the whole truth and would tombstone, then drop, the other owner's tables. A primary key or identity column is non-nullable whether or not the declaration says so, which stops every boot after the first planning a DROP NOT NULL on a key. A tombstoned object the engine cannot drop is reported with a reason instead of attempted, since attempting it would fail that boot and every boot after it. A rename that changes the column's type is refused with the reason rather than reaching the engine as a raw assignment error or, on SQLite, silently storing unconverted values. Declarations that cannot mean anything are refused at resource creation, naming the field.
* The six table-structure rules — an index or foreign key naming an undeclared column, foreign-key arity, renamedFrom naming itself or a column still declared, and a composite primary key — are declared once on Sql.Table instead of per backend. They check relationships the shared reconciler already enforces at boot for every backend, so declaring them per backend meant each new engine shipped without them: the identical table was two telo check errors on Postgres and clean on SQLite. The abstract now carries the structural half of the declaration (the fields the reconciler reads) so the rules' pointers resolve there; each engine still owns its whole type vocabulary.

## 0.21.2 - 2026-08-16
### Fixed
* Controllers ship as one bundle per module, selected by PURL fragment, and a module-owned library is resolved at load through the import graph instead of being copied into each dependent's bundle. A shared source file compiled into two bundles was two module scopes, so state a module kept beside its instances silently became two of them.

## 0.21.0 - 2026-08-11
### Added
* SQL connections log each statement at debug with the statement text, row count and db.client.operation.duration (OpenTelemetry's name, in OpenTelemetry's unit: seconds), and transaction start, commit and rollback. Sql.Migrations now reports each applied migration at info — migrateToLatest already returned the per-migration results and they were being discarded, so a run that applied four migrations and one that found none looked identical afterwards; a failed migration is reported at error carrying the underlying cause. Parameters are never logged; the values are the data.## 0.20.0 - 2026-08-09
### Added
* metadata.name is now SQL, so the module contributes its kinds under the `SQL.<Kind>` canonical prefix instead of `sql.<Kind>` — a name rather than a slug, in the PascalCase form the manifest grammar asks for. Importers are unaffected: a kind is always written through the import alias the consumer picks (`<Alias>.<Kind>`), and the `exports.kinds` list is unchanged. Only a manifest that names the canonical `<module>.<Kind>` form directly — a legacy bare-string `x-telo-ref`, or a diagnostic matched by its text — sees the new prefix.## 0.19.0 - 2026-08-08
### Added
* Every `x-telo-ref` slot now declares what this module does with the target: `use: dependency` (held and read), `call` (control transfers during the invocation and returns), `detached`, `trigger.inbound`, `trigger.consumer`, or `schema` for a slot that only names a shape. Slots that accepted `Telo.Invocable | Telo.Runnable` through an `anyOf` now say `Telo.Executable`, the new built-in parent of both. Wiring manifests are unchanged — this is schema metadata, and it is what lets `telo check` answer whether control reaches a referenced resource, and when.
* Transaction membership is now carried by the kernel's execution-zone stack and keyed PER CONNECTION, which fixes four defects at once. A statement that declares `transaction:` previously threw on every path — including inside its own transaction — because the ambient store was one `AsyncLocalStorage` per controller bundle; a nested `Sql.Transaction` never joined the enclosing one for the same reason; a statement declared on connection B inside connection A's transaction executed on A's connection; and a detached dispatch raced the commit. `transaction:` now declares a REQUIREMENT (`x-telo-requires-zone`, correlated on the connection, deriving it from the transaction when `connection:` is omitted), so `telo check` reports a path that reaches the statement outside a transaction — at an HTTP route, a detached dispatch, or boot — before it ever executes, and the runtime raises `ERR_ZONE_REQUIRED` naming the connection. `Sql.Transaction.steps` widens from `Telo.Invocable` to `Telo.Executable`, so a `Run.Sequence` body is finally expressible — which is what makes a bound statement inside its own transaction writable at all, the direct wiring having been an init-order cycle. See `docs/transactions.md`.
### Fixed
* Sql.Transaction: the forwarded-inputs slot is now declared as `inputs`, the field the controller actually reads. The schema previously spelled it `bindings`, which nothing read — authoring it was silently ignored, and `inputs:` was rejected by validation. The slot is a CEL region whose expressions read the caller's invocation input as `inputs.<field>` (the controller binds it under that name, matching how a Run.Sequence step's inputs read), and the forwarding path is now covered by a manifest test. Note the rename is author-facing: a manifest still writing `bindings:` on a Sql.Transaction now fails validation instead of being silently ignored.## 0.18.0 - 2026-08-03
### Added
* Structured deprecation on Sql.Migration. The kind's replacement was previously stated only in prose inside its description, where nothing could badge it or link it. It now carries `metadata.deprecated` with a `reason` and `replacedBy: Self.Migrations`, which the hub resolves through this manifest's own imports into a target a consumer can follow. Behaviour is unchanged — a standalone Sql.Migration is still discovered by any Sql.Migrations in the same module scope and merged into its set.## 0.17.0 - 2026-08-01
### Added
* The controller now ships inside the module artifact as a bundle (pkg:telo/local/js) instead of being fetched from npm at load. Importing this module needs no npm registry at run time, and its version is a single number again: metadata.version. The kernel builds the controller from source while the module is a working copy, so a checkout needs no build step.## 0.16.0 - 2026-07-29
### Added
* Update controller @telorun/sql to 0.10.0.## 0.15.0 - 2026-07-27
### Added
* Reference slots name their target as an alias-qualified kind (`<Alias>.<Kind>`, `Self.<Kind>`, `Telo.<Kind>`) instead of the `<namespace>/<module>#<Kind>` identity string, so a constraint resolves through this module's own `imports:` map and stays pinned to the version it imports. `metadata.namespace` is dropped — a module's location is the ref it is published under, never anything it declares about itself.## 0.14.1 - 2026-07-27
### Fixed
* Rewrite the library and kind descriptions for the hub's semantic search: each one now states what it does in a single paragraph, without kind names, references to the modules that implement it, or wording that only made sense against the module's history. The README is corrected alongside: reference and CEL syntax the analyzer no longer accepts, unpinned version tags, and examples that named fields or kinds that do not exist.
Declare `metadata.categories` — the domain labels the hub groups its browse view by and the editor filters its resource picker with.## 0.14.0 - 2026-07-27
### Added
* Update controller @telorun/sql to 0.9.0.## 0.13.0 - 2026-07-19
### Added
* Declare repository and license in module metadata, published as org.opencontainers.image.* annotations on OCI.## 0.12.0 - 2026-07-18
### Added
* Declare `exports.kinds` explicitly, listing every kind the module already exported implicitly, and add a `metadata.description` to every exported kind (and exported resource) so the discovery hub can index them for semantic search. No change to what importers can reference — the module previously relied on the loader treating an absent `exports.kinds` as "export everything", and now states its public kind surface outright.## 0.11.0 - 2026-06-24
### Added
* Annotate Sql.Selection 'where', 'having', 'limit', and 'offset' as CEL slots (x-telo-context over 'inputs') so the analyzer recognizes them as evaluated fields. The controller already expanded them at invoke time; without the annotation the new CEL_IN_NON_EVAL_FIELD check flagged a !cel there as never evaluated.## 0.10.0 - 2026-06-20
### Added
* Update controller @telorun/sql to 0.8.0.## 0.9.2 - 2026-06-15
### Fixed
* Update controller @telorun/sql to 0.7.2.## 0.9.1 - 2026-06-10
### Fixed
* Update controller @telorun/sql to 0.7.1.## 0.9.0 - 2026-06-07
### Added
* Schema `examples:` on its kinds so the MCP `get_module_manifest` tool gives authors a copyable template per kind.
* Connection / transaction / type reference slots use the unified `!ref` form; the legacy `oneOf` string / `{kind, name}` shapes are removed from the schema.## 0.8.0 - 2026-06-06
### Added
* README: reusing Sql.Query/Exec/Select as top-level named handlers across routes/sequences, and that Sql.Connection is abstract (instantiate Sql.PostgresConnection / Sql.SqliteConnection).## 0.7.0 - 2026-06-06
### Added
* Update controller @telorun/sql to 0.7.0.
* Clarify Sql.Query / Sql.Exec bindings docs — bindings is a regular YAML array; tag each element with its own scalar !cel leaf rather than one inline CEL list literal (avoids homogeneous-typing errors). Adds a schema example.## 0.6.0 - 2026-06-06
### Added
* Update controller @telorun/sql to 0.6.0.
### Fixed
* Document the SQLite single-statement limit on migration/query/exec SQL fields.## 0.5.1

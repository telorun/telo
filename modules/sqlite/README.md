# SQL SQLite

`SQLite.Connection` — a SQLite backend for the [`sql`](https://hub.telo.run/module/oci/ghcr.io/telorun/sql/) module's `Sql.Connection` abstract. Opens a file-backed or in-memory database (`better-sqlite3` on Node, `bun:sqlite` on Bun) with transactional DDL; the `sql` core itself depends on no driver. better-sqlite3's addon ships prebuilt per platform inside the module (the musl ones built by Telo with the C++ runtime linked in, so they load on a bare Alpine) — the Node hosts it covers are in [the Node implementation notes](./nodejs/docs/platforms.md).

Every `sql` operation (`Query`, `Command`, `Selection`, `Transaction`) and this module's own `Schema` kind references the connection driver-agnostically via `x-telo-ref: Sql.Connection`; this module satisfies that ref. An application imports this module alone: the `sql` operations are re-exported, written `SQLite.Query`, `SQLite.Command`, `SQLite.Selection` and `SQLite.Transaction`.

## Usage

```yaml
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.1.0
variables:
  dbFile:
    env: DB_FILE
    type: string
    x-telo-type: { name: Telo.HostPath, entry: file }
    default: data.db          # resolved against the working directory
---
kind: SQLite.Connection
metadata: { name: Db }
file: !cel "variables.dbFile"
---
kind: SQLite.Command
metadata: { name: AddUser }
connection: !ref Db
inputs:
  sql: !sql "INSERT INTO users (name) VALUES (${{ request.body.name }})"
```

## Schema

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `file` | `:memory:` or `Telo.HostPath` (`entry: file`) | no | Absolute database file path, usually read from a variable declared `x-telo-type: Telo.HostPath` (which resolves a relative value against the working directory); the parent directory is auto-created. A relative literal is refused (`HOST_PATH_RELATIVE`), and so is a path naming a directory (`HOST_PATH_ENTRY_MISMATCH`) — for a database inside a directory, join it: `resources.data.path.joinPath('app.db')`. Omit, or use `:memory:`, for an in-memory database. |

### Keeping the database in a durable directory

An application that asks whoever runs it for storage declares a
`Telo.DurableDirectory` need and puts the database file inside it:

```yaml
needs:
  data:
    kind: Telo.DurableDirectory
    parameters: { size: 1Gi }
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "resources.data.path.joinPath('app.db')"
```

Keep the need's `access` at its default, `single-writer`: SQLite relies on its
file locks, which only hold while one running instance has the directory. On a
`shared` directory — every instance at once, on different machines — locking
across machines is not reliable and the database can be corrupted.

The connection's bind-placeholder style is fixed to SQLite anonymous `?`, so inline `${{ }}` parameters stay dialect-neutral. Migrations run with transactional DDL (a transactional-SQLite adapter wraps the batch), matching PostgreSQL. Every connection enforces foreign keys on both drivers (see [Declarative schema](#declarative-schema)).

### Reads with a time limit

The connection can run a read that ends at a time limit, for consumers that ask for one
(`@telorun/sql`'s `executeBoundedRead`). A watchdog thread interrupts the statement when the limit
passes, also in the middle of a large grouping or sort that has produced no row yet. The read runs on
the connection itself, so it sees an in-memory database and the writes of an open transaction, and an
interrupted read rolls nothing back.

**A running read holds up the whole application until it finishes or reaches its limit.** SQLite runs
inside the application, on its one thread, so no other request, timer or message is served meanwhile,
and a caller that leaves cannot stop a read that has begun: only one that has not started is skipped.
Keep the limits short, and use PostgreSQL where long reports must not delay other requests. The limit
is precise to one step of the engine, so merging a very large sort can overrun it slightly.

This needs the interrupt extension the module ships per platform. Bun on macOS uses Apple's SQLite, which loads
no extensions; there, and on a platform with no file, the connection works as usual and a consumer
that needs a limit refuses it at start. Run such an application on Node or with the `telo` executable
on Linux or Windows.

A consumer that sorts text by code point (`@telorun/sql`'s `renderCodePointCollation`) gets SQLite's
binary comparison, also of a column declared `COLLATE NOCASE`. A file stored as UTF-16 compares its bytes.

### Instants in text columns

SQLite has no timestamp type. Where an instant is grouped into days, weeks or months, or compared by
one of `@telorun/sql`'s time members, a column holds it as text beginning with a date: `2026-03-29`,
`2026-03-29 01:30:00`, `2026-03-29T00:30:00Z` or `2026-03-29T01:30:00+01:00`, UTC where there is no
offset. Spellings of one instant are equal. Anything else but NULL fails the query instead of leaving
the row out, and a number is never read as an instant. A day its month does not have (`2026-02-30`) is
read as SQLite reads it, counted on into the next month. Such a comparison reads every row of the
table: no index serves it.

SQLite has no boolean storage class, so a bound `true` or `false` is written as `1` or `0` in an `integer` column — the same convention a declared column `default: true` renders. It reads back as the number, and a predicate bound with a boolean matches accordingly. Both drivers do this identically.

Several connections may share one file, in other processes or in this one (a child application started with `App.Instance`). SQLite has one writer, so a statement that finds the file locked retries between event-loop turns for up to 5 seconds and then fails with `database is locked`; the wait never blocks the thread, so a connection in this process can release the lock being waited for. The engine's own blocking wait is off on both drivers.

## Declarative schema

`SQLite.Table` declares a table in SQLite's own vocabulary — the five storage
classes, no arrays, no namespaces — and `SQLite.Schema` brings the database to
what is declared at start-up, tombstoning removals rather than executing them.

```yaml
kind: SQLite.Table
metadata: { name: users }
table: users
columns:
  id:    { type: integer, primaryKey: true, identity: always }
  email: { type: text, nullable: false, unique: true }
---
kind: SQLite.Schema
metadata: { name: appSchema }
connection: !ref db
version: !cel "module.version"
tables: [ !ref users ]
reclaim: { afterVersions: 3, afterDuration: 30d }
```

A primary-key or identity column is `NOT NULL` whether or not it says so, and
its row projection is non-nullable to match: a `null` written for `id` above is
a `telo check` error, never a rowid SQLite generates. Every other column that
omits `nullable` admits NULL, and `nullable: true` on a primary-key or identity
column is refused.

SQLite has exactly one namespace, so unlike `Postgres.Schema` there is no
`schema:` field to name and nothing to create. A consumer addressing a listed
table through the schema instance gets the quoted table name on its own.

The schema instance also renders the current instant for a consumer that
records database time. SQLite has no timestamp type, so an instant is
fixed-width UTC text — `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`, giving
`YYYY-MM-DDTHH:MM:SS.sssZ` in a `text` column — and plain text comparison is
chronological. The clock has millisecond resolution, and `'now'` is one reading
for a whole statement. In the same form it renders the current instant shifted
by a signed `Telo.Duration` — `strftime(…, 'now', ?)` with the duration bound as
a date modifier (`+90.000 seconds`), truncated toward zero to the millisecond —
and a bound `Telo.Timestamp`, written as that text and truncated toward the past
to the millisecond. A shift whose result leaves years 0000–9999 is refused before
the statement runs, because SQLite's date functions answer NULL there instead of
failing; the database is embedded, so its clock is the process's and the bound is
exact.

The schema instance renders no lock-skipping clause for a row selection: SQLite
has one writer per database, and a transaction that writes holds the whole file
until it ends, so there is no row lock another claimant could hold and skip. A
consumer appending the clause to `UPDATE … WHERE id IN (SELECT … LIMIT n)`
gets that statement unchanged, and concurrent claimants are serialized by the
database's write lock.

A test that a text expression is one of a list renders as
`<expression> IN (SELECT value FROM json_each(?))`, the whole list bound as one
JSON array text, so a list longer than SQLite's bound-parameter limit (32,766)
still runs; an empty list matches nothing.

Declared foreign keys are enforced under both host drivers (better-sqlite3 on
Node, `bun:sqlite` on Bun): the connection switches SQLite's per-connection
`foreign_keys` setting on when it opens the database and reads it back, and a
host whose SQLite cannot enforce them fails to create the connection rather than
running without. A write naming a missing parent row is refused, and deleting a
parent runs the key's `onDelete` action (`cascade`, `set null`, `set default`;
`restrict` / `no action` / none refuses the delete while a row still references
it). Rows written before enforcement was on are not re-checked. Dropping a table
that another table references, by reclamation or in a `migrations:` rebuild, runs
its foreign keys' `onDelete` actions (SQLite deletes the rows first), and
enforcement cannot be switched off inside the migration's transaction.

### Internal columns

`internalColumns:` is a second column map, written exactly as `columns:` is. The
schema pass creates, compares, tombstones and reclaims an internal column like any
other, and an index or a foreign key may name one — but it is outside the table's
row contract: a repository operation or any other consumer typed from the table
does not see it, and a seed row cannot set it.

```yaml
kind: SQLite.Table
metadata: { name: documents }
table: documents
columns:
  slug: { type: text, nullable: false }
  title: { type: text }
internalColumns:
  layer: { type: text, nullable: false, default: base }
  retired_at: { type: text }
indexes:
  documents_layer_slug: { columns: [layer, slug], unique: true, where: "retired_at IS NULL" }
```

`columns` is the table's row contract and is always written. A table with no row contract writes `columns: {}` and declares every column under `internalColumns`. A table needs at least one column across the two maps.

A name may appear in only one of the two maps (`SQL_COLUMN_DECLARED_TWICE`), and an
internal column's `renamedFrom` may name neither itself
(`SQL_INTERNAL_COLUMN_RENAME_FROM_SELF`) nor a column either map still declares
(`SQL_INTERNAL_COLUMN_RENAME_SOURCE_STILL_DECLARED`). See
[Internal columns](https://hub.telo.run/module/oci/ghcr.io/telorun/sql/).

### Domains, predicates and reference data

SQLite has no named types, so a declared enum has no database object behind it:
the values are rendered as a `CHECK` on every column that references it, and the
DECLARATION is a ledger object like any other — which is what lets a change to it
be detected at all. `baseType` says which storage class the values sit in;
PostgreSQL needs no equivalent because its enum IS its own base type.

```yaml
kind: SQLite.Enum
metadata: { name: messageRole }
typeName: message_role
baseType: text
values: [system, user, assistant]
---
kind: SQLite.Table
metadata: { name: roles }
table: roles
columns:
  name: { type: text, primaryKey: true }
  role: { type: !ref messageRole, nullable: false }
checks:
  name_not_blank:
    expression: "length(name) > 0"
seeds:
  key: [name]
  rows:
    - { name: admin, role: system }
---
kind: SQLite.Schema
metadata: { name: appSchema }
connection: !ref db
version: !cel "module.version"
enums: [ !ref messageRole ]
tables: [ !ref roles ]
```

The projected row contract is identical to PostgreSQL's — same enum, same
`{ type: string, enum: [...] }` — which is the point of the split between
declaration and rendering.

**Checks and domains land where the foreign keys already are.** SQLite has no
`ADD CONSTRAINT`, so both are emitted at create time and a later change to either
is refused with the reason. The refusal needs no expression parsing: the ledger
records the declaration, so the pass compares this boot's against the recorded
one. Renaming a table uses the same statement PostgreSQL does; renaming an enum's
`typeName` emits nothing at all, because the `CHECK`s never named the type — the
ledger key rewrite IS the rename.

**What SQLite cannot do in place is refused with the reason.** There is no
`ALTER COLUMN`, and a foreign key exists only as part of the table it was created
with, so changing a column's type, its nullability or its default — or adding a
foreign key to an existing table — fails naming the table, the column and the
remedy: rebuild the table in a `migrations:` entry. Nothing is silently
unapplied.

If a second schema resource — an imported library's, or another application's —
manages tables in the same namespace, give each its own `ledger:` so their
histories stay apart; two on one connection naming the same one are refused.
`ledger:` is evaluated when the schema is created, so a library names its ledger
after one of its variables (`ledger: !cel "variables.name"`).

Foreign keys are described in [Foreign keys](docs/foreign-keys.md). Why the declarations behave as they do — renames, seeds, checks, enums, the native addon, how a read is ended — is in [Design notes](docs/design-notes.md).

See [Declarative schema](https://hub.telo.run/module/oci/ghcr.io/telorun/sql/) for tombstoning,
reclamation, renames, seeds and the ledger rule.

## Legacy spelling

`beforeMigrations:` on a `Schema` is now `prepare:`. The module declares the rename itself (`SQL_BEFORE_MIGRATIONS_RENAMED`), so a manifest still using the old key loads migrated under any import alias and `telo check` reports a warning on its own line; `telo migrate` rewrites the file. Nothing re-runs, because the ledger stores the migration key alone.

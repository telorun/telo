# SQL Postgres

`Postgres.Connection` — a PostgreSQL backend for the [`sql`](https://hub.telo.run/module/oci/ghcr.io/telorun/sql/) module's `Sql.Connection` abstract. Backed by a `pg` connection pool and Kysely; the `sql` core itself depends on no driver.

Every `sql` operation (`Query`, `Command`, `Selection`, `Transaction`) and this module's own `Schema` kind references the connection driver-agnostically via `x-telo-ref: Sql.Connection`; this module satisfies that ref. An application imports this module alone: the `sql` operations are re-exported, written `Postgres.Query`, `Postgres.Command`, `Postgres.Selection` and `Postgres.Transaction`.

## Usage

An application asks for the database it needs and connects over that need:

```yaml
kind: Telo.Application
metadata: { name: Shop, version: 1.0.0 }
imports:
  Postgres: oci://ghcr.io/telorun/postgres@0.9.0
needs:
  databaseAccess:
    kind: Postgres.DatabaseAccess
    version: ">=15.0.0"
    features: [pgvector]
    env: { url: DATABASE_URL }
---
kind: Postgres.Connection
metadata: { name: Db }
access: !ref databaseAccess
pool: { min: 2, max: 20, idleTimeoutMs: 10000 }
---
kind: Postgres.Query
metadata: { name: GetUser }
connection: !ref Db
inputs:
  sql: !sql "SELECT id, email FROM users WHERE id = ${{ request.params.id }}"
```

`DATABASE_URL=postgres://app:secret@db.internal:5432/shop telo run .` supplies it;
without `env:` the variable is derived from the need's path
(`TELO_NEED_DATABASE_ACCESS__URL`), and `telo needs report` lists it. See
[Declaring a need](https://telo.run/learn/declaring-a-need) and
[Providing needs](https://telo.run/learn/providing-needs).

## Database access

`Postgres.DatabaseAccess` is the need type: what a database hands an application.

| Member | Description |
| --- | --- |
| `url` (field, required) | A `Telo.Url` whose scheme is `postgres` or `postgresql`, carrying the user, password, host, port and database (`path`). Sensitive: its text and password are redacted from every log line. TLS and any other libpq setting go in its query — `sslmode` takes `disable`, `require`, `verify-ca` or `verify-full`. |
| `version` | A need may state a range of server versions, in explicit comparators (`>=15.0.0`). |
| `features` | A need may ask for `pgvector` and `postgis`. |

**Verified at start-up.** When a connection starts it reads the server's version
(`server_version_num`, as `<major>.<minor>.0` from PostgreSQL 10 on and
`<major>.<minor>.<patch>` before it) and which of the features' extensions the
server has available (`pg_available_extensions`: `vector` for `pgvector`, `postgis`
for `postgis`), and reports both. The runtime compares them with the need: a
server outside the range, or one without an extension the need lists, refuses
the connection's start with `ERR_NEED_UNMET`, naming the variable or the
declaration the address came from, the range and the version found. An
extension counts when it is available, installed or not, so a fresh database
an application sets up itself (`Postgres.Schema`'s `extensions:`) is accepted.
An address that cannot be reached fails as the connection error it is.

**Supplying it without the environment.** A fulfilment is a resource of the need
type, written inline where it is used once. The URL is its text, or an object of
its members — each a literal or an expression — that the type escapes, so a
password holding `@`, `/` or `:` is written as it is:

```yaml
kind: Postgres.Connection
metadata: { name: Db }
access:
  kind: Postgres.DatabaseAccess
  fields:
    url:
      scheme: postgres
      host: !cel "variables.dbHost"
      port: 5432
      user: app
      password: !cel "secrets.dbPassword"
      path: /shop
      query: { sslmode: [require] }
```

A library importing `postgres` declares the need and lets its importer supply
it, whole (`needs: { databaseAccess: !ref databaseAccess }`) or field by field.

## Schema

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `access` | reference | yes | A `Postgres.DatabaseAccess` need, or a fulfilment of it. Its version and features are verified when the connection starts. |
| `pool.min` | integer | no | Minimum pooled connections (default 1). |
| `pool.max` | integer | no | Maximum pooled connections (default 10). |
| `pool.idleTimeoutMs` | integer | no | Milliseconds before idle connections close. |
| `pool.connectionTimeoutMs` | integer | no | Milliseconds to wait for a new connection. |
| `pool.maxLifetimeMs` | integer | no | Milliseconds before a connection is retired and replaced. Unlimited when unset. |
| `pool.healthCheckMs` | integer | no | Milliseconds between liveness probes of idle connections (default 60000; `0` disables). |

The connection's bind-placeholder style is fixed to PostgreSQL numbered (`$1`, `$2`, …), so inline `${{ }}` parameters stay dialect-neutral.

## Docs

- [Connection lifetime](docs/connection-lifetime.md) — how a lost connection is detected and replaced, and the contract any implementation of this module must hold. The Node mechanics are in [the implementation notes](nodejs/docs/connection-lifetime.md).
- [Foreign keys](docs/foreign-keys.md) — the `foreignKeys` entry of `Postgres.Table`, and how a key is added, matched and dropped.

## Declarative schema

`Postgres.Table` declares a table in the full PostgreSQL vocabulary — `varchar`
with a `length`, `citext`, `jsonb`, `uuid`, arrays, identity columns, partial and
method-qualified indexes — and `Postgres.Schema` owns one namespace, bringing it
to what is declared at start-up.

```yaml
kind: Postgres.Table
metadata: { name: users }
table: users
columns:
  id:          { type: uuid, primaryKey: true, defaultExpression: "gen_random_uuid()" }
  email:       { type: citext, nullable: false, unique: true }
  displayName: { type: varchar, length: 64, nullable: false }
  tags:        { type: text, array: true, nullable: false }
indexes:
  usersEmail: { columns: [email], unique: true }
---
kind: Postgres.Schema
metadata: { name: appSchema }
connection: !ref db
schema: app
version: !cel "module.version"
tables: [ !ref users ]
reclaim: { afterVersions: 3, afterDuration: 30d }
```

A primary-key or identity column is `NOT NULL` whether or not it says so, and
its row projection is non-nullable to match: a `null` written for `id` above is
a `telo check` error rather than a database one. Every other column that omits
`nullable` admits NULL, and `nullable: true` on a primary-key or identity column
is refused.

### Collation

A `text`, `varchar`, `char` or `citext` column takes `collation`, named as PostgreSQL names it — `C` compares and sorts by code point, so a range over the column is exact whatever the database's locale:

```yaml
columns:
  path: { type: text, nullable: false, collation: C }
```

Omitted, the column has the database's default. The declaration is what the column is: changing or removing `collation` alters the column in place, rebuilding the indexes over it, and a collation set by hand on a column that declares none is reset. On any other type it is a `telo check` error.

### Internal columns

`internalColumns:` is a second column map, written exactly as `columns:` is. The
schema pass creates, compares, tombstones and reclaims an internal column like any
other, and an index or a foreign key may name one — but it is outside the table's
row contract: a repository operation or any other consumer typed from the table
does not see it, and a seed row cannot set it.

```yaml
kind: Postgres.Table
metadata: { name: documents }
table: documents
columns:
  slug: { type: text, nullable: false }
  title: { type: text }
internalColumns:
  layer: { type: text, nullable: false, default: base }
  retired_at: { type: timestamptz }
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

A column's `type:` takes a storage class or a `!ref` to a declared enum, and the
schema that owns the type lists it in `enums:`. Named predicates go in `checks:`,
and rows the table is declared to hold go in `seeds:`:

```yaml
kind: Postgres.Enum
metadata: { name: messageRole }
typeName: message_role
values: [system, user, assistant]
---
kind: Postgres.Table
metadata: { name: messages }
table: messages
columns:
  id:           { type: bigint, primaryKey: true, identity: always }
  role:         { type: !ref messageRole, nullable: false }
  balanceCents: { type: bigint, nullable: false, default: 0 }
checks:
  balance_non_negative:
    expression: "balance_cents >= 0"
    # NOT VALID: enforced for new rows now, existing rows scanned on a later
    # pass, so adding it to a large table holds no lock while every row is read.
    validate: deferred
---
kind: Postgres.Schema
metadata: { name: appSchema }
connection: !ref db
schema: app
version: !cel "module.version"
extensions: [citext]
enums: [ !ref messageRole ]
tables: [ !ref messages ]
```

A consumer that reads or writes a listed table addresses it through the schema
instance, which names it in this namespace — `"app"."messages"` above — so the
connection's `search_path` never decides which table a statement reaches.

The schema instance also renders the current instant for a consumer that
records database time: `clock_timestamp()` — the moment the statement runs, not
the transaction's start — in the storage form of a `timestamptz` column, to the
microsecond. `clock_timestamp()` is read each time it is evaluated, so two
instants in one statement are moments apart. It renders that instant shifted by
a signed `Telo.Duration` too — `clock_timestamp()` plus an interval cast from a
bound value in whole hours and seconds (`+1 hours +125.000001 seconds`),
truncated toward zero to the microsecond and never expressed in days, so the
shift is elapsed time across a daylight-saving change — and a bound
`Telo.Timestamp`, cast from UTC text and truncated toward the past to the
microsecond. A result outside the range of `timestamptz` is the server's own
error.

For a row selection the schema instance renders `FOR UPDATE SKIP LOCKED`: rows
another open transaction has locked are passed over rather than waited for, and
the rows selected stay locked until this transaction ends. A consumer appends it
to a plain one-table `SELECT … LIMIT n` inside `UPDATE … WHERE id IN (…)` or
`DELETE … WHERE id IN (…)`; PostgreSQL refuses it beside `DISTINCT`,
`GROUP BY`, an aggregate or `UNION`.

A test that a text expression is one of a list renders as
`<expression> = ANY(CAST(? AS text[]))`, the whole list bound as one array
value, so a list of any length stays within the server's parameter limit; an
empty list matches nothing.

### What a column's values arrive as

A table's row projection says what type each column's values are, and a typed
consumer of the table — a graph node's key and properties, any contract derived
from the projection — holds a returned value to it. For most storage classes
the driver returns exactly that type. Six do not today:

| Storage class | Projected as | The driver returns |
| --- | --- | --- |
| `date`, `timestamp`, `timestamptz` | text | a host date |
| `interval` | text | a host object |
| `bigint`, `numeric` | a number | text, since a double cannot hold either exactly |

A consumer typed from the projection refuses such a value with its own contract
error rather than pass on something its contract does not describe, so a column
of one of these classes cannot be a graph node's key or a relationship's
endpoint, and a typed read of one as a property fails the same way. `Postgres.Query`
and `Postgres.Command` return rows as the driver hands them over and are unaffected;
cast in the statement (`::int`, `::text`) where a typed consumer needs the
projected type.

`extensions:` provisions what a storage class needs before any column can use it
— `citext` is unavailable until its extension exists — instead of smuggling
`CREATE EXTENSION` into `migrations:`, which has no release it belongs to.

A table or a type renames with `renamedFrom:`, natively and immediately; a column
still renames expand-contract. See
[Declarative schema](https://hub.telo.run/module/oci/ghcr.io/telorun/sql/) for the full rules —
what a removal records, what a rename refuses, and why a domain crosses into the
row projection while a bound does not.

The pass needs a **pool of at least two** connections: the advisory lock is held
on a connection of its own while the reconciliation runs on the pool. With
`pool.max: 1` it would wait for the connection the lock is holding, so the pass
proves a second connection is available first and fails with a message naming the
cause rather than hanging at boot.

The namespace is created if absent and **every statement is schema-qualified** —
relying on `search_path` would let a role or session default decide where DDL
lands, with no error when it lands wrong. The pass holds a session-level advisory
lock, so replicas booting together reconcile once.

**Widening is applied, narrowing is refused.** `integer` → `bigint` and
`varchar(64)` → `text` are applied in place; the reverse, and adding `NOT NULL`
to a column that currently holds NULLs, fail naming the table, the column and the
remedy — make the data fit in a `prepare:` entry first.

If a second schema resource — an imported library's, or another application's —
manages tables in the same namespace, give each its own `ledger:` so their
histories stay apart; two on one connection naming the same one are refused.
`ledger:` is evaluated when the schema is created, so a library names its ledger
after one of its variables (`ledger: !cel "variables.name"`).

See [Declarative schema](https://hub.telo.run/module/oci/ghcr.io/telorun/sql/) for tombstoning,
reclamation, renames and the ledger rule.

## Notifications (`LISTEN` / `NOTIFY`)

A connection can subscribe to a PostgreSQL notification channel and send on one.
This is not part of `Sql.Connection` — that contract is what every backend
implements, and a method only one of them could answer would be a contract
satisfied by throwing — so a consumer reaches it the way `Ai.Model`'s `invoke`
and a connection's own `query()` are reached: structurally, testing for the
method rather than for a type.

```ts
const stop = await connection.listen("jobs_ready", (payload) => wake(payload));
await connection.notify("jobs_ready", jobId);
await stop();
```

The subscription gets its **own connection**, not one from the pool: a listener
holds its connection for as long as it is subscribed, so taking a pooled one
would permanently consume one of `pool.max`. It is opened on first use, so an
application that never subscribes never pays for it, and closed at teardown.

A dropped connection reconnects on a bounded backoff and **replays every
subscription** — `LISTEN` is a property of the connection that carried it, so a
listener that reconnected without replaying would be attached and deaf. The
reconnect is reported rather than raised: a lost notification is a lost
optimisation, and taking an application down over one would be the wrong trade.
Design around that — a notification makes a poller prompt, it does not make it
correct. [`durable-journal-postgres`](https://hub.telo.run/module/oci/ghcr.io/telorun/durable-journal-postgres/) is
the worked example.

A subscriber that cannot afford to miss a notification asks to be told when the
connection came back, with a third argument. The notice fires once every
subscription has been replayed, so notifications sent while the connection was
down were not delivered, and the subscriber re-reads its source of truth:

```ts
await connection.listen("jobs_ready", wake, { onReconnect: () => reread() });
```

The option is additive: `listen(channel, onNotify)` is unchanged, and a
subscriber that gives no `onReconnect` is not told. A notice that throws is
logged and does not stop the other subscribers'.
[`broadcast-postgres`](https://hub.telo.run/module/oci/ghcr.io/telorun/broadcast-postgres/) turns it into a gap.

Failing to subscribe in the first place is *not* swallowed: `listen()` rejects,
because a subscription nobody established is one the caller thinks it has.

## Reads with a time limit

The connection can run a read that ends at a time limit or when its caller leaves, for consumers that
ask for one (`@telorun/sql`'s `executeBoundedRead`). The server ends the statement itself, so nothing of
it runs on afterwards, and other requests are served meanwhile.

- **On its own**, the read runs in a read-only transaction that is always rolled back, with
  `statement_timeout` and the time zone set for that transaction alone.
- **Inside an open transaction** it runs in a savepoint that is always rolled back to, so its settings
  never leak and a read that ran out of time leaves the transaction usable.
- **Text holding an instant with no offset is read as UTC** in such a read, whatever `TimeZone` the
  server or the role sets, so a report groups the same rows alike everywhere.
- **Text such a consumer sorts by code point** is compared in the `C` collation (`@telorun/sql`'s
  `renderCodePointCollation`), whatever the database's own is. An ordinary index still serves an equality;
  one serves a range or a sort of that text only where the column declares `collation: C`.
- **When the caller leaves**, the statement is cancelled with `pg_cancel_backend` over a connection
  outside the pool, opened for that one call: a pool with no connection to spare can still cancel. Allow
  for it in the server's `max_connections`. Behind a connection pooler it must reach the same server.
- **A server that says nothing** for a second past the limit costs its connection, never the caller:
  the read answers that it ran out of time and the pool opens another. A transaction open on that
  connection is lost with it.

## Legacy spelling

`beforeMigrations:` on a `Schema` is now `prepare:`. The module declares the rename itself (`SQL_BEFORE_MIGRATIONS_RENAMED`), so a manifest still using the old key loads migrated under any import alias and `telo check` reports a warning on its own line; `telo migrate` rewrites the file. Nothing re-runs, because the ledger stores the migration key alone.

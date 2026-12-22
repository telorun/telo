# Transactions

`Sql.Transaction` wraps a body of work in a database transaction: it opens one,
runs the body, then commits on success or rolls back if it fails.

## Membership is ambient, and per connection

A statement does **not** join a transaction by naming it. Membership is
ambient: `Sql.Transaction` opens an [execution
zone](https://telo.run/extend/execution-zones) around its body, and every
statement reached through that body — at any depth, through any number of
intermediate resources — executes on the transaction's connection.

That is what lets a library export a sequence of writes which joins an
importer's transaction without the library naming a transaction it cannot see:

```yaml
kind: Sql.Transaction
metadata: { name: accountTx }
connection: !ref appDb
steps: !ref accountWrites      # a Telo.Sequence, or any Telo.Executable
---
kind: Telo.Sequence
metadata: { name: accountWrites }
steps:
  - name: insert
    invoke: !ref insertAccount
---
# No `transaction:` — joins whatever is open on its connection.
kind: Sql.Command
metadata: { name: insertAccount }
connection: !ref appDb
inputs:
  sql: "INSERT INTO accounts (email) VALUES (?)"
```

The zone is keyed on the **connection**. A statement on connection B inside a
transaction on connection A is not in that transaction and executes
non-transactionally on B — which is the truth, and is now what both the runtime
and `telo check` say. Nesting follows the same rule: a nested
`Sql.Transaction` on the same connection joins the enclosing one (one commit,
so a later failure rolls the whole thing back), while one on a different
connection opens its own.

## What the zone guarantees about its body

Beyond correlating on the connection, `Sql.Transaction.steps` declares two
**zone attributes** — what the region promises about everything executed inside
it. Neither is read by `sql` itself; both exist so that a consumer *inside* the
body can refuse something the transaction cannot survive:

| Attribute   | What it tells a consumer                                                                                       |
| ----------- | ---------------------------------------------------------------------------------------------------------------- |
| `atomic`    | a rollback discards these writes, so anything recording them individually would hold records the database erased.  |
| `noSuspend` | the connection is held open, so a body that parked here would resume where neither it nor the transaction exists.  |

The sharp case is a durable run: park inside a transaction body and the process
that resumes it has no connection, no transaction and no way to know the writes
were rolled back. `noSuspend` is what turns that into a refusal quoting this
manifest's own sentence, rather than a corruption nothing detects.

Nothing changes for ordinary use — the attributes are a declaration, not a
restriction on statements — and `atomic` requires `noSuspend`, which the checker
enforces from the vocabulary entry rather than from a rule in code.

## What `transaction:` declares

`Sql.Query`, `Sql.Command` and `Sql.Selection` each take an optional
`transaction:` reference. It does **not** bind the statement to that transaction
— membership is still ambient. What it does is **assert a requirement**: this
statement must be reached through a transaction zone on its connection.

```yaml
kind: Sql.Command
metadata: { name: insertAccount }
transaction: !ref accountTx      # ← "I must run inside a transaction"
inputs:
  sql: "INSERT INTO accounts (email) VALUES (?)"
```

Two things follow.

**At runtime**, a dispatch that reaches this statement with no such zone open
raises `ERR_ZONE_REQUIRED`, naming the connection:

```
SQL.Command 'insertAccount': no SQL.Transaction zone open on
SQLite.Connection 'appDb': the statement would execute outside any transaction
```

**At check time**, `telo check` follows every statically visible path to the
statement and reports one that provably reaches it outside a transaction —
before the route is ever exercised:

```
error  Sql.Command 'insertAccount' requires a SQL.Transaction zone on
       SQLite.Connection 'appDb', and the path
       insertAccount → accountsApi.routes[0].handler is an inbound trigger
       registration — the handler runs on a fresh context driven by a request or
       timer, outside every zone.  ZONE_REQUIREMENT_UNSATISFIED
```

Omitting `connection:` is idiomatic and fully supported: the correlation is
derived from the transaction the statement names, exactly as the controller
derives the connection itself.

A statement declaring **no** `transaction:` asserts nothing and is checked
nowhere — including inside a transaction body, which it joins ambiently. That is
also the shape a library exports: its writes make no assertion, so an importer
wrapping them needs no declaration on either side.

## What the check reports

| Where the requirement ends up | Outcome |
| --- | --- |
| An enclosing `Sql.Transaction` on the same connection | satisfied, no diagnostic |
| An enclosing transaction on a **different** connection | `ZONE_REQUIREMENT_UNSATISFIED` — it would not be transactional there |
| An HTTP route / MCP tool / timer handler | `ZONE_REQUIREMENT_UNSATISFIED` — inbound work gets a fresh context |
| A detached dispatch, or a slot that detaches on *some* dispatch (a `Cache.View` with `revalidate: background`) | `ZONE_REQUIREMENT_UNSATISFIED` — detaching sheds every zone |
| An Application's `targets:` | `ZONE_REQUIREMENT_UNSATISFIED` — nothing encloses boot |
| A stream-completion handler | `ZONE_REQUIREMENT_DEFERRED` (warning) — the drain site decides |

The check under-approximates deliberately: where it cannot decide, it warns, and
the runtime assertion remains the enforcement.

## Bodies are `Telo.Executable`

`steps:` accepts any `Telo.Executable` — a `Telo.Sequence`, a `Telo.Value`,
anything with an entry point. Wire the body through a sequence rather than
naming a bound statement directly: a statement's `transaction:` ref and the
transaction's `steps:` ref are both injection sites, so wiring them to each
other is an init-order cycle, while a step's `invoke:` resolves at dispatch.

## Throws inside the body

A throw from the body rolls the transaction back and propagates unchanged, so
`Sql.Transaction` declares `throws: { inherit: true }`: what it can throw is
what its body can. A route whose handler is a transaction can therefore name a
body's structured code in `catches:` — `telo check` accepts it and the runtime
renders it, with every write made before the throw already discarded:

```yaml
kind: Sql.Transaction
metadata: { name: openAccount }
connection: !ref appDb
steps: !ref openAccountSteps   # inserts, then `throw: { code: ACCOUNT_REJECTED }`
---
kind: Http.Api
metadata: { name: accountsApi }
routes:
  - request: { path: /accounts, method: POST }
    handler: !ref openAccount
    returns:
      - status: 201
    catches:
      - when: !cel "error.code == 'ACCOUNT_REJECTED'"
        status: 409
```

## Rolling back part of a transaction

A nested `Sql.Transaction` joins the enclosing one flat: one commit, so a failure
anywhere rolls everything back. A controller that must attempt a write and carry
on when it fails — claiming a name and answering "taken" — cannot use that,
because on PostgreSQL a failed statement aborts the whole transaction.

For that, `@telorun/sql` offers two engine-neutral members, written in code, not
manifests:

- `SqlConnection.runInNestedTransaction(body, ctx?)` runs `body` in a savepoint
  of the transaction open on this connection. When `body` fails, only the
  savepoint is rolled back, the error is rethrown unchanged (a cancellation or a
  durable suspension included), and the caller's transaction continues and can
  still commit its other writes. With no transaction open it runs `body` in a
  transaction of its own. `body` receives the same `bind` as `runInTransaction`.
  A block holds the open transaction alone from its savepoint to its release,
  so its rollback never discards anything else. Sibling blocks on one open
  transaction run one at a time, in the order they were started. Every other
  statement on that transaction — a sibling step's `Sql.Command` or
  `Sql.Query`, a store's single-statement write, a nested `Sql.Transaction`
  joining flat — runs wholly before or wholly after each block, never inside
  its savepoint: a block waits for statements already running to finish, and a
  statement started while blocks are queued or running waits behind every one
  of them. Such statements are not ordered against each other, and while no
  block is queued or running they wait for nothing. Inside a running block
  nothing is ordered: its own statements, a block started inside it (which
  nests at once) and blocks started concurrently inside it run as its body
  issues them. If rolling back to the savepoint itself fails, the original
  error is still the one thrown, with the rollback failure attached as its
  `rollbackError` property (and logged at `error`).
- `isUniqueViolation(connection, error)` reads a failure as a unique-index or
  primary-key violation, as the connection's backend classifies it (its dialect
  answers; PostgreSQL `23505`, SQLite `SQLITE_CONSTRAINT_UNIQUE` /
  `SQLITE_CONSTRAINT_PRIMARYKEY`). It is false for any other failure, such as a
  `NOT NULL` violation or a syntax error.
- `isMissingTable(connection, error)` reads a failure as a statement naming a
  table that does not exist (PostgreSQL `42P01`; SQLite `SQLITE_ERROR` reporting
  `no such table`), so a consumer can tell a table its schema has not created yet
  from a database it cannot reach. It is false for any other failure, a missing
  column included.

## Migrations

A schema resource runs each pending migration in a transaction — every
statement of every entry commits together, or the whole batch rolls back on the
first failure. Statements that cannot run inside a transaction block (e.g.
PostgreSQL `CREATE INDEX CONCURRENTLY`) are therefore not supported there.

## Known gaps

- **Membership is not declarative.** A statement bound to transaction A executed
  inside transaction B *on the same connection* still runs in B: `transaction:`
  asserts that *a* qualifying transaction is open, not that a particular one is.
- **There is no way to say "must be transactional" without naming a
  transaction**, since the assertion rides the `transaction:` field.

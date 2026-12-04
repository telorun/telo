# The SQL rule store

`AlertRulesSql.Store` implements the `AlertRules.Store` contract (see the `alert-rules` module's [store contract](https://hub.telo.run/module/oci/ghcr.io/telorun/alert-rules/)) over two tables of the application's own database. It issues no DDL: each table is a resource declared with the engine module's table kind and listed in the engine `Schema`.

## Tables

| Slot | Holds |
| --- | --- |
| `groups` | one row per rule group — its lease and the group itself — and one row per saved version of a saved group |
| `state` | one row per series: the pending or firing state of one alert of one rule |

Every column is internal to the store. A row's value is kept whole as JSON text in `doc`, so a group, a version or a series state is answered exactly as it was written; the columns beside it are the ones a statement filters, orders or locks on. In `groups` those are `row_kind` (`group` or `version`), `group_id`, `name` (unique), `version`, `due_at` and the lease (`lease_owner`, `lease_token`, `lease_expires_at`); in `state`, `group_id`, `rule` and `fingerprint`. A group's `definition` is stored as it was given and never read. Instants are milliseconds since the Unix epoch, and the store reads no clock: every instant is handed to it by the evaluator.

## Transactions

`transaction` opens a database transaction on `connection`. When the caller opened a zone around a change, the transaction is bound to it before any statement, and a call made while that zone is ambient joins the transaction instead of opening another. A throw rolls back every write, so a handler that fails leaves the group it was announced from unsaved.

A handler's own SQL statements on `connection` run in this transaction too: the store kind enlists its connection (`x-telo-zone-enlists: /connection`), so the zone the rule operations open on the store is keyed on the connection as well. A statement on another connection runs outside it.

Rows read with `lock` are read `FOR UPDATE` where the engine has row locks, which is what lets two saves racing at one version end with exactly one winner: the second reads the first's version. An engine with a single writer takes its write lock when the transaction opens.

## Leases

Groups due at an instant are leased in one statement, passing over rows another replica holds (`SKIP LOCKED` on PostgreSQL). Only rows the caller may evaluate are eligible — a row with a `version` (a saved group) or one whose `name` is among the names the caller's ruler declares. The names are bound as one value, however many there are: the engine `Schema` renders the membership test (`= ANY(CAST(… AS text[]))` on PostgreSQL, `IN (SELECT value FROM json_each(…))` on SQLite), so no statement binds one parameter per name and none meets the engine's parameter limit. The statement gives each row a fencing token one higher than the last — the token outlives the lease, so a row's tokens only grow — and the evaluator's fenced commit then applies only while the lease is still the one it took. The eligible groups' `dueAt` and lease expiry give the next instant an evaluator wakes at.

## Deleting a group

`deleteGroups` removes the group's row, every saved version and every series state in one transaction.

## Requirements

The store needs two members of the engine `Schema` instance beyond addressing its tables: the lock-skipping clause and the single-value text list membership. A schema from an engine module older than either is refused when the store is created, naming the schema and its kind.

## Limits

A transaction that first reads a group that does not exist yet and then inserts it cannot lock it. On an engine with row locks, two replicas saving the very same new group name at the same moment both see no group; the unique `name` lets one insert and fails the other, with the database's own error rather than `VERSION_CONFLICT`. Saves over an existing group are decided by the locked read, and on an engine with a single writer the write lock taken at the start prevents it altogether.

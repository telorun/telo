# The SQL alert store

`AlertingSql.Store` implements the `Alerting.Store` contract (see the `alerting` module's store contract) over four tables and a queue table of the application's own database. It issues no DDL: each table is a resource declared with the engine module's table kind and listed in the engine `Schema`.

## Tables

| Slot | Holds |
| --- | --- |
| `alerts` | one row per alert, by its public id: labels, annotations, instants, acknowledgement and the groups that have not yet told of its resolution |
| `groups` | one row per alert group: its route, labels, receiver, pacing instants, lease and the manager's own state |
| `silences` | one row per silence |
| `notifications` | the notification log, one row per notification |
| `deliveries` | a table of the queue family (`QueueSqlite.Table`, `QueuePostgres.Table`) |

Every column is internal to the store. Instants are milliseconds since the Unix epoch; labels, matchers, payloads and the group's state are JSON text. The store reads no clock: every instant is handed to it by the manager.

## Transactions

`transaction` opens a database transaction on `connection`. When the caller opened a zone around a change, the transaction is bound to it, and a call made while that zone is ambient joins the transaction instead of opening another. A throw rolls back every write, deliveries included, so a handler that fails leaves the alert it was announced from unwritten.

A handler's own SQL statements and outbox enqueues on `connection` run in this transaction too: the store kind enlists its connection (`x-telo-zone-enlists: /connection`), so the zone the alerting kinds open on the store is keyed on the connection as well, and a statement on the connection inside it joins the transaction. A statement on another connection runs outside it, and an enqueue on another connection's queue is refused (`ERR_ZONE_REQUIRED`), failing the change. `telo check` does not yet follow an alert's announcement to the application's handlers, so that refusal is found when the handler first runs.

Rows read with `lock` are read `FOR UPDATE` where the engine has row locks. An engine with a single writer takes its write lock when the transaction opens, so a transaction that reads first and writes later is never refused because another writer got in between.

## Leases and deliveries

Groups due for a flush are leased in one statement, each getting a fencing token one higher than the last and skipping rows another replica holds.

A delivery is a row of the `deliveries` queue table under the queue name `alerting.<store name>` — a name no `Queue` of that table can hold, since a queue's name is an identifier. Its message id is the notification's id, so a flush replayed after a rollback stores nothing twice. Only the oldest unsettled delivery of each ordering key (the group, receiver and integration) is claimable, so deliveries of one key are handed out one at a time in order; a claim counts an attempt and holds the row until its lease ends. Instants of a delivery are written in the queue table's own storage form.

## Retention

`purge` deletes resolved alerts that belong to no group, silences that ended and notification log entries older than the cutoffs the manager derives from `retention`.

## Limits

A transaction that first reads a row that does not exist yet and then inserts it cannot lock it. On an engine with row locks, two replicas posting the very same new alert at the same moment both see it as new and the later write stands; on an engine with a single writer the write lock taken at the start prevents it.

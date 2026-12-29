# Changelog

## 0.11.0 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.10.0 - 2026-12-26
### Added
* Breaking: `QueueSql.TransactionalEnqueue` and `TransactionalEnqueueMany` with no stable `id` under a retry, a consumer handler or a durable run are refused; write an `id` per message.

## 0.9.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.
* The SQL queue store claims by id prefix through an index, takes the scoped claim and bounded stats of queue_store-1.

## 0.8.0 - 2026-12-20
### Added
* Requires the telo release whose kernel-clock waits keep an application running; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME instead of ending mid-wait.
### Fixed
* Waits, timeouts and retries run on the application clock (ctx.clock), so a host stepping its time drives them, and housekeeping timers never keep a finished app alive.

## 0.7.0 - 2026-12-13
### Added
* The transactional pair is renamed: `QueueSql.TransactionalEnqueue` and `QueueSql.TransactionalEnqueueMany` replace `QueueSql.Enqueue` and `QueueSql.EnqueueMany`. Breaking: the old kind names are no longer declared and stay unoccupied, so a plain enqueue can never take an outbox's place. The migration `QUEUE_SQL_ENQUEUE_RENAMED` rewrites a declaration in the old spelling under any import alias, and `telo migrate` writes it back; a third-party kind that `extends:` an old name is `EXTENDS_UNKNOWN_TARGET`.

## 0.6.0 - 2026-12-07
### Added
* `QueueSql.Enqueue` and `QueueSql.EnqueueMany` require any `atomic` zone keyed on the queue's connection instead of a `Sql.Transaction` zone, so an outbox enqueue in a domain-event handler joins a store's change when the store enlists that connection. An enqueue outside such a zone is still refused at check, at load and at a call.
* `QueueSql.Queue`'s store answers its `name` in `settings()`, so a consumer such as a crawler keys its own state by the queue's durable name.
* The SQL queue store answers hasWork, the exact is-anything-left question Queue.Drain asks.

## 0.5.0 - 2026-11-29
### Added
* The queue documentation writes the group key as !path "message.<member>"; the controller reads the same { root, path } binding as before.

## 0.3.2 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.3.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.2.0 - 2026-11-04
### Added
* New module: durable work queues kept in a table of the application's own database. QueueSql.Queue (abstract, extends Queue.AddressableQueue: connection, schema, table, name, optional groupBy) and QueueSql.Enqueue / QueueSql.EnqueueMany, which store messages inside the caller's open transaction on the queue's connection — the transactional outbox — and are refused by telo check outside one. Claims pass over rows another claimer holds and read only rows claimable now, retries and delays are visibility times on the database's clock, groups are delivered one message at a time in enqueue order (a message without a string group is refused with ERR_QUEUE_GROUP_INVALID), settled messages past retention are purged by the workers' claims, and a connection that can LISTEN/NOTIFY wakes idle workers. A broken store invariant is ERR_QUEUE_STORE_INCONSISTENT. Two queues with one name in one table are refused (QUEUE_NAME_DUPLICATE / ERR_QUEUE_NAME_DUPLICATE).

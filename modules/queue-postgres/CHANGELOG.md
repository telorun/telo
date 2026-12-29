# Changelog

## 0.12.0 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.11.0 - 2026-12-26
### Added
* Requires the next telo release, because the modules it imports now mark their retryable failures and repeated hazards.

## 0.10.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.
* The PostgreSQL queue store claims by id prefix through an index, takes the scoped claim and bounded stats of queue_store-1.

## 0.8.0 - 2026-12-13
### Added
* Re-exports the queue operations and the transactional enqueue, so an application imports this module alone and writes Enqueue, Worker, Stats, TransactionalEnqueue and the rest under its alias.
### Fixed
* Docs name the transactional enqueue by its new kind, `QueueSql.TransactionalEnqueue`, instead of the removed `QueueSql.Enqueue`.

## 0.7.0 - 2026-12-07
### Added
* Requires the next telo release: a module it imports now declares grammar only that release reads, so older runtimes refuse it at load.

## 0.4.0 - 2026-11-19
### Added
* Requires the telo release that applies library migrations, since the SQL module it imports now declares the `beforeMigrations:` → `prepare:` rename as a migration of its own.

## 0.3.2 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.3.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.2.0 - 2026-11-04
### Added
* New module: the PostgreSQL engine of the SQL work queue. QueuePostgres.Table (a Postgres.Table whose columns and indexes are all the queue's, the author naming only the table) and QueuePostgres.Queue (connection, schema and table narrowed to PostgreSQL's kinds). Claims use skipped row locks, and idle workers are woken by LISTEN/NOTIFY, an enqueue's notification delivered only when its transaction commits.

# Changelog

## 0.10.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.9.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.7.0 - 2026-12-13
### Added
* Re-exports the Once guard, so an application imports this module alone and writes it under its alias.

## 0.6.0 - 2026-12-07
### Added
* Requires the next telo release: a module it imports now declares grammar only that release reads, so older runtimes refuse it at load.

## 0.5.0 - 2026-11-19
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
* New module: the PostgreSQL engine of the transactional idempotency ledger. Table extends Postgres.Table with only the physical table name written by the author, every column and index internal and listed in the Postgres.Schema that creates it; Ledger narrows the connection, schema and table to PostgreSQL's kinds. Two ledgers claiming one name in one table are refused by telo check and when the second starts (IDEMPOTENCY_LEDGER_NAME_DUPLICATE). A concurrent transaction recording the same key waits on the ledger's unique index for the first to end, and the background sweep skips locked rows. Requires telo 0.122.0.

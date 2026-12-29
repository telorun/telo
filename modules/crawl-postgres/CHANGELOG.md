# Changelog

## 0.8.0 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.7.0 - 2026-12-26
### Added
* Requires the next telo release, because the modules it imports now mark their retryable failures and repeated hazards.

## 0.5.0 - 2026-12-21
### Added
* Break: the migration ledger is named by the stack's name (telo_schema_<name>_*), so tables of the default ledger are no longer read; keep the same name and re-create. Adds the sites and stack members.

## 0.2.0 - 2026-12-07
### Added
* A PostgreSQL wiring for the crawl module: one import over a connection gives a crawler its frontier and state, plus a target that creates the tables, so crawler replicas share one frontier and a crawl resumes after a restart.

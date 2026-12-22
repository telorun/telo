# Changelog

## 0.5.0 - 2026-12-21
### Added
* Break: the migration ledger is named by the stack's name (telo_schema_<name>_*), so tables of the default ledger are no longer read; keep the same name and re-create. Adds the sites and stack members.

## 0.2.0 - 2026-12-07
### Added
* A SQLite wiring for the crawl module: one import gives a crawler its frontier and state in a file inside a durable directory, plus a target that creates the tables, so a crawl on one machine resumes after a restart.

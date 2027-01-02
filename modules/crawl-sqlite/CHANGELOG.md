# Changelog

## 0.10.0 - 2027-01-02
### Added
* Breaking: runs on the telo that reads needs as `needs.<name>`, on which earlier versions of this module no longer start; run `telo upgrade` for its import.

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
* A SQLite wiring for the crawl module: one import gives a crawler its frontier and state in a file inside a durable directory, plus a target that creates the tables, so a crawl on one machine resumes after a restart.

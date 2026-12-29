# Changelog

## 0.10.0 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.7.0 - 2026-12-13
### Added
* Re-exports the key operations (Issue, List, Revoke, Rotate) and the shapes they read, so an application imports this module alone to write them; the verifier stays api-key's.

## 0.3.0 - 2026-11-19
### Added
* Requires the telo release that applies library migrations, since the SQL module it imports now declares the `beforeMigrations:` → `prepare:` rename as a migration of its own.

## 0.2.2 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.2.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.2.0 - 2026-11-06
### Added
* New module: the SQLite engine of the SQL API-key store. ApiKeySqlite.Table (a SQLite.Table whose columns and indexes are the store's own, listed in the SQLite.Schema that creates it) and ApiKeySqlite.Store (connection, schema, table, name, retention, prefix, scopes, maxLifetime); several application instances may share one database file. Two stores with one name in one table are refused by telo check (API_KEY_STORE_NAME_DUPLICATE) and at start.

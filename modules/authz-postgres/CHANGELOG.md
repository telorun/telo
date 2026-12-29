# Changelog

## 0.4.0 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.1.0 - 2026-12-13
### Added
* New module: the PostgreSQL engine of the stored role and assignment stores. AuthzPostgres.RoleTable and AssignmentTable (one field, table; every column internal, listed in the Postgres.Schema) and RoleStore and AssignmentStore, with the role and assignment operations, Permissions and RbacPolicy re-exported so one import configures them. Listings page in the database's own collation, stable across the pages of one store.

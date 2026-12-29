# Changelog

## 0.4.0 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.1.0 - 2026-12-13
### Added
* New module: the PostgreSQL engine of the stored user store. IdentityPostgres.UserTable (one field, table; every column internal, listed in the Postgres.Schema) and UserStore, with the six user operations and the User shape re-exported so one import writes CreateUser, UpdateUser, SetPassword and the rest.

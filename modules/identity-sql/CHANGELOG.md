# Changelog

## 0.1.0 - 2026-12-13
### Added
* New module: the SQL family's shared half of the stored user store. IdentitySql.UserStore is the abstract an engine module's store extends, and @telorun/identity-sql is the one engine-neutral implementation: one table per store with unique identifier and subject columns, a create that ignores a conflict on the identifier, a rename and a re-hash that run in a savepoint so a refused identifier never aborts the caller's transaction, and listing in identifier order by cursor.

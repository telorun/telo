# Changelog

## 0.1.0 - 2026-12-13
### Added
* New module: the SQLite engine of the stored role and assignment stores. AuthzSqlite.RoleTable and AssignmentTable (one field, table; every column internal, listed in the SQLite.Schema) and RoleStore and AssignmentStore, with the role and assignment operations, Permissions and RbacPolicy re-exported so one import configures them.

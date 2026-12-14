# Changelog

## 0.1.0 - 2026-12-13
### Added
* New module: the SQLite engine of the stored user store. IdentitySqlite.UserTable (one field, table; every column internal, listed in the SQLite.Schema) and UserStore, with the six user operations and the User shape re-exported so one import writes CreateUser, UpdateUser, SetPassword and the rest.

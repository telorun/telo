# Changelog

## 0.4.0 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.3.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.1.0 - 2026-12-13
### Added
* New module: stored roles and role assignments in tables of the application's own database, shared by every replica. AuthzSql.RoleStore and AuthzSql.AssignmentStore (abstract) with the engine-neutral implementation: a role is one row holding its permissions, a create, update, delete, grant and revocation is each one statement that joins the caller's open transaction, the policy reads a caller's roles and the roles' permissions with indexed reads, and listings page by cursor in the order the store's database collates names.

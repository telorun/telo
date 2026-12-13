# Changelog

## 0.1.0 - 2026-12-13
### Added
* New module: stored roles and role assignments in tables of the application's own database, shared by every replica. AuthzSql.RoleStore and AuthzSql.AssignmentStore (abstract) with the engine-neutral implementation: a role is one row holding its permissions, a create, update, delete, grant and revocation is each one statement that joins the caller's open transaction, the policy reads a caller's roles and the roles' permissions with indexed reads, and listings page by cursor in the order the store's database collates names.

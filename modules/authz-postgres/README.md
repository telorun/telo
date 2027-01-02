# Authz — PostgreSQL

Keep roles and role assignments in PostgreSQL tables beside the application's own data, so every replica sees a created, changed or deleted role and a granted or revoked assignment at its next decision. This is the PostgreSQL engine of [`authz-sql`](https://hub.telo.run/module/oci/ghcr.io/telorun/authz-sql/), which owns the contract and the implementation; this module adds the table and store kinds and brings the role and assignment operations under its own alias.

## Why use this

- **One import to configure it** — the eight operations (`CreateRole`, `GetRole`, `ListRoles`, `UpdateRole`, `DeleteRole`, `Assign`, `Unassign`, `ListAssignments`), `Permissions` and `RbacPolicy` are written under this module's alias. Import `authz` itself only for `DeclaredRoles`, `DeclaredAssignments`, `CelPolicy`, `Authorize`, `GetEffectivePermissions` and `ListAssignableRoles`.
- **Within what the administrator holds** — a role or a grant beyond the caller's own permissions is refused, and a mistyped permission fails before anything is written.
- **A change holds everywhere at once** — nothing is cached, and a write is one statement.
- **Declared storage** — the tables are resources you declare and list in the `PostgreSQL.Schema`, which creates and migrates them. The module issues no DDL.

## Kinds

| Kind | Role | Purpose |
| --- | --- | --- |
| `AuthzPostgres.AssignmentTable` | Provider | A table of the engine holding assignments: `table` (the physical name). Every column and index is internal. |
| `AuthzPostgres.RoleTable` | Provider | A table of the engine holding roles: `table`. Every column is internal. |
| `AuthzPostgres.AssignmentStore` | Provider | `connection`, `schema`, `table` (an `AssignmentTable`). |
| `AuthzPostgres.RoleStore` | Provider | `connection`, `schema`, `table` (a `RoleTable`) and `permissions`. |

## Example

```yaml
imports:
  Postgres: oci://ghcr.io/telorun/postgres@<version>
  Authz: oci://ghcr.io/telorun/authz@<version>
  Store: oci://ghcr.io/telorun/authz-postgres@<version>
targets:
  - !ref appSchema
---
kind: Store.AssignmentTable
metadata: { name: assignmentTable }
table: role_assignments
---
kind: Store.RoleTable
metadata: { name: roleTable }
table: roles
---
kind: Postgres.Schema
metadata: { name: appSchema }
connection: !ref db
tables: [!ref assignmentTable, !ref roleTable]
---
kind: Store.Permissions
metadata: { name: permissions }
permissions: { notes.read: {}, roles.manage: {} }
---
kind: Store.AssignmentStore
metadata: { name: assignments }
connection: !ref db
schema: !ref appSchema
table: !ref assignmentTable
---
kind: Store.RoleStore
metadata: { name: roles }
connection: !ref db
schema: !ref appSchema
table: !ref roleTable
permissions: !ref permissions
---
kind: Store.RbacPolicy
metadata: { name: rbac }
permissions: !ref permissions
roles:
  - { kind: Authz.DeclaredRoles, roles: { owner: { permissions: [notes.read, roles.manage] } } }
  - !ref roles
assignments:
  - { kind: Authz.DeclaredAssignments, subjects: { ada: [owner] } }
  - !ref assignments
```

The owner and its holder are declared, so they exist with no bootstrap write; every later role and grant is a row, written with `Store.CreateRole` and `Store.Assign`.

## Docs

- [PostgreSQL engine](./docs/postgres.md) — the tables, what is created, and what is particular to PostgreSQL.
- [The SQL stores](https://hub.telo.run/module/oci/ghcr.io/telorun/authz-sql/) — what a store guarantees, shared by every engine.

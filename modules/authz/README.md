# Authz

Authorization policies implementing `Auth.Policy`.

| Kind | What it is |
| --- | --- |
| `Authz.CelPolicy` | Ordered rules over the caller, action, resource and context; the first match decides, no match denies. With `rbac` a rule also reads `effective`. See [CEL policy](./docs/cel-policy.md). |
| `Authz.Permissions` | The closed vocabulary of permissions. See [permissions](./docs/permissions.md). |
| `Authz.DeclaredRoles` / `Authz.RoleLookup` | Roles written in the manifest, and the contract any role lookup meets. See [roles](./docs/roles.md). |
| `Authz.RoleStore` | Roles kept in a database, created, read, listed, changed and deleted at run time by `CreateRole`, `GetRole`, `ListRoles`, `UpdateRole` and `DeleteRole`, bounded by what the administrator holds. See [roles](./docs/roles.md). |
| `Authz.ListAssignableRoles` | The roles, declared and stored, that a caller may assign under a policy. See [roles](./docs/roles.md#listing-what-a-caller-may-assign). |
| `Authz.DeclaredAssignments` / `Authz.AssignmentLookup` | Role assignments keyed by issuer and subject, and the contract any assignment lookup meets. See [assignments](./docs/assignments.md). |
| `Authz.AssignmentStore` | Assignments kept in a database, granted, revoked and listed at run time by `Assign`, `Unassign` and `ListAssignments`; granting and revoking are bounded by what the administrator holds. See [assignments](./docs/assignments.md). |
| `Authz.RbacPolicy` | Allows an action the caller's assigned roles grant; a mistyped permission fails `telo check`. See [RBAC policy](./docs/rbac-policy.md). |
| `Authz.Authorize` | Asks a policy from inside a handler; a denial throws `ERR_AUTHZ_DENIED`. See [Authorize](./docs/authorize.md). |
| `Authz.GetEffectivePermissions` | The roles and permissions a caller holds. See [effective permissions](./docs/effective-permissions.md). |

Store implementations meet [the lookup contract](./docs/lookup-contract.md) and [the store contract](./docs/store-contract.md). A store's operations are written under the alias of the engine module that implements it.

```yaml
imports:
  Authz: oci://ghcr.io/telorun/authz@<version>
---
kind: Authz.CelPolicy
metadata: { name: orders }
rules:
  - when: !cel "principal == null"
    allow: false
    reason: sign in first
  - when: !cel "principal != null && action == 'GET /orders' && 'orders:read' in principal.scopes"
  - when: !cel "principal != null && action == 'POST /orders'"
    allow: false
    reason: write scope needed
    requiredScopes: [orders:write]
```

Permissions, roles and assignments written in the manifest, decided per request:

```yaml
kind: Authz.RbacPolicy
metadata: { name: rbac }
permissions:
  kind: Authz.Permissions
  permissions: { notes.read: {}, notes.write: {} }
roles:
  - kind: Authz.DeclaredRoles
    roles: { editor: { permissions: [notes.read, notes.write] } }
assignments:
  - kind: Authz.DeclaredAssignments
    subjects: { alice: [editor] }
```

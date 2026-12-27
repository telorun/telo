# Roles

A role is a list of permissions, and a caller holding several roles has the union of their permissions. Roles are looked up through `Authz.RoleLookup`, an abstract that answers, for a set of role names, the permissions each name it holds grants, and nothing else. A name it does not hold is absent from the answer, never an error.

`Authz.DeclaredRoles` is the lookup for roles written in the manifest:

```yaml
kind: Authz.DeclaredRoles
roles:
  reader: { permissions: [notes.read] }
  editor: { permissions: [notes.read, notes.write], description: Writes notes }
```

A role granting a permission the referring policy's `permissions` do not declare is refused by `telo check` (`REFERRER_RULE_VIOLATED`, naming `Authz.DeclaredRoles` and the role's policy) and the load refuses it as it refuses every analysis error. Role names follow the same naming rule as permissions.

## No inheritance, no wildcards

A role grants exactly what it lists.

- **No inheritance.** Nothing a role needs requires it, and a hierarchy in a stored role is one `telo check` cannot see. Write the permissions a role grants.
- **No wildcards.** Adding a permission to the catalog must never widen a role nobody edited. A pattern would also let a delegated administrator gain permissions added after the grant.

## Lookup order and shadowing

A policy's `roles` is an ordered list, resolved per name: the first lookup that holds a name decides it. The lookups are asked in order, each once for the names still unresolved, and none once every name is resolved. A declared role listed first therefore resolves without reading anything else.

A role of the same name in a later lookup is shadowed: it is never read, and editing it changes nothing.

A lookup is recognised by its methods, never by a class; `Authz.DeclaredRoles` is one implementation. The contract is [the lookup contract](./lookup-contract.md).

## Stored roles

A role store (`Authz.RoleStore`, implemented by a database module) keeps roles that are created, read, listed, changed and deleted at run time. It is listed in the policy's `roles` after any declared lookup. Its operations are written under the engine module's alias (`AuthzSqlite.CreateRole`), which re-exports them.

| Operation | Inputs | Answers |
| --- | --- | --- |
| `CreateRole` | `name`, `permissions`, `description?`, `by` | the `Authz.Role`; `ERR_AUTHZ_ROLE_EXISTS` when the name is taken (there is no upsert, which would silently replace a role someone meant to create) |
| `GetRole` | `name` | the role; `ERR_AUTHZ_ROLE_NOT_FOUND` |
| `UpdateRole` | `name`, `permissions?`, `description?`, `by` | the role; a merge: an omitted member is unchanged, `permissions` is replaced whole, `description: null` clears it; `ERR_AUTHZ_ROLE_NOT_FOUND` |
| `DeleteRole` | `name` | `{ deleted }`, false when no such role |
| `ListRoles` | `limit?` (1 to 1000, default 100), `cursor?` | `{ roles, next }` in name order; `next` is null on the last page |

A role name never changes; there is no rename, because declared roles and assignments in every store refer to it. A stored `description` is plain text of at most 1024 characters, never a translatable text.

`CreateRole` and `UpdateRole` refuse a permission the store's `permissions` lack with `ERR_AUTHZ_PERMISSION_UNKNOWN` (`data: { permissions }`), writing nothing. A permission later removed from the catalog stays in a stored role and grants nothing.

`by` is an `Authz.Actor`, `{ issuer, subject }` with a null issuer for this application's own callers, and is reported as `createdBy` or `updatedBy`. Map it from `request.principal`, never from a request body. An automated flow, such as a sign-up granting `member`, names a declared system actor (a subject assigned a declared role holding the permissions the flow grants).

A stored role named like a declared one is shadowed: it is listed, editing it changes nothing, and it grants nothing.

### Deleting an assigned role

Deleting a role leaves its assignments, which grant nothing and are still listed, because they may live in another store or in the manifest. To remove them first: `ListAssignments { role }`, `Unassign` each, then `DeleteRole`. Creating a deleted name again **revives** its assignments, so delete them first when the name must not return to its old holders.

### Delegated administration is bounded

`CreateRole`, `UpdateRole` and `Assign` name the `policy` they run under. Each refuses with `ERR_AUTHZ_PERMISSION_NOT_HELD` (`data: { permissions }` naming what `by` lacks) unless every permission the write grants is among `by`'s effective permissions under that policy, computed as `GetEffectivePermissions` computes them. For a role write the granted set is the role's new `permissions`; an `UpdateRole` that leaves `permissions` out grants nothing and is not bounded. Checks run in order: an unknown permission, then the bound, then the write.

`Unassign` and `DeleteRole` are not bounded: removing access is not escalation. There is no escape permission: the top role holds every permission in the catalog, and a declared owner is never locked out because a declared assignment cannot be removed through `Unassign`.

The operation's `store` must be one of the policy's lookups (`roles` for a role write, `assignments` for `Assign`): `AUTHZ_STORE_OUTSIDE_POLICY` at check and `ERR_AUTHZ_STORE_OUTSIDE_POLICY` at creation, because otherwise a write could be bounded against a policy that never reads the store.

A store that cannot be read or written is `ERR_AUTHZ_STORE_UNAVAILABLE` (the failure as `cause`); one that answers what its [contract](./store-contract.md) rules out is `ERR_AUTHZ_STORE_INCONSISTENT`, which no `retry:` repeats; a cursor a listing cannot read is `ERR_AUTHZ_CURSOR_INVALID`.

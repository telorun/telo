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

A role of the same name in a later lookup is shadowed: it is never read, and editing it changes nothing. `CreateRole` never makes one: it refuses a name any lookup of its `policy` holds, whatever the order.

## Listing what a caller may assign

`ListAssignableRoles` names a `policy` and takes `{ by }`. It answers `{ roles }`: each role `by` could give with `Assign`, as `{ name, description }`, a null description where the role has none. Declared and stored roles are listed together, lookup by lookup in the policy's order, a name once, as the policy resolves it, so a shadowed role is never offered in place of the one that decides. A role granting nothing is assignable by anyone and is listed with its description.

```yaml
kind: Authz.ListAssignableRoles
metadata: { name: assignable }
policy: !ref rbac
```

A role is listed when a lookup can enumerate it: `Authz.DeclaredRoles`, a role store, or a lookup implementing `declaredRoles()`. A lookup that only answers for names it is asked about still decides the names it holds, but contributes none of its own. A lookup or store that cannot be read is an error (`ERR_AUTHZ_LOOKUP_UNAVAILABLE`, `ERR_AUTHZ_STORE_UNAVAILABLE`), never a shorter list. The operation belongs to the policy, so it is written under `authz`'s own alias, not an engine module's.

A lookup is recognised by its methods, never by a class; `Authz.DeclaredRoles` is one implementation. The contract is [the lookup contract](./lookup-contract.md).

## Stored roles

A role store (`Authz.RoleStore`, implemented by a database module) keeps roles that are created, read, listed, changed and deleted at run time. It is listed in the policy's `roles` after any declared lookup. Its operations are written under the engine module's alias (`AuthzSqlite.CreateRole`), which re-exports them.

| Operation | Inputs | Answers |
| --- | --- | --- |
| `CreateRole` | `name`, `permissions`, `description?`, `by` | the `Authz.Role`; `ERR_AUTHZ_ROLE_EXISTS` when any role lookup of the `policy`, declared or stored, holds the name (there is no upsert, which would silently replace a role someone meant to create) |
| `GetRole` | `name` | the role; `ERR_AUTHZ_ROLE_NOT_FOUND` |
| `UpdateRole` | `name`, `permissions?`, `description?`, `by` | the role; a merge: an omitted member is unchanged, `permissions` is replaced whole, `description: null` clears it; `ERR_AUTHZ_ROLE_NOT_FOUND` |
| `DeleteRole` | `name`, `by` | `{ deleted }`, false when no such role |
| `ListRoles` | `limit?` (1 to 1000, default 100), `cursor?` | `{ roles, next }` in name order; `next` is null on the last page |

A role name never changes; there is no rename, because declared roles and assignments in every store refer to it. A stored `description` is plain text of at most 1024 characters, never a translatable text.

`CreateRole` and `UpdateRole` refuse a permission the store's `permissions` lack with `ERR_AUTHZ_PERMISSION_UNKNOWN` (`data: { permissions }`), writing nothing. A permission later removed from the catalog stays in a stored role and grants nothing.

`by` is an `Authz.Actor`, `{ issuer, subject }` with a null issuer for this application's own callers, and is reported as `createdBy` or `updatedBy`. Map it from `request.principal`, never from a request body. An automated flow, such as a sign-up granting `member`, names a declared system actor (a subject assigned a declared role holding the permissions the flow grants).

A stored role can still share its name with a declared one, when the role was declared after it was stored or was created under a policy without the declaration. Listed after the declaration, it is shadowed: the store lists it, editing it changes nothing, and it grants nothing.

### Deleting an assigned role

Deleting a role leaves its assignments, which grant nothing and are still listed, because they may live in another store or in the manifest. A role no lookup holds grants nothing, so `Unassign` removes its leftover assignments for any `by`, before or after the delete. Creating a deleted name again **revives** its assignments, so remove them when the name must not return to its old holders.

### Delegated administration is bounded

`CreateRole`, `UpdateRole`, `DeleteRole`, `Assign` and `Unassign` name the `policy` they run under and take `by`. Each refuses with `ERR_AUTHZ_PERMISSION_NOT_HELD` (`data: { permissions }` naming what `by` lacks) unless `by`'s effective permissions under that policy, computed as `GetEffectivePermissions` computes them, cover what the write touches. Giving a role and taking it away are bounded alike, by what the role grants and never by its name:

| Operation | `by` must hold |
| --- | --- |
| `CreateRole` | every permission in the new role |
| `UpdateRole` with `permissions` | every permission in the new list and every one taken out |
| `UpdateRole` without `permissions` | nothing: a description grants and removes nothing |
| `DeleteRole` | every permission of the store's own role |
| `Assign`, `Unassign` | every permission of the role as the policy resolves it |

Only permissions the policy declares count. A role still naming a permission that was retired from the catalog can therefore be edited, unassigned and deleted. A role no lookup holds cannot be assigned (`ERR_AUTHZ_ROLE_NOT_FOUND`) and can always be unassigned.

Checks run in order: an unknown permission, then, for a change to an existing role, whether it exists, then the bound, then the write. `CreateRole` asks whether the name is taken after the bound. A refused call writes nothing. There is no escape permission: the top role holds every permission in the catalog, and a declared owner is never locked out because a declared assignment cannot be removed through `Unassign`.

The check reads the role and then writes, so a role another administrator changes between the two is judged as it was read.

The operation's `store` must be one of the policy's lookups (`roles` for a role write, `assignments` for `Assign` and `Unassign`): `AUTHZ_STORE_OUTSIDE_POLICY` at check and `ERR_AUTHZ_STORE_OUTSIDE_POLICY` at creation, because otherwise a write could be bounded against a policy that never reads the store.

A store that cannot be read or written is `ERR_AUTHZ_STORE_UNAVAILABLE` (the failure as `cause`); one that answers what its [contract](./store-contract.md) rules out is `ERR_AUTHZ_STORE_INCONSISTENT`, which no `retry:` repeats; a cursor a listing cannot read is `ERR_AUTHZ_CURSOR_INVALID`.

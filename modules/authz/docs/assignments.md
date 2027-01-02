# Assignments

An assignment gives a caller a role. It is keyed by the caller's **issuer and subject**, as OpenID Connect identifies a user by `iss` and `sub`: two issuers can mint the same subject, so a caller of one issuer never receives the roles assigned to another's `alice`. A null issuer is this application's own principals, such as local users and API-key owners.

Assignments are looked up through `Authz.AssignmentLookup`, an abstract that looks up the roles held by an (issuer, subject) pair and nothing else. It knows nothing of what a role grants: only the policy's `roles` list does.

`Authz.DeclaredAssignments` is the lookup for assignments written in the manifest, one issuer per declaration:

```yaml
assignments:
  - kind: Authz.DeclaredAssignments
    subjects: { alice: [admin], bob: [editor] }
  - kind: Authz.DeclaredAssignments
    issuer: https://login.acme.example
    subjects: { alice: [reader] }
```

An assigned role no role lookup of the policy declares is refused by `telo check` (`REFERRER_RULE_VIOLATED`, naming `Authz.DeclaredAssignments`). It is judged only while every lookup in the policy's `roles` declares its role names (`Authz.DeclaredRoles` does); any other lookup in the list makes the check refuse nothing, since it may hold the role. At run time an assigned role nobody holds grants nothing.

## Stored assignments

An assignment store (`Authz.AssignmentStore`, implemented by a database module) keeps assignments granted, revoked and listed at run time, for every issuer in one store. List it in the policy's `assignments`. Its operations are written under the engine module's alias.

| Operation | Inputs | Answers |
| --- | --- | --- |
| `Assign` | `issuer` (required, null for this application's own callers), `subject`, `role`, `by` | `{ assigned }`, false when the caller already held the role |
| `Unassign` | `issuer`, `subject`, `role`, `by` | `{ unassigned }`, false when the store held no such row; a declared assignment is never removed |
| `ListAssignments` | `issuer?`, `subject?` (needs `issuer`), `role?`, `limit?`, `cursor?` | `{ assignments, next }` in issuer, subject and role order, a null issuer first |

`Assign` refuses a role no role lookup of its `policy` holds (`ERR_AUTHZ_ROLE_NOT_FOUND`), so a limited administrator cannot assign themselves an unknown name and inherit whatever is later created under it, and refuses with `ERR_AUTHZ_PERMISSION_NOT_HELD` unless `by` holds every permission the role grants under that policy. `by` is reported as the assignment's `createdBy`.

`Unassign` names a `policy` too, and its store must be one of that policy's `assignments`. Taking a role away is bounded as granting it is: `by` must hold every permission the role grants. A role no lookup holds grants nothing, so its leftover assignments can always be removed. `ListAssignableRoles` answers [the roles a caller may assign](./roles.md#listing-what-a-caller-may-assign).

```yaml
kind: Authz.Unassign
metadata: { name: revoke }
store: !ref assignments
policy: !ref rbac
```

See [roles](./roles.md#delegated-administration-is-bounded) for the bound, and for deleting a role that is still assigned: its assignments stay listed and grant nothing.

## Issuers

`Auth.TrustedHeader` without `principalIssuer` yields a principal with a null issuer, the same issuer as a local user. When an application mixes a trusted proxy with local users, set `principalIssuer` so the proxy's subjects stay apart.

## Roles a token asserts are never read

A principal's own `roles` and `permissions` are strings in the namespace of whoever asserted them: a token's `roles` claim is filled into the principal by default, so an identity provider sending `roles: [admin]` would otherwise get your local `admin`. `Authz.RbacPolicy` ignores both and reads only assignments. To trust an identity provider's roles, write a rule that names the issuer it trusts in an [`Authz.CelPolicy`](./cel-policy.md):

```yaml
kind: Authz.CelPolicy
metadata: { name: trusted }
rules:
  - when: !cel "principal != null && principal.issuer == 'https://login.acme.example' && 'admin' in principal.roles"
```

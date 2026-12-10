# Authz.GetEffectivePermissions

What a caller may do, by the resolution the policy decides with, so a screen hiding a button never disagrees with what is enforced.

```yaml
kind: Authz.GetEffectivePermissions
metadata: { name: whatMayIDo }
policy: !ref rbac
```

Inputs: `{ issuer, subject }`, `issuer` required and nullable. Output: `{ roles, permissions }`, each in name order. `roles` are the assigned roles some role lookup holds, `permissions` what they grant within the catalog. The roles and permissions a token asserts never appear.

It answers for any caller: a front end asks about its own from `request.principal`, an admin screen about anyone behind a route whose `authorization` requires it. A lookup that cannot be read throws `ERR_AUTHZ_LOOKUP_UNAVAILABLE`.

## `effective` in a CEL policy

An `Authz.CelPolicy` with `rbac: !ref rbac` sees `effective.roles` and `effective.permissions` in every rule's `when`: the same set, empty when anonymous, read once per decision. Without `rbac`, `effective` is not in scope and `telo check` reports `CEL_UNKNOWN_IDENTIFIER`.

```yaml
kind: Authz.CelPolicy
metadata: { name: notesPolicy }
rbac: !ref rbac
rules:
  - when: !cel "'notes.admin' in effective.permissions"
  - when: !cel "principal != null && resource != null && 'notes.write' in effective.permissions && resource.owner == principal.subject"
```

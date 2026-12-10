# Authz.RbacPolicy

A policy deciding from permissions, roles and assignments. It allows an action when the action is one of the caller's **effective permissions**.

```yaml
kind: Authz.RbacPolicy
metadata: { name: rbac }
permissions:
  kind: Authz.Permissions
  permissions:
    notes.read: { description: Read every note }
    notes.write: { description: Create notes }
roles:
  - kind: Authz.DeclaredRoles
    roles:
      reader: { permissions: [notes.read] }
      editor: { permissions: [notes.read, notes.write] }
assignments:
  - kind: Authz.DeclaredAssignments
    subjects: { alice: [editor] }
```

| Field | Meaning |
| --- | --- |
| `permissions` | The [catalog](./permissions.md), inline or `!ref`. |
| `roles` | An ordered list of [role lookups](./roles.md); the first that holds a name decides it. |
| `assignments` | A list of [assignment lookups](./assignments.md); every one is read on every decision. |

## How a request is decided

1. The principal's issuer and subject are looked up in every assignment lookup.
2. Each assigned name is resolved through `roles`: lookups are asked in order, each once for the names still unresolved.
3. The effective permissions are the union of what those roles grant, intersected with the catalog.
4. The action is allowed exactly when it is one of them.

Nothing is cached, so a revoked assignment or an edited role holds at the next request on every replica. An assignment naming a role no lookup holds grants nothing.

An anonymous request is denied with reason `anonymous`. A denial's reason names the missing permission in one form whether or not the permission is declared. The transport's 403 never says which.

A lookup that cannot be read throws `ERR_AUTHZ_LOOKUP_UNAVAILABLE`, with the lookup's own failure as `cause`, so the transport answers 503, never 403. A cancellation passes through.

## A mistyped action fails the check

`action` is annotated as a known value of the catalog's names. A literal that is none of them is `VALUE_UNKNOWN` in `telo check` and refuses the load, on a route (`authorization: { policy: !ref rbac, inputs: { action: notes.raed } }`) and in an [`Authz.Authorize`](./authorize.md) step alike:

```
"notes.raed" is not one of notes.read, notes.write.
```

A **computed** action is never refused: it is a question the request asks. An undeclared one is denied like any permission the caller lacks, so a client choosing the value can neither raise a server error nor tell a declared permission from an undeclared one.

## Reading it from CEL

An [`Authz.CelPolicy`](./cel-policy.md) naming the policy as `rbac` reads the same set as `effective`. [`Authz.GetEffectivePermissions`](./effective-permissions.md) answers it for any caller.

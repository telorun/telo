# The lookup contract (`@telorun/authz`)

A store implementing a role lookup or an assignment lookup is recognised by its methods, never by a class, so it may live in another repository. The interfaces ship as the code specifier `@telorun/authz`, which also exports the guards (`isRoleLookup`, `isAssignmentLookup`) and [what a policy instance answers](#what-a-policy-answers).

Every method answers an **outcome**, never a code, and takes the invocation context last. A failure of the storage is thrown as it arrives; the policy raises it as `ERR_AUTHZ_LOOKUP_UNAVAILABLE` with the failure as `cause`.

| Lookup | Method | Answer |
| --- | --- | --- |
| Role lookup | `permissionsOfRoles(names, ctx?)` | `{ outcome: "answered", roles: [{ name, permissions }] }`: the names it holds; one it does not is absent. |
| Role lookup, optional | `declaredRoles()` | Every role a manifest writes, as `{ name, permissions, description }` with a null description where there is none; lets the policy list them and refuse an undeclared permission at load. |
| Assignment lookup | `rolesOf({ issuer, subject }, ctx?)` | `{ outcome: "answered", roles: [name…] }`. `issuer` is null for this application's own callers. |

The stores that also create, change and list rows extend these contracts: see [the store contract](./store-contract.md).

A lookup is asked only for names still unresolved, once per decision; it must not cache.

## What a policy answers

An `Authz.RbacPolicy` instance is recognised by `isEffectiveReader` (a caller's effective roles and permissions) and, for code that administers it, by `isAdministeredPolicy`:

| Method | Answer |
| --- | --- |
| `effectiveOf({ issuer, subject }, ctx?)` | `{ roles, permissions }`, in name order. |
| `roleLookups()`, `assignmentLookups()` | The policy's lookups in its order. The stores among them pass `isRoleStore` / `isAssignmentStore`. |
| `grantsOf(role, ctx?)` | The declared permissions the role grants, or null when no lookup holds it. |
| `withinCatalog(permissions)` | Those the policy declares, in name order. |
| `policyRoles(ctx?)` | Every role the lookups can enumerate, as `{ name, permissions, description, lookup }`: lookup by lookup in the policy's order, a name once, `permissions` limited to declared ones, `lookup` the one that decides the name. |
| `declaredPermissions()` | The permissions the policy declares, in declared order, as `{ name, description }`; `description` is the text record as written, or null. |

`policyRoles` enumerates a lookup through `declaredRoles()`, or through `listRoles` when it is a [role store](./store-contract.md). A lookup offering neither lists nothing, and still shadows the names it holds. A role store that fails or breaks its contract is `ERR_AUTHZ_STORE_UNAVAILABLE` or `ERR_AUTHZ_STORE_INCONSISTENT`; another lookup, `ERR_AUTHZ_LOOKUP_UNAVAILABLE`.

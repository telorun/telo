# The lookup contract (`@telorun/authz`)

A store implementing a role lookup or an assignment lookup is recognised by its methods, never by a class, so it may live in another repository. The interfaces ship as the code specifier `@telorun/authz`, which also exports the guards (`isRoleLookup`, `isAssignmentLookup`) and the effective-permission reader an `Authz.RbacPolicy` instance answers (`isEffectiveReader`).

Every method answers an **outcome**, never a code, and takes the invocation context last. A failure of the storage is thrown as it arrives; the policy raises it as `ERR_AUTHZ_LOOKUP_UNAVAILABLE` with the failure as `cause`.

| Lookup | Method | Answer |
| --- | --- | --- |
| Role lookup | `permissionsOfRoles(names, ctx?)` | `{ outcome: "answered", roles: [{ name, permissions }] }`: the names it holds; one it does not is absent. |
| Role lookup, optional | `declaredGrants()` | Every `{ role, permission }` a manifest writes; lets the policy refuse an undeclared permission at load. |
| Assignment lookup | `rolesOf({ issuer, subject }, ctx?)` | `{ outcome: "answered", roles: [name…] }`. `issuer` is null for this application's own callers. |

The stores that also create, change and list rows extend these contracts: see [the store contract](./store-contract.md).

A lookup is asked only for names still unresolved, once per decision; it must not cache.

# The store contract (`@telorun/authz`)

A **role store** extends a role lookup and an **assignment store** extends an assignment lookup. Each is recognised by its methods, never by a class or by having imported this module, so a backend may live in another repository. The interfaces ship as the code specifier `@telorun/authz` with the guards `isRoleStore` and `isAssignmentStore`, beside the [lookup contract](./lookup-contract.md) they extend.

**A store stores and answers outcomes; the operations own every code**, the permission bound, the merge rules and the cursor envelope, so two backends cannot disagree about them. A method answers an outcome, never a code, and takes the invocation context last, so a remote call can be cancelled with it. A failure of the storage is thrown as it arrives: the operation raises it as `ERR_AUTHZ_STORE_UNAVAILABLE` with the failure as `cause`, and an answer the contract rules out as `ERR_AUTHZ_STORE_INCONSISTENT`. A cancellation and a durable suspension pass through unchanged. A store never caches.

The methods are shaped for a database that answers one conditional statement: a create is a conflict-ignoring insert, an update one conditional `UPDATE`, an assignment one conditional insert or delete, and a listing a seek by the last key.

## Role store

A kind providing a role store `extends: Authz.RoleStore`, which declares its `permissions` slot (an `Authz.Permissions`). Its instance implements `permissionsOfRoles` of the role lookup and:

| Method | Answers |
| --- | --- |
| `permissionNames()` | The names of the catalog its `permissions` slot holds. |
| `createRole({ name, permissions, description, by })` | `{ outcome: "created", role }`, or `{ outcome: "taken" }` when the name is held, nothing written. One conflict-ignoring insert on `name`. |
| `getRole(name)` | `{ outcome: "found", role }` or `{ outcome: "absent" }`. |
| `updateRole({ name, permissions?, description?, by })` | `{ outcome: "updated", role }` or `{ outcome: "absent" }`. One conditional update: an absent `permissions` or `description` is unchanged, `permissions` is replaced whole, `description: null` clears it. Sets `updatedAt` and `updatedBy`. |
| `deleteRole(name)` | `{ outcome: "deleted" }` or `{ outcome: "absent" }`. |
| `listRoles({ limit, after? })` | `{ outcome: "page", roles, next? }` in name order as the store's database collates names, or `{ outcome: "cursorInvalid" }`. |

A `StoredRole` is `{ name, permissions, description, createdAt, updatedAt, createdBy, updatedBy }`: `description` is plain text or null, the instants are timestamps on the store's own clock, and an actor is `{ issuer, subject }` with `issuer` null for this application's own callers. The operation hands the store `permissions` sorted and without repeats, and reports what the store answers.

## Assignment store

A kind providing an assignment store `extends: Authz.AssignmentStore`. Its instance implements `rolesOf` of the assignment lookup and:

| Method | Answers |
| --- | --- |
| `assign({ issuer, subject, role, by })` | `{ outcome: "assigned" }`, or `{ outcome: "held" }` when the row exists, nothing written. One conditional insert on (`issuer`, `subject`, `role`), so two racing calls answer `assigned` once. |
| `unassign({ issuer, subject, role })` | `{ outcome: "unassigned" }` or `{ outcome: "absent" }`. Removes the store's own row only; a declared assignment is not the store's. |
| `listAssignments({ filter, limit, after? })` | `{ outcome: "page", assignments, next? }` or `{ outcome: "cursorInvalid" }`. |

A `StoredAssignment` is `{ issuer, subject, role, createdAt, createdBy }`. The `filter` holds only the members the caller wrote: `issuer` absent means every issuer and null means this application's own callers, `subject` appears only with `issuer`, and `role` narrows to one role. The order is a stable total order that stays the same across the pages of one store; it need not be binary order, and a backend need not force a collation. Rows list in (`issuer`, `subject`, `role`) order, a null issuer first and each compared as the store's database collates text, whatever the filter, so an index led by `role` serves a role filter without a second ordering.

## Listing and the cursor

**The tail is the backend's, the envelope the operation's.** `after` in and `next` out are text only the store reads, typically the last key of the page. The operation wraps `next` into the public cursor with a version and a digest binding it to the operation, the store's declared name and the filter, and unwraps it before the call, so a cursor of another listing is `ERR_AUTHZ_CURSOR_INVALID` before the store is asked. A store answers a tail it cannot read as its own with `cursorInvalid`, before issuing any statement.

A tail is a position, never a credential: treat it as untrusted on every call, bind each field as a value in an ordering comparison and never into statement text. `next` is present only when more rows exist: ask for `limit + 1` rows, or check after the page. A page never holds more than `limit` rows.

A store lists its own rows, so a stored role a declared one shadows is listed though it grants nothing, and a stored assignment of a role that was deleted is still listed.

## What each operation checks first

The operations, not the store, refuse a permission the store's `permissionNames()` lack (`ERR_AUTHZ_PERMISSION_UNKNOWN`) and a grant the caller does not hold under the policy (`ERR_AUTHZ_PERMISSION_NOT_HELD`), in that order and before the store is asked to write. A store may assume both were checked.

## A kind carries the static rules

A role store kind `extends: Authz.RoleStore` and inherits `AUTHZ_PERMISSIONS_MISMATCH`, the referrer rule refusing a store whose `permissions` declare other names than the policy listing it. A kind written in `base:` form inherits no rule, so it restates that rule under the same code; the operations' `AUTHZ_STORE_OUTSIDE_POLICY` is theirs and needs no restating.

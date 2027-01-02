# The role API

`AuthzUi.Api` is a mount serving roles and assignments as JSON.

| Key | | Holds |
|---|---|---|
| `policy` | required | the `Authz.RbacPolicy` whose roles are shown and whose permissions the caller must hold |
| `assignments` | required | the `Authz.AssignmentStore` roles are given in, one of the policy's `assignments` |
| `roles` | optional | the `Authz.RoleStore` roles are created in, one of the policy's `roles`; omitted, no route writes a role and no role is editable |

The policy's `permissions` declare `roles.read`, `roles.manage` and `roles.assign`; one missing is `VALUE_UNKNOWN` at `telo check` and when the application loads. A store the policy does not list is `AUTHZ_STORE_OUTSIDE_POLICY`. A caller nobody authenticated is denied on every route but `GET /-/effective-permissions`, which answers them an empty list, so an API mounted without a verifier answers no data.

## Routes

| Route | Permission | Answers |
|---|---|---|
| `GET /` | `roles.read` | `{ rows, total, next: null }`: every role of the policy in one page |
| `GET /{role}` | `roles.read` | one role |
| `POST /` | `roles.manage` | creates a role from `{ name, permissions?, description? }`; 201 with the role |
| `PATCH /{role}` | `roles.manage` | changes `permissions` and `description`; a member left out is unchanged, `null` clears it |
| `DELETE /{role}` | `roles.manage` | 204 |
| `GET /-/permissions?search=` | `roles.read` | `{ choices: [{ name, description }], next: null }`: the declared permissions, each description in the request's language, narrowed over name and description |
| `GET /-/effective-permissions` | any caller | `{ permissions }`: every permission the caller holds under the policy, in name order; `[]` for somebody nobody authenticated |
| `GET /-/assignments?subject=&issuer=&role=&limit=&cursor=` | `roles.read` | `{ assignments, next }`: the stored assignments |
| `GET /-/assignable?search=` | `roles.assign` | `{ choices: [{ name, description }], next: null }`: the roles this caller may give, narrowed over name and description |
| `POST /-/assignments` | `roles.assign` | `{ assigned }`, from `{ subject, role, issuer? }` |
| `DELETE /-/assignments?subject=&role=&issuer=` | `roles.assign` | `{ unassigned }` |

A `subject` with no `issuer` is this application's own caller.

The `{role}` of `PATCH` and `DELETE` is held to a role name, printable ASCII without spaces and at most 128 characters; any other is a 400 `ERR_INPUT_INVALID`.

A role is `{ name, description, permissions, editable }`:

```json
{ "name": "support", "description": "Helps people sign in", "permissions": ["users.read", "users.manage"], "editable": true }
```

- Roles are read lookup by lookup in the policy's order, and the first holding a name wins, so a shadowed role is listed once.
- `editable` is true for a role of the API's own `roles` store.
- `permissions` holds only permissions the policy declares, in the order it declares them. Saving a role that still names a retired permission drops it, and asks the caller to hold what remains.

## What a caller may change

Nobody grants or takes away a permission they do not hold: creating, changing, deleting, giving and removing a role are bounded by the caller's own permissions, as [`authz`'s operations](https://hub.telo.run/module/oci/ghcr.io/telorun/authz/) bound them.

## Refusals

A refusal is a problem document with its `code`, its `data` where the code has any, and a `detail` to show a person, in the request's language.

| Status | Code | `detail` |
|---|---|---|
| 400 | `ERR_AUTHZ_PERMISSION_UNKNOWN` | A permission chosen here no longer exists. Reload the page and try again. |
| 400 | `ERR_AUTHZ_CURSOR_INVALID` | none |
| 400 | `ERR_INPUT_INVALID` | the server's own, with `data.issues` |
| 403 | `ERR_AUTHZ_PERMISSION_NOT_HELD` | This change grants or takes away permissions you do not hold. |
| 404 | `ERR_AUTHZ_ROLE_NOT_FOUND` | This role no longer exists. |
| 409 | `ERR_AUTHZ_ROLE_EXISTS` | A role with this name already exists. |
| 500 | `ERR_AUTHZ_STORE_INCONSISTENT` | none |
| 503 | `ERR_AUTHZ_STORE_UNAVAILABLE`, `ERR_AUTHZ_LOOKUP_UNAVAILABLE` | This is not possible right now. Try again later. |

Deleting a role that is still assigned is allowed: its assignments stay and grant nothing.

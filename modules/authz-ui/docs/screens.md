# The role screens

Every screen takes the `api` it reads and writes, and `basePath`, the path that API is mounted at.

## What somebody sees

Each part of a screen is drawn for those who hold the permission its route asks for, which the screen reads from `GET /-/effective-permissions` of its API. A part somebody may never use is left out rather than disabled, and no request that would be refused for that reason is sent.

| Screen | Drawn with | Without it |
|---|---|---|
| `RoleList` | `roles.read`; the create button also takes `roles.manage` | "You do not have access to this." |
| `RoleCreate` | `roles.manage` and `roles.read` | "You do not have access to this." |
| `RoleDetail` | `roles.read`; changing and deleting also take `roles.manage` | the title and "You do not have access to this." |
| `SubjectRoles` | the list with `roles.read`, "Remove" also with `roles.assign`; the form giving a role with `roles.assign` | nothing at all, with neither permission |

What depends on the person or role at hand, such as a role granting more than the caller holds, is still refused when it is tried. A permission lost while a page is open shows when the page is next opened. A read of the permissions that fails shows its error in place of the screen.

## The ready router

`AuthzUi.RoleManager` holds all of them as pages linked to each other, wherever it is mounted:

| Page | Shows |
|---|---|
| `/` | the roles, with a button adding one; pressing a role opens it in a drawer |
| `/-/new` | the new-role form |
| `/{role}` | one role |

Over an API with no `roles` store the router has no new-role page and no button, and every role is shown read-only.

## Each screen on a page of your own

Screens placed alone link to nothing, since they cannot know where the others stand; write your own `Ui.Link`, or pass `create` and `press`.

| Kind | Takes |
|---|---|
| `AuthzUi.RoleList` | `create`, a button (`{ label, to }`); `press`, what pressing a role does, over `row.name` |
| `AuthzUi.RoleCreate` | |
| `AuthzUi.RoleDetail` | `role`, required |
| `AuthzUi.SubjectRoles` | `subject`, required; `issuer` |

## The person or role a screen is about

`role` and `subject` name what the screen is about: a fixed value, or an expression over the variables of the page placing it, whatever they are called.

```yaml
kind: Ui.Page
path: /people/{user}
title: Person
children: [{ kind: AuthzUi.SubjectRoles, api: !ref roleApi, basePath: /api/roles, subject: !cel "params.user" }]
```

`telo check` judges the expression against that page: a variable the page's path lacks is `CEL_UNKNOWN_FIELD` at the key. The key is read when the screen is drawn, so it cannot read what is bound around the screen (`row`, `data`, `values`), which is `CEL_UNKNOWN_IDENTIFIER`. A page per person or role, reached from a list's `press`, is how one is opened from a row.

## Adding a role needs a role store

`AuthzUi.RoleCreate` over an API without `roles` is `AUTHZ_UI_ROLE_STORE_MISSING` at `telo check`. A library handed its `api` as a `resources:` input cannot be judged there (`RESOURCE_RULE_SKIPPED`), and the screen is refused when the application starts, with `ERR_AUTHZ_UI_ROLE_STORE_MISSING`.

```yaml
kind: Ui.Page
metadata: { name: rolesPage }
path: /roles
title: Roles
children:
  - kind: AuthzUi.RoleList
    api: !ref roleApi
    basePath: /api/roles
    press: { label: Open, to: { kind: Ui.Navigate, href: { path: !ref rolePage, pathParams: { role: !cel "row.name" } } } }
---
kind: Ui.Page
metadata: { name: rolePage }
path: /roles/{role}
title: Role
children: [{ kind: AuthzUi.RoleDetail, api: !ref roleApi, basePath: /api/roles, role: !cel "params.role" }]
```

`RoleDetail` is titled with the role's name, so a page placing it writes no title of its own. The description and permissions are one card, and "Delete role" is a card beneath it. A role the application fixes, and any role without `roles.manage`, is one card to read.

## A person's roles

`AuthzUi.SubjectRoles` lists the roles stored for the person `subject` names, removes any, and gives another from those you may give, all in a card of its own with its heading: do not wrap it in one. Place it beside whatever shows that person. Assignments written in the manifest are not listed and cannot be removed.

`issuer` names the system that signs those people in, for callers of another issuer than this application's own:

```yaml
kind: Ui.Page
metadata: { name: partnerPage }
path: /people/{subject}
title: Person
children:
  - { kind: AuthzUi.SubjectRoles, api: !ref roleApi, basePath: /api/roles, subject: !cel "params.subject", issuer: "https://login.partner.example" }
```

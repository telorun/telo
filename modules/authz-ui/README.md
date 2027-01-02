# authz-ui

Screens for managing roles and permissions over [`authz`](https://hub.telo.run/module/oci/ghcr.io/telorun/authz/), and the JSON API they call: list the roles, create, edit and delete them, choose what each one allows, and give people roles or take them away. Nobody grants or removes more than they hold themselves. It names no user store, so it serves an application keeping its own users as well as one whose callers another system signs in.

## Kinds

| Kind | What it is |
|---|---|
| `AuthzUi.Api` | The role and assignment routes, mounted on a server ([the API](docs/api.md)) |
| `AuthzUi.RoleManager` | Every role screen as one router, mounted in an application ([the screens](docs/screens.md)) |
| `AuthzUi.RoleList` | Every role of the policy |
| `AuthzUi.RoleCreate` | A form adding a role |
| `AuthzUi.RoleDetail` | The role `role` names, changed or deleted |
| `AuthzUi.SubjectRoles` | The roles of the person `subject` names, given and removed |

## Use

The API takes the policy that decides who may do what, the role store roles are written to and the assignment store they are given in. The policy's permissions declare `roles.read`, `roles.manage` and `roles.assign`.

```yaml
kind: AuthzUi.Api
metadata: { name: roleApi }
policy: !ref policy
roles: !ref roles
assignments: !ref assignments
---
kind: AuthzUi.RoleManager
metadata: { name: roleManager }
api: !ref roleApi
basePath: /api/roles
```

Mount the API with the verifier that says who is calling, and the router in your application's `mounts:`.

```yaml
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - path: /api/roles
    mount: !ref roleApi
    authentication: { verifiers: [{ verifier: !ref sessionVerifier, from: !ref fromSessionCookie }] }
  - { path: /, mount: !ref app, authentication: { anonymous: allow } }
```

```yaml
kind: UiReact.App
metadata: { name: app }
title: Desk
theme: !ref UiReact.defaultTheme
router:
  kind: Ui.PageRouter
  mounts:
    - { path: /roles, router: !ref roleManager }
```

The pages themselves are served to everybody. Each screen draws only what its viewer may do, and the routes refuse a caller without the permission whatever is drawn.

## Languages

The screens and refusals are written in English and shipped in German, Spanish, French, Hindi, Italian, Japanese, Korean, Dutch, Polish, Portuguese, Russian, Turkish, Ukrainian and Chinese. List the ones you serve in the application's `translations.catalogs`, beside `ui`'s and those of `http-server`, which word the refusals the server raises itself:

```yaml
translations:
  catalogs: [!ref AuthzUi.polishTranslations, !ref Ui.polishTranslations, !ref Http.polishTranslations]
```

A `Telo.TextTranslations` of your own, listed later, rewords any text.

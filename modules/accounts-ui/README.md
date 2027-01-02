# accounts-ui

Sign-in, account and user-management screens over [`accounts`](https://hub.telo.run/module/oci/ghcr.io/telorun/accounts/), and the JSON API they call. Somebody signs in, signs up, accepts an invitation, sets a forgotten password, changes their name, address and password, and ends their sessions; an administrator invites people, who become users only when they accept, and creates, disables and deletes users and sets their passwords. Sessions are kept in a cookie.

Every form that sets a password says the realm's [password policy](https://hub.telo.run/module/oci/ghcr.io/telorun/accounts/) before anything is typed, so a form needs no wording of yours when `passwords.minLength` or `passwords.requiredCharacters` changes.

Which of it exists follows from the [realm](https://hub.telo.run/module/oci/ghcr.io/telorun/accounts/): a realm without `email` has no reset or address change, one without `email.invitations` no invitation, one without `signUp` no sign-up, and one without `administration.setup.firstRun` no first-run screen. No route, page, link or button is there for a flow that is not wired.

## Kinds

| Kind | What it is |
|---|---|
| `AccountsUi.AccountApi` | The routes a person uses for themselves ([the API](docs/api.md)) |
| `AccountsUi.UserAdminApi` | The user-management and invitation routes |
| `AccountsUi.SignInPages` | Sign in, sign up, forgotten password and the pages mailed links open, as one router ([the screens](docs/screens.md)) |
| `AccountsUi.AccountPages` | Name, address, password and sessions, as one router |
| `AccountsUi.UserManager` | The user list, adding somebody and each user, as one router |
| `AccountsUi.InvitationManager` | The pending invitations and inviting somebody, as one router |
| `AccountsUi.SignInForm`, `SignUpForm`, `ForgotPasswordForm`, `SetupForm` | The forms on their own |
| `AccountsUi.Profile`, `ChangePasswordForm`, `SessionList` | One's own account, on your own pages |
| `AccountsUi.UserList`, `UserCreate`, `UserDetail` | User management, on your own pages |
| `AccountsUi.InvitationList`, `InvitationCreate` | Invitations, on your own pages |
| `AccountsUi.CurrentSession` | The shape `GET /session` answers |

## Use

Give the account API the realm and the cookie, mount it with `anonymous: allow`, and mount the router where the realm's `email.linkBaseUrl` leads.

```yaml
kind: HttpDispatch.HostCookie
metadata: { name: sessionCookie }
name: session
---
kind: AccountsUi.AccountApi
metadata: { name: accountApi }
realm: !ref realm
cookie: !ref sessionCookie
budget: { kind: RateLimit.Budget, store: !ref counters, limit: 30, window: 10m }
---
kind: AccountsUi.SignInPages
metadata: { name: signInPages }
api: !ref accountApi
basePath: /api/account
```

```yaml
kind: UiReact.App
metadata: { name: app }
title: Notes
theme: !ref UiReact.defaultTheme
router:
  kind: Ui.PageRouter
  mounts:
    - { path: /sign-in, router: !ref signInPages }
```

```yaml
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
trustProxy: 1
mounts:
  - { path: /api/account, mount: !ref accountApi, authentication: { anonymous: allow } }
  - { path: /, mount: !ref app, authentication: { anonymous: allow } }
```

The account API checks sessions itself on the routes that need one. The user API is mounted behind a session verifier:

```yaml
- path: /api/users
  mount: !ref userApi
  authentication:
    verifiers:
      - verifier: { kind: Session.Verifier, sessions: !ref sessions }
        from: { kind: Http.FromCookie, cookie: !ref sessionCookie, scheme: Session }
```

The cookie is a `__Host-` cookie, so browsers keep it only over HTTPS or on `localhost`.

## Who is signed in

`GET /session` answers `{ user, permissions }`, `user` null for nobody, so a page can show a link only to some people:

```yaml
kind: Ui.QueryView
query: { kind: Ui.Query, url: /api/account/session, model: !ref AccountsUi.CurrentSession }
content:
  - kind: Ui.Link
    text: Users
    to: { kind: Ui.Navigate, href: { path: !ref userManager } }
    visible: !cel "'users.read' in data.permissions"
```

## Languages

The screens and refusals are written in English and shipped in German, Spanish, French, Hindi, Italian, Japanese, Korean, Dutch, Polish, Portuguese, Russian, Turkish, Ukrainian and Chinese. List the ones you serve in the application's `translations.catalogs`, beside those of `accounts` (the mails), `ui`, `http-server` (the refusals the server raises itself) and, with roles shown, `authz-ui`:

```yaml
translations:
  catalogs: [!ref Accounts.polishTranslations, !ref AccountsUi.polishTranslations, !ref Ui.polishTranslations, !ref Http.polishTranslations]
```

A `Telo.TextTranslations` of your own, listed later, rewords any text.

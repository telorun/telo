---
status: draft
priority: high
depends-on: [2026-12-30-accounts-and-sign-in.md]
packages: [modules/federation, modules/accounts, modules/accounts-ui, modules/identity, modules/identity-sql, modules/identity-sqlite, modules/identity-postgres, modules/oauth-client, examples, docs]
refinement: not-ready
---

# Signing in through Google and other providers

## Problem

An `Accounts.Realm` signs people in by password only.

- **Nothing identifies a person through an external provider.** `OAuthClient.Callback` stores a grant to call an API and leaves the ID token unverified. `GoogleSignIn.BrowserSignIn`, despite its name, stores one API grant for the whole application: it answers nothing about who signed in and starts no session.
- **A user record cannot say which provider accounts are theirs,** and nothing decides when a provider account may enter an existing user, which done wrong hands the user to a stranger.
- **An application cannot go without passwords.** `passwords` is required on the realm, so one that wants only Google still keeps a password store and its reset pages.

## Constraints

None.

## Surface

**Added**

`federation` module

- `Federation.IdentityProvider` — abstract: a party that says who a person is. Carries `title`, the button's text and required, and `logo` (`svg`), its mark.
- `Federation.OpenIdProvider` — any OpenID Connect provider: `issuer`, `clientId`, `clientSecret`, `scopes`, `authorizationParams`, `emailVerified`, `admit`.
- `Federation.SignInAttempts` — the pending sign-ins: `store`, `name`.
- `Federation.StartSignIn`, `Federation.CompleteSignIn` — the two halves of a sign-in through a provider: `provider`, `attempts`.
- `Federation.Identity` — shape: `issuer`, `subject`, `email`, `emailVerified`, `name`, `claims`.
- `ERR_FEDERATION_PROVIDER_UNAVAILABLE` — the provider could not be reached.
- `@telorun/federation` — code export.

`accounts` and `accounts-ui`

- `federation` on `Accounts.Realm` — `identities`, `providers`.
- `Accounts.StartProviderSignIn`, `Accounts.CompleteProviderSignIn`, `Accounts.DisconnectProvider` — sign-in through a provider, connecting one while signed in, and removing one.
- The refusal reasons of those operations ([below](#operations)), also sent as `data.reason`.
- The `/providers/…` routes of `AccountsUi.AccountApi` ([below](#routes)).
- `AccountsUi.ConnectedProviders` — a screen of its own, also on `AccountPages`.
- `__Host-sign-in-attempt` — the cookie binding a provider sign-in to its browser.
- `?reason=` — why a provider sign-in was refused, on the page it began on.

`identity` and its engines

- `Identity.ExternalIdentityStore`, `Identity.MemoryExternalIdentityStore` — which provider accounts belong to which user.
- `Identity.ExternalIdentity` — the shape of one link: `subject`, `issuer`, `externalSubject`, `createdAt`.
- `Identity.LinkExternalIdentity`, `Identity.UnlinkExternalIdentity`, `Identity.ListExternalIdentities` — the operations over it.
- `ExternalIdentityTable`, `ExternalIdentityStore` in `identity-sqlite` and `identity-postgres`.

Others

- `@telorun/oauth-client` — code export: discovery, the authorize address and the code exchange.
- `GoogleSignIn.IdentityProvider` (connectors repository) — `title`, `logo`, `clientId`, `clientSecret`, `hostedDomain`.
- `GoogleSignIn.logo` (connectors repository) — a function answering Google's own mark as SVG.
- `google/consent` with `GoogleConsent.BrowserConsent` (connectors repository).

**Changed**

- `Accounts.Realm.passwords` — optional; at least one of `passwords` and `federation` is written.
- `password` of `Accounts.CreateUser` and `Accounts.CreateFirstAdministrator` — null in a realm without `passwords`.
- `Accounts.InviteUser` — in a realm without `passwords`, mails a link to the sign-in page with no token.
- `ACCOUNTS_CAPABILITY_MISSING`, `ACCOUNTS_UI_CAPABILITY_MISSING` and their twins — also judge `passwords` and `federation`.
- `examples/user-accounts` — gains a stand-in OpenID provider.

**Removed**

- `GoogleSignIn.BrowserSignIn` (connectors repository) — becomes `GoogleConsent.BrowserConsent`; the `site` need moves with it.

## Vocabulary

None. `+0 −0`. Everything is module surface.

## Impact

- **Performance:** none on existing paths; a provider sign-in makes the provider's own token and userinfo requests.
- **Complexity:** one new module; one more store contract over memory and SQL; two code exports; a browser-bound sign-in protocol with ID-token verification; one controller in the connectors repository; and one linking rule that must stay exact because an error in it is an account takeover.

## Solution

### Modules

| Module | Holds | Imports |
|---|---|---|
| `federation` | who a person is according to a provider | `oauth-client`, `jose`, `one-time` |

`identity` gains the external identities. `accounts` imports `federation` and holds the linking rule; `accounts-ui` gains the routes and buttons.

### The realm

`federation` holds `identities`, an `Identity.ExternalIdentityStore`, and `providers`, a map of any `Federation.IdentityProvider`. `store` also keeps the pending sign-ins. A provider is declared where the realm is, or handed in with it: its `logo` decides what is drawn, and reading another module's export there is `BRANCH_UNDECIDABLE`.

### Who a user is

| How the user came to exist | Identifier | `emailVerifiedAt` |
|---|---|---|
| A provider vouches for the address | the address | set |
| A provider vouches for nothing | generated: `external-` and 26 lower-case characters | null |

An address is vouched for when the provider says it is verified, or when the person opened a link mailed to it. A generated identifier is shown beneath the person's name, and replaced by an address through the address change. An address a provider sends that is no address counts as none sent. An unclaimed invitation now also has no provider linked.

### Signing in through a provider

An attempt is a `OneTime.Links` token: the token is the OAuth `state`, a value in a short-lived cookie is its `holder`, and its data carries the nonce, the PKCE verifier, the return address and whether the session is to be remembered. It works once, for ten minutes, in the browser that began it. `OpenIdProvider` verifies the ID token's signature, algorithm, issuer, audience, authorized party, expiry and nonce, and that userinfo describes the same subject.

`emailVerified` is a condition over the provider's claims and is false when omitted, because some providers send addresses their users can edit. `admit` is a condition over the claims saying who may use the provider at all. `scopes` is `[openid, email, profile]` when omitted, and replaces that whole when written; `openid` is always asked for, since without it no ID token arrives.

`logo: { svg }` is the provider's mark as SVG text, normally embedded with `!include-text`, so no visitor's browser asks another host for it. It is drawn by `Ui.Svg` in its own colours and at the size its file declares, 20 by 20, in a row before the button, on the sign-in page and among the connected providers. Its alternative text is empty, since the button names the provider. Without `logo` the button stands alone.

`Accounts.CompleteProviderSignIn` decides in this order:

| | Case | Answer |
|---|---|---|
| 0 | The attempt was begun by a signed-in person | the provider account is linked to them and no session starts; `connectedElsewhere` when it belongs to another user, `sessionEnded` when their session is over |
| 1 | The provider account is linked | that user signs in; `disabled`, here and below, before anything is linked or proven |
| 2 | The provider vouches, and the user with that address has it proven | linked, signed in |
| 3 | The provider vouches, and that user is an unclaimed invitation | linked, proven, signed in; the invitation stops working |
| 4 | The provider vouches, but that user has an unproven address and another way in | `signInRequired`: they sign in that way and connect the provider on the account page |
| 5 | The provider sends an address it does not vouch for, and both `email` and `passwords` are wired | `emailUnproven`: they sign in or sign up with the address, then connect the provider |
| 6 | Nobody matches | a user is created where `signUp` admits them, else `notAdmitted` |

Without either block there is no other way in to point at, so the address is dropped and case 6 applies. The answer in case 5 is the same whether or not the address has an account.

In case 6 the user is written, then the link. Losing a race for the link deletes the new user and signs in the one holding it. A link to a user that no longer exists is removed and the sign-in goes on as if unlinked. The local principal always has a null issuer and the user's own subject, so role assignments do not depend on how someone signed in.

**Google** is `GoogleSignIn.IdentityProvider` in the connectors repository: its own controller under `Federation.IdentityProvider`, over the OpenID implementation `@telorun/federation` exports. It vouches for an address only when Google calls it verified and it is a `gmail.com` address or belongs to a Workspace domain, which is Google's own rule. `hostedDomain` limits sign-in to one Workspace domain. It shows no logo unless one is written, because a screen reads only what the author wrote; `GoogleSignIn.logo()` answers Google's mark. Its docs say that a mark beside a button is not Google's own button, on which app verification may insist. `BrowserSignIn` moves to `google/consent` as `BrowserConsent`, named for what it does.

### The return address

- **The provider's return address is written nowhere.** The start route builds it from the request's `Origin` and its own mounted path: `<origin><mount path>/providers/<key>/callback`. A forged `Origin` gains nothing, since the provider accepts only registered addresses. A missing one is 400. An application answering on several hosts works on each.
- **A refused sign-in returns to the page it began on** with `?reason=`, a finished connect without it. That page is the path of the start request's `Referer`, used only when it is of the same origin. It travels in the OAuth `state`, after the token, so it survives an attempt that expired, was already used or lost its cookie to a second tab. It counts only as a path of this application: one leading `/` not followed by `/` or `\`, no `?`, `#` or control character, at most 512 characters. Otherwise, and without one, it is `returnTo`. The cookie is cleared when an attempt is used, and left alone on `attemptInvalid`, where it may belong to another tab.

### Operations

*Client* and *session* are as in the accounts plan.

| Operation | Blocks | Inputs | Answer | Reasons and codes |
|---|---|---|---|---|
| `StartProviderSignIn` | `federation` | `provider`, `redirectUri`, `page?`, `persistent?`, `connectTo?`: `{ subject, sessionId }` | `url`, `holder`, `expiresAt` | `ERR_FEDERATION_PROVIDER_UNAVAILABLE` |
| `CompleteProviderSignIn` | `federation` | `provider`, `state`, `code`, `error`, `iss`, `holder`, client | session, or `{ signedIn: false, connected: true }`; each with `page`, null when there is none | `attemptInvalid`, `denied`, `tokenInvalid`, `notAdmitted`, `signInRequired`, `emailUnproven`, `disabled`, `sessionEnded`, `connectedElsewhere`; `ERR_FEDERATION_PROVIDER_UNAVAILABLE` |
| `DisconnectProvider` | `federation` | `subject`, `provider` | `{ disconnected }` | `notConnected`, `lastWayIn` |

`persistent: true` over sessions declaring none is `ERR_INPUT_INVALID` at `/persistent`, before the person is sent away.

**The last way in stays.** A provider cannot be disconnected when the user has no password and no other provider. Connecting and disconnecting each write an `accounts.change` record.

### Realms without passwords

- **Operations.** `SignIn`, `ChangePassword`, `SignUp`, `RequestSignUp`, `CompleteSignUp`, `AcceptInvitation`, `RequestPasswordReset`, `ResetPassword` and `SetUserPassword` need `passwords`, and so do their routes, pages and screens. `SignInForm` shows its password form with `passwords` and its buttons with `federation`.
- **Signing up** is case 6 under `signUp.admit`; it has no operation or page of its own.
- **Invitations** carry no token; the mail links to the sign-in page, and case 3 claims the invitation when the provider vouches for the address. Such an invitation never expires: it stands until it is claimed or the user is deleted. Where both blocks are written, a provider sign-in still claims one whose link has expired.
- **The first administrator** has no password to check, so `CreateFirstAdministrator` continues with an existing user who is not disabled when they are an unclaimed invitation or their address is proven, and otherwise answers `identifierTaken`.

### Routes

| Route | Access | Runs |
|---|---|---|
| `POST /providers/{provider}/start` | public | `StartProviderSignIn`, answering `{ url }` |
| `GET /providers/{provider}/callback` | public | `CompleteProviderSignIn`, answering a redirect |
| `POST /providers/{provider}/connect`, `DELETE /providers/{provider}` | session | `StartProviderSignIn` with `connectTo`; `DisconnectProvider` |

They exist only with `federation`. None spends the API's `budget`, so coming back from a provider never answers 429, and none of the public ones lists a verifier, so an expired session cookie never blocks signing in again. `GET /profile` and `GET /{subject}` also answer the user's providers.

### The screens

The sign-in page has a button per provider. "Remember me" is one checkbox, and holds for whichever button is pressed. The account page lists the connected providers, with connect and disconnect.

A person who came through a provider may have no password. The change-password screen says so instead of asking for the current one. With `email` wired and a proven address, a button mails them a link to set the first; with an unproven one, the text says to confirm it first; without `email`, that an administrator can set one, where there is `administration`.

### Documentation and release

- `federation`'s `docs/`, README and hub description; the `accounts` pages on realms without passwords and on linking; `identity`'s store-contract and operations pages; `oauth-client`'s security page points to `federation` for identity. One benefits-ledger entry: sign-in with Google.
- The texts added to `accounts-ui` are added to its 14 catalogs. Fragments for every unit; floors are measured with `telo release floor`.
- The connectors change is one pull request in that repository, opened after the release that publishes `federation`. Its controller importing a published module's code export is the first of its kind there, so it is tried before the rest is built on it.
- Two things are tried before the rest: a `logo`, embedded and computed, deciding what a ready router draws; and, in a browser, one "Remember me" box holding for the password form and every provider button.

## Decisions

- **`federation` is new rather than part of `oauth-client`.** That module answers whether an application may call an API; adding identity would load token verification into every API connector.
- **External identities are a store, not claims.** Only a store can hold a provider account unique.
- **Link on a proven address, never on an equal one.** Linking on any equal address is the known pre-hijacking attack. Always refusing would leave an invited person with no way in.
- **An unvouched address is refused with a next step, not mailed a link.** A mailed link would need its own binding to the browser that began the sign-in. Dropping the address silently would give an existing user a second, empty account.
- **Google is a controller, not a kind extending `OpenIdProvider`.** A kind extending another hands over values fixed at start, and its rules read the claims of each sign-in. Data fields for them would put Google's exception into a generic kind; function references would turn every author's one-line condition into a declaration.
- **A logo is SVG text, not an address.** An address would tell its host about every visitor to the sign-in page, or make every author serve a file; a `Ui.Icon` has one colour.
- **An identifier is generated where no provider vouches,** rather than optional: a null one would reach every store, cursor and screen.
- **A person without a password sets the first one by mail, not from a live session,** which is not proof enough to add a lasting way in.
- **Connecting is a sign-in attempt carrying the signed-in person, not its own operation,** which would be a second start sharing one completion. It begins with a `POST`: a `GET` would let another site attach its own provider account to a signed-in victim.
- **Attempts are `one-time` tokens, not records of their own.** A second single-use, browser-bound record would be a second place for the same takeover bug.
- **The page an attempt began on travels in `state`, not in its record or cookie,** which are both gone in the case that needs it most, an attempt that expired.

## Verify

- Provider sign-in, connect and disconnect work in a browser against `examples/user-accounts`.
- Removing `federation` from the realm removes the buttons, the connected providers and their routes; removing `passwords` removes the password form, its pages and routes.
- Each of the cases 0 to 6 has a test. A user whose identifier is `victim@acme.example`, unproven and with a password, is never entered by a provider sign-in for that address.
- A realm with `federation` and `email` only invites an address, and a vouched sign-in claims it; an unvouched one there is case 6, never `emailUnproven`.
- Against a stand-in issuer, the Google preset vouches for a verified `gmail.com` address and for another domain with `hd`, not for another domain without it; the wrong `hd` under `hostedDomain` is `notAdmitted`. Each button shows `title`; a provider with a `logo` shows it in its own colours with no request to another host, one without shows the button alone. The routes of `google/consent` pass the tests `BrowserSignIn` had.
- With no `SignInPages` on the same host, a provider user with a proven address gets the reset mail from the change-password page.
- `scopes: [email]` still asks for `openid`.
- A provider user with a proven address sets a password by mail, then disconnects the provider.
- A callback with a wrong state, nonce, audience or signature, one from another browser, and a replayed one each start no session. One arriving with an expired session cookie still signs in.
- A provider start with no `Origin` is 400; an application on two hosts completes a sign-in on each.
- A provider kind declared in a test module works in a realm with no change to `federation` or `accounts`.
- An attempt that expired, one whose cookie is gone and one from a second tab each return to their own page with `?reason=attemptInvalid`; a `state` carrying `//evil.example` goes to `returnTo`.
- In a realm with only a provider, ticking "Remember me" keeps somebody signed in across a browser restart, and leaving it does not.
- An invitation claimed through a provider leaves its mailed link `linkInvalid`.
- In a realm without `passwords`, a crash between creating the first administrator and the assignment, then a restart, leaves one administrator; a proven user with that address is granted the role, an unproven one with a provider is not.
- A provider sign-in from an address whose budget is spent still works.
- One contract suite runs over memory, SQLite and Postgres for external identities.

## Examples

### Beside passwords

Google and a company OpenID provider next to password sign-in, with sign-up limited to one domain. Before, the same application had no `federation` block, no provider imports and no table for external identities.

```yaml
kind: Telo.Application
metadata: { name: Notes, version: 1.0.0 }
lang: en
imports:
  Accounts: oci://ghcr.io/telorun/accounts@<version>
  AccountsUi: oci://ghcr.io/telorun/accounts-ui@<version>
  Federation: oci://ghcr.io/telorun/federation@<version>
  GoogleSignIn: oci://ghcr.io/telorun/google/sign-in@<version>
  Users: oci://ghcr.io/telorun/identity-sqlite@<version>
  Roles: oci://ghcr.io/telorun/authz-sqlite@<version>
  Authz: oci://ghcr.io/telorun/authz@<version>
  Session: oci://ghcr.io/telorun/session@<version>
  RateLimit: oci://ghcr.io/telorun/rate-limit@<version>
  Crypto: oci://ghcr.io/telorun/crypto@<version>
  Mail: oci://ghcr.io/telorun/mail@<version>
  CacheMemory: oci://ghcr.io/telorun/cache-memory@<version>
  KvStoreSql: oci://ghcr.io/telorun/kv-store-sql@<version>
  SQLite: oci://ghcr.io/telorun/sqlite@<version>
  Http: oci://ghcr.io/telorun/http-server@<version>
  HttpDispatch: oci://ghcr.io/telorun/http-dispatch@<version>
  Ui: oci://ghcr.io/telorun/ui@<version>
  UiReact: oci://ghcr.io/telorun/ui-react@<version>
variables:
  googleClientId: { env: GOOGLE_CLIENT_ID, type: string }
  companyIssuer: { env: COMPANY_ISSUER, type: string, format: uri }
  companyClientId: { env: COMPANY_CLIENT_ID, type: string }
  smtpHost: { env: SMTP_HOST, type: string }
  dbFile: { env: DB_FILE, type: string, x-telo-type: { name: Telo.HostPath, entry: file }, default: notes.db }
secrets:
  adminPassword: { env: ADMIN_PASSWORD, type: string, minLength: 15 }
  googleSecret: { env: GOOGLE_CLIENT_SECRET, type: string }
  companySecret: { env: COMPANY_CLIENT_SECRET, type: string }
ports: { http: { env: PORT, protocol: http, default: 8080 } }
needs: { site: { kind: Telo.PublicUrl, parameters: { port: http, primary: true } } }
targets:
  - !ref schema
  - name: firstAdministrator
    invoke: { kind: Accounts.CreateFirstAdministrator, realm: !ref realm }
    inputs: { identifier: ada@acme.example, password: !cel "secrets.adminPassword" }
  - !ref server
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.dbFile"
---
kind: Users.UserTable
metadata: { name: userTable }
table: users
---
kind: Users.ExternalIdentityTable
metadata: { name: identityTable }
table: external_identities
---
kind: Roles.AssignmentTable
metadata: { name: assignmentTable }
table: role_assignments
---
kind: SQLite.Schema
metadata: { name: schema }
connection: !ref db
tables: [!ref userTable, !ref identityTable, !ref assignmentTable]
---
kind: KvStoreSql.Store
metadata: { name: records }
connection: !ref db
table: account_records
---
# One instance; several replicas share a CacheRedis.Store, or each allows the whole budget.
kind: CacheMemory.Store
metadata: { name: counters }
---
kind: Session.Sessions
metadata: { name: sessions }
store: !ref records
name: web
idleTimeout: 1800s
absoluteLifetime: 43200s
persistent: { idleTimeout: 14d, absoluteLifetime: 60d }
---
kind: HttpDispatch.HostCookie
metadata: { name: sessionCookie }
name: session
---
kind: Accounts.Realm
metadata: { name: realm }
name: notes
users: { kind: Users.UserStore, connection: !ref db, schema: !ref schema, table: !ref userTable }
sessions: !ref sessions
store: !ref records
passwords:
  hasher: { kind: Crypto.PasswordHash, algorithm: argon2id }
  budget: { kind: RateLimit.Budget, store: !ref counters, limit: 10, window: 15m }
federation:
  identities: { kind: Users.ExternalIdentityStore, connection: !ref db, schema: !ref schema, table: !ref identityTable }
  providers:
    google:
      kind: GoogleSignIn.IdentityProvider
      title: Google
      logo: { svg: !cel "GoogleSignIn.logo()" }
      clientId: !cel "variables.googleClientId"
      clientSecret: !cel "secrets.googleSecret"
      hostedDomain: acme.example
    company:
      kind: Federation.OpenIdProvider
      title: Acme staff
      logo: { svg: !include-text ./acme.svg }
      issuer: !cel "variables.companyIssuer"
      clientId: !cel "variables.companyClientId"
      clientSecret: !cel "secrets.companySecret"
      scopes: [openid, email, profile]
      authorizationParams: { prompt: select_account }
      emailVerified: !cel "has(claims.email_verified) && claims.email_verified == true"
      admit: !cel "has(claims.department) && claims.department == 'support'"
email:
  transport:
    kind: Mail.Smtp
    host: !cel "variables.smtpHost"
    port: 587
    from: accounts@acme.example
  linkBaseUrl: !cel "trimSuffix(string(resources.site.url), '/') + '/sign-in'"
signUp: { admit: !cel "email != null && email.endsWith('@acme.example')" }
administration:
  policy:
    kind: Authz.RbacPolicy
    permissions: { kind: Authz.Permissions, permissions: { users.read: {}, users.manage: {} } }
    roles: [{ kind: Authz.DeclaredRoles, roles: { administrator: { permissions: [users.read, users.manage] } } }]
    assignments: [{ kind: Roles.AssignmentStore, connection: !ref db, schema: !ref schema, table: !ref assignmentTable }]
  setup: { role: administrator }
---
kind: AccountsUi.AccountApi
metadata: { name: accountApi }
realm: !ref realm
cookie: !ref sessionCookie
budget: { kind: RateLimit.Budget, store: !ref counters, limit: 30, window: 10m }
returnTo: /
---
kind: AccountsUi.UserAdminApi
metadata: { name: userApi }
realm: !ref realm
---
kind: AccountsUi.SignInPages
metadata: { name: signInPages }
api: !ref accountApi
basePath: /api/account
---
kind: AccountsUi.AccountPages
metadata: { name: accountPages }
api: !ref accountApi
basePath: /api/account
---
kind: AccountsUi.UserManager
metadata: { name: userManager }
api: !ref userApi
basePath: /api/users
---
kind: UiReact.App
metadata: { name: app }
title: Notes
theme: !ref UiReact.defaultTheme
router:
  kind: Ui.PageRouter
  layout:
    kind: Ui.PageLayout
    header:
      # Who is signed in decides the links; an administrator also sees the administration.
      - kind: Ui.QueryView
        query:
          kind: Ui.Query
          url: /api/account/session
          model:
            kind: Telo.JsonSchema
            schema:
              type: object
              required: [user, permissions]
              properties:
                user:
                  anyOf:
                    - { type: object, required: [identifier], properties: { identifier: { type: string } } }
                    - { type: "null" }
                permissions: { type: array, items: { type: string } }
        content:
          - kind: Ui.Link
            text: Sign in
            to: { kind: Ui.Navigate, href: { path: !ref signInPages } }
            visible: !cel "data.user == null"
          - kind: Ui.Link
            text: Your account
            to: { kind: Ui.Navigate, href: { path: !ref accountPages } }
            visible: !cel "data.user != null"
          - kind: Ui.Link
            text: Users
            to: { kind: Ui.Navigate, href: { path: !ref userManager } }
            visible: !cel "'users.read' in data.permissions"
  pages:
    - { kind: Ui.Page, path: /, title: Notes, children: [{ kind: Ui.Text, text: Notes, style: title }] }
  mounts:
    - { path: /sign-in, router: !ref signInPages }
    - { path: /account, router: !ref accountPages }
    - { path: /admin/users, router: !ref userManager }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
trustProxy: 1
mounts:
  - { path: /api/account, mount: !ref accountApi, authentication: { anonymous: allow } }
  - path: /api/users
    mount: !ref userApi
    authentication:
      verifiers:
        - verifier: { kind: Session.Verifier, sessions: !ref sessions }
          from: { kind: Http.FromCookie, cookie: !ref sessionCookie, scheme: Session }
  - { path: /, mount: !ref app, authentication: { anonymous: allow } }
```

The operator registers `https://<site>/api/account/providers/google/callback` in Google's console, and the same address with `company` at the other provider.

### Google only

No passwords: people are invited by address and come in through Google. The front and account pages are laid out by the application; `SignInPages` serves the address mails link to.

```yaml
kind: Telo.Application
metadata: { name: Desk, version: 1.0.0 }
lang: en
imports:
  Accounts: oci://ghcr.io/telorun/accounts@<version>
  AccountsUi: oci://ghcr.io/telorun/accounts-ui@<version>
  GoogleSignIn: oci://ghcr.io/telorun/google/sign-in@<version>
  Users: oci://ghcr.io/telorun/identity-sqlite@<version>
  Roles: oci://ghcr.io/telorun/authz-sqlite@<version>
  Authz: oci://ghcr.io/telorun/authz@<version>
  Session: oci://ghcr.io/telorun/session@<version>
  Mail: oci://ghcr.io/telorun/mail@<version>
  KvStoreSql: oci://ghcr.io/telorun/kv-store-sql@<version>
  SQLite: oci://ghcr.io/telorun/sqlite@<version>
  Http: oci://ghcr.io/telorun/http-server@<version>
  HttpDispatch: oci://ghcr.io/telorun/http-dispatch@<version>
  Ui: oci://ghcr.io/telorun/ui@<version>
  UiReact: oci://ghcr.io/telorun/ui-react@<version>
variables:
  googleClientId: { env: GOOGLE_CLIENT_ID, type: string }
  firstAdministrator: { env: FIRST_ADMINISTRATOR, type: string, format: email }
  smtpHost: { env: SMTP_HOST, type: string }
  dbFile: { env: DB_FILE, type: string, x-telo-type: { name: Telo.HostPath, entry: file }, default: desk.db }
secrets:
  googleSecret: { env: GOOGLE_CLIENT_SECRET, type: string }
ports: { http: { env: PORT, protocol: http, default: 8080 } }
needs: { site: { kind: Telo.PublicUrl, parameters: { port: http, primary: true } } }
targets:
  - !ref schema
  - name: firstAdministrator
    invoke: { kind: Accounts.CreateFirstAdministrator, realm: !ref realm }
    inputs: { identifier: !cel "variables.firstAdministrator", password: null }
  - !ref server
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.dbFile"
---
kind: Users.UserTable
metadata: { name: userTable }
table: users
---
kind: Users.ExternalIdentityTable
metadata: { name: identityTable }
table: external_identities
---
kind: Roles.AssignmentTable
metadata: { name: assignmentTable }
table: role_assignments
---
kind: SQLite.Schema
metadata: { name: schema }
connection: !ref db
tables: [!ref userTable, !ref identityTable, !ref assignmentTable]
---
kind: KvStoreSql.Store
metadata: { name: records }
connection: !ref db
table: account_records
---
kind: Session.Sessions
metadata: { name: sessions }
store: !ref records
name: web
idleTimeout: 1800s
absoluteLifetime: 43200s
---
kind: HttpDispatch.HostCookie
metadata: { name: sessionCookie }
name: session
---
kind: Accounts.Realm
metadata: { name: realm }
name: desk
users: { kind: Users.UserStore, connection: !ref db, schema: !ref schema, table: !ref userTable }
sessions: !ref sessions
store: !ref records
federation:
  identities: { kind: Users.ExternalIdentityStore, connection: !ref db, schema: !ref schema, table: !ref identityTable }
  providers:
    google:
      kind: GoogleSignIn.IdentityProvider
      title: Google
      logo: { svg: !cel "GoogleSignIn.logo()" }
      clientId: !cel "variables.googleClientId"
      clientSecret: !cel "secrets.googleSecret"
email:
  transport: { kind: Mail.Smtp, host: !cel "variables.smtpHost", port: 587, from: desk@acme.example }
  linkBaseUrl: !cel "trimSuffix(string(resources.site.url), '/') + '/welcome'"
administration:
  policy:
    kind: Authz.RbacPolicy
    permissions: { kind: Authz.Permissions, permissions: { users.read: {}, users.manage: {} } }
    roles: [{ kind: Authz.DeclaredRoles, roles: { administrator: { permissions: [users.read, users.manage] } } }]
    assignments: [{ kind: Roles.AssignmentStore, connection: !ref db, schema: !ref schema, table: !ref assignmentTable }]
  setup: { role: administrator }
---
kind: AccountsUi.AccountApi
metadata: { name: accountApi }
realm: !ref realm
cookie: !ref sessionCookie
returnTo: /account
---
kind: AccountsUi.UserAdminApi
metadata: { name: userApi }
realm: !ref realm
---
kind: UiReact.App
metadata: { name: app }
title: Desk
theme: !ref UiReact.defaultTheme
router:
  kind: Ui.PageRouter
  pages:
    - kind: Ui.Page
      path: /
      title: Desk
      children: [{ kind: AccountsUi.SignInForm, api: !ref accountApi, basePath: /api/account }]
    - kind: Ui.Page
      path: /account
      title: Your account
      children:
        - { kind: AccountsUi.Profile, api: !ref accountApi, basePath: /api/account }
        - { kind: AccountsUi.ConnectedProviders, api: !ref accountApi, basePath: /api/account }
        - { kind: AccountsUi.SessionList, api: !ref accountApi, basePath: /api/account }
  mounts:
    - { path: /welcome, router: { kind: AccountsUi.SignInPages, api: !ref accountApi, basePath: /api/account } }
    - { path: /users, router: { kind: AccountsUi.UserManager, api: !ref userApi, basePath: /api/users } }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
trustProxy: 1
mounts:
  - { path: /api/account, mount: !ref accountApi, authentication: { anonymous: allow } }
  - path: /api/users
    mount: !ref userApi
    authentication:
      verifiers:
        - verifier: { kind: Session.Verifier, sessions: !ref sessions }
          from: { kind: Http.FromCookie, cookie: !ref sessionCookie, scheme: Session }
  - { path: /, mount: !ref app, authentication: { anonymous: allow } }
```

A `ForgotPasswordForm` placed here is refused:

```console
$ telo check .
error RESOURCE_RULE_VIOLATED (ACCOUNTS_UI_CAPABILITY_MISSING): AccountsUi.ForgotPasswordForm needs `passwords` on the realm of its `api`, which has none.
```

### On the wire

Beginning a Google sign-in, and coming back as somebody whose address belongs to a user with an unproven address and a password:

```http
POST /api/account/providers/google/start
Origin: https://notes.example
Referer: https://notes.example/sign-in
Content-Type: application/json

{ "persistent": true }

HTTP/1.1 200 OK
Set-Cookie: __Host-sign-in-attempt=…; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600

{ "url": "https://accounts.google.com/o/oauth2/v2/auth?client_id=…&redirect_uri=https%3A%2F%2Fnotes.example%2Fapi%2Faccount%2Fproviders%2Fgoogle%2Fcallback&state=…&nonce=…&code_challenge=…" }
```

```http
GET /api/account/providers/google/callback?code=…&state=…
Cookie: __Host-sign-in-attempt=…

HTTP/1.1 302 Found
Location: /sign-in?reason=signInRequired
```

That person signs in with the password and presses Connect on the account page, which posts to `/api/account/providers/google/connect`; the same callback then links the account and returns to `/account`.

### Asking a provider who somebody is, without accounts

An application keeping no users can still ask a provider:

```yaml
kind: Telo.Application
metadata: { name: WhoAmI, version: 1.0.0 }
lang: en
imports:
  Federation: oci://ghcr.io/telorun/federation@<version>
  KvStoreMemory: oci://ghcr.io/telorun/kv-store-memory@<version>
  Http: oci://ghcr.io/telorun/http-server@<version>
  HttpDispatch: oci://ghcr.io/telorun/http-dispatch@<version>
variables:
  issuer: { env: ISSUER, type: string, format: uri }
  clientId: { env: CLIENT_ID, type: string }
secrets:
  clientSecret: { env: CLIENT_SECRET, type: string }
ports: { http: { env: PORT, protocol: http, default: 8080 } }
needs: { site: { kind: Telo.PublicUrl, parameters: { port: http, primary: true } } }
targets: [!ref server]
---
kind: Federation.OpenIdProvider
metadata: { name: provider }
title: Acme
issuer: !cel "variables.issuer"
clientId: !cel "variables.clientId"
clientSecret: !cel "secrets.clientSecret"
---
kind: Federation.SignInAttempts
metadata: { name: attempts }
store: { kind: KvStoreMemory.Store }
name: who-am-i
---
kind: Http.Api
metadata: { name: api }
routes:
  - request: { path: /, method: GET }
    handler: { kind: Federation.StartSignIn, provider: !ref provider, attempts: !ref attempts }
    inputs: { redirectUri: !cel "trimSuffix(string(resources.site.url), '/') + '/callback'" }
    returns:
      - status: 302
        headers: { Location: !cel "result.url" }
        cookies: [{ cookie: { kind: HttpDispatch.HostCookie, name: attempt }, value: !cel "result.holder", maxAge: 600s }]
  - request:
      path: /callback
      method: GET
      schema:
        query:
          type: object
          properties: { code: { type: string }, state: { type: string }, error: { type: string }, iss: { type: string } }
    handler: { kind: Federation.CompleteSignIn, provider: !ref provider, attempts: !ref attempts }
    inputs:
      state: !cel "request.query.?state.orValue('')"
      code: !cel "'code' in request.query ? request.query.code : null"
      error: !cel "'error' in request.query ? request.query.error : null"
      iss: !cel "'iss' in request.query ? request.query.iss : null"
      holder: !cel "'__Host-attempt' in request.cookies ? request.cookies['__Host-attempt'] : ''"
    returns:
      - status: 200
        when: !cel "result.identified"
        content: { application/json: { body: { subject: !cel "result.identity.subject", name: !cel "result.identity.name" } } }
      - status: 400
        content: { application/json: { body: { reason: !cel "result.reason" } } }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts: [{ path: /, mount: !ref api }]
```

`reason` is `attemptInvalid`, `denied`, `tokenInvalid` or `notAdmitted`.

### Linking a provider account yourself

An application moving from another system knows which provider account belongs to whom. `linked` is false when the account already belongs to somebody, whom `identity` names:

```yaml
kind: Telo.Library
metadata: { name: IdentityImport, version: 1.0.0 }
imports: { Identity: "oci://ghcr.io/telorun/identity@<version>" }
exports: { resources: [link, unlink, linked] }
---
kind: Identity.MemoryExternalIdentityStore
metadata: { name: identities }
---
kind: Identity.LinkExternalIdentity
metadata: { name: link }
store: !ref identities
---
kind: Identity.UnlinkExternalIdentity
metadata: { name: unlink }
store: !ref identities
---
kind: Identity.ListExternalIdentities
metadata: { name: linked }
store: !ref identities
```

`link` takes `{ subject, issuer, externalSubject }`, `unlink` takes `{ issuer, externalSubject }`, and `linked` takes `{ subject }`. The memory store suits tests; an engine module provides the durable one.

### Calling a Google API (connectors repository)

Before:

```yaml
imports:
  SignIn: { source: "oci://ghcr.io/telorun/google/sign-in@<version>", needs: { site: !ref site } }
---
kind: SignIn.BrowserSignIn
metadata: { name: signIn }
source: !ref tokens
returnTo: /me
```

After, the same routes under the name of what they do:

```yaml
imports:
  GoogleConsent: { source: "oci://ghcr.io/telorun/google/consent@<version>", needs: { site: !ref site } }
---
kind: GoogleConsent.BrowserConsent
metadata: { name: consent }
source: !ref tokens
returnTo: /me
```

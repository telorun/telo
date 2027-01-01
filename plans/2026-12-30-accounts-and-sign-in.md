---
status: draft
priority: high
depends-on: []
packages: [modules/accounts, modules/accounts-ui, modules/authz-ui, modules/federation, modules/one-time, modules/identity, modules/identity-sql, modules/identity-sqlite, modules/identity-postgres, modules/authz, modules/oauth-client, modules/ui, modules/ui-react, modules/ui-react-radix, modules/ui-react-conformance, examples, docs]
refinement: not-ready
---

# Sign-in, accounts and user management

## Problem

An application can keep users, check passwords, hold sessions, issue single-use links and store roles, but no module joins them into a flow or draws a screen for one. An author who wants people to sign in writes every route, every form and every rule between them:

- **No sign-in, sign-up, invitation, reset or account screen exists.** The one sign-in example redirects to a stand-in provider and never touches the user store.
- **No screen manages users or roles.** Creating a user, disabling one or granting a role is an operation somebody has to put behind a route and a page.
- **Nothing identifies a person through an external provider.** `OAuthClient.Callback` stores a grant to call an API and leaves the ID token unverified. `GoogleSignIn.BrowserSignIn`, despite its name, stores one API grant for the whole application: it answers nothing about who signed in and starts no session.
- **A user record cannot say whether an address was proven,** what the person is called, or which provider accounts are theirs.
- **Users cannot be searched.** `Identity.ListUsers` pages in identifier order and nothing else.
- **A password is typed in clear.** A form draws every string property as visible text with the browser's autofill off, so no password manager can fill it or save it.
- **Disabling a user signs nobody out.** Sessions already started stay valid unless the author ends them in the same flow.
- **A role can be stripped by someone who does not hold it.** `Authz.Unassign`, `Authz.DeleteRole` and an `Authz.UpdateRole` that removes permissions ask nothing about the actor.

## Constraints

None.

## Surface

**Added**

`accounts` module

- `Accounts.Realm` — one set of accounts: `name`, `users`, `sessions`, `store`, and the optional blocks `passwords` (`hasher`, `budget`, `minLength`), `federation` (`identities`, `providers`), `email` (`transport`, `linkBaseUrl`, `composer`, `invitationExpiresIn`, `linkExpiresIn`), `signUp` (`admit`) and `administration` (`policy`, `setup`: `role`, `token`).
- `Accounts.SignIn` — sign-in by password.
- `Accounts.StartProviderSignIn`, `Accounts.CompleteProviderSignIn`, `Accounts.DisconnectProvider` — sign-in through a provider, connecting one while signed in, and removing one.
- `Accounts.SignUp`, `Accounts.RequestSignUp`, `Accounts.CompleteSignUp`, `Accounts.AcceptInvitation` — how a person gets an account.
- `Accounts.RequestPasswordReset`, `Accounts.ResetPassword`, `Accounts.ChangePassword` — how a person changes a password.
- `Accounts.RequestEmailChange`, `Accounts.ConfirmEmail` — how a person changes their address.
- `Accounts.InviteUser`, `Accounts.CreateUser`, `Accounts.UpdateUser`, `Accounts.SetUserPassword`, `Accounts.DeleteUser`, `Accounts.EndUserSessions` — administration.
- `Accounts.CreateFirstAdministrator` — the first administrator, from a boot step or the first-run screen.
- `Accounts.MailRequest` — shape: what a mail composer is asked to write: `purpose` (`signUp`, `accountExists`, `invitation`, `passwordReset`, `emailChange`), `to`, `name`, `link`, `expiresAt`, `lang`.
- `Accounts.Translations` — the keyed texts of the built-in mails (keys under [Mails](#mails)).
- `chineseTranslations`, `dutchTranslations`, `frenchTranslations`, `germanTranslations`, `hindiTranslations`, `italianTranslations`, `japaneseTranslations`, `koreanTranslations`, `polishTranslations`, `portugueseTranslations`, `russianTranslations`, `spanishTranslations`, `turkishTranslations`, `ukrainianTranslations` — shipped catalogs, exported by `accounts`, `accounts-ui` and `authz-ui` alike.
- The refusal reasons in the [operations table](#operations), also sent as `data.reason`.
- `ERR_ACCOUNTS_PERMISSION_NOT_HELD` — the actor lacks a permission the target user holds.
- `ERR_ACCOUNTS_SELF_LOCKOUT` — an actor disabling or deleting themselves.
- `ACCOUNTS_CAPABILITY_MISSING` / `ERR_ACCOUNTS_CAPABILITY_MISSING` — an operation over a realm without the block it needs.
- `ACCOUNTS_SETUP_ROLE_UNKNOWN` / `ERR_ACCOUNTS_SETUP_ROLE_UNKNOWN` — `administration.setup.role` names a role the manifest does not declare.
- `ACCOUNTS_SETUP_STORE_MISSING` / `ERR_ACCOUNTS_SETUP_STORE_MISSING` — `administration.setup` over a policy with no assignment store to write the first assignment to.
- `accounts.change` — log event: one per administrative or credential change.
- `accounts.setup.identifier_taken` — log event: the declared administrator's identifier belongs to somebody else.

`accounts-ui` module

- `AccountsUi.AccountApi` — the routes a person uses for themselves: `realm`, `cookie`, `budget` (optional), `returnTo`.
- `AccountsUi.UserAdminApi` — the user-management routes: `realm`.
- `AccountsUi.SignInPages`, `AccountsUi.AccountPages`, `AccountsUi.UserManager` — ready routers: `api`, `basePath`; `UserManager` also `roles`.
- `AccountsUi.SignInForm`, `SignUpForm`, `ForgotPasswordForm`, `SetupForm`, `Profile`, `ChangePasswordForm`, `SessionList`, `ConnectedProviders`, `UserList`, `UserCreate`, `UserDetail` — each screen on its own; `UserList` also takes `create` and `press`.
- The routes in the [route tables](#routes) and their answers; a user row is `Identity.User` with `disabled`.
- `users.read`, `users.manage` — the permissions `UserAdminApi` asks the realm's policy for.
- `ACCOUNTS_UI_CAPABILITY_MISSING` / `ERR_ACCOUNTS_UI_CAPABILITY_MISSING` — a screen placed on its own over a realm without the block it needs.
- `__Host-sign-in-attempt` — the cookie binding a provider sign-in to its browser.
- `?reason=` — why a provider sign-in was refused, on the page it began on.
- The page paths under each router, and the mailed links beneath `linkBaseUrl` (listed under [The screens](#the-screens)).

`authz-ui` module

- `AuthzUi.Api` — the role and assignment routes: `policy`, `assignments`, `roles` (optional).
- `AuthzUi.RoleManager` — the ready router: `api`, `basePath`.
- `AuthzUi.RoleList`, `AuthzUi.RoleForm`, `AuthzUi.SubjectRoles` — each screen on its own; `RoleList` also takes `create` and `press`, `SubjectRoles` `issuer`.
- The routes in the [route tables](#routes) and their answers; a role row is `{ name, description, permissions, editable }`.
- `roles.read`, `roles.manage`, `roles.assign` — the permissions the API asks its policy for.

`federation` module

- `Federation.IdentityProvider` — abstract: a party that says who a person is. Carries `title`, the button's text and required, and `logo` (`svg`), its mark.
- `Federation.OpenIdProvider` — any OpenID Connect provider: `issuer`, `clientId`, `clientSecret`, `scopes`, `authorizationParams`, `emailVerified`, `admit`.
- `Federation.SignInAttempts` — the pending sign-ins: `store`, `name`.
- `Federation.StartSignIn`, `Federation.CompleteSignIn` — the two halves of a sign-in through a provider: `provider`, `attempts`.
- `Federation.Identity` — shape: `issuer`, `subject`, `email`, `emailVerified`, `name`, `claims`.
- `ERR_FEDERATION_PROVIDER_UNAVAILABLE` — the provider could not be reached.
- `@telorun/federation` — code export.

`identity` and its engines

- `name`, `emailVerifiedAt` on `Identity.User`, each nullable, and as inputs of `Identity.CreateUser` and `Identity.UpdateUser`.
- `search`, `disabled`, `sort` on `Identity.ListUsers`, and `total` in its answer.
- `Identity.ExternalIdentityStore`, `Identity.MemoryExternalIdentityStore` — which provider accounts belong to which user.
- `Identity.ExternalIdentity` — the shape of one link: `subject`, `issuer`, `externalSubject`, `createdAt`.
- `Identity.LinkExternalIdentity`, `Identity.UnlinkExternalIdentity`, `Identity.ListExternalIdentities` — the operations over it.
- `ExternalIdentityTable`, `ExternalIdentityStore` in `identity-sqlite` and `identity-postgres`.
- `user_store-1` — the contract generation a user store answers.
- `ERR_IDENTITY_STORE_ABI_UNSUPPORTED` — a store answering another generation, or none.

Others

- `Authz.ListAssignableRoles` — the roles an actor may assign, declared ones included.
- `@telorun/oauth-client`, `@telorun/one-time` — code exports.
- `autocomplete` on `Ui.InputField` — an HTML autofill token.
- `PasswordInput` in `ui_react_controls-7` — the masked control, with `revealed`; `autocomplete` on it and on `TextInput`.
- `field-reveal` — the part name of the "Show password" button; `showPassword`, `hidePassword` — its texts, in every catalog `ui` ships.
- `examples/user-accounts` — a runnable application with a stand-in OpenID provider.
- `GoogleSignIn.IdentityProvider` (connectors repository) — `title`, `logo`, `clientId`, `clientSecret`, `hostedDomain`.
- `GoogleSignIn.logo` (connectors repository) — a function answering Google's own mark as SVG.
- `google/consent` with `GoogleConsent.BrowserConsent` (connectors repository).

**Changed**

- `Authz.Unassign`, `Authz.DeleteRole` — take `by` and `policy`, and refuse with `ERR_AUTHZ_PERMISSION_NOT_HELD` when the role grants a permission the actor lacks; a store outside the policy is `AUTHZ_STORE_OUTSIDE_POLICY`.
- `Authz.UpdateRole` — with `permissions`, the actor must hold the removed ones as well as the added ones.
- `Identity.UpdateUser` — a null `name` or `emailVerifiedAt` clears it; writing another identifier without `emailVerifiedAt` clears the proof.
- The user-store contract — `name`, `normalizedName` and `emailVerifiedAt`, three list inputs, `total`, and a method answering its generation.
- The role-lookup contract — the optional `declaredGrants()` becomes `declaredRoles()`, answering each role's name, permissions and description.
- A string property with `format: password` — drawn masked, with a button showing it, and never kept in the address or a state store.

**Removed**

- `GoogleSignIn.BrowserSignIn` (connectors repository) — becomes `GoogleConsent.BrowserConsent`; the `site` need moves with it.

## Vocabulary

None. `+0 −0`. Everything is module surface. `format: password` is a standard value of an existing schema keyword, read by `ui`.

## Impact

- **Performance:** a password sign-in reads the user twice more, and every page of users costs one count beside the page; a search is an unindexed "contains" over the users table.
- **Complexity:** four new modules with about 50 kinds and shapes, one more store contract over memory and SQL; three code exports between sibling modules; a browser-bound sign-in protocol with ID-token verification; 42 translation catalogs; one controller in the connectors repository; and one linking rule that must stay exact because an error in it is an account takeover.

## Solution

### Modules

| Module | Holds | Imports |
|---|---|---|
| `identity` | the user record, external identities, search | `auth`, `crypto` |
| `federation` | who a person is according to a provider | `oauth-client`, `jose`, `one-time` |
| `accounts` | every flow as an operation; no HTTP and no UI | `identity`, `session`, `one-time`, `mail`, `authz`, `federation`, `protection`, `crypto` |
| `accounts-ui` | the two APIs, the screens and the routers | `accounts`, `authz-ui`, `ui`, `http-server`, `i18n` |
| `authz-ui` | role and assignment API and screens; names no user store | `authz`, `ui`, `http-server`, `i18n` |

### The realm

`Accounts.Realm` is the one place an application wires its accounts. A block's presence enables its capability and holds everything that capability needs. There is no on/off switch.

| Key | | Holds |
|---|---|---|
| `name`, `users`, `sessions`, `store` | required | the accounts; `store` is a `KvStore.Store` for mailed links and pending sign-ins |
| `passwords` | optional | `hasher`, `budget`; `minLength` |
| `federation` | optional | `identities`, `providers`: a map of any `Federation.IdentityProvider` |
| `email` | optional | `transport`, `linkBaseUrl`; `composer`, `invitationExpiresIn` (7 days), `linkExpiresIn` (1 hour) |
| `signUp` | optional | `admit`: a condition over the person's proven `email`, null when there is none; everyone is admitted when omitted |
| `administration` | optional | `policy`; `setup`: `role`, and `token` for the first-run screen |

At least one of `passwords` and `federation` is written. The realm checks passwords against its own `users` with `hasher`, and `budget` bounds failed attempts per identifier, so the store, the hasher and the check cannot disagree. `minLength` is 15 when omitted, NIST's minimum for a password used alone, and may be lowered to 8.

An operation over a realm without the blocks it needs ([below](#operations)) is refused by `telo check`, as is a screen placed on its own. The ready routers read the realm through `api`, so a button, link or page exists exactly where its flow is wired. This is decided while the template expands: the realm, the APIs and the routers are declared in one module, or handed to a library as `resources:` inputs. Reading another module's export there is `BRANCH_UNDECIDABLE`, and that holds for each provider too, whose `logo` decides what is drawn. What decides is the presence of a block, or of the key `token` within `setup`, never a value: a value read from a secret is not known then. A library that is handed the realm cannot know its blocks, so an operation or a single screen in it is judged when the application starts, by the `ERR_` twin; the ready routers are decided from the realm the importer supplies.

### One name to sign in by

A user signs in by their identifier. An identifier holding `@` is an email address; one without is a username. `emailVerifiedAt` says when the address was proven.

| How the user came to exist | Identifier | `emailVerifiedAt` |
|---|---|---|
| Invited | the address | null until the link is used |
| Signed up where `email` is wired | the address | set |
| A provider vouches for the address | the address | set |
| A provider vouches for nothing | generated: `external-` and 26 lower-case characters | null |
| Signed up where `email` is not wired | the username; `@` is refused | null |
| Typed by an administrator, or the first administrator | as typed | null |

A taken address is a taken identifier, `ERR_IDENTITY_IDENTIFIER_EXISTS`. A user is an unclaimed invitation while the address is unproven, they have no password and no provider, and they are not disabled; this is derived, never stored. A generated identifier is shown beneath the person's name, and replaced by an address through the address change. Resetting a password through a mailed link also proves the address. An invitation without a token never expires: it stands until it is claimed or the user is deleted, and a provider sign-in still claims one whose link has expired.

### Mailed links

A link about a user keeps the identifier they had when it was sent. Using it is `linkInvalid`, and nothing changes, unless the user still exists, is not disabled and still has that identifier; an invitation also needs to be unclaimed still. So correcting a mistyped address makes the first invitation worthless to whoever received it, and a disabled user cannot come back through an old mail. Correcting an address mails nothing: the administrator invites again. A reset asked for a disabled user mails nothing and answers as always. `CompleteSignUp` is `linkInvalid` when the address has a user by then.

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

### Addresses

- **The provider's return address is written nowhere.** The start route builds it from the request's `Origin` and its own mounted path: `<origin><mount path>/providers/<key>/callback`. A forged `Origin` gains nothing, since the provider accepts only registered addresses. A missing one is 400. An application answering on several hosts works on each.
- **`email.linkBaseUrl` is written once.** It is where the sign-in pages are reached, and mailed links are paths beneath it. It never comes from a request, or a forged host would put an attacker's address in somebody's reset mail.
- **`returnTo` on `AccountApi`** is where the browser goes after signing in or out, a fixed path, `/` when omitted. A refused provider sign-in returns to the page it began on with `?reason=`, a finished connect without it. That page is the path of the start request's `Referer`, used only when it is of the same origin. It travels in the OAuth `state`, after the token, so it survives an attempt that expired, was already used or lost its cookie to a second tab. It counts only as a path of this application: one leading `/` not followed by `/` or `\`, no `?`, `#` or control character, at most 512 characters. Otherwise, and without one, it is `returnTo`. The cookie is cleared when an attempt is used, and left alone on `attemptInvalid`, where it may belong to another tab.

### Operations

Every operation names its `realm`. *Client* is `userAgent?`, `address?`. *Session* is `{ signedIn: true, subject, token, sessionId, cookieExpiresAt }` or `{ signedIn: false, reason }`. `by` is an `Authz.Actor`. An expected refusal is an answer with a `reason`; an administrator's mistake or an outage is a code. Codes of the called modules pass through.

**Invalid input** is the runtime's own `ERR_INPUT_INVALID` with `data.issues`, on every operation, judged before anything is read, counted, written or redeemed. So a password that is too short never uses up a link.

| Input | Issue |
|---|---|
| a new password under `minLength` | `/password` or `/newPassword`, `minLength`, `{ limit }` |
| an `email`, or an `identifier` holding `@`, that is no address | `/email` or `/identifier`, `format` |
| a `username` holding `@`, blank, over 256 characters or with a control character | `/username`, `pattern` or `maxLength` |
| `persistent: true` over sessions declaring none | `/persistent`, `invalid` |

A password typed to sign in is never held to `minLength`, which may have been raised since; an invalid identifier there is `invalidCredentials`. A new password longer than the hasher takes is `ERR_PASSWORD_TOO_LONG`, also before the link is used; typed to sign in it is `invalidCredentials`, as the current one `mismatch`. An address a provider sends that is no address counts as none sent.

A null `name` clears it in `UpdateUser`, and counts as left out where an account is created or claimed, so accepting an invitation without a name keeps the one the administrator gave.

| Operation | Blocks | Inputs | Answer | Reasons and codes |
|---|---|---|---|---|
| `SignIn` | `passwords` | `identifier`, `password`, `persistent?`, client | session | `invalidCredentials`, `disabled`, `throttled` |
| `StartProviderSignIn` | `federation` | `provider`, `redirectUri`, `page?`, `persistent?`, `connectTo?`: `{ subject, sessionId }` | `url`, `holder`, `expiresAt` | `ERR_FEDERATION_PROVIDER_UNAVAILABLE` |
| `CompleteProviderSignIn` | `federation` | `provider`, `state`, `code`, `error`, `iss`, `holder`, client | session, or `{ signedIn: false, connected: true }`; each with `page`, null when there is none | `attemptInvalid`, `denied`, `tokenInvalid`, `notAdmitted`, `signInRequired`, `emailUnproven`, `disabled`, `sessionEnded`, `connectedElsewhere`; `ERR_FEDERATION_PROVIDER_UNAVAILABLE` |
| `DisconnectProvider` | `federation` | `subject`, `provider` | `{ disconnected }` | `notConnected`, `lastWayIn` |
| `SignUp` | `signUp`, `passwords`, no `email` | `username`, `password`, client | session | `usernameTaken`, `notAdmitted` |
| `RequestSignUp` | `signUp`, `passwords`, `email` | `email`, `lang?` | `{ accepted }` | `notAdmitted`, judged before any lookup |
| `CompleteSignUp` | `signUp`, `passwords`, `email` | `token`, `password`, `name?`, client | session | `linkInvalid` |
| `AcceptInvitation` | `passwords`, `email`, `administration` | `token`, `password`, `name?`, client | session | `linkInvalid` |
| `RequestPasswordReset` | `passwords`, `email` | `email`, `lang?` | `{ accepted: true }` | |
| `ResetPassword` | `passwords`, `email` | `token`, `password` | `{ reset }` | `linkInvalid` |
| `ChangePassword` | `passwords` | `subject`, `sessionId`, `currentPassword`, `newPassword` | `{ changed }`; ends the other sessions | `mismatch`, `throttled` |
| `RequestEmailChange` | `email` | `subject`, `email`, `lang?` | `{ accepted: true }` | |
| `ConfirmEmail` | `email` | `token` | `{ confirmed }` | `linkInvalid`, `emailTaken` |
| `InviteUser` | `administration`, `email` | `email`, `name?`, `lang?`, `by` | the user; repeated for an unclaimed invitation, mails a new link at once | `ERR_IDENTITY_IDENTIFIER_EXISTS` |
| `CreateUser` | `administration` | `identifier`, `password`, `name?`, `by` | the user | `ERR_IDENTITY_IDENTIFIER_EXISTS` |
| `UpdateUser` | `administration` | `subject`, `identifier?`, `name?`, `disabled?`, `by` | the user | `ERR_ACCOUNTS_PERMISSION_NOT_HELD`, `ERR_ACCOUNTS_SELF_LOCKOUT` |
| `SetUserPassword` | `administration`, `passwords` | `subject`, `password`, `by` | the user | `ERR_ACCOUNTS_PERMISSION_NOT_HELD` |
| `DeleteUser` | `administration` | `subject`, `by` | `{ deleted }` | `ERR_ACCOUNTS_PERMISSION_NOT_HELD`, `ERR_ACCOUNTS_SELF_LOCKOUT` |
| `EndUserSessions` | `administration` | `subject`, `by` | `{ ended }` | `ERR_ACCOUNTS_PERMISSION_NOT_HELD` |
| `CreateFirstAdministrator` | `administration.setup` | `identifier`, `password`, `name?`, `token?` | `{ created }` | `roleHeld`, `tokenMismatch`, `identifierTaken` |

`password` in `CreateUser` and `CreateFirstAdministrator` is null in a realm without `passwords` and required in one with it.

A realm with `federation` and no `passwords` has no sign-up operation or page: signing up is case 6 under `signUp.admit`. Its invitations carry no token; the mail links to the sign-in page, and case 3 claims the invitation when the provider vouches for the address.

### Routes

A route exists only where the operation it runs has its blocks. A refusal is a 400 problem with the reason in `data.reason` and its text in `detail`; `throttled` is 429. Invalid input is the ordinary 400 validation problem, its pointers beneath `/body`, so the form marks the field. *Public* routes list no verifier, so an expired session cookie never blocks signing in again. *Session* routes carry the session verifier themselves. `AccountApi` is therefore mounted with `authentication: { anonymous: allow }`.

**`budget`** bounds four routes per client address, sharing one count. Reserved before the operation runs, a unit comes back on any error:

| Route | The unit also comes back |
|---|---|
| `POST /sign-in` | when a session starts |
| `POST /setup` | when the administrator is created |
| `POST /sign-up`, `POST /password/reset-request` | never |

A spent budget is 429 with `data.reason: throttled` and `Retry-After`. Nothing else spends it: page loads and provider sign-ins never answer 429, and a mailed token cannot be guessed. So people signing in from one office spend nothing. Omitted, nothing is bounded per address; `passwords.budget` still bounds each identifier.

The client address is `request.ip`. Behind a proxy, `Http.Server.trustProxy` is the number of proxies in front; without it every visitor is the proxy, sharing one budget and shown with its address in the session list.

**`AccountsUi.AccountApi`**

| Route | Access | Runs |
|---|---|---|
| `GET /session` | session when present | who is signed in: `{ user, permissions }`, `user` null for nobody. The route's own `catches:` answers a dead cookie as none, 200, and clears it |
| `GET /continue` | public | redirects to `returnTo`; the full load after signing in or out |
| `POST /sign-in` | public | `SignIn` |
| `POST /sign-out` | session | ends the session and clears the cookie; its `catches:` answers a dead one 204 and clears it |
| `POST /sign-up` | public | `SignUp`, or `RequestSignUp` where `email` is wired |
| `POST /sign-up/complete`, `POST /invitation/accept` | public | `CompleteSignUp`, `AcceptInvitation` |
| `POST /password/reset-request`, `POST /password/reset` | public | `RequestPasswordReset`, `ResetPassword` |
| `POST /email/confirm` | public | `ConfirmEmail` |
| `GET /setup`, `POST /setup` | public | `{ open }`; `CreateFirstAdministrator`. Only where `setup.token` is written |
| `POST /providers/{provider}/start` | public | `StartProviderSignIn`, answering `{ url }` |
| `GET /providers/{provider}/callback` | public | `CompleteProviderSignIn`, answering a redirect |
| `POST /providers/{provider}/connect`, `DELETE /providers/{provider}` | session | `StartProviderSignIn` with `connectTo`; `DisconnectProvider` |
| `GET /profile`, `PATCH /profile` | session | the user with their providers; `name` only |
| `POST /email/change`, `POST /password/change` | session | `RequestEmailChange`, `ChangePassword` |
| `GET /sessions`, `DELETE /sessions/{id}`, `POST /sessions/end-others` | session | the person's own sessions |

**`AccountsUi.UserAdminApi`**

| Route | Permission | Runs |
|---|---|---|
| `GET /`, `GET /{subject}` | `users.read` | `Identity.ListUsers`; the user with their providers. Each is `Identity.User` with `disabled`, derived from `disabledAt` and what the list filters on |
| `POST /`, `POST /invitations` | `users.manage` | `CreateUser`, `InviteUser` |
| `PATCH /{subject}`, `DELETE /{subject}` | `users.manage` | `UpdateUser`, where only `name` may be null; `DeleteUser` |
| `PUT /{subject}/password`, `DELETE /{subject}/sessions` | `users.manage` | `SetUserPassword`, `EndUserSessions` |

**`AuthzUi.Api`**

| Route | Permission | Runs |
|---|---|---|
| `GET /`, `GET /{role}`, `GET /-/permissions` | `roles.read` | every role of the policy, stored and declared, in one page with its exact `total`; one role; the declared permissions |
| `POST /`, `PATCH /{role}`, `DELETE /{role}` | `roles.manage` | `Authz.CreateRole`, `UpdateRole`, `DeleteRole` |
| `GET /-/assignments` | `roles.read` | `Authz.ListAssignments`; a `subject` without `issuer` is this application's own caller |
| `GET /-/assignable` | `roles.assign` | `Authz.ListAssignableRoles`, narrowed by `search` over name and description: `{ choices, next: null }`, for the role picker |
| `POST /-/assignments`, `DELETE /-/assignments` | `roles.assign` | `Authz.Assign`, `Authz.Unassign` |

Roles are read lookup by lookup, in the policy's order: the first holding a name wins, so a shadowed role is listed once. `editable` is true for a role of the API's own `roles` store. Without `roles`, `AuthzUi.Api` has no role-writing route and nothing is editable. A permission the policy does not declare is refused by the existing `VALUE_UNKNOWN`. Both administration APIs deny a caller nobody authenticated, so one mounted without a verifier answers no data.

### The screens

| Router | Pages |
|---|---|
| `AccountsUi.SignInPages` | `/` sign in, with a button per provider; `/sign-up`, `/sign-up/{token}`; `/forgot-password`, `/reset-password/{token}`; `/invitation/{token}`; `/confirm-email/{token}`; `/setup` |
| `AccountsUi.AccountPages` | `/` name, address, connected providers and "Sign out"; `/password`; `/sessions` with "Sign out" on each and "Sign out everywhere else" |
| `AccountsUi.UserManager` | `/` the user list with search, a disabled filter, sorting and paging; `/-/new` invite or create; `/{subject}` one user with name, identifier, disable, delete, set password, end sessions and, with `roles: { api, basePath }`, their roles |
| `AuthzUi.RoleManager` | `/` the roles; `/-/new`; `/{role}` its permissions chosen from the declared ones, edit and delete; declared roles are read-only |

Mailed links are the `{token}` paths beneath `linkBaseUrl`. "Remember me" is one checkbox on the sign-in page, offered where the sessions declare `persistent`, and holds for whichever button is pressed. An account that begins with a sign-up or an invitation starts an ordinary session. Somebody with no password is told so instead of being asked for the current one. With `email` wired and a proven address, a button mails them a link to set the first; with an unproven one, the text says to confirm it first; without `email`, that an administrator can set one, where there is `administration`.

The pages of `SignInPages` link to each other: sign in to forgot password and sign-up, each of those and a finished reset, confirmation or setup back to sign in, and a dead link to the page that mails another. A dead invitation says to ask whoever sent it. Nothing links to `/setup`; the docs give its address. **The screens themselves never link**, since they cannot know where the others stand: an application placing one writes its own `Ui.Link` beside it.

The screens below also stand on pages of the application's own, with `api` and `basePath`; the pages mailed links open come from `SignInPages`, mounted at `linkBaseUrl`. A screen for one subject or role takes it from its page's `{subject}` or `{role}`. `SubjectRoles` takes an optional `issuer`, for callers of another issuer; omitted, it is this application's own, as on `Authz.DeclaredAssignments`. `UserList` and `RoleList` take `create` and `press`, as `CrawlUi.SiteList` does.

| Screen | Blocks |
|---|---|
| `SignInForm`, `SessionList` | none; the password form shows with `passwords`, the buttons with `federation` |
| `Profile` | none; name, address and "Sign out", changing the address with `email` |
| `SignUpForm` | `signUp`, `passwords` |
| `ForgotPasswordForm` | `passwords`, `email` |
| `ChangePasswordForm` | `passwords` |
| `ConnectedProviders` | `federation` |
| `SetupForm` | `administration.setup.token` |
| `UserList`, `UserCreate`, `UserDetail` | `administration` |

Pages are not gated: they hold forms and reads, and the routes refuse. An application links to a router by reference, and reads `GET /session` where a link should show only to some people, as the example does.

### Mails

The built-in wording is the keyed set `Accounts.Translations`. An application rewords a key, or adds a language, with a catalog of that kind.

| Key | English |
|---|---|
| `signUpSubject` | Confirm your address for {$host} |
| `signUpText` | Open this link to finish signing up: {$link} — If you did not ask for this, ignore this mail. |
| `accountExistsSubject` | You already have an account at {$host} |
| `accountExistsText` | Somebody, probably you, tried to sign up with this address. It already has an account. Sign in here: {$link} |
| `invitationSubject` | You are invited to {$host} |
| `invitationText` | Open this link to accept the invitation: {$link} |
| `passwordResetSubject` | Set a new password for {$host} |
| `passwordResetText` | Open this link to set a new password: {$link} — If you did not ask for this, ignore this mail. Your password has not changed. |
| `emailChangeSubject` | Confirm your new address for {$host} |
| `emailChangeText` | Open this link to use this address from now on: {$link} — If you did not ask for this, ignore this mail. |

`host` is the host of `linkBaseUrl`. The language is the operation's `lang`; null is the application's own. The screens and the refusals of `accounts-ui` and `authz-ui` are plain texts, reworded or translated by a `Telo.TextTranslations`. All three modules ship the 14 languages `ui` ships.

`email.composer` takes any operation with `Accounts.MailRequest` in and a `Mail.Message` out, where a mail needs HTML or branding; the realm sends what it answers. `purpose` is one of `signUp`, `accountExists`, `invitation`, `passwordReset`, `emailChange`. `name` and `expiresAt` may be null. `accountExists` goes to somebody signing up with an address that already has an account, since the page cannot tell them.

A mailed link may be asked for again after a minute, an invitation at once. Where a mail goes out after the answer and fails, the failure is logged at `error`, and the page says to ask again if nothing arrives within a minute.

### Rules every flow keeps

- **Losing access is immediate.** Disabling or deleting a user, or resetting a password, ends the user's sessions after the change is stored; repeating a half-finished call finishes it. A sign-in racing a disable reads the user again after starting its session, and ends it if the user is disabled.
- **No escalation.** Nobody changes the credentials, identifier or state of a user holding a permission they lack, under `administration.policy`, on every transport.
- **Nobody disables or deletes themselves.**
- **The last way in stays.** A provider cannot be disconnected when the user has no password and no other provider.
- **Accounts are not revealed.** Forgot password and sign-up by email answer alike whether or not the account exists, and mail goes out after the answer. An invitation waits for its mail, because its sender must see a failure.
- **Opening a link consumes nothing**, so a mail scanner cannot use it up. Submitting its page does.
- **Every administrative and credential change writes one `accounts.change` record** at `info`, with `realm`, `operation`, `subject`, `actor.issuer` and `actor.subject`, never an address, password or token.

### The first administrator

Both ways create an ordinary stored user through `Accounts.CreateFirstAdministrator`, which does nothing once a stored assignment of `setup.role` exists:

- **Declared:** a boot step in `targets:` calls it with an identifier and a password from `secrets:`. Changing the secret later does not change the password.
- **First-run screen:** `setup.token`, at least 16 characters, comes from `secrets:`, and the screen asks for it. Leaving it set afterwards does nothing.

`setup.role` is a role the manifest declares; a role kept only in a store is refused, since nobody could have created it before the first administrator. Every assignment store of `administration.policy` is asked for a holder, of any issuer. `Authz.DeclaredAssignments` neither closes setup nor blocks it. The user is created, then the assignment is written to the first of those stores, recorded as granted by that user.

When the identifier already has a user, the call continues with them, writing only the assignment, if they are not disabled and:

| Realm | Continues when |
|---|---|
| with `passwords` | the given password is theirs |
| without `passwords` | they are an unclaimed invitation, or their address is proven |

This finishes a call a crash interrupted. A password that is too short is judged only while nobody holds the role: it stops the first start, and raising `minLength` later stops none. Otherwise it grants nothing, logs `accounts.setup.identifier_taken` at `warn` and answers `identifierTaken`, so the application still starts: with open sign-up, that user may be a stranger who registered `admin`.

### Search

`search` is a case-insensitive "contains" over identifier and name, for every alphabet: the operations store the name beside its normal form, the one identifiers already have, and normalize the search the same way, so a store compares plain text. Accents count. `sort` is `{ by, direction }`, `by` one of `identifier`, `name`, `createdAt`; users without a name come last. A cursor belongs to the search and sort it was issued for; on another it is `ERR_IDENTITY_CURSOR_INVALID`. `UserAdminApi` translates the collection contract that `Ui.Listing` speaks into these inputs.

A store answers its contract generation. An older store has every method and would ignore `search`, return everyone and look correct, so it is refused.

### Password fields

`format: password` on a model property draws it masked wherever the model is entered. `autocomplete` on `Ui.InputField` takes one HTML autofill token (`username`, `current-password`, `new-password`, `one-time-code`, `email`, `name` and the rest of the standard list). Omitted, autofill stays off as today; a form holding one such field no longer turns it off for itself.

The masked box is a new control, `PasswordInput`, of the current controls generation. A control set that does not implement it gets the built-in, so no published theme can draw a password in clear. The renderer draws "Show password" beside it as a text button. A `TextInput` of an older set may ignore `autocomplete`, which keeps autofill off.

### Documentation and release

- `docs/` pages, a README and a hub description for each new module; an agent building screens finds the account screens by hub search. `accounts` documents the link paths beneath `linkBaseUrl`, for an application serving its own pages.
- `identity`'s first-administrator, ending-sessions, store-contract and operations pages; `authz`'s roles, assignments and lookup-contract pages; `oauth-client`'s security page points to `federation` for identity; `one-time`'s README names its code export; `ui`'s form and field-kind pages; `ui-react`'s controls contract, styling, theme and application pages; `modules/CLAUDE.md`, only where it becomes false: taking a role away is bounded too, `ListAssignableRoles` joins the operations of `authz`, and a user store answers its generation.
- Benefits ledger: sign-in screens, sign-in with Google, user management, role management.
- Each static rule and its `ERR_` twin are pinned in their module's `tests/`. Fragments for every unit; the breaking `Unassign`, `DeleteRole`, `UpdateRole` and store-contract changes state what to write instead. Floors are measured with `telo release floor`.
- The connectors change is one pull request in that repository, opened after the release that publishes `federation`. Its controller importing a published module's code export is the first of its kind there, so it is tried before the rest is built on it.
- Three tests come first, because the design rests on them: a ready router declared in a library over an `api` input draws the pages of the importer's realm, with `setup.token` read from a secret and a `logo` embedded and computed; that library also checks clean on its own; `ACCOUNTS_SETUP_ROLE_UNKNOWN` refuses a typo while a role store is listed. A fourth is tried in a browser: one "Remember me" box holding for the password form and every provider button.

## Decisions

- **One plan.** Linking, sign-up admission and the user record are one set of rules; a separate provider plan would hold half of the takeover rule.
- **Flows live in `accounts`, not in `identity` or the API.** In `identity`, everyone importing only the password verifier would load mail and sessions. In the API, a second transport could not reuse them.
- **`authz-ui` is separate.** It names no user store, so an application whose callers come from another issuer uses its role screens and places `SubjectRoles` with that `issuer` on its own page for a person. It has no assignments page of its own: a paged one needs a count assignment stores do not answer.
- **Optional blocks, not switches.** A boolean such as `allowInvitations` would unlock sibling keys. A kind per account source would let the admin API send invitations the sign-in API does not accept.
- **Two account APIs, not one.** An application may serve administration on another host.
- **`federation` is new rather than part of `oauth-client`.** That module answers whether an application may call an API; adding identity would load token verification into every API connector.
- **The address is the identifier, and its proof is a separate fact.** A username beside a separate email would need two unique fields, a second lookup in every store and a rule for collisions between them. Squatting is prevented by requiring the proof and by refusing `@` in a username at sign-up.
- **External identities are a store, not claims.** Only a store can hold a provider account unique.
- **Link on a proven address, never on an equal one.** Linking on any equal address is the known pre-hijacking attack. Always refusing would leave an invited person with no way in.
- **An unvouched address is refused with a next step, not mailed a link.** A mailed link would need its own binding to the browser that began the sign-in. Dropping the address silently would give an existing user a second, empty account.
- **Google is a controller, not a kind extending `OpenIdProvider`.** A kind extending another hands over values fixed at start, and its rules read the claims of each sign-in. Data fields for them would put Google's exception into a generic kind; function references would turn every author's one-line condition into a declaration.
- **A logo is SVG text, not an address.** An address would tell its host about every visitor to the sign-in page, or make every author serve a file; a `Ui.Icon` has one colour.
- **Screens carry no links to each other.** Links beneath `linkBaseUrl` could send somebody to another host, where they are not signed in, and do not exist without `email`; keys for them would repeat what a `Ui.Link` does.
- **A success gives the per-address unit back, a sign-up or a reset request does not.** Charging every sign-in would lock out an office each morning; returning every success would leave sign-ups and mails unbounded.
- **An identifier is generated where no provider vouches,** rather than optional: a null one would reach every store, cursor and screen.
- **A person without a password sets the first one by mail, not from a live session,** which is not proof enough to add a lasting way in.
- **Connecting is a sign-in attempt carrying the signed-in person, not its own operation,** which would be a second start sharing one completion. It begins with a `POST`: a `GET` would let another site attach its own provider account to a signed-in victim.
- **Attempts are `one-time` tokens, not records of their own.** A second single-use, browser-bound record would be a second place for the same takeover bug.
- **The declared administrator is a stored user, not an `Identity.DeclaredUsers` entry.** A user outside the store would be missing from the account page, change password and the user list.
- **The setup token comes from a secret.** Printed to the log, each replica would print another one, and logs are widely readable. With no token, the first stranger to reach the page claims the application.
- **A mailed link is bound to the identifier it was sent for, not revoked on a change.** Revoking is a second write in another store, and a crash between the two leaves the link live.
- **`setup.role` is declared.** A typo would otherwise surface only at start, and a stored administrator role could be emptied from the role screen.
- **The masked box is a control of its own, not a value of `TextInput`.** A set ignoring that value would draw the password in clear, and refusing such sets would take a new generation every theme must be rebuilt for.
- **Setup is open by who holds the role, not by a marker.** Losing the store holding a marker would reopen it.
- **The first grant is written by `accounts`, not through `Authz.Assign`.** Bounded by what the actor holds, `Assign` could never grant the first role; a standing system actor holding every permission would be one more principal to guard.
- **Taking a role away is bounded like granting it.** Otherwise a support role removes the owner's role, no longer lacks anything the owner holds, and resets the owner's password.
- **The first assignment goes to the policy's own store, not to one named in `setup`.** A store the policy never reads would leave an administrator with no permissions and setup closed.
- **Named list inputs, not a filter grammar.** Every third-party store would otherwise implement a query language.
- **`total` is kept despite its count per page.** The collection contract every listing speaks requires it.
- **Every role is listed in one page.** The role store answers no count, and adding one would change the contract of every third-party store; roles are configuration people write, not data that grows.
- **The page an attempt began on travels in `state`, not in its record or cookie,** which are both gone in the case that needs it most, an attempt that expired.
- **Mails are keyed texts, screens plain ones.** A mail text matched by its wording would silently lose an author's rewording when the English changes; screens follow `dashboard-ui`.
- **Too short a password is invalid input, not a reason of its own,** so it lands on the field in the words `ui` already has in every language.
- **A composer is any operation, not an abstract of its own.** The slot is already typed by its input and output.
- **Masking comes from the model, autofill from the field.** A masked control chosen per field would show the same password in another form. A current and a new password have the same shape, so the model cannot tell them apart.

## Verify

- Every wired flow works in a browser against `examples/user-accounts`: password sign-in, sign-up, invitation, reset, address change, provider sign-in and connect, setup, and each administration action.
- Removing `email` from the realm removes the invite button, the forgot-password link and their routes. The same holds for each other block.
- Each of the cases 0 to 6 has a test. A user whose identifier is `victim@acme.example`, unproven and with a password, is never entered by a provider sign-in for that address.
- A realm with `federation` and `email` only invites an address, and a vouched sign-in claims it; an unvouched one there is case 6, never `emailUnproven`.
- Against a stand-in issuer, the Google preset vouches for a verified `gmail.com` address and for another domain with `hd`, not for another domain without it; the wrong `hd` under `hostedDomain` is `notAdmitted`. Each button shows `title`; a provider with a `logo` shows it in its own colours with no request to another host, one without shows the button alone. The routes of `google/consent` pass the tests `BrowserSignIn` had.
- After an invitation's address is corrected, the first link is `linkInvalid` and inviting again mails a working one; reset and address-change links sent before a change of identifier are `linkInvalid`, and so is every link of a disabled user.
- With an expired cookie, `GET /session` answers nobody, `POST /sign-out` answers 204, and both clear it.
- `TemporaryStaff` checks clean with the rule reported as `RESOURCE_RULE_SKIPPED`, and stops at start when its realm has no `email`.
- With `issuer` set, `SubjectRoles` assigns and removes only for that issuer's subject.
- A control set built for the current generation before this change still loads and shows a masked password; "Show password" switches it; `ui-react-radix` passes `CheckTheme`.
- A password under `minLength` is a 400 at its field on each operation taking a new one, and the same link then works with a longer one; so is one over the hasher's limit.
- A short administrator secret stops the first start; raising `minLength` later stops none.
- Emptying a name clears it; accepting an invitation without one keeps the administrator's.
- The disabled filter finds only disabled users, and only enabled ones. A `RoleManager` over thirty roles, one shadowed, lists 29.
- An attempt that expired, one whose cookie is gone and one from a second tab each return to their own page with `?reason=attemptInvalid`; a `state` carrying `//evil.example` goes to `returnTo`.
- In a realm with only a provider, ticking "Remember me" keeps somebody signed in across a browser restart, and leaving it does not.
- An application listing one shipped language of the three modules and of `ui` has no `MESSAGE_TRANSLATION_MISSING` for it.
- Forty successful sign-ins from one address under a budget of 30 all succeed; after thirty wrong ones the next is 429 with `Retry-After`, and a provider sign-in from there still works.
- With no `SignInPages` on the same host, a provider user with a proven address gets the reset mail from the change-password page.
- `scopes: [email]` still asks for `openid`.
- An invitation whose mail fails is a visible error, and an immediate repeat mails a working link.
- A provider user with a proven address sets a password by mail, then disconnects the provider.
- An address given at sign-up whose link is never used leaves no user; a username holding `@` is refused.
- A callback with a wrong state, nonce, audience or signature, one from another browser, and a replayed one each start no session. One arriving with an expired session cookie still signs in.
- A provider start with no `Origin` is 400; an application on two hosts completes a sign-in on each.
- A provider kind declared in a test module works in a realm with no change to `federation` or `accounts`.
- A disabled user's next request is refused, including one whose sign-in raced the disable.
- A support role with `users.manage`, `roles.manage` and `roles.assign` cannot reset, disable or delete an owner, unassign or delete the owner's role, or empty it.
- With the declared way, two replicas booting at once leave one administrator, and a second boot changes nothing. Setup is closed once a stored assignment of the role exists, in any listed store, and stays open beside a declared one. A crash between the user and the assignment, then a restart, leaves one administrator in a realm of either type. `role: admin` beside a listed role store is refused at check and at creation. A taken identifier with another password starts normally, warns and grants nothing. A policy with no assignment store is refused at check and at creation.
- `UserAdminApi` mounted without a verifier answers no user data; a policy missing one of its permissions is `VALUE_UNKNOWN` at `telo check` and at load.
- `InviteUser` over a realm without `email` is `ACCOUNTS_CAPABILITY_MISSING` at check and its twin at creation; the same pair for a screen on its own.
- Forgot password and sign-up by email give the same status and body for a known and an unknown address, and neither waits for the mail.
- One contract suite runs over memory, SQLite and Postgres for users and for external identities, and finds `Łukasz` by `łuk` on each.
- A declared role granting nothing is listed with its description; a stored role shadowed by a declared one is listed once.
- Each operation that changes something writes exactly one `accounts.change`.
- A user store with no generation is refused; a cursor from one search is refused on another.
- A password manager offers to fill the sign-in form and to save a new password; a password is in no address, state store, log or trace.
- No `accounts` operation names `http-server` or `ui`, and `authz-ui` names no user store.

## Examples

### Everything wired

Password, Google and a company OpenID provider; invitations; sign-up limited to one domain; branded mail; the first-run screen; user and role management.

```yaml
kind: Telo.Application
metadata: { name: Notes, version: 1.0.0 }
lang: en
imports:
  Accounts: oci://ghcr.io/telorun/accounts@<version>
  AccountsUi: oci://ghcr.io/telorun/accounts-ui@<version>
  AuthzUi: oci://ghcr.io/telorun/authz-ui@<version>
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
  googleSecret: { env: GOOGLE_CLIENT_SECRET, type: string }
  companySecret: { env: COMPANY_CLIENT_SECRET, type: string }
  setupToken: { env: SETUP_TOKEN, type: string, minLength: 16 }
ports: { http: { env: PORT, protocol: http, default: 8080 } }
needs: { site: { kind: Telo.PublicUrl, parameters: { port: http, primary: true } } }
targets: [!ref schema, !ref server]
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
kind: Roles.RoleTable
metadata: { name: roleTable }
table: roles
---
kind: SQLite.Schema
metadata: { name: schema }
connection: !ref db
tables: [!ref userTable, !ref identityTable, !ref assignmentTable, !ref roleTable]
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
  minLength: 12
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
  invitationExpiresIn: 7d
  linkExpiresIn: 30m
  composer:
    kind: Telo.Value
    inputType: !ref Accounts.MailRequest
    outputType: !ref Mail.Message
    value: !cel >-
      {'to': inputs.to,
       'subject': inputs.purpose == 'invitation' ? 'You are invited to Notes' : 'Your Notes account',
       'text': 'Open this link to continue: ' + inputs.link}
signUp: { admit: !cel "email != null && email.endsWith('@acme.example')" }
administration:
  policy: !ref policy
  setup: { role: administrator, token: !cel "secrets.setupToken" }
---
kind: Authz.Permissions
metadata: { name: permissions }
permissions: { users.read: {}, users.manage: {}, roles.read: {}, roles.manage: {}, roles.assign: {} }
---
kind: Roles.RoleStore
metadata: { name: roles }
connection: !ref db
schema: !ref schema
table: !ref roleTable
permissions: !ref permissions
---
kind: Roles.AssignmentStore
metadata: { name: assignments }
connection: !ref db
schema: !ref schema
table: !ref assignmentTable
---
kind: Authz.RbacPolicy
metadata: { name: policy }
permissions: !ref permissions
roles:
  - kind: Authz.DeclaredRoles
    roles: { administrator: { permissions: [users.read, users.manage, roles.read, roles.manage, roles.assign] } }
  - !ref roles
assignments: [!ref assignments]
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
kind: AuthzUi.Api
metadata: { name: roleApi }
policy: !ref policy
roles: !ref roles
assignments: !ref assignments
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
roles: { api: !ref roleApi, basePath: /api/roles }
---
kind: AuthzUi.RoleManager
metadata: { name: roleManager }
api: !ref roleApi
basePath: /api/roles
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
          - kind: Ui.Link
            text: Roles
            to: { kind: Ui.Navigate, href: { path: !ref roleManager } }
            visible: !cel "'roles.read' in data.permissions"
  pages:
    - { kind: Ui.Page, path: /, title: Notes, children: [{ kind: Ui.Text, text: Notes, style: title }] }
  mounts:
    - { path: /sign-in, router: !ref signInPages }
    - { path: /account, router: !ref accountPages }
    - { path: /admin/users, router: !ref userManager }
    - { path: /admin/roles, router: !ref roleManager }
---
kind: Session.Verifier
metadata: { name: sessionVerifier }
sessions: !ref sessions
---
kind: Http.FromCookie
metadata: { name: fromSessionCookie }
cookie: !ref sessionCookie
scheme: Session
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
trustProxy: 1
mounts:
  - { path: /api/account, mount: !ref accountApi, authentication: { anonymous: allow } }
  - path: /api/users
    mount: !ref userApi
    authentication: { verifiers: [{ verifier: !ref sessionVerifier, from: !ref fromSessionCookie }] }
  - path: /api/roles
    mount: !ref roleApi
    authentication: { verifiers: [{ verifier: !ref sessionVerifier, from: !ref fromSessionCookie }] }
  - { path: /, mount: !ref app, authentication: { anonymous: allow } }
```

The operator registers `https://<site>/api/account/providers/google/callback` in Google's console and sets the token once:

```console
$ export GOOGLE_CLIENT_ID=812.apps.googleusercontent.com GOOGLE_CLIENT_SECRET=GOCSPX-4f1 COMPANY_ISSUER=https://id.acme.example
$ export COMPANY_CLIENT_ID=notes COMPANY_CLIENT_SECRET=9c2e SMTP_HOST=smtp.acme.example SETUP_TOKEN=5f0c9a7be1d24c38
$ telo run .
```

Opening `/sign-in/setup` asks for that token, an identifier and a password, and signs nobody in. Once the administrator exists, the page says setup is closed.

### Usernames only, no mail, a declared administrator

```yaml
kind: Telo.Application
metadata: { name: Workshop, version: 1.0.0 }
lang: en
imports:
  Accounts: oci://ghcr.io/telorun/accounts@<version>
  AccountsUi: oci://ghcr.io/telorun/accounts-ui@<version>
  Users: oci://ghcr.io/telorun/identity-sqlite@<version>
  Roles: oci://ghcr.io/telorun/authz-sqlite@<version>
  Authz: oci://ghcr.io/telorun/authz@<version>
  Session: oci://ghcr.io/telorun/session@<version>
  RateLimit: oci://ghcr.io/telorun/rate-limit@<version>
  Crypto: oci://ghcr.io/telorun/crypto@<version>
  CacheMemory: oci://ghcr.io/telorun/cache-memory@<version>
  KvStoreSql: oci://ghcr.io/telorun/kv-store-sql@<version>
  SQLite: oci://ghcr.io/telorun/sqlite@<version>
  Http: oci://ghcr.io/telorun/http-server@<version>
  HttpDispatch: oci://ghcr.io/telorun/http-dispatch@<version>
  Ui: oci://ghcr.io/telorun/ui@<version>
  UiReact: oci://ghcr.io/telorun/ui-react@<version>
variables:
  dbFile: { env: DB_FILE, type: string, x-telo-type: { name: Telo.HostPath, entry: file }, default: workshop.db }
secrets:
  adminPassword: { env: ADMIN_PASSWORD, type: string, minLength: 15 }
ports: { http: { env: PORT, protocol: http, default: 8080 } }
targets:
  - !ref schema
  - name: firstAdministrator
    invoke: { kind: Accounts.CreateFirstAdministrator, realm: !ref realm }
    inputs: { identifier: ada, name: Ada, password: !cel "secrets.adminPassword" }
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
kind: Roles.AssignmentTable
metadata: { name: assignmentTable }
table: role_assignments
---
kind: SQLite.Schema
metadata: { name: schema }
connection: !ref db
tables: [!ref userTable, !ref assignmentTable]
---
kind: KvStoreSql.Store
metadata: { name: records }
connection: !ref db
table: account_records
---
kind: CacheMemory.Store
metadata: { name: counters }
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
name: workshop
users: { kind: Users.UserStore, connection: !ref db, schema: !ref schema, table: !ref userTable }
sessions: !ref sessions
store: !ref records
passwords:
  hasher: { kind: Crypto.PasswordHash, algorithm: argon2id }
  budget: { kind: RateLimit.Budget, store: !ref counters, limit: 10, window: 15m }
signUp: {}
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
---
kind: AccountsUi.UserAdminApi
metadata: { name: userApi }
realm: !ref realm
---
kind: UiReact.App
metadata: { name: app }
title: Workshop
theme: !ref UiReact.defaultTheme
router:
  kind: Ui.PageRouter
  pages:
    - kind: Ui.Page
      path: /
      title: Workshop
      children:
        - { kind: Ui.Link, text: Your account, to: { kind: Ui.Navigate, href: { path: !ref accountPages } } }
        - { kind: Ui.Link, text: Users, to: { kind: Ui.Navigate, href: { path: !ref userManager } } }
        - { kind: AccountsUi.SignInForm, api: !ref accountApi, basePath: /api/account }
        - { kind: Ui.Link, text: Join the workshop, to: { kind: Ui.Navigate, href: { path: !ref joinPage } } }
    - kind: Ui.Page
      metadata: { name: joinPage }
      path: /join
      title: Join the workshop
      children: [{ kind: AccountsUi.SignUpForm, api: !ref accountApi, basePath: /api/account }]
    - kind: Ui.Page
      path: /password
      title: Change your password
      children: [{ kind: AccountsUi.ChangePasswordForm, api: !ref accountApi, basePath: /api/account }]
  mounts:
    - { path: /account, router: !ref accountPages }
    - { path: /users, router: !ref userManager }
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

This realm has no `email`, so there is no invitation and no forgot-password page. A boot step inviting somebody anyway is refused:

```yaml
- name: inviteBob
  invoke: { kind: Accounts.InviteUser, realm: !ref realm }
  inputs: { email: bob@acme.example, by: { issuer: null, subject: ada } }
```

```console
$ telo check .
error RESOURCE_RULE_VIOLATED (ACCOUNTS_CAPABILITY_MISSING): Accounts.InviteUser needs `email` on the realm 'realm', which has none. Write the block, or create the user with Accounts.CreateUser.
```

So is a first administrator whose role nobody declared, with `role: admin` in `setup`:

```console
$ telo check .
error RESOURCE_RULE_VIOLATED (ACCOUNTS_SETUP_ROLE_UNKNOWN): `administration.setup.role` names 'admin', which the manifest does not declare. Declared: administrator
```

And one whose policy lists only `Authz.DeclaredAssignments`:

```console
$ telo check .
error RESOURCE_RULE_VIOLATED (ACCOUNTS_SETUP_STORE_MISSING): `administration.setup` needs an assignment store in the `assignments` of its policy, to write the first assignment to.
```

When `ada` is already somebody else's name, the application starts and says so:

```console
$ telo run .
WARN accounts.setup.identifier_taken: 'administrator' was granted to nobody: the identifier given to CreateFirstAdministrator already belongs to a user. Give another one. realm=workshop
```

### Google only, with the screens laid out by the application

No passwords: people are invited by address and come in through Google. The invitation is reworded, and the ready screens and the mails are also in Polish. The front page, the account page and the administration are laid out by the application; `SignInPages` serves the addresses mails link to.

```yaml
kind: Telo.Application
metadata: { name: Desk, version: 1.0.0 }
lang: en
translations:
  catalogs: [!ref wording, !ref Accounts.polishTranslations, !ref AccountsUi.polishTranslations, !ref AuthzUi.polishTranslations, !ref Ui.polishTranslations]
imports:
  Accounts: oci://ghcr.io/telorun/accounts@<version>
  AccountsUi: oci://ghcr.io/telorun/accounts-ui@<version>
  AuthzUi: oci://ghcr.io/telorun/authz-ui@<version>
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
kind: Accounts.Translations
metadata: { name: wording }
lang: en
messages:
  invitationSubject: Join us on Desk
  invitationText: "Sign in with your work Google account to start: {$link}"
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
kind: Roles.RoleTable
metadata: { name: roleTable }
table: roles
---
kind: SQLite.Schema
metadata: { name: schema }
connection: !ref db
tables: [!ref userTable, !ref identityTable, !ref assignmentTable, !ref roleTable]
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
kind: Authz.Permissions
metadata: { name: permissions }
permissions: { users.read: {}, users.manage: {}, roles.read: {}, roles.manage: {}, roles.assign: {} }
---
kind: Roles.RoleStore
metadata: { name: roles }
connection: !ref db
schema: !ref schema
table: !ref roleTable
permissions: !ref permissions
---
kind: Roles.AssignmentStore
metadata: { name: assignments }
connection: !ref db
schema: !ref schema
table: !ref assignmentTable
---
kind: Authz.RbacPolicy
metadata: { name: policy }
permissions: !ref permissions
roles:
  - kind: Authz.DeclaredRoles
    roles: { administrator: { permissions: [users.read, users.manage, roles.read, roles.manage, roles.assign] } }
  - !ref roles
assignments: [!ref assignments]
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
  policy: !ref policy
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
kind: AuthzUi.Api
metadata: { name: roleApi }
policy: !ref policy
roles: !ref roles
assignments: !ref assignments
---
kind: Ui.Page
metadata: { name: userPage }
path: /users/{subject}
title: Person
children:
  - { kind: AccountsUi.UserDetail, api: !ref userApi, basePath: /api/users }
  - { kind: AuthzUi.SubjectRoles, api: !ref roleApi, basePath: /api/roles }
---
kind: Ui.Page
metadata: { name: newUserPage }
path: /new-user
title: Invite somebody
children: [{ kind: AccountsUi.UserCreate, api: !ref userApi, basePath: /api/users }]
---
kind: Ui.Page
metadata: { name: rolePage }
path: /roles/{role}
title: Role
children: [{ kind: AuthzUi.RoleForm, api: !ref roleApi, basePath: /api/roles }]
---
kind: Ui.Page
metadata: { name: newRolePage }
path: /new-role
title: New role
children: [{ kind: AuthzUi.RoleForm, api: !ref roleApi, basePath: /api/roles }]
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
    - kind: Ui.Page
      path: /users
      title: People
      children:
        - kind: AccountsUi.UserList
          api: !ref userApi
          basePath: /api/users
          create: { label: Invite, to: { kind: Ui.OpenPage, page: !ref newUserPage, surface: { kind: Ui.Drawer, side: end } } }
          press: { label: Open, to: { kind: Ui.Navigate, href: { path: !ref userPage, pathParams: { subject: !cel "row.subject" } } } }
    - kind: Ui.Page
      path: /roles
      title: Roles
      children:
        - kind: AuthzUi.RoleList
          api: !ref roleApi
          basePath: /api/roles
          create: { label: New role, to: { kind: Ui.Navigate, href: { path: !ref newRolePage } } }
          press: { label: Open, to: { kind: Ui.Navigate, href: { path: !ref rolePage, pathParams: { role: !cel "row.name" } } } }
    - !ref userPage
    - !ref newUserPage
    - !ref rolePage
    - !ref newRolePage
  mounts:
    - { path: /welcome, router: { kind: AccountsUi.SignInPages, api: !ref accountApi, basePath: /api/account } }
---
kind: Session.Verifier
metadata: { name: sessionVerifier }
sessions: !ref sessions
---
kind: Http.FromCookie
metadata: { name: fromSessionCookie }
cookie: !ref sessionCookie
scheme: Session
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
trustProxy: 1
mounts:
  - { path: /api/account, mount: !ref accountApi, authentication: { anonymous: allow } }
  - path: /api/users
    mount: !ref userApi
    authentication: { verifiers: [{ verifier: !ref sessionVerifier, from: !ref fromSessionCookie }] }
  - path: /api/roles
    mount: !ref roleApi
    authentication: { verifiers: [{ verifier: !ref sessionVerifier, from: !ref fromSessionCookie }] }
  - { path: /, mount: !ref app, authentication: { anonymous: allow } }
```

`ForgotPasswordForm` and `SetupForm` are placed the same way in a realm that has their blocks. Placing `{ kind: AccountsUi.ForgotPasswordForm, api: !ref accountApi, basePath: /api/account }` here is refused:

```console
$ telo check .
error RESOURCE_RULE_VIOLATED (ACCOUNTS_UI_CAPABILITY_MISSING): AccountsUi.ForgotPasswordForm needs `passwords` on the realm of its `api`, which has none.
```

### Accounts from steps of your own

A library that manages temporary staff in whichever realm its importer hands it, with no HTTP and no screen:

```yaml
kind: Telo.Library
metadata: { name: TemporaryStaff, version: 1.0.0 }
imports: { Accounts: "oci://ghcr.io/telorun/accounts@<version>", Authz: "oci://ghcr.io/telorun/authz@<version>" }
resources:
  realm: { kind: Accounts.Realm, description: The accounts the staff are kept in. }
exports: { resources: [invite, addToKiosk, endTerm, forget] }
---
kind: Telo.JsonSchema
metadata: { name: StaffMember }
schema:
  type: object
  required: [subject, by]
  properties: { subject: { type: string }, by: !ref Authz.Actor }
---
kind: Accounts.InviteUser
metadata: { name: invite }
realm: !ref realm
---
kind: Telo.Sequence
metadata: { name: addToKiosk }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [username, password, by]
    properties: { username: { type: string }, password: { type: string, x-telo-sensitive: true }, by: !ref Authz.Actor }
steps:
  - name: created
    invoke: { kind: Accounts.CreateUser, realm: !ref realm }
    inputs: { identifier: !cel "inputs.username", password: !cel "inputs.password", by: !cel "inputs.by" }
outputs: { subject: !cel "steps.created.result.subject" }
---
# The sessions end with the account; no step of its own is needed.
kind: Telo.Sequence
metadata: { name: endTerm }
inputType: !ref StaffMember
steps:
  - name: disabled
    invoke: { kind: Accounts.UpdateUser, realm: !ref realm }
    inputs: { subject: !cel "inputs.subject", disabled: true, by: !cel "inputs.by" }
---
kind: Telo.Sequence
metadata: { name: forget }
inputType: !ref StaffMember
steps:
  - name: deleted
    invoke: { kind: Accounts.DeleteUser, realm: !ref realm }
    inputs: { subject: !cel "inputs.subject", by: !cel "inputs.by" }
```

`SetUserPassword` and `EndUserSessions` are called the same way. An actor ending their own term is refused with `ERR_ACCOUNTS_SELF_LOCKOUT`, and one naming a user who holds more than they do with `ERR_ACCOUNTS_PERMISSION_NOT_HELD`; neither writes anything. Handed a realm without `email`, the application stops at start:

```console
$ telo run .
error ERR_ACCOUNTS_CAPABILITY_MISSING: Accounts.InviteUser 'invite' needs `email` on the realm 'realm', which has none.
```

Every change leaves one record:

```json
{ "level": "info", "event_name": "accounts.change", "realm": "desk", "operation": "updateUser", "subject": "usr_7hD2mQ9xLkE4rN1vB6sYtZ", "actor.issuer": null, "actor.subject": "usr_4kQ1zS0mYpT8bW2nX7cVdL" }
```

### Signing in from a mobile application

The same realm behind routes of the application's own, answering a token instead of a cookie. An expected refusal is an answer, so the route picks a status by its `reason`:

```yaml
kind: Telo.Library
metadata: { name: MobileSignIn, version: 1.0.0 }
imports: { Accounts: "oci://ghcr.io/telorun/accounts@<version>", Http: "oci://ghcr.io/telorun/http-server@<version>" }
resources:
  realm: { kind: Accounts.Realm, description: The accounts people sign in to. }
exports: { resources: [routes] }
---
kind: Http.Api
metadata: { name: routes }
catches:
  - when: !cel "error.code == 'ERR_INPUT_INVALID'"
    status: 400
    content: { application/problem+json: {} }
routes:
  - request:
      path: /token
      method: POST
      schema:
        body: { type: object, required: [name, password], properties: { name: { type: string }, password: { type: string } } }
    handler: { kind: Accounts.SignIn, realm: !ref realm }
    inputs: { identifier: !cel "request.body.name", password: !cel "request.body.password", address: !cel "request.ip" }
    returns:
      - status: 200
        when: !cel "result.signedIn"
        content: { application/json: { body: { token: !cel "result.token" } } }
      - status: 429
        when: !cel "!result.signedIn && result.reason == 'throttled'"
        content: { application/json: { body: { reason: throttled } } }
      - status: 401
        content: { application/json: { body: { reason: !cel "result.?reason.orValue('')" } } }
  - request:
      path: /password/reset-request
      method: POST
      schema:
        body: { type: object, required: [email], properties: { email: { type: string } } }
    handler: { kind: Accounts.RequestPasswordReset, realm: !ref realm }
    inputs: { email: !cel "request.body.email", lang: !cel "request.lang" }
    returns: [{ status: 202 }]
```

The other operations a person uses are called the same way, with the inputs of the [operations table](#operations).

### Roles for people another system signs in

A proxy signs people in, so the application keeps no users. It still manages roles, and assigns them to people of that issuer:

```yaml
kind: Telo.Application
metadata: { name: PartnerDesk, version: 1.0.0 }
lang: en
imports:
  AuthzUi: oci://ghcr.io/telorun/authz-ui@<version>
  Roles: oci://ghcr.io/telorun/authz-sqlite@<version>
  Authz: oci://ghcr.io/telorun/authz@<version>
  Auth: oci://ghcr.io/telorun/auth@<version>
  SQLite: oci://ghcr.io/telorun/sqlite@<version>
  Http: oci://ghcr.io/telorun/http-server@<version>
  Ui: oci://ghcr.io/telorun/ui@<version>
  UiReact: oci://ghcr.io/telorun/ui-react@<version>
variables:
  dbFile: { env: DB_FILE, type: string, x-telo-type: { name: Telo.HostPath, entry: file }, default: roles.db }
ports: { http: { env: PORT, protocol: http, default: 8080 } }
targets: [!ref schema, !ref server]
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.dbFile"
---
kind: Roles.AssignmentTable
metadata: { name: assignmentTable }
table: role_assignments
---
kind: Roles.RoleTable
metadata: { name: roleTable }
table: roles
---
kind: SQLite.Schema
metadata: { name: schema }
connection: !ref db
tables: [!ref assignmentTable, !ref roleTable]
---
kind: Authz.Permissions
metadata: { name: permissions }
permissions: { roles.read: {}, roles.manage: {}, roles.assign: {}, orders.read: {} }
---
kind: Roles.RoleStore
metadata: { name: roles }
connection: !ref db
schema: !ref schema
table: !ref roleTable
permissions: !ref permissions
---
kind: Roles.AssignmentStore
metadata: { name: assignments }
connection: !ref db
schema: !ref schema
table: !ref assignmentTable
---
kind: AuthzUi.Api
metadata: { name: roleApi }
policy:
  kind: Authz.RbacPolicy
  permissions: !ref permissions
  roles:
    - { kind: Authz.DeclaredRoles, roles: { owner: { permissions: [roles.read, roles.manage, roles.assign, orders.read] } } }
    - !ref roles
  assignments:
    - kind: Authz.DeclaredAssignments
      issuer: https://login.partner.example
      subjects: { ada: [owner] }
    - !ref assignments
roles: !ref roles
assignments: !ref assignments
---
kind: UiReact.App
metadata: { name: app }
title: Partner desk
theme: !ref UiReact.defaultTheme
router:
  kind: Ui.PageRouter
  pages:
    - kind: Ui.Page
      path: /people/{subject}
      title: Person
      children:
        - { kind: AuthzUi.SubjectRoles, api: !ref roleApi, basePath: /api/roles, issuer: https://login.partner.example }
  mounts:
    - { path: /roles, router: { kind: AuthzUi.RoleManager, api: !ref roleApi, basePath: /api/roles } }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
trustProxy: 1
mounts:
  - path: /api/roles
    mount: !ref roleApi
    authentication:
      verifiers:
        - verifier: { kind: Auth.TrustedHeader, principalIssuer: https://login.partner.example }
          from: { kind: Http.FromForwardedIdentity, header: x-forwarded-user, scheme: Proxy }
  - { path: /, mount: !ref app, authentication: { anonymous: allow } }
```

### On the wire

Signing in, and a wrong password:

```http
POST /api/account/sign-in
Content-Type: application/json

{ "identifier": "ada@acme.example", "password": "correct horse battery", "persistent": true }

HTTP/1.1 204 No Content
Set-Cookie: __Host-session=…; Path=/; Secure; HttpOnly; SameSite=Lax; Expires=…
```

```http
HTTP/1.1 400 Bad Request
Content-Type: application/problem+json

{ "status": 400, "title": "Bad Request", "detail": "The name or the password is not right.", "data": { "reason": "invalidCredentials" } }
```

Setting a new password that is too short leaves the link working:

```http
POST /api/account/password/reset
Content-Type: application/json

{ "token": "q1Zr8mXv0sKf3nTb7yWc5dLh2jPg9aRe", "password": "sunshine" }

HTTP/1.1 400 Bad Request
Content-Type: application/problem+json

{ "status": 400, "title": "Bad Request", "code": "ERR_INPUT_INVALID", "data": { "issues": [{ "pointer": "/body/password", "keyword": "minLength", "params": { "limit": 12 } }] } }
```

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

A support role resetting the owner's password:

```http
PUT /api/users/usr_4kQ1zS0mYpT8bW2nX7cVdL/password
Content-Type: application/json

{ "password": "a new long password" }

HTTP/1.1 403 Forbidden
Content-Type: application/problem+json

{ "status": 403, "title": "Forbidden", "detail": "This person holds permissions you do not.", "code": "ERR_ACCOUNTS_PERMISSION_NOT_HELD", "data": { "permissions": ["roles.manage"] } }
```

Searching the users, as the list screen does:

```http
GET /api/users?search=ada&disabled=false&sort=name&limit=25

HTTP/1.1 200 OK
Content-Type: application/json

{ "rows": [{ "subject": "usr_4kQ1zS0mYpT8bW2nX7cVdL", "identifier": "ada@acme.example", "name": "Ada", "claims": {}, "emailVerifiedAt": "2027-01-04T09:12:00Z", "disabledAt": null, "disabled": false, "hasPassword": true, "createdAt": "2027-01-04T09:10:00Z", "updatedAt": "2027-01-04T09:12:00Z" }], "total": 1, "next": null }
```

### Searching users and taking a role away

After. `ListUsers` finds the person by part of the name, their provider accounts are listed, and the role is removed on behalf of an actor:

```yaml
kind: Telo.Application
metadata: { name: Offboard, version: 1.0.0 }
imports:
  Users: oci://ghcr.io/telorun/identity-sqlite@<version>
  Roles: oci://ghcr.io/telorun/authz-sqlite@<version>
  Authz: oci://ghcr.io/telorun/authz@<version>
  Console: oci://ghcr.io/telorun/console@<version>
  SQLite: oci://ghcr.io/telorun/sqlite@<version>
variables:
  dbFile: { env: DB_FILE, type: string, x-telo-type: { name: Telo.HostPath, entry: file } }
  search: { arg: { position: 0 }, type: string }
  actor: { env: ACTOR, type: string }
targets: [!ref schema, !ref offboard]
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
kind: Roles.AssignmentStore
metadata: { name: assignments }
connection: !ref db
schema: !ref schema
table: !ref assignmentTable
---
kind: Telo.Sequence
metadata: { name: offboard }
steps:
  - name: found
    invoke:
      kind: Users.ListUsers
      store: { kind: Users.UserStore, connection: !ref db, schema: !ref schema, table: !ref userTable }
    inputs: { search: !cel "variables.search", disabled: false, sort: { by: createdAt, direction: descending }, limit: 1 }
  - name: matched
    if: !cel "steps.found.result.total != 1"
    then:
      - { name: ambiguous, throw: { code: USER_AMBIGUOUS, message: Name exactly one user. } }
  - name: providers
    invoke:
      kind: Users.ListExternalIdentities
      store: { kind: Users.ExternalIdentityStore, connection: !ref db, schema: !ref schema, table: !ref identityTable }
    inputs: { subject: !cel "steps.found.result.users[0].subject" }
  - name: removed
    invoke:
      kind: Roles.Unassign
      store: !ref assignments
      policy:
        kind: Authz.RbacPolicy
        permissions: { kind: Authz.Permissions, permissions: { notes.write: {} } }
        roles: [{ kind: Authz.DeclaredRoles, roles: { editor: { permissions: [notes.write] } } }]
        assignments: [!ref assignments]
    inputs:
      issuer: null
      subject: !cel "steps.found.result.users[0].subject"
      role: editor
      by: { issuer: null, subject: !cel "variables.actor" }
  - name: report
    invoke: { kind: Console.WriteLine }
    inputs: { output: !interpolate "removed ${{ steps.removed.result.unassigned }}, ${{ size(steps.providers.result.identities) }} provider account(s)" }
```

Before, there was no search, and the removal asked for neither a policy nor an actor:

```yaml
- name: removed
  invoke: { kind: Roles.Unassign, store: !ref assignments }
  inputs: { issuer: null, subject: usr_4kQ1zS0mYpT8bW2nX7cVdL, role: editor }
```

Run by somebody who does not hold `notes.write`, it now writes nothing:

```console
$ ACTOR=usr_9bT2 DB_FILE=notes.db telo run . ada
error ERR_AUTHZ_PERMISSION_NOT_HELD: usr_9bT2 does not hold a permission of the role 'editor': notes.write
```

Changing and deleting a stored role, after:

```yaml
kind: Telo.Library
metadata: { name: RoleCleanup, version: 1.0.0 }
imports: { Authz: "oci://ghcr.io/telorun/authz@<version>" }
resources:
  roles: { kind: Authz.RoleStore, description: The stored roles. }
  policy: { kind: Authz.RbacPolicy, description: The policy listing the store. }
exports: { resources: [empty, remove, assignable] }
---
kind: Authz.UpdateRole
metadata: { name: empty }
store: !ref roles
policy: !ref policy
---
kind: Authz.DeleteRole
metadata: { name: remove }
store: !ref roles
policy: !ref policy
---
kind: Authz.ListAssignableRoles
metadata: { name: assignable }
policy: !ref policy
```

`remove` is called with `{ name: owner, by: { issuer: null, subject: usr_9bT2 } }`; before, it took no `policy` and only `{ name: owner }`. `empty` is called with `{ name: owner, permissions: [], by: … }` as before. Both now refuse a caller who lacks a permission `owner` grants with `ERR_AUTHZ_PERMISSION_NOT_HELD`; before, both went through. `assignable` takes `{ by }` and answers `{ roles }`, the declared and stored roles that caller may assign.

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

### A password in a form of your own

Before, `format: password` changed nothing and the token was shown as typed. After, it is masked, and `autocomplete` lets the browser's password manager fill it:

```yaml
kind: Telo.Application
metadata: { name: Unlock, version: 1.0.0 }
lang: en
imports:
  Http: oci://ghcr.io/telorun/http-server@<version>
  Ui: oci://ghcr.io/telorun/ui@<version>
  UiReact: oci://ghcr.io/telorun/ui-react@<version>
ports: { http: { env: PORT, protocol: http, default: 8080 } }
targets: [!ref server]
---
kind: Telo.JsonSchema
metadata: { name: Unlocking }
schema:
  type: object
  additionalProperties: false
  required: [user, password]
  properties:
    user: { type: string, title: User }
    password: { type: string, title: Password, format: password, writeOnly: true }
---
kind: UiReact.App
metadata: { name: app }
title: Unlock
theme: !ref UiReact.defaultTheme
router:
  kind: Ui.PageRouter
  pages:
    - kind: Ui.Page
      path: /
      title: Unlock
      children:
        - kind: Ui.Form
          model: !ref Unlocking
          fields:
            - { kind: Ui.InputField, property: user, autocomplete: username }
            - { kind: Ui.InputField, property: password, autocomplete: current-password }
          onSubmit: { mutation: { kind: Ui.Mutation, inputModel: !ref Unlocking, url: /api/unlock }, inputs: { user: !cel "values.user", password: !cel "values.password" }, label: Unlock }
---
kind: Http.Api
metadata: { name: api }
routes:
  - request:
      path: /unlock
      method: POST
      schema:
        body: { type: object, required: [user, password], properties: { user: { type: string }, password: { type: string } } }
    returns: [{ status: 204 }]
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - { path: /api, mount: !ref api }
  - { path: /, mount: !ref app }
```

### A user store from another publisher

A store written against the earlier contract stops at start, before any user is read:

```console
$ telo run .
error ERR_IDENTITY_STORE_ABI_UNSUPPORTED: the user store 'users' answers no contract generation; this version of identity needs 'user_store-1'. Update the module providing AcmeUsers.UserStore.
```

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

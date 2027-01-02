---
status: done
priority: high
depends-on: []
packages: [analyzer, kernel, modules/http-server, modules/auth, modules/accounts, modules/accounts-ui, modules/authz-ui, modules/one-time, modules/identity, modules/identity-sql, modules/identity-sqlite, modules/identity-postgres, modules/authz, modules/ui, modules/ui-react, modules/ui-react-radix, modules/ui-react-conformance, apps/hub, examples, docs]
refinement: not-ready
---

# Accounts: password sign-in, user and role management

## Problem

An application can keep users, check passwords, hold sessions, issue single-use links and store roles, but no module joins them into a flow or draws a screen for one. An author who wants people to sign in writes every route, every form and every rule between them:

- **No sign-in, sign-up, invitation, reset or account screen exists.** The one sign-in example never touches the user store.
- **No screen manages users or roles.** Creating a user, disabling one or granting a role is an operation somebody has to put behind a route and a page.
- **A user record cannot say whether an address was proven,** or what the person is called.
- **Users cannot be searched.** `Identity.ListUsers` pages in identifier order and nothing else.
- **A password is typed in clear.** A form draws every string property as visible text with the browser's autofill off, so no password manager can fill it or save it.
- **Disabling a user signs nobody out.** Sessions already started stay valid unless the author ends them in the same flow.
- **A role can be stripped by someone who does not hold it.** `Authz.Unassign`, `Authz.DeleteRole` and an `Authz.UpdateRole` that removes permissions ask nothing about the actor.

## Constraints

None.

## Surface

**Added**

`accounts` module

- `Accounts.Realm` — one set of accounts: `name`, `users`, `sessions`, `store`, and `passwords` (`hasher`, `budget`, `minLength`, `requiredCharacters`), and the optional blocks `email` (`transport`, `linkBaseUrl`, `composer`, `linkExpiresIn`, `invitations`: `store`, `expiresIn`), `signUp` (`admit`) and `administration` (`policy`, `setup`: `role`, `firstRun`: `token`).
- `Accounts.SignIn` — sign-in by password.
- `Accounts.SignUp`, `Accounts.RequestSignUp`, `Accounts.CompleteSignUp`, `Accounts.AcceptInvitation` — how a person gets an account.
- `Accounts.RequestPasswordReset`, `Accounts.ResetPassword`, `Accounts.ChangePassword` — how a person changes a password.
- `Accounts.RequestEmailChange`, `Accounts.ConfirmEmail` — how a person changes their address.
- `Accounts.SendInvitation`, `Accounts.ListInvitations`, `Accounts.RevokeInvitation` — invitations.
- `Accounts.Invitation` — shape: a pending invitation, `{ id, email, name, invitedBy, createdAt, sentAt, expiresAt, expired }`.
- `Accounts.CreateUser`, `Accounts.UpdateUser`, `Accounts.SetUserPassword`, `Accounts.DeleteUser`, `Accounts.EndUserSessions` — administration.
- `Accounts.CreateFirstAdministrator` — the first administrator, from a boot step or the first-run screen.
- `Accounts.GetSetupStatus` — whether the first administrator is still to be created.
- `Accounts.GetPasswordPolicy` — what the realm asks of a new password.
- `Accounts.PasswordPolicy` — shape: `{ minLength, requiredCharacters }`; a class is `letter`, `uppercase`, `lowercase`, `digit` or `symbol`.
- `Accounts.MailRequest` — shape: what a mail composer is asked to write: `purpose` (`signUp`, `accountExists`, `invitation`, `passwordReset`, `emailChange`, `emailChanged`), `to`, `name`, `link`, `expiresAt`, `lang`.
- `Accounts.Translations` — the keyed texts of the built-in mails (keys under [Mails](#mails)).
- `chineseTranslations`, `dutchTranslations`, `frenchTranslations`, `germanTranslations`, `hindiTranslations`, `italianTranslations`, `japaneseTranslations`, `koreanTranslations`, `polishTranslations`, `portugueseTranslations`, `russianTranslations`, `spanishTranslations`, `turkishTranslations`, `ukrainianTranslations` — shipped catalogs, exported by `accounts`, `accounts-ui`, `authz-ui` and `http-server` alike; those of `http-server` hold its own refusal texts.
- The refusal reasons in the [operations table](#operations), also sent as `data.reason`.
- `ERR_ACCOUNTS_PERMISSION_NOT_HELD` — the actor lacks a permission the target user holds; `data.permissions` lists them, as `ERR_AUTHZ_PERMISSION_NOT_HELD` does.
- `ERR_ACCOUNTS_SELF_LOCKOUT` — an actor disabling or deleting themselves.
- `ERR_ACCOUNTS_INVITATION_NOT_FOUND` — revoking an invitation that was accepted, revoked or removed.
- `ACCOUNTS_CAPABILITY_MISSING` / `ERR_ACCOUNTS_CAPABILITY_MISSING` — an operation over a realm without the block it needs.
- `ACCOUNTS_SETUP_ROLE_UNKNOWN` / `ERR_ACCOUNTS_SETUP_ROLE_UNKNOWN` — `administration.setup.role` names a role the manifest does not declare.
- `ACCOUNTS_SETUP_STORE_MISSING` / `ERR_ACCOUNTS_SETUP_STORE_MISSING` — `administration.setup` over a policy with no assignment store to write the first assignment to.
- `ACCOUNTS_REALM_NAME_DUPLICATE` / `ERR_ACCOUNTS_REALM_NAME_DUPLICATE` — two realms with `email.invitations` claiming one `name` on one invitation store.
- `accounts.change` — log event: one per administrative or credential change, with `accounts.realm`, `accounts.operation`, `accounts.subject` (absent where there is no user yet), `accounts.invitation` (of an invitation), `accounts.actor.issuer`, `accounts.actor.subject`.
- `accounts.setup.identifier_taken` — log event: the declared administrator's identifier belongs to somebody else; carries `accounts.realm`.

`accounts-ui` module

- `AccountsUi.AccountApi` — the routes a person uses for themselves: `realm`, `cookie`, `budget` (optional), `returnTo`.
- `AccountsUi.UserAdminApi` — the user-management and invitation routes: `realm`.
- `AccountsUi.SignInPages`, `AccountsUi.AccountPages`, `AccountsUi.UserManager`, `AccountsUi.InvitationManager` — ready routers: `api`, `basePath`; `UserManager` also `roles`.
- `AccountsUi.SignInForm`, `SignUpForm`, `ForgotPasswordForm`, `SetupForm`, `Profile`, `ChangePasswordForm`, `SessionList`, `UserList`, `UserCreate`, `UserDetail`, `InvitationList`, `InvitationCreate` — each screen on its own; `UserList` also takes `create` and `press`, `InvitationList` `create`, `UserDetail` `subject`.
- `logo` on `AccountsUi.SignInPages` — one element drawn centred at the top of every card.
- `AccountsUi.CurrentSession` — shape: who is signed in, `{ user, permissions }`, as `GET /session` answers it; `user` is an `Identity.User`, null for nobody.
- The routes in the [route tables](#routes) and their answers; a user row is `Identity.User` with `disabled`.
- `users.read`, `users.manage` — the permissions `UserAdminApi` asks the realm's policy for.
- `ACCOUNTS_UI_CAPABILITY_MISSING` / `ERR_ACCOUNTS_UI_CAPABILITY_MISSING` — a screen placed on its own over a realm without the block it needs.
- The page paths under each router, and the mailed links beneath `linkBaseUrl` (listed under [The screens](#the-screens)).

`authz-ui` module

- `AuthzUi.Api` — the role and assignment routes: `policy`, `assignments`, `roles` (optional).
- `AuthzUi.RoleManager` — the ready router: `api`, `basePath`.
- `AuthzUi.RoleList`, `AuthzUi.RoleCreate`, `AuthzUi.RoleDetail`, `AuthzUi.SubjectRoles` — each screen on its own; `RoleList` also takes `create` and `press`, `RoleDetail` `role`, `SubjectRoles` `subject` and `issuer`.
- `AUTHZ_UI_ROLE_STORE_MISSING` / `ERR_AUTHZ_UI_ROLE_STORE_MISSING` — `AuthzUi.RoleCreate` over an API without `roles`.
- The routes in the [route tables](#routes) and their answers; a role row is `{ name, description, permissions, editable }`.
- `roles.read`, `roles.manage`, `roles.assign` — the permissions the API asks its policy for.

`identity` and its engines

- `name`, `emailVerifiedAt` on `Identity.User`, each nullable, and as inputs of `Identity.CreateUser` and `Identity.UpdateUser`.
- `search`, `disabled`, `sort` on `Identity.ListUsers`, and `total` in its answer.
- `abi()` on the user-store contract, answering `user_store-1` — the generation a store implements, as queue stores state theirs.
- `foldForSearch` — code export of `@telorun/identity`: the folded form of a text, for a store filling rows it already holds.
- `Identity.InvitationStore`, `Identity.MemoryInvitationStore`; `InvitationTable`, `InvitationStore` in `identity-sqlite` and `identity-postgres` — where pending invitations are kept, one per realm and address.
- `invitation_store-1` — the generation an invitation store answers from `abi()`.
- `ERR_IDENTITY_STORE_ABI_UNSUPPORTED` — a user or invitation store answering another generation, or none; `data` is `{ abi, supported }`.

Others

- `Authz.ListAssignableRoles` — the roles an actor may assign, declared ones included.
- `@telorun/one-time` — code export.
- `autocomplete` on `Ui.InputField` — an HTML autofill token.
- `PasswordInput` in `ui_react_controls-7` — the masked control, with `revealed`; `autocomplete` on it and on `TextInput`.
- `field-reveal` — the part name of the eye in a password box; `showPassword`, `hidePassword` — its texts, in every catalog `ui` ships.
- `chips`, `chip`, `chip-remove` — part names of the box holding a list field's chosen values.
- `hint` on the options of `Select`, `MultiSelect` and `OptionGroup` in `ui_react_controls-7` — optional; drawn in the part `option-hint`.
- `search` on `GET /-/permissions` of `AuthzUi.Api` — narrows by name and description.
- `examples/user-accounts` — a runnable application.

**Changed**

- `Authz.CreateRole` — a name any role lookup of its policy holds is `ERR_AUTHZ_ROLE_EXISTS`, whatever the order.
- A path parameter in `http-server` — no longer refused over 100 characters.
- A record form of `ui-react` — shows a failed save beneath its fields, as a mutation form does.
- A select over a list property (`Ui.ChoiceField` with `auto` or `select`, `Ui.InputField` with `select`) — drawn as removable chips in a box that finds more as you type; over a searching source it sends `search`.
- `hint` of an option source — drawn as a second line under the label in every list and in options side by side.
- `Authz.Unassign`, `Authz.DeleteRole` — take `by` and `policy`, and refuse with `ERR_AUTHZ_PERMISSION_NOT_HELD` when the role grants a permission the actor lacks; a store outside the policy is `AUTHZ_STORE_OUTSIDE_POLICY`.
- `Authz.UpdateRole` — with `permissions`, the actor must hold the ones taken out as well as every one in the new list.
- `Identity.CreateUser`, `Identity.SetPassword` — list `ERR_PASSWORD_TOO_LONG` among their codes, which their hasher raises already.
- `Identity.UpdateUser` — a null `name` or `emailVerifiedAt` clears it; writing another identifier without `emailVerifiedAt` clears the proof.
- The user-store contract — `name`, `foldedIdentifier`, `foldedName` and `emailVerifiedAt`, three list inputs, `total` and `abi()`.
- The role-lookup contract — the optional `declaredGrants()` becomes `declaredRoles()`, answering each role's name, permissions and description.
- Enter in a single-line box of a form — commits the value and then does what the form's submit button does, in a prompt too. A form with `autosave` only saves.
- A string property with `format: password` — drawn masked, with a button showing it, and never kept in the address or a state store.

**Removed**

None.

## Vocabulary

None. `+0 −0`. Everything is module surface. `format: password` is a standard value of an existing schema keyword, read by `ui`.

## Impact

- **Performance:** a password sign-in reads the user twice more, and every page of users costs one count beside the page; a search is an unindexed "contains" over the users table, after one probe for rows not folded yet; each administration screen makes one small read of the caller's permissions before its own, and each form setting a password one of the policy.
- **Complexity:** three new modules with about 45 kinds and shapes, three public APIs and five routers; a changed user-store contract and a second store contract in `identity`, each over memory and SQL; one code export; one new control in the controls contract; 56 translation catalogs; and the rules that keep a mailed link or a role change from handing over an account.

## Solution

### Modules

| Module | Holds | Imports |
|---|---|---|
| `identity` | the user record, search, where invitations are kept | `auth`, `crypto` |
| `accounts` | every flow as an operation; no HTTP and no UI | `identity`, `session`, `one-time`, `mail`, `authz`, `protection`, `crypto` |
| `accounts-ui` | the two APIs, the screens and the routers | `accounts`, `authz-ui`, `identity`, `session`, `authz`, `rate-limit`, `data-model`, `ui`, `http-server`, `http-dispatch`, `i18n` |
| `authz-ui` | role and assignment API and screens; names no user store | `authz`, `data-model`, `ui`, `http-server`, `i18n` |

### The realm

`Accounts.Realm` is the one place an application wires its accounts. An optional block's presence enables its capability and holds everything that capability needs. There is no on/off switch.

| Key | | Holds |
|---|---|---|
| `name`, `users`, `sessions`, `store` | required | the accounts; `store` is a `KvStore.Store` for mailed links |
| `passwords` | required | `hasher`, `budget`; `minLength`, `requiredCharacters` |
| `email` | optional | `transport`, `linkBaseUrl`; `composer`, `linkExpiresIn` (1 hour); `invitations`: `store`, `expiresIn` (7 days), which lets administrators invite |
| `signUp` | optional | `admit`: a condition over the person's proven `email`, null when there is none; everyone is admitted when omitted |
| `administration` | optional | `policy`; `setup`: `role`, and `firstRun` for the first-run screen, with an optional `token` |

The realm checks passwords against its own `users` with `hasher`, and `budget` bounds failed attempts per identifier, so the store, the hasher and the check cannot disagree. The password policy is `minLength`, 15 when omitted, NIST's minimum for a password used alone, and 8 to 64 when written; and `requiredCharacters`, the kinds of character a new password must hold, none when omitted. Both may come from `variables:`. NIST and OWASP advise against required characters; PCI DSS 8.3.6 asks for a letter and a digit. Common, breached and earlier passwords and a password's age are not checked, and the docs say so.

An operation over a realm without the blocks it needs ([below](#operations)) is refused by `telo check`, as is a screen placed on its own. The ready routers read the realm through `api`, so a button, link or page exists exactly where its flow is wired. This is decided while the template expands: the realm, the APIs and the routers are declared in one module, or handed to a library as `resources:` inputs. Reading another module's export there is `BRANCH_UNDECIDABLE`, unless it is supplied as a `resources:` input. What decides is the presence of a block, or of the key `token` within `setup.firstRun`, never a value: a value read from a secret is not known then. A library that is handed the realm cannot know its blocks, so an operation or a single screen in it is judged when the application starts, by the `ERR_` twin; the ready routers are decided from the realm the importer supplies.

**Two rules of the template reader are corrected first,** since a router in a library rests on them. A name or a computed value in a declaration belongs to the module that wrote it, so a router over a supplied `api` or `realm` is decided from the importer's declarations, at check and at start, through any number of libraries. And a presence test reads no value: `has(a.b)` and `'b' in a` answer alike, also for a secret and for a key chosen by `!if`.

### One name to sign in by

A user signs in by their identifier. An identifier holding `@` is an email address; one without is a username. `emailVerifiedAt` says when the address was proven.

| How the user came to exist | Identifier | `emailVerifiedAt` |
|---|---|---|
| Accepted an invitation | the address | set |
| Signed up by address | the address | set |
| Signed up with a username | the username; `@` is refused | null |
| Typed by an administrator, or the first administrator | as typed | null |

A taken address is a taken identifier, `ERR_IDENTITY_IDENTIFIER_EXISTS`. Resetting a password through a mailed link also proves the address.

`POST /sign-up` signs up by address wherever `email` is wired. `SignUp` called from a step or route of the application's own still creates a username account there; `signUp.admit: !cel "email != null"` refuses those with `notAdmitted`.

### Invitations

Inviting somebody creates no user. An invitation is a record of its own in `email.invitations.store`, one per address within the realm, and the person becomes a user when they accept it, with the address proven. Until then they are in no list of users, a reset mails them nothing, and signing up with the address works as for anybody. Realms may share an invitation store or its table, in one application or in several, and each sees, sends and revokes only its own. The realm's `name` tells them apart, so two realms of one name on one store are refused, and two applications declaring one name on one table are the same realm.

Sending to an address again keeps the one record, mails a new link and ends the earlier one; a given name replaces the stored one. An address with an account is refused. A mistyped address is corrected by revoking the invitation and sending another. An expired invitation stays listed, marked, for 30 days, in which it can be sent again or revoked; then it is gone. Only a digest of the link's secret is stored.

Sending, accepting and revoking one address take turns, so an invitation is either accepted or revoked. Whoever gains the address in another way ends its invitation: `CreateUser`, `UpdateUser`, `CompleteSignUp`, `ConfirmEmail` and `CreateFirstAdministrator`. Accepting creates the user first and deletes the invitation second, so after a crash the same link and password finish it, while the password budget lasts. `signUp.admit` is not asked: an administrator decided.

### Mailed links

A link about a user keeps the identifier they had when it was sent. Using it is `linkInvalid`, and nothing changes, unless the user still exists, is not disabled and still has that identifier. So a disabled user cannot come back through an old mail. An address-change link also stops working when the password changes, so somebody who knew the old password cannot finish what they began. A reset asked for a disabled user mails nothing and answers as always. `CompleteSignUp` is `linkInvalid` when the address has a user by then.

### Addresses

- **`email.linkBaseUrl` is written once.** It is where the sign-in pages are reached, and mailed links are paths beneath it. It never comes from a request, or a forged host would put an attacker's address in somebody's reset mail.
- **`returnTo` on `AccountApi`** is where the browser goes after signing in or out, a fixed path, `/` when omitted.

### Operations

Every operation names its `realm`. *Client* is `userAgent?`, `address?`. *Session* is `{ signedIn: true, subject, token, sessionId, cookieExpiresAt }` or `{ signedIn: false, reason }`. `by` is an `Authz.Actor`. An expected refusal is an answer with a `reason`; an administrator's mistake or an outage is a code. Codes of the called modules pass through. Reading and renaming one's own user is no flow: it is `Identity.GetUser` and `Identity.UpdateUser` over the realm's store, and the `/profile` routes run those.

**Invalid input** is the runtime's own `ERR_INPUT_INVALID` with `data.issues`, on every operation, judged before anything is read, counted, written or redeemed. So a password that is too short never uses up a link. The one exception is the password policy for [the first administrator](#the-first-administrator).

| Input | Issue |
|---|---|
| a new password under `minLength` | `/password` or `/newPassword`, `minLength`, `{ limit }` |
| a new password lacking a required kind of character | the same, `pattern`, `{ pattern }`; one issue for each kind |
| an `email`, or an `identifier` holding `@`, that is no address | `/email` or `/identifier`, `format` |
| a `username` holding `@`, blank, over 256 characters or with a control character | `/username`, `pattern` or `maxLength` |
| `persistent: true` over sessions declaring none | `/persistent`, `invalid` |
| no `token` in `CreateFirstAdministrator` where the realm has `setup.firstRun.token` | `/token`, `required` |
| a `token` in `CreateFirstAdministrator` where the realm asks for none | `/token`, `invalid` |

A password typed to sign in is never held to the password policy, which may have been tightened since; an invalid identifier there is `invalidCredentials`. A new password longer than the hasher takes is `ERR_PASSWORD_TOO_LONG`, which only bcrypt without a pepper raises. It is known only by hashing, and a link is redeemed before anything is hashed, so that a made-up token never costs a hash; the link is then spent and another is asked for. An invitation is not spent: it still works with a shorter one. Typed to sign in, such a password is `invalidCredentials`, as the current one `mismatch`.

A null `name` clears it in `UpdateUser`, and counts as left out where an account is created, so accepting an invitation without a name takes the one the administrator gave.

| Operation | Blocks | Inputs | Answer | Reasons and codes |
|---|---|---|---|---|
| `SignIn` | none | `identifier`, `password`, `persistent?`, client | session | `invalidCredentials`, `disabled`, `throttled` |
| `SignUp` | `signUp` | `username`, `password`, client | session | `usernameTaken`, `notAdmitted` |
| `RequestSignUp` | `signUp`, `email` | `email`, `lang?` | `{ accepted }` | `notAdmitted`, judged before any lookup |
| `CompleteSignUp` | `signUp`, `email` | `token`, `password`, `name?`, client | session | `linkInvalid` |
| `AcceptInvitation` | `email.invitations`, `administration` | `token`, `password`, `name?`, client | session | `linkInvalid` |
| `RequestPasswordReset` | `email` | `email`, `lang?` | `{ accepted: true }` | |
| `ResetPassword` | `email` | `token`, `password` | `{ reset }` | `linkInvalid` |
| `ChangePassword` | none | `subject`, `sessionId`, `currentPassword`, `newPassword` | `{ changed }`; ends the other sessions, or all of them when `sessionId` is null | `mismatch`, `throttled` |
| `RequestEmailChange` | `email` | `subject`, `email`, `currentPassword`, `lang?` | `{ accepted }` | `mismatch`, `throttled` |
| `ConfirmEmail` | `email` | `token` | `{ confirmed }` | `linkInvalid`, `emailTaken` |
| `SendInvitation` | `administration`, `email.invitations` | `email`, `name?`, `lang?`, `by` | the invitation; repeated, mails a new link at once | `ERR_IDENTITY_IDENTIFIER_EXISTS` |
| `ListInvitations` | the same | `search?`, `expired?`, `sort?`, `limit?`, `cursor?` | `{ invitations, total, next }`, newest first | |
| `RevokeInvitation` | the same | `id`, `by` | the invitation it ended | `ERR_ACCOUNTS_INVITATION_NOT_FOUND` |
| `CreateUser` | `administration` | `identifier`, `password`, `name?`, `by` | the user | `ERR_IDENTITY_IDENTIFIER_EXISTS` |
| `UpdateUser` | `administration` | `subject`, `identifier?`, `name?`, `disabled?`, `by` | the user | `ERR_ACCOUNTS_PERMISSION_NOT_HELD`, `ERR_ACCOUNTS_SELF_LOCKOUT` |
| `SetUserPassword` | `administration` | `subject`, `password`, `by` | the user; ends all their sessions | `ERR_ACCOUNTS_PERMISSION_NOT_HELD` |
| `DeleteUser` | `administration` | `subject`, `by` | `{ deleted }`; takes their stored roles away first | `ERR_ACCOUNTS_PERMISSION_NOT_HELD`, `ERR_ACCOUNTS_SELF_LOCKOUT` |
| `EndUserSessions` | `administration` | `subject`, `by` | `{ ended }` | `ERR_ACCOUNTS_PERMISSION_NOT_HELD` |
| `CreateFirstAdministrator` | `administration.setup` | `identifier`, `password`, `name?`, `token?` | `{ created }` | `roleHeld`, `tokenMismatch`, `identifierTaken` |
| `GetSetupStatus` | `administration.setup` | none | `{ open }`; advice for a screen, needing no token | |
| `GetPasswordPolicy` | none | none | `{ minLength, requiredCharacters }`; for a form, revealing no secret | |

### Routes

A route exists only where the operation it runs has its blocks. A refusal is a 400 problem with the reason in `data.reason` and its text in `detail`; `throttled` is 429. Invalid input is the ordinary 400 validation problem, its pointers beneath `/body`, so the form marks the field. *Public* routes list no verifier, so an expired session cookie never blocks signing in again. *Session* routes carry the session verifier themselves. `AccountApi` is therefore mounted with `authentication: { anonymous: allow }`.

**Codes** of the operations and of the modules they call are answered alike by all three APIs, each as a problem with its `code`, its `data` and the text below in `detail`:

| Status | Code | Text |
|---|---|---|
| 400 | `ERR_INPUT_INVALID` | the runtime's own, with its issues beneath `/body`; for a password lacking required characters, a sentence naming each |
| 400 | `ERR_PASSWORD_TOO_LONG` | This password is too long. Choose a shorter one. |
| 400 | `ERR_AUTHZ_PERMISSION_UNKNOWN` | A permission chosen here no longer exists. Reload the page and try again. |
| 400 | `ERR_IDENTITY_CURSOR_INVALID`, `ERR_AUTHZ_CURSOR_INVALID` | none |
| 403 | `ERR_ACCOUNTS_PERMISSION_NOT_HELD` | This person holds permissions you do not. |
| 403 | `ERR_ACCOUNTS_SELF_LOCKOUT` | You cannot disable or delete your own account. |
| 403 | `ERR_AUTHZ_PERMISSION_NOT_HELD` | This change grants or takes away permissions you do not hold. |
| 404 | `ERR_IDENTITY_USER_NOT_FOUND` | This person no longer exists. |
| 404 | `ERR_AUTHZ_ROLE_NOT_FOUND` | This role no longer exists. |
| 404 | `ERR_ACCOUNTS_INVITATION_NOT_FOUND` | This invitation is no longer open. Reload the page. |
| 409 | `ERR_IDENTITY_IDENTIFIER_EXISTS` | Somebody already signs in with this name or address. |
| 409 | `ERR_AUTHZ_ROLE_EXISTS` | A role with this name already exists. |
| 503 | `ERR_MAIL_REJECTED`, `ERR_MAIL_NOT_SENT`, `ERR_MAIL_UNAVAILABLE` | The invitation may not have been sent. Check the address and invite again. |
| 500 | a store that broke its contract (`…_STORE_INCONSISTENT`), `ERR_CRYPTO_UNSUPPORTED_HASH` | none |
| 503 | every other declared code: a store or lookup that cannot be reached, or writes that kept colliding | This is not possible right now. Try again later. |

A 409 carries no field pointer: `ui` marks fields only for a 400 and has no words for a taken name, so the text stands beneath the form. There is no catch-all entry, which would also swallow the server's own 401, 403 and 429; `telo check` refuses the module while a declared code has no entry. Each code is caught on the routes that can raise it. The texts belong to `accounts-ui` and `authz-ui`, whose catalogs translate them. Deleting a role that is still assigned is allowed, as today: its assignments stay and grant nothing.

**`budget`** bounds four routes per client address, sharing one count. Reserved before the operation runs, a unit comes back on any error:

| Route | The unit also comes back |
|---|---|
| `POST /sign-in` | when a session starts |
| `POST /setup` | when the administrator is created |
| `POST /sign-up`, `POST /password/reset-request` | never |

A spent budget is 429 with `data.reason: throttled` and `Retry-After`. Nothing else spends it: page loads never answer 429, and a mailed token cannot be guessed. So people signing in from one office spend nothing. Omitted, nothing is bounded per address; `passwords.budget` still bounds each identifier.

The client address is `request.ip`. Behind a proxy, `Http.Server.trustProxy` is the number of proxies in front; without it every visitor is the proxy, sharing one budget and shown with its address in the session list.

**`AccountsUi.AccountApi`**

| Route | Access | Runs |
|---|---|---|
| `GET /session` | session when present | `AccountsUi.CurrentSession`. The route's own `catches:` answers a dead cookie as none, 200, and clears it |
| `GET /continue` | public | redirects to `returnTo`; the full load after signing in or out |
| `POST /sign-in` | public | `SignIn` |
| `POST /sign-out` | session | ends the session and clears the cookie; its `catches:` answers a dead one 204 and clears it |
| `POST /sign-up` | public | `SignUp`, or `RequestSignUp` where `email` is wired |
| `POST /sign-up/complete`, `POST /invitation/accept` | public | `CompleteSignUp`, `AcceptInvitation` |
| `POST /password/reset-request`, `POST /password/reset` | public | `RequestPasswordReset`, `ResetPassword` |
| `POST /email/confirm` | public | `ConfirmEmail` |
| `GET /setup`, `POST /setup` | public | `GetSetupStatus`; `CreateFirstAdministrator`. Only where `setup.firstRun` is written; `POST` takes `token` exactly where `firstRun.token` is |
| `GET /profile`, `PATCH /profile` | session | the person's own user; `name` only |
| `GET /password/policy` | public | `GetPasswordPolicy` |
| `POST /email/change`, `POST /password/change` | session | `RequestEmailChange`, `ChangePassword` |
| `GET /sessions`, `DELETE /sessions/{id}`, `POST /sessions/end-others` | session | the person's own sessions |

**`AccountsUi.UserAdminApi`**

| Route | Permission | Runs |
|---|---|---|
| `GET /-/effective-permissions` | any caller | `Authz.GetEffectivePermissions` for the caller: `{ permissions }`, `[]` for somebody nobody authenticated |
| `GET /`, `GET /{subject}` | `users.read` | `Identity.ListUsers`; one user. Each is `Identity.User` with `disabled`, derived from `disabledAt` and what the list filters on |
| `POST /` | `users.manage` | `CreateUser` |
| `GET /invitations` | `users.read` | `ListInvitations` |
| `POST /invitations`, `DELETE /invitations/{id}` | `users.manage` | `SendInvitation`, `RevokeInvitation` |
| `PATCH /{subject}`, `DELETE /{subject}` | `users.manage` | `UpdateUser`, where only `name` may be null; `DeleteUser` |
| `PUT /{subject}/password`, `DELETE /{subject}/sessions` | `users.manage` | `SetUserPassword`, `EndUserSessions` |
| `GET /-/password-policy` | `users.manage` | `GetPasswordPolicy` |

**`AuthzUi.Api`**

| Route | Permission | Runs |
|---|---|---|
| `GET /-/effective-permissions` | any caller | `Authz.GetEffectivePermissions` for the caller: `{ permissions }`, `[]` for somebody nobody authenticated |
| `GET /`, `GET /{role}`, `GET /-/permissions` | `roles.read` | every role of the policy, stored and declared, in one page with its exact `total`; one role; the declared permissions, `{ choices, next: null }` of `{ name, description }` |
| `POST /`, `PATCH /{role}`, `DELETE /{role}` | `roles.manage` | `Authz.CreateRole`, `UpdateRole`, `DeleteRole` |
| `GET /-/assignments` | `roles.read` | `Authz.ListAssignments`; a `subject` without `issuer` is this application's own caller |
| `GET /-/assignable` | `roles.assign` | `Authz.ListAssignableRoles`, narrowed by `search` over name and description: `{ choices, next: null }`, for the role picker |
| `POST /-/assignments`, `DELETE /-/assignments` | `roles.assign` | `Authz.Assign`, `Authz.Unassign` |

Roles are read lookup by lookup, in the policy's order: the first holding a name wins, so a shadowed role is listed once. `editable` is true for a role of the API's own `roles` store. Without `roles`, `AuthzUi.Api` has no role-writing route and nothing is editable. A permission the policy does not declare is refused by the existing `VALUE_UNKNOWN`. Both administration APIs deny a caller nobody authenticated on every route but `GET /-/effective-permissions`, which answers them an empty list, so one mounted without a verifier answers no data.

### The screens

| Router | Pages |
|---|---|
| `AccountsUi.SignInPages` | `/` sign in; `/sign-up`, `/sign-up/{token}`; `/forgot-password`, `/reset-password/{token}`; `/invitation/{token}`; `/confirm-email/{token}`; `/setup` |
| `AccountsUi.AccountPages` | `/` name, address and "Sign out"; `/password`; `/sessions` with "Sign out" on each and "Sign out everywhere else" |
| `AccountsUi.UserManager` | `/` the user list with search, a disabled filter, sorting and paging; `/-/new` create with a password; `/{subject}` one user with name, identifier, disable, delete, set password (saying it signs them out everywhere), end sessions and, with `roles: { api, basePath }`, their roles |
| `AccountsUi.InvitationManager` | `/` the pending invitations with search, an expired filter, sorting and paging, each with "Send again" and "Revoke"; `/-/new` invite somebody |
| `AuthzUi.RoleManager` | `/` the roles; `/-/new`; `/{role}` its permissions chosen from the declared ones, edit and delete; declared roles are read-only |

`InvitationManager` is refused over a realm without `email.invitations`, by `telo check` or at start.

Mailed links are the `{token}` paths beneath `linkBaseUrl`. "Remember me" is offered where the sessions declare `persistent`. An account that begins with a sign-up or an invitation starts an ordinary session. The pages of `SignInPages` link to each other: sign in to forgot password and sign-up, each of those and a finished reset, confirmation or setup back to sign in, and a dead link to the page that mails another. A dead invitation says to ask whoever sent it. Nothing links to `/setup`; the docs give its address. **The screens themselves never link**, since they cannot know where the others stand: an application placing one writes its own `Ui.Link` beside it.

The screens below also stand on pages of the application's own, with `api` and `basePath`; the pages mailed links open come from `SignInPages`, mounted at `linkBaseUrl`. A screen for one person or role takes its key as a required field, a fixed value or an expression such as `role: !cel "params.role"`, judged against the page placing it: a variable that page lacks is the existing `CEL_UNKNOWN_FIELD`. It reads the page's variables only, never a surrounding `row` or `data`: each screen puts the key in the address of its own query, which admits nothing else. `SubjectRoles` takes an optional `issuer`, for callers of another issuer; omitted, it is this application's own, as on `Authz.DeclaredAssignments`. `UserList`, `InvitationList` and `RoleList` take `create`; `UserList` and `RoleList` also `press`, as `CrawlUi.SiteList` does.

| Screen | Blocks |
|---|---|
| `SignInForm`, `ChangePasswordForm`, `SessionList` | none |
| `Profile` | none; name, address and "Sign out", changing the address with `email`, which asks for the current password. The form says the new address replaces the current name as what the person signs in with |
| `SignUpForm` | `signUp` |
| `ForgotPasswordForm` | `email` |
| `SetupForm` | `administration.setup.firstRun` |
| `UserList`, `UserCreate`, `UserDetail` | `administration` |
| `InvitationList`, `InvitationCreate` | `administration`, `email.invitations` |

**A screen draws only what the person may do.** Every administration screen reads `GET /-/effective-permissions` of its own API and leaves out each part whose route asks for a permission the caller lacks: a list without "Add user" or its row actions, a record as plain values instead of a form. It sends no request that would be refused for that reason. A screen whose reading the caller lacks says "You do not have access to this."; `SubjectRoles`, a part of somebody's page, draws nothing. This is courtesy, not protection: the routes refuse whatever is drawn, and what depends on the person or role at hand, such as an administrator holding more than the caller, is still refused when it is tried. A permission lost while a page is open shows when it is next opened. Pages themselves are served to everybody. An application links to a router by reference, and reads `GET /session` where a link should show only to some people, as the example does.

**A form setting a password says the policy first.** It reads it from its own API and draws one sentence for each rule above its fields, administrators' forms included, so the words and the realm cannot disagree.

**A role's permissions are chips.** The form shows the chosen ones by name, each removable, and lists the declared ones with their descriptions beneath, narrowed by typing through `search` on `GET /-/permissions`.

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
| `emailChangeText` | Open this link to make this address your sign-in name: {$link} — If you did not ask for this, ignore this mail. |
| `emailChangedSubject` | Your address for {$host} was changed |
| `emailChangedText` | Your account at {$host} now signs in with another address, and no longer with this one. If you did not change it, somebody else may have your account: contact the people who run {$host}. |

`host` is the host of `linkBaseUrl`. The language is the operation's `lang`; null is the application's own. The screens and the refusals of `accounts-ui` and `authz-ui` are plain texts, reworded or translated by a `Telo.TextTranslations`. All three modules ship the 14 languages `ui` ships.

`email.composer` takes any operation with `Accounts.MailRequest` in and a `Mail.Message` out, where a mail needs HTML or branding; the realm sends what it answers. `purpose` is one of `signUp`, `accountExists`, `invitation`, `passwordReset`, `emailChange`, `emailChanged`. `name` and `expiresAt` may be null. `accountExists` goes to somebody signing up with an address that already has an account, since the page cannot tell them. `emailChanged` goes to the previous address once the change is confirmed, if that address was proven, in the language the change was asked for in. Its `link`, like that of `accountExists`, is the sign-in page, so a composer words both itself.

A mailed link may be asked for again after a minute, an invitation at once. Where a mail goes out after the answer and fails, the failure is logged at `error`, and the page says to ask again if nothing arrives within a minute.

### Rules every flow keeps

- **Inviting creates no user.** Only accepting does.
- **Losing access is immediate.** Disabling or deleting a user, `ResetPassword` and `SetUserPassword` end all of the user's sessions after the change is stored, and `ChangePassword` the others; repeating a half-finished call finishes it. A sign-in racing a disable reads the user again after starting its session, and ends it if the user is disabled.
- **A new address needs the current password.** A live session alone never changes what somebody signs in with. Confirming ends no session, and the previous address is told when it was proven.
- **No escalation.** Nobody changes the credentials, identifier or state of a user holding a permission they lack, under `administration.policy`, on every transport.
- **Taking a role away is bounded by what it grants, not by what it names.** Only permissions the policy declares count, as they do for `Authz.Assign`, so a role still naming a retired permission can be edited, unassigned and deleted. `Unassign` judges the role as the policy resolves it, `UpdateRole` and `DeleteRole` the store's own row. A role no lookup holds grants nothing, so its leftover assignments can always be removed. The role routes answer only declared permissions, so saving a role in the screen drops a retired one.
- **Nobody disables or deletes themselves.** Taking one's own administrator role away is allowed: once no store holds it, setup is open again, by the screen or at the next start, and continues with the same user.
- **A deleted user leaves no stored role.** `DeleteUser` takes the user's assignments out of every assignment store of the policy before it deletes the user, so an interrupted call leaves somebody still listed who can be deleted again, and no leftover holder keeps setup closed.
- **Accounts are not revealed.** Forgot password and sign-up by email answer alike whether or not the account exists, and mail goes out after the answer. An invitation waits for its mail, because its sender must see a failure.
- **Opening a link consumes nothing**, so a mail scanner cannot use it up. Submitting its page does.
- **Every administrative and credential change writes one `accounts.change` record** at `info`, with the attributes listed under [Surface](#surface), never an address, password or token. An invitation that is sent or revoked is named by its id in `accounts.invitation`.

### The first administrator

Both ways create an ordinary stored user through `Accounts.CreateFirstAdministrator`, which does nothing once a stored assignment of `setup.role` exists:

- **Declared:** a boot step in `targets:` calls it with an identifier and a password from `secrets:`. Changing the secret later does not change the password. It opens no screen: when the identifier is somebody else's, or nobody holds the role any more, no visitor can claim it.
- **First-run screen:** written as `setup.firstRun`. With nothing in it, whoever opens the application first becomes the administrator. Its `token`, at least 16 characters, comes from `secrets:`, and the screen then asks for it; an application other people can reach writes it. Leaving it set afterwards does nothing. With it written, every caller passes `token`, a boot step included, so a route of the application's own cannot leave setup open by forgetting it. A token given where none is asked is invalid input.

`setup.role` is a role the manifest declares; a role kept only in a store is refused, since nobody could have created it before the first administrator. Every assignment store of `administration.policy` is asked for a holder, of any issuer. `Authz.DeclaredAssignments` neither closes setup nor blocks it. The user is created, then the assignment is written to the first of those stores, recorded as granted by that user.

When the identifier already has a user, the call continues with them, writing only the assignment, if they are not disabled and the given password is theirs. This finishes a call a crash interrupted. Otherwise it grants nothing, logs `accounts.setup.identifier_taken` at `warn` and answers `identifierTaken`, so the application still starts: with open sign-up, that user may be a stranger who registered `admin`.

Calls at the same moment take turns through the realm's `store`, so one administrator is made whatever identifiers they give.

The password policy is judged only while nobody holds the role: a password it refuses stops the first start, and tightening it later stops none.

### Search

`search` is a "contains" over identifier and name, and over address and name for invitations, that ignores case in every alphabet: two texts match when they read the same in capital letters, with `İ` counting as `I`. Accents count. The operations hand the store a folded text beside the identifier and beside the name, and fold the search the same way, so a store compares plain text. Users stored before this have no folded identifier; the SQL store fills those rows on the first search. The normal form of an identifier, which decides who somebody is, does not change. `sort` is `{ by, direction }`, `by` one of `identifier`, `name`, `createdAt`; users without a name come last. A cursor belongs to the search and sort it was issued for; on another it is `ERR_IDENTITY_CURSOR_INVALID`. `UserAdminApi` translates the collection contract that `Ui.Listing` speaks into these inputs.

A store answers its contract generation from `abi()`. An older store has every method and would ignore `search`, return everyone and look correct, so it is refused.

### Password fields

`format: password` on a model property draws it masked wherever the model is entered. `autocomplete` on `Ui.InputField` takes one HTML autofill token (`username`, `current-password`, `new-password`, `one-time-code`, `email`, `name` and the rest of the standard list). Omitted, autofill stays off as today; a form holding one such field no longer turns it off for itself.

The masked box is a new control, `PasswordInput`, of the current controls generation. A control set that does not implement it gets the built-in, so no published theme can draw a password in clear. The renderer draws an eye over the end of the box, named "Show password", as most sign-in forms do. Its glyph is no name of the controls contract, which published icon sets would not know. A `TextInput` of an older set may ignore `autocomplete`, which keeps autofill off.

### Documentation and release

- `docs/` pages, a README and a hub description for each new module. `accounts` documents the link paths beneath `linkBaseUrl`, for an application serving its own pages.
- `identity`'s first-administrator, ending-sessions, store-contract and operations pages, and its invitation-store contract page (new); `authz`'s roles, assignments and lookup-contract pages; `one-time`'s README names its code export; `ui`'s form and field-kind pages; `ui-react`'s controls contract, styling, theme and application pages; `modules/CLAUDE.md`, only where it becomes false: taking a role away is bounded too, `ListAssignableRoles` joins the operations of `authz`, and a user store answers its generation, as does an `Identity.InvitationStore`.
- The hub guide for screens teaches a hand-written sign-in gate, and an agent told to add sign-in copies it. That example gives way to one short passage naming the ready routers, `format: password` with `autocomplete`, and the condition that shows a node to somebody signed in. The guide has 5 bytes left of its 32,768, so the passage is no longer than what it replaces. The hub ships it once the modules are published.
- The authoring primer, only where it becomes false: the role operations are nine, and `Unassign` and `DeleteRole` take `policy` and `by`. Its sign-in gate sentence names the ready screens instead.
- Benefits ledger: sign-in screens, user and invitation management, role management.
- `accounts` documents how somebody who gave their own administrator role away gets it back, that assignments declared in the manifest and those of a user removed by a bare `Identity.DeleteUser` stay, and that an `identifier` written through `Identity.UpdateUser` skips the mailed proof.
- Each static rule and its `ERR_` twin are pinned in their module's `tests/`. Fragments for every unit; the breaking `Unassign`, `DeleteRole`, `UpdateRole` and store-contract changes state what to write instead. Floors are measured with `telo release floor`.
- Three tests come first, because the design rests on them: a ready router declared in a library over an `api` input draws the pages of the importer's realm, with `setup.firstRun.token` read from a secret; that library also checks clean on its own; `ACCOUNTS_SETUP_ROLE_UNKNOWN` refuses a typo while a role store is listed.

## Decisions

- **An invitation is a record of its own, not a user without a password.** Otherwise somebody who never answered is counted, listed and found as a user.
- **Invitations have a store, not the realm's key/value `store`.** That contract cannot list, count or search, and a listing on it would make Redis walk or double-index every key.
- **The invitation store lives in `identity`, apart from the user store.** Third-party user stores owe nothing new, and no author imports another module.
- **An invitation belongs to a realm, not to a store.** Two realms on one table would otherwise replace each other's invitations, and each one's administrators would read and revoke the other's. A rule of one store per realm cannot see two applications on one table.
- **An invitation carries no roles.** They would be judged at acceptance, when nobody is acting.
- **Provider sign-in is a plan of its own** (`2026-12-31-provider-sign-in.md`), built on this one. An application with passwords only is complete without it, and it rests on the proof of an address kept here.
- **Flows live in `accounts`, not in `identity` or the API.** In `identity`, everyone importing only the password verifier would load mail and sessions. In the API, a second transport could not reuse them.
- **`authz-ui` is separate.** It names no user store, so an application whose callers come from another issuer uses its role screens and places `SubjectRoles` with that `issuer` on its own page for a person. It has no assignments page of its own: a paged one needs a count assignment stores do not answer.
- **A router in a library is fixed in the analyzer, not forbidden.** Requiring the routers beside the realm would remove a documented ability because of a defect, and every later template reading past an input would meet it again.
- **Optional blocks, not switches.** A boolean such as `allowInvitations` would unlock sibling keys. A kind per account source would let the admin API send invitations the sign-in API does not accept.
- **A new role and an existing one are two screens.** In one screen for both, a left-out `role` would silently show an empty form.
- **Changing an address is offered to somebody with a username too.** It is how such an account gains a mailed recovery; the screen and the mail say what it replaces.
- **Two account APIs, not one.** An application may serve administration on another host.
- **The address is the identifier, and its proof is a separate fact.** A username beside a separate email would need two unique fields, a second lookup in every store and a rule for collisions between them. Squatting is prevented by requiring the proof and by refusing `@` in a username at sign-up.
- **The API says what its caller may do, not the session.** `authz-ui` names no session and serves callers of other issuers, and a field for it on each screen would make every author repeat what the API knows. Permissions beside the rows would not reach somebody refused the rows.
- **What somebody may never do is hidden, not disabled.** A disabled button with a reason is for a state that changes, such as the device in use.
- **Screens carry no links to each other.** Links beneath `linkBaseUrl` could send somebody to another host, where they are not signed in, and do not exist without `email`; keys for them would repeat what a `Ui.Link` does.
- **A success gives the per-address unit back, a sign-up or a reset request does not.** Charging every sign-in would lock out an office each morning; returning every success would leave sign-ups and mails unbounded.
- **The declared administrator is a stored user, not an `Identity.DeclaredUsers` entry.** A user outside the store would be missing from the account page, change password and the user list.
- **`SignUp` is not refused beside `email`.** It cannot claim an address, and `admit` can turn usernames away; one operation for both would change its inputs and answer with the realm, so a library handed a realm could not be type-checked.
- **A missing setup token is invalid input, not a trusted call.** Trust by omission would make the most dangerous mistake a silent one, and a boot step ignores an answered reason.
- **The setup token is optional.** Most systems let the first visitor set up; an author writes the token where strangers can reach the application. It comes from a secret: printed to the log, each replica would print another one.
- **The first-run screen is a block of its own.** Opened by `setup` alone, it would give every application with a declared administrator a public claim page.
- **A mailed link is bound to the identifier it was sent for, not revoked on a change.** Revoking is a second write in another store, and a crash between the two leaves the link live.
- **`setup.role` is declared.** A typo would otherwise surface only at start, and a stored administrator role could be emptied from the role screen.
- **The masked box is a control of its own, not a value of `TextInput`.** A set ignoring that value would draw the password in clear, and refusing such sets would take a new generation every theme must be rebuilt for.
- **The renderer submits on Enter, not the control.** In the control it would break every published set or need a new generation.
- **Changing an address asks for the password, not for a recent sign-in.** An unlocked device is often a recent one.
- **The previous address is told on confirmation, not on request.** Before it nothing has changed, and every abandoned attempt would alarm somebody.
- **A password change mails no notice.** The owner's address still recovers the account.
- **`link` is never null.** Every composer would have to branch for one mail that needs no link.
- **Setup is open by who holds the role, not by a marker.** Losing the store holding a marker would reopen it. This holds without a token too.
- **The first grant is written by `accounts`, not through `Authz.Assign`.** Bounded by what the actor holds, `Assign` could never grant the first role; a standing system actor holding every permission would be one more principal to guard.
- **Taking a role away is bounded like granting it.** Otherwise a support role removes the owner's role, no longer lacks anything the owner holds, and resets the owner's password.
- **The first assignment goes to the policy's own store, not to one named in `setup`.** A store the policy never reads would leave an administrator with no permissions and setup closed.
- **Identity is lower-cased, search is folded.** An identifier holding `@` is a mail address, and `faß.de` and `fass.de` are different domains, so one fold for both could send a reset link to somebody else.
- **Named list inputs, not a filter grammar.** Every third-party store would otherwise implement a query language.
- **`total` is kept despite its count per page.** The collection contract every listing speaks requires it.
- **Every role is listed in one page.** The role store answers no count, and adding one would change the contract of every third-party store; roles are configuration people write, not data that grows.
- **Mails are keyed texts, screens plain ones.** A mail text matched by its wording would silently lose an author's rewording when the English changes; screens follow `dashboard-ui`.
- **A password the policy refuses is invalid input, not a reason of its own,** so it lands on the field. Its length is worded by `ui` already; missing characters are named in `detail`, because the shared issue vocabulary is closed and holds no prose.
- **The password policy is two keys, not rules an author writes.** Every author would otherwise word and translate the same rules in 14 languages, and a password would be read by expressions whose failures can quote it.
- **No maximum length.** No standard asks for one, and what the hasher cannot take is refused already.
- **The policy is read from the API, not built into the page.** An operator's variable decides it at start, and a client that is no screen of ours needs it too.
- **A composer is any operation, not an abstract of its own.** The slot is already typed by its input and output.
- **Masking comes from the model, autofill from the field.** A masked control chosen per field would show the same password in another form. A current and a new password have the same shape, so the model cannot tell them apart.
- **Chips are drawn by the renderer over the existing `Combobox` control.** Drawn inside `MultiSelect`, every published control set would keep the one-line trigger or need a new generation.
- **No component library is added for it.** Radix has no such component. Base UI's cannot have its highlight set from outside and brings its own layers, which a drawer of either control set would conflict with.
- **The filter bar's multi-select stays one line.** Its chosen values already show as chips under the bar, and a growing box would move the results.
- **Permissions are chips, not a checklist.** At thirty, a checklist hides what is held among what is not.

## Verify

- Every wired flow works in a browser against `examples/user-accounts`: password sign-in, sign-up, invitation, reset, address change, setup, and each administration action.
- Removing `email` removes the forgot-password link and its routes, and every invitation route and page; an `InvitationManager` left behind is refused. The same holds for each other block.
- After a revoke, and after sending again, the first link is `linkInvalid`; reset and address-change links sent before a change of identifier are `linkInvalid`, and so is every link of a disabled user.
- An invited person is in no list of users until they accept, and in no list of invitations afterwards. Of two accepts at once, or an accept and a revoke, one wins. A crash between the two writes is finished by the same link and password. An expired invitation is listed as such, can be sent again, and is gone after 30 days.
- Two realms sharing one invitation store, one table through two stores, and `users` each invite the same address: each lists its own invitation, neither can revoke the other's, and the first link still works after the second is sent. Once one is accepted, the other's link creates nobody: it is `linkInvalid`, or with the account's own password a sign-in. Two realms of one name on one invitation store are `ACCOUNTS_REALM_NAME_DUPLICATE` at check, and its twin at start where a library is handed the store.
- With an expired cookie, `GET /session` answers nobody, `POST /sign-out` answers 204, and both clear it.
- `TemporaryStaff` checks clean with the rule reported as `RESOURCE_RULE_SKIPPED`, and stops at start when its realm has no `email.invitations`.
- With `issuer` set, `SubjectRoles` assigns and removes only for that issuer's subject.
- A control set built for the current generation before this change still loads and shows a masked password; "Show password" switches it; `ui-react-radix` passes `CheckTheme`.
- In both themes, a role form with thirty permissions shows the chosen ones as wrapping chips, finds one by a word of its description, scrolls its list by wheel inside the drawer, and Escape closes the list, not the drawer. Typing there and pressing Enter adds only a permission whose name or description contains the text, also over a route that ignores `search`, never removes one and never submits. No chip and no select trigger shows a description.
- A control set built before this change draws a list field with chips, and its selects show labels without descriptions.
- A new password breaking the policy is a 400 at its field on each operation taking one, with one issue for each broken rule, and the same link then works with a better one.
- With `PASSWORD_MIN_LENGTH=12` and `PASSWORD_REQUIRED_CHARACTERS='["letter","digit"]'`, every form of `examples/user-accounts` setting a password says both rules before typing, `GET /password/policy` answers them, and a password without a digit is refused naming it. A computed `minLength` outside 8 to 64 stops the start.
- With a bcrypt hasher and no pepper, a new password over 72 bytes is a 400 with `ERR_PASSWORD_TOO_LONG`; a token never issued is `linkInvalid` without a hash being made.
- Inviting a registered address and creating a role twice are each a 409 whose text shows beneath the form; a user deleted in another tab is a 404; with a store down each API answers 503.
- A stored role grants `notes.write` and `notes.old`, and `notes.old` leaves the policy: an administrator holding `notes.write` can save, unassign and delete it, and an actor lacking it is refused with `data.permissions` of `[notes.write]`. An assignment of a deleted role can be removed.
- `SignUp` over a realm with `email` creates a username account, and answers `notAdmitted` with `admit: email != null`; `POST /sign-up` there still mails a link.
- With `firstRun: {}`, `GET /setup` answers open, `POST /setup` without a token creates the administrator and the next answers `roleHeld`; a body holding `token` is a 400; the form shows no token field.
- With `setup: { role }` alone there is no `/setup` route and no page, also after a boot step answered `identifierTaken`.
- A token chosen by `!if` shows the field and is required exactly where the secret is set. A nullable secret written as `token` without `!if` is refused at check and at start.
- `examples/user-accounts` starts with no settings and is set up without a token. With a public address and a mail server but no `SETUP_TOKEN` it stops with `ERR_SETUP_TOKEN_REQUIRED`.
- With `setup.firstRun.token`, a boot step passing none stops the start with `ERR_INPUT_INVALID` at `/token` and writes no user.
- `RoleDetail` with `role: !cel "params.role"` on `/roles/{name}`, and `UserDetail` with `subject: !cel "params.subject"` on `/people/{user}`, are `CEL_UNKNOWN_FIELD` at that field; with the key left out they are `SCHEMA_VIOLATION`; `role: !cel "params.name"` is clean; `RoleCreate` is clean on a page with no variable.
- `RoleCreate` over an API without `roles` is refused at check, and at start in a library handed one. Creating a role a declared role already names is a 409 and stores nothing. A role with a 128-character name can be created, opened, changed and deleted.
- After `DeleteUser`, no store lists the subject. Of two administrators, one deleted and the other giving the role away, `GET /setup` answers open, and setup with the second one's identifier and password makes the same subject administrator again.
- `ChangePassword` with a null `sessionId` ends every session; with `''` it is `ERR_INPUT_INVALID` and the old password still works.
- A user `ada` confirming an address signs in with the address and no longer with `ada`, and the form named `ada` beforehand.
- `data.user.identifer`, misspelled over `AccountsUi.CurrentSession`, is refused at check.
- `/email/change` with a wrong current password is a 400 `mismatch`, and with the budget spent a 429; neither mails anything. Without `currentPassword` it is a 400 at `/body/currentPassword`. With the right one, a taken and a free address answer alike.
- An address-change link asked for before `ChangePassword`, `ResetPassword` or `SetUserPassword` is `linkInvalid` after it.
- Confirming mails the previous address once when it was proven, naming no new address; a username or an unproven address is mailed nothing. Every session stays. With the transport failing, the change stands and one `error` record names `emailChanged`.
- Two `CreateFirstAdministrator` calls started together with different identifiers leave one user and one assignment; the other answers `roleHeld`. When the first one fails, the second succeeds.
- After `SetUserPassword`, a request with the user's old cookie is refused.
- `tests/e2e/mcp-guides.yaml` still passes: the guide stays within its limit.
- An administrator secret breaking the policy stops the first start; tightening the policy later stops none.
- Emptying a name clears it; accepting an invitation without one uses the administrator's.
- The disabled filter finds only disabled users, and only enabled ones. A `RoleManager` over thirty roles, one shadowed, lists 29.
- An application listing one shipped language of the three modules, of `ui` and of `http-server` has no `MESSAGE_TRANSLATION_MISSING` for it.
- Forty successful sign-ins from one address under a budget of 30 all succeed; after thirty wrong ones the next is 429 with `Retry-After`.
- An invitation whose mail fails is a visible error and stays listed, and sending it again mails a working link.
- An address given at sign-up whose link is never used leaves no user; a username holding `@` is refused.
- Ticking "Remember me" keeps somebody signed in across a browser restart, and leaving it does not.
- A disabled user's next request is refused, including one whose sign-in raced the disable.
- A support role with `users.manage`, `roles.manage` and `roles.assign` cannot reset, disable or delete an owner, unassign or delete the owner's role, or empty it.
- With the declared way, two replicas booting at once leave one administrator, and a second boot changes nothing. Setup is closed once a stored assignment of the role exists, in any listed store, and stays open beside a declared one. A crash between the user and the assignment, then a restart, leaves one administrator. `role: admin` beside a listed role store is refused at check and at creation. A taken identifier with another password starts normally, warns and grants nothing. A policy with no assignment store is refused at check and at creation.
- `GET /-/effective-permissions` of both administration APIs answers every permission the caller holds, `[]` for a signed-in person without a role and for somebody nobody authenticated, and 401 behind a verifier without a credential.
- Somebody with `users.read` and `users.manage` opens a person's page and sees no roles and no error; with `users.read` only, no button on the user and invitation screens; with `roles.read` only, roles without "Add role", "Remove", "New role" or "Delete role"; with `roles.assign` only, the form giving a role and no list. None of them causes a refused request by opening a screen.
- `UserAdminApi` mounted without a verifier answers no user data; a policy missing one of its permissions is `VALUE_UNKNOWN` at `telo check` and at load.
- `SendInvitation` over a realm without `email.invitations` is `ACCOUNTS_CAPABILITY_MISSING` at check and its twin at creation; the same pair for a screen on its own.
- Forgot password and sign-up by email give the same status and body for a known and an unknown address, and neither waits for the mail.
- One contract suite runs over memory, SQLite and Postgres for users, and one for invitations; the first finds `Łukasz` by `łuk`, `ΟΔΟΣ` by `οδοσ`, `Straße` by `strasse` and `İbrahim` by `ibrahim` on each, as a name and as an identifier; `straße` and `strasse` stay two users. A table written before this finds its users on the first search.
- A declared role granting nothing is listed with its description; a stored role shadowed by a declared one is listed once.
- Each operation that changes something writes exactly one `accounts.change`.
- A user store with no generation is refused; a cursor from one search is refused on another.
- Pressing Enter in the password box signs in, sends one request, and sends nothing while a form is invalid, a submission is pending or an input method is composing; in an `autosave` form it only saves.
- A password manager offers to fill the sign-in form and to save a new password; a password is in no address, state store, log or trace.
- No `accounts` operation names `http-server` or `ui`, and `authz-ui` names no user store.

## Examples

### Everything wired

Password sign-in; invitations; sign-up limited to one domain; branded mail; the first-run screen; user and role management.

```yaml
kind: Telo.Application
metadata: { name: Notes, version: 1.0.0 }
lang: en
imports:
  Accounts: oci://ghcr.io/telorun/accounts@<version>
  AccountsUi: oci://ghcr.io/telorun/accounts-ui@<version>
  AuthzUi: oci://ghcr.io/telorun/authz-ui@<version>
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
  smtpHost: { env: SMTP_HOST, type: string }
  dbFile: { env: DB_FILE, type: string, x-telo-type: { name: Telo.HostPath, entry: file }, default: notes.db }
secrets:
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
kind: Users.InvitationTable
metadata: { name: invitationTable }
table: invitations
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
tables: [!ref userTable, !ref invitationTable, !ref assignmentTable, !ref roleTable]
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
email:
  transport:
    kind: Mail.Smtp
    host: !cel "variables.smtpHost"
    port: 587
    from: accounts@acme.example
  linkBaseUrl: !cel "trimSuffix(string(needs.site.url), '/') + '/sign-in'"
  invitations:
    store: { kind: Users.InvitationStore, connection: !ref db, schema: !ref schema, table: !ref invitationTable }
    expiresIn: 7d
  linkExpiresIn: 30m
  composer:
    kind: Telo.Value
    inputType: !ref Accounts.MailRequest
    outputType: !ref Mail.Message
    value: !cel >-
      {'to': inputs.to,
       'subject': inputs.purpose == 'invitation' ? 'You are invited to Notes' : inputs.purpose == 'emailChanged' ? 'Your address was changed' : 'Your Notes account',
       'text': inputs.purpose == 'emailChanged' ? 'Your Notes account now signs in with another address. If you did not change it, contact us.' : 'Open this link to continue: ' + inputs.link}
signUp: { admit: !cel "email != null && email.endsWith('@acme.example')" }
administration:
  policy: !ref policy
  setup: { role: administrator, firstRun: { token: !cel "secrets.setupToken" } }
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
kind: AccountsUi.InvitationManager
metadata: { name: invitationManager }
api: !ref userApi
basePath: /api/users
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
          model: !ref AccountsUi.CurrentSession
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
            text: Invitations
            to: { kind: Ui.Navigate, href: { path: !ref invitationManager } }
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
    - { path: /admin/invitations, router: !ref invitationManager }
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

The operator sets the token once:

```console
$ export SMTP_HOST=smtp.acme.example SETUP_TOKEN=5f0c9a7be1d24c38
$ telo run .
```

A boot step calling `CreateFirstAdministrator` on this realm passes the same `token`:

```yaml
- name: firstAdministrator
  invoke: { kind: Accounts.CreateFirstAdministrator, realm: !ref realm }
  inputs: { identifier: ada@acme.example, password: !cel "secrets.adminPassword", token: !cel "secrets.setupToken" }
```

Without `token` the start stops:

```console
$ telo run .
error ERR_INPUT_INVALID: Accounts.CreateFirstAdministrator: /token is required, because the realm 'realm' has `administration.setup.firstRun.token`.
```

An application placing the screen on a page of its own writes this page into its router:

```yaml
kind: Ui.Page
metadata: { name: setupPage }
path: /first-run
title: First administrator
children: [{ kind: AccountsUi.SetupForm, api: !ref accountApi, basePath: /api/account }]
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
  invoke: { kind: Accounts.SendInvitation, realm: !ref realm }
  inputs: { email: bob@acme.example, by: { issuer: null, subject: ada } }
```

```console
$ telo check .
error RESOURCE_RULE_VIOLATED (ACCOUNTS_CAPABILITY_MISSING): Accounts.SendInvitation needs `email.invitations` on the realm 'realm', which has none. Write the block, or create the user with Accounts.CreateUser.
```

So is a first administrator whose role nobody declared, with `role: admin` in `setup`:

```console
$ telo check .
error RESOURCE_RULE_VIOLATED (ACCOUNTS_SETUP_ROLE_UNKNOWN): `administration.setup.role` names 'admin', which the manifest does not declare. Declared: administrator
```

Where the policy's `roles` declare no role at all, only a store:

```console
$ telo check .
error RESOURCE_RULE_VIOLATED (ACCOUNTS_SETUP_ROLE_UNKNOWN): `administration.setup.role` names 'admin', which the manifest does not declare. The policy's `roles` declare no role: add an Authz.DeclaredRoles with 'admin'. A role kept in a store does not count.
```

And one whose policy lists only `Authz.DeclaredAssignments`:

```console
$ telo check .
error RESOURCE_RULE_VIOLATED (ACCOUNTS_SETUP_STORE_MISSING): `administration.setup` needs an assignment store in the `assignments` of its policy, to write the first assignment to.
```

When `ada` is already somebody else's name, the application starts and says so:

```console
$ telo run .
WARN accounts.setup.identifier_taken: 'administrator' was granted to nobody: the identifier given to CreateFirstAdministrator already belongs to a user. Give another one. accounts.realm=workshop
```

### The screens laid out by the application

People are invited by address. The invitation is reworded, and the ready screens and the mails are also in Polish. The front page, the account page and the administration are laid out by the application; `SignInPages` serves the addresses mails link to.

```yaml
kind: Telo.Application
metadata: { name: Desk, version: 1.0.0 }
lang: en
translations:
  catalogs: [!ref wording, !ref Accounts.polishTranslations, !ref AccountsUi.polishTranslations, !ref AuthzUi.polishTranslations, !ref Ui.polishTranslations, !ref Http.polishTranslations]
imports:
  Accounts: oci://ghcr.io/telorun/accounts@<version>
  AccountsUi: oci://ghcr.io/telorun/accounts-ui@<version>
  AuthzUi: oci://ghcr.io/telorun/authz-ui@<version>
  Crypto: oci://ghcr.io/telorun/crypto@<version>
  RateLimit: oci://ghcr.io/telorun/rate-limit@<version>
  CacheMemory: oci://ghcr.io/telorun/cache-memory@<version>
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
  firstAdministrator: { env: FIRST_ADMINISTRATOR, type: string, format: email }
  smtpHost: { env: SMTP_HOST, type: string }
  dbFile: { env: DB_FILE, type: string, x-telo-type: { name: Telo.HostPath, entry: file }, default: desk.db }
secrets:
  adminPassword: { env: ADMIN_PASSWORD, type: string, minLength: 15 }
ports: { http: { env: PORT, protocol: http, default: 8080 } }
needs: { site: { kind: Telo.PublicUrl, parameters: { port: http, primary: true } } }
targets:
  - !ref schema
  - name: firstAdministrator
    invoke: { kind: Accounts.CreateFirstAdministrator, realm: !ref realm }
    inputs: { identifier: !cel "variables.firstAdministrator", password: !cel "secrets.adminPassword" }
  - !ref server
---
kind: Accounts.Translations
metadata: { name: wording }
lang: en
messages:
  invitationSubject: Join us on Desk
  invitationText: "Choose a password to start: {$link}"
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.dbFile"
---
kind: Users.UserTable
metadata: { name: userTable }
table: users
---
kind: Users.InvitationTable
metadata: { name: invitationTable }
table: invitations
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
tables: [!ref userTable, !ref invitationTable, !ref assignmentTable, !ref roleTable]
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
passwords:
  hasher: { kind: Crypto.PasswordHash, algorithm: argon2id }
  budget: { kind: RateLimit.Budget, store: { kind: CacheMemory.Store }, limit: 10, window: 15m }
email:
  transport: { kind: Mail.Smtp, host: !cel "variables.smtpHost", port: 587, from: desk@acme.example }
  linkBaseUrl: !cel "trimSuffix(string(needs.site.url), '/') + '/welcome'"
  invitations: { store: { kind: Users.InvitationStore, connection: !ref db, schema: !ref schema, table: !ref invitationTable } }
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
  - { kind: AccountsUi.UserDetail, api: !ref userApi, basePath: /api/users, subject: !cel "params.subject" }
  - { kind: AuthzUi.SubjectRoles, api: !ref roleApi, basePath: /api/roles, subject: !cel "params.subject" }
---
kind: Ui.Page
metadata: { name: newUserPage }
path: /new-user
title: New person
children: [{ kind: AccountsUi.UserCreate, api: !ref userApi, basePath: /api/users }]
---
kind: Ui.Page
metadata: { name: invitePage }
path: /invite
title: Invite somebody
children: [{ kind: AccountsUi.InvitationCreate, api: !ref userApi, basePath: /api/users }]
---
kind: Ui.Page
metadata: { name: rolePage }
path: /roles/{role}
title: Role
children: [{ kind: AuthzUi.RoleDetail, api: !ref roleApi, basePath: /api/roles, role: !cel "params.role" }]
---
kind: Ui.Page
metadata: { name: newRolePage }
path: /new-role
title: New role
children: [{ kind: AuthzUi.RoleCreate, api: !ref roleApi, basePath: /api/roles }]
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
      children:
        - { kind: AccountsUi.SignInForm, api: !ref accountApi, basePath: /api/account }
        - { kind: Ui.Link, text: "Forgot your password?", to: { kind: Ui.Navigate, href: { path: !ref forgotPage } } }
    - kind: Ui.Page
      metadata: { name: forgotPage }
      path: /forgot
      title: "Forgot your password?"
      children: [{ kind: AccountsUi.ForgotPasswordForm, api: !ref accountApi, basePath: /api/account }]
    - kind: Ui.Page
      path: /account
      title: Your account
      children:
        - { kind: AccountsUi.Profile, api: !ref accountApi, basePath: /api/account }
        - { kind: AccountsUi.ChangePasswordForm, api: !ref accountApi, basePath: /api/account }
        - { kind: AccountsUi.SessionList, api: !ref accountApi, basePath: /api/account }
    - kind: Ui.Page
      path: /users
      title: People
      children:
        - kind: AccountsUi.UserList
          api: !ref userApi
          basePath: /api/users
          create: { label: Add, to: { kind: Ui.OpenPage, page: !ref newUserPage, surface: { kind: Ui.Drawer, side: end } } }
          press: { label: Open, to: { kind: Ui.Navigate, href: { path: !ref userPage, pathParams: { subject: !cel "row.subject" } } } }
    - kind: Ui.Page
      path: /invitations
      title: Invited
      children:
        - kind: AccountsUi.InvitationList
          api: !ref userApi
          basePath: /api/users
          create: { label: Invite, to: { kind: Ui.OpenPage, page: !ref invitePage, surface: { kind: Ui.Drawer, side: end } } }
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
    - !ref invitePage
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

Placing `{ kind: AccountsUi.ForgotPasswordForm, api: !ref accountApi, basePath: /api/account }` in the Workshop above, whose realm has no `email`, is refused:

```console
$ telo check .
error RESOURCE_RULE_VIOLATED (ACCOUNTS_UI_CAPABILITY_MISSING): AccountsUi.ForgotPasswordForm needs `email` on the realm of its `api`, which has none.
```

### Accounts from steps of your own

A library that manages temporary staff in whichever realm its importer hands it, with no HTTP and no screen:

```yaml
kind: Telo.Library
metadata: { name: TemporaryStaff, version: 1.0.0 }
imports: { Accounts: "oci://ghcr.io/telorun/accounts@<version>", Authz: "oci://ghcr.io/telorun/authz@<version>" }
resources:
  realm: { kind: Accounts.Realm, description: The accounts the staff are kept in. }
exports: { resources: [invite, addToKiosk, newPassword, signOut, endTerm, forget] }
---
kind: Telo.JsonSchema
metadata: { name: StaffMember }
schema:
  type: object
  required: [subject, by]
  properties: { subject: { type: string }, by: !ref Authz.Actor }
---
kind: Accounts.SendInvitation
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
kind: Telo.Sequence
metadata: { name: newPassword }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [subject, password, by]
    properties: { subject: { type: string }, password: { type: string, x-telo-sensitive: true }, by: !ref Authz.Actor }
steps:
  - name: changed
    invoke: { kind: Accounts.SetUserPassword, realm: !ref realm }
    inputs: { subject: !cel "inputs.subject", password: !cel "inputs.password", by: !cel "inputs.by" }
---
# For a lost phone: the password stays.
kind: Telo.Sequence
metadata: { name: signOut }
inputType: !ref StaffMember
steps:
  - name: ended
    invoke: { kind: Accounts.EndUserSessions, realm: !ref realm }
    inputs: { subject: !cel "inputs.subject", by: !cel "inputs.by" }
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

An actor ending their own term is refused with `ERR_ACCOUNTS_SELF_LOCKOUT`, and one naming a user who holds more than they do with `ERR_ACCOUNTS_PERMISSION_NOT_HELD`; neither writes anything. Handed a realm without `email.invitations`, the application stops at start:

```console
$ telo run .
error ERR_ACCOUNTS_CAPABILITY_MISSING: Accounts.SendInvitation 'invite' needs `email.invitations` on the realm 'realm', which has none.
```

Every change leaves one record:

```json
{ "time": "2027-01-04T09:12:00.000000000Z", "level": "INFO", "severity": 9, "msg": "Account changed", "event_name": "accounts.change", "attributes": { "accounts.realm": "desk", "accounts.operation": "updateUser", "accounts.subject": "usr_7hD2mQ9xLkE4rN1vB6sYtZ", "accounts.actor.issuer": null, "accounts.actor.subject": "usr_4kQ1zS0mYpT8bW2nX7cVdL" } }
```

### A mobile application

The sign-in, sign-up and credential flows behind routes of the application's own, answering a token instead of a cookie. An expected refusal is an answer, so a route picks a status by its `reason`, and its router maps the codes, as `telo check` asks of every router. The realm handed in has `email` with `invitations`, `signUp` and `administration`:

```yaml
kind: Telo.Library
metadata: { name: MobileAccounts, version: 1.0.0 }
imports:
  Accounts: oci://ghcr.io/telorun/accounts@<version>
  Http: oci://ghcr.io/telorun/http-server@<version>
  Session: oci://ghcr.io/telorun/session@<version>
resources:
  realm: { kind: Accounts.Realm, description: The accounts people sign in to. }
  sessions: { kind: Session.Sessions, description: The sessions of that realm. }
exports: { resources: [routes] }
---
kind: Http.Api
metadata: { name: routes }
catches:
  - when: !cel "error.code in ['ERR_INPUT_INVALID', 'ERR_PASSWORD_TOO_LONG']"
    status: 400
    content: { application/problem+json: {} }
  - when: !cel "error.code in ['ERR_IDENTITY_STORE_UNAVAILABLE', 'ERR_SESSION_STORE_UNAVAILABLE', 'ERR_SESSION_CONTENDED', 'ERR_ONE_TIME_STORE_UNAVAILABLE', 'ERR_ONE_TIME_CONTENDED']"
    status: 503
    content: { application/problem+json: {} }
  - when: !cel "error.code in ['ERR_IDENTITY_STORE_INCONSISTENT', 'ERR_SESSION_STORE_INCONSISTENT', 'ERR_CRYPTO_UNSUPPORTED_HASH']"
    status: 500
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
  - request:
      path: /sign-up
      method: POST
      schema:
        body: { type: object, required: [username, password], properties: { username: { type: string }, password: { type: string } } }
    handler: { kind: Accounts.SignUp, realm: !ref realm }
    inputs: { username: !cel "request.body.username", password: !cel "request.body.password", address: !cel "request.ip" }
    returns:
      - { status: 200, when: !cel "result.signedIn", content: { application/json: { body: { token: !cel "result.token" } } } }
      - { status: 400, content: { application/json: { body: { reason: !cel "result.?reason.orValue('')" } } } }
  - request:
      path: /sign-up/request
      method: POST
      schema:
        body: { type: object, required: [email], properties: { email: { type: string } } }
    handler: { kind: Accounts.RequestSignUp, realm: !ref realm }
    inputs: { email: !cel "request.body.email", lang: !cel "request.lang" }
    returns:
      - { status: 202, when: !cel "result.accepted" }
      - { status: 400, content: { application/json: { body: { reason: !cel "result.?reason.orValue('')" } } } }
  - request:
      path: /sign-up/complete
      method: POST
      schema:
        body: { type: object, required: [token, password], properties: { token: { type: string }, password: { type: string }, name: { type: string } } }
    handler: { kind: Accounts.CompleteSignUp, realm: !ref realm }
    inputs: { token: !cel "request.body.token", password: !cel "request.body.password", name: !cel "request.body.?name.orValue(null)", address: !cel "request.ip" }
    returns:
      - { status: 200, when: !cel "result.signedIn", content: { application/json: { body: { token: !cel "result.token" } } } }
      - { status: 400, content: { application/json: { body: { reason: !cel "result.?reason.orValue('')" } } } }
  - request:
      path: /invitation/accept
      method: POST
      schema:
        body: { type: object, required: [token, password], properties: { token: { type: string }, password: { type: string }, name: { type: string } } }
    handler: { kind: Accounts.AcceptInvitation, realm: !ref realm }
    inputs: { token: !cel "request.body.token", password: !cel "request.body.password", name: !cel "request.body.?name.orValue(null)", address: !cel "request.ip" }
    returns:
      - { status: 200, when: !cel "result.signedIn", content: { application/json: { body: { token: !cel "result.token" } } } }
      - { status: 400, content: { application/json: { body: { reason: !cel "result.?reason.orValue('')" } } } }
  - request:
      path: /password/reset
      method: POST
      schema:
        body: { type: object, required: [token, password], properties: { token: { type: string }, password: { type: string } } }
    handler: { kind: Accounts.ResetPassword, realm: !ref realm }
    inputs: { token: !cel "request.body.token", password: !cel "request.body.password" }
    returns:
      - { status: 204, when: !cel "result.reset" }
      - { status: 400, content: { application/json: { body: { reason: !cel "result.?reason.orValue('')" } } } }
  - request:
      path: /password/change
      method: POST
      schema:
        body: { type: object, required: [current, next], properties: { current: { type: string }, next: { type: string } } }
    authentication:
      verifiers:
        - verifier: !ref sessionVerifier
          from: !ref fromBearer
    handler: { kind: Accounts.ChangePassword, realm: !ref realm }
    inputs: { subject: !cel "request.principal == null ? '' : request.principal.subject", sessionId: !cel "request.principal == null ? null : request.principal.sessionId", currentPassword: !cel "request.body.current", newPassword: !cel "request.body.next" }
    returns:
      - { status: 204, when: !cel "result.changed" }
      - { status: 400, content: { application/json: { body: { reason: !cel "result.?reason.orValue('')" } } } }
  - request:
      path: /email/change
      method: POST
      schema:
        body: { type: object, required: [email, current], properties: { email: { type: string }, current: { type: string } } }
    authentication:
      verifiers:
        - verifier: !ref sessionVerifier
          from: !ref fromBearer
    handler: { kind: Accounts.RequestEmailChange, realm: !ref realm }
    inputs: { subject: !cel "request.principal == null ? '' : request.principal.subject", email: !cel "request.body.email", currentPassword: !cel "request.body.current", lang: !cel "request.lang" }
    returns:
      - { status: 202, when: !cel "result.accepted" }
      - { status: 400, content: { application/json: { body: { reason: !cel "result.?reason.orValue('')" } } } }
  - request:
      path: /email/confirm
      method: POST
      schema:
        body: { type: object, required: [token], properties: { token: { type: string } } }
    handler: { kind: Accounts.ConfirmEmail, realm: !ref realm }
    inputs: { token: !cel "request.body.token" }
    returns:
      - { status: 204, when: !cel "result.confirmed" }
      - { status: 400, content: { application/json: { body: { reason: !cel "result.?reason.orValue('')" } } } }
---
kind: Session.Verifier
metadata: { name: sessionVerifier }
sessions: !ref sessions
---
kind: Http.FromAuthorization
metadata: { name: fromBearer }
schemes: [Bearer]
```

A router nothing mounts yet types `request.principal` as nullable, so its reads are guarded. `/sign-up` creates a username account although the realm has `email`; an owner who wants proven addresses only writes `signUp: { admit: !cel "email != null" }`, and it answers `{ "reason": "notAdmitted" }`. A person's own user is `Identity.GetUser` and `Identity.UpdateUser` over the store the realm names; their sessions are `Session.List`, and signing out is `Session.End`.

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
        - { kind: AuthzUi.SubjectRoles, api: !ref roleApi, basePath: /api/roles, subject: !cel "params.subject", issuer: https://login.partner.example }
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

Every problem body also carries `"type": "about:blank"`, left out below. Signing in, and a wrong password:

```http
POST /api/account/sign-in
Content-Type: application/json

{ "identifier": "ada@acme.example", "password": "correct horse battery", "persistent": true }

HTTP/1.1 204 No Content
Set-Cookie: __Host-session=k3VbN8qYxT0rLw5ZsJd1uHfM7cPgAe92; Path=/; Secure; HttpOnly; SameSite=Lax; Expires=Fri, 05 Mar 2027 09:12:00 GMT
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

The thirty-first failed attempt from one address within ten minutes:

```http
HTTP/1.1 429 Too Many Requests
Content-Type: application/problem+json
Retry-After: 412

{ "status": 429, "title": "Too Many Requests", "detail": "Too many attempts. Try again later.", "data": { "reason": "throttled" } }
```

Who is signed in, and the answer for nobody:

```http
GET /api/account/session

HTTP/1.1 200 OK
Content-Type: application/json

{ "user": { "subject": "usr_4kQ1zS0mYpT8bW2nX7cVdL", "identifier": "ada@acme.example", "name": "Ada", "claims": {}, "emailVerifiedAt": "2027-01-04T09:12:00Z", "disabledAt": null, "hasPassword": true, "createdAt": "2027-01-04T09:10:00Z", "updatedAt": "2027-01-04T09:12:00Z" }, "permissions": ["users.manage", "users.read"] }
```

```http
HTTP/1.1 200 OK
Content-Type: application/json

{ "user": null, "permissions": [] }
```

The roles, one declared and one stored:

```http
GET /api/roles

HTTP/1.1 200 OK
Content-Type: application/json

{ "rows": [{ "name": "administrator", "description": null, "permissions": ["users.read", "users.manage", "roles.read", "roles.manage", "roles.assign"], "editable": false }, { "name": "support", "description": "Helps people sign in", "permissions": ["users.read", "users.manage"], "editable": true }], "total": 2, "next": null }
```

What the role screens read: the permissions to choose from, the roles this caller may assign, and one person's roles:

```http
GET /api/roles/-/permissions

HTTP/1.1 200 OK
Content-Type: application/json

{ "choices": [{ "name": "users.read", "description": null }, { "name": "users.manage", "description": null }], "next": null }
```

```http
GET /api/roles/-/assignable?search=sup

HTTP/1.1 200 OK
Content-Type: application/json

{ "choices": [{ "name": "support", "description": "Helps people sign in" }], "next": null }
```

```http
GET /api/roles/-/assignments?subject=usr_7hD2mQ9xLkE4rN1vB6sYtZ

HTTP/1.1 200 OK
Content-Type: application/json

{ "assignments": [{ "issuer": null, "subject": "usr_7hD2mQ9xLkE4rN1vB6sYtZ", "role": "support", "createdAt": "2027-01-04T09:20:00Z", "createdBy": { "issuer": null, "subject": "usr_4kQ1zS0mYpT8bW2nX7cVdL" } }], "next": null }
```

What a support person may do, which the screens read first:

```http
GET /api/roles/-/effective-permissions

HTTP/1.1 200 OK
Content-Type: application/json

{ "permissions": ["users.manage", "users.read"] }
```

Whether the first administrator is still to be created:

```http
GET /api/account/setup

HTTP/1.1 200 OK
Content-Type: application/json

{ "open": true }
```

Inviting an address that is registered already:

```http
POST /api/users/invitations
Content-Type: application/json

{ "email": "ada@acme.example" }

HTTP/1.1 409 Conflict
Content-Type: application/problem+json

{ "status": 409, "title": "Conflict", "detail": "Somebody already signs in with this name or address.", "code": "ERR_IDENTITY_IDENTIFIER_EXISTS" }
```

Listing who has not accepted yet:

```http
GET /api/users/invitations?expired=false&limit=25

HTTP/1.1 200 OK
Content-Type: application/json

{ "rows": [{ "id": "inv_2mQ9xLkE4rN1vB6sYtZ7hD", "email": "bob@acme.example", "name": "Bob", "invitedBy": { "issuer": null, "subject": "usr_4kQ1zS0mYpT8bW2nX7cVdL" }, "createdAt": "2027-01-04T09:10:00Z", "sentAt": "2027-01-04T09:10:00Z", "expiresAt": "2027-01-11T09:10:00Z", "expired": false }], "total": 1, "next": null }
```

An administrator deleting themselves:

```http
DELETE /api/users/usr_4kQ1zS0mYpT8bW2nX7cVdL

HTTP/1.1 403 Forbidden
Content-Type: application/problem+json

{ "status": 403, "title": "Forbidden", "detail": "You cannot disable or delete your own account.", "code": "ERR_ACCOUNTS_SELF_LOCKOUT" }
```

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

After. `ListUsers` finds the person by part of the name, and the role is removed on behalf of an actor:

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
  search: { env: SEARCH, arg: { position: 0 }, type: string }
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
kind: Roles.AssignmentTable
metadata: { name: assignmentTable }
table: role_assignments
---
kind: SQLite.Schema
metadata: { name: schema }
connection: !ref db
tables: [!ref userTable, !ref assignmentTable]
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
    inputs: { output: !interpolate "removed ${{ steps.removed.result.unassigned }}" }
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

With `assignments: []` in that policy, the removal would be judged by a policy that never reads the store:

```console
$ telo check .
error RESOURCE_RULE_VIOLATED (AUTHZ_STORE_OUTSIDE_POLICY): names a 'store' that is not one of the 'assignments' of its 'policy', so the write would be bounded against a policy that never reads it. List the store in the policy.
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

### Changing a user without the flows

`Identity.UpdateUser` for an application that keeps users and wires no realm:

```yaml
kind: Telo.Library
metadata: { name: Directory, version: 1.0.0 }
imports: { Identity: "oci://ghcr.io/telorun/identity@<version>" }
resources:
  users: { kind: Identity.UserStore, description: The stored users. }
exports: { resources: [update] }
---
kind: Identity.UpdateUser
metadata: { name: update }
store: !ref users
```

| `UpdateUser` called with | Before | After |
|---|---|---|
| `{ subject, name: null }` | refused, no such input | the name is cleared |
| `{ subject, identifier: bob@acme.example }` | renamed | renamed, and `emailVerifiedAt` becomes null |
| `{ subject, identifier: bob@acme.example, emailVerifiedAt: "2027-01-04T09:12:00Z" }` | refused, no such input | renamed, and the new address counts as proven |
| `{ subject, claims: null }` | unchanged | unchanged |

An application importing people whose addresses another system proved creates them with both new inputs; before, `CreateUser` refused either:

```yaml
- name: imported
  invoke:
    kind: Identity.CreateUser
    store: !ref users
    hasher: { kind: Crypto.PasswordHash, algorithm: argon2id }
  inputs: { identifier: bob@acme.example, name: Bob, emailVerifiedAt: !cel "timestamp('2027-01-04T09:12:00Z')" }
```

### A password in a form of your own

Before, `format: password` changed nothing and the password was shown as typed. After, it is masked, and `autocomplete` lets the browser's password manager fill it:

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

### A theme drawing its own password box

A theme that replaces the control and styles the button beside it:

```yaml
kind: Telo.Library
metadata: { name: AcmeTheme, version: 1.0.0 }
imports: { UiReact: "oci://ghcr.io/telorun/ui-react@<version>" }
exports:
  resources: [theme]
  browser:
    - specifier: "@acme/controls"
      path: ./browser/controls.js
      source: ./nodejs/src/controls.tsx
      abi: ui_react_controls-7
      external: [react, react/jsx-runtime, react-dom]
      exports: [PasswordInput]
---
kind: UiReact.Theme
metadata: { name: theme }
stylesheets: [!module-path ./theme.css]
controls: [{ kind: UiReact.Controls, entry: "@acme/controls", implements: [PasswordInput] }]
```

```css
[data-telo-part="field-reveal"] { color: var(--telo-color-accent); }
```

`PasswordInput` takes what `TextInput` takes, without `type`, and `revealed`: true while the text is shown. The renderer owns the button and its words, so a set draws only the box. A theme that implements no `PasswordInput` gets the built-in one.

### A user store from another publisher

A store written against the earlier contract stops at start, before any user is read:

```console
$ telo run .
error ERR_IDENTITY_STORE_ABI_UNSUPPORTED: the user store 'users' answers no contract generation; this version of identity needs 'user_store-1'. Update the module providing AcmeUsers.UserStore.
```

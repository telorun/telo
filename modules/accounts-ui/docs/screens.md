# The screens

Every screen takes the `api` it reads and writes, and `basePath`, the path that API is mounted at.

## What somebody sees

Each part of an administration screen is drawn for those who hold the permission its route asks for, which the screen reads from `GET /-/effective-permissions` of its API. A part somebody may never use is left out rather than disabled, and no request that would be refused for that reason is sent.

| Screen | Drawn with | Without it |
|---|---|---|
| `UserList` | `users.read`; "Add user" also takes `users.manage` | "You do not have access to this." |
| `UserCreate` | `users.manage` | "You do not have access to this." |
| `UserDetail` | `users.read`; with `users.manage` the forms and buttons, without it the values alone | "You do not have access to this." |
| `InvitationList` | `users.read`; "Invite", "Send again" and "Revoke" also take `users.manage` | "You do not have access to this." |
| `InvitationCreate` | `users.manage` | "You do not have access to this." |

What depends on the person at hand, such as somebody holding more than the caller does, is still refused when it is tried. A permission lost while a page is open shows when the page is next opened. A read of the permissions that fails shows its error in place of the screen. A person's roles on their page follow [the role screens' own rule](https://hub.telo.run/module/oci/ghcr.io/telorun/authz-ui/).

## The password policy

Every form that sets a password says the realm's [password policy](https://hub.telo.run/module/oci/ghcr.io/telorun/accounts/) above its fields, before anything is typed, in the visitor's language: the least length, and one sentence for each required kind of character, together in one block. It reads the policy from its own API, so the words and the realm cannot disagree. That is the username sign-up, first-run, change-password, finish-sign-up, invitation and reset forms, and an administrator's "Add user" and "Set password".

## The person's page

`UserDetail` is titled with the person's name, or what they sign in with where they have none, so a page placing it writes no title of its own. With `users.manage` it shows their details and their password as two cards, side by side where there is room, and the buttons ending their sessions and deleting them in a third.

## The ready routers

| Router | Pages |
|---|---|
| `AccountsUi.SignInPages` | `/` sign in; `/sign-up`, `/sign-up/{token}`; `/forgot-password`, `/reset-password/{token}`; `/invitation/{token}`; `/confirm-email/{token}`; `/setup` |
| `AccountsUi.AccountPages` | `/` name, address and "Sign out"; `/password`; `/sessions` |
| `AccountsUi.UserManager` | `/` the users with search, a disabled filter, sorting and paging; `/-/new` create with a password; `/{subject}` one user |
| `AccountsUi.InvitationManager` | `/` the pending invitations with search, an expired filter, sorting and paging, each with "Send again" and "Revoke"; `/-/new` invite somebody |

A page, link or button is there exactly when the realm has what its flow needs. The routers read the realm through `api`, so the realm, the API and the router are declared in one module, or handed to a library as `resources:` inputs.

Each page of `SignInPages` is one card in the middle of the window. `SignInPages` also takes `logo`, one element drawn centred at the top of every card: a `Ui.Svg` or `Ui.Image`, a `Ui.Text` with the application's name, or a `Ui.Bar` holding both. A page layout's navigation bar is the application's: to draw none while nobody is signed in, place it with `Ui.Placement` and a `when:` over the session cookie.

Mount `SignInPages` where the realm's `email.linkBaseUrl` leads: mailed links are the `{token}` paths beneath it. Opening one consumes nothing; submitting its page does.

Nothing links to `/setup`. Open `<where SignInPages is mounted>/setup` to create the first administrator, with the setup token where the realm asks for one.

Inviting starts on `InvitationManager`. Somebody invited is listed there, not under the users, until they accept. An expired invitation stays listed, marked, and can be sent again or revoked. A realm without `email.invitations` refuses `InvitationManager`, by `telo check` or at start.

`UserManager` also takes `roles: { api, basePath }`, an [`AuthzUi.Api`](https://hub.telo.run/module/oci/ghcr.io/telorun/authz-ui/), and then shows each person's roles on their page, in a card of their own, which is left out for somebody who may neither see nor give roles.

## Screens on pages of your own

| Screen | Needs on the realm | Takes |
|---|---|---|
| `SignInForm`, `ChangePasswordForm`, `SessionList` | nothing | |
| `Profile` | nothing; name, address and "Sign out", changing the address with `email`, which asks for the current password. The form says the new address replaces the current name as what the person signs in with | |
| `SignUpForm` | `signUp` | |
| `ForgotPasswordForm` | `email` | |
| `SetupForm` | `administration.setup.firstRun` | |
| `UserCreate` | `administration` | |
| `UserList` | `administration` | `create`, a button (`{ label, to }`); `press`, what pressing a user does, over `row.subject`, `row.identifier`, `row.name` and `row.disabled` |
| `UserDetail` | `administration` | `subject`, required |
| `InvitationList` | `administration`, `email.invitations` | `create`, a button (`{ label, to }`) |
| `InvitationCreate` | `administration`, `email.invitations` | |

A screen over a realm without what it needs is `ACCOUNTS_UI_CAPABILITY_MISSING` at `telo check`. A library handed its `api` cannot be judged there, and the screen is refused when the application starts, with `ERR_ACCOUNTS_UI_CAPABILITY_MISSING`.

The screens never link, since they cannot know where the others stand; write your own `Ui.Link`. The pages mailed links open come from `SignInPages` alone.

`subject` is a fixed value or an expression over the variables of the page placing the screen, such as `!cel "params.subject"`.

## Signing in and out

A success navigates to `<basePath>/continue`, which loads the application again at the API's `returnTo`. "Remember me" is offered where the realm's sessions declare `persistent`.

Forms mark their fields for password managers, and Enter submits them.

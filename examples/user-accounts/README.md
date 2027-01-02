# I want people to sign in with a password and an administrator to manage them

## What you'll see

A small site with a sign-in page, and Telo opens it in your browser. The first person in sets themselves up as the administrator. From then on people sign up or are invited by mail, reset a forgotten password and change their address, and the administrator lists, searches, creates, disables and deletes them, sets their passwords, signs them out and gives them roles. Somebody invited is not a user until they accept: they stand on a screen of their own, Invitations, where the invitation is sent again or revoked. Every screen and the API behind it come ready; the application only says where users are kept and who may do what. Mail is not sent anywhere: the app keeps it, and its Mailbox page shows each message with its link.

## Run it

```sh
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/user-accounts/telo.yaml
```

Users, invitations, sessions and roles are in `user-accounts.db` in the working directory (`DB_FILE`), and the app serves on port 8080 (`PORT`). A new password has at least 15 characters (`PASSWORD_MIN_LENGTH`, 8 to 64) of any kind, unless `PASSWORD_REQUIRED_CHARACTERS` lists kinds it must hold: `letter`, `uppercase`, `lowercase`, `digit` or `symbol`, as a JSON list.

**Without `SMTP_HOST` the mailbox is open to everyone who can reach the app**, so anybody can read anybody's reset link and take the account over, the administrator's included. That is what makes the example runnable with nothing set up, and it is only for your own machine. Likewise, whoever opens the app first becomes its administrator. Before other people reach the app, set `SMTP_HOST` (with `SMTP_PORT` and `MAIL_FROM`): mail then goes to that server and the mailbox stays empty and hidden. Set `SETUP_TOKEN` too, at least 16 characters: the first-administrator screen then asks for it. Behind a reverse proxy, set `TRUSTED_PROXIES` to the number of proxies, and give the app its public address (the `site` need), which mailed links start with. A published app has no mailbox: given a public address and no `SMTP_HOST`, it refuses to start with `ERR_MAIL_SERVER_REQUIRED` ([the test](tests/refuses-a-public-address-without-a-mail-server.yaml)), and given one and no `SETUP_TOKEN`, with `ERR_SETUP_TOKEN_REQUIRED` ([the test](tests/refuses-a-public-address-without-a-setup-token.yaml)).

## Try this

1. Press "Create the first administrator" on the sign-in card, give a name to sign in by and a password of at least 15 characters and press Enter, then go "Back to sign in" and sign in the same way. A navigation bar appears, the front page and the menu under your name offer Users, Invitations and Roles, and the setup screen says it is closed. [The test](tests/sets-up-the-first-administrator.yaml).
2. Press "Sign out", the button beside your name at the top, then "Create an account" on the sign-in card. Give an address and press "Sign up", open the mail in the Mailbox, linked at the foot of the page, and choose a password. [The test](tests/people-get-accounts.yaml).
3. Press "Sign out", sign in as the administrator again, open Invitations and invite an address. They are listed there and not under Users. Open the Mailbox page in a private window, which leaves you signed in here, open the invitation from it and accept it: they move from Invitations to Users. Invite somebody else and revoke it: the link stops working. [The test](tests/invites-people.yaml).
4. Press "Sign out", use "Forgot your password?", then sign in and change your address under "Your account", which asks for your current password; each time the link is on the Mailbox page. A password that is too short does not use the link up. [The test](tests/people-get-accounts.yaml).
5. In Users, create somebody, search for them (press Enter in the search box), disable them, enable them, set a new password, sign them out everywhere and delete them. A disabled person's next request is refused at once, and you cannot disable or delete yourself. [The test](tests/manages-people.yaml).
6. Give somebody the `support` role on their page in Users and sign in as them in a private window: they manage people, and a person's page shows them no roles, since they may not see them. They cannot change the administrator's password, because the administrator may do things they may not. Create a role of your own under Roles, give it, take it away and delete it. [The test](tests/gives-roles.yaml).
7. Start with `SMTP_HOST` set: the Mailbox link is gone and nothing is kept. [The test](tests/sends-through-a-mail-server.yaml).
8. Start with `PASSWORD_MIN_LENGTH=12 PASSWORD_REQUIRED_CHARACTERS='["letter","digit"]'`: every form that sets a password says so before you type, and a password without a digit is refused, naming what is missing. [The test](tests/sets-the-password-policy.yaml).

## How it works

`Accounts.Realm` is the one place the accounts are wired: the user store (`identity-sqlite`), the sessions, a store for mailed links, how passwords are hashed and how many wrong ones are allowed, and three optional blocks. `email` turns on sign-up by mail, reset and address change, and its `invitations` block, naming where pending invitations are kept, turns on inviting; `signUp` lets people create an account; `administration` names the policy that says who holds which permission, and the role the first administrator is given. Leave a block out and its screens, links and routes are not there; the front page's own links are yours to remove.

`AccountsUi.AccountApi`, `AccountsUi.UserAdminApi` and `AuthzUi.Api` are the JSON APIs, mounted under `/api`. The sign-in routes are public; the user and role APIs sit behind the session verifier and check permissions themselves. Each screen asks its API what the person may do and draws only that; the API refuses the rest whatever is drawn. `SignInPages`, `AccountPages`, `UserManager`, `InvitationManager` and `RoleManager` are the screens, mounted into one `UiReact.App`. The front page is the sign-in card until the request carries the session cookie; only then is the navigation bar drawn, and it reads `GET /api/account/session` to decide which links to show.

The permissions `users.read`, `users.manage`, `roles.read`, `roles.manage` and `roles.assign` are declared by the application, as are the `administrator` and `support` roles, which the screens show and cannot change. Roles created on the screen are kept in SQLite. Nobody gives, takes or overrides a permission they do not hold.

Mail goes through `Self.Delivery`, a mail transport the application defines in a few lines: it hands each message to `Mail.Capture` when `SMTP_HOST` is empty and to `Mail.Smtp` otherwise. The Mailbox page is an ordinary page over one route that reads what was captured.

The sign-in form is held to two budgets: ten wrong passwords per name in fifteen minutes, and thirty attempts per visitor's address in ten.

## Change it

- A mail server that asks for a password: add `auth: { user: …, pass: !cel "secrets.smtpPassword" }` to the `Mail.Smtp` resource and declare that secret.
- Let only your own company sign up: `signUp: { admit: !cel "email != null && email.endsWith('@acme.example')" }` (`acme.example` standing for your domain).
- Remove `email`, the Invitations screen and its links, and "Forgot your password?" from the front page's card; the reset pages, their routes and the address change are then gone too. Delete the `smtpPort` and `mailFrom` variables as well, which only the mail transport reads.
- Reword the mails or add a language with an `Accounts.Translations` catalog, or write them yourself with `email.composer`.

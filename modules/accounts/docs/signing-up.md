# Signing up

A person gets an account under a username they choose, under an address they prove, or from an invitation. Each ends by signing them in, and takes the optional `userAgent` and `address` that [signing in](./signing-in.md) takes.

## Under a username

`Accounts.SignUp` takes `username` and `password` and answers a session, or `{ signedIn: false, reason }` with `usernameTaken` or `notAdmitted`. A username holding `@` is invalid input, so nobody takes an address they have not proved.

It needs `signUp`, and works over a realm with `email` too. To accept proven addresses only, write `signUp: { admit: !cel "email != null" }`.

## Under an email address

1. `Accounts.RequestSignUp` takes `email` and an optional `lang` and mails a link. It answers `{ accepted: true }` before the mail goes out, and the same for an address that already has an account, which is mailed that it has one. `{ accepted: false, reason: notAdmitted }` is judged before anything is looked up.
2. `Accounts.CompleteSignUp` takes the link's `token`, a `password` and an optional `name`. It creates the user with the address proved and answers a session.

Nothing is stored about a person until they complete: an address whose link is never used leaves no user. A link that is unknown, used or expired, or whose address has an account by then, is `linkInvalid`.

## From an invitation

`Accounts.AcceptInvitation` takes the `token` of an [invitation](./administration.md#invitations), a `password` and an optional `name`. It creates the user with the address proved, ends the invitation and answers a session. Without a name, or with a blank one, the person has the name they were invited with. `signUp.admit` is not asked: an administrator decided.

The link is `linkInvalid` once the invitation is accepted, revoked, sent again or expired, and when the address has an account by then. Nothing is hashed for a link that is unknown or expired.

The user is created first and the invitation removed second, so a call a crash cut short between the two is finished by the same link and password. That password is checked like a sign-in, within `passwords.budget`. Any other password, a spent budget or a disabled account answers `linkInvalid` and removes the invitation; the account is there to sign in to.

A password the hasher refuses as too long is `ERR_PASSWORD_TOO_LONG`, and the invitation still works.

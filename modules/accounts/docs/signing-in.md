# Signing in

`Accounts.SignIn` takes `identifier` and `password` and answers a session:

| Input | Meaning |
| --- | --- |
| `identifier` | The email address or username, in any case. |
| `password` | The password as typed. It is never held to the [password policy](./passwords-and-addresses.md#the-password-policy), which may have been tightened since it was chosen. |
| `persistent` | Whether to remember the person across browser restarts. The sessions must declare `persistent`. |
| `userAgent`, `address` | Kept with the session, for the person to recognise it by. Cut after 512 and 128 characters. |

Signed in, the answer is `{ signedIn: true, subject, token, sessionId, cookieExpiresAt }`. `token` is given once and not stored; `cookieExpiresAt` is null for a cookie that ends with the browser. Refused, it is `{ signedIn: false, reason }`:

| `reason` | When |
| --- | --- |
| `invalidCredentials` | No such account, or a wrong password. The two are not told apart. |
| `disabled` | The right password of a disabled account. |
| `throttled` | The identifier's budget of failed attempts is spent. |

Only failed attempts spend the budget. It is counted for identifiers nobody holds too, so being throttled says nothing about an account.

A route picks its status by `reason`:

```yaml
handler: { kind: Accounts.SignIn, realm: !ref realm }
inputs: { identifier: !cel "request.body.name", password: !cel "request.body.password", address: !cel "request.ip" }
returns:
  - { status: 200, when: !cel "result.signedIn", content: { application/json: { body: { token: !cel "result.token" } } } }
  - { status: 429, when: !cel "!result.signedIn && result.reason == 'throttled'" }
  - { status: 401 }
```

`subject`, `token` and the other session fields are present only when `signedIn` is true, and `reason` only when it is false.

The session is an ordinary one: `Session.Verifier` recognises its token, `Session.List` lists it and `Session.End` signs the person out. Reading and renaming one's own user is `Identity.GetUser` and `Identity.UpdateUser` over the realm's store.

## Losing access

- `Accounts.ResetPassword` ends every session of the person, and `Accounts.ChangePassword` every one but theirs, once the new password is stored.
- A sign-in reads the user again after starting its session. If they were disabled meanwhile, or their password was changed, the session is ended and the answer is a refusal.
- When the sessions cannot be reached after a password was stored, the call fails with its code. Repeating the same call finishes it, within the link's lifetime for a reset and within an hour for a change.

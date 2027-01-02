# The first administrator

`Accounts.CreateFirstAdministrator` creates a stored user and gives them `administration.setup.role`, and does nothing once any assignment store of the policy holds that role, for a caller of any issuer. An `Authz.DeclaredAssignments` neither closes it nor stands in the way.

| Input | |
| --- | --- |
| `identifier` | A username or an email address. |
| `password` | Held to the [password policy](./passwords-and-addresses.md#the-password-policy) while nobody holds the role; not judged afterwards. |
| `name` | Optional. |
| `token` | The realm's `setup.firstRun.token`. Where the realm has one, leaving it out is `ERR_INPUT_INVALID` at `/token`; where it has none, giving one is. |

It answers `{ created: true }`, or `{ created: false, reason }`:

| `reason` | Meaning |
| --- | --- |
| `roleHeld` | Somebody holds the role already. |
| `tokenMismatch` | The token is wrong. |
| `identifierTaken` | The identifier has a user, who is disabled or whose password is not the one given. Nothing is granted. |

## Calls at the same moment

Calls take turns through the realm's `store`, so one administrator is made whatever identifiers they give and however many copies of the application make them. The others wait and answer `roleHeld`, having created nobody. A call that waits a minute raises `ERR_ONE_TIME_CONTENDED`. A process killed during setup holds the turn for up to 30 seconds, so the next attempt waits that long.

## From a boot step

A boot step opens no page.

```yaml
secrets:
  adminPassword: { env: ADMIN_PASSWORD, type: string, minLength: 15 }
targets:
  - !ref schema
  - name: firstAdministrator
    invoke: { kind: Accounts.CreateFirstAdministrator, realm: !ref realm }
    inputs: { identifier: ada, name: Ada, password: !cel "secrets.adminPassword" }
  - !ref server
```

Changing the secret later does not change the password.

## Whether setup is open

`Accounts.GetSetupStatus` takes no inputs and answers `{ open }`: true while no assignment store of the policy holds `administration.setup.role`, for a caller of any issuer. A page asks it to decide whether to show its first-run screen.

```yaml
routes:
  - request: { path: /setup, method: GET }
    handler: { kind: Accounts.GetSetupStatus, realm: !ref realm }
    returns: [{ status: 200, content: { application/json: { body: { open: !cel "result.open" } } } }]
```

It needs `administration.setup` on the realm and takes no token, whether or not the realm asks for one. The answer is advice: it is read at the moment of the call, and `CreateFirstAdministrator` judges the token and the role again.

## From the first-run screen

`setup.firstRun` lets whoever opens the application first create the administrator. `AccountsUi` serves the screen and its routes only where it is written; `setup: { role }` alone opens nothing, and only a step of the application makes the administrator.

```yaml
# Whoever arrives first becomes the administrator: for your own machine or a private network.
setup: { role: administrator, firstRun: {} }
```

```yaml
# Only whoever presents the token does.
setup: { role: administrator, firstRun: { token: !cel "secrets.setupToken" } }
```

Write `token` for any application other people can reach: without it the first to arrive is the administrator. It is a secret of at least 16 characters, from `secrets:`. Every caller then presents it, a boot step included, so a route of your own cannot leave setup open by forgetting it. A route that offers a first-run page passes what the visitor typed as `token`. Leaving the token set afterwards does nothing. A secret that may be unset is not a token: choose the key with `!if`, which asks for the token exactly where the secret is set.

```yaml
firstRun:
  token: !if { if: !cel "secrets.setupToken != null", then: !cel "secrets.setupToken" }
```

Setup is open while no assignment store holds the role, with a token or without one. If the last administrator gives the role away, the next visitor can claim it.

## An identifier somebody else has

With open sign-up, a stranger may have registered `admin` first. The call then grants nothing, logs `accounts.setup.identifier_taken` at `warn` and answers `identifierTaken`, so the application still starts. Give another identifier.

The one case in which the holder is used is a user whose password is the one given and who is not disabled: this finishes a call a crash interrupted. The password is checked like a sign-in, within `passwords.budget`, so once the budget is spent the answer is `identifierTaken` until the window passes.

## Getting an administrator role back

Somebody who gave their own role away asks another holder to assign it again. Once no store holds the role, setup is open again: call `CreateFirstAdministrator` with their identifier and password, from the first-run page or at the next start, and the same user is the administrator again.

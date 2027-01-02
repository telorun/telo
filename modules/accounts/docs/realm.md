# The realm

`Accounts.Realm` is one set of accounts. Every operation of the module names one, so where users are kept, how passwords are checked and who may sign up is written once.

| Key | Presence | What it is |
| --- | --- | --- |
| `name` | required | The durable identity of these accounts, 1 to 64 letters, digits, `_`, `.` or `-`. It is part of every record kept in `store` and of every invitation: changing it voids the links already mailed, and pending invitations are no longer listed. |
| `users` | required | An `Identity.UserStore`. |
| `sessions` | required | The `Session.Sessions` signing in starts, and losing access ends. |
| `store` | required | A `KvStore.Store` for mailed links, half-finished password changes and the turns of whoever creates the first administrator or works on one invitation. Share one between replicas, with or without `email`: a link then works once, one first administrator is made and an invitation is either accepted or revoked, across all of them. |
| `passwords` | required | `hasher`, a `Crypto.PasswordHash`; `budget`, a `RateLimit.Budget` of failed attempts per identifier; and the [password policy](./passwords-and-addresses.md#the-password-policy): `minLength`, 8 to 64 and 15 when omitted, and `requiredCharacters`, none when omitted. |
| `email` | optional | Mailed links: `transport`, `linkBaseUrl`, `composer`, `linkExpiresIn` (1 hour), and `invitations`, which lets administrators invite. See [mails and links](./mails.md) and [below](#invitations). |
| `signUp` | optional | Lets people create their own account; `{}` admits everyone. |
| `administration` | optional | `policy`, an `Authz.RbacPolicy` saying what a person may do, and `setup`. |

`email`, `email.invitations`, `signUp` and `administration` switch nothing on by themselves: each is what some operations need, and an operation over a realm without it is refused by `telo check`. A realm handed to a library through its `resources:` is not known there, so the check is reported as `RESOURCE_RULE_SKIPPED` and made when the application starts.

Two realms may share `users`, `sessions` or an invitation store. Two realms on one invitation store, or with `email` on one `store`, need names of their own; the same name is refused.

## Invitations

`email.invitations` says where the people invited are kept until they accept:

| Key | Presence | What it is |
| --- | --- | --- |
| `store` | required | An `Identity.InvitationStore`: `Identity.MemoryInvitationStore` for one process that may forget, or the `InvitationStore` of `identity-sqlite` or `identity-postgres`. |
| `expiresIn` | optional | How long an invitation works, from its last sending; 7 days when omitted. |

```yaml
email:
  transport: !ref mailer
  linkBaseUrl: https://desk.acme.example/sign-in
  invitations:
    store: { kind: Users.InvitationStore, connection: !ref db, schema: !ref schema, table: !ref invitationTable }
    expiresIn: 3d
```

`Users` is `identity-sqlite` or `identity-postgres` here, and `invitationTable` a `Users.InvitationTable` the schema lists. Realms may share an invitation store or its table, in one application or in several: each sees, sends and revokes only its own. Applications that declare a realm of one name on one table are the same realm, and share `store` as well. Inviting needs `administration` too. See [administering accounts](./administration.md#invitations).

## Who may sign up

`signUp.admit` is an expression over `email`: the address the person is asked to prove, in lower case, or null for somebody choosing a username. It is read at every sign-up, before anything is looked up.

```yaml
signUp: { admit: !cel "email != null && email.endsWith('@acme.example')" }
```

`admit: !cel "email != null"` turns usernames away. Whoever is not admitted gets `notAdmitted`.

## The first administrator's role

`administration.setup.role` names the role the first administrator is given. Giving it is [`Accounts.CreateFirstAdministrator`](./first-administrator.md), which does nothing once a store holds the role. The `roles` of the policy must declare it in the manifest, in an `Authz.DeclaredRoles`: a role kept in a store could not have been created before there is an administrator. The policy's `assignments` must list an assignment store, where the first assignment is written; with several, it goes to the first listed, and each is asked for a holder. `setup.firstRun` opens the [first-run screen](./first-administrator.md#from-the-first-run-screen); its optional `token` is a secret of at least 16 characters that every caller then presents.

```yaml
administration:
  policy: !ref policy
  setup: { role: administrator, firstRun: { token: !cel "secrets.setupToken" } }
```

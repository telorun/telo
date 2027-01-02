# Disabling a user versus ending what was issued

`UpdateUser` (disabling), `DeleteUser` and `SetPassword` change what the next password login does. They end nothing already issued: sessions, API keys and bearer tokens held by the subject stay valid until they end, because ending a credential belongs to whoever issued it.

The flows of the [`accounts`](https://hub.telo.run/module/oci/ghcr.io/telorun/accounts/) module end sessions themselves: `Accounts.UpdateUser` disabling, `Accounts.DeleteUser`, `Accounts.SetUserPassword`, `Accounts.ResetPassword` and `Accounts.ChangePassword` need no step of their own for sessions. API keys and tokens of other modules stay yours to end.

For an account takeover, as for a disable, end them in the same flow with a `Telo.Sequence`:

```yaml
kind: Telo.Sequence
metadata: { name: lockOut }
inputType:
  kind: Telo.JsonSchema
  schema: { type: object, required: [subject], properties: { subject: { type: string } } }
steps:
  - name: disable
    invoke: { kind: Users.UpdateUser, store: !ref users }
    inputs: { subject: !cel "inputs.subject", disabled: true }
  - name: endSessions
    invoke: { kind: Session.EndAll, sessions: !ref sessions }
    inputs: { subject: !cel "inputs.subject" }
  - name: owned
    invoke: { kind: ApiKey.List, store: !ref keys }
    inputs: { owner: { type: user, id: !cel "inputs.subject" } }
  - { name: revoked, value: 0 }
  - name: revokeKeys
    while: !cel "steps.revoked.result < size(steps.owned.result.keys)"
    do:
      - name: revokeKey
        invoke: { kind: ApiKey.Revoke, store: !ref keys }
        inputs: { id: !cel "steps.owned.result.keys[steps.revoked.result].id", by: !cel "inputs.subject" }
      - { name: revoked, value: !cel "steps.revoked.result + 1" }
```

`Session.EndAll` is one write and the next request with the cookie is refused; a new password login answers `disabled`. `ApiKey.List` returns one page; a subject with more keys than the page needs its `next` cursor followed the same way. For `SetPassword`, the same recipe applies with `SetPassword` in place of the first step.

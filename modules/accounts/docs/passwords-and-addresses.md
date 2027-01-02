# Passwords and addresses

## A forgotten password

1. `Accounts.RequestPasswordReset` takes `email` and an optional `lang` and always answers `{ accepted: true }`, before the mail goes out. An address without an account and a disabled account are mailed nothing. Show one text for every address, and say to ask again if nothing arrives within a minute.
2. `Accounts.ResetPassword` takes the link's `token` and a `password`. `{ reset: true }` means that the password is new, every session of the person is ended and the address is proved. `{ reset: false, reason: linkInvalid }` is a link that is unknown, used or expired, or whose account is gone, disabled or renamed.

## Changing a password

`Accounts.ChangePassword` takes `subject`, `sessionId`, `currentPassword` and `newPassword`. Map `subject` and `sessionId` from the signed-in caller, never from a body. The session named stays and every other one ends; null ends them all.

It answers `{ changed: true }`, or `{ changed: false, reason }` with `mismatch` for a wrong current password or `throttled`. A password set while the change was running is not overwritten: the call answers `mismatch`. A wrong current password counts as a failed sign-in of that person.

## The password policy

Two keys under the realm's `passwords` say what a new password must be. Both may come from `variables:`, so whoever runs the application sets them without editing it.

| Key | Values | When omitted |
| --- | --- | --- |
| `minLength` | The least characters it has, 8 to 64. | 15 |
| `requiredCharacters` | The kinds of character it holds at least one of, each listed once. | none |

| Kind of character | What counts |
| --- | --- |
| `letter` | A letter of any script. |
| `uppercase`, `lowercase` | A letter of that case, in the scripts that have cases. |
| `digit` | A decimal digit of any script. |
| `symbol` | Anything that is no letter, combining mark or digit; a space counts, so passphrases pass. |

A literal outside these values is refused by `telo check`, and a computed one stops the start.

The default is the length NIST asks of a password used alone, with no rule about kinds of character: NIST SP 800-63B and OWASP advise against such rules, which lead people to predictable passwords. Write `requiredCharacters` only where a policy you answer to asks for it. PCI DSS 8.3.6, for one, asks for at least 12 characters holding both digits and letters:

```yaml
passwords:
  hasher: !ref hasher
  budget: !ref budget
  minLength: 12
  requiredCharacters: [letter, digit]
```

Every operation taking a new password holds it to the policy, and names each rule it breaks as [invalid input](./refusals.md#invalid-input), which never spends the link it came with. A password typed to sign in is never judged, so a raised policy locks nobody out. The [first administrator](./first-administrator.md)'s is judged only while nobody holds the role.

`Accounts.GetPasswordPolicy` takes no inputs and answers `{ minLength, requiredCharacters }`, so a form of your own can say the rules before somebody types. It reads no account and reveals no secret:

```yaml
- request:
    path: /password/policy
    method: GET
  handler: { kind: Accounts.GetPasswordPolicy, realm: !ref realm }
```

The policy does **not** check:

- whether the password is common or has appeared in a breach, which NIST, OWASP and OWASP ASVS (6.2.4) ask for;
- whether it repeats an earlier password (PCI DSS 8.3.7);
- how old it is (PCI DSS 8.3.9).

A bcrypt hasher without a pepper takes at most 72 bytes: a longer new password is `ERR_PASSWORD_TOO_LONG`. That is known only by hashing, which happens after the link is redeemed, so the link is spent and another has to be asked for. An invitation is not spent: it still works with a shorter password. Argon2id has no such limit.

## Changing an address

The identifier a person signs in with is either a username or an address. `Accounts.RequestEmailChange` takes `subject`, `email`, `currentPassword` and an optional `lang`, mails a link to the **new** address and answers `{ accepted: true }`, the same whether or not somebody else has that address. A live session alone never changes what somebody signs in with.

A refusal is `{ accepted: false, reason }` with `mismatch` for a wrong current password or `throttled`, and mails nothing. A wrong current password counts as a failed sign-in of that person. Somebody without a password sets one through a reset mail first; a disabled and an unknown person answer `mismatch`.

`Accounts.ConfirmEmail` takes the `token` and makes the address what they sign in with, proved; the previous address or username no longer works. No session ends.

It answers `{ confirmed: true }`, or `{ confirmed: false, reason }` with `linkInvalid`, or with `emailTaken` when somebody else has the address by then. Somebody with a username gains a mailed recovery this way.

The link stops working when the password changes, by `ChangePassword`, `ResetPassword` or `SetUserPassword`, so somebody who knew the old password cannot finish what they began.

Once the change is stored, the previous address is mailed an `emailChanged` notice, if that address was proved, in the language the change was asked for in. It names no new address. A username or an unproved address is mailed nothing.

An `identifier` written with `Identity.UpdateUser` skips the mailed proof and mails no notice. It also voids every link mailed under the previous identifier.

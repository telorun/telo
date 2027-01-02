# Mails and links

## The pages links open

A mailed link is `linkBaseUrl`, a path and a secret. `linkBaseUrl` is where the application's sign-in pages are reached from outside; write it from configuration, never from a request, or a forged host would put somebody else's address into a reset mail.

| Mail | Page | Hands its token to |
| --- | --- | --- |
| `signUp` | `<linkBaseUrl>/sign-up/<token>` | `Accounts.CompleteSignUp` |
| `invitation` | `<linkBaseUrl>/invitation/<token>` | `Accounts.AcceptInvitation` |
| `passwordReset` | `<linkBaseUrl>/reset-password/<token>` | `Accounts.ResetPassword` |
| `emailChange` | `<linkBaseUrl>/confirm-email/<token>` | `Accounts.ConfirmEmail` |
| `accountExists` | `<linkBaseUrl>` | nothing: it is the sign-in page |
| `emailChanged` | `<linkBaseUrl>` | nothing: it is the sign-in page |

`emailChanged` goes to the previous address once an address change is confirmed, if that address was proved.

The page shows a form and calls the operation when it is submitted. Opening it consumes nothing, so a mail scanner that follows links does not use one up.

A link works for `linkExpiresIn`, an invitation for `invitations.expiresIn`. A new link replaces the one before it. One can be asked for again after a minute, until when asking answers the same and mails nothing; an invitation can be sent again at once.

## When a mail fails

The mails of `RequestSignUp`, `RequestPasswordReset`, `RequestEmailChange` and `ConfirmEmail` go out after the operation has answered, so neither the answer nor its time tells whether there is an account. A failure is therefore logged at `error`, with `accounts.realm`, `accounts.mail.purpose`, `error.type` and `reason`, naming neither the address nor the link. It is sent once: a lost `emailChanged` notice is not sent again, and the address change stands. An application that stops finishes the mails it has begun, within the runtime's shutdown time.

`SendInvitation` raises the transport's code, its message naming neither the address nor the link.

## Wording

The built-in mails are plain text, from the keyed set `Accounts.Translations`. `host` is the host of `linkBaseUrl`.

| Key | English |
| --- | --- |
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

## Languages

A mail is written in the operation's `lang`, matched against the languages the application serves; omitted, null or not served, in the application's own. A route passes the visitor's with `lang: !cel "request.lang"`.

The module ships `chineseTranslations`, `dutchTranslations`, `frenchTranslations`, `germanTranslations`, `hindiTranslations`, `italianTranslations`, `japaneseTranslations`, `koreanTranslations`, `polishTranslations`, `portugueseTranslations`, `russianTranslations`, `spanishTranslations`, `turkishTranslations` and `ukrainianTranslations`. An application lists those it serves, and after them a catalog of its own rewording single keys:

```yaml
translations:
  catalogs: [!ref Accounts.polishTranslations, !ref wording]
---
kind: Accounts.Translations
metadata: { name: wording }
lang: en
messages: { passwordResetSubject: "Forgot your password for {$host}?" }
```

## A composer of your own

`email.composer` writes each mail instead, for HTML or branding. It is any operation taking an `Accounts.MailRequest` and answering a `Mail.Message`, which the realm sends as it is:

| Field | Meaning |
| --- | --- |
| `purpose` | `signUp`, `accountExists`, `invitation`, `passwordReset`, `emailChange` or `emailChanged`. |
| `to` | The address the mail goes to. |
| `name` | The person's name, or null. |
| `link` | The address to open. It holds a secret, except for `accountExists` and `emailChanged`, where it is the sign-in page. A composer words those two without asking to open a link. |
| `expiresAt` | When the link stops working; null when it does not. |
| `lang` | The language to write in, one the application serves. |

```yaml
email:
  transport: !ref mailer
  linkBaseUrl: https://desk.acme.example/sign-in
  composer:
    kind: Telo.Value
    inputType: !ref Accounts.MailRequest
    outputType: !ref Mail.Message
    value:
      to: !cel "inputs.to"
      subject: !cel "inputs.purpose == 'invitation' ? 'You are invited to Desk' : inputs.purpose == 'emailChanged' ? 'Your address was changed' : 'Your Desk account'"
      html: !cel >-
        inputs.purpose == 'emailChanged'
          ? '<p>Your Desk account now signs in with another address. If you did not change it, contact us.</p>'
          : '<p><a href=\'' + inputs.link + '\'>Continue to Desk</a></p>'
```

`name` is what somebody typed, so a mail holding it in `html` escapes it first.

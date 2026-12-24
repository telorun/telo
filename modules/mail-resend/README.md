# MailResend

`mail-resend` — sending transactional email through the
[Resend](https://resend.com) API behind the `Mail.Transport` contract, so an
application or library written against `mail` switches to Resend by declaring
this transport instead of another.

## Kinds

| Kind | Purpose |
| --- | --- |
| `MailResend.Transport` | Send one email through Resend's `POST /emails`. |

`MailResend.Transport` extends `Mail.Transport`: it takes the contract's message
and answers `{ messageId, accepted, rejected }` with Resend's id, every `to`,
`cc` and `bcc` address accepted and `rejected` empty, since Resend accepts or
refuses a message whole. Config:

| Field | Default | Meaning |
| --- | --- | --- |
| `apiKey` | — | The Resend API key, sent as a bearer token. Required; take it from `secrets:`. |
| `from` | — | The sender of every message naming none, on a domain verified with Resend. Required. |
| `baseUrl` | `https://api.resend.com` | Where the API is reached, without a trailing slash. |

Beside the contract's message, a call takes an optional `idempotencyKey` (1–256
characters), under which Resend sends the message once.

A rate limit (429) and an API that could not be reached are `ERR_MAIL_NOT_SENT`.
A 408, a 5xx, a 2xx without a message id, a timeout and a connection lost after
the request was sent are `ERR_MAIL_UNAVAILABLE`: the message may have gone out.
Any other 4xx is `ERR_MAIL_REJECTED`. The error message carries Resend's own
explanation.

## Repeating a send

**Give the message a key.** Resend answers a repeat with the same `idempotencyKey` within 24 hours without sending again, so a keyed send may be retried after any failure, redelivered or re-run with no guard. Derive the key from what the message is about — an order id, `delivery.messageId` — and keep every repeat inside the 24 hours: after that the same key sends again.

```yaml
- name: receipt
  invoke: !ref mail
  inputs:
    to: ada@example.com
    subject: Your receipt
    text: Thanks for your order.
    idempotencyKey: !cel "'receipt/' + inputs.orderId"
  retry: { attempts: 4 }
```

Without a key the contract's rules hold: a `retry:` on the sending step repeats only `ERR_MAIL_NOT_SENT`, and a handler that may be redelivered needs a guard. A library that sends through a `Mail.Transport` it is handed cannot pass a key, since the key is this transport's own.

## One import

The `mail` import is re-exported: `MailResend.Message`, `MailResend.SendResult`, `MailResend.Address`, `MailResend.Recipients` and `MailResend.Attachment` are written under this module's alias, so an application sending through Resend imports this module alone.

## Example

```yaml
kind: Telo.Application
metadata: { name: Shop, version: 1.0.0 }
imports:
  MailResend: oci://ghcr.io/telorun/mail-resend@<version>
secrets:
  resendApiKey: { env: RESEND_API_KEY, type: string }
targets:
  - !ref sendReceipt
---
kind: MailResend.Transport
metadata: { name: mail }
apiKey: !cel "secrets.resendApiKey"
from: { name: Shop, address: no-reply@shop.example }
---
kind: Telo.Sequence
metadata: { name: sendReceipt }
steps:
  - name: send
    invoke: !ref mail
    inputs:
      to: { name: Ada Lovelace, address: ada@example.com }
      subject: Your receipt
      text: Thanks for your order.
```

How the message maps onto Resend's request, and how to write another HTTP
provider in the same shape: [docs/providers.md](docs/providers.md).

## Tests

The tests run against local stand-ins for Resend and need no account.

# Mail transports

`Mail.Transport` is the contract; `Mail.Smtp` and `Mail.Capture` implement it.
Anything that sends email — an application step, a library's flow — invokes a
transport, and a library takes one as a resource input typed by the abstract
(`resources: { mail: { kind: Mail.Transport } }`), so the importer decides which
transport delivers and a test hands it a capture.

## The contract

### Message

| Field | Shape | Meaning |
| --- | --- | --- |
| `from` | address | The sender. Omitted, the transport's default sender. |
| `to` | address or list | Primary recipients. Required. |
| `cc`, `bcc` | address or list | Visible and hidden copies. |
| `replyTo` | address | Where replies go. |
| `subject` | string | Required. |
| `text`, `html` | string | The bodies; at least one is required, and both may be sent. |
| `headers` | map of string | Extra headers by name. |
| `attachments` | list | Each `{ filename, content, contentType? }`, `content` being bytes (`!include-bytes`, a step's bytes output, `bytes('…')`). Without `contentType` the media type is derived from the file name. |

An address is a string (`ada@example.com`, or `Ada <ada@example.com>`) or
`{ name, address }`. A message with neither `text` nor `html` is refused before
any transport sees it: `telo check` reports a literal one, and a computed one is
`ERR_INPUT_INVALID` at the call.

### Result

`{ messageId, accepted, rejected }`. `accepted` and `rejected` hold bare email
addresses. A transport that accepted the message for some recipients and refused
others returns normally with the refused ones in `rejected`; only a message
refused for every recipient is an error.

### Errors

Every transport raises only these codes (the abstract's `throws:` ceiling), so a
caller's `catches:` written against the contract covers any transport:

| Code | When | Under `retry:` |
| --- | --- | --- |
| `ERR_MAIL_REJECTED` | The server or provider refused the message, its sender, its credentials, or every recipient. | Not repeated: the same message will be refused again. |
| `ERR_MAIL_NOT_SENT` | Nothing was sent, for a reason that may pass: the service could not be reached, or refused temporarily before accepting the message. Raised only when that is certain. | Repeated. |
| `ERR_MAIL_UNAVAILABLE` | The service timed out, dropped the connection or failed after the message may have been handed over. | Not repeated: whether it was sent is unknown, so a repeat may deliver it twice. |

The message of any of them carries the server's own reply where there is one.

## SMTP

`Mail.Smtp` keeps a pool of connections to one server, created when the resource
starts and closed when it stops.

| Field | Default | Meaning |
| --- | --- | --- |
| `host` | — | Server host name or address. Required. |
| `port` | 465 with `secure`, else 587 | Server port. |
| `secure` | `false` | TLS from the first byte (implicit TLS, usually port 465). |
| `starttls` | `require` | For a plain connection: `require` fails unless the server offers STARTTLS (so credentials are never sent in clear), `opportunistic` upgrades when offered, `never` stays plain. Not used when `secure`. |
| `auth` | none | `{ user, pass }`; take `pass` from `secrets:`. |
| `from` | — | The default sender, used for every message naming none. Required. |
| `pool.maxConnections` | `5` | Connections open at once. |
| `pool.maxMessages` | `100` | Messages per connection before it is replaced. |
| `timeout` | `30s` | Limit for connecting, the greeting and each reply. Must be longer than zero. |

A message never makes the transport read a local file or fetch a URL: attachment
content is always the bytes handed over.

**How a failure is classified.**

| What happened | Code |
| --- | --- |
| A permanent reply (5xx except 503), or an envelope, message or sign-in refused without one (bad or missing credentials, too many recipients) | `ERR_MAIL_REJECTED` |
| A 4xx or 503 reply at any stage, after the message included: the server says it did not take it | `ERR_MAIL_NOT_SENT` |
| No reply (DNS, a refused or dropped connection, TLS, a timeout) before the end of the message was written to the connection | `ERR_MAIL_NOT_SENT` |
| No reply after that | `ERR_MAIL_UNAVAILABLE` |

A server that never received the end of a message has not accepted it. A
connection that drops while a message is being written counts as before its end
only where the transport had not yet written all of it to the connection, so for
a message smaller than the connection's buffers it is `ERR_MAIL_UNAVAILABLE`.

## Repeating a send

A message already accepted cannot be taken back, so a repeat delivers it a second time. SMTP has no key a server would recognise a repeat by; what makes a repeat safe is knowing that nothing went out.

**Retry on the step that sends.** Write a plain policy; only `ERR_MAIL_NOT_SENT` is repeated:

```yaml
- name: welcome
  invoke: !ref mail
  inputs: { to: ada@example.com, subject: Welcome, text: Your account is ready. }
  retry: { attempts: 4 }
```

After any other failure, an uncoded one and a step `timeout:` that cut the send off included, the step fails with that failure and logs `telo.retry.withheld` when re-attempts were left. A transport that never raises `ERR_MAIL_NOT_SENT` is attempted once.

**On what contains it, with a guard.** `telo check` refuses a `retry` around a sequence holding a bare send: it would end at the send and silently leave every step after it uncovered. Place the send in `Idempotency.Once` with a stable key, and a later step's failure runs the sequence again while the send is replayed; or put `retry` on the send and on each other step that needs one.

**In a queue handler or a durable body**, which may run again after the send. Place a send that a redelivery or a re-run can repeat in `Idempotency.Once` (not `IdempotencySql.Once`, whose key is lost when its transaction rolls back after the send) with a stable `key` (`delivery.messageId`, an order id; never `uuidv4()` or a value read from `steps.*`). The guard clears only a repeat after the guarded send completed: a process that dies after the server took the message and before the guard recorded it can still send twice, once the claim lapses. `state: in-flight` means another holder's claim is live: ask again after the claim's time (`defer:` in a queue handler, a `while:` loop around a durable sleep). A worker may set `retry` over a guarded send, which waits an outage out without holding a lease; an attempt whose outcome is unknown dead-letters its message under `ERR_MAIL_UNAVAILABLE`, for a person to judge.

A provider that does recognise a repeat offers a key on its own transport, which needs neither a guard nor a retry policy of its own.

## Capture in tests

`Mail.Capture` records each message it is handed, in order, and answers a fresh
`messageId` with every `to`, `cc` and `bcc` address accepted. It never refuses,
so a test of an error path uses `Mail.Smtp` against a real server instead
(`tests/integration/smtp.yaml` does this with Mailpit). Messages are held in the
process's memory until the application stops.

`Mail.CaptureRead` reads them back:

```yaml
kind: Mail.Capture
metadata: { name: mail }
---
kind: Mail.CaptureRead
metadata: { name: sentMail }
capture: !ref mail
```

Invoked with `{}` it returns `{ messages }`, oldest first, each message exactly as
it was sent plus its `messageId` — addresses are not rewritten, and an omitted
field stays omitted. With `{ to: ada@example.com }` it returns only the messages
having that address among their `to` recipients (a `cc` or `bcc` address does
not match), compared case-insensitively and matching either address form.

A test hands the capture to the code under test where production hands it an
SMTP transport, then asserts what was sent with `Assert.Equals`:

```yaml
- name: sent
  invoke: !ref sentMail
  inputs: { to: ada@example.com }
- name: assertSent
  invoke: !ref Assert.equals
  inputs:
    actual: !cel "steps.sent.result.messages.map(m, m.subject)"
    expected: [Welcome]
```

`Assert.Equals` compares bytes by identity, so compare an attachment's content
through CEL (`string(m.attachments[0].content)`) rather than against a
`bytes('…')` literal.

# SMS transports

`Sms.Transport` is the contract; `Sms.Capture` implements it here, and a provider
module implements it over the provider's API. Anything that sends
a text message — an application step, a library's flow — invokes a transport,
and a library takes one as a resource input typed by the abstract
(`resources: { sms: { kind: Sms.Transport } }`), so the importer decides which
transport delivers and a test hands it a capture.

## The contract

### Message

| Field | Shape | Meaning |
| --- | --- | --- |
| `to` | E.164 number | The recipient. Required. |
| `from` | E.164 number | The sender. Omitted, the transport's default sender. |
| `text` | string | The message text. Required and not empty. |

A number is written in E.164 form: `+`, the country code and the national number,
up to 15 digits with no spaces or punctuation (`+15551234567`, `+447700900123`).
Anything else is refused before any transport sees it: `telo check` reports a
literal one, and a computed one is `ERR_INPUT_INVALID` at the call. Turning a
number a person typed into E.164 is the caller's job, since it needs the
country the person meant.

The contract does not split or count segments: a long text is handed to the
provider as it is, and the provider decides how it is delivered and billed.

### Repeating a send

A text message already accepted cannot be taken back, so a repeat sends it to the recipient a second time. What makes a repeat safe is knowing that nothing went out.

**Retry on the step that sends.** Write a plain policy; only `ERR_SMS_NOT_SENT` is repeated:

```yaml
- name: alert
  invoke: !ref sms
  inputs: { to: "+15551234567", text: Disk space is below 5% on db-1. }
  retry: { attempts: 5 }
```

After any other failure, an uncoded one and a step `timeout:` that cut the send off included, the step fails with that failure and logs `telo.retry.withheld` when re-attempts were left. A transport that never raises `ERR_SMS_NOT_SENT` is attempted once.

**On what contains it, with a guard.** `telo check` refuses a `retry` around a sequence holding a bare send: it would end at the send and silently leave every step after it uncovered. Place the send in `Idempotency.Once` with a stable key, and a later step's failure runs the sequence again while the send is replayed; or put `retry` on the send and on each other step that needs one.

**In a queue handler or a durable body**, which may run again after the send. Place a send that a redelivery or a re-run can repeat in `Idempotency.Once` (not `IdempotencySql.Once`, whose key is lost when its transaction rolls back after the send) with a stable `key` (`delivery.messageId`, an order id; never `uuidv4()` or a value read from `steps.*`). The guard clears only a repeat after the guarded send completed: a process that dies after the provider took the message and before the guard recorded it can still send twice, once the claim lapses. `state: in-flight` means another holder's claim is live: ask again after the claim's time (`defer:` in a queue handler, a `while:` loop around a durable sleep). A worker may set `retry` over a guarded send, which waits an outage out without holding a lease; an attempt whose outcome is unknown dead-letters its message under `ERR_SMS_UNAVAILABLE`, for a person to judge.

### Result

`{ messageId, status }`. `messageId` is the transport's id for the message,
which a provider's delivery reports name. `status` is `sent` when the message
has already left for the carrier and `queued` when the transport accepted it for
sending later; neither promises delivery to the handset.

### Errors

Every transport raises only these codes (the abstract's `throws:` ceiling), so a
caller's `catches:` written against the contract covers any transport:

| Code | When | Under `retry:` |
| --- | --- | --- |
| `ERR_SMS_REJECTED` | The provider refused the message, its sender, its recipient or the credentials. | Not repeated: the same message will be refused again. |
| `ERR_SMS_NOT_SENT` | Nothing was sent, for a reason that may pass: the service could not be reached, or refused temporarily before accepting the message (a rate limit). Raised only when that is certain. | Repeated. |
| `ERR_SMS_UNAVAILABLE` | The service timed out, dropped the connection or failed after the message may have been handed over. | Not repeated: whether it was sent is unknown, so a repeat may deliver it twice. |

The message of any of them carries the provider's own explanation where there
is one.

## Capture in tests

`Sms.Capture` records each message it is handed, in order, and answers a fresh
`messageId` with status `sent`. It never refuses, so a test of an error path
uses a provider's transport against a stand-in server instead (as a
provider module's tests do). Messages are held in the process's
memory until the application stops, with no bound.

`Sms.CaptureRead` reads them back:

```yaml
kind: Sms.Capture
metadata: { name: sms }
---
kind: Sms.CaptureRead
metadata: { name: sentSms }
capture: !ref sms
```

Invoked with `{}` it returns `{ messages }`, oldest first, each message exactly
as it was sent plus its `messageId` — an omitted `from` stays omitted. With
`{ to: "+15551234567" }` it returns only the messages sent to that number; since
both are E.164, the comparison is exact.

A test hands the capture to the code under test where production hands it a
provider's transport, then asserts what was sent with `Assert.Equals`:

```yaml
- name: sent
  invoke: !ref sentSms
  inputs: { to: "+15551234567" }
- name: assertSent
  invoke: !ref Assert.equals
  inputs:
    actual: !cel "steps.sent.result.messages.map(m, m.text)"
    expected: [Your sign-in code is 123456.]
```

---
status: done
priority: high
depends-on: []
packages:
  [
    kernel,
    sdk,
    analyzer,
    docs,
    modules/idempotency,
    modules/idempotency-sql,
    modules/durable,
    modules/durable-local,
    modules/http-client,
    modules/exa,
    modules/kagi,
    modules/tavily,
    modules/queue,
    modules/queue-sql,
    modules/mail,
    modules/sms,
    modules/mail-resend,
    modules/sms-twilio,
    modules/playwright,
    modules/playwright-client,
    modules/anthropic,
    modules/openai,
    modules/crawl,
    modules/robots,
    modules/alerting-http,
    modules/alerting,
  ]
refinement: ready
---

# Repeat safety

## Problem

Telo repeats work in several places: a step's `retry:`, a queue consumer that is redelivered a message, a durable region that re-runs its body after a crash. Nothing says whether the work being repeated is safe to repeat. A mail send, an SMS, an HTTP POST and a read all look the same to the analyzer, so a manifest that sends the same email twice passes `telo check` and runs.

Example: a step sends a notification mail and carries `retry: { attempts: 3 }`. The SMTP server accepts the message, the connection times out before the reply, the step retries, and the recipient gets two. The same happens when that step sits in a queue handler and the lease lapses, or in a durable workflow that crashed mid-step.

A call with no provider key, such as mail, cannot be made safe by a key, and a guard clears only a repeat after the send completed, not one after a lost reply. A kind can still say which of its failures prove that nothing was sent (a refused connection, a temporary refusal before the message was accepted). A retry then re-attempts only those failures, so the author writes a plain `retry:` on the call; every other failure ends the retry and is raised unchanged. A redelivery is refused unless the author guards the send knowingly, and a retry around a call that is not proven is refused.

## Constraints

None.

## Surface

**Added**

- `repeated` — a zone attribute (its value is a reason, data entry `sdk/zone-attributes/repeated.json`): execution inside the slot may run again after an earlier execution may already have taken effect.
- `x-telo-idempotent-input` — a member annotation on a kind's `inputType`: `true` (supplying a stable value there clears a `repeated` violation, the way a provider's key does) or `{ enum: [...], defaultAt?: <pointer> | [<pointer>, ...] }` (a stable literal in `enum` clears it, the way a safe method does; `defaultAt` names the kind's configuration fields a call falls back to when it omits the member, one pointer or a non-empty list of distinct ones, highest precedence first). `SCHEMA_VIOLATION` at the mark: a malformed value, an empty list, a repeated pointer, a `defaultAt` beside the member's own `default:`, a pointer naming no member the kind's `schema:` declares. It may sit on a member of the items of a top-level array member. It is also read on a guard's `key` (`Idempotency.Once.key`, `IdempotencySql.Once.key`), where it decides whether the guard ends a region.
- `retryable: true` — a key on a `throws.codes` entry: after this failure nothing the call does took effect, so calling again is safe and may succeed. It counts on a kind whose `extends` chain declares `repeated`; on a `Telo.Definition` without one it is `THROWS_RETRYABLE_INVALID` (a `Telo.Abstract` may carry it whatever its hazard), and `ERR_THROWS_RETRYABLE_INVALID` at registration.
- `x-telo-retry-for` becomes `{ slot?, codes?, honorsRetryable?: true | { unless: /<field> } }`: without `slot` the policy re-attempts the resource's own call, or, on a dependency, the calls made through it; `honorsRetryable` promises the controller runs each attempt under an attempt record, `unless` withdrawing the promise where that top-level field is written. `RETRY_FOR_INVALID` also covers `codes` without `slot`, neither `slot` nor `honorsRetryable`, and a malformed `honorsRetryable`.
- `openAttempt(base?)` from `@telorun/sdk` (with `OpenAttempt.context`, `.repeatable`, `.blockedBy`), the `attempt` member of `InvokeContext`, and the controller protocol messages `Attempt.Open` / `Attempt.Close`: the record of one attempt of a retry loop (`kernel/specs/invocation-contract.md` §4.10).
- `telo.retry.withheld` — a `warn` log event, with `error.type`, `telo.resource.kind`, `telo.resource.name`, `telo.retry.attempt` and `telo.retry.attempts`, written when a retry stopped for the record alone while budget was left.
- `networkFailure` — an SDK function choosing between `ERR_NETWORK_UNREACHABLE` and `ERR_NETWORK_CONNECTION_LOST`; `http-client` alone calls it.
- Codes `ERR_MAIL_NOT_SENT`, `ERR_SMS_NOT_SENT` (marked `retryable: true`; `ERR_*_UNAVAILABLE` now says the outcome is unknown) and `ERR_NETWORK_CONNECTION_LOST` (the connection failed once the request may have been sent); `ERR_NETWORK_UNREACHABLE` is narrowed to name, connection and the client's own certificate check, and marked.
- `notification.id` on `Alerting.Notification` — a required string (`ntf_…`), the notification's own id, the same on every attempt and the `id` `ListNotifications` answers; it is taken from the log entry at delivery, so notifications already queued have it. Anyone invoking an `Alerting.Receiver` directly adds it to the notification they build.
- `ERR_DELIVERY_LEASE_EXPIRED` — in `lastError` and `NotificationFailed.error`: the claim of the last allowed delivery attempt lapsed before its outcome was recorded.
- `Resend.Transport` input `idempotencyKey` (1–256 characters, marked `x-telo-idempotent-input: true`, sent as `Idempotency-Key`).
- `Http.Request` inputs `idempotencyKey` (sent as the `Idempotency-Key` header) and `idempotent` (a boolean the check and the client both read: the author states the call is a read or safe by protocol, e.g. a search or a GraphQL query over POST; the client's `send` takes it as a request member too), and the resource's own fields `url`, `method`, `query`, `headers`, `body`, `bodyEncoding`, `responseType`, `idempotencyKey` and `idempotent`, beneath its `inputs:`.
- `Playwright.HostOperation` is a `Telo.Abstract` marking its host-side codes (`_SESSION_OVERLOADED`, `_SESSION_MISDIRECTED`, `_HOST_OVERLOADED`, `_HOST_UNREACHABLE`, `_JOURNAL_UNAVAILABLE`, `_BROWSER_UNAVAILABLE`); the twenty kinds taking `replay` inherit the `repeated` hazard, and `replay` is marked `x-telo-idempotent-input: { enum: [true] }`.

**Changed**

- `Alerting.Dispatcher` — the alert dispatcher repeats a notification whose outcome is unknown, on purpose and refuses no integration (its loop promises at-least-once delivery, the exception to the attempt record), and hands a notification over at most 8 times, lapsed claims included: a ninth claim no longer calls the receiver and the notification becomes `failed` with `attempts: 8` and `NotificationFailed` with `retrying: false`.
- `Http.Request` input contract — `bodyEncoding` has no `default:` (the controller defaults it to `utf8`), so a baked one holds; `body` also takes a list, and the resource's `inputs:` no longer requires `url` (a request no place gives one fails with `ERR_INPUT_INVALID`).
- Zone attribute `replayed` — requires `repeated` (`ZONE_ATTRIBUTE_INCOMPLETE` when a backend's body lacks it).
- Zone attribute `idempotent` — its description reads "re-executing the zone after a completed execution is observably a no-op; a failed execution may run again" (data entry, spec table, guides).
- `x-telo-violates-zone` — a kind's violations are read as the union along `extends`, so an implementation (`Mail.Smtp`) carries its abstract's mark (`Mail.Transport`) and can never drop it.
- `x-telo-retry-for` — the repeat check reads it too: a policy a kind ties to a slot opens a retry region over that slot (`Queue.Consumer.retry` over the handler).
- `ZONE_ATTRIBUTE_VIOLATED` — also reports a `repeated` violation: a marked call under a step's `retry:` (any `attempts` but a literal `0`, `targets:` steps included), under the invoked resource's own retry field or its client's (`Http.Request.retry`, `retries:`, `Http.Client.retry`), under a consumer's `retry`, or in a slot declaring `repeated`. A kind that marks codes `retryable` is accepted under a retry placed directly on the call or on a stable-key guard around it (at any depth) when the loop honours the marks. It prints the region's reason beside the kind's, lists the fixes, notes a nondeterministic key by name of the impure call, and is reported at the call site when the entry's own modules wrote it, otherwise at the region's source.
- `Queue.Consumer.retry` (`honorsRetryable: true`), `Http.Request.retry` / `.retries` (`honorsRetryable: { unless: /retryOn }`) and `Http.Client.retry` (`honorsRetryable: true`) — their descriptions say a plain retry repeats only the failures the call's kind proves unsent, unless the call is safe, keyed or `idempotent: true`; a `retryOn` on a request that is none of these, under a non-zero budget, is refused by `telo check`.
- `Queue.Consumer.invoke` / `onDead.invoke`, `Durable.Idempotent.steps` and every durable backend's body — declare `repeated` with a reason.
- `Mail.Transport`, `Sms.Transport`, `Http.Request`, `Queue.Enqueue` and `Queue.EnqueueMany` — declare the `repeated` violation (`Mail.Smtp`, `Mail.Capture`, `Sms.Capture`, the provider transports and `QueueSql.TransactionalEnqueue` / `TransactionalEnqueueMany` inherit it). `Mail.Transport` and `Sms.Transport` mark their `_NOT_SENT` code, `Http.Request` marks `ERR_NETWORK_UNREACHABLE`.
- `Http.Request.method` (a stable literal in `GET, HEAD, OPTIONS, TRACE, PUT, DELETE`, falling back to the resource's own `inputs.method`, then its `method`), `Queue.Enqueue`'s `id` and `Queue.EnqueueMany`'s `messages[].id`, `Idempotency.Once.key` and `IdempotencySql.Once.key` carry `x-telo-idempotent-input`.
- `Idempotency.Once` — `throws.inherit: true`, so its body's marked code reaches the loop.
- `ERR_MODEL_UNREACHABLE` — widens to "or the connection was lost"; `anthropic` and `openai` read `ERR_NETWORK_CONNECTION_LOST` as it and pass `idempotent: true` on every request they build; `crawl` and `robots` read it as another cause of an unreachable fetch; `playwright-client` reads it as `ERR_PLAYWRIGHT_OUTCOME_UNKNOWN`; `alerting-http` passes `idempotent: true` for posting alerts; Resend and Twilio read it as `_UNAVAILABLE`.
- `exa`, `kagi` and `tavily` — write `idempotent: true` beside their `method: POST`, because a search is a read.
- The `idempotent` reasons of `Idempotency.Once` and `IdempotencySql.Once` — state that a failed body (for the latter, a rolled-back enclosing transaction) frees the key.

**Removed**

None.

## Vocabulary

+4 −0: `repeated`, `x-telo-idempotent-input`, `retryable` and `honorsRetryable`. Four existing terms change reading: `x-telo-retry-for` is also read by the repeat check and widens to `{ slot?, codes?, honorsRetryable? }`; `x-telo-violates-zone` is read as the union along `extends` (an abstract's mark binds every implementation, so `Mail.Smtp` is checked without declaring anything); `replayed` requires `repeated` (a durable backend body without it is `ZONE_ATTRIBUTE_INCOMPLETE`, one `repeated: <reason>` line to fix); `idempotent` promises a no-op only after a completed execution. Each is a reading change in the zone vocabulary that the zone-attribute readers already own, and shows in the editor through the generic readers named below.

**`repeated` (zone attribute)**

- **Need:** the Problem's manifest — a mail send inside a sequence under `retry: { attempts: 3 }`, and the same send in a queue handler or a durable workflow — cannot be refused without a region named `repeated` for `x-telo-violates-zone` to read. `replayed` promises re-running from a record, and `idempotent` promises a no-op.
- **Cheaper options, and why each loses:** existing attributes promise something else; a module cannot declare an attribute the analyzer reads; widening `replayed` would make a queue consumer claim a journal it does not have.
- **Future uses:** a crawl worker's handler slot, redelivered when a frontier or request lease lapses (a follow-up): `invoke: { x-telo-provides-zone: { repeated: a lapsed lease redelivers the request to another worker } }`.
- **Editor:** the existing generic reader of `x-telo-provides-zone` completes, hovers and draws it; no new work.

**`x-telo-idempotent-input` (annotation)**

- **Need:** `Http.Request` with `method: POST` under a queue consumer must be refused, accepted when `idempotencyKey` is passed, and a `GET` accepted; `Queue.EnqueueMany` with a stable `id` per item must be accepted. The analyzer must know which input clears the hazard, and every place a resource keeps the value a call leaves out (`inputs: { method: POST }`, or `method: POST` on the resource itself), in the order its controller reads them, without naming either kind.
- **Cheaper options, and why each loses:** existing vocabulary has no mark that an input discharges a hazard; a module key is read by nothing generic; a referrer rule (`x-telo-referrer-rules` with `resolveInputs`) can say "a POST without a key" but cannot see a retry or a `repeated` region; an object form on `x-telo-violates-zone` would put a location grammar on the kind's schema root for a fact that belongs to a member of `inputType` (Smithy puts `@idempotencyToken` and `@idempotent` on the member and operation they describe).
- **Future uses:** a third-party payments kind marks its own key input (`requestId: { type: string, x-telo-idempotent-input: true }`) and a safe-valued input (`dryRun: { type: boolean, x-telo-idempotent-input: { enum: [true] } }`), and its calls clear the same way.
- **Editor:** completion and hover come from the built-in schema through the generic schema reader; the form draws no control for it.

**`retryable` (key on a `throws.codes` entry)**

- **Need:** the plain `retry: { attempts: 4 }` on a `Mail.Smtp` step must be accepted and must repeat `ERR_MAIL_NOT_SENT` but never `ERR_MAIL_UNAVAILABLE`; the analyzer and the kernel must tell the two apart.
- **Cheaper options, and why each loses:** `description` is prose no tool reads; an annotation on the schema would list codes away from where they are declared and drift; a list the author writes in the retry policy is boilerplate the contract already fixes and fails open for a code the author does not know; a module key is read by nothing generic.
- **Future uses:** a payments kind marking `ERR_CHARGE_NOT_SUBMITTED`; a webhook kind marking a refused connection; a library's composite declaring its own proven code.
- **Editor:** completion and hover come from the generic built-in schema reader, and a step's `retry` hover lists the codes the call's kind marks (`packages/ide-support`, over the analyzer's effective kind).

**`honorsRetryable` (on `x-telo-retry-for`)**

- **Need:** a queue worker published before this change would pass the check over a guarded send and re-send it on a timeout; the check must know that a loop honours the record.
- **Cheaper options, and why each loses:** a version floor makes the analyzer guess behaviour from a number; assuming every loop honours it is unsafe for a module published earlier; widening `RetryPolicy` is silently ignored by published controllers.
- **Future uses:** any kind that redelivers work to a handler, such as a webhook dispatcher: `retry: { $ref: telo://manifest#/$defs/RetryPolicy, x-telo-retry-for: { slot: /invoke, honorsRetryable: true } }`.
- **Editor:** completion and hover come from the generic built-in schema reader.

## Impact

- **Performance:** one record per retried attempt, and one entry in it per dispatch of a kind that marks codes under a retry; a call outside any retry pays nothing. The check is one walk from each repeated region over the call graph the zone stages already build, and the marked set of a kind is computed once, at registration.
- **Complexity:** one attribute data file with a `requires` line, one ancestor walk in the violation reader, one member annotation reader (two values, two placements) with one effective-value test, two more region sources (the invoked resource's retry field plus one hop to a `use: dependency` resource, and `x-telo-retry-for` read as a retry region), one condition where a guard ends a region, a stable-key verdict that depends on which region opened the walk, one `retryable` reader shared by both analyzers and the kernel, one attempt record in the SDK that every loop (the step engine, the queue consumer, the request and the client) asks the same way, and `Attempt.Open` / `Attempt.Close` in the controller protocol, which the Rust SDK and kernel owe with their first retry loop. About twenty-five hazard declarations, eight mark sites and four `repeated` slot groups, the `replay` hazard on twenty Playwright kinds, and three search-module edits; the `analyzer/rust` twin carries the attribute data, violation inheritance, `retryable` and the annotation readers, while the repeat walk joins its existing zone-walk gap.

## Solution

### What an author gets

A plain `retry:` on a call that is not safe to repeat is legal where the call's kind proves which failures sent nothing, and repeats only those. Everything else stays refused: `telo check` and `telo run` refuse the manifest with `ZONE_ATTRIBUTE_VIOLATED`, naming the region's reason (the step's retry, the queue consumer, the durable region), the kind's reason and the fixes in this order:

1. **The provider's key, or a safe value** — write a stable value at the member marked `x-telo-idempotent-input` (`idempotencyKey`, an enqueue `id`, a literal safe `method`, `idempotent: true`, `replay: true` on a Playwright step). A key repeats every failure, an unknown outcome included.
2. **A guard** — place the call in a slot whose zone provision declares `idempotent` (`Idempotency.Once`, `IdempotencySql.Once`, `Durable.Idempotent`) keyed on a stable value. For a redelivery or a durable re-run it clears the repeat after the guarded body completed. Under a retry that honours the marks a guard that completed is replayed and one that failed passes its body's verdict on, so a marked call it holds is accepted at any depth. `state: in-flight` means "ask again after the claim's time": `defer:` in a queue handler, a `while:` loop around a `Durable.Sleep` in a durable body.
3. **A retry on the call** — for a kind that marks codes `retryable: true`, put `retry:` on the step that makes the call; only a failure after which nothing took effect (`ERR_MAIL_NOT_SENT`) is re-attempted, any other ends the retry and is raised unchanged, with `telo.retry.withheld` logged.
4. **Move the call out of the region, or remove the repeat** — for a retry, set `attempts: 0`.

When a retry region and a redelivery region both enclose the call, the finding names the retry region first. A kind that declares nothing is never refused and never warned about: only kinds that carry a hazard declare it, once, with a reason. Kinds from the hub that declare nothing are unchecked.

`telo run` refuses through the load's analysis, as `ERR_MANIFEST_VALIDATION_FAILED`. At run time the retry loop reads the attempt record: a call to a kind that marks codes is entered as "may have taken effect" before its controller runs and taken back only by a marked code, a value at a marked input, or the completion of a guard around it, and a loop re-attempts only while the record is clean, after `nonRetryable`, cancellation and the budget.

### Examples

**Accepted — a retried mail send; only a send that left nothing is re-attempted:**

```yaml
kind: Telo.Application
metadata: { name: Welcome }
imports:
  Mail: ../../modules/mail
secrets:
  smtpPassword: { env: SMTP_PASSWORD, type: string }
targets:
  - name: welcome
    invoke:
      kind: Mail.Smtp
      host: smtp.example.com
      port: 587
      auth: { user: mailer, pass: !cel "secrets.smtpPassword" }
      from: { name: Example, address: no-reply@example.com }
    inputs: { to: ada@example.com, subject: Welcome, text: Your account is ready. }
    retry: { attempts: 4 }
```

A refused connection or a `4xx` reply (`ERR_MAIL_NOT_SENT`) is tried again; a timeout after the message was handed over (`ERR_MAIL_UNAVAILABLE`), a refusal and an uncoded error end the retry and are raised unchanged. An SMS step through `Twilio.Transport` with `retry: { attempts: 5 }` is the same.

**Refused — a retry around a sequence holding an unguarded send:**

```yaml
kind: Telo.Application
metadata: { name: SignUp }
imports: { Mail: ../../modules/mail, Http: ../../modules/http-client }
secrets:
  smtpPassword: { env: SMTP_PASSWORD, type: string }
targets:
  - name: signUp
    retry: { attempts: 3 }
    invoke:
      kind: Telo.Sequence
      steps:
        - name: send
          invoke:
            kind: Mail.Smtp
            host: smtp.example.com
            auth: { user: mailer, pass: !cel "secrets.smtpPassword" }
            from: no-reply@example.com
          inputs: { to: ada@example.com, subject: Welcome, text: Your account is ready. }
        - name: record
          invoke: { kind: Http.Request, client: { kind: Http.Client, baseUrl: "https://crm.example.com" } }
          inputs: { method: PUT, url: /contacts/ada, body: { welcomed: true } }
```

```console
$ telo check ./telo.yaml
error ZONE_ATTRIBUTE_VIOLATED  telo.yaml › targets[0]
  Mail.Smtp is not safe to repeat: a message already accepted cannot be taken back, so
  a repeat delivers it to the recipients a second time.
  It runs again: the step's `retry` (attempts: 3) repeats the whole Telo.Sequence, and a
  failure after this call comes when it may already have taken effect.
  Fix, in this order: write a stable value at an input that clears it (this kind has
  none); place the call in a guard with a stable key, or put `retry` on the step that calls it,
  where only a failure after which nothing took effect (`ERR_MAIL_NOT_SENT`) is repeated,
  and on each other step that needs one; remove the retry.
```

Putting the send in an `Idempotency.Once` with a stable key, or `retry: { attempts: 3 }` on `send` and on `record`, makes it pass.

**A kind declaring the hazard — `Mail.Transport`, whole (the module's `telo.yaml` document):**

```yaml
kind: Telo.Abstract
metadata:
  name: Transport
  description: >-
    Sends one email: an optional sender, recipients in to, cc and bcc, a reply-to,
    a subject, a plain-text and/or HTML body, extra headers and attachments.
    Returns the message id and which recipients were accepted and rejected; some
    recipients being rejected is a result, not an error. A refused message, one
    that was certainly not sent and one whose outcome is unknown are distinct errors.
extends: Telo.Operation
throws:
  codes:
    ERR_MAIL_REJECTED:
      description: >-
        The server or provider refused the message, its sender, its credentials or
        every recipient. Sending the same message again is unlikely to succeed.
    ERR_MAIL_NOT_SENT:
      retryable: true
      description: >-
        Nothing was sent, for a reason that may pass: the service could not be
        reached, or refused temporarily before accepting the message. Thrown only
        when that is certain.
    ERR_MAIL_UNAVAILABLE:
      description: >-
        The service timed out, dropped the connection or failed after the message may
        have been handed over. Whether it was sent is unknown, so sending it again may
        deliver it twice.
inputType: !ref Message
outputType: !ref SendResult
schema:
  type: object
  x-telo-violates-zone:
    repeated: >-
      a message already accepted cannot be taken back, so a repeat delivers it to
      the recipients a second time
```

`Mail.Smtp` extends it and declares nothing: its violation and its mark are the abstract's. `Sms.Transport` mirrors it with `ERR_SMS_*`.

**What `Http.Request` gains — the marks and the hazard in its definition (`method` stays a free string; its schema root also declares the request's own fields, each typed as in `inputs:`, with `default: GET` on `method`):**

```yaml
# inputType.properties
method:
  type: string
  x-telo-idempotent-input: { enum: [GET, HEAD, OPTIONS, TRACE, PUT, DELETE], defaultAt: [/inputs/method, /method] }
  description: HTTP method. Defaults to GET.
idempotencyKey:
  type: string
  minLength: 1
  x-telo-idempotent-input: true
  description: Sent as the `Idempotency-Key` header; a retry of the same logical request carries the same value.
idempotent:
  type: boolean
  x-telo-idempotent-input: { enum: [true], defaultAt: [/inputs/idempotent, /idempotent] }
  description: States the request is a read or safe to repeat by protocol (a search or GraphQL query over POST).
# schema (beside `client`, `retry` and `inputs`)
x-telo-violates-zone:
  repeated: a transmitted request may have taken effect, so a repeat can do it twice
```

`Http.Request` also marks `ERR_NETWORK_UNREACHABLE` (the name, the connection or the client's own certificate check failed, so nothing was sent) `retryable: true`, and a lost connection is the new `ERR_NETWORK_CONNECTION_LOST`.

A call clears when any marked member holds a stable value (and, for an `enum`, a literal in it): `method: GET`, `method: PUT`, `idempotencyKey: !cel "inputs.messageId"` or `idempotent: true`. The value is the call site's own; else the member's own `default:`, which is in the call before the controller sees it; else what the first `defaultAt` place holding anything holds as written; else, where no place is written, the first of them a schema `default:` fills. So a call that omits `method` is GET, and a resource that writes `method: POST`, in `inputs:` or beside it, is POST. The first value found decides, clearing or not. `enum` compares the literal as written: a lowercase `get` or `method: !cel "inputs.verb"` never clears.

**What the guards gain — the mark on `key` (`Idempotency.Once.inputType.properties.key`; `IdempotencySql.Once.key` is the same):**

```yaml
key:
  type: string
  minLength: 1
  x-telo-idempotent-input: true
  description: The idempotency key: a deterministic id for the logical operation.
```

A guard's `key` is read only to decide whether the guard ends a region; these kinds declare no violation.

**What the queue kinds gain — the mark on the item `id` (`Queue.EnqueueItem.id`, and `Queue.EnqueueMany`'s `messages.items.properties.id`), and the hazard on both kinds:**

```yaml
# Queue.EnqueueItem.properties.id, and Queue.EnqueueMany inputType.properties.messages.items.properties.id
id:
  type: string
  minLength: 1
  x-telo-idempotent-input: true
  description: A repeated id stores nothing on an addressable queue.
# schema of Queue.Enqueue and of Queue.EnqueueMany
x-telo-violates-zone:
  repeated: a message already stored is delivered to a consumer again by a repeat, unless an id lets the queue drop it
```

For `Queue.EnqueueMany` a call clears when `messages` is a literal list whose every element writes a stable `id`, or a stable expression whose element type has `id` required and not nullable.

**A slot that may run again — `Queue.Consumer.invoke`:**

```yaml
invoke:
  x-telo-ref: { kind: Telo.Executable, use: trigger.inbound, inputs: /inputs }
  x-telo-provides-zone:
    noSuspend: >-
      the lease is renewed only while this process runs the handler, so a handler
      that parked would resume after the message was redelivered to another consumer
    repeated: >-
      a lease that lapses mid-handler, a shutdown or a lost lease hands the message to
      another consumer after the handler's effects may already have happened
```

**The attribute's data entry** (`sdk/zone-attributes/repeated.json`), and the line `replayed.json` gains:

```json
{
  "name": "repeated",
  "value": { "type": "string", "minLength": 1 },
  "description": "Execution inside may run again after an earlier execution may already have taken effect, so a call that is not safe to repeat must carry the provider's key or sit in a guard."
}
```

```json
{ "requires": ["repeated"] }
```

**After — a queue handler fixed by a key, a guard and keyed fan-out (a whole application):**

```yaml
kind: Telo.Application
metadata: { name: Receipts }
imports:
  SQLite: ../../modules/sqlite
  Queue: ../../modules/queue-sqlite
  Http: ../../modules/http-client
  Mail: ../../modules/mail
  Idempotency: ../../modules/idempotency
  KvStore: ../../modules/kv-store-sql
variables:
  dbFile: { env: DB_FILE, type: string, x-telo-type: Telo.HostPath, default: ./receipts.db }
secrets:
  smtpPassword: { env: SMTP_PASSWORD, type: string }
targets:
  - !ref appSchema
  - !ref receiptWorker
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.dbFile"
---
kind: Queue.Table
metadata: { name: queueMessages }
table: queue_messages
---
kind: SQLite.Schema
metadata: { name: appSchema }
connection: !ref db
tables: [!ref queueMessages]
---
kind: Queue.Worker
metadata: { name: receiptWorker }
queue:
  kind: Queue.Queue
  connection: !ref db
  schema: !ref appSchema
  table: !ref queueMessages
  name: receipts
  retention: 24h
  messageType:
    kind: Telo.JsonSchema
    schema:
      type: object
      additionalProperties: false
      required: [orderId, email]
      properties: { orderId: { type: string }, email: { type: string } }
timeout: 1m
retry: { attempts: 3 }
defer: !cel "result.inFlight ? duration('30s') : null"
inputs:
  orderId: !cel "message.orderId"
  email: !cel "message.email"
  messageId: !cel "delivery.messageId"
invoke:
  kind: Telo.Sequence
  outputType:
    kind: Telo.JsonSchema
    schema: { type: object, required: [inFlight], properties: { inFlight: { type: boolean } } }
  inputType:
    kind: Telo.JsonSchema
    schema:
      type: object
      required: [orderId, email, messageId]
      properties:
        orderId: { type: string }
        email: { type: string }
        messageId: { type: string }
  steps:
    - name: charge
      invoke:
        kind: Http.Request
        client: { kind: Http.Client, baseUrl: "https://payments.example.com" }
      inputs:
        method: POST
        url: /charges
        idempotencyKey: !cel "inputs.messageId"
      retry: { attempts: 3 }
    - name: notify
      invoke:
        kind: Idempotency.Once
        store: { kind: KvStore.Store, connection: !ref db }
        claimTtl: 30s
        ttl: 24h
        invoke:
          kind: Mail.Smtp
          host: smtp.example.com
          starttls: require
          auth: { user: mailer, pass: !cel "secrets.smtpPassword" }
          from: { name: Example, address: no-reply@example.com }
      inputs:
        key: !cel "inputs.messageId"
        inputs:
          to: { name: Customer, address: !cel "inputs.email" }
          subject: Receipt
          text: Thanks for your order.
    - name: fanOut
      invoke:
        kind: Queue.EnqueueMany
        queue:
          kind: Queue.Queue
          connection: !ref db
          schema: !ref appSchema
          table: !ref queueMessages
          name: followUps
          retention: 24h
          messageType:
            kind: Telo.JsonSchema
            schema:
              type: object
              additionalProperties: false
              required: [orderId]
              properties: { orderId: { type: string } }
      inputs:
        messages:
          - { id: !cel "inputs.messageId + '/archive'", message: { orderId: !cel "inputs.orderId" } }
          - { id: !cel "inputs.messageId + '/review'", message: { orderId: !cel "inputs.orderId" } }
  outputs:
    inFlight: !cel "steps.notify.result.state == 'in-flight'"
```

The POST is accepted because it writes a stable key; the mail send because it is inside `Idempotency.Once`, whose slot declares `idempotent` and whose own `key` is stable; the batch because every item writes a stable `id`. The worker's `retry: { attempts: 3 }` covers the whole sequence: a guard that completed is replayed, so a later step's failure re-attempts without sending the mail again, and a failed guard passes its body's verdict on, so only `ERR_MAIL_NOT_SENT` is re-attempted and a timeout after the message was handed over is dead-lettered with its own code. A message that finds the guard's claim still held (`state: in-flight`) is asked again through `defer:` after the claim's time, without counting an attempt. A reply lost after the SMTP server accepted the message can still send twice once the claim lapses, because SMTP has no provider key; the guard is as durable as its store, and a process-local store would be forgotten by a restart or a second replica.

**Refused — the same handler with the `charge` step's key removed, with `idempotencyKey: !cel "uuidv4()"`, with the guard's `key: !cel "uuidv4()"`, and with the guard removed:**

```console
error ZONE_ATTRIBUTE_VIOLATED  telo.yaml › receiptWorker.invoke.steps[0]
  Http.Request is not safe to repeat: a transmitted request may have taken effect, so
  a repeat can do it twice.
  It runs again: the consumer's `retry` (attempts: 3) on Queue.Worker 'receiptWorker'
  repeats the whole Telo.Sequence, and a failure after this call comes when it may
  already have taken effect.
  `method: POST` does not clear it.
  Fix, in this order: write a literal `method` (GET, HEAD, OPTIONS, TRACE, PUT, DELETE),
  or a stable value at `idempotencyKey` in the call's inputs, or `idempotent: true`
  (where that is true of the call); place the call in a guard with a stable key
  (`Idempotency.Once`), or put `retry` on the step that calls it, where only a failure
  after which nothing took effect (`ERR_NETWORK_UNREACHABLE`) is repeated, and on each
  other step that needs one; set `retry: { attempts: 0 }`.
  With `idempotencyKey: !cel "uuidv4()"` it adds: `idempotencyKey` is not stable:
  `uuidv4()` is nondeterministic, so a repeat computes a different value; derive it
  from a stable input (`inputs.<…>`, an id the caller passes).

error ZONE_ATTRIBUTE_VIOLATED  telo.yaml › receiptWorker.invoke.steps[1]
  Mail.Smtp is not safe to repeat: a message already accepted cannot be taken back, so
  a repeat delivers it to the recipients a second time.
  It runs again: the consumer's `retry` (attempts: 3) on Queue.Worker 'receiptWorker'
  repeats the whole Telo.Sequence, and a failure after this call comes when it may
  already have taken effect.
  Fix, in this order: write a stable value at an input that clears it (this kind has
  none); place the call in a guard with a stable key, or put `retry` on the step that
  calls it, where only a failure after which nothing took effect (`ERR_MAIL_NOT_SENT`)
  is repeated, and on each other step that needs one; set `retry: { attempts: 0 }`.
```

A provider key such as `idempotencyKey: !cel "uuidv4()"` at a top-level retried step's own `inputs:` is accepted: a step's retry reuses the inputs it evaluated once, and at a step of a `replayed` body they are recorded, unless the step sits in a slot declaring `atomic`, `idempotent` or `replayed` of its own. With the guard's `key: !cel "uuidv4()"` the redelivery is refused as well: every redelivery claims a fresh key and the guard dedupes nothing.

**Refused — a batch with one `id` missing:**

```console
error ZONE_ATTRIBUTE_VIOLATED  telo.yaml › receiptWorker.invoke.steps[2]
  Queue.EnqueueMany is not safe to repeat: a message already stored is delivered to a
  consumer again by a repeat, unless an id lets the queue drop it.
  It runs again: the queue handler is redelivered after its effects may already have
  happened.
  messages[1] writes no `id`. Write a stable `id` in every item, or place the call in
  a slot that declares `idempotent`.
```

**The retried-step cases — a GET, a read over POST, and a resource that bakes its method (a whole application):**

```yaml
kind: Telo.Application
metadata: { name: Lookups }
imports:
  Http: ../../modules/http-client
targets:
  - invoke: { kind: Http.Request, client: { kind: Http.Client, baseUrl: "https://api.example.com" } }
    inputs: { method: GET, url: /status }
    retry: { attempts: 3 }
  - invoke: { kind: Http.Request, client: { kind: Http.Client, baseUrl: "https://search.example.com" } }
    inputs: { method: POST, url: /query, idempotent: true, body: { q: telo } }
    retry: { attempts: 3 }
  - invoke:
      kind: Http.Request
      client: { kind: Http.Client, baseUrl: "https://shop.example.com" }
      inputs: { method: POST, url: /orders }
    inputs: { body: { sku: abc } }
    retry: { attempts: 3 }
```

```console
error ZONE_ATTRIBUTE_VIOLATED  telo.yaml › targets[2]
  Http.Request is not safe to repeat: a transmitted request may have taken effect, so
  a repeat can do it twice.
  It runs again: the step's retry (attempts: 3) repeats it after an attempt that may
  already have taken effect.
  The resource bakes `method: POST`, which does not clear it. Write a stable value at
  `idempotencyKey`, or set `idempotent: true` (in the step's `inputs:` or baked into the
  resource) if the call is a read; or place it in a slot that declares `idempotent`;
  or remove the retry.
```

The first two steps are accepted: a literal safe method, and a read stated with `idempotent: true`.

**Refused — a durable workflow sending mail without a key or guard (a whole application):**

```yaml
kind: Telo.Application
metadata: { name: Onboarding }
imports:
  Journal: ../../modules/durable-journal-file
  Mail: ../../modules/mail
variables:
  journalDir: { env: JOURNAL_DIR, type: string, x-telo-type: { name: Telo.HostPath, entry: directory }, default: .telo/durable }
secrets:
  smtpPassword: { env: SMTP_PASSWORD, type: string }
targets:
  - !ref onboard
  - !ref resumer
---
kind: Journal.Workflow
metadata: { name: onboard }
journal: { kind: Journal.Journal, directory: !cel "variables.journalDir" }
runId: !cel "'onboard-ada'"
steps:
  - name: sendWelcome
    invoke:
      kind: Mail.Smtp
      host: smtp.example.com
      starttls: require
      auth: { user: mailer, pass: !cel "secrets.smtpPassword" }
      from: { name: Example, address: no-reply@example.com }
    inputs: { to: ada@example.com, subject: Welcome, text: Hello }
---
kind: Journal.Resumer
metadata: { name: resumer }
workflow: !ref onboard
```

```console
error ZONE_ATTRIBUTE_VIOLATED  telo.yaml › onboard.steps[0]
  Mail.Smtp is not safe to repeat: a message already accepted cannot be taken back, so
  a repeat delivers it to the recipients a second time.
  It runs again: a durable run re-runs the step in flight after a crash, which may be
  after the send was accepted.
  Place it in a slot that declares `idempotent` (Idempotency.Once keyed on a stable
  value; on `in-flight`, sleep for the claim's time and ask again) — it clears only a
  repeat after the guarded body completed.
```

**After — the durable workflow with the send guarded and `in-flight` waited out (a whole application):**

```yaml
kind: Telo.Application
metadata: { name: Onboarding }
imports:
  Journal: ../../modules/durable-journal-file
  Mail: ../../modules/mail
  Idempotency: ../../modules/idempotency
  KvStore: ../../modules/kv-store-sql
  SQLite: ../../modules/sqlite
variables:
  journalDir: { env: JOURNAL_DIR, type: string, x-telo-type: { name: Telo.HostPath, entry: directory }, default: .telo/durable }
  dbFile: { env: DB_FILE, type: string, x-telo-type: Telo.HostPath, default: ./onboarding.db }
secrets:
  smtpPassword: { env: SMTP_PASSWORD, type: string }
targets:
  - !ref onboard
  - !ref resumer
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.dbFile"
---
kind: Idempotency.Once
metadata: { name: welcomeOnce }
store: { kind: KvStore.Store, connection: !ref db }
claimTtl: 30s
ttl: 30d
invoke:
  kind: Mail.Smtp
  host: smtp.example.com
  starttls: require
  auth: { user: mailer, pass: !cel "secrets.smtpPassword" }
  from: { name: Example, address: no-reply@example.com }
---
kind: Journal.Workflow
metadata: { name: onboard }
journal: { kind: Journal.Journal, directory: !cel "variables.journalDir" }
runId: !cel "'onboard-ada'"
steps:
  - name: sendWelcome
    invoke: !ref welcomeOnce
    inputs:
      key: onboard-ada/welcome
      inputs: { to: ada@example.com, subject: Welcome, text: Hello }
  - name: waitForClaim
    while: !cel "steps.sendWelcome.result.state == 'in-flight'"
    maxIterations: 10
    do:
      - name: pause
        invoke: { kind: Journal.Sleep, for: 30s }
      - name: sendWelcome
        invoke: !ref welcomeOnce
        inputs:
          key: onboard-ada/welcome
          inputs: { to: ada@example.com, subject: Welcome, text: Hello }
  - name: stillHeld
    if: !cel "steps.sendWelcome.result.state == 'in-flight'"
    then:
      - name: fail
        throw: { code: ERR_WELCOME_IN_FLIGHT, message: The welcome send stayed claimed; resume the run later. }
---
kind: Journal.Resumer
metadata: { name: resumer }
workflow: !ref onboard
```

The guard clears only a redelivery after the send completed; a crash mid-send that outlasts the claim can still send twice, and only a provider key closes that.

**Refused — a durable backend body that declares `replayed` without `repeated`, and a malformed mark:**

```console
error ZONE_ATTRIBUTE_INCOMPLETE  modules/acme-durable/telo.yaml › Workflow.steps
  The slot declares `replayed` but not `repeated`: a body that is re-run from a record
  is also run again after an earlier run may have taken effect. Declare `repeated`
  beside it, with a reason.

error SCHEMA_VIOLATION  modules/acme/telo.yaml › Charge.inputType.properties.method.x-telo-idempotent-input
  `x-telo-idempotent-input` is `true` or `{ enum, defaultAt? }`; `{ enum: GET }` is not
  a list.
```

**On the wire**, a call that writes `idempotencyKey` sends it as the standard header, the same value on every repeat:

```http
POST /charges HTTP/1.1
Host: payments.example.com
Idempotency-Key: 01J9Z-ord-77
```

### The repeat check

Retry regions, which repeat a call after it failed:

1. A step's `retry:` whose `attempts` is anything but a literal `0`; a computed budget counts as retrying. The step grammar, `targets:` steps included.
2. The invoked resource's own retry field, or its dependency's (see "A kind's own retry").
3. A policy a kind ties to a slot with `x-telo-retry-for` (`Queue.Consumer.retry` over the handler), under the same budget rule.

Redelivery and re-run regions, which repeat a call after it may have completed:

4. A slot whose zone provision declares `repeated` (a queue handler's `invoke` and `onDead.invoke`, a durable body, `Durable.Idempotent.steps`).

The walk follows `call` edges, as the other zone walks do. A nested slot declaring `idempotent` (a guard) ends a redelivery or re-run region for what it contains, at any depth, when its holder's call is cleared by the holder's own marks (`Idempotency.Once.key`, `IdempotencySql.Once.key`) or the holder has none; a guard whose key is nondeterministic ends nothing, because every redelivery claims a fresh key. It ends a retry region only through the marked codes: a retry fires only after a failure and a failed guard body frees its key, so a retry that honours the marks accepts a marked call the guard holds, at any depth, because a guard that completed is replayed and one that failed passes its body's verdict on; a guard holding a call of a kind that marks nothing (`Queue.Enqueue` without an `id`) leaves it refused. A slot declaring both `idempotent` and `repeated` (`Durable.Idempotent`) ends nothing: its contents are still checked. A `while:` loop is not a region.

A call is flagged when the kind it invokes declares `x-telo-violates-zone: { repeated }` (read as the union along `extends`) and no marked member clears it. The verdict is per dispatch site — a step, a slot edge, a template `inputs:` sibling — so one resource called with GET at one step and POST at another is refused only at the POST. A marked member clears when its value — the call site's own, else the member's own `default:`, else the callee's at the first `defaultAt` place holding anything as written (on the resource, or handed on by the `base:` mapping building it; `null` and an expression count, and clear nothing), else at the first place a schema `default:` fills — is **stable**; for `{ enum }` the value is also a literal in it. A value is stable when its type has no `null` member and the reader behind `DURABLE_NONDETERMINISM` does not refuse its expression (a nondeterministic function, an unresolved module call, `clock`); nothing else is traced, so `inputs.*`, `variables.*`, `secrets.*`, a slot binding such as `delivery` and a constant are stable. Outside a `replayed` region a key that reads `steps.*` or `resources.<name>.status` is not stable: the region recomputes it on every run, so a created id or a `uuidv4()` taken in an earlier step would change on redelivery; the note names the root and proposes `inputs.<…>`. A step's own `inputs:` are stable for that step's own retry (a `steps.*` read there ran once, outside the region), and inside a `replayed` region (evaluated once and journaled) as long as the record covers the step: the walk from a `replayed` slot starts recorded and stops being so, for good, where it enters a slot declaring `atomic`, `idempotent` or `replayed`, beneath which the full list above applies; a value written anywhere but a step's own `inputs:` while recorded (a template body's `inputs:`, a slot's argument map on a resource) is evaluated on every run, so only a `steps.*` read is stable there; none is stable for any other repeat. A call must be cleared for every enclosing region that no guard ended, each region judging stability by its own rule: a `steps.*` key at a retried step's own `inputs:` inside a queue handler is stable for the step's retry and recomputed by the redelivery, so it is refused; a `Durable.Idempotent` body inside a `replayed` workflow is its own `repeated` region, where `steps.*` is not stable. A `defaultAt` pointer that crosses an absent object reads it as empty, so a schema `default:` beneath it applies once no place is written: a resource writing no `method` anywhere and a call omitting it is GET. For a mark on list items, a call is cleared when the list is a literal whose every element writes the member, or an expression whose element type has it required and not nullable. A mark placed anywhere else clears nothing, which refuses: the safe direction. A kind with a template or step body that writes the mark is read like any other; its body is walked as well.

A retry that honours the marks (a step's `retry:`, `Queue.Consumer.retry`, a request's or client's own) accepts a call of a kind with retryable codes that is not cleared when all of these hold: the call is the retried dispatch itself, or sits in a stable-key guard at any depth (a slot declaring `idempotent` and neither `repeated` nor a required enclosing `atomic` zone opened outside what is retried), and no value that may change between attempts stands at a `true` mark. A call unguarded inside a sequence or a template body stays refused, because the retry would end at the send and leave every step after it uncovered. `IdempotencySql.Once` is accepted when the transaction is opened inside what is retried, refused when it encloses the retry.

The finding is the existing `ZONE_ATTRIBUTE_VIOLATED`, reported at the call site when the entry's own modules wrote it and otherwise at the region's provider or step. A process restart or a second replica re-running `targets:` is not a region; Telo cannot see the deployment.

### What a guard promises

A consumer's `retry` budget also counts the attempt of a claim whose lease had lapsed (a crashed worker), so a worker with `retry: { attempts: 0 }` dead-letters a crashed worker's message instead of redelivering it to the guarded handler; the handler is still re-run by `defer:` and by a shutdown or lost-lease handback, which are not counted as attempts, and an operator requeues a dead-lettered send. The docs and the diagnostic say so. `onDead.invoke` is a redelivery region that a guard ends. It runs again for as long as it fails: a guarded alert that was sent is replayed, so a later step's failure runs the sequence again; an alert proved unsent runs again; when the alert's outcome is unknown the worker logs `telo.retry.withheld` and marks the message dead under the failure that killed it, so the alert goes last.

`Idempotency.Once` and `IdempotencySql.Once` keep freeing the key when their body fails: a transient failure inside the body (a database blip, an SMTP 4xx, a rate limit) leaves the key free for whoever runs the send next. A plain `retry:` on the guarded send then repeats the failures the kind marks (`ERR_MAIL_NOT_SENT`) and ends at the others, which a person judges. What a guard clears is a repeat that follows the guarded body's completion. A failure after the effect, such as a timeout after the provider accepted it, is closed only by the provider's key. Their `idempotent` reasons and docs say so, and that the guarantee is only as durable as the store they use; `IdempotencySql.Once` also says a rollback of its transaction frees the key. `Idempotency.Once` is at-most-once: a caller that arrives while another holder's claim is live gets `state: in-flight` and the body did not run, so `in-flight` means ask again after the claim's time: `defer:` in a queue handler, a `while:` loop around `Durable.Sleep` in a durable body. A mail send inside `IdempotencySql.Once` is accepted by the check; its docs send non-database effects to `Idempotency.Once`. The reworded `idempotent` description reaches `DURABLE_NONDETERMINISM`'s rationale and docs; its verdicts do not change.

### A kind's own retry

A dispatch to a kind that declares the `repeated` violation also counts as repeated when the invoked resource carries a retry budget: a field built from the shared `RetryPolicy` fragment, or its deprecated `retries:` count (the reader `LIVE_VALUE_RETRIED` uses), and, when the resource writes none, the same field on a resource it holds through a `use: dependency` slot — for `Http.Request`, its `client`. A literal `0` or no budget means no retry; a computed budget counts. One retry gets one verdict wherever it is written — a step, a resource, a client or a consumer — and the run agrees with the check.

| The request is | Re-attempted by its own `retry` / `retries`, its client's or a step's |
|---|---|
| safe (GET, HEAD, OPTIONS, TRACE, PUT, DELETE), keyed with `idempotencyKey`, or `idempotent: true` | every failure, as before |
| anything else | only `ERR_NETWORK_UNREACHABLE`; never a status, a timeout, a proxy failure or `ERR_NETWORK_CONNECTION_LOST` |

The rule lives in the client's `send`, so every sender gets it, and the request member `idempotent` is forwarded by `Http.Request`. `retryOn` written on a request that is neither safe nor keyed, under a non-zero budget, is refused by `telo check` (`honorsRetryable: { unless: /retryOn }`); when it slips past the check the run ignores it and logs. `ERR_HTTP_PROXY_FAILED` stays unmarked: it can follow a redirect hop that was already sent. A GET redirected to a dead host keeps `ERR_NETWORK_UNREACHABLE`; a call that is not safe or keyed never raises it once something may have gone out. Senders that build their own repeatable POST (`anthropic`, `openai` for every request, `alerting-http` for posting alerts, `playwright-client` for calls that do not change the page) pass `idempotent: true`, or their model retries on a 429 or a 5xx would stop; `crawl`, `robots` and `prometheus` send GETs. A kind that declares no violation (`Ai` models) is unaffected, and so is the `Http.Request` a model reaches through a `use: call` slot that has no `inputs:` pointer: the controller builds that POST in code, so the holder's own declaration speaks for it, as for a `detached` dispatch. A resource's own budget is read in one order, by the check and the `Http.Request` controller alike: its `retry.attempts`; else its `retries`, `0` included; else none under a `retry` with no `attempts`; else, writing neither, the dependency's in the same order. `LIVE_VALUE_RETRIED` reads the resource's own fields in that order, so `retry: { attempts: 0 }` beside `retries: 3` no longer reports it, and otherwise keeps its own behaviour. A client-level retry shown above a POST that sets `retry: { attempts: 0 }` is off for that request. A dependency's retry is honoured only when its field and the callee's field of the same name both declare `honorsRetryable`.

### What declares

- **The violation:** `Mail.Transport` (`Mail.Smtp`, `Mail.Capture` and mail-resend's `Transport` inherit it; SMTP takes no key, Resend takes `idempotencyKey`), `Sms.Transport` (`Sms.Capture` and sms-twilio's `Transport` inherit it), `Http.Request`, `Queue.Enqueue` and `Queue.EnqueueMany` (the `QueueSql.TransactionalEnqueue` kinds inherit both the hazard and the `id` mark).
- **`repeated` slots:** `Queue.Consumer.invoke` and `onDead.invoke`; every durable backend body, beside its `replayed`; `Durable.Idempotent.steps`.
- **Marked codes (`retryable: true`):** `ERR_MAIL_NOT_SENT` on `Mail.Transport`, `ERR_SMS_NOT_SENT` on `Sms.Transport`, `ERR_NETWORK_UNREACHABLE` on `Http.Request`, and on the abstract `Playwright.HostOperation` its six host-side codes, whose twenty `replay` kinds carry the hazard and mark `replay` with `x-telo-idempotent-input: { enum: [true] }` (the default `replay: true` is neither refused nor changed; `replay: false` with a plain `retry:` is the one-shot click). Not marked, because the call may have acted or fails the same way: `_OPERATION_FAILED`, `_OUTCOME_UNKNOWN`, `_CONTENT_TOO_LARGE`, `_SESSION_LOST` and the refusals. `Queue.Enqueue` and `EnqueueMany` mark nothing: a store reports failure by throwing and has no "not stored" answer, and the `id` is honoured by every shipped queue and also covers a lost answer.
- **Marks:** `Http.Request.method`, `idempotencyKey` and `idempotent`; `Idempotency.Once.key`, `IdempotencySql.Once.key`; `Queue.Enqueue`'s `id` and `Queue.EnqueueMany`'s `messages[].id`. An `id` clears on any queue: every shipped queue is a `Queue.AddressableQueue`, and the queue docs state that a queue honouring ids must be addressable; a library taking `{ kind: Queue.Queue }` as a resource input constrains it to `Queue.AddressableQueue`.
- **Deliberately unmarked:** `Fs` (every write replaces whole), `Ai`, `Broadcast.Publish` (a duplicate hint is harmless; its `replayed` violation is untouched), telemetry kinds, in-store operations (api-key, session, identity, authz, graph, kv, ai-conversation), kinds decided by text (sql, shell, mcp-client tool calls), `Telo.Sequence`, `Telo.Value`, `Telo.OpenUrl`, and the crawl slots (a follow-up, once the attribute exists). A transaction of inserts retried on a serialization failure stays accepted; one holding `QueueSql.TransactionalEnqueue` needs an `id` on the enqueue, because the transaction may commit and a later step fail, so the retry would enqueue again (with an `id` the queue drops it).
- **Process:** the Node and Rust analyzers read the same attribute entries, violation inheritance and annotation from one shared vector set. The repeat walk joins the existing zone-walk gap in the Rust analyzer, so until that gap closes the check runs on the Node analyzer only: `telo run` on a Rust kernel does not refuse what the Node analyzer refuses, and `docs/extend/` says so. The attempt record never crosses the controller ABI: the kernel keeps it and the controller protocol carries `Attempt.Open` / `Attempt.Close` with an attempt id on callbacks, which the Rust SDK and kernel owe with their first retry loop. A hazardous call behind a `detached` dispatch inside a repeated region is not followed, and a `use: call` slot edge with no `inputs:` pointer is not judged.

### Durable workflows

A durable region journals completed steps and re-runs only the step in flight at a crash. That is at-least-once for an activity, so a mail send in a durable workflow without a key or guard is refused. The fixes are the provider's key where there is one, or a guard (`Idempotency.Once` keyed on a stable input) with the `in-flight` loop shown below: a crash mid-send that the resumer recovers within the claim's time finds its own dead claim held, and a throw there would settle the run as failed, so the body waits (`while:` around `Durable.Sleep`, spelled `Journal.Sleep` under the journal alias) and asks again. A `retry:` directly on the guarded send step, or around a sequence holding the guarded send, repeats only a failure after which nothing was sent (`ERR_MAIL_NOT_SENT`, `ERR_SMS_NOT_SENT`); a durable step retry is never journaled with its record, since a due time is journaled only after the loop decided to re-attempt and an attempt cut off by a crash is the re-run.

## Verify

`telo check` and `telo run` both refuse:

- a retry around a `Telo.Sequence` holding an unguarded mail send, with a send inside the sequence that is guarded by a key `uuidv4()`; a mail send in a queue handler and in a durable workflow without a guard;
- an implementation of `Mail.Transport` that declares no violation of its own (the abstract's mark is inherited);
- an unkeyed POST under a queue consumer; a POST whose `method` is `!cel "inputs.verb"`, whose resource bakes `method: POST` while the call omits it, or whose `idempotencyKey` is `uuidv4()`, `now()` or nullable;
- a guard keyed `uuidv4()` around a mail send, and a key read from `steps.*` in a queue handler or a `Durable.Idempotent` body;
- a `Queue.Enqueue` without an `id`, in a guard or not, under a retry; and a batch with one `id` missing or a list expression calling `uuidv4()`;
- a `replayed` body without `repeated` (`ZONE_ATTRIBUTE_INCOMPLETE`), and `retryable: true` on a definition whose chain declares no `repeated` (`THROWS_RETRYABLE_INVALID`, `ERR_THROWS_RETRYABLE_INVALID` at registration);
- a mail send inside `Durable.Idempotent` without a guard;
- `retryOn` on an unkeyed POST under a non-zero budget, written on the request or its client;
- `IdempotencySql.Once { mail }` under a retry whose transaction is opened outside what is retried.

Both accept:

- a plain `retry: { attempts: 4 }` directly on a `Mail.Smtp` step, an SMS step and a Playwright step with `replay: false`;
- the same retry around a sequence whose send is inside `Idempotency.Once` with a stable key, on a step and on a `Queue.Worker`, and around `Idempotency.Once { mail }` itself; `IdempotencySql.Once { mail }` with the transaction opened inside the retried sequence;
- GET, PUT and DELETE written at the call, GET by omission, and a resource that bakes `method: GET`;
- a POST with `idempotencyKey`, and a POST with `idempotent: true`; an unkeyed POST under its own, its client's or a step's retry;
- a `Queue.Enqueue` with a stable `id`, and a literal `Queue.EnqueueMany` whose items all write one, in a queue handler;
- the Receipts application with `retry: { attempts: 3 }`, and the durable After;
- `attempts: 3` around a keyed POST and around an `id`'d enqueue; `QueueSql.TransactionalEnqueue` inside `IdempotencySql.Once` under queue redelivery; `retry:` around a `Sql.Transaction` of inserts;
- keys written as `inputs.messageId`, `delivery.messageId` at a worker's `inputs:` and `variables.k`, and `steps.a.result.id` at a step's own `inputs:` under its own retry or inside a `replayed` region; the same `uuidv4()` key at a top-level retried step's own `inputs:`.

At run time, against a transport that counts sends and a counting server:

- under a plain `retry: { attempts: 3 }` a fake transport is called four times when it always throws `ERR_MAIL_NOT_SENT`, and once for `ERR_MAIL_UNAVAILABLE`, `ERR_MAIL_REJECTED`, an uncoded error, and a success that arrives after the step's `timeout:`; each but `ERR_MAIL_REJECTED` logs `telo.retry.withheld`;
- an unkeyed POST under `retry: { attempts: 2 }` reaches a counting server once when it answers 503 or drops the connection and is re-attempted when the port is closed, for the step, request and client forms; a keyed POST to a server answering 503 is received three times with the same `Idempotency-Key`; a model answering 429 under a step `retry:` is still called again;
- a `replay: false` click is re-attempted after `ERR_PLAYWRIGHT_SESSION_OVERLOADED` and not after `ERR_PLAYWRIGHT_OUTCOME_UNKNOWN`; a default click behaves as before;
- a keyed Resend send that times out is repeated with the same key; a worker with `retry: { attempts: 3 }` over [guarded mail, step failing once] sends one mail and completes on attempt 2; a guarded mail that completes before the attempt passes its `timeout` is sent once; `ERR_CLAIM_LOST` after a completed send is not re-attempted;
- `onDead` over [guarded alert, step failing twice] sends one alert and runs the step three times; a guarded alert ending in `ERR_MAIL_UNAVAILABLE` sends once, logs one `telo.retry.withheld` and leaves the message dead under the handler's code;
- a published `http-client` on the new kernel still retries a reset.

Further checks:

- A resource called with GET at one step and POST at another is refused only at the POST step under a repeat.
- An undeclared third-party kind under retry reports nothing.
- `telo check` refuses a retry that is not honoured by a queue consumer kind declaring no `honorsRetryable` over a guarded send; the current `Queue.Worker` is accepted.
- A message handed back by `defer:` or a shutdown handback after a completed `Idempotency.Once` replays; after a failed body the key is free and it runs again.
- A malformed `x-telo-idempotent-input` value is a `SCHEMA_VIOLATION` of the built-in schema.
- An Anthropic or OpenAI model under a step's `retry:` or in a queue handler passes `telo check`.
- `tests/check-run-agreement.yaml` has a row for each refusal; both analyzers pass the shared vector set for the attribute entries, violation inheritance, the annotation and the retryable set.

## Delivery obligations

- `telo release floor` for every module that adopts the new surface, and release fragments through `telo release add`.
- The execution-zones spec gains `repeated` and the `replayed` requirement (§4.1.1 attribute table), the guard-ends-region rule and violation inheritance along `extends` (§4.3), and the step-retry region; the spec says in §4.1 and §4.3, and the `repeated` data entry's description says, that `repeated` states a fact about its contents rather than a guarantee, and that its violation is discharged by a stable value at a marked member or a nested `idempotent` slot (unlike `noSuspend`, whose violation is a property of the kind however it is configured); the `idempotent` entry, spec row and guides carry the reworded promise; the `analyzer/nodejs` guide gains the annotation.
- `docs/extend/execution-zones.md` and the hub guides list that `replayed` now requires `repeated`; a `docs/extend/` guide covers declaring a hazard, a mark and a guard, that a request's and a client's own `retry` are judged like a step's, that a guard clears a retry only through the marked codes (a completed guard is replayed, a failed one passes its body's verdict on), that `state: in-flight` means ask again (`defer:` in a queue handler, a `while:` loop around `Durable.Sleep` in a durable body, a hand-written `while:` is not a region), that a consumer's plain `retry:` repeats only the failures a kind marks and covers a sequence whose send is in a guard, that `onDead.invoke` re-runs cannot be turned off so a keyless alert there can repeat after a failed send, and that a key built from `delivery.attempt` is not a stable key, what a guard does not promise, and the Rust limit.
- Every in-repo `examples/`, `starters/`, `blueprints/` and `tests/` manifest is checked with `telo check` (`pnpm run check:examples` covers the examples) and fixed or given a key, `idempotent: true` or a guard where the new refusal reaches a send, an unkeyed POST or an id-less enqueue under a repeat.
- The built-in schema models the annotation's value shape (`true` or `{ enum, defaultAt? }`, `defaultAt` a pointer or a non-empty list of distinct ones).
- The `run` fixtures `retried-live-target.yaml` and `retried-live-legacy.yaml` (POSTs under a retry) each write a literal `idempotencyKey` so they keep testing only `LIVE_VALUE_RETRIED`, and a client-level retry fixture is added to its test; the `LIVE_VALUE_RETRIED` diagnostics row stays as it is.
- `exa`, `kagi` and `tavily` each get a fragment and a measured floor; the `http-client` module docs and the primer's retry paragraphs state the table of which requests a retry repeats.
- A benefits-ledger entry: duplicate-effect protection and safe retries.
- The migration to the new codes names what breaks when an app takes the new module version: an exhaustive `catches:` over a mail, SMS or HTTP call reports `UNCOVERED_THROW_CODE` until it names the new code, `nonRetryable: [ERR_NETWORK_UNREACHABLE]` no longer matches a reset, a third-party transport that never throws `_NOT_SENT` is attempted once, a module sending its own POST through a client loses status and timeout retries until it passes `idempotent: true`, and `replay: false` on a Playwright step inside a queue handler, a durable body or a retried composite is refused. The SDK's `networkUnreachable` and `fetchOrThrow` keep their meaning, so a published `http-client` on a newer kernel is unaffected.
- The authoring-agent primer, and the hub guides the change touches.
- Module docs and READMEs updated with each module's change; the queue docs state the per-item mark rule, that an id is honoured only by an addressable queue, and that `retention` must cover the redelivery window of whatever enqueues with an id; the containment walk enters templated kinds' bodies if it does not already.

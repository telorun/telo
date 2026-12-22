---
status: draft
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
    modules/oauth-client,
    modules/alerting-http,
    modules/prometheus,
    modules/robots,
    modules/queue,
    modules/queue-sql,
    modules/mail,
    modules/sms,
    modules/channel,
    modules/crawl,
  ]
refinement: not-ready
---

# Repeat safety

## Problem

Telo repeats work in several places: a step's `retry:`, a queue consumer that is redelivered a message, a durable region that re-runs its body after a crash. Nothing says whether the work being repeated is safe to repeat. A mail send, an SMS, an HTTP POST and a read all look the same to the analyzer, so a manifest that sends the same email twice passes `telo check` and runs.

Example: a step sends a notification mail and carries `retry: { attempts: 3 }`. The SMTP server accepts the message, the connection times out before the reply, the step retries, and the recipient gets two. The same happens when that step sits in a queue handler and the lease lapses, or in a durable workflow that crashed mid-step.

## Constraints

None.

## Surface

**Added**

- `repeated` — a zone attribute (its value is a reason): execution inside the slot may run again after an earlier execution may already have taken effect.
- `endedBy` and `through` — keys of a zone-attribute data entry. `endedBy` lists attribute names: a nested slot declaring any of them ends the region and its body is outside it (validated like `requires`: every name declared, no self-reference). `through` lists the `x-telo-ref` `use` values the region's walk follows (default `[call]`, must contain `call`, may add only dispatching uses such as `detached`). `repeated` writes `endedBy: [idempotent]` and `through: [call, detached]`.
- `x-telo-violates-zone: { repeated: <reason> }` and its object form `{ repeated: { reason, unless: { at, enum } } }` — a kind whose own call is not safe to repeat; `unless` clears it when the call's value at `at` is one of `enum`. `at` is a location, or an ordered list of them, the first holding a value winning. A location is a bare pointer into the kind's configuration (traversed as `x-telo-requires-zone`'s `key` is, and it may cross a `!ref`), or `{ inputs: /<pointer> }` into the call's inputs (as `x-telo-ref`'s `passes` spells it); the `{ inputs }` form exists on `at` only, never on a zone `key`.
- `x-telo-idempotency-key: true` — on a text member of a kind's `inputType`, or of the items of a direct array member of `inputType` (one level only): the input carries the provider's idempotency key; a call supplying a value there clears a `repeated` violation. Its object form `x-telo-idempotency-key: { honoredBy: { at, kind } }` clears it only when the resource at `at` is, along `extends`, an instance of `kind` (a key whose dedupe only some backends honor).
- Diagnostics `IDEMPOTENCY_KEY_VOLATILE` (error: a marked key is computed from a nondeterministic value at a site a repeat evaluates again) and `IDEMPOTENCY_KEY_INVALID` (error: the mark is on any other place, or `honoredBy` is malformed), the latter with `ERR_IDEMPOTENCY_KEY_INVALID` as its registration-time twin.
- `Http.Request` input `idempotencyKey` — sent as the `Idempotency-Key` header.
- Option `idempotent` on an `Http.Client` `send` (the client contract) — the sending module states that its request is safe to repeat by protocol.
- Log event `http.client.retry.declined` (`warn`) — written when `send` declines a re-send.

**Changed**

- Zone attribute `replayed` — requires `repeated` (`ZONE_ATTRIBUTE_INCOMPLETE` when a backend's body lacks it).
- Zone attribute `idempotent` — its description reads "re-executing the zone after a completed execution is observably a no-op; a failed execution may run again" (data entry, spec table, guides).
- `ZONE_ATTRIBUTE_VIOLATED` — also reports a `repeated` violation: a marked call under a step's `retry:` (any `attempts` but a literal `0`, `targets:` steps included) or in a slot declaring `repeated`. It prints the region's reason beside the kind's, lists the fixes, and is reported at the call site when the entry's own modules wrote it, otherwise at the region's source.
- Violations are read as the union along `extends`: an implementation never drops its abstract's mark.
- `Queue.Consumer.invoke` / `onDead.invoke`, every crawl slot whose provision names a frontier or request lease, `Durable.Idempotent.steps` and every durable backend's body — declare `repeated` with a reason.
- `Mail.Transport`, `Sms.Transport`, `Http.Request`, `Queue.Enqueue`, `Queue.EnqueueMany` and `Channel.SendLine` — declare the `repeated` violation (`Mail.Smtp`, `Mail.Capture`, `Sms.Capture`, the provider transports and `QueueSql.TransactionalEnqueue` / `TransactionalEnqueueMany` inherit it). `Http.Request` carries the `unless` form over `method`.
- `Http.Request.idempotencyKey`, `Idempotency.Once.key` and `IdempotencySql.Once.key` carry `x-telo-idempotency-key: true`; `Queue.Enqueue`'s `id` and `Queue.EnqueueMany`'s `messages[].id` carry it with `honoredBy` the `Queue.AddressableQueue` at `queue` (the `QueueSql` enqueues inherit it).
- `Http.Request` and `Http.Client.retry` — a failed attempt is retried by outcome (below): today every method is re-sent on every `retryOn` status and both network codes; afterwards an unkeyed POST is no longer re-sent after a timeout or a 5xx.
- The `idempotent` reasons of `Idempotency.Once` and `IdempotencySql.Once` — state that a failed body (for the latter, a rolled-back enclosing transaction) frees the key.

**Removed**

None.

## Vocabulary

+2 −0 (`repeated`, `x-telo-idempotency-key`), and three terms widened: `x-telo-violates-zone`, the zone-attribute entry format, and the `at` location.

**`repeated` (zone attribute)**

- **Need:** the Problem's manifest — a mail send under `retry: { attempts: 3 }`, and the same send in a queue handler — cannot be refused without a region named `repeated` for `x-telo-violates-zone` to read. `replayed` promises re-running from a record, and `idempotent` promises a no-op.
- **Cheaper options, and why each loses:** existing attributes promise something else; a module cannot declare an attribute the analyzer reads; widening `replayed` would make a queue consumer claim a journal it does not have.
- **Future uses:** a scheduler job's handler slot that is fired again after a restart that missed an ack; a webhook receiver's handler slot, since senders redeliver.
- **Editor:** the existing generic reader of `x-telo-provides-zone` completes, hovers and draws it; no new work.

**`x-telo-idempotency-key` (annotation, both shapes)**

- **Need:** `Http.Request` with `method: POST` under a queue consumer must be accepted when `idempotencyKey` is passed and refused otherwise, and `Queue.EnqueueMany` with a stable `id` per item on an addressable queue must be accepted; the analyzer must know which input carries the key without naming either kind. A second mechanism beside `unless` is needed because the two clear on different evidence: `unless` clears on the literal value of a call (a method), the key clears on a value being supplied and is the only input the volatility check reads.
- **Cheaper options, and why each loses:** existing vocabulary has no mark that an input discharges a hazard; a module key is read by nothing generic; a `clearedBy` field on the violation puts a field name on the kind's schema root where the marked member is a property of `inputType` or of its list items, so the mark belongs on the member (Smithy's `@idempotencyToken` sits on the input member).
- **Future uses:** None beyond this plan.
- **Editor:** completion and hover come from the built-in schema through the generic schema reader; the form draws no control for it.

**`x-telo-violates-zone` — widened** with the object form `{ reason, unless }` (a per-call verdict), and the `at` location with `{ inputs: /<pointer> }`. A violation holding only a reason string is unchanged.

- **Need:** `Http.Request` is hazardous for POST and safe for GET, PUT and DELETE; one resource is called with GET at one step and POST at another.
- **Cheaper options, and why each loses:** a second annotation beside the first would split one fact in two; a kind per method is a discriminator forced into kind names.
- **Future uses:** None beyond this plan.
- **Editor:** completion and hover come from the built-in definition schema; the form draws the object with existing map controls — no new work.

**Zone-attribute entry format — widened** with `endedBy` and `through`.

- **Need:** `repeated` is ended by a nested `idempotent` slot and is walked through `detached` dispatches; no attribute has a walk setting today and the walk stops at every use but `call` in code. Putting either in analyzer code would name an attribute.
- **Cheaper options, and why each loses:** hard-coding by attribute name breaks "the analyzer names no module's vocabulary"; a boolean `crossesDetached` special-cases one use where `through` already mirrors `reachable.through`.
- **Future uses:** None beyond this plan.
- **Editor:** entries are SDK data read by the analyzer; no editor surface.

## Impact

- **Performance:** None on any hot path. The check is one walk from each repeated region over the call graph the zone stages already build; at runtime the only addition is `send` classifying a failed attempt before it retries.
- **Complexity:** one attribute data file, two entry keys and their readers, one object form on an existing annotation and its location reader, one key-mark reader (two shapes, two placements) and check, one step-retry region, one three-way retry classifier in `send`. About ten kind declarations and six slot provisions across the standard library; the `analyzer/rust` twin carries the same readers.

## Solution

### What an author gets

Retrying or redelivering work that is not safe to repeat stops being something that runs. `telo check` and `telo run` refuse the manifest with `ZONE_ATTRIBUTE_VIOLATED`, naming the region's reason (the step's retry, the queue consumer, the durable region), the kind's reason and the fixes in this order:

1. **The provider's key** — pass a value at the input marked `x-telo-idempotency-key`. It is the only fix that also covers a call that timed out.
2. **A guard** — place the call in a slot whose zone provision declares `idempotent` (`Idempotency.Once`, `IdempotencySql.Once`, `Durable.Idempotent`). The diagnostic prints the guard's promise: it clears only a repeat after the guarded body completed; a failed body runs again.
3. **Move the call out of the region, or remove the repeat.**

A kind that has no key (mail, SMS, channel) gets only fixes 2 and 3. A kind that declares nothing is never refused and never warned about: only kinds that carry a hazard declare it, once, with a reason. Kinds from the hub that declare nothing are unchecked.

`telo run` refuses through the load's analysis, as `ERR_MANIFEST_VALIDATION_FAILED`; no controller carries a separate guard, except the retry loop of a kind that retries its own transmission (below).

### Examples

**Before — a retried mail send, accepted today, refused after:**

```yaml
kind: Telo.Application
metadata: { name: Notify }
imports:
  Mail: ../../modules/mail
secrets:
  smtpPassword: { env: SMTP_PASSWORD, type: string }
targets:
  - invoke:
      kind: Mail.Smtp
      host: smtp.example.com
      starttls: require
      auth: { user: mailer, pass: !cel "secrets.smtpPassword" }
      from: { name: Example, address: no-reply@example.com }
    inputs: { to: ada@example.com, subject: Welcome, text: Hello }
    retry: { attempts: 3 }
```

```console
$ telo check ./telo.yaml
error ZONE_ATTRIBUTE_VIOLATED  telo.yaml › targets[0]
  Mail.Smtp is not safe to repeat: a message already accepted cannot be taken back, so
  a repeat delivers it to the recipients a second time.
  It runs again: the step's retry (attempts: 3) repeats it after an attempt that may
  already have taken effect.
  Fix, in this order: pass the provider's key (this kind has none); place it in a slot
  that declares `idempotent` (Idempotency.Once) — it clears only a repeat after the
  guarded body completed; a failed body runs again; remove the retry.
```

After: the same step without `retry:` is accepted, and so is the retried step inside `Idempotency.Once`, with the partiality the diagnostic states. A send that must survive a lost reply is redelivered through a queue and guarded, as below.

**A kind declaring the hazard — `Mail.Transport`, whole (the module's `telo.yaml` document):**

```yaml
kind: Telo.Abstract
metadata:
  name: Transport
  description: >-
    Sends one email: an optional sender, recipients in to, cc and bcc, a reply-to,
    a subject, a plain-text and/or HTML body, extra headers and attachments.
    Returns the message id and which recipients were accepted and rejected; some
    recipients being rejected is a result, not an error. A refused message and an
    unreachable or failing service are distinct errors.
extends: Telo.Operation
throws:
  codes:
    ERR_MAIL_REJECTED:
      description: >-
        The server or provider refused the message, its sender, its credentials or
        every recipient. Sending the same message again is unlikely to succeed.
    ERR_MAIL_UNAVAILABLE:
      description: >-
        The transport could not be reached, timed out, or failed on its own side,
        including a temporary refusal. The same message may succeed if retried.
inputType: !ref Message
outputType: !ref SendResult
schema:
  type: object
  x-telo-violates-zone:
    repeated: >-
      a message already accepted cannot be taken back, so a repeat delivers it to
      the recipients a second time
```

**What `Http.Request` gains — the two additions to its existing definition (nothing else of it changes; `method` stays a free string):**

```yaml
# inputType.properties
idempotencyKey:
  type: string
  minLength: 1
  x-telo-idempotency-key: true
  description: Sent as the `Idempotency-Key` header; a retry of the same logical request carries the same value.
# schema (beside `client`, `retry` and `inputs`)
x-telo-violates-zone:
  repeated:
    reason: a transmitted request may have taken effect, so a repeat can do it twice
    unless:
      at: [{ inputs: /method }, /inputs/method]
      enum: [GET, HEAD, OPTIONS, TRACE, PUT, DELETE]
```

`enum` compares the literal as written: a lowercase `get` or a computed method never clears. Only `idempotencyKey` counts for the check; a hand-written `Idempotency-Key` entry in `headers` is honoured by `send` at run time but does not clear the call statically and is not checked for volatility.

**What the queue kinds gain — the key on an item `id` (`Queue.EnqueueItem.id`, and the same mark on `Queue.EnqueueMany`'s `messages.items.properties.id`), and the hazard on both kinds:**

```yaml
# Queue.EnqueueItem.properties.id, and Queue.EnqueueMany inputType.properties.messages.items.properties.id
id:
  type: string
  minLength: 1
  x-telo-idempotency-key:
    honoredBy: { at: /queue, kind: Queue.AddressableQueue }
  description: A repeated id stores nothing on an addressable queue.
# schema of Queue.Enqueue and of Queue.EnqueueMany
x-telo-violates-zone:
  repeated: a message already stored is delivered to a consumer again by a repeat, unless an id lets the queue drop it
```

**A slot that may run again — `Queue.Consumer.invoke`:**

```yaml
invoke:
  x-telo-ref: { kind: Telo.Executable, use: trigger.inbound, inputs: /inputs }
  x-telo-provides-zone:
    noSuspend: >-
      the lease is renewed only while this process runs the handler, so a handler
      that parked would resume after the message was redelivered to another consumer
    repeated: >-
      a lease that lapses mid-handler redelivers the message to another consumer
      after the handler's effects may already have happened
```

**The attribute's data entry** (`sdk/zone-attributes/repeated.json`):

```json
{
  "name": "repeated",
  "value": { "type": "string", "minLength": 1 },
  "description": "Execution inside may run again after an earlier execution may already have taken effect, so a call that is not safe to repeat must carry the provider's key or sit in a guard.",
  "endedBy": ["idempotent"],
  "through": ["call", "detached"]
}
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
inputs:
  orderId: !cel "message.orderId"
  email: !cel "message.email"
  messageId: !cel "delivery.messageId"
invoke:
  kind: Telo.Sequence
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
          to: !cel "inputs.email"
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
```

The POST is accepted because it passes a key; the mail send because it is inside `Idempotency.Once`, whose slot declares `idempotent`; the batch because every item carries an `id` and the queue it names is a `Queue.AddressableQueue`. The mail send covers a redelivery after the send completed; a reply lost after the SMTP server accepted the message can still send twice, because mail has no provider key and the guard frees its key when the body fails. The guard is as durable as its store: a process-local store would be forgotten by a restart or a second replica.

**Refused — a volatile key where a repeat re-evaluates it** (the `charge` step above with this input):

```yaml
inputs:
  method: POST
  url: /charges
  idempotencyKey: !cel "uuidv4()"
```

```console
error IDEMPOTENCY_KEY_VOLATILE  telo.yaml › receiptWorker.invoke.steps[0].inputs.idempotencyKey
  `uuidv4()` is nondeterministic: a redelivery runs this step again and sends a
  different key, which clears nothing.
  Derive it from a stable id (`inputs.messageId`, an order id).
```

The same key at a top-level retried step's own `inputs:` is accepted: a step's retry reuses the inputs it evaluated once, and inside a `replayed` region they are recorded.

**Refused — a batch with one `id` missing, and an `id` on a queue that is not addressable:**

```console
error ZONE_ATTRIBUTE_VIOLATED  telo.yaml › receiptWorker.invoke.steps[2]
  Queue.EnqueueMany is not safe to repeat: a message already stored is delivered to a
  consumer again by a repeat, unless an id lets the queue drop it.
  It runs again: the queue handler is redelivered after its effects may already have
  happened.
  messages[1] writes no `id`.
  Fix, in this order: write `id` in every item (or give the list an element type whose
  `id` is required and not null); place it in a slot that declares `idempotent`
  (it clears only a repeat after the guarded body completed); remove the repeat.

error ZONE_ATTRIBUTE_VIOLATED  telo.yaml › receiptWorker.invoke.steps[2]
  Queue.EnqueueMany … the `id` does not clear it: `followUps` is a Queue.Queue, which
  keeps two messages with one id; the key is honored only by a Queue.AddressableQueue.
```

**Refused — a misplaced mark:**

```console
error IDEMPOTENCY_KEY_INVALID  modules/acme/telo.yaml › Charge.inputType.properties.attempts
  `x-telo-idempotency-key` marks a text member of `inputType`, or of the items of an
  array member of `inputType`; `attempts` is an integer.
```

**A declined re-send, as the caller and the log see it** (an unkeyed POST that timed out after it was written, `retry: { attempts: 3 }` on its client):

```console
error ERR_NETWORK_TIMEOUT  POST https://payments.example.com/charges
  Not re-sent: the request was written before the timeout, so it may have taken
  effect, and a POST without a key is not safe to repeat. Pass `idempotencyKey`.
```

```json
{ "event_name": "http.client.retry.declined", "severity": "warn", "http.request.method": "POST", "url.full": "https://payments.example.com/charges", "http.request.resend_count": 0 }
```

On the wire a keyed retry sends the same header again:

```http
POST /charges HTTP/1.1
Host: payments.example.com
Idempotency-Key: 01J9Z-ord-77
```

### The repeat check

Regions that repeat their contents:

1. A step's `retry:` whose `attempts` is anything but a literal `0`; a computed budget counts as retrying. The step grammar, `targets:` steps included.
2. A slot whose zone provision declares `repeated`.

The `repeated` data entry says: a nested slot declaring `idempotent` ends the region at any depth (`endedBy`), a step-retry region included; the walk follows `call` and `detached` dispatches (`through`), since a repeat dispatches detached work again; `replayed` requires it. A nested slot declaring both `idempotent` and `repeated` (`Durable.Idempotent`) ends the outer region and opens one of its own, so its contents are always checked. A guard clears a repeat after its body completed, whichever step retries it: a retried `Idempotency.Once { mail }` and the same step wrapped in a one-step `Telo.Sequence` get the same verdict.

A call is flagged when the kind it invokes declares `x-telo-violates-zone: { repeated }` (read as the union along `extends`, so an implementation can never drop its abstract's mark) and neither `unless` nor a key clears it. `unless` reads only literals and schema defaults; a `base:` child is read through the one `base:` reader; a computed value never matches. A key clears the call when the call site's own `inputs` writes the marked member with a value whose type has no `null` member (a nullable expression does not clear; a key baked into the resource's configuration does not clear, since a fixed value names every call as one request). For a mark on list items the call is cleared when the list is a literal whose every element writes the member, or an expression whose element type has it required and not nullable; a batch with one element lacking it is not cleared. A key with `honoredBy` also needs the resource at `at` to be an instance of `kind`. It is decided per call site, so one resource called with GET at one step and POST at another is refused only at the POST. A kind with a template or step body that writes the mark is read like any other; its body is walked as well.

The finding is the existing `ZONE_ATTRIBUTE_VIOLATED`, reported at the call site when the entry's own modules wrote it and otherwise at the region's provider or step. A process restart or a second replica re-running `targets:` is not a region; Telo cannot see the deployment. At run time a detached dispatch still sheds every zone, `repeated` included; `through` is read by the static walk only.

**A volatile key.** Every input marked `x-telo-idempotency-key` is checked, a guard's included. A key is volatile exactly when the nondeterminism reader behind `DURABLE_NONDETERMINISM` refuses its expression (a nondeterministic catalog or module function, an unresolved module call, `clock`); everything else is stable and nothing is traced, so a key built from a value computed elsewhere (`inputs.messageId`, `steps.x.result.id`, `variables.k`) is not checked, and neither is a constant key. `IDEMPOTENCY_KEY_VOLATILE` fires at a call site a repeat evaluates again — inside any `repeated` region and inside a retried step's target — per element site for a literal list, and names the impure call chain as `DURABLE_NONDETERMINISM` does. It does not fire at the retried step's own `inputs:`, nor inside a `replayed` region.

### What a guard promises

`Idempotency.Once` and `IdempotencySql.Once` keep freeing the key when their body fails: a transient failure inside the body (a database blip, an SMTP 4xx, a rate limit) is recovered by the redelivery. What a guard clears is a repeat that follows the guarded body's completion. A failure after the effect, such as a timeout after the provider accepted it, is closed only by the provider's key. Their `idempotent` reasons and docs say so, and that the guarantee is only as durable as the store they use; `IdempotencySql.Once` also says a rollback of its transaction frees the key. A mail send inside `IdempotencySql.Once` is accepted by the check; its docs send non-database effects to `Idempotency.Once`. The reworded `idempotent` description reaches `DURABLE_NONDETERMINISM`'s rationale and docs; its verdicts do not change.

### Kinds that retry their own operation

`Http.Request.retry` and the `Http.Client.retry` default every request inherits are not regions: the innermost layer alone can tell "not sent" from "sent". `send` classifies each failed attempt:

1. **Not sent** — name resolution, connection refused, host unreachable, connect timeout, TLS failure, or the transport reports no byte of the request was written. Re-sent for every method.
2. **Refused before processing** — a received 408, 425 or 429. Re-sent for every method, with `retryOn` and `honorRetryAfter` in force.
3. **Unknown** — a timeout or reset after the request was written, and any other status `retryOn` accepts (500, 502, 503, 504, …; a gateway may answer them after the origin processed the request). Re-sent only when the send is idempotent: the method is GET, HEAD, OPTIONS, TRACE, PUT or DELETE, an `Idempotency-Key` header is present (which `idempotencyKey` sets), or the sending module passes `idempotent` on the send. Where the transport cannot tell a reset before writing from one after, it counts as unknown.

A declined re-send returns the response as a `retryOn` rejection would, or raises the original network failure; the message names why and `idempotencyKey`, and the `http.client.retry.declined` record is written at `warn`. Every in-repo module that POSTs through a client (`oauth-client`, `alerting-http`, `prometheus`, `robots`, a web-search engine over `Http.Request`) is audited and passes `idempotent` where the protocol makes its POST safe. A module unit test pins the method set to `Http.Request`'s own `unless.enum`, and another asserts the event name. The module docs and the `docs/extend/` guide state the rule for every kind with its own retry loop.

### What declares

- **The violation:** `Mail.Transport` (`Mail.Smtp`, `Mail.Capture` and mail-resend's `Transport` inherit it; no key, since SMTP cannot honour one), `Sms.Transport` (`Sms.Capture` and sms-twilio's `Transport` inherit it), `Http.Request` (with `unless`), `Queue.Enqueue` and `Queue.EnqueueMany` (key: the item `id`, `honoredBy` `Queue.AddressableQueue` at `queue`; the `QueueSql.TransactionalEnqueue` kinds inherit both, their queue always being addressable), `Channel.SendLine`.
- **`repeated` slots:** `Queue.Consumer.invoke` and `onDead.invoke`; every crawl slot whose provision names a frontier or request lease; every durable backend body, beside its `replayed`; `Durable.Idempotent.steps`.
- **Key marks:** `Http.Request.idempotencyKey`, `Idempotency.Once.key`, `IdempotencySql.Once.key`, `Queue.Enqueue`'s `id`, `Queue.EnqueueMany`'s `messages[].id`.
- **Deliberately unmarked:** `Fs` (every write replaces whole), `Ai`, `Broadcast.Publish` (a duplicate hint is harmless; its `replayed` violation is untouched), telemetry kinds, in-store operations (api-key, session, identity, authz, graph, kv, ai-conversation), kinds decided by text (sql, shell, mcp-client tool calls), `Telo.Sequence`, `Telo.Value`, `Telo.OpenUrl`. A transaction of inserts retried on a serialization failure stays accepted.
- **Process:** the Node and Rust analyzers read the same attribute entries (`endedBy`, `through`), object forms, location reader and key mark from one shared vector set. The repeat walk joins the existing zone-walk gap in the Rust analyzer, so until that gap closes the check runs on the Node analyzer only: `telo run` on a Rust kernel does not refuse what the Node analyzer refuses, and `docs/extend/` says so.

### Durable workflows

A durable region journals completed steps and re-runs only the step in flight at a crash. That is at-least-once for an activity, so a mail send in a durable workflow without a key or guard is refused. The common fix is `Idempotency.Once` around the send, keyed on the workflow's own id; the diagnostic lists it.

## Verify

`telo check` and `telo run` both refuse:

- a mail send under a step's `retry:`;
- an unkeyed POST under a queue consumer, and an unguarded `Queue.Enqueue` without an `id` in a queue handler;
- a `Queue.Enqueue` or `Queue.EnqueueMany` with ids against a queue that is not a `Queue.AddressableQueue`, and a batch with one `id` missing;
- a `uuidv4()` or `now()` key on `Http.Request`, on `Idempotency.Once` or on a batch item in a queue handler (reported at that item), and a nullable key expression;
- a mail send inside `Durable.Idempotent`, or inside a durable workflow, without a guard;
- a mark two levels deep in an input shape (`IDEMPOTENCY_KEY_INVALID`);
- an implementation of a marked abstract is never accepted where the abstract would be refused.

Both accept:

- GET, PUT and DELETE under retry;
- a POST with `idempotencyKey`;
- a `Queue.Enqueue` with a stable `id`, and a literal `Queue.EnqueueMany` whose items all carry one, on an addressable queue in a queue handler;
- a mail send inside `Idempotency.Once` in a queue handler;
- `retry: { attempts: 3 }` on a step invoking `Idempotency.Once { mail }`, and the same step wrapped in a one-step `Telo.Sequence`;
- `QueueSql.TransactionalEnqueue` inside `IdempotencySql.Once` under queue redelivery;
- `retry:` around a `Sql.Transaction` of inserts;
- keys written as `inputs.messageId`, `steps.a.result.id` and `variables.k`;
- the same `uuidv4()` key at a top-level retried step's own `inputs:`.

Further checks:

- A resource called with GET at one step and POST at another is refused only at the POST step under a repeat.
- An undeclared third-party kind under retry reports nothing.
- A `repeated` region reaches a call behind a `detached` dispatch, and a `noSuspend` region does not.
- Both entry readers refuse an unknown `endedBy` name, a self-reference, and a `through` lacking `call` or holding `dependency`.
- An HTTP integration test against a local counting server: an unkeyed POST answered 429 is re-sent; an unkeyed POST answered 503, or one that timed out, is received once, its failure names `idempotencyKey` and `http.client.retry.declined` is logged; the same keyed is re-sent; a connection refused is retried for any method.
- A redelivery after a completed `Idempotency.Once` replays; after a failed body it runs again.
- `IDEMPOTENCY_KEY_INVALID` and `ERR_IDEMPOTENCY_KEY_INVALID` for a mark off its two placements and for a malformed `honoredBy`.
- `tests/check-run-agreement.yaml` has a row for each refusal; both analyzers pass the shared vector set for the entries, the object forms, the location reader and the key mark.

## Delivery obligations

- `telo release floor` for every module that adopts the new surface, and release fragments through `telo release add`.
- The execution-zones spec gains `repeated`, `endedBy` and `through` (§4.1.1 entry keys and attribute table, the §4.3 walk, §7 static-only note), the violation object form, the one pointer traversal and the `{ inputs }` location, the step-retry region, union along `extends` and reporting at the source; `sdk/zone-attributes/README.md` gains the two keys; the `idempotent` entry, spec row and guides carry the reworded promise; the `analyzer/nodejs` guide gains the key annotation; the client contract gains the `idempotent` send option.
- `docs/extend/execution-zones.md` and the hub guides list that `replayed` now requires `repeated`; a `docs/extend/` guide covers declaring a hazard, a key and a guard, the own-retry-loop rule, what a guard does not promise, and the Rust limit.
- A benefits-ledger entry: duplicate-effect protection.
- The authoring-agent primer, and the hub guides the change touches.
- Module docs and READMEs updated with each module's change; the queue docs state the per-item key rule and that `retention` must cover the redelivery window of whatever enqueues with an id; a library taking `{ kind: Queue.Queue }` as a resource input constrains it to `Queue.AddressableQueue`; the containment walk enters templated kinds' bodies if it does not already.

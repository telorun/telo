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
    modules/exa,
    modules/kagi,
    modules/tavily,
    modules/queue,
    modules/queue-sql,
    modules/mail,
    modules/sms,
  ]
refinement: ready
---

# Repeat safety

## Problem

Telo repeats work in several places: a step's `retry:`, a queue consumer that is redelivered a message, a durable region that re-runs its body after a crash. Nothing says whether the work being repeated is safe to repeat. A mail send, an SMS, an HTTP POST and a read all look the same to the analyzer, so a manifest that sends the same email twice passes `telo check` and runs.

Example: a step sends a notification mail and carries `retry: { attempts: 3 }`. The SMTP server accepts the message, the connection times out before the reply, the step retries, and the recipient gets two. The same happens when that step sits in a queue handler and the lease lapses, or in a durable workflow that crashed mid-step.

For a call with no provider key, such as mail, nothing closes this fully, and a guard clears only a repeat after the send completed, not one after a lost reply. The check refuses a retry outright (the answer is to remove it or move it to the step that fails), and refuses a redelivery unless the author guards the send knowingly; a guarded send is narrower, not safe. There is no author opt-out for mail or SMS, by design: "retry the mail three times" cannot be written, and dropping the retry is the intended answer.

## Constraints

None.

## Surface

**Added**

- `repeated` — a zone attribute (its value is a reason, data entry `sdk/zone-attributes/repeated.json`): execution inside the slot may run again after an earlier execution may already have taken effect.
- `x-telo-idempotent-input` — a member annotation on a kind's `inputType`: `true` (supplying a stable value there clears a `repeated` violation, the way a provider's key does) or `{ enum: [...], defaultAt?: <pointer> }` (a stable literal in `enum` clears it, the way a safe method does; `defaultAt` names the kind's configuration field a call falls back to when it omits the member). It may sit on a member of the items of a top-level array member. It is also read on a guard's `key` (`Idempotency.Once.key`, `IdempotencySql.Once.key`), where it decides whether the guard ends a region.
- `Http.Request` inputs `idempotencyKey` (sent as the `Idempotency-Key` header) and `idempotent` (also members of the resource's baked `inputs:` schema; a boolean the check reads and the controller ignores: the author states the call is a read or safe by protocol, e.g. a search or a GraphQL query over POST).

**Changed**

- Zone attribute `replayed` — requires `repeated` (`ZONE_ATTRIBUTE_INCOMPLETE` when a backend's body lacks it).
- Zone attribute `idempotent` — its description reads "re-executing the zone after a completed execution is observably a no-op; a failed execution may run again" (data entry, spec table, guides).
- `x-telo-violates-zone` — a kind's violations are now read as the union along `extends`, so an implementation (`Mail.Smtp`) carries its abstract's mark (`Mail.Transport`) and can never drop it.
- `x-telo-retry-for` — the repeat check also reads it: a policy a kind ties to a slot opens a retry region over that slot (`Queue.Consumer.retry` over the handler); its promise ("this policy re-attempts this slot after a failure") is unchanged.
- `Queue.Consumer.retry` — its description says `telo check` holds a keyless send under it to the same fixes as a step's `retry:`.
- `ZONE_ATTRIBUTE_VIOLATED` — also reports a `repeated` violation: a marked call under a step's `retry:` (any `attempts` but a literal `0`, `targets:` steps included), under the invoked resource's own retry field or its client's (`Http.Request.retry`, `retries:`, `Http.Client.retry`), under a consumer's `retry`, or in a slot declaring `repeated`. It prints the region's reason beside the kind's, lists the fixes, notes a nondeterministic key by name of the impure call, and is reported at the call site when the entry's own modules wrote it, otherwise at the region's source.
- `Queue.Consumer.invoke` / `onDead.invoke`, `Durable.Idempotent.steps` and every durable backend's body — declare `repeated` with a reason.
- `Mail.Transport`, `Sms.Transport`, `Http.Request`, `Queue.Enqueue` and `Queue.EnqueueMany` — declare the `repeated` violation (`Mail.Smtp`, `Mail.Capture`, `Sms.Capture`, the provider transports and `QueueSql.TransactionalEnqueue` / `TransactionalEnqueueMany` inherit it).
- `Http.Request.method` (a stable literal in `GET, HEAD, OPTIONS, TRACE, PUT, DELETE`, falling back to the resource's own `inputs.method`), `Queue.Enqueue`'s `id` and `Queue.EnqueueMany`'s `messages[].id`, `Idempotency.Once.key` and `IdempotencySql.Once.key` carry `x-telo-idempotent-input`.
- `exa`, `kagi` and `tavily` — write `idempotent: true` beside their `method: POST`, because a search is a read.
- The `retry` field descriptions of `Http.Request` and `Http.Client` — say `telo check` holds an unsafe call under them to the same fixes as a step's `retry:`.
- The `idempotent` reasons of `Idempotency.Once` and `IdempotencySql.Once` — state that a failed body (for the latter, a rolled-back enclosing transaction) frees the key.

**Removed**

None.

## Vocabulary

+2 −0: `repeated` and `x-telo-idempotent-input`. Four existing terms change reading, with no new shape: `x-telo-retry-for` is also read by the repeat check; `x-telo-violates-zone` is read as the union along `extends` (an abstract's mark binds every implementation, so `Mail.Smtp` is checked without declaring anything); `replayed` requires `repeated` (a durable backend body without it is `ZONE_ATTRIBUTE_INCOMPLETE`, one `repeated: <reason>` line to fix); `idempotent` promises a no-op only after a completed execution. Each is a reading change in the zone vocabulary that the zone-attribute readers already own, and shows in the editor through the generic readers named below.

**`repeated` (zone attribute)**

- **Need:** the Problem's manifest — a mail send under `retry: { attempts: 3 }`, and the same send in a queue handler or a durable workflow — cannot be refused without a region named `repeated` for `x-telo-violates-zone` to read. `replayed` promises re-running from a record, and `idempotent` promises a no-op.
- **Cheaper options, and why each loses:** existing attributes promise something else; a module cannot declare an attribute the analyzer reads; widening `replayed` would make a queue consumer claim a journal it does not have.
- **Future uses:** a crawl worker's handler slot, redelivered when a frontier or request lease lapses (a follow-up): `invoke: { x-telo-provides-zone: { repeated: a lapsed lease redelivers the request to another worker } }`.
- **Editor:** the existing generic reader of `x-telo-provides-zone` completes, hovers and draws it; no new work.

**`x-telo-idempotent-input` (annotation)**

- **Need:** `Http.Request` with `method: POST` under a queue consumer must be refused, accepted when `idempotencyKey` is passed, and a `GET` accepted; `Queue.EnqueueMany` with a stable `id` per item must be accepted. The analyzer must know which input clears the hazard, and where a resource that bakes `inputs: { method: GET }` keeps its default, without naming either kind.
- **Cheaper options, and why each loses:** existing vocabulary has no mark that an input discharges a hazard; a module key is read by nothing generic; a referrer rule (`x-telo-referrer-rules` with `resolveInputs`) can say "a POST without a key" but cannot see a retry or a `repeated` region; an object form on `x-telo-violates-zone` would put a location grammar on the kind's schema root for a fact that belongs to a member of `inputType` (Smithy puts `@idempotencyToken` and `@idempotent` on the member and operation they describe).
- **Future uses:** a third-party payments kind marks its own key input (`requestId: { type: string, x-telo-idempotent-input: true }`) and a safe-valued input (`dryRun: { type: boolean, x-telo-idempotent-input: { enum: [true] } }`), and its calls clear the same way.
- **Editor:** completion and hover come from the built-in schema through the generic schema reader; the form draws no control for it.

## Impact

- **Performance:** None on any hot path. The check is one walk from each repeated region over the call graph the zone stages already build; nothing is added at run time.
- **Complexity:** one attribute data file with a `requires` line, one ancestor walk in the violation reader, one member annotation reader (two values, two placements) with one effective-value test, two more region sources (the invoked resource's retry field, read by the existing retry-field reader plus one hop to a `use: dependency` resource, and `x-telo-retry-for` read as a retry region) and one condition where a guard ends a region, a stable-key verdict that depends on which region opened the walk (a step's own `inputs:` and a `steps.*` read are stable for that step's retry and inside a `replayed` region, not for a redelivery). About five hazard declarations, seven mark sites, four `repeated` slot groups, three search-module edits and the `idempotent` text changes; the `analyzer/rust` twin carries the attribute data, violation inheritance and annotation readers, while the repeat walk joins its existing zone-walk gap.

## Solution

### What an author gets

Retrying or redelivering work that is not safe to repeat stops being something that runs. `telo check` and `telo run` refuse the manifest with `ZONE_ATTRIBUTE_VIOLATED`, naming the region's reason (the step's retry, the queue consumer, the durable region), the kind's reason and the fixes in this order:

1. **The provider's key, or a safe value** — write a stable value at the member marked `x-telo-idempotent-input` (`idempotencyKey`, an enqueue `id`, a literal safe `method`, `idempotent: true`). A key is the only fix that also covers a call that timed out.
2. **A guard** — for a redelivery or durable re-run (a region opened by a slot declaring `repeated`: a queue handler, a durable body), place the call in a slot whose zone provision declares `idempotent` (`Idempotency.Once`, `IdempotencySql.Once`, `Durable.Idempotent`). The diagnostic prints the guard's promise: it clears only a repeat after the guarded body completed; a failed body runs again. A guard never discharges a retry (a step's `retry:`, a resource's own or a consumer's): a retry fires only after a failure, and a failed guard body frees its key. `state: in-flight` means "ask again after the claim's time": `defer:` in a queue handler, a `while:` loop around a `Durable.Sleep` in a durable body.
3. **Move the call out of the region, or remove the repeat** — for a retry, set `attempts: 0` or move it to the step that fails.

When a retry region and a redelivery region both enclose the call, the finding names the retry region first and omits the guard fix, since no guard can clear it. A kind that has no key (mail, SMS) gets only fixes 2 and 3 (and fix 2 only for a redelivery); mail and SMS have no complete fix. A kind that declares nothing is never refused and never warned about: only kinds that carry a hazard declare it, once, with a reason. Kinds from the hub that declare nothing are unchecked.

`telo run` refuses through the load's analysis, as `ERR_MANIFEST_VALIDATION_FAILED`; no controller carries a separate guard.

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
  Fix, in this order: write a stable value at an input that clears it (this kind has
  none); remove the retry or move it to the step that fails. A guard (Idempotency.Once)
  inside the step does not help: a retry fires only after a failure, and a failed
  guard body frees its key.
```

After: the same step without `retry:` is accepted. A send that is redelivered (a queue handler, a durable body) is guarded, as below; mail and SMS have no complete fix.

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

`Mail.Smtp` extends it and declares nothing: its violation is the abstract's.

**What `Http.Request` gains — the additions to its existing definition (nothing else of it changes; `method` stays a free string):**

```yaml
# inputType.properties
method:
  type: string
  x-telo-idempotent-input: { enum: [GET, HEAD, OPTIONS, TRACE, PUT, DELETE], defaultAt: /inputs/method }
  description: HTTP method. Defaults to GET.
idempotencyKey:
  type: string
  minLength: 1
  x-telo-idempotent-input: true
  description: Sent as the `Idempotency-Key` header; a retry of the same logical request carries the same value.
idempotent:
  type: boolean
  x-telo-idempotent-input: { enum: [true], defaultAt: /inputs/idempotent }
  description: States the request is a read or safe to repeat by protocol (a search or GraphQL query over POST).
# schema (beside `client`, `retry` and `inputs`)
x-telo-violates-zone:
  repeated: a transmitted request may have taken effect, so a repeat can do it twice
```

A call clears when any marked member holds a stable value (and, for an `enum`, a literal in it): `method: GET`, `method: PUT`, `idempotencyKey: !cel "inputs.messageId"` or `idempotent: true`. The value is the call site's own, else the callee's at `defaultAt` (as written, or as that field's schema `default:` fills it — so a call that omits `method` is GET, and a resource that bakes `inputs: { method: POST }` is POST), else the member's own `default:`. `enum` compares the literal as written: a lowercase `get` or `method: !cel "inputs.verb"` never clears, and a `defaultAt` that resolves to nothing clears nothing.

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
retry: { attempts: 0 }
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
  outputs:
    inFlight: !cel "steps.notify.result.state == 'in-flight'"
```

The POST is accepted because it writes a stable key; the mail send because it is inside `Idempotency.Once`, whose slot declares `idempotent` and whose own `key` is stable, under a worker with `retry: { attempts: 0 }`; the batch because every item writes a stable `id`. A message that finds the guard's claim still held (`state: in-flight`) is asked again through `defer:` after the claim's time, without counting an attempt. The worker sets `retry: { attempts: 0 }` because a keyless send cannot be retried after its own failure; keyed work that must keep retrying (the charge) takes `retry:` on its own step, which a stable key clears. The guard covers a redelivery after the send completed; a reply lost after the SMTP server accepted the message can still send twice once the claim lapses, because mail has no provider key. Mail and SMS have no complete fix. The guard is as durable as its store: a process-local store would be forgotten by a restart or a second replica.

**Refused — the same handler with the `charge` step's key removed, with `idempotencyKey: !cel "uuidv4()"`, and with the guard's `key: !cel "uuidv4()"`:**

```console
error ZONE_ATTRIBUTE_VIOLATED  telo.yaml › receiptWorker.invoke.steps[0]
  Http.Request is not safe to repeat: a transmitted request may have taken effect, so
  a repeat can do it twice.
  It runs again: the step's retry (attempts: 3) repeats it after an attempt that may
  already have taken effect.
  Write a stable value at `idempotencyKey`, or a literal safe `method`, or set
  `idempotent: true`; or remove the retry or move it to the step that fails. A guard
  does not help: a retry fires only after a failure.

error ZONE_ATTRIBUTE_VIOLATED  telo.yaml › receiptWorker.invoke.steps[0].inputs.idempotencyKey
  Http.Request is not safe to repeat: a transmitted request may have taken effect, so
  a repeat can do it twice.
  It runs again: the queue handler is redelivered after its effects may already have
  happened.
  `idempotencyKey` does not clear it: `uuidv4()` is nondeterministic, so a redelivery
  runs this step again and sends a different key. Derive it from a stable input
  (`inputs.messageId`, an order id).

error ZONE_ATTRIBUTE_VIOLATED  telo.yaml › receiptWorker.invoke.steps[1]
  Mail.Smtp is not safe to repeat: a message already accepted cannot be taken back, so
  a repeat delivers it to the recipients a second time.
  It runs again: the queue handler is redelivered after its effects may already have
  happened.
  The `Idempotency.Once` around it does not end the region: its `key` is `uuidv4()`,
  nondeterministic, so every redelivery claims a fresh key and the guard dedupes
  nothing. Derive the key from `inputs.messageId`.
```

A provider key such as `idempotencyKey: !cel "uuidv4()"` at a top-level retried step's own `inputs:` is accepted: a step's retry reuses the inputs it evaluated once, and inside a `replayed` region they are recorded.

**Refused — the same worker with `retry: { attempts: 3 }`:**

```console
error ZONE_ATTRIBUTE_VIOLATED  telo.yaml › receiptWorker.invoke.steps[1]
  Mail.Smtp is not safe to repeat: a message already accepted cannot be taken back, so
  a repeat delivers it to the recipients a second time.
  It runs again: the consumer's `retry` (attempts: 3) repeats the handler after an
  attempt that may already have taken effect.
  Fix, in this order: write a stable value at an input that clears it (this kind has
  none); set `retry: { attempts: 0 }` or move the retry to the step that fails. A
  guard (Idempotency.Once) does not help: a retry fires only after a failure, and a
  failed guard body frees its key.
```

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

The walk follows `call` edges, as the other zone walks do. A nested slot declaring `idempotent` (a guard) ends a redelivery or re-run region for what it contains, at any depth, when its holder's call is cleared by the holder's own marks (`Idempotency.Once.key`, `IdempotencySql.Once.key`) or the holder has none; a guard whose key is nondeterministic ends nothing, because every redelivery claims a fresh key. It never ends a retry region: a retry fires only after a failure and a failed guard body frees its key, so `retry:` around `Idempotency.Once { mail }`, around a `Telo.Sequence` holding it, or a consumer's `retry` over a handler holding it, is refused the same way. A slot declaring both `idempotent` and `repeated` (`Durable.Idempotent`) ends nothing: its contents are still checked. A `while:` loop is not a region.

A call is flagged when the kind it invokes declares `x-telo-violates-zone: { repeated }` (read as the union along `extends`) and no marked member clears it. The verdict is per dispatch site — a step, a slot edge, a template `inputs:` sibling — so one resource called with GET at one step and POST at another is refused only at the POST. A marked member clears when its value — the call site's own, else the callee's at `defaultAt`, else the member's own `default:` — is **stable**; for `{ enum }` the value is also a literal in it. A value is stable when its type has no `null` member and the reader behind `DURABLE_NONDETERMINISM` does not refuse its expression (a nondeterministic function, an unresolved module call, `clock`); nothing else is traced, so `inputs.*`, `variables.*`, `secrets.*`, a slot binding such as `delivery` and a constant are stable. Outside a `replayed` region a key that reads `steps.*` or `resources.<name>.status` is not stable: the region recomputes it on every run, so a created id or a `uuidv4()` taken in an earlier step would change on redelivery; the note names the root and proposes `inputs.<…>`. A step's own `inputs:` are stable for that step's own retry (a `steps.*` read there ran once, outside the region), and everything is stable inside a `replayed` region (evaluated once and journaled); none is stable for any other repeat. A call must be cleared for every enclosing region that no guard ended, each region judging stability by its own rule: a `steps.*` key at a retried step's own `inputs:` inside a queue handler is stable for the step's retry and recomputed by the redelivery, so it is refused; a `Durable.Idempotent` body inside a `replayed` workflow is its own `repeated` region, where `steps.*` is not stable. A `defaultAt` pointer that crosses an absent object reads it as empty, so the leaf's schema `default:` applies: a resource with no baked `inputs:` and a call omitting `method` is GET. For a mark on list items, a call is cleared when the list is a literal whose every element writes the member, or an expression whose element type has it required and not nullable. A mark placed anywhere else clears nothing, which refuses: the safe direction. A kind with a template or step body that writes the mark is read like any other; its body is walked as well.

The finding is the existing `ZONE_ATTRIBUTE_VIOLATED`, reported at the call site when the entry's own modules wrote it and otherwise at the region's provider or step. A process restart or a second replica re-running `targets:` is not a region; Telo cannot see the deployment.

### What a guard promises

A consumer's `retry` budget also counts the attempt of a claim whose lease had lapsed (a crashed worker), so a worker with `retry: { attempts: 0 }` dead-letters a crashed worker's message instead of redelivering it to the guarded handler; the handler is still re-run by `defer:` and by a shutdown or lost-lease handback, which are not counted as attempts, and an operator requeues a dead-lettered send. The docs and the diagnostic say so. `onDead.invoke` is a redelivery region that a guard ends, although a failed `onDead` is handed back and runs again after its own failure: a keyless alert there can repeat after a failed send — narrower, not safe, like every guarded keyless send.

`Idempotency.Once` and `IdempotencySql.Once` keep freeing the key when their body fails: a transient failure inside the body (a database blip, an SMTP 4xx, a rate limit) leaves the key free for whoever runs the send next. Under a consumer with `retry: { attempts: 0 }` that failure dead-letters the message for an operator to requeue, and in a durable body it fails the run; mail and SMS have no author opt-out, so this is the cost of refusing their retry. What a guard clears is a repeat that follows the guarded body's completion. A failure after the effect, such as a timeout after the provider accepted it, is closed only by the provider's key. Their `idempotent` reasons and docs say so, and that the guarantee is only as durable as the store they use; `IdempotencySql.Once` also says a rollback of its transaction frees the key. `Idempotency.Once` is at-most-once: a caller that arrives while another holder's claim is live gets `state: in-flight` and the body did not run, so `in-flight` means ask again after the claim's time: `defer:` in a queue handler (the worker has `retry: { attempts: 0 }`, as the queue example does), a `while:` loop around `Durable.Sleep` in a durable body. A mail send inside `IdempotencySql.Once` is accepted by the check; its docs send non-database effects to `Idempotency.Once`. The reworded `idempotent` description reaches `DURABLE_NONDETERMINISM`'s rationale and docs; its verdicts do not change.

### A kind's own retry

A dispatch to a kind that declares the `repeated` violation also counts as repeated when the invoked resource carries a retry budget: a field built from the shared `RetryPolicy` fragment, or its deprecated `retries:` count (the reader `LIVE_VALUE_RETRIED` uses), and, when the resource writes none, the same field on a resource it holds through a `use: dependency` slot — for `Http.Request`, its `client`. A literal `0` or no budget means no retry; a computed budget counts. The region gets the same mark test as a step's `retry:`: a stable `idempotencyKey`, a literal safe `method` or `idempotent: true` clears it; a guard never does; the finding names the field that retries ("the request's own `retry` (attempts: 3)", "the client's `retry`"). So one retry gets one verdict wherever it is written — a step, a resource, a client or a consumer — and nothing moves to a place the check does not look. `Http.Request.retry`, `Http.Client.retry` and `Mcp.HttpClient.retry` are unchanged at run time and re-send every method (model clients rely on it); kinds that declare no violation (`Ai` models) are unaffected, and so is the `Http.Request` a model reaches through a `use: call` slot that has no `inputs:` pointer: a slot edge whose call inputs are not written in a manifest is not a dispatch site and is not judged (the controller builds the POST in code, so the holder's own declaration speaks for it, as for a `detached` dispatch). `LIVE_VALUE_RETRIED` keeps its own behaviour. A client-level retry shown above a POST that sets `retry: { attempts: 0 }` is off for that request.

### What declares

- **The violation:** `Mail.Transport` (`Mail.Smtp`, `Mail.Capture` and mail-resend's `Transport` inherit it; no key, since SMTP cannot honour one), `Sms.Transport` (`Sms.Capture` and sms-twilio's `Transport` inherit it), `Http.Request`, `Queue.Enqueue` and `Queue.EnqueueMany` (the `QueueSql.TransactionalEnqueue` kinds inherit both the hazard and the `id` mark).
- **`repeated` slots:** `Queue.Consumer.invoke` and `onDead.invoke`; every durable backend body, beside its `replayed`; `Durable.Idempotent.steps`.
- **Marks:** `Http.Request.method`, `idempotencyKey` and `idempotent`; `Idempotency.Once.key`, `IdempotencySql.Once.key`; `Queue.Enqueue`'s `id` and `Queue.EnqueueMany`'s `messages[].id`. An `id` clears on any queue: every shipped queue is a `Queue.AddressableQueue`, and the queue docs state that a queue honouring ids must be addressable; a library taking `{ kind: Queue.Queue }` as a resource input constrains it to `Queue.AddressableQueue`.
- **Deliberately unmarked:** `Fs` (every write replaces whole), `Ai`, `Broadcast.Publish` (a duplicate hint is harmless; its `replayed` violation is untouched), telemetry kinds, in-store operations (api-key, session, identity, authz, graph, kv, ai-conversation), kinds decided by text (sql, shell, mcp-client tool calls), `Telo.Sequence`, `Telo.Value`, `Telo.OpenUrl`, and the crawl slots (a follow-up, once the attribute exists). A transaction of inserts retried on a serialization failure stays accepted; one holding `QueueSql.TransactionalEnqueue` needs an `id` on the enqueue, because the transaction may commit and a later step fail, so the retry would enqueue again (with an `id` the queue drops it).
- **Process:** the Node and Rust analyzers read the same attribute entries, violation inheritance and annotation from one shared vector set. The repeat walk joins the existing zone-walk gap in the Rust analyzer, so until that gap closes the check runs on the Node analyzer only: `telo run` on a Rust kernel does not refuse what the Node analyzer refuses, and `docs/extend/` says so. A hazardous call behind a `detached` dispatch inside a repeated region is not followed, and a `use: call` slot edge with no `inputs:` pointer is not judged.

### Durable workflows

A durable region journals completed steps and re-runs only the step in flight at a crash. That is at-least-once for an activity, so a mail send in a durable workflow without a key or guard is refused. The fixes are the provider's key where there is one, or a guard (`Idempotency.Once` keyed on a stable input) with the `in-flight` loop shown below: a crash mid-send that the resumer recovers within the claim's time finds its own dead claim held, and a throw there would settle the run as failed, so the body waits (`while:` around `Durable.Sleep`, spelled `Journal.Sleep` under the journal alias) and asks again. A `retry:` around a guarded send is refused.

## Verify

`telo check` and `telo run` both refuse:

- a mail send under a step's `retry:`, in a queue handler, and in a durable workflow without a guard;
- an implementation of `Mail.Transport` that declares no violation of its own (the abstract's mark is inherited);
- an unkeyed POST under a queue consumer; a POST whose `method` is `!cel "inputs.verb"`, whose resource bakes `method: POST` while the call omits it, or whose `idempotencyKey` is `uuidv4()`, `now()` or nullable;
- a guard keyed `uuidv4()` around a mail send, and a key read from `steps.*` (a created id, or a step that called `uuidv4()`) in a queue handler or a `Durable.Idempotent` body;
- a `Queue.Enqueue` without an `id`, and a batch with one `id` missing or a list expression calling `uuidv4()`;
- a `replayed` body without `repeated` (`ZONE_ATTRIBUTE_INCOMPLETE`);
- a mail send inside `Durable.Idempotent` without a guard, and a `Queue.Worker` or `Queue.Drain` with `retry: { attempts: 3 }` (or a computed budget) around `Idempotency.Once { mail }`, each naming "the consumer's `retry`";
- `retry: { attempts: 3 }` on a step invoking `Idempotency.Once { mail }`, on the same step wrapped in a one-step `Telo.Sequence` and in a Sequence with a later step, on a guarded send inside a queue handler, and on a durable step around a guarded send — one verdict for all.

Both accept:

- GET, PUT and DELETE written at the call, GET by omission, and a resource that bakes `method: GET`;
- a POST with `idempotencyKey`, and a POST with `idempotent: true`;
- a `Queue.Enqueue` with a stable `id`, and a literal `Queue.EnqueueMany` whose items all write one, in a queue handler;
- a mail send inside `Idempotency.Once` with a stable key in a queue handler whose worker has `retry: { attempts: 0 }`, the amended Receipts application and the durable After (`telo check` accepts both; a run killed inside the send and resumed within the claim's time parks, then completes with one `Once` execution recorded; a deferred `in-flight` delivery comes back without counting an attempt);
- `attempts: 3` around a keyed POST and around an `id`'d enqueue;
- `QueueSql.TransactionalEnqueue` inside `IdempotencySql.Once` under queue redelivery;
- `retry:` around a `Sql.Transaction` of inserts;
- keys written as `inputs.messageId`, `delivery.messageId` at a worker's `inputs:` and `variables.k`, and `steps.a.result.id` at a step's own `inputs:` under its own retry or inside a `replayed` region;
- the same `uuidv4()` key at a top-level retried step's own `inputs:`.

Further checks:

- A resource called with GET at one step and POST at another is refused only at the POST step under a repeat.
- An undeclared third-party kind under retry reports nothing.
- `telo check` refuses an unkeyed POST under an `Http.Request` `retry: { attempts: 3 }`, `retries: 3`, `retry: { attempts: !cel "variables.n" }` and a retrying client with the request writing none, each naming the field that retries; it accepts the same POST with `idempotencyKey` or `idempotent: true`, a GET or PUT under any of them, and a request writing `retry: { attempts: 0 }` over a retrying client.
- An `Http.Request` POST with `idempotencyKey` to a local counting server answering 503 under `retry: { attempts: 2 }` is received three times, each with the same `Idempotency-Key` header, and a `tavily` search under a step's `retry:` or a retrying client passes `telo check`; `modules/anthropic`, `modules/openai` and `crawl-ai` tests pass `telo check` unchanged.
- A message handed back by `defer:` or a shutdown handback after a completed `Idempotency.Once` replays; after a failed body the key is free and it runs again.
- A malformed `x-telo-idempotent-input` value is a `SCHEMA_VIOLATION` of the built-in schema.
- An Anthropic or OpenAI model under a step's `retry:` or in a queue handler passes `telo check`: its `request` slot carries no inputs in the manifest.
- `tests/check-run-agreement.yaml` has a row for each refusal; both analyzers pass the shared vector set for the attribute entries, violation inheritance and the annotation.

## Delivery obligations

- `telo release floor` for every module that adopts the new surface, and release fragments through `telo release add`.
- The execution-zones spec gains `repeated` and the `replayed` requirement (§4.1.1 attribute table), the guard-ends-region rule and violation inheritance along `extends` (§4.3), and the step-retry region; the spec says in §4.1 and §4.3, and the `repeated` data entry's description says, that `repeated` states a fact about its contents rather than a guarantee, and that its violation is discharged by a stable value at a marked member or a nested `idempotent` slot (unlike `noSuspend`, whose violation is a property of the kind however it is configured); the `idempotent` entry, spec row and guides carry the reworded promise; the `analyzer/nodejs` guide gains the annotation.
- `docs/extend/execution-zones.md` and the hub guides list that `replayed` now requires `repeated`; a `docs/extend/` guide covers declaring a hazard, a mark and a guard, that a request's and a client's own `retry` are judged like a step's, that a guard never discharges a retry, that `state: in-flight` means ask again (`defer:` in a queue handler, a `while:` loop around `Durable.Sleep` in a durable body, a hand-written `while:` is not a region), that a keyless effect under a consumer takes `attempts: 0` or a key, that `onDead.invoke` re-runs cannot be turned off so a keyless alert there can repeat after a failed send, and that a key built from `delivery.attempt` is not a stable key, what a guard does not promise, and the Rust limit.
- Every in-repo `examples/`, `starters/`, `blueprints/` and `tests/` manifest is checked with `telo check` (`pnpm run check:examples` covers the examples) and fixed or given a key, `idempotent: true` or a guard where the new refusal reaches a send, an unkeyed POST or an id-less enqueue under a repeat.
- The built-in schema models the annotation's value shape (`true` or `{ enum, defaultAt? }`).
- The `run` fixtures `retried-live-target.yaml` and `retried-live-legacy.yaml` (POSTs under a retry) each write a literal `idempotencyKey` so they keep testing only `LIVE_VALUE_RETRIED`, and a client-level retry fixture is added to its test; the `LIVE_VALUE_RETRIED` diagnostics row stays as it is.
- `exa`, `kagi` and `tavily` each get a fragment and a measured floor; the `http-client` module docs and the primer's retry paragraphs say the request's own `retry` re-sends every method.
- A benefits-ledger entry: duplicate-effect protection.
- The authoring-agent primer, and the hub guides the change touches.
- Module docs and READMEs updated with each module's change; the queue docs state the per-item mark rule, that an id is honoured only by an addressable queue, and that `retention` must cover the redelivery window of whatever enqueues with an id; the containment walk enters templated kinds' bodies if it does not already.

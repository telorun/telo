---
sidebar_label: Repeat Safety
slug: /extend/repeat-safety
description: "Declare that a kind is not safe to repeat, which input makes it safe, and which slot repeats its contents, so telo check refuses a retried charge or a redelivered email before it runs."
---

# Repeat safety

Telo repeats work in three places: a step's `retry:`, a queue consumer that is
redelivered a message, and a durable region that re-runs its body after a crash.
Whether the repeated work is safe to repeat is a fact about the **kind**, so the
kind says so, once, and `telo check` and `telo run` hold every manifest to it.

A kind that declares nothing is never refused and never warned about. Only a kind
that carries a hazard declares it.

This page is the guide for a kind author; the contract is
[`kernel/specs/execution-zones.md`](../../kernel/specs/execution-zones.md) §4.3.1,
and the zone vocabulary it builds on is in [Execution zones](./execution-zones.md).

## What an author sees

A plain `retry:` on the call that sends is legal. It repeats only a failure after
which the kind proves nothing took effect:

```yaml
kind: Telo.Application
metadata: { name: Welcome }
imports:
  Mail: ../mail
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

A refused connection or a temporary `4xx` reply (`ERR_MAIL_NOT_SENT`) is tried
again. A timeout after the message was handed over (`ERR_MAIL_UNAVAILABLE`), a
refusal (`ERR_MAIL_REJECTED`) and an uncoded error end the retry at once and raise
the original failure; the log says so with `telo.retry.withheld`. A retry that
would also repeat other steps is refused:

```yaml
kind: Telo.Application
metadata: { name: SignUp }
imports:
  Mail: ../mail
  Http: ../http-client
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

```text
telo.yaml:12:11  error  Mail.Smtp is not safe to repeat: a message already accepted
cannot be taken back, so a repeat delivers it to the recipients a second time. It runs
again: the step's `retry` (attempts: 3) repeats the whole Telo.Sequence, and a failure
after this call comes when it may already have taken effect. Fix, in this order: write a
stable value at an input that clears it (this kind has none); place the call in a guard
with a stable key, or put `retry` on the step that calls it, where only a failure after
which nothing took effect (`ERR_MAIL_NOT_SENT`) is repeated, and on each other step that
needs one; remove the retry.  ZONE_ATTRIBUTE_VIOLATED
```

Putting the send in an `Idempotency.Once` with a stable key, or moving `retry` onto
`send` and onto `record`, makes it pass. The finding names the
region that repeats the call, the kind's reason, and the fixes in this order:

1. **The provider's key, or a safe value.** A stable value at an input the kind
   marked, such as an idempotency key, an enqueue `id` or a safe `method`. Every
   failure is then repeated, an unknown outcome included.
2. **A guard.** Place the call in a slot that declares `idempotent`
   (`Idempotency.Once`) keyed on a stable value. It clears a redelivery or a re-run,
   and under a retry it replays a completed send and passes a failed body's verdict on.
3. **A retry placed on the call.** For a kind that [marks the codes](#the-codes-that-prove-nothing-happened)
   after which nothing took effect, put `retry:` on the step that calls it.
4. **Move the call out of the region, or remove the repeat.**

## The hazard

A kind that is not safe to repeat declares `x-telo-violates-zone` with the
`repeated` attribute at its schema root. The value is the reason — the
consequence, not the condition — and the diagnostic quotes it:

```yaml
kind: Telo.Abstract
metadata:
  name: Transport
  description: Sends one email and returns which recipients were accepted.
extends: Telo.Operation
inputType: !ref Message
outputType: !ref SendResult
schema:
  type: object
  x-telo-violates-zone:
    repeated: >-
      a message already accepted cannot be taken back, so a repeat delivers it to
      the recipients a second time
```

**A kind's violations are the union along `extends`.** An implementation of this
abstract carries the mark without declaring anything and can never drop it, so a
backend you did not write is checked too. Declare the hazard on the abstract when
every implementation has it.

## The mark

A mark says which input clears the hazard. `x-telo-idempotent-input` goes on a
member of the kind's `inputType`:

```yaml
inputType:
  type: object
  required: [url]
  properties:
    url: { type: string }
    method:
      type: string
      x-telo-idempotent-input:
        enum: [GET, HEAD, OPTIONS, TRACE, PUT, DELETE]
        defaultAt: [/inputs/method, /method]
    idempotencyKey:
      type: string
      minLength: 1
      x-telo-idempotent-input: true
    idempotent:
      type: boolean
      x-telo-idempotent-input: { enum: [true], defaultAt: [/inputs/idempotent, /idempotent] }
```

- **`true`** — a stable value at the member clears the call, the way a provider's
  key does.
- **`{ enum: [...] }`** — a literal in the list clears it, the way a safe method
  does. The literal is compared as written: `get` and `!cel "inputs.verb"` clear
  nothing.
- **`defaultAt`** — where your controller takes the value from when a call omits
  the member: a pointer into the kind's own configuration, or a list of them with
  the highest precedence first. A single pointer and a list of one mean the same.
- The mark may sit on a member of the items of a top-level array member (a batch's
  `messages[].id`): the call is cleared when the list is a literal whose every item
  writes the member, or an expression whose element type has it required and not
  nullable.

Anywhere else the mark clears nothing, which refuses — the safe direction.

**Declare and list every field your controller falls back to**, in the order it
reads them. A field it reads and the mark does not name is a value the check never
sees: a resource that sets `method: POST` there would be judged as the default
`GET`, accepted, and sent twice. The value judged for an `enum` mark is found in this
order, and the first step that finds one decides, whether or not it clears:

1. What the call writes: a literal, `null` and an expression all count, and so does a
   whole `inputs:` map written as one expression.
2. The member's own `default:` in the contract, which is filled into the call before
   your controller sees it. A member that has one takes no `defaultAt`.
3. Each `defaultAt` place in order, as written on the resource or handed over by the
   `base:` mapping that builds it. `null` counts as written, and an expression there or
   above it counts and never clears.
4. Where no place is written at all, the schema `default:` of each place, in the same
   order.
5. Nothing: the member does not clear the call.

Step 3 looks at every place before step 4 reads any default, so with the marks above a
resource that writes `method: POST` beside an empty `inputs:` is a POST even when
`inputs.method` declares `default: GET`.

A default written only inside a shape the member references (behind a `$ref`) is not sent to the controller, so it clears nothing: write `default:` beside the `$ref`.

A mark is refused as `SCHEMA_VIOLATION` when it is malformed, when `defaultAt` is an
empty list, repeats a pointer or stands beside the member's own `default:`, and when a
pointer names no member your kind's `schema:` declares. A pointer never crosses a
reference slot: what another resource holds is that resource's to declare.

**A value is stable** when it cannot be null and a repeat sends it again
unchanged. `inputs.*`, `variables.*`, `secrets.*`, a slot binding such as
`delivery` and a constant are stable; `uuidv4()`, `now()`, `clock` and an
unresolved module call are not. A read of `steps.*` or `resources.<name>.status` is
not stable either, because a redelivery recomputes it — the finding says so and
proposes `inputs.<…>`. A durable body records each step's own `inputs:`, so any value
but null is stable there; what a templated kind's body computes, and what runs inside
a transaction, is computed again on a resume. Compute such a value in a step of the
durable body and pass it in `inputs`. A key built from
`delivery.attempt` changes on every attempt, so the service recognises no repeat,
while the check and the run both take it for a key and repeat an unknown outcome.
Use `delivery.messageId`.

A step's own `inputs:` are the exception: a step's retry reuses the inputs it
evaluated once, so a `uuidv4()` key at a retried step's own `inputs:` is
accepted for that retry — and for no redelivery.

## The codes that prove nothing happened

A key is not always available: SMTP has none, and a webhook receiver may ignore
one. A kind with no key says which of its failures leave nothing behind, by
marking the code in its `throws:`:

```yaml
throws:
  codes:
    ERR_CHARGE_DECLINED:
      retryable: false
      description: The card was declined. Charging again fails the same way.
    ERR_CHARGE_NOT_SUBMITTED:
      retryable: true
      description: The payment service could not be reached, so the charge was never submitted.
    ERR_CHARGE_UNKNOWN:
      description: The service timed out after the charge may have been submitted.
```

`retryable: true` promises two things: after this failure **nothing the call does
took effect**, so calling again is safe, and a repeat may succeed. A failure whose
outcome is unknown is not marked, and a refusal for good is marked
[`false`](#the-codes-no-retry-can-change).

- It counts only on a kind whose `extends` chain declares the `repeated` violation
  (above). On a definition without one, every failure is already repeated, so the
  mark would mean something else; it is refused as `THROWS_RETRYABLE_INVALID`, and
  at registration as `ERR_THROWS_RETRYABLE_INVALID`. A `Telo.Abstract` may carry a
  mark whatever its hazard, so a shared code list can serve both reads and effects;
  a kind inheriting it with no hazard simply ignores it.
- It is inherited per code along `extends`: a kind restating the code keeps the
  mark, and no kind removes or changes one.
- It speaks for the whole call, a templated kind's body included.
- Throw the code, as an `InvokeError`, only when you can prove that nothing left:
  a connection refused before a byte was written, a reply saying the message was
  not taken. Anything you cannot place is the unmarked code that says the outcome
  is unknown. A transport written before the mark existed throws only that one, so
  it is attempted once.

What the app author writes does not change: a plain `retry:` on the call. The
kernel keeps a **record** per attempt. A call to a kind with marked codes enters
it as "may have taken effect" before its controller runs, and leaves it again
only when the call fails with one of its marked codes, or carries a value at an
input marked `x-telo-idempotent-input`. A retry re-attempts while the record is
clean, after its other limits (a code marked `retryable: false`, `nonRetryable`,
cancellation, contract errors) and its budget. The record is what a step `timeout:` cannot lie about: the deadline
replaces the failure and turns a late answer into a failure too, yet the send
still went out.

| The call | A retry directly on it |
|---|---|
| failed with a code marked `retryable: false`, whatever the kind | not repeated; the failure is raised at once |
| a kind with no hazard, or a GET | every other failure repeated |
| cleared by a key or a safe value | every other failure repeated, an unknown outcome included |
| failed with a marked code | repeated |
| failed with any other code, an uncoded error, or was cut off by a step `timeout:` | not repeated; the failure is raised unchanged and `telo.retry.withheld` is logged |
| a kind with the hazard and no marked code | refused by `telo check` |
| a retry around a sequence or template body holding it, the call unguarded | refused by `telo check` |
| the same, the call inside a stable-key guard at any depth | accepted: a completed guard is replayed, a failed one passes its body's verdict on |

**An unguarded send in a composite stays refused**, although the record would keep
it safe: the retry would end at the send and silently cover nothing after it, so a
brief failure of a later step would end the work with a green check. Place the
send in a guard with a stable key (`Idempotency.Once`), or put a `retry:` on the
step that sends. A guard that completed takes back what ran inside it: the key is
settled, so a re-attempt replays the result and goes on to the steps after it. A
guard that failed leaves its body's verdict as it stands: `ERR_MAIL_NOT_SENT` is
clean, `ERR_MAIL_UNAVAILABLE` blocks, and so does a completed send followed by a
lost claim. A guard whose key can change between attempts (`uuidv4()`, a `steps.*`
read) is refused.

**`nonRetryable`** still narrows. A guard that must run in the caller's
transaction (`IdempotencySql.Once`) keeps its key only once that transaction
commits, so it clears when the call that opened the outermost such transaction
inside the attempt returns. A transaction opened outside what is retried is not
looked through. The finding says: "The `IdempotencySql.Once` around it records its key in an `atomic` zone opened outside what is retried, where a failed attempt leaves it recorded, so the next attempt would skip the call and report success." Put the retry on the send inside it.

A call the check cannot see, because a controller composes its inputs in code,
still counts at run time. Detached work carries no record and blocks nothing.

## The codes no retry can change

Some failures come back however often the call is made: an address the client is
configured never to reach, a value that cannot be parsed. Mark such a code
`retryable: false`, and a plain `retry:` raises it at once, with no wait and no
further attempt:

```yaml
throws:
  codes:
    ERR_ADDRESS_REFUSED:
      retryable: false
      description: The address is outside what this client may reach.
    ERR_ADDRESS_SILENT:
      description: The address did not answer.
```

`false` promises one thing: **calling again with the same inputs fails the same
way**. Leave a code unmarked when a later call may end differently, because a remote
service may answer otherwise, a limit may reset or a record may appear.

- It needs no hazard, so a read may carry it.
- It is inherited per code along `extends`, like `true`. One code marked both ways
  along a chain is `THROWS_RETRYABLE_INVALID`, and `ERR_THROWS_RETRYABLE_INVALID` at
  registration.
- The mark belongs to the failure and travels with it. A `retry:` around a sequence
  holding the call and a queue consumer both stop.
- A failure that was caught no longer counts. When a `catch:` recovers and a later
  step fails, or a `throw:` raises another failure, that new one is what a retry
  judges.
- A caller that chooses not to repeat a code you left unmarked lists it in its own
  `nonRetryable`.

## A loop of your own

A kind that repeats a handler itself (a worker, a dispatcher) holds a retry
policy and ties it to the call with `x-telo-retry-for`
([Step bodies](./step-bodies.md#a-retry-policy-your-kind-holds-itself)). Say that
your controller honours the record with `honorsRetryable`:

```yaml
retry:
  $ref: telo://manifest#/$defs/RetryPolicy
  x-telo-retry-for: { slot: /invoke, honorsRetryable: true }
```

A loop whose kind promises at-least-once delivery of a message is the exception, and
the one place a loop repeats an unknown outcome on purpose (an alert dispatcher: a
duplicate alert is better than a missed one). It must bound the calls it makes for one
message, a claim that lapsed included, must hand every call an identity that is the same
on each repeat, and must not declare `honorsRetryable`. Such a loop ties no policy to a slot, so the check
refuses nothing under it; write the identity where the target takes a key.

A loop that makes no such promise stays judged as before: a call that is not
cleared under it is refused, so a module published earlier stays safe. The promise
is that each attempt runs under `openAttempt()` from `@telorun/sdk`, dispatched
with the context it answers, and that the loop asks `repeatable` last, after
`isRetryable` and its budget. When `repeatable` is false and budget was left, log
`telo.retry.withheld` at `warn` (`error.type`, `telo.resource.kind` and
`telo.resource.name` from `blockedBy`, `telo.retry.attempt`, `telo.retry.attempts`)
and raise the original failure unchanged.

- `{ honorsRetryable: { unless: /retryOn } }` stops honouring the record where a
  top-level field of the same resource is written, for a kind whose own field asks
  for repeats the record would contradict. `telo check` then holds a call that is
  neither safe nor keyed to the old rule where the field is written.
- Without `slot`, the policy re-attempts the resource's own call or, on a
  dependency (a client), the calls made through it. Without `slot`, `codes` is
  `RETRY_FOR_INVALID`, as is a policy naming neither `slot` nor `honorsRetryable`.
- A dependency's retry is honoured only when the dependency's field and the
  callee's field of the same name both declare it.
- Nested loops each open their own attempt inside the enclosing one: a call that
  blocks the inner attempt blocks every enclosing one. Concurrent calls: any one
  blocks.

## The slot that repeats

A slot whose contents may run again after an earlier run may have taken effect
declares `repeated` in its zone provision:

```yaml
invoke:
  x-telo-ref: { kind: Telo.Executable, use: trigger.inbound, inputs: /inputs }
  x-telo-provides-zone:
    repeated: >-
      a lease that lapses mid-handler hands the message to another consumer after
      the handler's effects may already have happened
```

A queue consumer's handler and `onDead` handler, a durable region's body and
`Durable.Idempotent.steps` declare it. **`replayed` requires `repeated`**: the
step in flight when a run stopped has no record, so it runs again.
A backend body that declares `replayed` alone is `ZONE_ATTRIBUTE_INCOMPLETE` — one
`repeated: <reason>` line fixes it.

Unlike `noSuspend`, whose violation is a property of the kind however it is
configured, `repeated` states a **fact** about the contents. A fact is something a
call can be made safe against, so the violation is discharged by a mark or a guard
and is never a runtime error of its own.

A kind that repeats its handler on a failure holds a retry policy beside the slot
and ties them with `x-telo-retry-for`
([Step bodies](./step-bodies.md#a-retry-policy-your-kind-holds-itself)); the repeat
check reads that annotation too, so the policy is a retry region over the slot,
judged like a step's, and accepted over a call that marks codes when the policy
[honours the record](#a-loop-of-your-own).

## The guard

A slot that declares `idempotent` — its second execution after a completed one is
a no-op — is a **guard**. The attribute's promise is narrow: *a failed execution
may run again*. `Idempotency.Once`, `IdempotencySql.Once` and `Durable.Idempotent`
declare it.

```yaml
invoke:
  x-telo-ref: { kind: Telo.Executable, use: call }
  x-telo-provides-zone:
    idempotent: >-
      the claim settles the key with this body's result, so a second execution after
      a completed one replays that result instead of running the body again; a
      failed body frees the key and runs again
    noSuspend: >-
      the claim is renewed only while this body runs, so a body that parked here
      would outlive the claim
```

A guard ends a redelivery or re-run region for what it contains, at any depth.
Two conditions keep that honest:

- The guard's own `key` is marked `x-telo-idempotent-input: true`, and the call
  supplies a **stable** one. A guard keyed `uuidv4()` claims a fresh key on every
  redelivery and dedupes nothing, so it ends nothing.
- The slot does not also declare `repeated`. `Durable.Idempotent` declares both, so
  it ends nothing: what is inside is still checked.

A guard of your own opens its slot with `ctx.withZone` in the controller: the kernel reads the completion of a guard from the zone it opens, and without one a completed guard clears nothing under a retry.

## A retry is judged like a step's, wherever it is written

One retry gets one verdict, whether it is written on a step, on the invoked
resource, on a client, or on a consumer:

- a step's `retry:` — any `attempts` but a literal `0`; a computed budget counts;
  `targets:` steps included;
- the invoked resource's own retry field or deprecated `retries:`, and, when it
  writes neither, the same fields of a resource it holds through a `use: dependency`
  slot (`Http.Request.retry`, then its `client`'s `retry`) — whatever makes the
  call: a step, a route, a schedule or a bare boot entry, which calls with `{}`;
  the entries a templated body starts with `run:` or `targets:` are called the
  same way;
- a policy tied to a slot with `x-telo-retry-for` (`Queue.Consumer.retry`).

**One order says which count holds**: the resource's own `retry.attempts`; else its
own deprecated `retries`, `0` included; else none, where it writes a `retry` with no
`attempts`; else, writing neither, the dependency's, read the same way. A schema
default of `0` counts as not written. A kind that takes the deprecated count beside a
policy must honour it over a dependency's policy, so that what runs is what was
checked.

A request's and a client's own `retry` give the same verdict as a step's. A GET,
HEAD, OPTIONS, TRACE, PUT or DELETE, a call with an `idempotencyKey` and one
stating `idempotent: true` repeat every failure. Any other request repeats only
`ERR_NETWORK_UNREACHABLE` — the name, the connection or the server's certificate
failed, so nothing was sent — and never a status, a timeout, a proxy failure or
`ERR_NETWORK_CONNECTION_LOST`. A `retryOn` written on such a request under a
non-zero budget is refused, as it would do nothing. A client that sends its own
repeatable POST passes `idempotent: true` on the request it builds.

**A guard clears a retry only through the marked codes.** A retry fires only
after a failure, and a guard frees its key when its body fails, so the retry would
run the body again. What makes `retry:` around `Idempotency.Once { mail }` legal is
the guarded kind's [marked codes](#the-codes-that-prove-nothing-happened): a failed
guard passes its body's verdict on, and a completed one is replayed, even inside a
`Telo.Sequence`. A guarded kind that marks nothing (`Queue.Enqueue` without an
`id`) stays refused under a retry.

**A templated body is inside the repeat too.** What a body's `invoke:`, `run:`,
`provide:` or `targets:` calls is repeated with the instance. An entry started by
`run:` or `targets:` receives neither the caller's inputs nor the definition's
`inputs:`, so a key passed to the instance clears nothing there: bake a safe value
into the entry where the kind reads one (`defaultAt`), or start a `Telo.Sequence`
whose step passes the key. A service started there is repeated with the instance,
while the handlers it registers (`use: trigger.*`) are not.

## What a guard does not promise

- It clears a repeat that follows the guarded body's **completion**. A failure
  after the effect — a timeout after the provider accepted the message — frees the
  key. Only the provider's key closes that; a retry directly on a guarded kind
  with marked codes repeats just the failures that sent nothing, and a kind with
  neither a key nor marked codes is narrower, not safe.
- It is as durable as its store. A process-local store is forgotten by a restart
  or a second replica, and one declared in a `with:` scope at the end of each run of
  that scope: a retry around the sequence opening it sends again, and `telo check`
  accepts it. Declare such a store outside what is repeated.
- It lasts as long as its `ttl` (a ledger's `retention`). A re-attempt that starts
  after the key expired runs the body again, so make it longer than the longest
  delay of every retry around the guard.
- `state: in-flight` means another caller holds the key, or held it when it died,
  and the body did **not** run. Ask again after the claim's time: `defer:` in a queue handler, a `while:` loop around
  `Durable.Sleep` in a durable body. A hand-written `while:` is not a region; it neither repeats a call
  by itself nor ends a region.
- A consumer's retry budget also counts the attempt of a claim whose lease lapsed,
  so `retry: { attempts: 0 }` dead-letters a crashed worker's message instead of
  redelivering it to the guarded handler. `defer:` and a shutdown hand-back are not
  counted and still re-run the handler.
- **`onDead.invoke` re-runs cannot be turned off.** It runs again for as long as it
  fails, unless its failure is marked `retryable: false`. A guarded alert that was sent is replayed, so a later step's failure runs
  the sequence again; an alert proved unsent (`ERR_MAIL_NOT_SENT`) runs again. When
  its outcome is unknown, `onDead` is not run again: the worker logs
  `telo.retry.withheld` and marks the message dead under the failure that killed
  it. Put the alert last.

A consumer repeats a handler with a plain `retry:`, and only after the failures
the kind marks. The send may be the handler itself, or sit anywhere in it inside a
guard with a stable key; an unguarded send inside a sequence is refused. An effect
with a key takes the key alone.

## Putting it together

A payments library declares the hazard once, marks the input that clears it and
marks the code that proves nothing was submitted:

```yaml
kind: Telo.Library
metadata: { name: Acme, version: 1.0.0 }
exports: { kinds: [Charge] }
---
kind: Telo.Definition
metadata: { name: Charge }
extends: Telo.Operation
controllers:
  - pkg:telo/local/js?path=./nodejs/acme.mjs&local_path=./nodejs/src/index.ts#Charge
throws:
  codes:
    ERR_CHARGE_DECLINED:
      retryable: false
      description: The card was declined. Charging again fails the same way.
    ERR_CHARGE_NOT_SUBMITTED:
      retryable: true
      description: The payment service could not be reached, so the charge was never submitted.
    ERR_CHARGE_UNKNOWN:
      description: The service timed out after the charge may have been submitted.
inputType:
  type: object
  required: [amount]
  properties:
    amount: { type: integer }
    requestId:
      type: string
      minLength: 1
      x-telo-idempotent-input: true
    dryRun:
      type: boolean
      x-telo-idempotent-input: { enum: [true] }
outputType: { type: object }
schema:
  type: object
  x-telo-violates-zone:
    repeated: a charge already made is made again by a repeat, so the customer pays twice
```

An application retries the keyed charge freely, retries the unkeyed one after
`ERR_CHARGE_NOT_SUBMITTED` only, and is refused where one retry would cover both:

```yaml
kind: Telo.Application
metadata: { name: Billing }
imports:
  Acme: ./acme
targets:
  - invoke: { kind: Acme.Charge }
    inputs: { amount: 100, requestId: order-77 }
    retry: { attempts: 3 }
  - invoke: { kind: Acme.Charge }
    inputs: { amount: 100 }
    retry: { attempts: 3 }
  - name: both
    retry: { attempts: 3 }
    invoke:
      kind: Telo.Sequence
      steps:
        - { name: charge, invoke: { kind: Acme.Charge }, inputs: { amount: 100 } }
        - { name: again, invoke: { kind: Acme.Charge }, inputs: { amount: 5, requestId: x } }
```

```text
telo.yaml:14:11  error  Acme.Charge is not safe to repeat: a charge already made is made
again by a repeat, so the customer pays twice. It runs again: the step's `retry`
(attempts: 3) repeats the whole Telo.Sequence, and a failure after this call comes when
it may already have taken effect. Fix, in this order: write a stable value at
`requestId` in the call's inputs, or `dryRun: true` (where that is true of the call) in
the call's inputs; place the call in a guard with a stable key, or put `retry` on the
step that calls it, where only a failure after which nothing took effect
(`ERR_CHARGE_NOT_SUBMITTED`) is repeated, and on each other step that needs one; remove
the retry.  ZONE_ATTRIBUTE_VIOLATED
```

## Where the check stops

- The alert dispatcher repeats a notification whose outcome is unknown, on purpose. No integration is refused; pass `notification.id` where the target takes a key (`idempotencyKey: !cel "notification.id"`).
- A kind that extends a consumer or a guard with `base:` declares its own slots, so the
  zone and the retry policy of the kind it extends are not read through it: a mail
  handler of a `base:` child of a queue worker is accepted. Declare
  `x-telo-provides-zone: { repeated: <reason> }` on the child's own slot, or write the
  child as a templated kind, whose body is checked.
- A templated kind's body is judged where the kind is used, not in the library that
  declares it: a retry around a mail send written in the body passes the library's own
  `telo check` and is refused in every application using the kind. Check a manifest that
  uses each templated kind before publishing it.
- A `detached` dispatch is neither followed nor judged, and a slot with no
  `inputs:` pointer is walked but not judged: its holder composes the call in
  code, so the holder's own declaration speaks for it.
- A slot whose call comes later (`use: trigger.*`: a route, a schedule) is outside
  a region around its holder, so only the callee's own retry is judged there.
- `inputs.*` is stable wherever it is read and is not traced to the call that passed
  it: a step that runs again (in a queue handler, or inside a transaction in a
  durable body) and passes `uuidv4()` into a nested sequence, whose own step uses it
  as the key, is accepted, and sends another key each time.
- A process restart or a second replica re-running `targets:` is not a region;
  Telo cannot see the deployment.
- **The Rust analyzer does not run the repeat check yet.** It reads the same
  attribute data, violation inheritance and annotation, but walks no zone, so
  `telo run` on a Rust kernel does not refuse what the Node analyzer refuses. Run
  `telo check` with the Node CLI.
- A key that is written but unstable (`uuidv4()`) at a `true` mark stays refused
  under a retry that honours the record, since the run would read it as a key and
  repeat an unknown outcome under a new one. A computed or unlisted value at an
  `enum` mark is accepted: the run reads the real value.
- A kind from the hub that declares nothing is unchecked.

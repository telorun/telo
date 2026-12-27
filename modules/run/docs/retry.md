---
description: "Re-attempting a step that failed: what retry retries, what it refuses to, and what must not be passed to it"
sidebar_label: Step retry
---

# Retrying a step

Any dispatch site can carry a `retry:` policy — a step in `Telo.Sequence`, `Run.Iteration`, `Run.Loop` or `Run.Projection`, **and an entry in an Application's `targets:`**. They are one kernel-owned shape (`telo://manifest#/$defs/InvokeStep`), so `{ invoke, inputs, when, retry }` means the same thing wherever a target is named:

```yaml
steps:
  - name: Charge
    invoke: !ref PaymentApi
    inputs:
      amount: !cel "inputs.amount"
    retry:
      attempts: 3          # re-attempts AFTER the first try, so up to 4 calls
      initialDelay: 250ms  # before the first re-attempt
      factor: 2            # 250ms → 500ms → 1s …
      maxDelay: 32s        # ceiling per wait
      jitter: full         # each wait picked uniformly from [0, delay]
```

Every field above is its default, so `retry: { attempts: 3 }` is the whole policy in the common case. `initialDelay` and `maxDelay` are durations (`250ms`, `1m30s`), and an integer is read as that many milliseconds, so `initialDelay: 250` — the spelling older manifests carry — is the same policy. A negative delay is refused by `telo check`, and when the resource holding it is created: both slots are `Telo.Duration` bounded `minimum: 0s`, as a `retryAfter` result is, and `timeout:` is bounded `exclusiveMinimum: 0s`. The field names are `Http.Request`'s, deliberately: two spellings of backoff in one standard library would make the word change meaning depending on where it is written.

`jitter: full` is the default because retries that failed together should not re-attempt together — a fleet that lost a dependency at the same instant otherwise rebuilds the same thundering herd on every wait. Set `jitter: none` when a test needs a deterministic schedule.

## What gets retried

**A domain failure, and nothing else.** There is no status to classify at this level, so the rule cannot be a positive list — what there is instead is an explicit instruction, since a step carries `retry:` only because someone wrote it. Three things are excluded, and none needs a judgement call:

- **Cancellation.** The invocation has been asked to stop; re-issuing it ignores that.
- **A contract violation** — `ERR_INPUT_INVALID`, `ERR_OUTPUT_INVALID`, `ERR_CONTRACT_UNRESOLVABLE`. These are the kernel's verdict on the *shape of the call*, not on the work. They are a property of the manifest, so every re-attempt fails identically; retrying one only puts `attempts × maxDelay` of sleeping between a typo and the message naming it.
- **A failure whose kind says that a repeat fails the same way** — a code it marks `retryable: false`, such as `ERR_HTTP_EGRESS_DENIED`, a destination the client may not reach. It ends the loop at once, and one around a sequence it fails too. A failure your `catch:` handled does not count.

Everything else is retried, including an error a `catch:` would have matched — unless the failed attempt made a call that [may have taken effect](#a-call-that-may-have-taken-effect-is-not-repeated). `retry:` runs first — it is per-dispatch, and `try`/`catch` sees only what survives the budget.

## Codes that end the loop: `nonRetryable:`

The built-in exclusions are the ones decidable *without judgement*. Whether any other **domain** failure is worth re-attempting is not decidable here at all: an `ERR_PAYMENT_DECLINED` and an `ERR_UPSTREAM_TIMEOUT` are the same shape to this loop, and only you know that re-presenting a declined card changes nothing.

```yaml
- name: Charge
  invoke: !ref chargeCard
  retry:
    attempts: 3
    nonRetryable: [ERR_PAYMENT_DECLINED, ERR_CARD_EXPIRED]
```

A named code ends the loop at the first failure and propagates unchanged. `telo check` warns about a code the target cannot throw — its declared throw union is bounded and lacks it (the step's own `ERR_STEP_TIMEOUT` counts when it declares `timeout:`) — since a code nothing raises ends nothing. Without it a terminal failure consumes the whole budget — which for a non-idempotent target is not merely wasted time but N extra attempts at a side effect.

It **narrows** the loop rather than disabling it: a code the list does not name is retried exactly as before. And it is per-code rather than a predicate because a code is what crosses every boundary this has to survive — a manifest declares it, `catches:` already matches on it, and a durable backend ships it as data. Both hosted engines express the same knob (Temporal's non-retryable error types, Restate's terminal-versus-retryable split), so a policy written here means the same thing wherever the step ends up running.

## Waiting what the failure asks: `retryAfter:`

A failure sometimes says when to come back — a rate limit's reset time, a lease's expiry — and the computed backoff knows nothing of it. `retryAfter:` is CEL over the failure just caught, `error` (`code`, `message`, `data`): a duration it yields is waited before the next re-attempt instead of the backoff, and `null` keeps the backoff:

```yaml
- name: Charge
  invoke: !ref PaymentApi
  retry:
    attempts: 5
    retryAfter: !cel "error.code == 'ERR_RATE_LIMITED' ? duration(string(error.data.retryInSeconds) + 's') : dyn(null)"
```

The wait is taken as stated — no jitter, since spreading it would come back early half the time — and capped by `maxDelay`. A CEL conditional's two branches answer one type, so the branch keeping the backoff is `dyn(null)`. `telo check` types `error.data` against the data each code of the target's throw union declares, so a misspelled field is caught before anything runs; a result that is neither a duration nor null fails the step with `ERR_INVALID_VALUE`.

## Bounding one attempt: `timeout:`

`timeout:` (a positive duration, or integer milliseconds) says how long **one attempt** may take. On elapse the dispatch is cancelled and the step fails `ERR_STEP_TIMEOUT` — and so does an answer that arrives at or past the deadline before the timer has run, so the outcome never depends on which of the two the runtime happened to process first:

```yaml
- name: Fetch
  invoke: !ref upstream
  timeout: 2s
  retry: { attempts: 3 }
```

Three things about it are deliberate.

**Per attempt, not per loop.** A budget spanning the retries would make the last attempt's allowance depend on how slow the earlier ones were, so you could not state what any single call is allowed to take. (Temporal's start-to-close is the same choice.)

**On the step, not on the target.** The target does not know who is waiting: the same `Http.Request` is a 30-second batch call from one step and a 500ms call on a request path from another.

**Enforced by cancellation, not by abandonment.** The step mints a cancellation scope linked to the caller's and threads it into the dispatch, so a target that honours cancellation *stops*. A `Promise.race` that merely rejected would leave the call running, holding its connection and eventually completing a side effect nobody is waiting on — which is usually the exact thing a timeout was adopted to prevent.

A timeout is **not** non-retryable by default: whether a slow call is worth re-attempting is your judgement, so `ERR_STEP_TIMEOUT` is retried like any other domain failure unless you list it. Around a send it is not, since the call may have gone out before it was cut off.

## A call that may have taken effect is not repeated

A retry fires after a failure, and the failed call may already have done its work: the mail server took the message and the connection dropped before its reply. Kinds whose calls cannot be taken back say so (a mail or text message, an `Http.Request` that is neither a read nor keyed, an enqueue without an `id`), and some also say which of their failures prove that nothing happened:

| Call | Repeated after |
| --- | --- |
| A mail send | `ERR_MAIL_NOT_SENT` |
| A text message | `ERR_SMS_NOT_SENT` |
| An `Http.Request` that is not a read and has no key | `ERR_NETWORK_UNREACHABLE` |

Around such a call a plain `retry:` repeats only those failures:

```yaml
- name: Welcome
  invoke: !ref mail
  inputs: { to: ada@example.com, subject: Welcome, text: Your account is ready. }
  retry: { attempts: 4 }
```

Any other failure ends the loop at once and is the step's outcome unchanged — an unknown outcome, an uncoded error, and an `ERR_STEP_TIMEOUT` whose call had not already failed with one of those codes, even when the call went on to succeed. When re-attempts were left, a `telo.retry.withheld` warning names the call that ended it. `nonRetryable:` still narrows further.

A call carrying a value that makes a repeat harmless (`idempotencyKey`, an enqueue `id`, a literal safe `method`, `idempotent: true`) is repeated after every failure but one marked `retryable: false`, as is every call of a kind that declares no such hazard.

`telo check` refuses what this cannot cover:

- **A call whose kind names no such failure**, an enqueue without an `id` for one. Write a stable value at the member the kind marks, or remove the retry.
- **A retry around a sequence holding such a call unguarded.** It would end at that call and silently leave every step after it uncovered. Place the call in a guard with a stable key, or put `retry:` on the step that calls it and on each other step that needs one.
- **A key that changes between attempts.** A step's own `inputs:` do not, because a retry reuses the inputs it evaluated once: `idempotencyKey: !cel "uuidv4()"` at a retried step is accepted.

A guard (`Idempotency.Once`) with a stable key holds such a call at any depth: once it completed, a re-attempt replays its result and goes on to the steps after it; one that failed is judged by the call it holds.

The same rule holds wherever the retry is written: a request's own `retry`, its client's, a queue consumer's.

## A live value cannot be retried

A stream is consumed by reading, so it exists exactly once. Passing one into a dispatch that may repeat means every re-attempt sends nothing — the first attempt drained it:

```yaml
  - name: Upload
    invoke: !ref Storage
    inputs:
      body: !cel "steps.Encode.result.output"   # a byte stream
    retry: { attempts: 3 }                      # ← LIVE_VALUE_RETRIED
```

The analyzer reports this as `LIVE_VALUE_RETRIED` before anything runs, on the step's own policy, on the invoked target's and, where the target writes none, on its client's alike — it knows the field is a re-attempt because of the shape it was declared with, not because the kind remembered to flag it. Two ways out, depending on the size of the payload:

- **Collect it first**, when it fits in memory — `Stream.Collect` turns it into a list a re-attempt can replay.
- **Chunk the work**, when it does not — `Stream.Chunk` gives each piece its own offset, so each dispatch carries a replayable unit and the retry applies per chunk.

## Retries compose multiplicatively

A step's `retry:` wraps the whole dispatch, and a target that re-attempts internally does so inside it. They multiply:

```yaml
  - name: Charge
    invoke: !ref PaymentApi     # Http.Request with retry: { attempts: 3 }
    inputs: { method: POST, url: /charges, idempotencyKey: !cel "inputs.orderId" }
    retry: { attempts: 3 }      # → up to 4 × 4 = 16 requests
```

Nothing warns about this. Pick one level: the target's when the failure is a transport detail it can classify (`retryOn` tells a 429 from a 500), the step's when it is not.

## What the check does not cover

`LIVE_VALUE_RETRIED` fires for a plain chain rooted at `steps.` or `inputs.` — a step result, or a value the enclosing kind declared and forwarded. Three live-bearing roots are **not** checked: an iteration's `item`, a route handler's `request.body`, and a named `bindings:` entry. A live value reaching a retried dispatch by one of those routes is a runtime failure, not a `telo check` one. The narrowing is deliberate — a root whose schema the analyzer cannot resolve would have to be guessed at, and a wrong guess compares the wrong shape — but it means the diagnostic is a floor, not a proof.

## Cancellation

The wait is interruptible. A cancelled run — Ctrl-C on a boot target, a client disconnecting from the route a handler is serving, a deadline expiring — stops during the backoff rather than sitting it out, and fails with `ERR_INVOKE_CANCELLED`.

Every other point in a sequence was already a cancellation point, because the kernel refuses a dispatch reached after the tree was cancelled. A backoff is time spent inside the step leaf, where that gate cannot see it, so the invocation is forwarded there explicitly.

The failure that caused the wait is carried on the cancellation as `data.pendingFailure`, so cancelling mid-backoff does not lose the error you were retrying:

```
Step "Charge": cancelled while waiting to re-attempt (interrupted).
  pendingFailure: { code: ERR_UPSTREAM, message: "upstream said 503" }
```

## Limits

`delay:` is a deprecated duration-string spelling of `initialDelay` (`"250ms"`, `"1s"`), read only when `initialDelay` is absent — write `initialDelay`, which takes a duration. It is kept because published manifests carry it; a malformed value fails `telo check` rather than silently becoming a different backoff.

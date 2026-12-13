---
status: draft
priority: high
depends-on: []
packages:
  [
    kernel,
    sdk,
    analyzer,
    packages/language-server,
    apps/studio,
    apps/authoring-agent,
    modules/idempotency,
    modules/idempotency-sql,
    modules/durable,
    modules/http-client,
    modules/queue,
    modules/mail,
    modules/sms,
    modules/sql,
    modules/shell,
    modules/fs,
    modules/ai,
  ]
refinement: not-started
---

# Repeat safety

## Problem

Telo repeats work in several places: a step's `retry:`, a policy field a kind retries through (`x-telo-retry-for`), a queue consumer that is redelivered a message, a durable region that re-runs its body after a crash. Nothing says whether the work being repeated is safe to repeat. A mail send, an SMS, an HTTP POST and a read all look the same to the analyzer, so a manifest that sends the same email twice passes `telo check` and runs.

Example: a step sends a notification mail and carries `retry: { attempts: 3 }`. The SMTP server accepts the message, the connection times out before the reply, the step retries, and the recipient gets two. The same happens when that step sits in a queue handler and the lease lapses, or in a durable workflow that crashed mid-step.

The usual remedy, wrapping the work in `Idempotency.Once`, does not hold either: `Once` frees its key when the body fails, so the retry after the timeout runs the send again.

## Constraints

None.

## Surface

**Added**

- `idempotency:` — a top-level key on `Telo.Definition` and `Telo.Abstract`, the fourth part of the invocation contract beside `inputType`, `outputType` and `throws:`: how safe the kind's own call is to repeat. A bare level, or `{ level, key? }`.
- `idempotency.level` — `readOnly`, `idempotent` or `nonIdempotent`, or a case map `{ by, cases, otherwise }` for safety that depends on the call or the instance.
- `idempotency.level.by` — an ordered list of locations (`{ inputs: /<member> }`, or a pointer into the kind's configuration); the first that holds a value selects the case.
- `idempotency.key` — the input that carries the provider's idempotency key, e.g. `{ inputs: /idempotencyKey }`.
- `repeated` — a zone attribute: execution inside the slot may run again after an earlier execution may already have taken effect.
- Diagnostics `REPEAT_NOT_IDEMPOTENT` (error), `REPEAT_IDEMPOTENCY_UNKNOWN` (warning), `IDEMPOTENCY_KEY_VOLATILE` (error), `IDEMPOTENCY_INVALID` and `IDEMPOTENCY_NOT_SUBSTITUTABLE` (errors), the last two with `ERR_IDEMPOTENCY_INVALID` / `ERR_IDEMPOTENCY_NOT_SUBSTITUTABLE` as the runtime refusals of a malformed or too-weak declaration.
- `Http.Request` input `idempotencyKey` — sent as the `Idempotency-Key` header.
- `idempotent: true` on SQL write kinds and shell command kinds — the author states that the statement or command is naturally safe to repeat (an upsert, a conditional update).
- `idempotency` — a member of each node in the outline and module graph: the node's effective level. Studio draws it as a badge on the canvas and in the resource form.

**Changed**

- Zone attribute `replayed` — requires `repeated` beside the attributes it already requires (`ZONE_ATTRIBUTE_INCOMPLETE` when a backend's body lacks it).
- `Queue.Consumer.invoke` / `onDead.invoke`, `Durable.Idempotent.steps` and every durable backend's body — declare `repeated`.
- `Idempotency.Once` — a failure recorded after the body was dispatched is handed back to every later call with the same key; only a refusal before dispatch frees the key. A deliberate fresh attempt passes a new key.
- `Http.Request` and `Http.Client.retry` — once a request has been transmitted, it is re-sent only when its resolved level (key included) is `idempotent` or `readOnly`; reconnecting before anything was sent is always allowed.
- Every standard-library leaf kind with a controller declares its level (below).
- `Telo.Sequence` and `Telo.Value` are `readOnly`; `Telo.OpenUrl` is `nonIdempotent`.

**Removed**

None.

## Vocabulary

+2 −0

**`idempotency` on `Telo.Definition` and `Telo.Abstract`**

- **Need:** a step with `retry: { attempts: 3 }` around a mail send must be refusable by `telo check`. No manifest can say today "this kind's call is not safe to repeat".
- **Cheaper options, and why each loses:**
  - **Existing vocabulary:** each existing term promises something else — the zone attribute `idempotent` a region's guarantee, `idempotent` on a durable region the author's assertion that its body re-runs, `x-telo-retry-for` a policy-to-slot relation, `throws:` failure codes. Reusing one breaks its promise.
  - **A module:** a key a module declares is read by nothing generic; the analyzer would have to name that module.
  - **Widening an existing term:** a violation-only zone mark (`x-telo-violates-zone`) has only a negative form, so "read-only", "keyed" and "unknown" cannot be stated, and per-call safety has nowhere to go. An annotation inside `schema:` describes configuration fields, while the level belongs to the call.
  - **Replacing an existing term:** none of them can express the level.
- **Future uses:**
  - MCP tool hints derived from the level (`readOnlyHint`, `idempotentHint`).
  - A rule that a GET route's handler is `readOnly`.
  - Cache eligibility of an invocation.
  - An authoring or chat agent asking for confirmation before a `nonIdempotent` tool.
  - A dry-run mode that skips `nonIdempotent` calls.
- **Editor:** completion and hover come from the built-in definition schema through the generic schema reader, and Studio's definition form draws the enum and the case map with existing controls. The effective-level badge and the per-site finding in the canvas are new work in this plan.

**`repeated` (zone attribute)**

- **Need:** a queue handler's redelivery and a durable body's re-run cannot be stated without it. `replayed` promises re-running from a record, and `idempotent` promises a no-op.
- **Cheaper options, and why each loses:** existing attributes promise something else (above); a module cannot declare an attribute the analyzer reads; widening `replayed` would make a queue consumer claim a journal it does not have.
- **Future uses:** a scheduler slot that fires at least once; a webhook receiver's handler slot, since senders redeliver.
- **Editor:** the existing generic reader of `x-telo-provides-zone` completes, hovers and draws it; no new work.

## Impact

- **Performance:** None on any hot path. The check is one linear least-fixpoint pass per analysis over the call graph the zone stages already build. At runtime the only addition is `Http.Request` reading its resolved level once per retry decision.
- **Complexity:** one declaration reader (shared by the analyzer and both meta-controllers), one analyzer pass, one new zone attribute and one vector set shared by the Node and Rust analyzers. Every leaf kind in the standard library carries one line.

## Solution

### What an author gets

Retrying or redelivering work that is not safe to repeat stops being something that runs. An author sees one of two things:

- `telo check` refuses the manifest with `REPEAT_NOT_IDEMPOTENT`, naming the repeat source (the step, the queue consumer, the durable region), the chain to the call, the kind's reason and the fixes.
- Nothing, when the call is `readOnly`, `idempotent`, keyed or guarded.

A kind from the hub that declares nothing is a `REPEAT_IDEMPOTENCY_UNKNOWN` warning naming that kind. It blocks nothing.

`telo run` refuses `REPEAT_NOT_IDEMPOTENT` and `IDEMPOTENCY_KEY_VOLATILE` through the load's analysis as `ERR_MANIFEST_VALIDATION_FAILED`; no controller carries a separate guard.

### The declaration

`idempotency:` describes only the kind's **own** effects. What the kind dispatches through its reference slots is walked, not covered by the declaration. It resolves like the other contract parts: the nearest declaration along `extends`, and a declaration on an abstract is a floor its descendants must meet (`IDEMPOTENCY_NOT_SUBSTITUTABLE`). A kind with a template body or step body writes nothing; its level derives from what it dispatches.

The levels follow gRPC's `idempotency_level`, Smithy's `@readonly` / `@idempotent` / `@idempotencyToken` and RFC 9110's method semantics. `nonIdempotent` is used because RFC 9110's "unsafe" means "not read-only", and PUT is unsafe but idempotent. Resilience4j, Polly and Temporal leave this to the caller; Telo has a static call graph, so it checks.

A case map selects the level by a literal in the call or the configuration — no CEL is evaluated, only literals and defaults. A `base:` child that fixes a value is decided through the one `base:` reader. A computed selector reads as the weakest case, and is reported only when a repeat reaches it, so a computed method that is never repeated costs nothing.

### The repeat check

Sources:

1. A step's `retry:` (the `Step` fragment, Application `targets:` included) whose `attempts` is anything but a literal `0`; a computed budget counts as retrying.
2. A policy field carrying `x-telo-retry-for`, under the same rule.
3. A slot whose zone provision declares `repeated`.

From each source the analyzer walks the call graph along `call` and `detached` edges. It skips `dependency`, `schema` and trigger edges, enters template bodies, and stops at a guard. Where it finds invocations it applies the meet of their levels. The effective level of every node is one least fixpoint over the conditioned call graph.

`REPEAT_NOT_IDEMPOTENT` is reported once per non-idempotent call site, at that site when the entry's own modules wrote it, otherwise at the repeat source. There is one code per kind of problem, not per source, because the fix does not depend on the source.

A process restart or a second replica re-running `targets:` is not a repeat source; Telo cannot see the deployment, and a one-shot application is legitimate.

### The fixes

A `nonIdempotent` call reached by a repeat is discharged by exactly two things; the diagnostic lists them in this order.

1. **Its own key.** The call supplies a value at `idempotency.key`, which raises it to `idempotent`. A step's own `retry:` reuses the `inputs:` it evaluated once, so it puts no condition on the key. Where the call is re-evaluated inside a `repeated` zone (a queue handler's `inputs:` run on every delivery), a volatile key — `uuidv4()`, `clock.now` — is `IDEMPOTENCY_KEY_VOLATILE`, read from the existing determinism flags. The provider's key is the only fix that also covers a call that timed out, so it comes first.
2. **A guard zone.** The invocation is reached through a slot whose zone provision declares the existing attribute `idempotent` (`Idempotency.Once`, `IdempotencySql.Once`, `Durable.Idempotent`). The slot ends the enclosing repeated region for what it contains. Two rules keep that claim honest without naming a kind:
   - A guard slot that also declares `repeated` (`Durable.Idempotent` re-runs its body) is a guard for the region outside it, but its own contents are a new repeated region and are checked.
   - A guard whose kind requires an `atomic` zone at its schema root covers only the contents that take part in that same zone. `IdempotencySql.Once` covers a SQL statement in its transaction; a mail send inside it is still refused, because a rolled-back attempt re-runs the body and only those participants were discarded.

No annotation says "guards what it wraps": the zone attribute already says it.

### `Idempotency.Once` records failures

A retry follows a failure, so a guard that frees its key on failure never stops a retried duplicate. `Idempotency.Once` records a failure once its body was dispatched and returns it to every later call with the same key (Stripe's semantics). Only a refusal before dispatch frees the key. A holder that crashes and lets its claim lapse remains the one window for an effect with no provider key; the diagnostic text and module docs say so and name the provider key as the fix that closes it.

### Kinds that retry their own operation

`Http.Request.retry` and the `Http.Client.retry` default every request inherits are not analyzer sources. Each such controller follows the rule Go's `net/http` and urllib3 converge on: after the request has been transmitted it re-sends only when its own resolved level (key included) is `idempotent` or `readOnly`; re-establishing a connection before anything was sent is allowed. `http-client` adopts it, and the module docs state the rule for every kind with its own retry loop. A timeout or cancellation is an unknown outcome, so no "this failure never took effect" exemption is modelled.

### Defaults and rollout

- A kind with a controller that declares nothing is unknown: a warning when a repeat reaches it. A declared `nonIdempotent` is an error from the first release; no staged warning.
- A kind with no controller (template body, step body, a `base:` child inheriting a controller) derives or inherits its level.
- Every standard-library leaf kind declares its level in the same change:
  - **Mail:** `Mail.Transport` is `nonIdempotent`; `Smtp` and `Capture` inherit it; `mail-resend` adds `key` if its provider accepts one.
  - **SMS:** sends are `nonIdempotent`.
  - **`Http.Request`:** GET, HEAD, OPTIONS, TRACE `readOnly`; PUT, DELETE `idempotent`; otherwise `nonIdempotent`; `key` is `idempotencyKey`.
  - **Queue:** enqueue operations `nonIdempotent`, keyed by message id wherever the queue deduplicates by id.
  - **Sql:** reads `readOnly`; writes `nonIdempotent`, with the `idempotent:` field.
  - **AI:** LLM call kinds `readOnly`; stateful provider operations (files, threads) `nonIdempotent`.
  - **Shell:** `nonIdempotent`, with the `idempotent:` field.
  - **Fs:** reads `readOnly`, an overwrite `idempotent`, an append `nonIdempotent` (selected by its write mode where it has one).
  - **`Idempotency.Once`, `IdempotencySql.Once`:** `idempotent`, with `key`.
  - **Lease, cache, KV and the rest:** declared per their own docs.
- Third-party authors silence the warning with one `idempotency:` line.

### Where the pieces live

- **SDK / builtins:** the `idempotency` key on `Telo.Definition` and `Telo.Abstract`, and the zone attribute `repeated` with `replayed` requiring it.
- **Analyzer:** the declaration reader and its strict half, shared with both meta-controllers; the effective-level fixpoint; the repeat check as a pass over the conditioned call graph; `idempotency` on outline and module-graph nodes.
- **Kernel:** the meta-controllers' `ERR_IDEMPOTENCY_INVALID` and `ERR_IDEMPOTENCY_NOT_SUBSTITUTABLE`; nothing on the run path, since `telo run` reaches the refusal through load analysis.
- **Rust:** `analyzer/rust` twins the declaration reader, the strict half and the lattice, held to one vector set shared with Node. The repeat walk joins the existing zone-walk gap in the Rust analyzer.
- **Studio:** the effective-level badge and the finding at the site.
- **Modules:** the declarations above, `repeated` on the queue and durable slots, the `Idempotency.Once` failure record, `Http.Request`'s `idempotencyKey` and retry rule, `idempotent:` on SQL and shell kinds, each module's docs and README.

## Verify

`telo check` and `telo run` both refuse:

- a mail send under a step's `retry:`;
- an HTTP POST without a key under a queue consumer;
- a `uuidv4()` key in a queue handler's `inputs:`;
- a mail send inside `Durable.Idempotent`, or inside a durable workflow, without a guard;
- a mail send inside `IdempotencySql.Once`.

Both accept:

- GET, PUT and DELETE under retry;
- a POST with `idempotencyKey`;
- a mail send inside `Idempotency.Once` under queue redelivery;
- a SQL statement inside `IdempotencySql.Once`.

Further checks:

- An undeclared third-party kind under retry is a warning and the manifest runs.
- A `base:` child fixing `method: POST` is decided as POST.
- An HTTP integration test against a local counting server receives a retried POST exactly once, and a connection refused before the request was sent is retried.
- `Idempotency.Once` returns the recorded failure to a second call with the same key and runs the body again for a new key.
- `tests/check-run-agreement.yaml` has a row for each refusal; both analyzers pass the shared vector set for the reader and the lattice.

## Delivery obligations

- `telo release floor` for every module that adopts `idempotency:`, and release fragments through `telo release add`.
- A `docs/extend/` guide for `idempotency:` and the guards; the execution-zones spec gains `repeated` and the guard rules; the invocation-contract spec gains the fourth part.
- A benefits-ledger entry: duplicate-effect protection.
- The authoring-agent primer, and the hub guides the change touches.
- Module docs and READMEs updated with each module's change.

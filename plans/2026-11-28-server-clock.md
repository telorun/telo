---
status: done
priority: medium
depends-on: [2026-11-28-viewer-time-zone.md]
packages: [sdk, cel/nodejs, cel/rust, analyzer/nodejs, analyzer/rust, templating/nodejs, templating/rust, kernel/nodejs, modules, apps/hub, apps/authoring-agent, docs]
refinement: not-started
---

# A clock root for server-side CEL

## Problem

Server-side CEL reads the time by calling a function: `now()`, `today()`, `nowIso()`, `nowMillis()`, `nowSeconds()`. Three things go wrong.

- **Two calls read two instants.** `today() == dateIn(now())` can be false at midnight. In one step's `inputs`, `issuedAt: !cel "now()"` and `dueAt: !cel "now() + duration('72h')"` are not exactly 72 hours apart.
- **The date functions default to UTC.** `today()` is UTC, and an author who forgets the zone gets the wrong day for every viewer far from it.
- **Time is a hidden input.** A `Telo.Function` body or a compile-time field can call `now()` and bake one instant in at load. Catching that takes determinism flags and dedicated refusals, not ordinary scoping.

Time also can't be shifted under test: a manifest test asserting a date has to work around the real clock.

The browser-CEL plan reads time from a `clock` root. The server should spell it the same way.

## Constraints

None.

## Surface

**Added**
- `clock`: a CEL root at every site the kernel evaluates per call, typed `telo://manifest#/$defs/Clock`. It covers route handlers and returns, guards, step bodies, `retryAfter`, queue workers, schedules, MCP tools, and boot targets' per-call fields.
- `telo://manifest#/$defs/Clock`: a built-in shared fragment, `{ now }`, with `now` a `Telo.Timestamp`. Reading a value of this type is marked as time-varying, read by type and never by root name.
- `DEPRECATED_FUNCTION`: a warning at each call of a deprecated catalog function, naming its replacement, with an editor fix wherever `clock` is in scope.
- `deprecated: { reason, replacedBy }`: a field on a function-catalog entry, mirroring `metadata.deprecated`. Its templates name the host's current instant as the named placeholder `_now` (declared in the catalog's `placeholders`), which the host supplies an expression for when it registers the catalog.
- `TELO_HOST_CLOCK_START=<RFC 3339 instant>`: a host value. The kernel's clock reads that instant when the root kernel loads, then advances at the real rate.
- `ERR_CLOCK_START_INVALID`: a malformed `TELO_HOST_CLOCK_START`, naming the variable.
- `ctx.now()`: the current instant for a controller, on the kernel's clock, as the CEL timestamp value (`CelTimestamp`; the Rust SDK's `ResourceContext::now()` answers `Timestamp`).
- `clockOffsetMs`: a required integer on `Session.Open`, the session's clock minus the host's real time in milliseconds, additive within `telo-10`.
- `KernelOptions.clockOffsetMs`: the clock offset a starting kernel hands a child kernel.
- `ERR_HOST_VALUE_UNSUPPORTED`: the Rust kernel's refusal of a set `TELO_HOST_CLOCK_START`.
- `EvaluateOptions.now`: the evaluation's current instant on `@telorun/cel` and `telorun-cel`, handed to implementations as `CelCallContext.now`.
- `timestampMillis`: an instant's epoch milliseconds, exported by `@telorun/cel` and `@telorun/sdk`.

**Changed**
- `now()`, `nowIso()`, `today()`, `nowMillis()` and `nowSeconds()` are deprecated, and each reads the same instant as `clock.now` in its expansion:

  | Deprecated | Replacement |
  |---|---|
  | `now()` | `clock.now` |
  | `today(z)` | `dateIn(clock.now, z)` |
  | `today()` | `dateIn(clock.now, 'UTC')` |
  | `nowIso(z)` | `isoIn(clock.now, z)` |
  | `nowSeconds()` | `int(clock.now)` |
  | `nowMillis()` | `int(clock.now) * 1000 + clock.now.getMilliseconds()` |

- `DURABLE_NONDETERMINISM` also covers a read of a `Clock`-typed value inside a `Durable.Idempotent` region, as it covers `now()`.
- `ctx.cancelAt(at)` takes a timestamp on the kernel's clock instead of epoch milliseconds, and `Cancellation.Cancel.atEpochMs` is read on the session's clock.
- Every standard-library controller that reads the current instant reads it through `ctx.now()`. That includes `jose`'s token leeways and its `signToken` (`iat` / `exp`), `auth-bearer`'s leeways, `auth-visitor`'s `expiresAt`, and `Durable.Sleep`.

**Removed**
None.

## Solution

**One root, one meaning.** `clock` is `{ now }`: an instant, nothing else. The same fragment types the browser's `clock` in the browser-CEL plan, so `clock.now` means the same thing on both sides. A zone is never a property of the clock. On the server the viewer's zone is `request.timeZone`, and today in it is `dateIn(clock.now, request.timeZone)`. A context with no viewer (a queue worker, a schedule) passes a zone from data. `clock.today` and `clock.timeZone` are `CEL_UNKNOWN_FIELD` everywhere.

**One instant per expansion.** Every expression and `!interpolate` hole the kernel evaluates in one pass over one value tree reads the same `clock.now`. One pass is a step's whole `inputs` map, a `when:`, a `value:`, one `while` turn's condition, a route's response mapping, or one `retryAfter`.
- **A wait sees fresh time.** A sequence that waits three days reads the time after the wait, as does each `while` turn, each fresh `retryAfter` and each run of a `with:` scope.
- **A retry does not.** A retried step re-dispatches the inputs it already decided, so an `issuedAt` is the same on every attempt.
- **Carrying an instant across steps is data:** `steps.create.result.issuedAt`.

**Not at load.** `clock` does not exist (`CEL_UNKNOWN_IDENTIFIER`) where a value is decided at load: `x-telo-eval: compile` fields of a declaration created at load, load-time choices, resource and referrer rules, and `Telo.Function` bodies. A function needing time takes it as a `Telo.Timestamp` parameter, and stays deterministic. A `with:` member is created per run of its scope, so its creation-time fields — compile-eval fields, a `Telo.Provider`'s fields, a `base:` child's own fields, inline declarations beneath it — read `clock`, one instant for the whole member; a choice or a function body inside it still does not.

**Durable execution needs no clock journal.** A replayed step evaluates nothing: it returns its recorded decision, and the instant it used is inside that value. A decision evaluated after a resume reads the time at resume. A `Durable.Idempotent` region re-runs its body instead of replaying it, so a clock read there is `DURABLE_NONDETERMINISM`, exactly as `now()` is.

**Deprecated, not removed.** The five functions stay, read the same instant as `clock.now` (the catalog's clock family reads the evaluation's `now`, so the engine itself reads no clock), follow a shifted clock, and warn `DEPRECATED_FUNCTION`. They are not removed and `telo migrate` gains no entry: no rewrite fits compile fields and function bodies, where `clock` does not exist, and published artifacts must keep loading. The catalog's `deterministic` flag is unchanged. Template-body volatile deferral, `DURABLE_NONDETERMINISM` and constant folding also read the `Clock` type's time-varying mark. `CEL_NONDETERMINISTIC_IN_COMPILE_FIELD` stays for the deprecated functions and the `random` library.

**Testable time.** `TELO_HOST_CLOCK_START` shifts the kernel's clock and lets it advance. Like the other host values, it is hidden from controllers and stripped from a started child's environment. Every kernel the root starts (`App.Instance`, `ctx.runtime.run`) reads its parent's clock, unless the environment its starter hands it names `TELO_HOST_CLOCK_START`, which it reads as its own start — so one application tree reads one clock. Controllers read it through `ctx.now()`. Logs and spans keep the host's real time, which is what an operator lines up against other systems. A test sets it through the harness it already uses: `Test.Suite.env`, or a child's environment.

## Decisions

- **A bound value, not a function.** This is the pattern CEL hosts converge on: Google IAM conditions, Firebase rules and Envoy RBAC give `request.time`, and cel-go and Kubernetes CEL ship no `now()`. It makes every expression a function of its bindings.
- **Deprecate, don't keep both.** Two spellings of one concept would keep authors writing `today()` and keep the UTC trap.
- **Per expansion, not per request or per invocation.** Per-request time assumes one short evaluation. A Telo run can wait for days, and a queue worker, a schedule or an MCP tool has no request. Per leaf would let two fields of one `inputs` map straddle midnight. The expansion is the unit both kernels have and the unit durable execution records, and it matches the stable-time-per-evaluation-scope pattern (XPath, JSONata, Rego, PostgreSQL `now()` per transaction, Temporal `workflow.now()`).
- **The clock carries no zone.** A zone on the clock is an ambient zone wherever a clock exists, including a queue worker. That is the bug Java's `Clock.systemDefaultZone()` produces, and the viewer-time-zone plan forbids it. Temporal's `Temporal.Now.instant()` takes no zone for the same reason.
- **An object with one member, not a bare `now` root.** The object is the type that marks time-varying reads. It can grow (a monotonic or frame-rate member) without a new root, and it never differs from the deprecated `now()` by parentheses alone.
- **A shifted, advancing clock, not a frozen or virtual one.** A frozen clock (`Clock.fixed`, `travel_to`) never makes a wait due. Virtual time that skips when idle (Go `testing/synctest`, tokio `time::pause`) cannot move the database clocks Telo's stores judge time on. A shifted clock (`Clock.offset`, Timecop `travel`, libfaketime `@`) keeps every timer working.
- **A host value, not a `Test.*` key.** The clock is a host facility like `TELO_HOST_STATE_DIR`, and a `Test.*` key would make one module the only way to set it.

## Complete example after the change

```yaml
kind: Http.Api
metadata: { name: invoices }
routes:
  - request: { path: /invoices, method: POST }
    handler:
      kind: Telo.Sequence
      steps:
        - name: create
          invoke: !ref insertInvoice
          inputs:
            issuedAt: !cel "clock.now"
            dueAt: !cel "clock.now + duration('72h')"
            issuedOn: !cel "dateIn(clock.now, request.timeZone)"
        - name: wait
          invoke: { kind: Durable.Sleep, until: !cel "steps.create.result.dueAt" }
        - name: remind
          when: !cel "clock.now >= steps.create.result.dueAt"
          invoke: !ref sendReminder
    returns:
      - { status: 201, content: { application/json: { body: !cel "steps.create.result" } } }
---
kind: Test.Suite
metadata: { name: billingTests }
include: ["tests/billing/*.yaml"]
env: { TELO_HOST_CLOCK_START: "2026-03-01T09:00:00Z" }
```

## Verify

- `issuedAt` and `dueAt` in one `inputs` map are exactly 72 hours apart, even with `TELO_HOST_CLOCK_START` at `23:59:59.999`. A retried step sends the same `issuedAt` on every attempt.
- Under `TELO_HOST_CLOCK_START=2026-03-01T09:00:00Z`:
  - `dateIn(clock.now, 'UTC')` is `2026-03-01`.
  - A 1-second `Durable.Sleep` finishes in about a second.
  - `now()` returns the shifted instant with a `DEPRECATED_FUNCTION` warning.
- `clock` in a compile field is refused by `telo check` and at boot. `clock.today` in a route is `CEL_UNKNOWN_FIELD`. `clock` in a `Telo.Function` body is `CEL_UNKNOWN_IDENTIFIER`. A function taking a `Telo.Timestamp` parameter, called with `clock.now`, derives as deterministic. Each has a `tests/check-run-agreement.yaml` row.
- `clock.now` inside a `Durable.Idempotent` region is `DURABLE_NONDETERMINISM`. After a resume, a new decision reads the resume time, a replayed one returns its recorded value, and the journal holds no clock entry.
- An invalid `TELO_HOST_CLOCK_START` is `ERR_CLOCK_START_INVALID`. The value is not visible in `ctx.env`, and an `App.Instance` child reads its parent's clock.
- Each replacement in the table answers what its deprecated function did, held by catalog conformance rows (including that `isoIn(clock.now, z)` renders the text `nowIso(z)` did).
- No standard-library controller reads the host clock directly: a grep of `modules/*/nodejs/src` finds no `Date.now()` or `new Date()` used for the current instant outside `ctx.now()`. A `jose` token signed under the shifted clock carries the shifted `iat`.
- No manifest in the repo calls a deprecated clock function.

## Bookkeeping

- **Rewrite the repo's manifests and docs** off the deprecated functions in the same change, including http-server's `request-time-zone.md` from the viewer-time-zone plan.
- **Docs:**
  - root `CLAUDE.md` (the "CEL values" scope list and the shared-fragments list), the analyzer and cel guides
  - `kernel/specs/controller-protocol.md` and `sdk/controller-protocol/` (`clockOffset`)
  - `kernel/specs/durable-execution.md` (clock reads and replay)
  - the CEL function reference showing each deprecation
  - the authoring-agent primer and the hub's guides
- **Ledger:** an entry for testing against a shifted clock.
- **Release:** run `telo release floor` for every module adopting `clock`. Add `Added` fragments on `cel`, `sdk`, `analyzer`, `templating`, `kernel` and each migrated module.

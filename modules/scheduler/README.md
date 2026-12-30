# Scheduler

Recurring time sources. Where `timer` ships the one-shot `Timer.Delay`, scheduler ships the inbound **time** source: a body fired on a period or a cron schedule.

## Why use this

- **Schedules live in the manifest** — a periodic job is a declared resource, not a `JS.Script` holding a `setInterval`.
- **Orderable against boot** — both kinds are Services listed in `targets`, so a schedule starts *after* the migrations and seed targets it must not race, exactly like an `Http.Server`.
- **A running schedule keeps the application alive** — it takes a kernel hold while armed, exactly as a listening socket does, and its next fire is pending on the application's clock, so an app whose only work is scheduled needs nothing else to stay up. The hold is released when the schedule is torn down, and early when a bounded cron expression runs out of occurrences.
- **On the application's clock** — each fire is armed on the kernel's clock, so a host stepping the application's time fires the schedule on an advance instead of waiting.
- **A bad tick never kills the schedule** — a failing body is written on the tick's record and the timer re-arms; the error surfaces rather than being swallowed.
- **Composes with the rest of the stdlib** — wrap the body in `Lease.Critical` for cross-instance exclusion, or `Idempotency.Once` for at-most-once work.

## Kinds

| Kind | Purpose |
| --- | --- |
| `Schedule.Interval` | Fire the body every fixed duration. |
| `Schedule.Cron` | Fire the body on a cron expression, in a chosen timezone. |

## Example

```yaml
targets:
  - !ref setupDb        # migrations first …
  - !ref cacheRefresh   # … then the schedule starts
---
kind: Schedule.Interval
metadata: { name: cacheRefresh }
every: 1m
invoke: !ref refreshCache
---
kind: Schedule.Cron
metadata: { name: nightlyReport }
cron: "0 2 * * *"
timezone: UTC
invoke: !ref generateReport
```

Listing a schedule in `targets` is what makes its start position explicit. A schedule that armed itself during the init loop could fire before resources it holds no reference to exist, and an author would have no way to sequence it.

## Fields

| Field | `Interval` | `Cron` |
| --- | --- | --- |
| `every` | Tick period, a positive duration (`30s`, `1m`, `1h30m`). | — |
| `cron` | — | 5-field expression (`m h dom mon dow`), or 6 with leading seconds. |
| `timezone` | — | IANA timezone (default `UTC`). |
| `invoke` | The body fired on each tick. | Same. |
| `inputs` | Forwarded to the body, re-evaluated per tick. | Same. |
| `when` | Optional CEL boolean gating each fire. | Same. |

A schedule is identified by what it fires on: `every` for `Schedule.Interval`, `cron` and `timezone` for `Schedule.Cron`. An editor or an outline of the application labels the `invoke` trigger with those values, as written — `every: 1m`, or the expression when one is given — the way a route is labelled by its method and path. An unwritten `timezone` is left out of the label.

## One record per tick

A due tick is one unit of work, opened after the `when` gate and before `inputs` are evaluated, and writes one `scheduler.tick` record when the body ends: `error` with the failure when it fails, `debug` when it succeeds. The record carries `telo.unit.id`, `telo.unit.outcome`, `telo.unit.duration`, `error.type` on a failure and what the body added with `Log.setUnitAttributes`; every line logged during the tick carries the same `telo.unit.id`. While tracing is on the tick is also a span named `<schedule> tick`, with the body beneath it. A skipped tick, and a gate that is not a boolean or throws, are ordinary records and no unit.

## Gating a tick with `when`

`when` is evaluated before each fire. A false gate **skips the tick entirely** — no dispatch, no lease or idempotency claim, no trace event — and the timer re-arms. It is a skip, not an error.

```yaml
kind: Schedule.Interval
metadata: { name: cacheRefresh }
every: 1m
when: !cel "variables.refreshEnabled"
invoke: !ref refreshCache
```

Cron expresses the calendar; `when` gates on state the calendar cannot see — a feature flag, a maintenance window, a queue depth.

A skipped tick logs at `debug`, as does each firing tick and each re-arm. A schedule whose gate is closed is otherwise indistinguishable from one that never came due — both look like silence — so raise the module's import to `level: debug` when a schedule appears not to be running. A `when` that evaluates to a non-boolean is an authoring error and logs at `error`; the tick is skipped so a bad gate cannot fire the body.

## Ticks never overlap themselves

The timer re-arms only after a tick settles, so a body slower than the period cannot stack up an unbounded queue of runs on one instance. That is **not** cross-instance exclusion: every replica runs its own schedule. When only one replica may run the job, wrap the body:

```yaml
kind: Schedule.Cron
metadata: { name: nightlyReport }
cron: "0 2 * * *"
invoke: !ref reportOncePerNight
---
kind: Lease.Critical
metadata: { name: reportOncePerNight }
store: !ref store          # a shared durable store
ttl: 30m
invoke: !ref generateReport
```

Mutual exclusion is `Lease.Critical`'s job — building an overlap flag here would duplicate single-flight and, worse, cross-instance locking.

## Lifecycle

- `init()` prepares — parses the schedule, so a malformed cron expression or unknown timezone fails at boot rather than at the first missed tick. It arms nothing.
- `run()` starts ticking, from the app's `targets`.
- `teardown()` disarms first, then awaits the tick already in flight, so shutdown drains rather than abandoning a running body.

The first tick lands one full period (or at the next cron occurrence) after the schedule starts — never immediately on boot.

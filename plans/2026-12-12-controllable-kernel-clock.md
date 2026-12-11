---
status: draft
priority: medium
depends-on: []
packages: [kernel, sdk, modules/alert-rules, modules/test]
refinement: not-started
---

# A kernel clock a test can stop and advance

## Problem

A manifest test cannot control time. The kernel clock can only be shifted: `TELO_HOST_CLOCK_START` starts it at an instant, after which it runs at the real rate. Controllers arm their own timers against wall time. Tests of time-judged behaviour therefore do two things. They shorten production durations through configuration, and they wait out real windows with `Timer.Delay`. Both break when the event loop stalls or a runner is slow.

The case that forced this is `modules/alert-rules/tests/declared-groups.yaml`, sequence `heldWhileDeclared`:
- It cuts a declared group's hold from 120 s to `hold: 15s`.
- It waits 21 s for the hold to need renewing.
- It then asserts that another application posted nothing during that window.

A neighbouring test blocked the shared event loop for 20 s, the hold lapsed, and the test failed. It is out of `targets:` until this plan ships.

## Constraints

None.

## Surface

**Added**
- A way for a manifest test to stop the kernel clock and advance it by a duration. Its kind or key is named in refinement.

**Changed**
- Every timer, sleep and deadline the kernel or a controller arms follows the kernel clock, as `clock.now` and `ctx.now()` already do.
- `modules/alert-rules/tests/declared-groups.yaml`: `heldWhileDeclared` is back in `targets:`. No store in the file overrides `hold:`.

## Vocabulary

To be counted in refinement. A stopped and advanced clock is the established pattern: tokio `time::pause` / `advance`, Go `testing/synctest`, .NET `FakeTimeProvider`.

## Impact

**Performance:** none on a running application. The clock is consulted where `ctx.now()` already is.
**Complexity:** one timer seam that every timer-arming controller goes through, in both kernels.

## Solution

- **Timers.** The kernel owns the timers controllers arm, read against its clock, the way it owns `ctx.now()`. Every controller that arms a timer moves onto it, starting with the alert-rules evaluator's sync loop.
- **Test control.** A test stops the clock, advances it explicitly, and asserts an absence once the runtime is quiescent past the window: no timer due, no invocation in flight.
- **The alert-rules test.** `heldWhileDeclared` is rewritten on the production hold. The same goes for the file's other hold-shortening store (`lapsingStore`, `hold: 1s`).
- **Rust kernel.** It gets the same seam, or this plan states it as polyglot debt.

## Verify

- `heldWhileDeclared` passes on its own.
- It also passes in one process alongside `modules/alert-rules-ui/tests/source-refusals.yaml`, which today blocks the event loop for about 20 s.
- No `Timer.Delay` remains in it as a wait.

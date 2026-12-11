---
status: draft
priority: medium
depends-on: []
packages: [analyzer, kernel]
refinement: not-started
---

# Static analysis inside a running kernel stalls its event loop

## Problem

Checking a manifest from inside a running application blocks that application's event loop for as long as the analysis takes, through `ctx.runtime.check` or `Assert.Manifest`.

Measured with `modules/alert-rules-ui/tests/source-refusals.yaml`, whose two checks analyse fixtures importing the UI stack: one synchronous stretch took 20.2 s (`monitorEventLoopDelay` max 20183 ms). During it, everything else in the process stops:
- the application's own servers, timers and lease renewals;
- under `Test.Suite`, every other test running concurrently in the same process.

That is how `modules/alert-rules/tests/declared-groups.yaml` lost a lease and failed in CI.

## Constraints

None.

## Surface

None — internal only.

## Vocabulary

`+0 −0`. None.

## Impact

**Performance:** the stall is removed or bounded. The analysis itself costs what it costs today.
**Complexity:** decided with the solution.

## Solution

Decided when this plan is refined. The candidates:
- make the analysis of the UI stack fast enough not to matter;
- run an in-kernel check off the event loop, in a worker or a child process, keeping its diagnostics identical.

## Verify

`modules/alert-rules-ui/tests/source-refusals.yaml` runs with no event-loop delay above a bound stated in refinement, measured with `monitorEventLoopDelay` in the running process.

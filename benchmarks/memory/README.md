# Memory checks

Engineering checks that keep the memory of an application on the Node kernel from growing back. One script, [`check.mjs`](./check.mjs), run as `pnpm run check:memory` (the CLI must be built: `pnpm --filter "@telorun/cli..." run build`). It starts the built CLI as a real process, with `--max-semi-space-size=4` named so the bin does not re-exec and, where it measures, `--inspect=127.0.0.1:0`, and measures through Node's own instrumentation. It is not a test and the product carries nothing for it.

Every start uses one temporary `TELO_CACHE_DIR`, filled by one start of each application, so the measured starts are warm. Readiness is `GET /readyz` on `TELO_HOST_HEALTH_LISTEN`. Every process is stopped, and its output printed when a start fails.

| Check | What it measures | Fails |
|---|---|---|
| `live-heap` | After two `HeapProfiler.collectGarbage` calls, `Runtime.getHeapUsage` `usedSize` of `examples/hello-api` and `examples/todo-app`, once ready | above that application's `liveHeapBytes` |
| `allocation-per-request` | The inspector's sampling heap profiler, objects already collected included, over 300 warmed requests to `GET /leads/seed/summary` of `benchmarks/lead-intake/telo` | above `allocationPerRequestBytes` (500 KB) per request |
| `warm-parse` | `NODE_V8_COVERAGE` over a normal start and stop of both examples: how often the analyzer's `parseYamlText` ran | on any run warm. A cold start with an empty cache is the control and must show more than 0, so renaming the function fails the check instead of passing it |

Resident memory is not checked: it varies by tens of megabytes between runs of one build.

## Ceilings

[`ceilings.json`](./ceilings.json) holds the Node version they were recorded on (`node`, exact), `liveHeapBytes` per application and `allocationPerRequestBytes`. `pnpm run check:memory -- --write` records the measured live heap times 1.05 and keeps the allocation ceiling. A different Node version is refused, not compared, since heap sizes move between Node versions; the CI job (`Linux: memory checks`) installs the recorded version, so a runner's Node update never fails an unrelated pull request. Moving to another Node version means re-recording with `--write` in the same pull request.

A refusal names the check, the application, the measured value, the ceiling and what to do: find the regression, or raise the ceiling with `--write` and justify it in the pull request. The measurement is deterministic: five runs of `live-heap` per application differed by less than 0.05% (`--runs 5` repeats it and fails above 1%).

The nightly comparison alerts on a figure worse than the previous ten runs, so it misses slow creep. These ceilings are what catch it.

## CI

The job runs when the selection (`scripts/select-package-tests.mjs`, `memory`) says so: on a full run, when the CLI is reached, or when the diff touches `examples/hello-api`, `examples/todo-app`, `benchmarks/memory/` or `benchmarks/lead-intake/`. `Linux: manifest tests (Node)` waits on it, so it blocks a merge.

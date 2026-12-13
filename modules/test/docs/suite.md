---
description: "Test.Suite: discovers and runs test manifests in isolated kernel instances with result aggregation and path filtering"
sidebar_label: Test.Suite
---

# Test.Suite

> Examples below assume this module is imported with an `imports:` entry under alias `Test`. Kind references (`Test.Suite`) follow that alias — if you import the module under a different name, substitute your alias accordingly.

Discovers and runs test manifests, aggregates results, and reports pass/fail. Replaces the bash test runner with a Telo-native mechanism.

Each test runs on a fresh kernel of its own, with its own event bus and evaluation context, in the suite's process by default, sharing its thread and memory heap. With `isolation: process` each test runs in an operating-system process of its own, so a test that hangs its thread or runs out of memory ends that process alone and is reported as `ERR_CHILD_PROCESS_EXITED`; the other tests are unaffected.

---

## Example

```yaml
kind: Telo.Application
metadata:
  name: TestSuite
variables:
  include:
    type: array
    items: { type: string }
    arg: include
    default: ["**/tests/*.yaml"]
  filter:
    type: string
    arg: { position: 0 }
    default: ""
imports:
  Test: ./modules/test
targets:
  - !ref RunAll
---
kind: Test.Suite
metadata:
  name: RunAll
include: !cel "variables.include"
exclude:
  - "**/__fixtures__/**"
filter: !cel "variables.filter"
```

Run all tests:

```
pnpm run test
```

Filter by name, or name the manifests to run:

```
pnpm run test run-sequence
pnpm run test --include modules/sql/tests/query.yaml --include 'modules/sqlite/tests/*.yaml'
```

---

## Fields

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `include` | string[] | no | Glob patterns to discover test manifests. Resolved relative to this manifest's directory. Defaults to `["**/tests/*.yaml"]`. |
| `exclude` | string[] | no | Glob patterns to exclude. Defaults to `["**/__fixtures__/**"]`. A pattern naming a directory's whole contents (`dir/**` or `dir/`) also stops discovery from descending into that directory, so a large excluded tree costs nothing to skip; `node_modules`, `.git` and `.telo` are never entered. |
| `filter` | string | no | Substring filter applied to discovered paths. An empty string filters nothing. |
| `concurrency` | integer | no | Maximum number of tests to run in parallel (minimum `1`). Defaults to the available cores minus one, at least `1`, whatever `isolation` is; a host that reports no core count fails the run, asking for an explicit value. An explicit value is used as written. When more than one test is in the run, each test's last 64 KiB of stdout/stderr is kept per-test and emitted only if the test fails (passing tests' output is dropped); single-test runs stream output live to the parent. |
| `isolation` | `none` \| `process` | no | Where each test runs. `none` (the default): a fresh kernel in the suite's own process, sharing its thread, so a test that holds the thread delays the others. `process`: an operating-system process of its own, so a test that hangs its thread, crashes or runs out of memory fails alone with `ERR_CHILD_PROCESS_EXITED`, at the cost of starting a process per test. Needs a host that can start one — `telo` can; under an embedding host that cannot, each test fails with `ERR_CONTROLLER_HOST_INCOMPATIBLE`. |
| `allowEmpty` | boolean | no | Accept a run that discovers no tests. Defaults to `false`: a suite that finds nothing prints `no tests found` and exits non-zero, so a mistyped `include` or `filter` cannot pass as green. |
| `shard` | string or null | no | Run one slice of the discovered tests, written `"<index>/<total>"` as `--shard` is in vitest, jest and playwright, with `index` from 1 and each part at most nine digits. Null or omitted runs every test. See [Sharding](#sharding). |
| `env` | map of string | no | Environment variables every test manifest runs with. Evaluated at startup, so a value may be computed from another resource — the address of a database the suite's application started for its tests. Wins over the host environment the suite forwards and over the tests' env files. |
| `reporters` | list of reporters | no | [Reporters](reporters.md) called once each, in list order, when the run ends. Each entry is a kind that extends `Test.Reporter`, written inline or as a `!ref`. |

## Command-line arguments

`Test.Suite` reads no command line of its own. Every field is evaluated at startup (`x-telo-eval: compile`), so the suite's APPLICATION decides which of them the command line may set: it declares a `variables:` entry bound with `arg:` and passes it to the field with `!cel "variables.<name>"`, as the example above does. `telo run ./test-suite.yaml --help` then lists what that suite accepts, and an argument it does not declare is refused before any test runs.

A setting the command line may leave unset keeps the suite's own default when its variable declares `default: null` and the field is written only when the variable holds a value — here CI can pass `--isolation process --concurrency 8` while a local run keeps the defaults:

```yaml
variables:
  concurrency: { type: integer, minimum: 1, arg: concurrency, default: null }
  isolation: { $ref: "telo://manifest#/$defs/RuntimeIsolation", arg: isolation, default: none }
---
kind: Test.Suite
metadata: { name: RunAll }
concurrency: !if
  if: !cel "variables.concurrency != null"
  then: !cel "variables.concurrency"
isolation: !cel "variables.isolation"
```

## Behaviour

1. Discovers test manifests by scanning the filesystem with `include`/`exclude` patterns.
2. Applies the `filter` substring, when one is set.
3. Runs up to `concurrency` tests in parallel (default: available cores minus one, at least `1`). Each test gets a fresh `Kernel` — in this process, or under `isolation: process` in a process of its own — with `.env` file support (loads `.env` and `.env.local` from the test's directory). The host environment the suite forwards wins over those files, and the suite's `env` wins over both.
4. Loads and starts the test manifest on that kernel.
5. Keeps the last 64 KiB of each test's output, stdout and stderr in the order they reached the suite, and drops it when the test passes. When more than one test is in the run, that output is emitted only on failure, after a leading `[… N earlier bytes dropped …]` when it was cut; a single-test run streams its output live and prints no block.
6. Reports PASS/FAIL per test with timing **as each test completes** (so order is non-deterministic when `concurrency > 1`). A `FAIL` line carries the test's one-line cause, `FAIL <name> (<ms>ms) [<code>] <first line of the message>`, followed by `(+N more)` when the failure has further causes.
7. Prints `Passed / Failed / Total` and, in a run of several tests, repeats every `FAIL` line sorted by name under the counts, so a failure is found without scrolling.
8. Calls each reporter once, in order, with the finished run.
9. Exits non-zero if any test fails, if none were discovered and `allowEmpty` is not set, or if a reporter fails.

A reporter that fails does not stop the ones after it. The suite then raises `ERR_TEST_REPORTER_FAILED` (`Test.Suite/<name>: N reporters failed`) with one diagnostic per failed reporter, `reporters[<i>] (<kind>) failed: <its message>`, keeping that reporter's code — also when every test passed.

## Sharding

`shard: "2/4"` splits one run across parallel CI jobs. After `include`, `exclude` and `filter`, the discovered tests are sorted by their POSIX path relative to the module directory, compared by code unit, so every operating system cuts the same list; the test at position `i` (from 0) belongs to shard `(i mod total) + 1`. Every test lands in exactly one shard, so the shards together run what an unsharded run runs.

- The command line reaches it as the suite's Application declares: a `variables:` entry with `arg: shard` passed as `shard: !cel "variables.shard"` gives `telo run ./test-suite.yaml --shard 2/4`.
- A sharded run prints `Test.Suite.<name>: shard 2/4 — 290 of 1170 tests` before its first test and, when it runs more than one test, its `Passed / Failed / Total` line ends `(shard 2/4)`; both count this shard's tests only.
- An `index` above `total` written literally is refused by `telo check` as `RESOURCE_RULE_VIOLATED` (rule `TEST_SHARD_INDEX_OUT_OF_RANGE`); a computed one is reported as `RESOURCE_RULE_SKIPPED` (information) and refused at run, before discovery, as `ERR_TEST_SHARD_INDEX_OUT_OF_RANGE`. A string that is not `<index>/<total>` is a `SCHEMA_VIOLATION`.
- `allowEmpty` judges the discovered list before sharding. A shard that receives no test while discovery found some passes, so `4/4` of three tests exits 0 and prints `0 of 3`; a run that discovers nothing fails as an unsharded one does.
- Reporters receive the shard in `Test.SuiteResult.shard` (`{ index, total, discovered }`, `discovered` counting before sharding), present exactly when the suite is sharded; `tests` holds this shard's slice. A JUnit file or job summary therefore covers one shard, so each parallel job names its own file.

## A cancelled run

A CI job cancelled or timed out on a hung test is when a report is wanted most. When the suite's run is cancelled it starts no further test, cancels each running child without waiting for its teardown, marks each of those tests failed with `ERR_INVOKE_CANCELLED` (`cancelled before it finished: <reason>`) and calls its reporters through an uncancelled context, all of them within 5 seconds; a reporter not finished by then is named `did not finish within 5s`. The counts line then ends `(cancelled: <reason>, N not started)` and the suite ends cancelled.

GitHub sends SIGINT and waits 7.5 seconds before SIGTERM, so the reports land inside that window. GitLab discards a job's artifacts when the job itself hits its timeout: set `RUNNER_SCRIPT_TIMEOUT` below the job's `timeout` so the runner stops the script first and the artifacts are still uploaded.

## Reports for CI

Run locally with no flag and in CI with one, through an Application variable typed `Telo.HostPath` whose default is `null`:

```yaml
kind: Telo.Application
metadata:
  name: AcmeTests
  version: 1.0.0
imports:
  Test: oci://ghcr.io/telorun/test@0.15.0
variables:
  junitFile:
    type: string
    x-telo-type: { name: Telo.HostPath, entry: file }
    arg: junit-file
    description: Where to write the JUnit report; none is written when omitted.
    default: null
targets:
  - !ref tests
---
kind: Test.Suite
metadata: { name: tests }
include: ["**/tests/*.yaml"]
exclude: ["**/__fixtures__/**"]
concurrency: 4
reporters:
  - kind: Test.JUnitReporter
    file: !cel "variables.junitFile"
  - { kind: Test.GitHubActionsReporter }
```

On GitHub Actions the reporter needs nothing but the step:

```yaml
# .github/workflows/test.yml (job steps)
- run: telo run ./test-suite.yaml
```

On GitLab the JUnit file fills the pipeline's Tests tab and the merge-request widget:

```yaml
# .gitlab-ci.yml
test:
  timeout: 30m
  variables:
    RUNNER_SCRIPT_TIMEOUT: 25m
  script:
    - telo run ./test-suite.yaml --junit-file reports/junit.xml
  artifacts:
    when: always
    reports:
      junit: reports/junit.xml
```

The same JUnit file serves Jenkins, Azure DevOps, CircleCI and Buildkite. `Test.Suite` itself reads no CI environment variable.


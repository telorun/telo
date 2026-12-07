---
status: draft
priority: medium
depends-on: []
packages: [modules/test, sdk, kernel, docs, apps/authoring-agent]
refinement: not-ready
---

# Failed manifest tests are found in CI without scrolling the log

## Problem

A red manifest-test job in CI is a log of a thousand lines. `Test.Suite` prints `PASS` / `FAIL` per test as each finishes, so with several tests in flight the failures sit between passes in completion order. Each failure's captured output and error line are written to stderr as one plain block. At the end it prints `Passed / Failed / Total` and nothing else. GitHub and GitLab both have places to show a failure, and the suite writes to none of them:

- GitHub: a job summary, annotations on the run page and on the diff.
- GitLab: a JUnit report that fills the pipeline's Tests tab and the merge-request widget.

Four more facts shape the fix:

- A refused child's cause reaches the suite only as text on its stderr. The error line the suite keeps is set only when starting the child throws, which it never does for a refused manifest.
- A run with exactly one test streams its output live and keeps none of it. A CI job narrowed by a filter to one failing test therefore has nothing to report.
- Each test's captured output is buffered whole, without a bound.
- A CI job cancelled or timed out on a hung test ends the suite with nothing written, and the suite never cancels the children it started.

## Constraints

None.

## Surface

**Added**

- `reporters` on `Test.Suite`: a list of `Test.Reporter` entries, inline or `!ref`. Each is called once, in order, when the run ends.
- `Test.Reporter`: abstract `Telo.Invocable`. Its input is `Test.SuiteResult` and it returns nothing.
- `Test.JUnitReporter`: a `Test.Reporter` writing a JUnit XML file. Its one required key is `file`, a `Telo.HostPath` with `entry: file`, or `null` for no file on this run. Every suite of one run writing the same `file` lands in one document; `<testsuite name>` is `<Test.Suite name>:<directory>`.
- `Test.GitHubActionsReporter`: a `Test.Reporter` with no keys. When `GITHUB_ACTIONS` is set it writes `::error` workflow commands to stdout and appends a block to the file named by `GITHUB_STEP_SUMMARY`; otherwise it writes nothing. It also reads `GITHUB_WORKSPACE`, `GITHUB_SERVER_URL`, `GITHUB_REPOSITORY`, `GITHUB_SHA` and `RUNNER_TEMP`, and keeps the step's annotation budget in `$RUNNER_TEMP/telo-annotations/<hex SHA-256 of GITHUB_STEP_SUMMARY>`. Past the budget it writes one annotation `More tests failed than GitHub annotates in one step; see the job summary`.
- `Test.SuiteResult`: the record handed to every reporter.
  - Run: `suite`, `startedAt`, `duration`, `tests[]`, `cancelled?: { reason, notStarted }`.
  - Each test: `name`, `file`, `status` (`passed` | `failed`), `duration`, `failure?`, `cause?`, `output?: { text, droppedBytes }`.
  - `failure` is a `RuntimeFailure`; `cause` is its one-line cause, present exactly when `failure` is.
- `RuntimeFailure` in the SDK runtime seam: `{ code?, message, details?, location?: { source, line, column }, diagnostics?: [RuntimeFailure] }`.
- `formatRuntimeFailure(failure, display)` and `runtimeFailureCause(failure)` in the SDK: the one rendering of a `RuntimeFailure` in the child stderr layout, given how each `source` is displayed, and its one-line cause.
- `RuntimeRun.failure` in the SDK runtime seam: a promise settled with `exitCode`, holding the `RuntimeFailure` that ended the child, or `undefined` when the child exited without one.
- `failure` on the controller-protocol message `Runtime.Exited`: an optional `RuntimeFailure`, additive within the current generation.
- `ERR_TEST_REPORTER_FAILED`: raised by `Test.Suite` when one or more reporters fail, one diagnostic per failed reporter.
- `Test.Reporter`, `Test.JUnitReporter`, `Test.GitHubActionsReporter` in `exports.kinds` and `Test.SuiteResult` in `exports.resources` of the `test` module.

**Changed**

- The `FAIL` line carries the one-line cause: `FAIL <name> (<ms>ms) <cause>`.
- In a multi-test run, the `FAIL` block prints the test's retained output tail — the last 64 KiB of stdout and stderr, in the order they reached the suite — with a leading `[… N earlier bytes dropped …]` when cut. It used to print the whole of stdout, then the whole of stderr. A one-test run prints no block, as before; its output has already streamed.
- A multi-test run repeats every `FAIL` line, sorted by name, under the `Passed / Failed / Total` counts; a cancelled run adds `(cancelled: <reason>, N not started)` to the counts line.
- A suite whose tests all pass exits non-zero when a reporter fails.
- A one-test run keeps its retained tail for the reporters while still streaming live.
- A run that finds no tests, or fails discovery, still calls its reporters with zero tests.
- A cancelled suite cancels its running children, reports, and then ends cancelled.

**Removed**

None.

## Impact

- **Performance:** none on a hot path. Each test keeps at most 64 KiB of output, where it kept an unbounded amount before; the reports are built once per run.
- **Complexity:** the kernel builds one failure tree from the diagnostics it already classifies; its child stderr renderer moves into the SDK beside a cause-line function, both called by the kernel and `test`; one added member on a seam and a wire message, its spec text and vectors. In `test`: one abstract, two reporter kinds, one shape, one error code, a cancellation path that cancels children and runs reporters under a 5-second budget, a per-run registry merging suites that share a JUnit file, and a per-step annotation budget file. A maintainer keeps the JUnit writer's escaping and ordering, and the GitHub reporter's workflow-command escaping, budget and summary bounds.

## Solution

### Usage

A project's suite, run locally with no flag and in CI with one:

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

The CI side, GitHub then GitLab:

```yaml
# .github/workflows/test.yml (job steps)
- run: telo run ./test-suite.yaml
```

```yaml
# .gitlab-ci.yml
test:
  script:
    - telo run ./test-suite.yaml --junit-file reports/junit.xml
  artifacts:
    when: always
    reports:
      junit: reports/junit.xml
```

**Before** — a multi-test run with one failing assertion:

```text
$ telo run ./test-suite.yaml
PASS orders/tests/create.yaml (812ms)
FAIL orders/tests/refund.yaml (1204ms)
POST /orders/7/refund -> 409 {"code":"ORDER_ALREADY_REFUNDED"}
orders/tests/refund.yaml:41:9  [ERR_ASSERTION_FAILED] expected 200, got 409
  exited with code 1
PASS orders/tests/list.yaml (640ms)

Test Suite Results
  Passed: 2  Failed: 1  Total: 3
```

**After** — the same run, plus a manifest that cannot load:

```text
$ telo run ./test-suite.yaml --junit-file reports/junit.xml
PASS orders/tests/create.yaml (812ms)
FAIL orders/tests/refund.yaml (1204ms) [ERR_ASSERTION_FAILED] expected 200, got 409
POST /orders/7/refund -> 409 {"code":"ORDER_ALREADY_REFUNDED"}
orders/tests/refund.yaml:41:9  [ERR_ASSERTION_FAILED] expected 200, got 409
FAIL billing/tests/invoice.yaml (95ms) [UNRESOLVED_REFERENCE] !ref stripeStub names no resource in scope (+1 more)
billing/tests/invoice.yaml cannot be loaded
  [UNRESOLVED_REFERENCE] !ref stripeStub names no resource in scope
  [SCHEMA_VIOLATION] createInvoice.inputs: must have required property 'currency'
PASS orders/tests/list.yaml (640ms)

Test Suite Results
  Passed: 2  Failed: 2  Total: 4
FAIL billing/tests/invoice.yaml (95ms) [UNRESOLVED_REFERENCE] !ref stripeStub names no resource in scope (+1 more)
FAIL orders/tests/refund.yaml (1204ms) [ERR_ASSERTION_FAILED] expected 200, got 409
```

A test that printed 1 MiB before failing begins its block with `[… 983040 earlier bytes dropped …]`, followed by its last 64 KiB.

A run cancelled while `refund.yaml` hangs:

```text
$ telo run ./test-suite.yaml --junit-file reports/junit.xml
PASS orders/tests/create.yaml (812ms)
^C
FAIL orders/tests/refund.yaml (30012ms) [ERR_INVOKE_CANCELLED] cancelled before it finished: interrupted
POST /orders/7/refund -> waiting for the payment stub

Test Suite Results
  Passed: 1  Failed: 1  Total: 2 (cancelled: interrupted, 2 not started)
FAIL orders/tests/refund.yaml (30012ms) [ERR_INVOKE_CANCELLED] cancelled before it finished: interrupted
```

Refused cases — a reporter without `file`, one with a relative `file`, and an entry that is not a reporter:

```yaml
kind: Telo.Application
metadata: { name: AcmeTests, version: 1.0.0 }
imports: { Test: oci://ghcr.io/telorun/test@0.15.0 }
targets: [!ref tests]
---
kind: Test.Suite
metadata: { name: tests }
include: ["**/tests/*.yaml"]
reporters:
  - { kind: Test.JUnitReporter }
  - { kind: Test.JUnitReporter, file: reports/junit.xml }
  - !ref tests
```

```text
$ telo check ./test-suite.yaml
error SCHEMA_VIOLATION test-suite.yaml:10:5 reporters[0]: must have required property 'file'
error HOST_PATH_RELATIVE test-suite.yaml:11:39 reporters[1].file: "reports/junit.xml" is relative; read a host path from an Application variable declared x-telo-type: Telo.HostPath
error REFERENCE_KIND_MISMATCH test-suite.yaml:12:5 reporters[2]: Test.Suite "tests" is not a Test.Reporter
```

and a reporter that fails at run time:

```text
$ telo run ./test-suite.yaml --junit-file /reports/junit.xml
PASS orders/tests/create.yaml (812ms)
PASS orders/tests/list.yaml (640ms)

Test Suite Results
  Passed: 2  Total: 2
ERR_TEST_REPORTER_FAILED: Test.Suite/tests: 1 reporter failed
  reporters[0] (Test.JUnitReporter) failed: EACCES: permission denied, mkdir '/reports'
```

### Reporters

**Before:** the suite's only output is its console text. **After:** `reporters` takes any kind extending `Test.Reporter`, so a later format (TAP, an upload to an analytics service, another CI) is one new kind in any module, with no change to `Test`. The suite builds one `Test.SuiteResult` and calls each reporter once, in list order, when the run ends — on completion, when no tests are found, on a discovery failure (reporters receive zero tests, then the suite raises its discovery error) and on cancellation — so a report from an earlier run is never left behind. A reporter's input is checked against `Test.SuiteResult` at the call. `startedAt` and the durations are read from `ctx.now()`.

- Reporters that fail do not stop the ones after them. When any failed, the suite raises `ERR_TEST_REPORTER_FAILED` with one diagnostic per failed reporter, each `reporters[<i>] (<kind>) failed: <its own message>`, keeping that reporter's code.
- `Test.JUnitReporter` creates missing parent directories. It writes a sibling temporary file and renames it over `file`, so a reader never sees half a file.
- `file: null` writes nothing, which is how one manifest serves local and CI runs through an Application variable typed `Telo.HostPath` with `default: null`. A reporter declared without `file` is refused by `telo check` (`SCHEMA_VIOLATION`).

A reporter of another module, delivered with its own controller:

```yaml
kind: Telo.Library
metadata:
  name: AcmeReports
  version: 0.1.0
  description: Posts a short summary of a test run to a chat channel, naming each failed test and its cause.
  license: MIT
imports:
  Test: oci://ghcr.io/telorun/test@0.15.0
exports:
  kinds: [ChatReporter]
---
kind: Telo.Definition
metadata:
  name: ChatReporter
  description: Posts the run's counts and each failed test's name and cause to a chat channel; fails when the post is refused.
extends: Test.Reporter
controllers: [pkg:telo/local/js?path=./nodejs/acme-reports.mjs&local_path=./nodejs/src/index.ts#ChatReporter]
schema:
  type: object
  additionalProperties: false
  required: [channel]
  properties:
    channel: { type: string, x-telo-eval: compile, description: Channel the summary is posted to. }
```

Shared by two suites, so it is declared once and referenced:

```yaml
kind: Telo.Application
metadata: { name: AcmeTests, version: 1.0.0 }
imports:
  Test: oci://ghcr.io/telorun/test@0.15.0
  Reports: oci://ghcr.io/acme/reports@0.1.0
targets: [!ref fast, !ref slow]
---
kind: Reports.ChatReporter
metadata: { name: chat }
channel: "#ci"
---
kind: Test.Suite
metadata: { name: fast }
include: ["**/tests/*.yaml"]
exclude: ["**/__fixtures__/**", "**/tests/slow/**"]
reporters: [!ref chat]
---
kind: Test.Suite
metadata: { name: slow }
include: ["**/tests/slow/*.yaml"]
concurrency: 1
reporters: [!ref chat]
```

What a reporter receives for the After run:

```yaml
suite: tests
startedAt: "2026-12-06T09:14:02.118Z"
duration: 2751ms
tests:
  - name: billing/tests/invoice.yaml
    file: /work/acme/billing/tests/invoice.yaml
    status: failed
    duration: 95ms
    failure:
      code: ERR_MANIFEST_VALIDATION_FAILED
      message: billing/tests/invoice.yaml cannot be loaded
      diagnostics:
        - { code: UNRESOLVED_REFERENCE, message: "!ref stripeStub names no resource in scope" }
        - { code: SCHEMA_VIOLATION, message: "createInvoice.inputs: must have required property 'currency'" }
    cause: "[UNRESOLVED_REFERENCE] !ref stripeStub names no resource in scope (+1 more)"
    output:
      text: |
        billing/tests/invoice.yaml cannot be loaded
          [UNRESOLVED_REFERENCE] !ref stripeStub names no resource in scope
          [SCHEMA_VIOLATION] createInvoice.inputs: must have required property 'currency'
      droppedBytes: 0
  - name: orders/tests/create.yaml
    file: /work/acme/orders/tests/create.yaml
    status: passed
    duration: 812ms
  - name: orders/tests/list.yaml
    file: /work/acme/orders/tests/list.yaml
    status: passed
    duration: 640ms
  - name: orders/tests/refund.yaml
    file: /work/acme/orders/tests/refund.yaml
    status: failed
    duration: 1204ms
    failure:
      code: ERR_ASSERTION_FAILED
      message: expected 200, got 409
      location: { source: "file:///work/acme/orders/tests/refund.yaml", line: 41, column: 9 }
    cause: "[ERR_ASSERTION_FAILED] expected 200, got 409"
    output:
      text: |
        POST /orders/7/refund -> 409 {"code":"ORDER_ALREADY_REFUNDED"}
        orders/tests/refund.yaml:41:9  [ERR_ASSERTION_FAILED] expected 200, got 409
      droppedBytes: 0
```

`name` is the POSIX path relative to the suite's module directory — what the console prints and `filter` matches; `file` is the absolute path on this machine. `tests` is sorted by `name`.

**Verify:**

- A manifest test: one `Test.JUnitReporter` writes the file, `file: null` writes none, and a reporter without `file` fails `telo check`.
- A reporter declared in a fixture module receives the run's `Test.SuiteResult`; `Assert.Equals` pins every field but `startedAt` and the durations.
- A reporter that throws makes an all-green suite raise `ERR_TEST_REPORTER_FAILED` naming `reporters[0]` and its kind, and the reporter after it still runs.
- A run that finds no tests under `allowEmpty: true` still calls its reporters.

### Cancelled runs

A CI job cancelled or timed out on a hung test is when a report is wanted most. When its run is cancelled, the suite:

1. starts no further test;
2. cancels every child still running, without waiting for its teardown, and keeps each one's retained tail;
3. marks each of those tests `failed` with `{ code: ERR_INVOKE_CANCELLED, message: "cancelled before it finished: <reason>" }`;
4. sets `cancelled: { reason, notStarted }`;
5. runs its reporters in order through an uncancelled context, the whole pass bounded by 5 seconds — a reporter not finished by then is named `did not finish within 5s`;
6. prints the recap, writes any reporter failures to stderr in the `ERR_TEST_REPORTER_FAILED` form, and ends cancelled.

GitHub sends SIGINT and waits 7.5 seconds before SIGTERM, so the report lands within the window. GitLab discards artifacts when a job hits its own timeout; the module docs say to set `RUNNER_SCRIPT_TIMEOUT` below the job timeout so the script is stopped first.

**Verify:** a suite test cancels a run while one test is blocked on a hold. The reporter receives that test as `failed` with `ERR_INVOKE_CANCELLED` and `cancelled.notStarted` equal to the tests never started; the JUnit file exists and the suite ends within the budget. A reporter that blocks past 5 seconds is named on stderr. `telo run` given SIGINT mid-suite writes the JUnit file.

### The cause of a failure

**Before:** the suite sees a child's cause only as text on stderr. **After:** the runtime seam hands over the failure as a `RuntimeFailure` tree, and the kernel renders the controller-protocol child-manifest stderr text from that same tree, so the two cannot disagree.

- The SDK owns the one rendering, `formatRuntimeFailure(failure, display)`, and the cause line, `runtimeFailureCause(failure)`. The kernel's stderr text, the suite and the GitHub reporter all call them, each with its own `display` for a `source` (relative to the working directory for the kernel, to `GITHUB_WORKSPACE` for annotations); `test` holds no renderer of its own. The `sdk/rust/core` twin is owed by the first Rust kernel serving the runtime seam.
- The kernel builds the tree once from the diagnostics it already classifies. An entry it classifies as derived is left out and its nested entries take its place, as the text writes no line for it but writes its nested entries.
- `location` is present only where the text writes a position — a failure located in a written manifest — with all three members: `source` is the manifest's URL, `line` and `column` 1-based. The renderer is handed the display form of each source (relative to the working directory, or a nested module by its parent as written); the tree carries none.
- `RuntimeRun.failure` is settled with `exitCode`. A child whose `failure` is set has written the tree's rendering to stderr before `exitCode` settles. A child that exits through a bare non-zero exit request has no failure, and the member is `undefined`.
- The kernel sends the failure on `Runtime.Exited`. The controller-protocol spec states that the stderr text is a rendering of it, and the message's vectors gain a refusal with nested diagnostics and a derived entry.
- The Rust kernel does not serve this seam, so it has no twin to update.

A test passes on exit 0 and fails otherwise. Every failed test carries a `failure`, first that applies:

1. the seam's `failure`;
2. `{ message: <the error runtime.run threw> }`;
3. `{ message: "exited with code N" }`;
4. on cancellation, the cancelled failure above.

The one-line cause is the failure's **first leaf** — follow `diagnostics[0]` down to an entry with none — written `[code] <first line of message>`, the bracket left out when there is no code, with ` (+N more)` when the failure has N further leaves. The suite computes it with `runtimeFailureCause` and hands it to every reporter as `cause`, so the `FAIL` line, the recap, the JUnit `message`, the GitHub summary and any other reporter show the same text, and none derives it or scrapes output text.

**Verify:** a manifest whose assertion fails yields `ERR_ASSERTION_FAILED` with a `location` on the assertion's line, and the stderr text writes the same position. A manifest refused with two analysis errors yields `ERR_MANIFEST_VALIDATION_FAILED` with both under `diagnostics`, and the cause `[UNRESOLVED_REFERENCE] !ref stripeStub names no resource in scope (+1 more)`. A kernel test asserts that the child's stderr equals `formatRuntimeFailure` of the tree sent on `Runtime.Exited`, and the message vectors carry the expected rendered text, run by the SDK renderer's test. The recap `FAIL` line, the JUnit `message`, the GitHub summary cell and a fixture reporter's `cause` are byte-equal for one test. A child that exits with a bare non-zero code yields the cause `exited with code N`.

### Retained output

Every test keeps the last 64 KiB of its output, stdout and stderr in the order they reached the suite (the two pipes are read concurrently, so the interleave is approximate). It is dropped when the test passes.

- The console `FAIL` block and the JUnit `<failure>` body are the tail alone. The kernel's failure text is already at its end, and the cut keeps the end. A failure that did not come from the seam (a thrown start, a bare exit code, a cancellation) adds its one line at the end of the body.
- A one-test run still streams live and also keeps the tail, so a report's content does not depend on how many tests a filter matched. Its console prints no block, since the output has already streamed.
- A cut tail records `droppedBytes`, and each consumer renders it as the leading `[… N earlier bytes dropped …]`.

**Verify:** a test printing 1 MiB leaves 64 KiB plus the marker in the console block and in the JUnit body, the body still ending with the kernel's failure text, and process memory stays flat. A failing assertion's `ERR_ASSERTION_FAILED` line appears exactly once in its `FAIL` block and once in its JUnit body. A one-test run printing 1 MiB shows it once, followed by its `FAIL` line.

### JUnit

The file is the usual Ant / surefire shape, with one `<testsuite>` per directory of each `Test.Suite`. Every suite of one run (one kernel) that writes the same `file` lands in one document, rewritten as each suite reports; a later run replaces it.

```xml
<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="tests" tests="4" failures="2" errors="0" skipped="0" time="2.751" timestamp="2026-12-06T09:14:02.118Z">
  <testsuite name="tests:billing/tests" tests="1" failures="1" errors="0" skipped="0" time="0.095">
    <testcase classname="billing/tests" name="invoice.yaml" file="billing/tests/invoice.yaml" time="0.095">
      <failure message="[UNRESOLVED_REFERENCE] !ref stripeStub names no resource in scope (+1 more)" type="ERR_MANIFEST_VALIDATION_FAILED">billing/tests/invoice.yaml cannot be loaded
  [UNRESOLVED_REFERENCE] !ref stripeStub names no resource in scope
  [SCHEMA_VIOLATION] createInvoice.inputs: must have required property 'currency'
</failure>
    </testcase>
  </testsuite>
  <testsuite name="tests:orders/tests" tests="3" failures="1" errors="0" skipped="0" time="2.656">
    <testcase classname="orders/tests" name="create.yaml" file="orders/tests/create.yaml" time="0.812"/>
    <testcase classname="orders/tests" name="list.yaml" file="orders/tests/list.yaml" time="0.640"/>
    <testcase classname="orders/tests" name="refund.yaml" file="orders/tests/refund.yaml" time="1.204">
      <failure message="[ERR_ASSERTION_FAILED] expected 200, got 409" type="ERR_ASSERTION_FAILED">POST /orders/7/refund -&gt; 409 {"code":"ORDER_ALREADY_REFUNDED"}
orders/tests/refund.yaml:41:9  [ERR_ASSERTION_FAILED] expected 200, got 409
</failure>
    </testcase>
  </testsuite>
</testsuites>
```

- UTF-8 with an XML declaration. Text is escaped and never wrapped in CDATA; ANSI escapes are removed and characters XML 1.0 forbids become U+FFFD.
- `<testsuites>`: `name` is the names of the `Test.Suite`s in the file, sorted and joined with `, `; the counts are their sums; `errors` and `skipped` are always `0`; `timestamp` is the earliest `startedAt`; `time` runs from the earliest start to the latest end.
- `<testsuite>`: one per directory of one `Test.Suite`, named `<Test.Suite name>:<directory>`, with its own counts; `time` is the sum of its cases, because directories run interleaved; sorted by suite, then directory.
- `<testcase>`: `classname` is the directory and `name` the file name; `file` is the test's `name`; `time` is seconds with three decimals; sorted by name, so the file never depends on completion order.
- `<failure>` for every failed test: `message` is the one-line cause; `type` is the top-level failure code, left out when there is none; the body is the retained tail.
- No `<system-out>`: GitLab and the common GitHub JUnit actions show the failure body, and passing tests carry no output.

**Verify:** a run with one failing assertion and one manifest that cannot load produces two `<failure>` elements in sorted per-directory suites; the test asserts the parsed fields with `Assert.Equals`. Two suites in one run — sharing a `!ref` reporter, and with two inline reporters naming one path — leave one file holding both suites' `<testsuite>` elements with summed root counts; a second run writing the same path keeps nothing of the first. A unit test pins escaping, ordering, grouping and the drop marker.

### GitHub Actions

`Test.GitHubActionsReporter` writes nothing unless `GITHUB_ACTIONS` is set, so one manifest serves local and CI runs. It needs no token and no `checks: write` permission, so it works on pull requests from forks, where a JUnit-reading action that creates check runs cannot write.

For the After run, with `GITHUB_WORKSPACE=/work/acme`:

```text
::error file=billing/tests/invoice.yaml,title=billing/tests/invoice.yaml::billing/tests/invoice.yaml cannot be loaded%0A  [UNRESOLVED_REFERENCE] !ref stripeStub names no resource in scope%0A  [SCHEMA_VIOLATION] createInvoice.inputs: must have required property 'currency'
::error file=orders/tests/refund.yaml,line=41,col=9,title=orders/tests/refund.yaml::[ERR_ASSERTION_FAILED] expected 200, got 409
```

Appended to `$GITHUB_STEP_SUMMARY`:

```markdown
### Test.Suite tests: 2 failed, 2 passed, 4 total

| Test | Cause | Time |
| --- | --- | --- |
| [billing/tests/invoice.yaml](https://github.com/acme/shop/blob/4f1c2e9/billing/tests/invoice.yaml) | [UNRESOLVED_REFERENCE] !ref stripeStub names no resource in scope (+1 more) | 0.095s |
| [orders/tests/refund.yaml](https://github.com/acme/shop/blob/4f1c2e9/orders/tests/refund.yaml) | [ERR_ASSERTION_FAILED] expected 200, got 409 | 1.204s |
```

- **Annotation:** one `::error` per failed test, sorted by name, written when the reporter is called.
  - `title` is the test's name; the message is `formatRuntimeFailure` with workspace-relative sources, at most 4 KiB, cut on a line boundary and ending `… (truncated; full output in the job log)`.
  - `file`, `line` and `col` come from the failure's first located entry, depth-first, when its `source` lies under `GITHUB_WORKSPACE`, made relative to it; otherwise `file` is the test manifest relative to `GITHUB_WORKSPACE`, with no line; outside the workspace `file` is left out.
  - Properties escape `% \r \n : ,` and the message escapes `% \r \n`.
  - GitHub keeps at most 10 error annotations per step, whatever process writes them, and drops the rest silently. The budget is shared by every reporter call in the step, across suites and `telo run` processes: each call appends one line per failure (at most 10) to `$RUNNER_TEMP/telo-annotations/<hex SHA-256 of GITHUB_STEP_SUMMARY>` in one write, reads the file back, emits a failure for each of its lines at positions 0–8, and at position 9 emits `More tests failed than GitHub annotates in one step; see the job summary`. The overflow carries no count, since later suites are unknown; each suite's summary heading carries the counts. `GITHUB_STEP_SUMMARY` is unique per step and `RUNNER_TEMP` is emptied per job, so nothing is cleaned up. A missing or unwritable `RUNNER_TEMP` under `GITHUB_ACTIONS` is a reporter failure naming it.
- **Step summary:** one block per suite.
  - A heading is always written: `Test.Suite <name>: F failed, P passed, T total`, followed by `; cancelled: <reason>, N not started` on a cancelled run.
  - When something failed, a table of Test | Cause | Time follows, sorted by name.
  - Test links to the file at `GITHUB_SHA` when `GITHUB_SERVER_URL`, `GITHUB_REPOSITORY` and `GITHUB_SHA` are set.
  - Cause is the one-line cause with `|`, backticks and `<` escaped, at most 300 characters ending `…` when cut.
  - The block is held to 64 KiB; rows past the budget become one last row `… N more failed tests — see the JUnit report or the job log`.

Every limit is one named constant, so it can follow GitHub if the platform changes.

**Verify:** with `GITHUB_ACTIONS`, `GITHUB_WORKSPACE` and `GITHUB_STEP_SUMMARY` (a scratch file) set, a failing assertion yields one `::error` whose `line` is the assertion's YAML line, and the file holds the heading and table. Two suites in one run with 6 failures each yield exactly 10 annotations: 9 failures, then the overflow; two sequential `telo run` processes with the same `GITHUB_STEP_SUMMARY` and `RUNNER_TEMP` yield 10 across both outputs; another `GITHUB_STEP_SUMMARY` starts a fresh budget. `RUNNER_TEMP` unset under `GITHUB_ACTIONS` raises `ERR_TEST_REPORTER_FAILED` naming it. With `GITHUB_ACTIONS` unset, the same run writes no `::error` line and no file.

### Other CI systems

GitLab's failure view is the JUnit file named by `artifacts: reports: junit:`, as in the usage above; the same file serves Jenkins, Azure DevOps, CircleCI and Buildkite. `Test.Suite` itself reads no CI environment variable.

## Delivery order

1. SDK `RuntimeFailure`, `formatRuntimeFailure`, `runtimeFailureCause` and the seam member; kernel tree builder and its stderr text through the SDK renderer; protocol message member, spec text and vectors with expected text.
2. `Test` module: `reporters`, `Test.Reporter`, `Test.SuiteResult`, the retained tail, the cause line and recap, the cancellation path, `ERR_TEST_REPORTER_FAILED`, `Test.JUnitReporter`, `Test.GitHubActionsReporter`.
3. Module docs, benefits ledger, authoring-agent primer.

## Housekeeping

- Run `telo release floor` for `test`, which reads the new seam member.
- Add `Added` fragments through `telo release add` for `test`, `sdk` and `kernel`.
- Update `modules/test/docs/suite.md` and the module README: `reporters`, both reporter kinds, the `Test.SuiteResult` shape and `cause`, cancelled runs, one JUnit file per run, the step-scoped annotation budget, a `junitFile`-style variable with the `null` default, and the GitHub and GitLab wiring including the `RUNNER_SCRIPT_TIMEOUT` note. Invented projects only.
- Hub descriptions for `Test.Reporter`, `Test.JUnitReporter`, `Test.GitHubActionsReporter` and `Test.SuiteResult`, following the description rule, and the exports of the `test` module.
- Update the SDK guide for `RuntimeFailure`, the two functions, the seam's stderr guarantee and the polyglot-debt line for their missing Rust twin.
- Benefits-ledger entry in `docs/guides/what-you-get.md` under the Testing domain: failed tests surfaced in the CI's own views, JUnit on request.
- Update `apps/authoring-agent/chat/primer.md` for `reporters`, and the `modules/test` entry in the root and module guides if they describe the suite.
- Unit tests as above, and manifest tests under `modules/test/tests/`, with fixtures in `__fixtures__/`.

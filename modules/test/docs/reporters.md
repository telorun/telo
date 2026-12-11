---
description: "Test reporters: Test.Reporter, Test.JUnitReporter, Test.GitHubActionsReporter and the Test.SuiteResult they receive"
sidebar_label: Reporters
---

# Test reporters

> Examples below assume this module is imported with an `imports:` entry under alias `Test`.

A reporter receives the finished run of a [`Test.Suite`](suite.md) and writes it somewhere: a file, a CI system's summary, a chat channel. The suite builds one `Test.SuiteResult` and calls each of its `reporters` once, in list order, when the run ends — on completion, when no tests are found, when discovery fails and when the run is cancelled — so a report from an earlier run is never left behind.

## `Test.Reporter`

The abstract every reporter extends. Its input is a `Test.SuiteResult`, checked at the call, and it returns nothing. A reporter in another module is a `Telo.Definition` with `extends: Test.Reporter` and its own controller:

```yaml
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
    channel: { type: string, x-telo-eval: compile }
```

A reporter shared by several suites is declared once and referenced with `!ref`.

## `Test.SuiteResult`

| Field | Meaning |
| --- | --- |
| `suite` | The `Test.Suite`'s name. |
| `startedAt`, `duration` | When the run started and how long it took. |
| `tests` | Every test that ran or was cancelled, sorted by `name`. |
| `cancelled` | `{ reason, notStarted }`, present when the run was cancelled. |
| `shard` | `{ index, total, discovered }`, present exactly when the suite is sharded; `tests` then holds that slice, `discovered` counts before sharding. |

Each test has:

| Field | Meaning |
| --- | --- |
| `name` | The POSIX path relative to the suite's module directory — what the console prints and `filter` matches. |
| `file` | The absolute path of the manifest on this machine. |
| `status` | `passed` or `failed`. |
| `duration` | How long the test ran. |
| `failure` | A failed test's failure as a tree: `code?`, `message`, `details?`, `location?` (`source` URL, 1-based `line` and `column`) and nested `diagnostics`. |
| `cause` | The failure's one-line cause, present exactly when `failure` is: `[code] <first line of the first leaf message>`, with ` (+N more)` for further leaves. The `FAIL` line, the JUnit `message` and the GitHub summary cell all show this text. |
| `output` | `{ text, droppedBytes }`: the last 64 KiB of the failed test's stdout and stderr in arrival order, and the bytes cut from its front. |

A test fails with its first applicable failure: the child's own failure, an error thrown starting it, `exited with code N`, or on cancellation `ERR_INVOKE_CANCELLED`.

## `Test.JUnitReporter`

Writes the run to a JUnit XML file, the shape GitLab, Jenkins, Azure DevOps, CircleCI and Buildkite read.

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `file` | `Telo.HostPath` (`entry: file`) or `null` | yes | Where the report goes. `null` writes no file on this run. |

- `file` comes from an Application variable typed `x-telo-type: { name: Telo.HostPath, entry: file }`; a reporter written without `file` is `SCHEMA_VIOLATION` and a relative `file` is `HOST_PATH_RELATIVE`, both at `telo check`.
- Missing parent directories are created. The report is written to a sibling temporary file and renamed over `file`, so a reader never sees half a document.
- **One file per run.** Every suite of one run that names the same `file` lands in one document, rewritten as each suite reports (two suites of one name in different modules are two entries); a later run replaces it and keeps nothing of the first.

The document holds one `<testsuite>` per directory of each suite, named `<suite>:<directory>`, sorted by suite then directory, with its `<testcase>` elements sorted by name — so the file does not depend on the order tests finished in. `<testsuites>` carries the suites' names, summed counts (`errors` and `skipped` are always `0`), the earliest start as `timestamp` and the span of the run as `time`. A failed test has a `<failure>` whose `message` is its cause, whose `type` is the failure's top-level code (left out when it has none) and whose body is the retained output, opened by `[… N earlier bytes dropped …]` when it was cut. A failure that did not come from the child (a bare exit code, a start that threw, a cancellation) has its one line at the end of that output. Text is escaped and never wrapped in CDATA; ANSI escapes are removed and characters XML 1.0 forbids become U+FFFD.

## `Test.GitHubActionsReporter`

Takes no keys. It writes nothing unless `GITHUB_ACTIONS` is set, so one manifest serves a local and a CI run. It needs no token and no `checks: write` permission, so it also works on pull requests from forks.

- **Annotations.** One `::error` workflow command per failed test, sorted by name, titled with the test's name. The message is the failure rendered as the child printed it, with sources relative to `GITHUB_WORKSPACE`, at most 4 KiB, cut on a line boundary and ending `… (truncated; full output in the job log)`. `file`, `line` and `col` come from the failure's first located entry when it lies under `GITHUB_WORKSPACE`; otherwise the annotation names the test manifest with no line, and a manifest outside the workspace gets no file.
- **The budget.** GitHub shows at most 10 error annotations per step, whatever process writes them, and drops the rest silently. The reporter keeps the step's count in `$RUNNER_TEMP/telo-annotations/<SHA-256 of GITHUB_STEP_SUMMARY>`, shared by every suite of the run and every `telo` process of the step: the first nine failures are annotated and the tenth annotation reads `More tests failed than GitHub annotates in one step; see the job summary`. A missing or unwritable `RUNNER_TEMP`, or a missing `GITHUB_STEP_SUMMARY`, is a reporter failure naming it.
- **The job summary.** One block per suite appended to `GITHUB_STEP_SUMMARY`: the heading `Test.Suite <name>: F failed, P passed, T total` (with `; cancelled: <reason>, N not started` on a cancelled run) and, when something failed, a table of Test, Cause and Time sorted by name. Each test links to its file at `GITHUB_SHA` when `GITHUB_SERVER_URL`, `GITHUB_REPOSITORY` and `GITHUB_SHA` are set. A cause is cut at 300 characters and a block at 64 KiB; the rows past that become one row naming how many failed tests remain.

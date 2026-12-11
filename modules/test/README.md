# Test

Run Telo manifests as test suites. `Test.Suite` discovers `tests/*.yaml` cases, runs each on a fresh kernel of its own — in this process, or with `isolation: process` in a process of its own — and reports pass/fail.

## Why use this

- **Tests are manifests** — a test case is a regular Telo file; the same kinds, scoping, and CEL rules apply.
- **Isolated runs** — every case runs on a kernel of its own, so no test reads another's resources, and tests run in parallel (by default available cores minus one). `isolation: process` gives each its own process and heap too, so a test that hangs its thread or runs out of memory fails alone (`ERR_CHILD_PROCESS_EXITED`).
- **Composes with `Assert`** — pair `Test.Suite` with `Assert.Equals` / `Assert.Schema` / `Assert.Events` for behaviour-level checks.
- **CLI-friendly** — `pnpm run test` (or `telo test-suite.yaml`) drives the suite end-to-end.
- **Failures where CI shows them** — a suite's `reporters` write a JUnit file for GitLab, Jenkins and others, and annotate failed tests and fill the job summary on GitHub Actions; a run cancelled on a hung test still reports.
- **Split across CI jobs** — `shard: "2/4"` runs one slice of the sorted discovered tests, so parallel jobs together run every test once; an empty slice passes.

## Kinds

| Kind | Purpose |
| --- | --- |
| `Test.Suite` | Discover and run a set of test-case manifests, reporting pass/fail. |
| `Test.Reporter` | The abstract a suite's `reporters` extend: receives the finished run as a `Test.SuiteResult`. |
| `Test.JUnitReporter` | Write the run to a JUnit XML file (`file`, a `Telo.HostPath` or `null`). |
| `Test.GitHubActionsReporter` | Annotate failed tests and write a job summary under GitHub Actions; nothing elsewhere. |

## Example

```yaml
kind: Telo.Application
metadata: { name: tests, version: 1.0.0 }
imports:
  Test: oci://ghcr.io/telorun/test@0.6.6
---
kind: Test.Suite
metadata: { name: All }
include: ["modules/**/tests/*.yaml"]
reporters:
  - { kind: Test.GitHubActionsReporter }
```

## Reference

- [`Test.Suite`](docs/suite.md)
- [Reporters](docs/reporters.md)

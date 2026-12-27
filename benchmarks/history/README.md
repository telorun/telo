# Benchmark history

Every benchmark workflow keeps its records, one JSON object per line, in a file on the orphan branch `benchmark-results`: `comparison.jsonl`, `feature-cost.jsonl` and `authoring.jsonl`. Workflow artifacts expire and bot commits on `main` would add noise, so the history lives on a branch of its own.

## Appending

```console
$ GITHUB_TOKEN=… node benchmarks/history/append.mjs --records out/authoring.jsonl --target authoring.jsonl
```

`append.mjs` clones nothing into the working tree: it works in a temporary repository. It reads the branch from the remote (`--remote`, default this repository's `origin`; `--branch`, default `benchmark-results`), appends every line of `--records` to `--target`, commits as `github-actions[bot]` and pushes. When the remote has no such branch it creates it as an orphan. A line that is not a JSON object, or a target that is not a bare `<name>.jsonl`, is refused before anything is fetched. A push that loses a race is retried against the new tip, up to three attempts; appending is not idempotent per run — running it twice appends twice.

For an https remote it authenticates with `$GITHUB_TOKEN` when set (passed to git as configuration, never in a URL); the job needs `permissions: contents: write`. Each record carries its own commit, `measuredAt`, telo version and host, so the script adds nothing to a line.

`measuredAt` is an ISO 8601 UTC instant on every line of `comparison.jsonl` and `feature-cost.jsonl`, the same on all records of one workflow run.

## Workflows

Every workflow that appends joins the concurrency group **`benchmarks`** (`concurrency: { group: benchmarks, cancel-in-progress: false }`), so two runs never append at once. Run the append from one job after the measuring jobs, as the [authoring workflow](../../.github/workflows/benchmarks-authoring.yml) does, never from parallel jobs.

The test, `tests/append.test.mjs`, runs the script against a temporary local bare repository.

The [nightly workflow](../../.github/workflows/benchmarks.yml) measures in one job, then appends `comparison.jsonl` (the comparison's record with the commit and `measuredAt` added) and `feature-cost.jsonl` from a single job with `contents: write`, and runs the alerts in the same job. A manual run on a branch other than `main` measures and appends nothing.

## Regression alerts

```console
$ GITHUB_TOKEN=… node benchmarks/history/alert.mjs --history <directory holding the .jsonl files>
```

`alert.mjs` reads the history files from a directory (the workflow exports them from `benchmark-results` after appending) and keeps the `benchmark-regression` issues in step with them. It compares the newest run of each figure with the 10 runs before it on the same CPU model (the record's `host.model`). A figure alerts when the newest run is worse than the median of those 10 by more than its threshold **and** worse than every one of them; with fewer than 10 earlier runs on that model nothing alerts. Hosted runners draw from several CPU models and the `telo` ÷ `node` ratio itself moves with the model (2.7 on one, 4.1 on another in the same week), so a run judged against other models' runs would alert on the hardware rather than the code. A feature-cost **run** is a block of consecutive records, ending where the commit or `measuredAt` changes or a feature repeats.

| Figure | Key | Threshold |
| --- | --- | --- |
| Per comparison workload: `telo` ÷ `node` of the median CPU time per request | `comparison/<workload>/cpu-per-request` | 10% |
| Per comparison workload: `telo` ÷ `node` of the median p99 at the fixed rate | `comparison/<workload>/p99` | 10% |
| Once: `telo` ÷ `node` of the idle resident memory, as the median over the workloads both subjects ran | `comparison/rss-idle` | 10% |
| Per comparison workload: `telo` ÷ `node` of the resident memory after the load | `comparison/<workload>/rss-after-load` | 10% |
| Once: warm `telo run` / `telo check` time at N = 1, as the median over the features measured in every run of the window | `feature-cost/n1/run`, `feature-cost/n1/check` | 15% |
| Per feature: warm `telo run` / `telo check` cost above N = 1 — the time at the largest N > 1 every run in the window completed, minus the same run's time at N = 1 | `feature-cost/<feature>/run`, `feature-cost/<feature>/check` | the larger of 15% of the cost and 5% of the time at N = 1 |
| Per feature: `firstFailure` at a smaller N than in every run of the window | `feature-cost/<feature>/limit` | any |

Judging a feature on its cost above N = 1 keeps a change in start-up time from raising every feature at once: it raises the two `n1` figures only. Idle memory is measured before the load, so it is one figure for the whole comparison. The peak is not alerted on. A workload that is new to the history alerts nothing for its first 10 runs on a CPU model. A feature whose limit rises, or that completes more sizes, alerts nothing.

### The issues

An alert opens an issue whose body ends with two hidden markers: `<!-- benchmark-regression: <key> -->` and `<!-- benchmark-regression-baseline: {…} -->`, the baseline it opened against: `model`, `baseline` (the window's median), `limit` (the value still accepted), `n` for a feature-cost size and `features` for the `n1` figures. A recorded baseline is never replaced, so a regression the window has since absorbed stays open. An alert matches an open issue on the key **and** the recorded model: a new rise on that model adds a comment, a rise on another model opens its own issue, whose title ends with the model.

The **runs since the issue opened** are those on the recorded model whose `measuredAt` is later than the issue's `created_at`. A record with no `measuredAt` counts as before every issue. Trimming old records from the history therefore changes no verdict while the runs since opening remain.

An issue is closed, with a comment saying why, when:

- at least 3 runs since it opened give the figure, and the median of the newest 3 is at or below `limit` (for a `limit` key, their median first failing size is at or above it); a run that raises the figure again on the recorded model does not close it;
- the history file holds at least 30 runs and none of the newest 30 gives the figure.

A feature-cost figure of an open issue is read at the recorded `n`, and **a run that fails at or below the recorded N counts as above the limit**: two such runs among the newest 3 keep the issue open, one among two good runs does not. A run that neither completed N nor failed at or below it (N left the catalogue, or the feature was not measured) gives nothing. The `n1` figures give nothing when a covered feature has no record, and count as above the limit when one failed at N = 1. No comment is posted while failures keep an issue open. Opening an alert still uses the largest N common to the window.

An open issue that carries a key marker and no baseline marker is judged as of the run its `Newest run:` line names (commit, telo version and CPU model). Several runs can match it, such as two nightlies of an unchanged commit, and each is judged: the baseline marker of the earliest one that raises the figure is added and the rules above apply; the issue is closed when none raises it.

`--dry-run` prints every action it would take (open, comment, mark, close) and writes nothing; it reads the open issues when given a repository and `$GITHUB_TOKEN`, and assumes none otherwise. `--subject` / `--baseline` name the two subjects of the ratio (`telo` / `node`). A malformed history line or a failed GitHub call stops the script with a message naming the line or the call. The figures are in `alert-figures.mjs` and the issue rules in `alert-issues.mjs`; the tests (`tests/alert.test.mjs`) use an in-memory issue client and never reach GitHub.

The docs page [Benchmarks](../../docs/reference/benchmarks.md) reads the same two files from `https://raw.githubusercontent.com/telorun/telo/benchmark-results/` in the reader's browser.

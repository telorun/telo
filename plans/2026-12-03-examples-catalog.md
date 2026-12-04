---
status: in-progress
priority: medium
depends-on: []
packages: [examples, pages, docs, scripts, modules/sql-repository, modules/pdfmake, modules/ai, modules/mcp-client, cli, apps/studio, .github]
refinement: not-started
tracking: feat/examples-catalog
---

# Examples as a guided catalog

## Problem

The 39 applications under `examples/` were added as work landed, and there is no stated purpose behind the set:

- **They do four different jobs.** Some are smoke tests (`hello-world`). Some demo one feature (`command-line-arguments`, `console-user-input`, `configurable-http-server`, `templated-api`, `javascript-demo`). Some are real apps (`notes-web`, `todo-app`, `chat`, `report-console`). `ui-showcase` is a component gallery. Nothing tells a reader which kind they are looking at.
- **The published index (telo.run/examples, `examples.md`, `llms-full.txt`) groups by module category.**
  - A hand-kept "Start here" list.
  - Each example filed under the first entry of its `metadata.categories`.
  - A "More examples" bucket of seven, and a hand-written "AWS Lambda" section.
  - The UI group holds two examples while eleven have screens.
- **Background behaviour is invisible.**
  - `exclusive-worker`, `nightly-report`, `order-webhook` and `durable-orders` do work a person running them cannot watch.
  - `durable-orders` and `approval-workflow` show the same guarantee twice, one of them in the terminal only.
- **The examples drift from the current surface.**
  - `JS.Script` (deprecated) appears in `javascript-demo`, `configurable-http-server`, `ai-image-console` and `aws/lambda`.
  - Several use the deprecated `Run.Value` / `Run.Sequence`.
  - `aws/lambda` cannot run under `telo run` at all.
- **Only 9 of 39 have a README; two have no test.** The two are `semantic-search` and `api-integration`.
- **Queues and observability have no example.** A developer cannot see a job get posted and processed.
- **Two pairs overlap.** `chat-console` and `agent-console` overlap `chat`. `command-line-arguments` and `console-user-input` are two halves of one CLI lesson.

## Constraints

None.

## Surface

**Added**
- `examples/examples.json` — the catalog: an ordered `tracks` list, each `{ id, title, description, examples }`. `examples` lists example directory names in reading order.
- `pnpm run check:examples` — the CI check that holds every example to the rules below.
- `examples/job-queue` — new example: post jobs and watch a SQLite-backed queue process, retry, fail, cancel and requeue them.
- `examples/observability` — new example: logs and traces of an HTTP API in the terminal, with OpenTelemetry export as an option.
- `examples/hello-cli` — new example: positional arguments, flags, `--help` and one question asked at the terminal.
- `examples/<name>/tests/live/*.yaml` — where a test that needs a real remote service lives. Only `examples/test-suite-live.yaml` runs these.
- Required README sections, in order: `What you'll see`, `Run it`, `Try this`, `How it works`, `Change it`.
- Repository secret `ANTHROPIC_API_KEY`, read by the e2e workflow's live-examples step.

**Changed**
- `examples/notes-web` → `examples/sign-in`.
- `examples/ui-showcase` → `examples/ui-gallery`.
- telo.run/examples, `examples.md` and `llms-full.txt` — grouped by catalog track, in catalog order.
  - "Start here", "More examples" and "AWS Lambda" are gone.
  - Each entry shows its `metadata.categories` as labels.
- `examples/chat` — adds the hub's MCP-discovered tools to its own.
- `examples/approval-workflow` — absorbs `durable-orders`: a run survives a stop or a crash and still pays exactly once.
- `examples/exclusive-worker` — its scenario becomes work that must never overlap across copies of the app, with no hand-rolled queue.
- `examples/test-suite-live.yaml` — runs `*/tests/live/*.yaml` and reads `ANTHROPIC_API_KEY` instead of `OPENAI_API_KEY`.

**Removed**
- `examples/command-line-arguments`, `examples/console-user-input` — merged into `hello-cli`.
- `examples/chat-console`, `examples/agent-console` — merged into `chat`.
- `examples/durable-orders` — merged into `approval-workflow`.
- `examples/javascript-demo` — deleted; its only subject is a deprecated kind.
- Moved into documentation, each rewritten without `JS.Script`:
  - `examples/configurable-http-server` → the configuration guide.
  - `examples/feedback-api-repo` → the `sql-repository` module docs.
  - `examples/pdf-chart-report` → the `pdfmake` module docs, as the shared-typeface lesson.
  - `examples/notes-desktop` → the desktop-hosts section of the providing-needs guide.
  - `examples/templated-api` → the libraries guide.
  - `examples/ai-image-console` → the `ai` module docs.
  - `examples/aws/` → the Lambda deploy guide, as inline manifests.

## Solution

### What an example is

An example is a runnable **scenario**. It is not a feature demo, a skeleton or a test fixture.

- A skeleton to copy is a starter.
- One feature in isolation is a guide section or module doc.
- A test fixture lives in the module it tests.

Every example obeys these rules:

1. **It is named after what a person does**, never after a module: `job-queue`, not `queue-demo`. The README's H1 answers "I want to…".
2. **It has one headline lesson.** Around that lesson it carries whatever a realistic application needs, and nothing else.
3. **You can watch it happen.**
   - Where a person acts, it has pages.
   - Where work happens in the background (queues, schedules, workflows, leases, webhooks), it has a **control room**: a page where you start the work and watch its state change.
   - A plain API shows its `/docs`.
   - A one-shot program (runs, prints, exits) shows its result in the terminal.
   - A page that shows changing state re-reads the store of record every 5 seconds (`reloadEvery`). That stays correct with any number of copies of the app running, which a per-process push would not.
4. **It runs standalone.** `telo run ./examples/<name>` works with nothing set up, on SQLite.
   - The only thing it may ask for is a credential for the real remote system it showcases.
   - A different backend (Postgres) is a "Change it" exercise, never the default.
5. **Its README has a fixed shape.** One H1 (the display title), then exactly these H2s in order:
   - **What you'll see** — the person's view.
   - **Run it** — the one command, plus the one credential where there is one.
   - **Try this** — numbered steps. Each step links the test that pins it.
   - **How it works** — the developer's view: follow one request or job through the resources.
   - **Change it** — exercises.
6. **Every "Try this" step is pinned by a test** in the example's `tests/`.
   - A test that needs a real remote service goes in `tests/live/` and runs only in the live suite.
   - Every example still has at least one test outside `tests/live/`, so the normal suite covers it with no key. Where the example calls a remote API, that test points the API's base URL at a stand-in, as `chat` already does.
7. **It uses only the current surface.** `telo check` reports no `DEPRECATED_*` diagnostic and applies no migration.

`metadata.categories` keeps its repo-wide meaning: an unordered set of domain labels and a hub facet. It carries no reading order. `metadata.description`'s first paragraph is the index summary.

### The catalog and the index

`examples/examples.json` is the single table of contents: an ordered list of tracks, each listing its examples in order. It carries no per-example title or description; those come from the README H1 and `metadata.description`, so there is nothing to drift.

The index generator reads the catalog:
- It renders one section per track in catalog order. The first track is where a newcomer starts.
- Inside each track it lists examples in order, each with its labels, summary, run command, Studio link and tests.
- It fails the site build on a directory the catalog does not list, a listed name with no directory, or a name listed twice.

The hand-kept featured list, category bucketing and the AWS section are removed.

### Tracks

| id | title | examples |
|---|---|---|
| `start` | Start | hello-world, hello-cli, hello-api, hello-web, hello-desktop |
| `build-an-app` | Build an app | todo-app, url-shortener, report-console |
| `data` | Data and streams | money-transfer, streaming-export |
| `background-work` | Background work | job-queue, nightly-report, exclusive-worker, approval-workflow |
| `integrations` | Integrations | api-integration, order-webhook, support-inbox-mcp |
| `ai` | AI | chat, semantic-search, draw-shapes-agent |
| `security` | Security | sign-in, api-key-microservice |
| `operate` | Operate | observability, testing-a-manifest, schema-evolution |
| `extend` | Extend | custom-kind, local-modules |
| `gallery` | Gallery | ui-gallery |

That is 28 examples. Broadcast gets no example yet. An honest one needs more than one copy of the app on a shared backend, and the only standalone backend reaches one process. A page also has no way to receive a push today.

### New examples

**`job-queue`** — the template for every control room.
- **What you'll see:**
  - A page with an "Add a job" form: a job type, how many seconds it takes, and how many times it should fail first.
  - A live strip of counts: queued, running, done, failed.
  - A live list of jobs with status, attempts and last error.
  - Each queued job has a Cancel action, and each failed job a Requeue action.
- **How it works:**
  - One SQLite-backed queue, a worker with a retry policy (a fixed number of attempts with backoff), and a route that enqueues.
  - The handler waits the requested time and fails while the attempt number is within the requested count.
  - The page reads the queue's stats and job list.
  - The database lives in the app's state directory, so jobs survive a restart.
- **Try this**, each step a test:
  1. Add a job and watch it go queued → running → done.
  2. Add a job that fails twice and watch it retry and complete.
  3. Add one that fails more often than the policy allows, watch it land in failed, then requeue it.
  4. Add a slow job behind another and cancel it while it is queued.
  5. Stop the app with a job queued, start it again, and watch the job run.
     - The test starts the application twice with the same durable-directory fulfilment, so both runs share one database.
- **Change it:** two workers; a different retry policy; the Postgres backend (one import and the connection change).
- **Also:** an API reference at `/docs`, a `Telo.OpenUrl` boot target, and the optional `site` need.

**`observability`**
- **What you'll see:** an HTTP API (one route that succeeds and one that fails), browsed through `/docs`. In the terminal, each request's structured log lines and its spans, sharing one trace id.
- **How it works:**
  - Logging and tracing sinks on the Application.
  - The built-in log trace sink is attached by default.
  - An OTLP trace sink is attached only when an OTLP endpoint variable is set. It defaults to unset, so nothing else needs to run.
- **Try this:**
  1. Call the working route and find its spans by trace id.
  2. Call the failing route and see the error recorded on its span.
- **Change it:** point the OTLP variable at a local collector and see the same trace there.

**`hello-cli`**
- Greets by a positional argument and flags, prints `--help`, and asks one question at the terminal.
- Every input has a `default:`.
- Its tests drive it as a conversation over the running instance.
- It replaces `command-line-arguments` and `console-user-input`.

### Reworked examples

- **`approval-workflow`** absorbs `durable-orders` as one durable-workflow scenario.
  - **The scenario:** an expense is approved by a rule (under a threshold) or by a person, then paid through a deliberately slow stand-in payment step.
  - **The control room** shows each run's steps, which ones came back from the record on replay, and the parked approval with its Approve button.
  - **Try this:**
    - A small expense is approved and paid.
    - A large expense waits, is approved on the page, and is paid.
    - Stop the app while a run waits, restart it, approve: it is paid.
    - Stop it during payment, restart it: exactly one payment row exists.
    - Both restart tests run the application twice over one durable-directory fulfilment.
  - **README:** "How it works" carries `durable-orders`' explanation that a step is recorded when it completes, not when it is dispatched.
- **`chat`** stays on Anthropic only.
  - It adds the hub's tools, discovered over MCP, to its own, inside the same tool set.
  - The stand-in test stays in the normal suite.
  - A new `tests/live/` test drives the real model and checks that a turn calls a hub tool and answers.
- **`exclusive-worker`** stops hand-rolling a queue, which is `job-queue`'s lesson. Its scenario is periodic work that must never overlap across copies of the app, held by a lease.
  - Its control room shows the current lease holder and a log of who did each run.
  - "Try this" starts a second copy on another port over the same database and watches only one of them work.
- **Pages for what you can't see today:**
  - `nightly-report`: generated reports and a "Run now" button.
  - `order-webhook`: buttons that send a signed order and replay it; the received-orders list shows it once.
  - `money-transfer`: balances, a transfer form, and an overdraft refused with the balances unchanged.
  - `streaming-export`: an import upload and an export download, with the rows in between. The upload control is a generic file field (`Ui.FileField`, a `Ui.Mutation` sending `multipart/form-data` when its input model declares a byte-stream property), built as its own feature first; until it ships the page lists the rows, links the download and says to import with `curl`. This is the plan's only remaining work.
- **Renames:** `sign-in` (was `notes-web`, already the OIDC sign-in and sessions scenario with its stand-in provider) and `ui-gallery` (was `ui-showcase`, headline "every screen node, in every theme and language", its eleven tests pinning "Try this").
- **New tests:** `semantic-search` and `api-integration` each gain a stand-in test, so the normal suite covers them with no key.
- **Every kept example:**
  - gets a README in the fixed shape;
  - has its deprecated kinds replaced (`Run.Value` → `Telo.Value`, `Run.Sequence` → `Telo.Sequence`);
  - keeps or gains the `Telo.OpenUrl`, `site` and `/docs` conventions the root rules already require.

### Moved content

Each removed single-feature example becomes a section of the guide or module doc listed under Surface → Removed. It is rewritten without `JS.Script`, and its reasoning is kept.

The Lambda deploy guide replaces its four links into `examples/aws/lambda/` with the manifests inline.

The durable-execution guide stops naming `durable-orders`. Its walkthrough follows the merged `approval-workflow`, which it names as the runnable version.

Every module whose docs gain a section gets a fragment wherever `telo release check` asks for one.

### The check

`pnpm run check:examples` runs in CI whenever the diff reaches `examples/`, and blocks. It fails when:

1. A directory under `examples/` holding a `telo.yaml` is not listed in the catalog exactly once, or a listed name is not such a directory.
2. An example's README lacks the one H1, or its H2s are not exactly the five in order.
3. A "Try this" item links no file under that example's `tests/`, or links one that does not exist, or the example has no test outside `tests/live/`.
4. `telo check` of the example reports a `DEPRECATED_*` diagnostic or applies a migration.

The check has unit tests over fixture directories, one per failure.

### Live suite

- `examples/test-suite-live.yaml` includes `*/tests/live/*.yaml`. Today that is `chat`'s live test.
- `examples/test-suite.yaml`'s glob already excludes the subdirectory, and its per-example excludes for `agent-console` and `chat-console` go.
- The e2e workflow's live step reads `ANTHROPIC_API_KEY` and no longer reads `OPENAI_API_KEY`. Its path filter names `examples/chat/` and the live suite.
- The hub's e2e test pins `agent-console` at a fixed commit, so it is unaffected.

### Repo rules and wiring

- **Root `CLAUDE.md`:** the example rules gain the catalog, the README shape, the `tests/live/` split and the check.
- **CI workflows:** stop checking the `templated-api` library file.
- **`.gitignore`:** drops the `pdf-chart-report` output entry.
- **Comments:** the `templated-api` test fixture and the import-upgrade script stop naming removed paths.

## Verify

- The regenerated index has exactly the ten tracks above, in order, holding the 28 examples, and no "Start here", "More examples" or "AWS Lambda" section.
- `pnpm run check:examples` passes on the tree, and its unit tests fail it on:
  - an unlisted directory;
  - a missing README section;
  - a "Try this" step with no test;
  - an example whose only test is under `tests/live/`;
  - a deprecated kind.
- Each new or reworked example's tests pass, run through the example suite narrowed to it:
  - `job-queue`'s five steps, including the restart;
  - `approval-workflow`'s four, including exactly one payment row after a stop during payment;
  - `observability`'s two;
  - `hello-cli`'s;
  - `exclusive-worker`'s two-copy test;
  - the stand-in tests of `chat`, `semantic-search` and `api-integration`.
- With no API keys set, the example suite runs no `tests/live/` test.
- With only `ANTHROPIC_API_KEY`, the e2e live step runs `chat`'s live test and passes.
- No example imports `broadcast`, and `examples/aws/` does not exist.
- No `JS.Script` remains under `examples/`.
- No docs link names a removed or renamed example directory. Checked with `pnpm run check:links` and a search for each old name.

## Order of work

Each step leaves CI green.

1. **Prune and catalog.**
   - Make the removals, moves into docs, the renames and `hello-cli`.
   - Add `examples/examples.json` and the generator change.
   - Update the suites, workflows, links and `CLAUDE.md`.
2. **Merges.**
   - `chat` with the hub tools, its live test, and the live-suite and secret switch. **The repository owner adds `ANTHROPIC_API_KEY` before this lands.**
   - `approval-workflow` with `durable-orders`.
3. **New scenarios.** `job-queue` and `observability`.
4. **Pages and READMEs.**
   - The new control rooms and pages.
   - Every remaining README brought to the fixed shape.
   - The missing stand-in tests.
   - Then `pnpm run check:examples` is turned on in CI.

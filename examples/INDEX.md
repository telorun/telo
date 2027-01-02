---
slug: /examples
---

# Examples

Runnable Telo applications, grouped into tracks. Start with the first track and
read on in order. To run an example, install [`@telorun/cli`](../cli/README.md),
and run `telo <file-url>` to execute it. Most examples carry their own tests,
linked beneath the example.

## Start

The smallest programs that run: a greeting, a command-line tool, an API, a web page and a desktop window.

### I want to run my first Telo program

Smallest possible runnable Telo application: imports the console module and
prints a single line via a flat `targets` invoke step. Useful as a "does my setup work?"
smoke test and as a starting skeleton for larger script-style manifests.
Reach for `Telo.Sequence` when a boot entry needs control flow, scopes, or
a return value.

```sh title="hello-world/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/hello-world/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fhello-world%2Ftelo.yaml) · [View `hello-world/telo.yaml` on GitHub →](./hello-world/telo.yaml) · [Read the walkthrough →](./hello-world/README.md)

**Tests** — each test is an application of its own:

- [HelloWorldExampleTest](./hello-world/tests/prints-a-greeting.yaml) — Runs `examples/hello-world` to completion and checks what it printed. The smallest example there is, and the one most likely to be read first — so what it prints is part of its contract.

### I want to write a command-line program

Labels: `Configuration`

Command-line program that greets people by name and asks you a question.
Takes a positional name, repeatable and boolean flags with short aliases
and environment fallbacks, prints its usage with --help, and prompts for
an answer at the terminal. Every input has a default, so it runs with
nothing set up.

```sh title="hello-cli/telo.yaml"
# telo <url> [--also|-a <string>]... [--greeting|-g <string>] [--[no-]shout] [<name>]
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/hello-cli/telo.yaml --also Grace --also Linus --shout Ada
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fhello-cli%2Ftelo.yaml) · [View `hello-cli/telo.yaml` on GitHub →](./hello-cli/telo.yaml) · [Read the walkthrough →](./hello-cli/README.md)

**Tests** — each test is an application of its own:

- [HelloCliAnswersTest](./hello-cli/tests/answers-the-question.yaml) — Runs `examples/hello-cli` with no input set, so every default applies, and answers its question the way a person would: wait for the prompt, type, read the reply, then close the input.
- [HelloCliUnansweredTest](./hello-cli/tests/falls-back-when-unanswered.yaml) — Presses enter at the question of `examples/hello-cli` without typing an answer, and checks that it falls back to its default.
- [HelloCliGreetsTest](./hello-cli/tests/greets-by-name-and-flags.yaml) — Starts `examples/hello-cli` with a name, a repeated flag, a greeting and the shout switch supplied by name, and checks the greeting lines it prints.

### I want to serve a small HTTP API

A minimal HTTP API: one greeting route that takes a name in the query string
and returns JSON, with generated API documentation to browse and try it from.
Shows how a request schema feeds a handler's inputs, and how the handler's
result shapes the response body, with no code written.

```sh title="hello-api/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/hello-api/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fhello-api%2Ftelo.yaml) · [View `hello-api/telo.yaml` on GitHub →](./hello-api/telo.yaml) · [Read the walkthrough →](./hello-api/README.md)

**Tests** — each test is an application of its own:

- [HelloApiExampleTest](./hello-api/tests/serves-a-greeting.yaml) — Runs `examples/hello-api` — the file a reader copies, unmodified — on a port of this test's own, and calls the route its README documents.

### I want a small web app without writing a frontend

Labels: `Transport` · `UI`

A two-page web app: `/` and `/settings`, declared as a UI with a header menu
and no hand-written frontend. It knows nothing about windows;
`examples/hello-desktop` wraps it in a desktop shell without changing it.

```sh title="hello-web/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/hello-web/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fhello-web%2Ftelo.yaml) · [View `hello-web/telo.yaml` on GitHub →](./hello-web/telo.yaml) · [Read the walkthrough →](./hello-web/README.md)

**Tests** — each test is an application of its own:

- [HelloWebExampleTest](./hello-web/tests/serves-both-pages.yaml) — Runs `examples/hello-web` unmodified on a port of this test's own and reads the UI documents of both of its pages.

### I want my web app in a desktop window with a tray icon

A two-page web app in a native desktop window that comes back at the size
and place the user left it, with a tray icon whose menu opens it, logs a
status line and quits. The web app is unchanged; the desktop shell only
supplies its port and opens the window on it. Packages into a desktop
application.

```sh title="hello-desktop/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/hello-desktop/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fhello-desktop%2Ftelo.yaml) · [View `hello-desktop/telo.yaml` on GitHub →](./hello-desktop/telo.yaml) · [Read the walkthrough →](./hello-desktop/README.md)

**Tests** — each test is an application of its own:

- [HelloDesktopTest](./hello-desktop/tests/opens-its-windows.yaml) — Runs `examples/hello-desktop` against a fixture desktop host: the one window at `/`, the tray with its menu, and Quit ending in a `Host.Quit` request.

## Build an app

Complete applications with a database, an API and screens, from a task list to a reporting console.

### I want an app to track my todos, with an API and an admin screen

Labels: `Transport` · `Storage` · `UI`

A complete app served as one unit, with no hand-written frontend: the REST
todo API (one Crud.Api over the `todos` collection) and an admin UI declared
in the same manifest (UiReact.App) — a filterable, sortable, paged listing
with create, edit and delete — on a single port. Its first page is one line
that also says how the filter bar behaves and which page each button opens; its
second is the same screen written out, with presets and a pinned filter. The
UI and the API share one collection, so renaming a property is a `telo check`
error rather than a broken page, and a column the database fills in is read
by both and written by neither.

```sh title="todo-app/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/todo-app/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Ftodo-app%2Ftelo.yaml) · [View `todo-app/telo.yaml` on GitHub →](./todo-app/telo.yaml) · [Read the walkthrough →](./todo-app/README.md)

**Tests** — each test is an application of its own:

- [TodoAppExampleTest](./todo-app/tests/serves-the-rest-api.yaml) — Runs `examples/todo-app` and walks its REST surface: create, list, replace, delete, a create the collection refuses and ones naming what a create may not set. The collection IS the request contract in this example, so the rejected create is what shows validation happening before the database is touched. It then asks the declared UI for its shell and its two pages, which is what shows the frontend is served from the same manifest — and that the first page's filter policy and the surfaces its buttons open in, and the second page's presets, pinned filter and plain presses, reach the browser as declared.

### I want to turn long links into short ones

Labels: `Transport` · `Performance` · `Reliability`

A URL shortener with a web form and a JSON API: paste a long address, get a
short link that redirects to it. Redirects are served from a cache, creation
is rate-limited per client, clicks are recorded without slowing the redirect,
and an admin route lists the links. Runs on a SQLite file with no other
infrastructure.

```sh title="url-shortener/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/url-shortener/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Furl-shortener%2Ftelo.yaml) · [View `url-shortener/telo.yaml` on GitHub →](./url-shortener/telo.yaml) · [Read the walkthrough →](./url-shortener/README.md)

**Tests** — each test is an application of its own:

- [UrlShortenerExampleTest](./url-shortener/tests/shortens-and-redirects.yaml) — Runs `examples/url-shortener` and walks the path a link takes: created through one library, resolved by another, and listed by a third, all over one server. The redirect is asserted as a 302 with its `Location` — a computed response header, which is the shape that used to be refused at boot. The short link is built from the server's local address, since nothing supplies the `site` need.

### I want a screen that turns a timesheet into a monthly report, in two languages

Labels: `UI` · `Transport`

A data-driven report console in English and Polish, with no hand-written
frontend. Sign in, pick a timesheet and upload folder from a searchable file
list, choose a period, projects and columns, and read the generated report
with warnings and per-project actions to draft an e-mail or upload. A second
page lists a sheet's projects. The backend is stub routes over fixture data.

```sh title="report-console/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/report-console/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Freport-console%2Ftelo.yaml) · [View `report-console/telo.yaml` on GitHub →](./report-console/telo.yaml) · [Read the walkthrough →](./report-console/README.md)

**Tests** — each test is an application of its own:

- [ReportConsoleRoutesTest](./report-console/tests/answers-every-route.yaml) — Runs `examples/report-console` and calls every route its screen calls, with the records the page would send: the sign-in check with and without a session, the consent stand-in granting and refusing, connecting and signing out; the Drive and the projects under the collection contract — by kind, by search, by id, a page at a time; generating a billing report, an hours report, an empty one and the refusals; drafting, uploading and reminding. Every route but the sign-in ones answers 401 without a session.
- [ReportConsoleRadixThemeTest](./report-console/tests/radix-theme.yaml) — Runs `examples/report-console` beside a copy whose only change is its theme — `Radix.theme` instead of `UiReact.defaultTheme` — and reads what each serves: the copy draws fourteen controls from the Radix set and serves no built-in mechanics for them, with the Radix stylesheets in place of the built-in look, while its pages, forms and routes are the example's own and its Polish translation applies the same, so nothing the screen sends, checks or keeps differs.
- [ReportConsoleScreenTest](./report-console/tests/serves-the-console.yaml) — Runs `examples/report-console` and reads what its screen is given: the application document in English and in Polish, the report page — the sign-in gate and its conditions, the account query, the report form with its pickers, date range, project choice, columns, toggles, groups, kept values and enablement, and the answer it draws: plural headings, warning cards, the files list with its billing-only columns and its draft and upload row actions, the failure box — and the projects page's listing with its query and row action. The routes these call are asserted by `answers-every-route.yaml`.

### I want a sales dashboard my users can filter, save and get by email

Labels: `Visualization` · `Data` · `Storage`

Give an application a sales dashboard its users filter, save and receive as a PDF by email. Charts and figures read totals declared once, pressing a bar or brushing a range filters the others, anyone can build and save a dashboard of their own in the browser, and a report is mailed on a schedule or on demand.

```sh title="sales-dashboard/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/sales-dashboard/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fsales-dashboard%2Ftelo.yaml) · [View `sales-dashboard/telo.yaml` on GitHub →](./sales-dashboard/telo.yaml) · [Read the walkthrough →](./sales-dashboard/README.md)

**Tests** — each test is an application of its own:

- [SalesDashboardOverviewTest](./sales-dashboard/tests/draws-and-filters-the-sales-overview.yaml) — Reads the panels of `examples/sales-dashboard` as its page does: this year against last year, this month, one region pressed, the campaigns drawn over the revenue chart and an order opened from the latest ones.
- [SalesDashboardScheduleTest](./sales-dashboard/tests/mails-the-report-on-a-schedule.yaml) — Runs `examples/sales-dashboard` with a schedule of every second and waits for the report to reach the stand-in mailbox with nobody asking for it.
- [SalesDashboardReportTest](./sales-dashboard/tests/mails-the-report.yaml) — Asks `examples/sales-dashboard` for its report: the stand-in mailbox receives the PDF, and the PDF holds the dashboard's panels and the latest orders its page shows.
- [SalesDashboardSaveTest](./sales-dashboard/tests/saves-a-dashboard.yaml) — Saves a dashboard through the API of `examples/sales-dashboard` as its editor does, changes the one the example saved for its users, and restarts over the same database: the change stays.

## Data and streams

Moving data safely: transactional transfers between accounts and streaming imports and exports.

### I want to move money between accounts and be sure an overdraft changes nothing

Labels: `Storage` · `Data` · `Reliability`

Move money between accounts and watch the balances. The check and both writes are one all-or-nothing database transaction, so an overdraft is refused and nothing moves. A page shows live balances and a transfer form, and the build refuses a write that escapes the transaction.

```sh title="money-transfer/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/money-transfer/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fmoney-transfer%2Ftelo.yaml) · [View `money-transfer/telo.yaml` on GitHub →](./money-transfer/telo.yaml) · [Read the walkthrough →](./money-transfer/README.md)

**Tests** — each test is an application of its own:

- [MoneyTransferMovesTest](./money-transfer/tests/moves-money.yaml) — Transfers 2,500 cents from ada to grace on `examples/money-transfer` and checks the debit and the credit both landed. Each run gets its own state directory, so the seeded ledger is never drained by earlier runs, and balances are compared as a change.
- [MoneyTransferBrokenTest](./money-transfer/tests/refuses-a-write-outside-the-transaction.yaml) — `examples/money-transfer/broken.yaml` calls a transaction-bound statement from outside its transaction. The static check refuses it before anything runs.
- [MoneyTransferOverdraftTest](./money-transfer/tests/refuses-an-overdraft.yaml) — Asks `examples/money-transfer` to move more than ada holds. The transfer is refused with a problem the page can show, and both balances are exactly what they were, which is what shows the check ran inside the transaction.
- [MoneyTransferBalancesTest](./money-transfer/tests/shows-the-balances.yaml) — Runs `examples/money-transfer` and reads the ledger the page shows: ada and grace each hold an account, and the page itself is served at the root.

### I want to import a file of rows and download them back as a stream

Labels: `Streaming` · `Data` · `Transport`

Load CSV files of accounts from a page's upload form and download the stored rows as a stream in the format you ask for, NDJSON or server-sent events. A page lists the rows and links the download; the wire format is chosen by the route, not the handler.

```sh title="streaming-export/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/streaming-export/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fstreaming-export%2Ftelo.yaml) · [View `streaming-export/telo.yaml` on GitHub →](./streaming-export/telo.yaml) · [Read the walkthrough →](./streaming-export/README.md)

**Tests** — each test is an application of its own:

- [StreamingExportExampleTest](./streaming-export/tests/exports-in-the-requested-format.yaml) — Runs `examples/streaming-export` and asks the one export route for each format it advertises. Content negotiation is the whole example: the same handler streams NDJSON or SSE depending on `Accept`, and answers 406 for a type it cannot produce rather than sending the wrong one.
- [StreamingExportImportTest](./streaming-export/tests/imports-a-csv.yaml) — Uploads two CSV files of accounts as `files` parts to `examples/streaming-export` as multipart form data, then reads the rows the page lists. Rows carry a per-run name, because the database outlives the run.
- [StreamingExportMalformedTest](./streaming-export/tests/refuses-a-malformed-upload.yaml) — Posts a body that is not multipart to the import route of `examples/streaming-export`. The route answers 400 with the problem shape a page reads, a `code` and a `detail`.

## Background work

Work that happens without a request: queues, schedules, leases and durable workflows, each with a page to watch it.

### I want to run background jobs and watch them succeed, retry, fail and recover

Labels: `Reliability` · `Data` · `UI`

Post background jobs and watch a durable queue run them: each job waits its time, fails as often as you ask, is retried with backoff, and lands as done or failed. A control room shows live counts and every job's status, attempts and last error, with Cancel for a queued job and Requeue for a failed one.

```sh title="job-queue/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/job-queue/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fjob-queue%2Ftelo.yaml) · [View `job-queue/telo.yaml` on GitHub →](./job-queue/telo.yaml) · [Read the walkthrough →](./job-queue/README.md)

**Tests** — each test is an application of its own:

- [JobQueueCancelTest](./job-queue/tests/cancels-a-queued-job.yaml) — Adds a slow job and a second job behind it to `examples/job-queue`, cancels the second while it is queued, and checks the first still finishes.
- [JobQueueRequeueTest](./job-queue/tests/requeues-a-failed-job.yaml) — Adds a job to `examples/job-queue` that fails more often than the retry policy allows, checks that it lands in failed, then requeues it.
- [JobQueueRetriesTest](./job-queue/tests/retries-a-failing-job.yaml) — Adds a job to `examples/job-queue` that fails twice and checks that it is retried and completes on its third attempt.
- [JobQueueRunsAJobTest](./job-queue/tests/runs-a-job.yaml) — Adds a job to `examples/job-queue` and watches it be picked up and finish in one attempt.
- [JobQueueRestartTest](./job-queue/tests/survives-a-restart.yaml) — Runs `examples/job-queue` twice over one durable directory. The first run is stopped with a job queued behind a slow one; the second finds both jobs in the database and runs them.

### I want a report generated on a schedule, and to read it afterwards

Labels: `Scheduling` · `Data` · `Storage`

Generate a report on a schedule and read it afterwards: roll up yesterday's orders by region, write the result to a file, and keep every generated report to look back at. A control room lists the reports and the latest rollup, and a Run now button builds one on demand.

```sh title="nightly-report/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/nightly-report/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fnightly-report%2Ftelo.yaml) · [View `nightly-report/telo.yaml` on GitHub →](./nightly-report/telo.yaml) · [Read the walkthrough →](./nightly-report/README.md)

**Tests** — each test is an application of its own:

- [NightlyReportScheduleTest](./nightly-report/tests/builds-on-a-schedule.yaml) — Runs `examples/nightly-report` with a cron that fires every second and waits for a report triggered by the schedule to appear in the list.
- [NightlyReportOnDemandTest](./nightly-report/tests/builds-the-report-on-demand.yaml) — Runs `examples/nightly-report` with a daily cron at a time the test will not reach. The report built at boot is already listed; pressing Run now adds one more, triggered manually, and the latest rollup is the seeded orders grouped by region.

### I want periodic work to run on one copy of my app at a time

Labels: `Coordination` · `Reliability` · `Scheduling`

Run periodic work that must never overlap, however many copies of the app are running. Every copy ticks on a schedule and asks for one shared lease; the holder does the run and the others skip it. A control room shows the current lease holder and a log of which copy did each run.

```sh title="exclusive-worker/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/exclusive-worker/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fexclusive-worker%2Ftelo.yaml) · [View `exclusive-worker/telo.yaml` on GitHub →](./exclusive-worker/telo.yaml) · [Read the walkthrough →](./exclusive-worker/README.md)

**Tests** — each test is an application of its own:

- [ExclusiveWorkerTakeoverTest](./exclusive-worker/tests/another-copy-takes-over.yaml) — Runs `examples/exclusive-worker` twice over one database. The first copy is stopped in the middle of a run, still holding the lease; a second copy, a different one, takes the lease over once its time-to-live has passed and does the next run.
- [ExclusiveWorkerTwoCopiesTest](./exclusive-worker/tests/only-one-copy-works.yaml) — Runs two copies of `examples/exclusive-worker` on different ports over one database, as a reader does in two terminals. While one copy works, both control rooms name it as the holder and "Run now" on the other copy is refused with that holder; afterwards no two runs in the log overlap. The copies start one at a time, in nested scopes: booting both at once has them migrate the same SQLite file in the same instant, which fails with "database is locked" and says nothing about the lease.
- [ExclusiveWorkerScheduleTest](./exclusive-worker/tests/runs-on-a-schedule.yaml) — Runs one copy of `examples/exclusive-worker` and reads its control room: the schedule takes the lease, runs the work, and the log names the copy that did it.

### I want an expense approved and paid exactly once, even if the app stops

Labels: `Reliability` · `Coordination` · `Data` · `UI`

Pay an expense exactly once, even when the app is stopped or crashes while the work waits for a manager's approval or is half way through paying. A control room lists each expense run with its steps, how many steps came back from the record after a restart, and an Approve button for any run waiting on a person.

```sh title="approval-workflow/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/approval-workflow/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fapproval-workflow%2Ftelo.yaml) · [View `approval-workflow/telo.yaml` on GitHub →](./approval-workflow/telo.yaml) · [Read the walkthrough →](./approval-workflow/README.md)

**Tests** — each test is an application of its own:

- [ApprovalLargeExpenseTest](./approval-workflow/tests/approves-a-large-expense.yaml) — Submits an expense over the threshold to `examples/approval-workflow`, checks that the control room draws an Approve action on a timer, sends the approval the way that action does while the run is parked, and checks the run is paid once.
- [ApprovalSmallExpenseTest](./approval-workflow/tests/pays-a-small-expense.yaml) — Submits an expense under the threshold to `examples/approval-workflow` and checks that the rule approves it and it is paid once.
- [ApprovalRestartWhileWaitingTest](./approval-workflow/tests/survives-a-restart-while-waiting.yaml) — Runs `examples/approval-workflow` twice over one durable directory. The first run is stopped while a large expense waits for approval; the second finds the run still waiting, takes the approval and pays the expense once.
- [ApprovalStopDuringPaymentTest](./approval-workflow/tests/survives-a-stop-during-payment.yaml) — Runs `examples/approval-workflow` twice over one durable directory. The first run is stopped while the stand-in payment is in flight; the second continues the run and ends with exactly one payment row for the expense.

### I want to scrape websites on a schedule and manage them from a page

Labels: `Data` · `Scheduling` · `UI`

Scrape websites on a schedule and keep what they list: books from a catalogue, quotes with their authors, and tables of team statistics. A manager page adds and edits sites, starts and stops runs, shows run history, failures and linked files, and a records page searches everything collected.

```sh title="collect-web-data/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/collect-web-data/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fcollect-web-data%2Ftelo.yaml) · [View `collect-web-data/telo.yaml` on GitHub →](./collect-web-data/telo.yaml) · [Read the walkthrough →](./collect-web-data/README.md)

**Tests** — each test is an application of its own:

- [CollectWebDataCollectsRecordsTest](./collect-web-data/tests/collects-records.yaml) — Starts `examples/collect-web-data` against stand-in sites and waits for the first run of each: every page type's records are stored, and the two pages robots.txt refuses are counted as refused.
- [CollectWebDataKeepsYourChangesTest](./collect-web-data/tests/keeps-your-changes.yaml) — Disables one site and activates an edit of another, then starts the application again over the same state directory: the disabled site stays off, the edited revision stays active, and no site is added a second time.
- [CollectWebDataListsLinkedFilesTest](./collect-web-data/tests/lists-linked-files.yaml) — Adds a site with no page type through the manager's API, activates it, and reads the files its run found: the PDF and the text file the report links, and nothing outside the site's scope.
- [CollectWebDataProposesASiteTest](./collect-web-data/tests/proposes-a-site.yaml) — Asks for a proposal for the site `quotes` in a sentence, answered by a stand-in for Claude's API: the proposal passes its check on the stand-in pages and is saved as a draft that keeps the site's limits and schedule. With an allowance of one proposal, the next request to propose is a 429 with `Retry-After`, however its address is spelled, while a site can still be disabled.
- [CollectWebDataReportsABrokenFieldTest](./collect-web-data/tests/reports-a-broken-field.yaml) — Changes the team name field of the site `hockey` to a number, activates the revision, and reads the run it starts: every page of teams fails extraction, the failure names the field, and the records of the run before are kept.

## Integrations

Talking to other systems: calling a remote API, receiving signed webhooks and serving tools over MCP.

### I want to call somebody else's API as a user, from a terminal

Labels: `Transport` · `Security`

Call somebody else's API as a user from a machine with no browser: the device
grant prints a short code and a URL, you approve on your phone, and the grant
is stored in SQLite so the next run signs in with nothing. No step reads a
token or sets an Authorization header; the credential sits on the HTTP client.

```sh title="api-integration/telo.yaml"
OAUTH_CLIENT_ID='your-secret-value' telo https://raw.githubusercontent.com/telorun/telo/stable/examples/api-integration/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fapi-integration%2Ftelo.yaml) · [View `api-integration/telo.yaml` on GitHub →](./api-integration/telo.yaml) · [Read the walkthrough →](./api-integration/README.md)

**Tests** — each test is an application of its own:

- [ApiIntegrationExampleTest](./api-integration/tests/signs-in-once-and-reuses-the-grant.yaml) — Runs `examples/api-integration` twice over one grants file, against a stand-in provider reached through the example's endpoint variables. The first run signs in with the device grant and calls the API; the second reads the stored grant, signs in with nothing and calls the API again. The stand-in answers only the token the grant produced, so a call that reaches it authenticated proves the credential sits on the client.

### I want to receive order webhooks and survive forged and repeated deliveries

Labels: `Transport` · `Reliability` · `UI`

Receive order webhooks that survive what providers actually do to them: forged deliveries, redelivery and work that must not block the response. Each delivery's signature is checked before its body is read, a redelivered delivery is replayed rather than processed twice, and fulfilment runs in the background after the 202.

```sh title="order-webhook/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/order-webhook/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Forder-webhook%2Ftelo.yaml) · [View `order-webhook/telo.yaml` on GitHub →](./order-webhook/telo.yaml) · [Read the walkthrough →](./order-webhook/README.md)

**Tests** — each test is an application of its own:

- [OrderWebhookExampleTest](./order-webhook/tests/accepts-a-redelivery.yaml) — Runs `examples/order-webhook` and sends signed deliveries: the first is fresh, a redelivery of it is replayed and writes nothing, and a delivery with a wrong signature is refused with 401, since the signature check is the other half of the contract. The orders list holds the delivered order once.
- [OrderWebhookFulfilmentTest](./order-webhook/tests/fulfils-in-the-background.yaml) — Runs `examples/order-webhook` with a fast sweep. A signed order is answered at once, shows as awaiting fulfilment, and is marked sent by the background schedule without any further request.
- [OrderWebhookControlRoomTest](./order-webhook/tests/sends-and-replays-from-the-page.yaml) — Runs `examples/order-webhook` and presses what the page presses. A signed order is accepted as fresh, replaying it is answered `replayed`, and the received-orders list holds it once while the sent list holds both deliveries. A forged order is refused with 401 and creates nothing.

### I want to let an assistant work my support inbox

Labels: `AI` · `Transport` · `Storage` · `UI`

Let an assistant search and close support tickets through an MCP endpoint
while a REST API serves your app and a web page serves a person, all over
the same two handlers declared once. Exposing an existing app to a model is
a mount and a tool bundle, not a second service to keep in sync.

```sh title="support-inbox-mcp/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/support-inbox-mcp/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fsupport-inbox-mcp%2Ftelo.yaml) · [View `support-inbox-mcp/telo.yaml` on GitHub →](./support-inbox-mcp/telo.yaml) · [Read the walkthrough →](./support-inbox-mcp/README.md)

**Tests** — each test is an application of its own:

- [SupportInboxExampleTest](./support-inbox-mcp/tests/serves-tickets-over-http-and-mcp.yaml) — Runs `examples/support-inbox-mcp` and reaches the same tickets through both of its front doors — the HTTP route a browser uses and the MCP tool an assistant calls, then closes a ticket through the route the page's Close button uses. Asserting both is the point of the example: the handlers know nothing about MCP, so a change that serves one door and breaks the other is exactly what this catches.

## AI

Language-model applications: a chat with tools, a support chat on another site, semantic search over documents, an agent that draws and a team of agents that builds a website.

### I want to chat with an assistant that can look things up

Labels: `AI` · `UI`

A chat over Claude in a browser, with image and PDF uploads. The assistant
looks up the weather, Wikipedia, exchange rates and the time, searches the
Telo hub for modules and resource kinds, splits a comparison between
subagents, researches a topic in the background while you keep chatting, and
saves notes after you approve each one.
Conversations, the turn journal and uploaded files live in one state
directory, and a turn keeps running when the page is closed.

```sh title="chat/telo.yaml"
ANTHROPIC_API_KEY='your-secret-value' telo https://raw.githubusercontent.com/telorun/telo/stable/examples/chat/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fchat%2Ftelo.yaml) · [View `chat/telo.yaml` on GitHub →](./chat/telo.yaml) · [Read the walkthrough →](./chat/README.md)

**Tests** — each test is an application of its own:

- [ChatExampleTest](./chat/tests/answers-a-message.yaml) — Runs `examples/chat` against a stand-in for Anthropic's API, reached through the example's `ANTHROPIC_BASE_URL`: the page is a split view holding a listing of conversations beside the chat that follows the page's address, the chat offers the uploads the model accepts with each type's tighter bound, a sent message is answered part by part over the event stream and stored as a transcript, and the conversation is listed as the collection contract asks. The stand-ins also stand for the hub's MCP endpoint, reached through the example's `HUB_MCP_URL`, and check the key the example's client sends and that the model is offered the example's own tools and the hub's, in one set. With an allowance of one message, the next message is a 429 with `Retry-After` and starts no turn, however its address is spelled, while a turn can still be stopped and a file uploaded.
- [ChatExampleResearchTest](./chat/tests/delivers-research-later.yaml) — Runs `examples/chat` against a stand-in for Anthropic's API and the Telo hub. Asked for research, the assistant starts it in the background and its turn ends; it answers a second question while the researcher's model call is still held by the stand-in; and once the test lets that call return, a turn nobody sent delivers the report.
- [ChatExampleSubagentsTest](./chat/tests/splits-a-question.yaml) — Runs `examples/chat` against a stand-in for Anthropic's API and the Telo hub. Asked to compare two subjects, the assistant hands each to a subagent, which is offered the lookup tool but neither `save_note`, `research_topic` nor `run_subagent`, and answers the person from both reports.

### I want a support chat on my website where each customer sees only their own conversations

Labels: `AI` · `UI`

A support chat over Claude on another site: a shop's product page carries a
corner button that opens the chat, the chat knows which product the page
shows, each visitor and signed-in customer reads only their own
conversations, and a conversation begun before signing in follows the
customer into their account. A stand-in shop ships beside it.

```sh title="chat-widget/telo.yaml"
ANTHROPIC_API_KEY='your-secret-value' telo https://raw.githubusercontent.com/telorun/telo/stable/examples/chat-widget/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fchat-widget%2Ftelo.yaml) · [View `chat-widget/telo.yaml` on GitHub →](./chat-widget/telo.yaml) · [Read the walkthrough →](./chat-widget/README.md)

**Tests** — each test is an application of its own:

- [ChatWidgetKeepsVisitorsApartTest](./chat-widget/tests/keeps-visitors-apart.yaml) — Runs `examples/chat-widget` against a stand-in for Anthropic's API, which is offered the product the shop's page reports. Two visitors each list only their own conversations and a caller with no token is answered 401. Once the allowance of one message is spent, the next is a 429 with `Retry-After`. A visitor who signs in as Alice claims the conversation: Alice reads it, the visitor no longer does, and claiming again moves nothing.
- [ChatWidgetOnTheShopPageTest](./chat-widget/tests/shows-the-chat-on-the-shop.yaml) — Runs `examples/chat-widget`: the shop's product page loads the chat's launcher with the product and a token function, the launcher script is served, and the chat's pages may be framed by their own origin and the shop alone.
- [ChatWidgetShopSignInTest](./chat-widget/tests/signs-in-at-the-shop.yaml) — Runs `examples/chat-widget`. Nobody signed in gets a null chat token, a customer's session gets one the chat accepts as a `Bearer`, and once the session has ended the same cookie is answered 401.

### I want to answer questions from my own documents

Labels: `AI` · `Storage`

Answer questions from your own documents: embed the documents at boot, embed
the question per request, take the nearest passages and hand them to the
model as context. A search route returns the retrieved passages and scores,
and an ask route returns the answer with its sources, so a wrong answer can
be traced to wrong retrieval. Anyone who can reach the routes can spend on
the models, so the whole app shares one hourly allowance of requests, each
question is length-limited and each answer token-limited; put authentication
in front before exposing it.

```sh title="semantic-search/telo.yaml"
OPENAI_API_KEY='sk-your-openai-key' telo https://raw.githubusercontent.com/telorun/telo/stable/examples/semantic-search/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fsemantic-search%2Ftelo.yaml) · [View `semantic-search/telo.yaml` on GitHub →](./semantic-search/telo.yaml) · [Read the walkthrough →](./semantic-search/README.md)

**Tests** — each test is an application of its own:

- [SemanticSearchExampleTest](./semantic-search/tests/answers-from-retrieved-passages.yaml) — Runs `examples/semantic-search` against a stand-in for OpenAI's API, reached through the example's `OPENAI_BASE_URL`. The stand-in embeds a text onto four topic axes by keyword and answers with the context it was given, so a search returns the passage on the question's topic first, and an answer carries that passage in its prompt and names it as a source. It also answers only the example's key. With an allowance of four requests, a question over the length limit is a 400 that still counts, and the next request is a 429 with `Retry-After` whatever it asks.

### I want an AI agent to draw what I describe

Labels: `AI` · `Transport` · `UI`

Describe a layout in words and have an AI vision agent draw it: it renders rectangles on a canvas, looks at the picture, has an independent reviewer check it against the request and redraws until it matches. A page and an HTTP route return the summary and a link to the saved image. Anyone who can open the page can spend on the model, so the whole app shares one hourly allowance of drawings, each prompt is length-limited and each model reply token-limited; put authentication in front before exposing it.

```sh title="draw-shapes-agent/telo.yaml"
OPENAI_API_KEY='sk-your-openai-key' telo https://raw.githubusercontent.com/telorun/telo/stable/examples/draw-shapes-agent/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fdraw-shapes-agent%2Ftelo.yaml) · [View `draw-shapes-agent/telo.yaml` on GitHub →](./draw-shapes-agent/telo.yaml) · [Read the walkthrough →](./draw-shapes-agent/README.md)

**Tests** — each test is an application of its own:

- [DrawShapesAgentBoundsTest](./draw-shapes-agent/tests/bounds-what-it-spends.yaml) — Runs `examples/draw-shapes-agent` with an allowance of two drawings and asks with prompts over the length limit, which are refused before the model is reached: each is a 400, and once the allowance is spent the next request is a 429 with `Retry-After`. The guard counts a request before its body is read.
- [DrawShapesAgentCheckTest](./draw-shapes-agent/tests/checks-clean.yaml) — `examples/draw-shapes-agent` passes the static check. Running it needs a model and an object store, so the page and the route it calls are held to their shapes here.
- [DrawShapesAgentExampleTest](./draw-shapes-agent/tests/draws-and-saves-a-picture.yaml) — Runs `examples/draw-shapes-agent` against a stand-in for OpenAI's API, reached through the example's `OPENAI_BASE_URL`. The stand-in plays the model's side of the loop: a request carrying tools is answered with a `draw` call, then a `validate` call, then a summary, and a request with no tools (the reviewer) with PASS. The drawing request then returns a link, the saved picture is served at it, and the page offers the prompt form.

### I want to describe a website and have a team of agents build it

Labels: `AI` · `UI`

Describe a small website in a browser chat and a team of AI agents builds
it as files you can open. A coordinator talks to you, a builder writes the
pages once you approve the plan, and a reviewer checks them. Each agent's
steps are shown inside its card while it works, and stay there afterwards.

```sh title="build-a-website/telo.yaml"
ANTHROPIC_API_KEY='your-secret-value' telo https://raw.githubusercontent.com/telorun/telo/stable/examples/build-a-website/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fbuild-a-website%2Ftelo.yaml) · [View `build-a-website/telo.yaml` on GitHub →](./build-a-website/telo.yaml) · [Read the walkthrough →](./build-a-website/README.md)

**Tests** — each test is an application of its own:

- [BuildAWebsiteBlockedTest](./build-a-website/tests/blocks-without-a-current-approval.yaml) — Runs `examples/build-a-website` against a stand-in for Anthropic's API. After one approved build, a newer plan the person rejects blocks the next build, and so does editing a message from before the approval.
- [BuildAWebsiteApprovalTest](./build-a-website/tests/builds-once-approved.yaml) — Runs `examples/build-a-website` against a stand-in for Anthropic's API. A build asked for before the approval is refused and writes nothing. Approving the plan builds in the same turn: the page is written, the builder's first message holds the person's words word for word, the reviewer lists the site and blocks it, and the builder corrects it, its steps kept with the conversation. A second page needs no new approval.
- [BuildAWebsiteBoundsTest](./build-a-website/tests/caps-what-the-page-spends.yaml) — Runs `examples/build-a-website` against a stand-in for Anthropic's API. With an allowance of one message, the next is a 429 with `Retry-After`; a message request over 16 KiB is a 413 and starts no conversation.
- [BuildAWebsiteConfinementTest](./build-a-website/tests/writes-only-inside-the-site.yaml) — Runs `examples/build-a-website` against a stand-in for Anthropic's API. The coordinator's model is offered no tool that writes, and a builder that asks to write or read outside the website's directory is refused, with nothing written there.

## Security

Who is calling: sign-in with sessions, passwords and user management, and an API guarded by tokens and keys.

### I want users to sign in and keep their own notes

Labels: `Transport` · `Storage` · `UI`

A notes app where each user signs in through an OpenID-style identity
provider and keeps private notes: sign-in with the authorization code flow,
cookie sessions that survive a restart, and an API and page that show only the
signed-in user's notes. A stand-in provider ships beside it, so nothing needs
registering to try the flow.

```sh title="sign-in/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/sign-in/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fsign-in%2Ftelo.yaml) · [View `sign-in/telo.yaml` on GitHub →](./sign-in/telo.yaml) · [Read the walkthrough →](./sign-in/README.md)

**Tests** — each test is an application of its own:

- [SignInKeepsNotesApartTest](./sign-in/tests/keeps-notes-apart.yaml) — Runs `examples/sign-in` twice over one database, one signing in `alice` and one `bob`. Alice writes, lists, edits and deletes a note; bob can neither read, edit, delete nor list it, and a caller with no session is answered 401.
- [SignInPublicSiteTest](./sign-in/tests/public-site.yaml) — Runs `examples/sign-in` with a public `site` and `provider` supplied, reached over plain http. Sign-in sends the browser to the provider's public address and returns it to the site's address with a `Secure` state cookie when the page is opened at the site's host, and to the host it used otherwise.
- [SignInTest](./sign-in/tests/signs-in.yaml) — Runs `examples/sign-in` unmodified with the stand-in identity provider it starts itself, once with the provider returning the code in the redirect's query and once as a form POST, and once reached through `localhost`. A client plays the browser: sign-in through the provider ends with the session naming the user, which the home page reads, even beside a stale state cookie a browser still holds; a returned state that is not the browser's, and a replayed return, are refused.

### I want people to sign in with a password and an administrator to manage them

Labels: `Transport` · `Storage`

People sign in with a password and an administrator manages them: sign-up and
invitations by mail, forgotten passwords, address changes, a list of users
that can be disabled or signed out, and roles that say who may do what. The
screens and their API come ready; users, sessions and roles live in SQLite.

```sh title="user-accounts/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/user-accounts/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fuser-accounts%2Ftelo.yaml) · [View `user-accounts/telo.yaml` on GitHub →](./user-accounts/telo.yaml) · [Read the walkthrough →](./user-accounts/README.md)

**Tests** — each test is an application of its own:

- [GivesRoles](./user-accounts/tests/gives-roles.yaml) — A support role manages people but not an administrator, and a role created on the screen is given and taken away.
- [InvitesPeople](./user-accounts/tests/invites-people.yaml) — Somebody invited is listed as an invitation and not as a user until they accept, and a revoked invitation's link stops working.
- [ManagesPeople](./user-accounts/tests/manages-people.yaml) — An administrator creates, finds, disables, signs out and deletes people, and cannot lock themselves out.
- [PeopleGetAccounts](./user-accounts/tests/people-get-accounts.yaml) — People sign up, set a forgotten password and change their address, each by the link mailed to the app's mailbox.
- [RefusesAPublicAddressWithoutAMailServer](./user-accounts/tests/refuses-a-public-address-without-a-mail-server.yaml) — Given a public address and no mail server, the app refuses to start rather than open its mailbox to everyone; with a mail server, the same address starts and serves.
- [RefusesAPublicAddressWithoutASetupToken](./user-accounts/tests/refuses-a-public-address-without-a-setup-token.yaml) — Given a public address and no setup token, the app refuses to start rather than let the first visitor become its administrator; with a token, the same address starts and serves.
- [SendsThroughAMailServer](./user-accounts/tests/sends-through-a-mail-server.yaml) — With a mail server given, the app keeps no mail and its mailbox stays shut.
- [SetsThePasswordPolicy](./user-accounts/tests/sets-the-password-policy.yaml) — The least length and the required kinds of character an operator sets are what the app answers to its forms and holds a new password to; left alone, it asks for 15 characters of any kind.
- [SetsUpTheFirstAdministrator](./user-accounts/tests/sets-up-the-first-administrator.yaml) — The first visitor makes the first administrator, once, and with a setup token set only whoever presents it does. The screens that are wired are served, and the navigation bar is drawn only for somebody signed in.

### I want a microservice that accepts both access tokens and API keys

Labels: `Security` · `Transport`

A small orders microservice with no login of its own. Callers present either
an access token signed by an external issuer and checked against its published
keys, or an API key the service issues and revokes itself. Reads and writes
need their own scopes, and an admin mount issues and revokes keys and revokes
a token by its id.

```sh title="api-key-microservice/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/api-key-microservice/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fapi-key-microservice%2Ftelo.yaml) · [View `api-key-microservice/telo.yaml` on GitHub →](./api-key-microservice/telo.yaml) · [Read the walkthrough →](./api-key-microservice/README.md)

**Tests** — each test is an application of its own:

- [ApiKeyMicroserviceAcceptsTest](./api-key-microservice/tests/accepts-token-and-key.yaml) — Calls `examples/api-key-microservice` with a token minted by the stand-in issuer, whose keys the service fetches from the issuer's JWKS, and with an API key the service issues itself; both reach the handler as a typed principal naming the verifier that accepted them.
- [ApiKeyMicroserviceRefusesTest](./api-key-microservice/tests/refuses-bad-credentials.yaml) — A tampered token, a token for another audience, a token whose id was revoked and a revoked API key are each refused 401 with the challenge naming the credential, while the same token and key were accepted before the revocation.
- [ApiKeyMicroserviceScopeTest](./api-key-microservice/tests/refuses-missing-scope.yaml) — A caller authenticated by a token or an API key that lacks the scope a route needs is refused 403 with an `insufficient_scope` challenge naming that scope.

## Operate

Running an application well: logs and traces, metrics and alerts, tests for a manifest, and changing a schema over time.

### I want to see what my API does for each request: its logs and its traces

Labels: `Observability` · `Transport`

See what an HTTP API does while it serves requests: every request writes structured log lines and a trace of spans that share one trace id, printed in the terminal. One route succeeds and one is declined, so you can read a healthy trace and a failed one. Point a variable at an OpenTelemetry collector to export the same traces there.

```sh title="observability/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/observability/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fobservability%2Ftelo.yaml) · [View `observability/telo.yaml` on GitHub →](./observability/telo.yaml) · [Read the walkthrough →](./observability/README.md)

**Tests** — each test is an application of its own:

- [ObservabilityRecordsAnErrorTest](./observability/tests/records-an-error-on-its-span.yaml) — Runs `examples/observability` with no collector, calls the failing route and reads the child's terminal output: the declined payment is recorded as the error on the handler's span and on the request's span, under one trace id.
- [ObservabilityTracesARequestTest](./observability/tests/traces-a-request.yaml) — Runs `examples/observability` with no collector, calls the working route and reads the child's terminal output: the log line and the spans of the request all carry one trace id.

### I want to be emailed when my application's queue backs up

Labels: `Observability` · `Storage`

An application that monitors itself. It reports the depth of a job queue as a
metric, keeps the metric in SQLite, evaluates an alert rule over it every
interval, emails a firing alert to the on-call address and serves one console
with a dashboard of its own calls, the metrics explorer, the alerts and the
rule editor.

```sh title="monitoring/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/monitoring/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fmonitoring%2Ftelo.yaml) · [View `monitoring/telo.yaml` on GitHub →](./monitoring/telo.yaml) · [Read the walkthrough →](./monitoring/README.md)

**Tests** — each test is an application of its own:

- [MonitoringExampleTest](./monitoring/tests/alert-reaches-the-mailbox.yaml) — Runs `examples/monitoring` with its metric above the rule's threshold and waits for the stand-in mailbox to receive the firing alert's email, then reads the console's alert list and rule groups, opens the rules page and reads the dashboard's figures over the same run.
- [MonitoringExampleLastHourTest](./monitoring/tests/dashboard-starts-at-the-last-hour.yaml) — Starts `examples/monitoring` over a database holding five minutes of calls: its dashboard opens on the last 60 minutes, draws a point for each of those minutes and reads 0 % failed calls.
- [MonitoringImporterTest](./monitoring/tests/mounts-the-dashboard-in-another-app.yaml) — Imports the monitoring blueprint into an application of its own, which mounts the blueprint's dashboard under a path of its own behind sign-in and declares a dashboard over the blueprint's figures.

### I want to test my manifest the way I run it

Labels: `Testing`

Test the same app you run: the pricing rule and its route live in libraries
that export their instances, so one test calls the rule with no HTTP and
another stands a server up inside the test and calls the route over the
network. Each test is its own application, so nothing leaks between them.

```sh title="testing-a-manifest/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/testing-a-manifest/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Ftesting-a-manifest%2Ftelo.yaml) · [View `testing-a-manifest/telo.yaml` on GitHub →](./testing-a-manifest/telo.yaml) · [Read the walkthrough →](./testing-a-manifest/README.md)

**Tests** — each test is an application of its own:

- [PricesACartTest](./testing-a-manifest/tests/prices-a-cart.yaml) — Unit test: invoke the pricing rule directly, with no server and no HTTP. The library exports the instance, so the test dispatches the very resource the application mounts — not a copy of it.
- [ServesTheApiTest](./testing-a-manifest/tests/serves-the-api.yaml) — Integration test: mount the exported route on a server the test itself owns, then call it over the network. The server is declared in the sequence's `with:` block, so it starts before the first step and is torn down after the last one — the port is free again the moment the test ends, and the run exits on its own instead of hanging on a listening socket.

### I want to ship a new release without writing a database migration

Labels: `Storage` · `Data`

Ship a new release of an app without writing a database migration: a
renamed column is copied across, a removed column is kept until its grace
window passes, and a new enum becomes a constraint, all applied from the
declaration. Run release 1 first, then this release against the same file.

```sh title="schema-evolution/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/schema-evolution/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fschema-evolution%2Ftelo.yaml) · [View `schema-evolution/telo.yaml` on GitHub →](./schema-evolution/telo.yaml) · [Read the walkthrough →](./schema-evolution/README.md)

**Tests** — each test is an application of its own:

- [SchemaEvolutionExampleTest](./schema-evolution/tests/upgrades-release-one-in-place.yaml) — Runs release 1, then release 2 against the same database, in that order — which is the example: a rename applied as expand-contract, a removed column kept as a tombstone, and a reclaim that only happens once the grace window has passed. Release 2 is then run a second time, because a declaration that cannot be re-applied to the database it just produced is the failure this whole design exists to prevent.

## Extend

Growing Telo itself: writing your own resource kind and splitting an application into local modules.

### I want to define my own resource kind

Labels: `Transport`

Define your own resource kinds in YAML alone and use them like built-in
ones: a webhook notifier and a Slack notifier built on it, with no
controller code, package or publish step. The app posts through both to a
receiver it starts itself, prints what arrived and exits.

```sh title="custom-kind/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/custom-kind/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fcustom-kind%2Ftelo.yaml) · [View `custom-kind/telo.yaml` on GitHub →](./custom-kind/telo.yaml) · [Read the walkthrough →](./custom-kind/README.md)

**Tests** — each test is an application of its own:

- [CustomKindExampleTest](./custom-kind/tests/delivers-to-both-receivers.yaml) — Runs `examples/custom-kind` to completion. The example defines two notification kinds in YAML alone and posts through both to a receiver it stands up itself, so what it prints is the round trip: a kind declared, instantiated and delivered.

### I want to write my own module beside my app

Labels: `Compute`

Write modules beside your app and import them by relative path: the same
proof-of-work search in TypeScript, bundled from source with nothing to
install, and in Rust, compiled on first load. Both find the same nonce and
report their time, so you can see what native code buys on CPU-bound work.

```sh title="local-modules/telo.yaml"
# telo <url> [--difficulty <integer>] [<text>]
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/local-modules/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Flocal-modules%2Ftelo.yaml) · [View `local-modules/telo.yaml` on GitHub →](./local-modules/telo.yaml) · [Read the walkthrough →](./local-modules/README.md)

**Tests** — each test is an application of its own:

- [LocalModulesExampleTest](./local-modules/tests/both-miners-agree.yaml) — Mines the same text with the TypeScript and the Rust module of `examples/local-modules` and checks that both find the same nonce and hash, against a value computed outside either. Timings vary by machine, so they are not compared.

## Gallery

Every screen component in every theme and language.

### I want to see every screen node, in every theme and language

Labels: `UI`

A gallery of every screen node a declarative UI can draw, with no
hand-written frontend: data grids, forms, filters, actions, conditions, data
readers, cards, boards, calendars, trees and document review. The same pages
are served under four themes and in fifteen languages, over a small studio's
data in SQLite behind a sign-in gate.

```sh title="ui-gallery/telo.yaml"
telo https://raw.githubusercontent.com/telorun/telo/stable/examples/ui-gallery/telo.yaml
```

[Open in Telo Studio →](https://studio.telo.run/?open=https%3A%2F%2Fraw.githubusercontent.com%2Ftelorun%2Ftelo%2Fstable%2Fexamples%2Fui-gallery%2Ftelo.yaml) · [View `ui-gallery/telo.yaml` on GitHub →](./ui-gallery/telo.yaml) · [Read the walkthrough →](./ui-gallery/README.md)

**Tests** — each test is an application of its own:

- [UiGalleryRoutesTest](./ui-gallery/tests/answers-every-route.yaml) — Runs `examples/ui-gallery` on a database of its own and calls the project, record, tag, session and brand routes its pages call, with the records the pages would send: the team record, project summaries and their people, the projects collection a page at a time, sorted, filtered and labelled by `in`, and a create, read, replace and delete round trip with the 400 validation problem for a refused record; tagging a project and its two refusals; the clock; a whole session — refused sign-ins, signing in, the guarded routes with and without it, signing out — the language switch under each mount, and the brand switch; and a reader's route, a listing, an action's route, the task desk component's counts and tasks and the guard under the `/radix`, `/brand` and `/sidebar` mounts, which have no brand switch.
- [UiGalleryBrandThemeTest](./ui-gallery/tests/brand-theme.yaml) — The theme the `/brand` mount of `examples/ui-gallery` draws with meets the renderer's contract: every part but a grid's cell styled, no reserved layout property set, every design token given a value and read, every scene drawn with Radix's controls, and every vector of those controls met.
- [UiGalleryLatePagesRoutesTest](./ui-gallery/tests/components-crud-themes.yaml) — Runs `examples/ui-gallery` on a database of its own and calls the routes its last pages added, as the page calls them: the team's handbook and mirror addresses an action navigates by; the route that sends every request back to itself, so a browser gets no answer; and pausing a project, which the session guard refuses with 401 without a session, the route with 403 and no body for a member who is no manager, and which a manager's session carries out — with a 404 for an unknown project and a 409 for one not running, worded in the caller's language and naming it.
- [UiGalleryFormsActionsTest](./ui-gallery/tests/forms-and-actions.yaml) — Runs `examples/ui-gallery` on a database of its own and calls the routes its forms and actions call, as they call them: the two forms' writes with the server's refusals landing on a field; the option sources a page at a time, narrowed by another field's value, searched, and labelling chosen values by `in`; every action's route with its success, its 400 validation problem and its other problems, the answer an action's output model refuses, and each row action's route on a table and on a list.
- [UiGalleryInlineFieldsTest](./ui-gallery/tests/inline-fields.yaml) — Runs `examples/ui-gallery` on a database of its own and reads the two pages that edit values where they are shown: the tasks table whose columns are controls, and the board whose cards carry their own. It then sends what a control sends, a one-member merge patch, and reads the task back with everything else kept.
- [UiGalleryLayoutsTest](./ui-gallery/tests/layouts.yaml) — Runs `examples/ui-gallery` on a database of its own and reads its layouts page: posts as cards with a compact list, on a board by status and on a calendar, milestones on a timeline in a lane per status, the reporting lines as a tree, and a grid whose cells each say how many of twelve columns they take, and a row of figures in cards. It then calls what those layouts call: a board move, a timeline's read of one lane's period and its move, and the tree's roots and children.
- [UiGalleryRelatedRecordsTest](./ui-gallery/tests/related-records.yaml) — Runs `examples/ui-gallery` on a database of its own and reads its related records page: posts whose author is shown by name in a table and as cards; filter bars offering every author or only those with posts; the post form's author picker; and the authors' generated screen. It then calls what those screens call: the facet request behind the present authors, the batched label lookup, and a write the foreign key refuses.
- [UiGalleryReviewScreensTest](./ui-gallery/tests/review-screens.yaml) — Runs `examples/ui-gallery` on a database of its own and reads its review pages: the inbox listing reloading on a timer with a preset relative to now, a document's page addressed by its ID with its Markdown, item controls, decision buttons and timeline, the comparison of two revisions, and a worker's page listing under a path filled from the address. It then calls what those screens call: the inbox list filtered, sorted, paged and faceted and refusing an undeclared filter, a worker's commands scoped by the route, a document, a comparison, decisions on the revision read and on a replaced one, and comments.
- [UiGallerySearchTest](./ui-gallery/tests/searches-posts.yaml) — Runs `examples/ui-gallery` on a database of its own and reads its search pages: the three bars over the posts, one drawn as a search box, one beside the table and one opening with a search already typed, with the search and placement each carries; and the requests those bars send, a search joined to a status filter, the authors present under a search, and the refusal of a search over the authors, which declare none.
- [UiGalleryScreenTest](./ui-gallery/tests/serves-the-showcase.yaml) — Runs `examples/ui-gallery` and reads what each of its four mounts serves: the application documents — pages, the navigation tree with a group and a group inside it and an icon on every entry, look, control sets, brand tokens chosen by a cookie, the derived theme's typefaces, the Polish translation, the header with its language and theme menus and the brand switch, a language chosen by a cookie and marked whichever chose it — and the page documents: every node type, values presented by their schema, a list, style rules, texts and composites on the overview with its nodes evaluated per request; every condition keyword, missing against null, query parameters and an enabled button; readers with parameters, loading and failure trees, nesting, focus reloads and a sign-in gate; tables with derived and written columns, style rules, members behind references, filters from the query and fixed ones, and forms opening on every kind of surface; filter bars covering every placement, policy value, control, presets, pins, defaults and store; forms deriving and choosing every control, over option sources, a date range, groups and kept state; and actions with answer and failure trees, navigation to a page, a file, the web and nowhere, refreshes, serial presses, refusals, no answer, and row actions on a table and a list, one reading the table's query; components of the example's own on a page and in a cell, served with their stylesheet; a generated admin screen sharing a filter state key with the Filters page; and the themes page with its tokens, typefaces and, on `/`, the links between mounts and the brand switch. `/radix`, `/brand` and `/sidebar` place the very same views, `/sidebar` drawing its navigation in an aside that folds to a rail and is a drawer on a phone, its pages at full width. The routes these call are asserted by `answers-every-route.yaml`, `tables-and-filters.yaml`, `forms-and-actions.yaml` and `components-crud-themes.yaml`.
- [UiGallerySizesTest](./ui-gallery/tests/sizes.yaml) — Runs `examples/ui-gallery` on a database of its own and reads its sizes page: every sized element written at each of the five steps comes back with that step, and the sidebar application, whose `defaults` write a page width of its own, serves the same steps.
- [UiGallerySourceSnippetsTest](./ui-gallery/tests/source-snippets.yaml) — Runs `examples/ui-gallery` and reads the page files it serves under `source/`, the files the source snippets cut their YAML from: each answers with the file's YAML, a path out of the directory serves nothing, every page file places snippets, and every snippet names a file and an anchor its file declares.
- [UiGalleryTablesTest](./ui-gallery/tests/tables-and-filters.yaml) — Runs `examples/ui-gallery` on a database of its own and calls the routes its tables and filter bars call, as they call them: the tasks collection a page at a time with its cursor, sorted both ways, narrowed by every operator a bar sends — `contains`, equality, both bounds of a range, greater and less than, and `in` repeated per value — and refusing a sort it does not declare; a create, read, replace and delete round trip with the 400 validation problem for a refused record; and the task board, whose rows nest their assignee and project, paged by its own cursor.

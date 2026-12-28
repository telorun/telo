# I want an expense approved and paid exactly once, even if the app stops

`approval-workflow` approves an expense with a rule or with a person, then pays it through a deliberately slow stand-in payment step. Stop the app while a run waits for approval, or while it is paying, start it again, and the run continues where it stopped.

## What you'll see

A control room on `/` lists each expense run with its status, the steps it has taken, and how many steps came back from the record instead of running again after a restart. A run waiting for a person shows an Approve button on its row. A second list shows the payments made. Both lists re-read the database every 5 seconds. `/new` is the form that submits an expense, and `/docs` is the API reference.

## Run it

```sh
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/approval-workflow/telo.yaml
```

Nothing else is needed. State lives in the app's durable directory (under `.telo/state` in the workspace), a SQLite database beside the run journal, so a restart keeps it. `AUTO_APPROVE_BELOW_CENTS` moves the threshold and `PAYMENT_TIME` changes how long the stand-in payment takes.

## Try this

1. Submit a small expense (under 10000 cents). The rule approves it, it is paid, and one payment appears. [Test](tests/pays-a-small-expense.yaml)
2. Submit a large expense. It waits, shows an Approve button on the page, and is paid once you approve it. [Test](tests/approves-a-large-expense.yaml)
3. Submit a large expense, stop the app while it waits, start it again, and approve. The run was still waiting, and it is paid. [Test](tests/survives-a-restart-while-waiting.yaml)
4. Submit a small expense and stop the app while it is paying, for longer than the 5 seconds a stopping app waits for background work, then start it again. The run continues and exactly one payment row exists. [Test](tests/survives-a-stop-during-payment.yaml)

The two restart tests start the application twice over the same durable directory, which is what a restart is.

## How it works

An expense posted to `/api/expenses` is listed in SQLite and starts a `Local.Workflow`. Each submission is given its own id, which is the workflow's `runId`, so two expenses of the same amount by one employee are two runs and two payments. It answers at once with a run id: the body is dispatched detached, and the HTTP response never waits for it.

The body has three steps. `received` records the expense. `approval` branches on the amount: under the threshold a step records approval by the rule, otherwise `Local.Await` parks the run on a token, `approve:<run id>`. A parked run holds no connection, timer or process. `Local.Deliver`, behind `/api/approvals`, writes the approver's name at that wait, and `Local.Resumer` picks the run up and replays it. `pay` is the slow step: it logs `paying`, waits, and inserts one payment row.

A step is recorded when it completes, not when it is dispatched. A step that finished is never entered again, and its result comes back from the journal. A step that was interrupted has no record, so it runs again. Recording on dispatch would mark the payment done the instant it was attempted, and a stop one moment later would skip it forever. Recording on completion alone does not make payment exactly-once, though: the journal is a file, outside the database's transaction, so a crash after the payment row committed but before the `pay` step was recorded runs the step again. Exactly-once comes from the idempotent effect: `payments.run` is unique and the insert is `ON CONFLICT(run) DO NOTHING`, so the repeat writes nothing. More than results are recorded. Each branch decision and each step's inputs are written too, so a replay reads the decision the first pass took instead of working it out again.

The control room reads the store of record, not the process. Each row combines the run's `expenses` row, `Local.Status` (`running`, `parked`, `completed`), `Local.Result` (`replayedSteps`, the number of steps the finishing attempt took from the record) and the `step_log` rows the steps wrote as they executed. A step answered from the record writes nothing, so after a restart its row appears once. The journal is one append-only file per run in the durable directory: open it while a run waits and the wait is the last line.

Ctrl-C does not interrupt a durable run. It stops the app waiting for the run, and a stopping app waits 5 seconds for background work before it abandons it. Only the process going away stops a run, which leaves it resumable instead of failed.

## Change it

- Kill the app with `kill -9` while it pays and start it again: the same one payment row remains.
- Raise `AUTO_APPROVE_BELOW_CENTS` so a larger expense is paid by the rule.
- Add a `retry:` to the `pay` step with `nonRetryable` codes, and make the payment step throw a declined-card error.
- Wrap the `received` step in a `Durable.Idempotent` region and see one record replace its per-step records.
- Move the journal to PostgreSQL with the `durable-journal-postgres` module and run two copies of the app, each with a resumer.

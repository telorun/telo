# durable-local

Durable execution with no engine to deploy.

A body of steps runs so that a crash and a restart continue where the work stopped: progress is recorded to a store you choose, and a poller picks up runs whose process died.

```yaml
imports:
  Journal: ../durable-journal-file
---
kind: Journal.Journal
metadata: { name: runs }
directory: ./.telo/durable
---
kind: Journal.Workflow
metadata: { name: onboard }
journal: !ref runs
runId: !cel "'onboard:' + inputs.email"
steps:
  - name: createAccount
    invoke: !ref accountTx
    retry: { attempts: 3 }
  - name: sendWelcome
    invoke: !ref sendMail
    inputs:
      to: !cel "inputs.email"
      accountId: !cel "steps.createAccount.result.id"
---
kind: Journal.Resumer
metadata: { name: resumer }
workflow: !ref onboard
```

An application imports a journal, never this module: the journal re-exports every kind below, with `Sleep`, `Await` and `Value` from `durable`, so one import writes `Journal.Workflow`, `Journal.Journal` and `Journal.Sleep`. A journal module marks its `durable-local` import `reexport: true` to do the same. Below, kinds are written under this module's own alias, `Local`.

## What is here

| Kind | |
| --- | --- |
| `Local.Workflow` | Holds the body, records the run, replays what already happened. |
| `Local.Journal` | Where runs and their progress are stored (an abstract — a store implements it). |
| `Local.Resumer` | Polls for runs that stopped mid-flight, or whose wait is over, and continues them. |
| `Local.Deliver` | Wakes work waiting on a token, handing it the value it was waiting for. |
| `Local.Status` | What a run is doing right now, and what it is waiting on. |
| `Local.Result` | What a run produced, optionally waiting for it. |
| `Local.Cancel` | Calls a run off. |
| `Local.Schedule` | Records work to start at a later time. |
| `Local.Resume` | Forces held work to continue against the code deployed now. |

## What is recorded, and why it is more than the results

The obvious answer — "record what each step returned" — is **not enough**, and the gap is silent.

A step's inputs, a branch's predicate and a loop's condition are read from a scope that also carries live readings: a resource's observed state is republished on every dispatch by design. Re-deriving any of them in a fresh process can produce a different answer. The sharpest case has no error at all: a loop whose collection comes from a resource read returns a different order after a restart, index N now names a different element, and the recorded result for that position is handed to work it never described. Wrong results, no failure — the precise thing durability exists to prevent.

So **every decision is recorded too**: resolved inputs, each predicate and `when:` guard, each loop condition, each switch key, each pure `value:` step, and the collection a composer iterates. A resume feeds them back rather than recomputing them, which makes a replay a function of the record alone.

And it feeds them back **as the values they were**, CEL type included — a timestamp as a timestamp, an `int` as an int64, bytes as bytes — so an expression that worked on the first pass computes the same thing on a resume rather than failing for want of an overload, or quietly computing something else. The same holds for the inputs a scheduled run starts with and for the result `Local.Result` hands back. A value outside the CEL value domain is refused when it is recorded, naming where it was recorded.

Recording the value rather than a checksum is deliberate. Checksum-and-detect is cheaper and equally good at *noticing*, and it is the wrong tool: observed state is defined as a live reading, so a run would fail on every resume where the world had moved — which it usually has. That is fragility with good error messages. Recording the value removes the failure instead of reporting it.

## Run identity

`runId:` is CEL over the call's inputs. Submitting the same id again **attaches** to the existing run rather than starting a second one, which is how an idempotent start is expressed — a completed run answers with what it produced. `onConflict: reject` fails instead. Omit `runId` and one is minted.

The run is recorded **before** anything executes. That ordering is what makes recovery possible at all: a process that dies between the two leaves a run with no progress, which the resumer finds and replays.

It is recorded already claimed by the process that started it, so a resumer polling at that moment does not take a run that is just starting. The claim lapses if that process dies, and the resumer takes the run then. A start that finds the run claimed by another worker attaches to it without executing it, and logs a warning naming the run.

## The resumer is recovery, not scheduling

A start does its own first execution in the process that received it, so the resumer does not balance work across machines — it picks up runs whose process died. Routing every start through its poll interval would put seconds of latency on a request-triggered run for no gain in recovery.

It claims each run before continuing it, so several pollers against one store do not both take the same one. Resuming calls the workflow's own execution path: continuing an interrupted run and starting a fresh one are the **same** operation, because replay is what a resume is.

## A long run compacts

A polling `while` or a long iteration would otherwise grow its record without limit, and every resume would replay all of it from the first step. Once a run's body holds `compactAfter` records — `1000` when omitted, a positive integer on `Local.Workflow` — the next step boundary writes one **baseline** in their place: where the run stands (the step it just completed, with the branch and loop turn around it) and the `steps` map in scope there. A resume starts at the baseline instead of at the top, so a 50-turn loop interrupted at turn 37 continues at 37, its earlier turns neither re-run nor replayed.

```yaml
kind: Local.Workflow
compactAfter: 200
```

- **Taken only at a step boundary of the workflow's own body** — its steps and its `if` / `switch` / `try` branches and `while` turns, at any depth. A run inside a body a step dispatches, a composer's body (`Run.Iteration`, `Run.Loop`, `Run.Projection`), a concurrent region, a `catch:` / `finally:` branch or a `Durable.Idempotent` region takes none until it is back at such a boundary; a long loop meant to stay bounded belongs in the workflow's own steps.
- **Never while a resume is still replaying**: a baseline waits until the resume has passed every record it read, so nothing a replay still needs is removed.
- **Crash-safe**: the baseline and the removal of the records it replaces are one atomic write, so a crash leaves the old records or the baseline, never both and never neither. The workflow's own `inputs` record is kept beside it.
- A resumed run whose body no longer has the step or branch its baseline names is refused with `ERR_JOURNAL_ENTRY_MISMATCH`, as a replay reaching a different target is.

See [What is recorded](./docs/what-is-recorded.md#a-baseline-instead-of-the-whole-history) for the format and the journal operation behind it.

## Finished runs are purged

A completed, failed or cancelled run stays in the journal for `retainFinished` after it finishes — `30d` when omitted, a duration on `Local.Workflow`. The resumer's sweep then deletes the run's record and every one of its entries in one operation, and `Local.Status` and `Local.Result` read it as `unknown`, as they do an id that never existed.

```yaml
kind: Local.Workflow
retainFinished: 7d
```

- **A run that has not finished is never purged**, however old: running, parked and scheduled runs are left alone.
- **Each run is held to its own workflow's window.** A run records the name of the workflow that admitted it, and a resumer purges only the runs recorded under its workflow's name; with no resumer for a workflow, its finished runs are kept. Give workflows sharing a journal distinct names.
- **A run recorded before retention existed is left alone**: it has no recorded workflow or finish time, so no window is guessed for it.
- The window is read when the sweep runs, so changing `retainFinished` applies to runs already finished. A purge is logged as `Purged a finished run`.

Journal implementations provide two operations for this, `finishedRuns` and `deleteFinishedRun` (compaction likewise needs `replaceWithBaseline`; a journal without these operations still runs workflows, it just never compacts or purges); see [What is recorded](./docs/what-is-recorded.md#finished-runs-and-the-journal-operations-that-retire-them).

## A start does not wait, and reading the outcome is a separate ask

`Local.Workflow` returns as soon as the run is recorded:

```json
{ "runId": "onboard:ada@example.com", "started": true, "status": "running" }
```

That is not an omission — it is what waiting makes necessary. A body that parks for an approval does not return for days, so a start that waited for the outcome could not answer at all. An HTTP route that triggers a run therefore responds immediately while the body keeps going, and the process stays alive until the run finishes **or parks** (a parked run holds nothing, which is the whole point of parking).

A caller that genuinely wants the outcome asks for it:

```yaml
kind: Local.Result
metadata: { name: outcome }
journal: !ref runs
wait: 30s          # a duration; omit to answer immediately with whatever state it is in
```

Putting the choice here rather than on the start is what keeps both usable: the work never has to block anyone, and a caller that can afford to wait says so.

```json
{ "run": "onboard:ada@example.com", "status": "completed", "result": { … },
  "collapsedRegions": 0, "collapseReasons": [], "replayed": true, "replayedSteps": 3 }
```

`replayed` says whether the attempt that finished this work continued an interrupted one rather than running it from the top, and `replayedSteps` how many steps it was handed from the record instead of executing. It is reported **here** and not by the start, because the process that started a run is routinely gone by the time it finishes — the record is the only place the fact can live. Both are **absent, not false**, for work settled by a runtime too old to have recorded them; reading absence as `false` would assert something nothing knows.

`collapsedRegions` is the one to watch. A region wrapped in `Durable.Idempotent` — or a transaction whose records land outside its own atomicity — is recorded as one entry and **re-runs whole** on a resume. That is at-least-once, and whether you got it can depend on runtime facts the manifest cannot show, so the run says which way it resolved rather than leaving it to be inferred. `collapseReasons` carries the author's own sentence for each.

Each region also emits one `durable.zone.mode` record at the moment it resolves — the run, the providing kind, the attribute, and `mode: collapsed` or `mode: perStep`. Both outcomes, at the same level: `perStep` is the exactly-once regime and is reached by a runtime attestation, so the affirmative answer is worth as much as the negative, and collapse is the correct resolution under a journal on separate storage, so raising its level would warn on every development run. One field to filter a dashboard on.

The way to get `perStep` for a transactional region is a journal that writes into the same transaction — [`durable-journal-postgres`](https://hub.telo.run/module/oci/ghcr.io/telorun/durable-journal-postgres/) on the connection your writes use.

## Waking work that is waiting

A body waits with [`Durable.Sleep` or `Durable.Await`](https://hub.telo.run/module/oci/ghcr.io/telorun/durable/); this module supplies the other half.

```yaml
kind: Local.Deliver
metadata: { name: approve }
journal: !ref runs
# Naming the await checks `payload:` against the shape it declared — statically
# for a literal, and at runtime for what is actually sent. A delivery addressed
# from outside the manifest names nothing and is unchecked.
await: !ref approval
token: !cel "inputs.token"
payload:
  approvedBy: !cel "inputs.by"
```

**It takes the journal, not the workflow**, and that is what makes a delivery a *separate application's* operation: a webhook receiver has the store and nothing else, and requiring the workflow would make it depend on the body it is waking and on everything that body reaches.

**It does not continue the run.** The payload is written at the wait's own position — which makes it that step's result, with no second record to reconcile — and the resumer picks the run up on its next pass. That is what lets a delivery arrive in a process that will never execute the body.

A token that matches nothing answers `{ "delivered": false }` rather than failing. An approval clicked twice is an ordinary outcome of a public endpoint, not something to page on.

## Scheduling, and forcing work forward

`Local.Schedule` records work to start later — and unlike a cron firing, a scheduled run missed while the process is down is still found due on restart. It stores the values the work should start with, since there is no caller at the moment it begins. Its `after` is a duration, and a computed one must be a duration (`!cel "duration(inputs.delay)"`), not text. `Local.Resumer.interval` and `Local.Result`'s `wait` and `poll` are durations too.

`Local.Resume` exists for one situation: work held because the code changed underneath it. It clears the hold and **records the override** as a journal entry, because work continued against different code may diverge, and a divergent run has to be identifiable afterwards rather than indistinguishable from a clean one. Parking is a hold, not a grave.

## A send in a body can run twice

A workflow's body is `replayed` and `repeated`: a completed step is returned from its record, but the step in flight at a crash runs again, which may be after its effect happened. `telo check` refuses a send that is not safe to repeat there (a mail, a text message, an unkeyed POST, an id-less enqueue). Fix it with the provider's key (`Http.Request`'s `idempotencyKey`), or place it in `Idempotency.Once` keyed on a stable input with a `while:` loop around `Durable.Sleep` that waits out `state: in-flight` and asks again: a crash mid-send that the resumer recovers within the claim's time finds its own dead claim held, and a throw there would fail the run. A guard clears only a repeat after the guarded send completed, and a `retry:` over a guarded send repeats it only after a failure that proves nothing was sent (`ERR_MAIL_NOT_SENT`, `ERR_SMS_NOT_SENT`), and replays it once the guard completed.

## Limits, stated plainly

- **Finished runs are only purged by a running resumer** of their workflow.
- **A resumer holds the process open** for as long as it polls, which is right for an app whose job is recovery and wrong for a one-shot script. Work is also continued by submitting the same run id again, which attaches, takes the lapsed claim and replays — the identical path.
- **A detached dispatch inside a body is rejected** by `telo check`. Progress is recorded when a step *completes*, so detaching would record work as done while it was still running — a resume would skip it and a crash would lose it.
- **A live value cannot be recorded.** A stream is produced by consuming it, so there is nothing to write down; collect what you need into a plain value inside the step.

## Further reading

- [What is recorded, and why it is more than the results](./docs/what-is-recorded.md) — the closure property, and the silent failure it closes.
- [Why it is shaped this way](./docs/design.md) — the workflow carrying its steps, the journal living here, and the run record holding a run's observations.
- [Durable execution](https://telo.run/learn/durable-execution) — the normative contract, including what a backend must guarantee.
- [durable](https://hub.telo.run/module/oci/ghcr.io/telorun/durable/) — `Durable.Idempotent` and the marker every backend extends.
- [durable-journal-file](https://hub.telo.run/module/oci/ghcr.io/telorun/durable-journal-file/) — a store on disk, for one machine.
- [durable-journal-postgres](https://hub.telo.run/module/oci/ghcr.io/telorun/durable-journal-postgres/) — a store in PostgreSQL, for several: real claiming, prompt waking, and records that can commit with the writes they describe.

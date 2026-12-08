# durable-journal-postgres

Stores durable runs in two tables on a PostgreSQL database — one row per run, one row per completed step.

```yaml
kind: Journal.Journal
metadata: { name: runs }
connection: !ref db
```

Point a `Journal.Workflow` at it and its runs survive the process *and* the machine.

One import covers a durable application: this module re-exports `durable-local`'s workflow kinds (`Workflow`, `Deliver`, `Status`, `Result`, `Cancel`, `Resumer`, `Schedule`, `Resume`) and `durable`'s `Sleep`, `Await` and `Value`, so `Journal.Workflow`, `Journal.Journal` and `Journal.Sleep` are all written under the alias the journal is imported as. `Durable.Idempotent` is not re-exported — an application using it imports `durable`.

## Why a second journal, rather than options on the first

[`durable-journal-file`](https://hub.telo.run/module/oci/ghcr.io/telorun/durable-journal-file/) can record and read back. What it cannot do is settle a race between two processes reaching for the same run, and it says so rather than faking it with a lock file. Both of the operations that decide whether a journal works are native here:

- **Claiming** is one conditional `UPDATE`, so two pollers never both take a run whatever the interleaving.
- **Waking** is `LISTEN`/`NOTIFY`, so a delivery reaches a poller in milliseconds instead of at its next interval.

## Exactly-once

This is the part no journal on separate storage can offer. When a durable body's writes run inside an [`Sql.Transaction`](https://hub.telo.run/module/oci/ghcr.io/telorun/sql/) opened on **this same connection**, the journal's own `INSERT` lands inside that transaction — so a rollback discards the record along with the effect it described. The step engine reads that attestation and journals the region **step by step** instead of collapsing it to one entry that re-runs whole.

Point the journal at a different database and the attestation is false, the collapse returns, and the region is at-least-once again. That is correct, and it is why the resolution is reported rather than assumed:

```
INFO durable.zone.mode  durable.run=… durable.zone=SQL.Transaction
     durable.zone.attribute=atomic durable.zone.mode=perStep durable.zone.attestation=writesInside
```

`mode=collapsed` rides the same record. A run's own `collapsedRegions` count and `collapseReasons` say the same thing per run, without a log pipeline.

## What it stores

Two tables, named from `table:` (default `telo_durable`):

| Table | One row per | Key |
| --- | --- | --- |
| `<prefix>_runs` | run | `run` |
| `<prefix>_entries` | completed step or decision | `(run, path)` |

The entry key is the primary key, so **first writer wins** is `ON CONFLICT DO NOTHING` exactly — a duplicate append is refused by the database and the stored row is returned instead. Use what came back rather than what you computed; that is what makes two processes racing on one step converge.

Write order is a separate column, because entries are keyed by path and still have to read back in the order they were written.

A recorded value arrives already written down, under the codec version beside it in `codec_version`, and this store keeps the two together and looks inside neither. That is the whole of its obligation: what [`durable-local`](https://hub.telo.run/module/oci/ghcr.io/telorun/durable-local/) wrote is what it reads back, so a timestamp replays as a timestamp and a 64-bit integer keeps its last digit. A row with `codec_version` NULL predates that codec and is read as the plain JSON this store has always written, `{"$bigint": …}` included — so a run parked then still resumes. A `NULL` value is a step that produced nothing, which is not the same as one that produced `null`. A run's own `inputs` and `result` are kept the same way, beside `inputs_codec_version` and `result_codec_version` — one version per value, because a run admitted by one runtime may be settled by another. On boot the entries table gains `codec_version` and the runs table `inputs_codec_version` and `result_codec_version` where they are missing.

**Stop every older worker before an upgraded one writes.** A worker released before these columns existed never reads them: it reads a typed frame as the plain JSON text it is and replays a step's value as that text, with no error. Only a worker that reads the version can refuse what it does not understand, so a rolling upgrade across that boundary over one database is not safe.

Creation tolerates a race. `CREATE TABLE IF NOT EXISTS` is **not** concurrency-safe — Postgres checks and then creates, so two instances booting together both pass the check and the loser fails on the catalogue's own unique index (`duplicate key value violates unique constraint "pg_type_typname_nsp_index"`, which reads like corruption and is nothing of the kind). A duplicate-object error *is* the object existing, which is what the statement asked for, so those SQLSTATEs are read as success. Everything else — a missing grant, an unreachable server — still fails the boot.

## Retiring finished runs

The runs table also holds `workflow` and `finished_at` (added on boot where missing, nullable, so a run written before them is simply never purged). `finished_at` is stamped when a run is settled. `finishedRuns` reads one workflow's terminal runs by an index over `(workflow, finished_at)`, and `deleteFinishedRun` removes a run and its entries in **one statement** — a data-modifying CTE deleting the entries of exactly the row the first delete removed, conditional on the run still being terminal and old enough — so a crash leaves either both or neither.

## Compacting a long run

`replaceWithBaseline` deletes the replaced entry rows and inserts the run's baseline row (`entry_kind = 'baseline'`) in **one transaction of its own** — not the caller's, since a baseline records the run rather than any step's work — so a crash leaves the old rows or the baseline, never both and never neither.

## Two journals on one database need different prefixes

Each journal treats every run in its own tables as its own, so a shared prefix would make each recover the other's work. Give each its own `table:`.

## Creating the tables

Created on start-up when absent. Turn that off where your own migrations own them, or where the runtime user holds no DDL grant — an unconditional `CREATE` fails the boot outright there:

```yaml
kind: Journal.Journal
metadata: { name: runs }
connection: !ref db
table: onboarding
createTable: false
```

## Waking

Wakes go over a `NOTIFY` channel named from the table prefix (`<prefix>_wake`), overridable with `notifyChannel:`. A [`DurableLocal.Resumer`](https://hub.telo.run/module/oci/ghcr.io/telorun/durable-local/) subscribes automatically.

A wake only makes recovery **prompt**; the poller's interval is what makes it **certain**. A missed notification — a dropped connection, a process that was not listening yet — is invisible by nature, so nothing here treats it as the guarantee, and a connection that cannot `LISTEN` simply waits for the next pass.

## Testing it

The tests for this module need a container engine — each starts its own PostgreSQL through `Container.Instance` over `Docker.Engine` — so they live under `tests/integration/` and run separately:

```sh
pnpm run test:integration
```

The engine is reached at `TELO_HOST_CONTAINER_ENGINE_URL` (default `unix:///var/run/docker.sock`), with `TELO_HOST_CONTAINER_ENGINE_TOKEN` when it asks for one; nothing else has to be running.

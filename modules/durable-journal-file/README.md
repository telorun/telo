# durable-journal-file

Stores durable runs as append-only files in a directory — one file per run.

```yaml
variables:
  journalDir:
    env: JOURNAL_DIR
    type: string
    x-telo-type: { name: Telo.HostPath, entry: directory }
    default: .telo/durable     # resolved against the working directory
---
kind: Journal.Journal
metadata: { name: runs }
directory: !cel "variables.journalDir"
```

`directory` is a `Telo.HostPath` declaring `entry: directory`: an absolute path,
so a relative literal is refused (`HOST_PATH_RELATIVE`) — read it from a
host-path variable, as above — and a file there is refused
(`HOST_PATH_ENTRY_MISMATCH`, or `ERR_HOST_PATH_ENTRY_MISMATCH` when the journal is
created).

Point a `Journal.Workflow` at it and its runs survive the process.

One import covers a durable application: this module re-exports `durable-local`'s workflow kinds (`Workflow`, `Deliver`, `Status`, `Result`, `Cancel`, `Resumer`, `Schedule`, `Resume`) and `durable`'s `Sleep`, `Await` and `Value`, so `Journal.Workflow`, `Journal.Journal` and `Journal.Sleep` are all written under the alias the journal is imported as. `Durable.Idempotent` is not re-exported — an application using it imports `durable`.

## Why a file store and not a memory one

A journal that dies with the process has **no durability to demonstrate**, and shipping one invites developing against a thing that lacks the single property being built. This is genuinely durable, so the development path and the production path differ in scale rather than in guarantee.

## How it stores

One newline-delimited JSON file per run, appended and flushed as each record is written. That is not a formatting preference: the whole job is that everything already finished survives an abrupt exit, and an append of one line followed by a flush is the smallest operation with that property. A format that rewrote the file would put every earlier record at risk on every write.

A run's file is read back with **first writer wins** per step: a record already present is the one that counts, so two writers converge rather than each continuing with its own value.

A recorded value arrives already written down, under the codec version beside it, and this store keeps the two together and looks inside neither. That is the whole of its obligation: what [`durable-local`](https://hub.telo.run/module/oci/ghcr.io/telorun/durable-local/) wrote is what it reads back, so a timestamp replays as a timestamp and a 64-bit integer keeps its last digit. A line from a file written before that codec existed carries no version and is read as the plain JSON it is, so a run parked then still resumes. A run line's `inputs` and `result` are kept the same way, beside `inputsCodecVersion` and `resultCodecVersion`.

## A record torn mid-write

An abrupt exit during an append leaves a partial final line. Both halves of the store have to agree about what that means, and they do:

- **Reading**, a final line with no terminating newline is discarded. The record never finished being written, so the work it described never finished either, and re-executing it is right.
- **Writing**, that partial line is removed before anything is appended after it.

The second half is not optional. Appending onto a partial line *fuses* the two records into one unparseable line — and the damage is far worse than the tear was. A torn line is the last line, which the reader drops; a fused one sits in the middle, where dropping it would mean skipping a record that may describe work that did happen. So the reader refuses, and a journal that was perfectly resumable a moment earlier is not.

A bad record anywhere *else* stays a hard failure, for the same reason: replaying past it would silently skip work.

## Retiring finished runs

`finishedRuns` lists a workflow's terminal runs finished before a cutoff, and `deleteFinishedRun` removes a finished run by deleting its file — record and entries are lines of that one file, so the delete is all-or-nothing. `finishedRuns` reads every run file on each sweep, so a large retained set costs a full scan per sweep — fine for this store's one-machine scope. Both are directory scans / reads like the other queries here, and the usual rule about two processes working one run applies: the claim, not the file system, keeps them apart. The finish time and workflow name are fields of the run line.

## Compacting a long run

`replaceWithBaseline` writes a run's baseline in place of the records it replaces by rewriting the file whole: the current run line, every record it keeps, then the baseline, staged in `<run>.ndjson.compacting`, flushed, renamed over the run's file, and the directory flushed. A crash before the rename leaves the old file as it was; the staging file is never read — no listing picks up a name that does not end in `.ndjson` — and the next compaction overwrites it, and a purge removes it with the run. That rename is the only rewrite this store makes. Windows refuses to rename over a file another handle has open, such as a status read or an append's flush. There the rename is retried with backoff for up to 10 seconds, and a refusal that outlasts that bound fails the compaction with the error Windows reported.

## What it does not do

- **Cross-process claiming.** The claim here is advisory and single-machine. A store whose claiming is real answers that with a database's own primitives rather than with a lock file this module would have to invent.
- **Sharing a transaction with your writes.** It always reports that its records land outside any transaction's atomicity, so a transactional region is recorded as one entry and re-runs whole on a resume. That is correct for a directory of files, and it is what a run's `collapsedRegions` count makes visible.

[durable-journal-postgres](https://hub.telo.run/module/oci/ghcr.io/telorun/durable-journal-postgres/) is that store: use it when several machines record to one place, or when you want a region's records to commit and roll back with the writes they describe.

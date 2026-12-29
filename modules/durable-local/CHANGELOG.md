# Changelog

## 0.11.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.11.0 - 2026-12-26
### Added
* Breaking: `Workflow.steps` counts as repeatable, so a mail send, an unkeyed POST or an id-less enqueue in a workflow step is refused unless it carries a key or sits in `Idempotency.Once`.
### Fixed
* Under `telo run --watch` an edit to a workflow this module reads through its `workflow` field rebuilds what holds it.

## 0.10.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.9.0 - 2026-12-20
### Added
* Requires the telo release whose kernel-clock waits keep an application running; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME instead of ending mid-wait.
### Fixed
* Waits run on the application clock, and a failed claim renewal or a run another worker holds is logged as a warning.
  - Waits, timeouts and retries run on the application clock (ctx.clock), so a host stepping its time drives them, and housekeeping timers never keep a finished app alive.
  - A failed claim renewal of a running workflow is now logged as a warning naming the run, instead of being ignored.
  - A run another worker already holds is logged as a warning instead of being skipped silently.

## 0.8.0 - 2026-12-13
### Added
* The module re-exports `durable`'s `Sleep`, `Await` and `Value`; applications import a journal, which re-exports this module's kinds with them.

## 0.7.4 - 2026-11-29
### Fixed
* Reads the current instant from the kernel clock, so its expiries, leeways, wake times and stored timestamps follow TELO_HOST_CLOCK_START like the rest of the application.

## 0.7.0 - 2026-11-11
### Added
* DurableLocal.Workflow gains compactAfter (default 1000) — a long run replaces the entries it holds with one baseline at a step boundary of the workflow's own steps and a resume starts there — and retainFinished (default 30d), after which the resumer deletes a finished run. Both need a journal implementing the new operations (replaceWithBaseline, finishedRuns, deleteFinishedRun); one without them runs uncompacted and unpurged. Needs telo >=unreleased.
### Fixed
* The restriction's lower bound named telo 0.130.0, which was never published; it now names 0.131.0, the first published release at or above it.

## 0.6.3 - 2026-11-09
### Fixed
* The restriction's lower bound named telo 0.130.0, which was never published; it now names 0.131.0, the first published release at or above it.

## 0.6.2 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.6.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.6.0 - 2026-11-06
### Added
* `Local.Resumer.interval`, `Local.Result`'s `wait` and `poll`, and `Local.Schedule.after` are durations (`5s` and `100ms` when `interval` and `poll` are omitted): `30d`, `1w`, `1h30m` and `250ms` are read, an integer is milliseconds, and a malformed literal is refused by `telo check`. A computed value must now be a duration (`!cel "duration(inputs.delay)"`), not a string, and a negative `after` is refused when the schedule runs, so a manifest passing a computed string must change. Text with a space before the unit (`5 m`) or around the value is now refused. Requires telo >=0.130.0.

## 0.5.3 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.5.2 - 2026-11-01
### Fixed
* DurableLocal.Deliver reads the shape of the wait it names from that wait's declaration, so the payload is still checked now that a 'use: schema' reference is never replaced by an instance.

## 0.5.1 - 2026-10-11
### Fixed
* A run is recorded already claimed by the process that starts it. Before, a resumer polling while a run was being started could take it first and execute it without its inputs, which left the run stuck as running and refused every later delivery to it.

## 0.5.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.4.3 - 2026-10-05
### Fixed
* A recorded value is written under codec version 2, whose timestamp payload is RFC 3339 with a trimmed nanosecond fraction. An entry written under version 1 is still read, under that version's own three-digit grammar, so a run parked before the change resumes rather than being refused.

## 0.4.2 - 2026-10-04
### Fixed
* A recorded value is written under codec version 2, whose timestamp payload is RFC 3339 with a trimmed nanosecond fraction. An entry written under version 1 is still read, under that version's own three-digit grammar, so a run parked before the change resumes rather than being refused.

## 0.4.1 - 2026-09-17
### Fixed
* A recorded value now replays with its CEL type: a timestamp came back as text, an int64 as a double, bytes as an object keyed by index and a map with int keys as one keyed by text, so an expression that worked on the first pass failed or computed something else on a resume. Every entry is written as a typed frame under codec version 1; an entry with no version is read the way its store read one before, so a run parked earlier still resumes, and an entry in a version this runtime does not know is refused with ERR_DURABLE_ENTRY_UNDECODABLE, and a value that does not decode with ERR_DURABLE_JOURNAL_CORRUPT naming the run and the entry; a resumer reports such a run once and skips it rather than claiming and failing it on every sweep. A step that produced nothing is journaled as an entry with no value and replays as nothing, a delivered payload crosses the same codec, and a value outside the CEL value domain - a class instance with a toJSON among them - is refused with ERR_DURABLE_UNJOURNALABLE_VALUE naming the step and the field inside its result; an object member holding no value is left out, as plain JSON left it out. A run record's inputs and result cross the same codec, each beside its own version, so a scheduled run starts from a timestamp rather than its text and Local.Result hands back an int64 rather than a double one digit short; a run whose result holds a value outside that domain settles failed. The Postgres journal gains nullable codec_version on its entries table and inputs_codec_version / result_codec_version on its runs table, added to an existing deployment on boot. Stop every older worker before an upgraded one writes to a shared journal: a runtime released before the codec version reads a typed frame as plain JSON text and replays it as that text, with no error.

## 0.4.0 - 2026-09-07
### Added
* `DurableLocal.Result` reports `replayed` and `replayedSteps` — whether the attempt that finished the work continued an interrupted one, and how many steps it was handed from the record rather than executing. Recorded on the run because that is the only place the fact can live: a start returns before the first step has run, so the process that made the call is routinely gone by the time the run ends. Both are absent, never false, for work settled before this shipped. Its result envelope is closed to match `Status`'s, and declares `result` rather than leaving it to an open object, so a typo below it is an error on its own line instead of a blank at runtime. The Postgres journal adds the column to a table that already exists: it reads `information_schema` first and issues the `ALTER` only for a column genuinely absent, so a boot against an up-to-date table takes no exclusive lock on the runs table, and tolerates another instance adding it at the same moment — the SQLSTATE an ALTER loses that race with is not one a CREATE produces.
### Fixed
* Starting a run now declares what it answers with. `Durable.Run` states the floor every engine keeps — the run's id and where it stood — and `DurableLocal.Workflow` narrows it to `{ runId, status }` plus `started` / `attached` / `result`. Undeclared, that contract typed as an open object, so a manifest could read a field the start has never returned and hear about it only at runtime; reading one is now a `telo check` error naming the fields there are. A start is an acknowledgement, not an outcome: the body is dispatched detached and answers before its first step has run.

## 0.3.0 - 2026-08-23
### Added
* Controllers return their effects from `init()` / `run()` instead of implementing `teardown()`: each allocation is written beside the inverse that undoes it, and the runtime unwinds them last-in-first-out. A failure part-way through startup now recovers what it already allocated — a bound port releases the kernel hold and unregisters the routes, a connection that fails its health check destroys its pool — and the retry starts from a freshly constructed resource. Declares `requires: telo: '>=0.82.0'`, since an older runtime discards what a controller returns and would allocate nothing.

## 0.2.0 - 2026-08-20
### Added
* Every atomic or idempotent region now reports how it resolved, as one durable.zone.mode record carrying the run, the providing kind, the attribute and mode: collapsed or perStep — both outcomes at the same level, since perStep is the exactly-once regime and is reached by a runtime attestation the manifest cannot show. And the resumer subscribes to a journal that can push, so a delivery wakes a poller immediately instead of at its next interval; the interval remains the guarantee.
* New: durable execution. A body of steps records what each step returned AND every decision it reached, so a crash and a restart continue where the work stopped rather than repeating every effect or losing them all. Durable.Run is a marker a backend extends; Durable.Idempotent wraps a region the author asserts is safe to re-run so it is recorded as one entry; DurableLocal.Workflow holds the body and drives replay, with DurableLocal.Journal as its storage seam and DurableLocal.Resumer as the recovery path; DurableJournalFile.Journal stores runs as append-only files. Suspension is not in this version — a run that cannot park can still crash and resume.
* Work can now wait — for a duration, until a time, or for a value delivered from outside — and the process is free to exit while it does. Durable.Sleep, Durable.Await and Durable.Value are backend-neutral and name no engine; DurableLocal.Deliver, Status, Result, Cancel, Schedule and Resume address a run from outside. A start no longer blocks: it records the run and returns its id, and Result is how a caller that wants the outcome asks for it, with an optional wait. Waiting inside a region that declares it cannot be held open — a transaction, a lease — is refused at telo check and at runtime, quoting both the region's promise and the wait's reason. A wait inside a concurrent fan-out parks its own branch and lets its siblings finish.
### Fixed
* A nested step body now records under the step that dispatched it instead of restarting at the root. Two nested bodies with a same-named step shared one key, and first-writer-wins handed the second the first's result — with no mismatch to detect when both dispatched the same target. The dispatching step's path rides the invocation context, so a nested body's keys hang under it and a crash inside one resumes inside it. Also: a run whose process was cancelled is left interrupted rather than settled as failed, so it stays resumable — settling it terminal made every crash produce an unrecoverable run, from the one feature whose purpose is surviving crashes.
* A run that is still in flight is no longer started a second time: attaching to one now takes its claim, and a caller that cannot take it is told the run is running rather than executing a duplicate copy into the same journal. A live value in a step's result is now refused — serializing one succeeds and yields an empty object, so the check that was supposed to catch it never fired. A step's recorded target carries its declaring module, so a replay cannot answer for a same-named resource from another library.

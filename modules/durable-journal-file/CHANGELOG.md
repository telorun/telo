# Changelog

## 0.13.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.13.0 - 2026-12-26
### Added
* Requires the next telo release, because the modules it imports now mark their retryable failures and repeated hazards.

## 0.12.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.10.0 - 2026-12-13
### Added
* The journal re-exports the workflow kinds of `durable-local` and `durable`'s `Sleep`, `Await` and `Value`, so a durable application imports only the journal and writes `Durable.Workflow`, `Durable.Journal` and `Durable.Sleep` under one alias. `Idempotent` is not re-exported.

## 0.9.6 - 2026-11-29
### Fixed
* Reads the current instant from the kernel clock, so its expiries, leeways, wake times and stored timestamps follow TELO_HOST_CLOCK_START like the rest of the application.

## 0.9.4 - 2026-11-19
### Fixed
* Compacting a run on Windows no longer fails or hangs while another handle has the run's file open (a status read, an append's flush): the rename over the file is retried with backoff for up to 10 seconds, and a refusal that outlasts that bound fails the compaction with the error Windows reported.

## 0.9.3 - 2026-11-15
### Fixed
* Compacting a run on Windows no longer fails with EPERM while another read or append has the run's file open: the rename over it is retried with backoff for up to 10 seconds.

## 0.9.1 - 2026-11-12
### Fixed
* Two concurrent purges of the same run in one process are serialized, so the second answers false once the first has removed the run.

## 0.9.0 - 2026-11-11
### Added
* The file journal replaces a run's entries with a baseline in one atomic rename (replaceWithBaseline) and deletes a finished run (finishedRuns, deleteFinishedRun), for the workflow's compactAfter and retainFinished.
### Fixed
* A purge racing another purge of the same run on Windows now answers false instead of failing with EPERM.

## 0.8.2 - 2026-11-09
### Fixed
* `requires.telo` now holds the measured floor, raised to the highest floor among the workspace modules this module imports.

## 0.8.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.7.2 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.7.0 - 2026-10-23
### Added
* Directory slots declare entry: directory, so telo check refuses a file wired where a directory is wanted (HOST_PATH_ENTRY_MISMATCH) and the kernel refuses an existing file there when the resource is created. Requires telo 0.121.0.

## 0.6.1 - 2026-10-11
### Fixed
* A run is recorded already claimed by the process that starts it. Before, a resumer polling while a run was being started could take it first and execute it without its inputs, which left the run stuck as running and refused every later delivery to it.

## 0.6.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.5.0 - 2026-09-22
### Added
* Breaking: Journal `directory` is a Telo.HostPath: an absolute directory, usually read from a variable declared x-telo-type: Telo.HostPath. A relative literal is refused (HOST_PATH_RELATIVE). Requires telo >=0.98.0.

## 0.4.1 - 2026-09-17
### Fixed
* A recorded value now replays with its CEL type: a timestamp came back as text, an int64 as a double, bytes as an object keyed by index and a map with int keys as one keyed by text, so an expression that worked on the first pass failed or computed something else on a resume. Every entry is written as a typed frame under codec version 1; an entry with no version is read the way its store read one before, so a run parked earlier still resumes, and an entry in a version this runtime does not know is refused with ERR_DURABLE_ENTRY_UNDECODABLE, and a value that does not decode with ERR_DURABLE_JOURNAL_CORRUPT naming the run and the entry; a resumer reports such a run once and skips it rather than claiming and failing it on every sweep. A step that produced nothing is journaled as an entry with no value and replays as nothing, a delivered payload crosses the same codec, and a value outside the CEL value domain - a class instance with a toJSON among them - is refused with ERR_DURABLE_UNJOURNALABLE_VALUE naming the step and the field inside its result; an object member holding no value is left out, as plain JSON left it out. A run record's inputs and result cross the same codec, each beside its own version, so a scheduled run starts from a timestamp rather than its text and Local.Result hands back an int64 rather than a double one digit short; a run whose result holds a value outside that domain settles failed. The Postgres journal gains nullable codec_version on its entries table and inputs_codec_version / result_codec_version on its runs table, added to an existing deployment on boot. Stop every older worker before an upgraded one writes to a shared journal: a runtime released before the codec version reads a typed frame as plain JSON text and replays it as that text, with no error.

## 0.4.0 - 2026-09-07
### Added
* `DurableLocal.Result` reports `replayed` and `replayedSteps` — whether the attempt that finished the work continued an interrupted one, and how many steps it was handed from the record rather than executing. Recorded on the run because that is the only place the fact can live: a start returns before the first step has run, so the process that made the call is routinely gone by the time the run ends. Both are absent, never false, for work settled before this shipped. Its result envelope is closed to match `Status`'s, and declares `result` rather than leaving it to an open object, so a typo below it is an error on its own line instead of a blank at runtime. The Postgres journal adds the column to a table that already exists: it reads `information_schema` first and issues the `ALTER` only for a column genuinely absent, so a boot against an up-to-date table takes no exclusive lock on the runs table, and tolerates another instance adding it at the same moment — the SQLSTATE an ALTER loses that race with is not one a CREATE produces.

## 0.2.0 - 2026-08-20
### Added
* New: durable execution. A body of steps records what each step returned AND every decision it reached, so a crash and a restart continue where the work stopped rather than repeating every effect or losing them all. Durable.Run is a marker a backend extends; Durable.Idempotent wraps a region the author asserts is safe to re-run so it is recorded as one entry; DurableLocal.Workflow holds the body and drives replay, with DurableLocal.Journal as its storage seam and DurableLocal.Resumer as the recovery path; DurableJournalFile.Journal stores runs as append-only files. Suspension is not in this version — a run that cannot park can still crash and resume.
* Work can now wait — for a duration, until a time, or for a value delivered from outside — and the process is free to exit while it does. Durable.Sleep, Durable.Await and Durable.Value are backend-neutral and name no engine; DurableLocal.Deliver, Status, Result, Cancel, Schedule and Resume address a run from outside. A start no longer blocks: it records the run and returns its id, and Result is how a caller that wants the outcome asks for it, with an optional wait. Waiting inside a region that declares it cannot be held open — a transaction, a lease — is refused at telo check and at runtime, quoting both the region's promise and the wait's reason. A wait inside a concurrent fan-out parks its own branch and lets its siblings finish.
### Fixed
* A record torn by an abrupt exit no longer breaks the journal. Appending after a partial final line fused the two records into one unparseable line in the MIDDLE of the file — which the reader must refuse, since dropping a record there would skip work that may have happened — so a journal that was resumable a moment earlier became permanently unresumable, and the failure path then settled the run as failed. The partial line is now removed before anything is written after it, which is the same verdict the reader already reaches. The removal works in bytes rather than characters: records carry multi-byte text, so a character index would land inside an earlier record and tear a line that was intact.
* A run that is still in flight is no longer started a second time: attaching to one now takes its claim, and a caller that cannot take it is told the run is running rather than executing a duplicate copy into the same journal. A live value in a step's result is now refused — serializing one succeeds and yields an empty object, so the check that was supposed to catch it never fired. A step's recorded target carries its declaring module, so a replay cannot answer for a same-named resource from another library.

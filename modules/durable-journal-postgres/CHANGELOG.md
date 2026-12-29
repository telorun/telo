# Changelog

## 0.20.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.20.0 - 2026-12-26
### Added
* Requires the next telo release, because the modules it imports now mark their retryable failures and repeated hazards.

## 0.19.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.17.0 - 2026-12-13
### Added
* The journal re-exports the workflow kinds of `durable-local` and `durable`'s `Sleep`, `Await` and `Value`, so a durable application imports only the journal (and its database) and writes the whole durable vocabulary under one alias. `Idempotent` is not re-exported.

## 0.15.2 - 2026-11-29
### Fixed
* Reads the current instant from the kernel clock, so its expiries, leeways, wake times and stored timestamps follow TELO_HOST_CLOCK_START like the rest of the application.

## 0.15.0 - 2026-11-19
### Added
* Requires the telo release that applies library migrations, since the SQL module it imports now declares the `beforeMigrations:` → `prepare:` rename as a migration of its own.

## 0.14.0 - 2026-11-11
### Added
* The Postgres journal replaces a run's entries with a baseline in one transaction (replaceWithBaseline) and deletes a finished run (finishedRuns, deleteFinishedRun) through new nullable workflow and finished_at columns, for the workflow's compactAfter and retainFinished.

## 0.13.2 - 2026-11-09
### Fixed
* `requires.telo` now holds the measured floor, raised to the highest floor among the workspace modules this module imports.

## 0.13.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.11.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.9.1 - 2026-10-11
### Fixed
* A run is recorded already claimed by the process that starts it. Before, a resumer polling while a run was being started could take it first and execute it without its inputs, which left the run stuck as running and refused every later delivery to it.

## 0.8.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.5.1 - 2026-09-17
### Fixed
* A recorded value now replays with its CEL type: a timestamp came back as text, an int64 as a double, bytes as an object keyed by index and a map with int keys as one keyed by text, so an expression that worked on the first pass failed or computed something else on a resume. Every entry is written as a typed frame under codec version 1; an entry with no version is read the way its store read one before, so a run parked earlier still resumes, and an entry in a version this runtime does not know is refused with ERR_DURABLE_ENTRY_UNDECODABLE, and a value that does not decode with ERR_DURABLE_JOURNAL_CORRUPT naming the run and the entry; a resumer reports such a run once and skips it rather than claiming and failing it on every sweep. A step that produced nothing is journaled as an entry with no value and replays as nothing, a delivered payload crosses the same codec, and a value outside the CEL value domain - a class instance with a toJSON among them - is refused with ERR_DURABLE_UNJOURNALABLE_VALUE naming the step and the field inside its result; an object member holding no value is left out, as plain JSON left it out. A run record's inputs and result cross the same codec, each beside its own version, so a scheduled run starts from a timestamp rather than its text and Local.Result hands back an int64 rather than a double one digit short; a run whose result holds a value outside that domain settles failed. The Postgres journal gains nullable codec_version on its entries table and inputs_codec_version / result_codec_version on its runs table, added to an existing deployment on boot. Stop every older worker before an upgraded one writes to a shared journal: a runtime released before the codec version reads a typed frame as plain JSON text and replays it as that text, with no error.

## 0.5.0 - 2026-09-07
### Added
* `DurableLocal.Result` reports `replayed` and `replayedSteps` — whether the attempt that finished the work continued an interrupted one, and how many steps it was handed from the record rather than executing. Recorded on the run because that is the only place the fact can live: a start returns before the first step has run, so the process that made the call is routinely gone by the time the run ends. Both are absent, never false, for work settled before this shipped. Its result envelope is closed to match `Status`'s, and declares `result` rather than leaving it to an open object, so a typo below it is an error on its own line instead of a blank at runtime. The Postgres journal adds the column to a table that already exists: it reads `information_schema` first and issues the `ALTER` only for a column genuinely absent, so a boot against an up-to-date table takes no exclusive lock on the runs table, and tolerates another instance adding it at the same moment — the SQLSTATE an ALTER loses that race with is not one a CREATE produces.

## 0.3.0 - 2026-08-23
### Added
* Controllers return their effects from `init()` / `run()` instead of implementing `teardown()`: each allocation is written beside the inverse that undoes it, and the runtime unwinds them last-in-first-out. A failure part-way through startup now recovers what it already allocated — a bound port releases the kernel hold and unregisters the routes, a connection that fails its health check destroys its pool — and the retry starts from a freshly constructed resource. Declares `requires: telo: '>=0.82.0'`, since an older runtime discards what a controller returns and would allocate nothing.

## 0.2.0 - 2026-08-20
### Added
* New: durable runs recorded in PostgreSQL. Two tables, keyed so a duplicate step record is refused by the database rather than written twice; claiming is one conditional UPDATE, so two pollers never both take a run; waking is LISTEN/NOTIFY, so a delivery reaches a poller in milliseconds instead of at its next interval. Because it can write into the same transaction as the work it records, a transactional region is journaled step by step rather than collapsed — the exactly-once regime no journal on separate storage can offer.

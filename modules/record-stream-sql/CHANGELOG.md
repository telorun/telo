# Changelog

## 0.16.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.15.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.14.0 - 2026-12-20
### Added
* Requires the telo release whose kernel-clock waits keep an application running; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME instead of ending mid-wait.
### Fixed
* Waits, timeouts and retries run on the application clock (ctx.clock), so a host stepping its time drives them, and housekeeping timers never keep a finished app alive.

## 0.13.0 - 2026-12-13
### Added
* Re-exports the journal kinds, so an application imports this module alone and writes them under its alias.

## 0.11.2 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.11.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.9.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.7.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.6.3 - 2026-10-05
### Fixed
* A CEL duration and uint are read through the value domain's own predicates (isCelDuration, isCelUint) rather than by class, so a value built by any copy of the engine is recognised: identity is a string type key under Symbol.for("telo.cel.value"), not a constructor.
* A duration-valued field is read again: a duration is identified by a type key and carries no methods, so these controllers read one through durationNanos and build one with celDurationFromNanos instead of naming a class the CEL value domain no longer has — which failed at resource creation with 'isCelDuration is not defined', a missing 'Duration' export, or 'value.getMilliseconds is not a function'.

## 0.6.2 - 2026-10-04
### Fixed
* A CEL duration and uint are read through the value domain's own predicates (isCelDuration, isCelUint) rather than by class, so a value built by any copy of the engine is recognised: identity is a string type key under Symbol.for("telo.cel.value"), not a constructor.
* A duration-valued field is read again: a duration is identified by a type key and carries no methods, so these controllers read one through durationNanos and build one with celDurationFromNanos instead of naming a class the CEL value domain no longer has — which failed at resource creation with 'isCelDuration is not defined', a missing 'Duration' export, or 'value.getMilliseconds is not a function'.

## 0.4.0 - 2026-09-27
### Added
* RecordStreamSql.JournalStore reports each key's last record id as the header's lastId from read and scan, as the journal store contract now requires; the tables are unchanged.

## 0.2.0 - 2026-09-25
### Added
* New module: a durable store for RecordStream.Journal. RecordStreamSql.JournalStore keeps a replay journal in two tables on any Sql.Connection whose backend renders the database clock (the SQL dialect's renderCurrentTimeMillis) and accepts INSERT … ON CONFLICT … DO NOTHING — connection, table (default record_stream_journal, plus <table>_keys and an age index), createTable, and pollInterval (250ms when omitted) — so a reader resumes a detached stream after a restart or from another process. Conditional writes are version-guarded statements and transactions, ages use the database clock, names are quoted through the dialect, a connection whose backend predates the clock member is refused at start-up with ERR_INVALID_VALUE, and readers in other processes are woken by polling.

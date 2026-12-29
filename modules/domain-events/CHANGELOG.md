# Changelog

## 0.4.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.4.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.3.1 - 2026-12-13
### Fixed
* Docs name the transactional enqueue by its new kind, `QueueSql.TransactionalEnqueue`, instead of the removed `QueueSql.Enqueue`.

## 0.3.0 - 2026-12-07
### Added
* The guide to handling a library's events covers announcing an event another module declares: a contract library declared lifecycle: shared, the announcing kind's template body holding one inline emit per event, and the warning at a handler no emit names.

## 0.2.1 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.2.0 - 2026-11-08
### Added
* New module: business events a library announces and its importers handle inside the announcing call and its transaction — Domain.Event, Domain.Emit and Domain.Handler.

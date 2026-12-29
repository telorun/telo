# Changelog

## 0.7.0 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.4.0 - 2026-12-20
### Added
* Requires the telo release its imported modules now require; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

## 0.2.0 - 2026-12-07
### Added
* A new module: an alert manager's state kept in the application's own database, with deliveries in a named queue table, safe from any number of replicas.
* The store enlists its connection into the zone each alert change opens, so a handler's statements and outbox enqueues on that connection commit with the change and roll back when any handler throws; an enqueue on another connection is refused at run.

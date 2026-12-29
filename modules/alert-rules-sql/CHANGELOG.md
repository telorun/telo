# Changelog

## 0.5.2 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.4.0 - 2026-12-20
### Added
* Requires the telo release its imported modules now require; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

## 0.2.0 - 2026-12-07
### Added
* A new module: scheduled alert and recording rules kept in the application's own database — rule groups, saved versions, leases and each series' pending and firing state in two tables, shared by any number of replicas, with a change and the handlers it announces in one transaction.
* The store leases a declared rule group only to an evaluator whose ruler declares its name, and wakes evaluators only for groups they may lease; the names are bound as one value however many there are, so the store needs an engine schema rendering text list membership and refuses an older one when it is created.

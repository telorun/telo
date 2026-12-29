# Changelog

## 0.5.2 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.5.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.3.0 - 2026-12-13
### Added
* The module marks its `alert-rules` and `alert-rules-sql` imports `reexport: true` in place of hand-written `AlertRules.*` export entries; one import now also gives the `PreviewInput` shape.

## 0.2.0 - 2026-12-07
### Added
* A new module: scheduled alerting and recording rules kept in the application's own database, so replicas share one schedule and a restart neither drops nor repeats an alert. One import gives the rules, the ruler and the evaluator, the runtime group operations and the store.
* `AlertRules.GetGroup` is re-exported, reading a saved rule group whole by version.

# Changelog

## 0.5.0 - 2026-12-31
### Added
* `Log.SetUnitAttributes` and `Log.setUnitAttributes` add fields such as `user.id` to the record and span of the request or message being handled.

## 0.4.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.4.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.3.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.3.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.2.0 - 2026-09-28
### Added
* New module. Log.Emit writes one structured log record per call — a level (trace to fatal), a message and typed attributes — through the application's logging pipeline, so the record carries its resource and import scope and the caller's trace ids, and the scope's threshold, redaction and every configured sink apply. The module exports a ready-made instance, Log.emit. telo check refuses a level outside the six names and an input key the contract does not declare.

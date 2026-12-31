# Changelog

## 0.6.0 - 2026-12-31
### Added
* The example application declares `metadata.purpose: example`, so a hub search leaves it out unless asked for examples.

## 0.5.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.4.0 - 2026-12-20
### Added
* Requires the telo release its imported modules now require; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

## 0.3.0 - 2026-11-11
### Added
* Imports of workspace modules are relative paths in the source tree; the published form is written at release.

## 0.2.0 - 2026-11-01
### Added
* A blueprint for recurring work: declare a map of jobs, each a cron expression, an optional timezone and the work to run, and get one schedule per job, started together in the order written. Requires telo 0.124.0.

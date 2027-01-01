# Changelog

## 0.15.0 - 2026-12-31
### Added
* The example application declares `metadata.purpose: example`, so a hub search leaves it out unless asked for examples.

## 0.12.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.10.0 - 2026-12-07
### Added
* Requires the telo release in which a port declares its application `protocol`, `transport` and `exposure` and may be supplied `0`, since the HTTP server it imports needs it.

## 0.9.0 - 2026-11-29
### Added
* Requires the telo release that resolves the viewer's time zone, which the HTTP server it builds on now needs.

## 0.8.0 - 2026-11-27
### Added
* Requires the telo release that checks an HTTP route's request and response schemas before the app runs, as the http-server module it is built with does: an older telo no longer selects this version.

## 0.5.0 - 2026-11-11
### Added
* Imports of workspace modules are relative paths in the source tree; the published form is written at release.

## 0.4.3 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.4.0 - 2026-11-06
### Added
* A workflow's `inputs` declares `default: {}`, so a workflow written without `inputs:` sends `{}` to its handler, and `telo check` refuses one whose handler requires an argument.

## 0.3.4 - 2026-10-18
### Fixed
* The Http.Server the application stands up binds its port under listen:, as http-server 0.38.0 requires; the top-level port: it wrote is refused there.

## 0.3.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.2.0 - 2026-09-22
### Added
* WorkflowApp blueprint: one `WorkflowApp.App` declaration serves a list of workflows over HTTP, each at its own endpoint, with a generated OpenAPI document.
### Fixed
* A workflow is checked as the router's own route: its request matcher, `inputs:` and `returns:` entries and their CEL are validated as `Http.Api` validates a route, reported on the workflow's own line. The blueprint's schema declares only what it adds — the titles, a required handler and its reference slot — instead of a looser hand-copied route schema.

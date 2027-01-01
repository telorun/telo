# Changelog

## 0.16.0 - 2026-12-31
### Added
* The example application declares `metadata.purpose: example`, so a hub search leaves it out unless asked for examples.

## 0.14.0 - 2026-12-26
### Added
* Requires the next telo release, because the modules it imports now mark their retryable failures and repeated hazards.

## 0.13.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.11.0 - 2026-12-13
### Fixed
* Imports only the local durable backend and writes the await kind under its alias.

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

## 0.4.0 - 2026-10-23
### Added
* journal declares entry: directory, so a file passed for it is refused (HOST_PATH_ENTRY_MISMATCH). Requires telo 0.121.0.

## 0.3.5 - 2026-10-18
### Fixed
* The Http.Server the application stands up binds its port under listen:, as http-server 0.38.0 requires; the top-level port: it wrote is refused there.

## 0.3.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.2.0 - 2026-09-22
### Added
* ApprovalApp blueprint: one `ApprovalApp.App` declaration gives HTTP endpoints to submit, approve, reject and track requests, a rule that approves small ones automatically, and a durable wait that survives restarts and rejects a request left undecided past its deadline.
* Breaking: App `journal` is a required Telo.HostPath with no default: pass it from the application's own variable declared x-telo-type: Telo.HostPath (for example default `.telo/approvals`), which resolves it against the working directory.

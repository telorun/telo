# Changelog

## 0.21.0 - 2026-12-31
### Added
* The example application declares `metadata.purpose: example`, so a hub search leaves it out unless asked for examples.

## 0.20.0 - 2026-12-29
### Added
* An app says who may use it with the required `authentication`, conversations belong to their caller, and each message has a bounded cost.

  - Breaking: add `authentication`, the `Http.Authentication` of a server's mount. An app open to everyone writes `authentication: { anonymous: allow }`.
  - A conversation is its caller's own: two callers using one id have two. An existing history file is migrated, its conversations belonging to anonymous callers.
  - `rateLimit` takes a `RateLimit.Guard` counting messages per caller; one over it is a 429 with `Retry-After` and `ERR_AGENT_APP_RATE_LIMITED`.
  - `AGENT_APP_ANONYMOUS_UNLIMITED` warns about an app allowing anonymous callers with no `rateLimit`.
  - `authorization` takes the `Http.Authorization` of a mount, a policy asked for every request.
  - Breaking: a message over `maxMessageLength` (8000 characters) is a 400, and the model is given the latest `maxHistoryMessages` (50). Raise them to keep more.

## 0.17.0 - 2026-12-21
### Added
* An agent tool takes an operation.

  - Breaking: a tool's `invoke` takes a `Telo.Operation` and refuses a task; point it at an operation.

  - Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

## 0.15.0 - 2026-12-13
### Fixed
* Imports only the SQLite backend and writes the query and command kinds under its alias.

## 0.14.0 - 2026-12-07
### Added
* Requires the telo release in which a port declares its application `protocol`, `transport` and `exposure` and may be supplied `0`, since the HTTP server it imports needs it.

## 0.13.0 - 2026-11-29
### Added
* Requires the telo release that resolves the viewer's time zone, which the HTTP server it builds on now needs.

## 0.12.0 - 2026-11-27
### Added
* Requires the telo release that checks an HTTP route's request and response schemas before the app runs, as the http-server module it is built with does: an older telo no longer selects this version.

## 0.9.0 - 2026-11-19
### Added
* Requires the telo release that applies library migrations, since the SQL module it imports now declares the `beforeMigrations:` → `prepare:` rename as a migration of its own.

## 0.5.0 - 2026-11-11
### Added
* Imports of workspace modules are relative paths in the source tree; the published form is written at release.

## 0.4.0 - 2026-10-23
### Added
* history declares entry: file, so a directory passed for it is refused (HOST_PATH_ENTRY_MISMATCH). Requires telo 0.121.0.

## 0.3.4 - 2026-10-18
### Fixed
* The Http.Server the application stands up binds its port under listen:, as http-server 0.38.0 requires; the top-level port: it wrote is refused there.

## 0.3.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.2.0 - 2026-09-22
### Added
* AgentApp blueprint: one `AgentApp.App` declaration — a model, a system prompt and the tools it may call — gives an HTTP chat API that keeps each conversation's history in SQLite and runs the tool-use loop.
* Breaking: App `history` is a required Telo.HostPath with no default: pass it from the application's own variable declared x-telo-type: Telo.HostPath (for example default `.telo/conversations.sqlite`), which resolves it against the working directory.

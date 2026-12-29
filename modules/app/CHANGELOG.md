# Changelog

## 0.12.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.12.0 - 2026-12-26
### Added
* An edit to the application an `App.Instance` runs reloads that application under `telo run --watch` and leaves its parent running.

## 0.11.1 - 2026-12-23
### Fixed
* Stopping an application or ending the scope holding an `App.Instance` now stops a child still starting, nested ones included, instead of waiting for its startup; the start fails `ERR_INVOKE_CANCELLED`

## 0.11.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.9.0 - 2026-12-13
### Added
* App.Instance's child continues the span of the instance's own run, so a child started from the Service's run() joins its parent's trace instead of starting a new one.
* App.Instance takes isolation: process to run the child application in an OS process of its own; the default, none, runs it in this application's process.
* The module re-exports the channel contract's `SendLine`, `ReadUntil` and `End`, so a test talking to a child application imports `app` alone.

## 0.8.0 - 2026-12-07
### Added
* `App.Instance` reports `status.ports`: the child's ports keyed by the child's own port names, each the number it resolved to or `null`. It is reported once the child has loaded, before the resource finishes starting, whatever `awaitStart` says, so a test supplies `ports: { http: 0 }` and reads `resources.<name>.status.ports.http`. `telo check` types it from the child's `ports:`. A `ports:` value is now held to the transport and protocol of the child's port, so a parent can forward its own udp port to a child's udp port; it was typed `Telo.TcpPort` for every port.
* Docs and README examples declare each port's protocol (protocol: http), and the testing guidance supplies port 0 and reads status.ports.

## 0.7.1 - 2026-11-15
### Fixed
* App.Instance resolves a relative source against the module declaring it for every relative form, including a bare `..`, `.` and `child`; only `./` and `../` paths were, so the others were read against the process's working directory and failed with ENOENT unless started from the module's own directory.

## 0.7.0 - 2026-11-09
### Added
* Under a parent with TELO_HOST_STATE_DIR, a child application gets its own state directory, apps/<module path and name> (apps/web, apps/Admin.web), and a child's missing input is refused at its start naming the instance and the fix; only the root asks.
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.6.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.5.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.5.0 - 2026-10-25
### Added
* App.Instance gains needs: — fulfilments of the child's own needs, keyed by the child's need name, each a !ref to a need or fulfilment of this module handed over whole or a map of the need type's fields. The child answers a need supplied there before its own environment and host values, so a test gives each application it starts a durable directory of its own. Requires telo 0.123.0.
* App.Instance.source carries x-telo-application-source, so telo check follows it to the child application and refuses a source that is not an application, a name under variables, secrets, ports or needs the child does not declare, a literal its declaration refuses, a need of the wrong type or stating less than the child's, and one durable directory handed whole to two writers — wherever the instance is declared, before anything runs, where the child used to refuse it when it booted. An expression of the wrong type is refused statically only for an instance declared at the top level; in a with: scope or inline in a step the child still refuses it when it boots.

## 0.4.0 - 2026-10-23
### Added
* The `App.Instance` docs state that a child application does not inherit its parent's host values (`TELO_HOST_STATE_DIR` and the public URL templates), so a child's `Telo.DurableDirectory` need is supplied through its own variable.

## 0.3.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.2.0 - 2026-09-19
### Added
* App.Instance is a Channel.Text, so a running child can be read from and written to as text. BREAKING: the stdin: field is removed. A fixed script handed over at start-up cannot answer a question that only appears once the previous one is answered; sending is a step now, and a boot-time script is the first steps of a sequence.
* App.Instance runs another Telo application as a resource: supply its declared variables, secrets and ports by name, read its exit code as observed state, and have it shut down cleanly when the scope that declared it ends. An application cannot be imported, so this is how a manifest supervises several applications at once, and how a test reaches the file a user actually copies.

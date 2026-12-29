# Changelog

## 0.5.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.5.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.4.0 - 2026-12-20
### Added
* Requires the telo release whose kernel-clock waits keep an application running; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME instead of ending mid-wait.
### Fixed
* Waits, timeouts and retries run on the application clock (ctx.clock), so a host stepping its time drives them, and housekeeping timers never keep a finished app alive.

## 0.3.0 - 2026-12-13
### Added
* The container docs cover session containers on the Kubernetes driver: the engine a session is given there is a `tcp://` address, and a container runs with no capabilities as a numeric user other than 0, so a `user` that is a name or root is refused and an image that runs only as root does not start.
### Fixed
* The docs describe session containers as served by the Telo agent's docker driver, not by the removed runners.

## 0.2.3 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.2.2 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.2.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.2.0 - 2026-10-14
### Added
* New module. Container.Instance runs one disposable container for the lifetime of an application or test: it pulls the image when missing, creates and starts it with command, entrypoint, environment, user and published TCP ports, and waits for readiness within startupTimeout (default 120s), all in init() as one effect whose inverse force-removes the container and its volumes. Container.Port reports the address a published port is reached at as status { host, port }, readable in startup fields; a port the container does not publish is refused at check (CONTAINER_PORT_NOT_EXPOSED) and at creation (ERR_CONTAINER_PORT_NOT_EXPOSED). Container.LogReady makes a container ready once a text appears in its output a number of times. Every container carries the label run.telo.container.expires (start plus lifetime), and each start removes expired ones left by a killed process. Failures are ERR_CONTAINER_ENGINE_UNREACHABLE, ERR_CONTAINER_START_FAILED, ERR_CONTAINER_NOT_READY and ERR_CONTAINER_EXITED, each naming the resource. Container.Engine and Container.Readiness are the abstracts an engine or readiness kind implements, with their contracts exported as @telorun/container.

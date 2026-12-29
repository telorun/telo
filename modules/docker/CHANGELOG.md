# Changelog

## 0.5.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.5.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.3.0 - 2026-12-13
### Added
* The module re-exports the container contract's kinds: `Docker.Instance`, `Docker.Port` and `Docker.LogReady` are written under its own alias, so an application configuring a container imports `docker` alone.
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
* New module. Docker.Engine implements Container.Engine over the Docker Engine API 1.41 as raw HTTP, over a unix socket, tcp:// or http(s):// with an optional path prefix, sending a bearer token when one is given. It sends a small fixed set of requests (ping, image inspect and pull, container create, start, inspect, logs, list by label and forced delete), binds every published port on the engine's loopback interface to a port the engine chooses, and reads a port's address only from the binding inspect reports.

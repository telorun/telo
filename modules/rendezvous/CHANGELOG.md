# Changelog

## 0.4.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.4.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.3.0 - 2026-12-20
### Added
* Requires the telo release whose kernel-clock waits keep an application running; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME instead of ending mid-wait.
### Fixed
* Waits, timeouts and retries run on the application clock (ctx.clock), so a host stepping its time drives them, and housekeeping timers never keep a finished app alive.

## 0.2.0 - 2026-11-12
### Added
* New module: a rendezvous that hands one value from a call delivering it to a call waiting for it under the same key. Rendezvous.Await blocks with a required timeout and cancellation, Rendezvous.Deliver supplies a payload typed by the point's payloadType, and Rendezvous.MemoryPoint is the in-process point; the point contract ships as @telorun/rendezvous so another module can implement it.

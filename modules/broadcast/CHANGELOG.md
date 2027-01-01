# Changelog

## 0.4.0 - 2026-12-31
### Added
* Each delivery writes one `broadcast.delivery` record and each handled gap one `broadcast.gap`, and lines logged during them carry `telo.unit.id`.
  - Breaking: `error.type` on it names the handler's error, not `telo.broadcast.error.code`.

## 0.3.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.3.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.2.5 - 2026-11-12
### Fixed
* Each Broadcast.Subscription delivery, onError and onGap run now dispatches under a context of its own, released when it returns, so a handler's scoped resources are torn down once per message instead of being held until the subscription stops.

## 0.2.4 - 2026-11-11
### Fixed
* The restriction's lower bound named telo 0.130.0, which was never published; it now names 0.131.0, the first published release at or above it.

## 0.2.3 - 2026-11-09
### Fixed
* The restriction's lower bound named telo 0.130.0, which was never published; it now names 0.131.0, the first published release at or above it.

## 0.2.2 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.2.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.2.0 - 2026-11-06
### Added
* New module. Broadcast tells every running instance that something happened: Broadcast.Channel is the abstract (name, messageType, maxBytes) a transport implements through the channel interface in @telorun/broadcast, Broadcast.MemoryChannel carries messages within one running application, Broadcast.Publish sends a message optionally under a dot-separated topic (a message over maxBytes is ERR_BROADCAST_MESSAGE_TOO_LARGE, a channel that cannot send is ERR_BROADCAST_UNAVAILABLE), and Broadcast.Subscription invokes its invoke with its inputs evaluated over topic and message for each message matching its topics patterns (* for one segment, a final > for one or more), at most concurrency at a time with a bounded buffer, reporting a failure to onError and a gap, when messages may have been missed, to onGap. Delivery is live and at most once.

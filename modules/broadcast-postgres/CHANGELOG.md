# Changelog

## 0.8.0 - 2026-12-31
### Added
* Breaking: this version needs the telo release it ships with, because the modules it imports do; upgrade telo before upgrading this module.

## 0.7.2 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.5.0 - 2026-12-13
### Added
* Re-exports the broadcast operations (Publish, Subscription), so an application imports this module alone and writes them under its alias.

## 0.3.0 - 2026-11-19
### Added
* Requires the telo release that applies library migrations, since the SQL module it imports now declares the `beforeMigrations:` → `prepare:` rename as a migration of its own.

## 0.2.2 - 2026-11-09
### Fixed
* `requires.telo` now holds the measured floor, raised to the highest floor among the workspace modules this module imports.

## 0.2.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.2.0 - 2026-11-06
### Added
* New module. BroadcastPostgres.Channel carries a Broadcast.Channel over a Postgres.Connection's LISTEN / NOTIFY, so a message published on one instance reaches the live subscriptions of every instance on the same database. Each channel is the notification channel telo_broadcast_<name>, listened on over one connection per instance however many subscriptions it serves. maxBytes may not exceed the 7999-byte notification limit (BROADCAST_MAX_BYTES_EXCEEDS_BACKEND, ERR_BROADCAST_MAX_BYTES_EXCEEDS_BACKEND at creation). A publish inside a Sql.Transaction on the connection is delivered when it commits and never when it rolls back, and a subscription receives a gap when its listening connection dropped and was re-established.

# Changelog

## 0.15.0 - 2027-01-02
### Added
* Subagent runs are stored in two new tables, `subagent_runs` and `subagent_entries`, at schema version 6.
  - Breaking: the tables are upgraded in place on start and earlier releases then refuse them; with `createTables: false`, upgrade them yourself before deploying.
  - Breaking: this version needs the telo release it ships with; upgrade telo before upgrading the module.

## 0.14.0 - 2026-12-31
### Added
* Conversations are stored with their owner, and `AiConversationSql.Transfer` moves one owner's conversations to another.

  - Breaking: the tables move to schema version 5 at the first start, and earlier versions of this module refuse them from then on
  - Breaking: existing conversations become unowned, so `List` answers them for `owner: null` or `owner: all` only

## 0.13.0 - 2026-12-29
### Added
* AiConversationSql.Store keeps background tasks in a <tablePrefix>tasks table, created by upgrading the schema from version 3 to 4 in place.
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.10.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.8.0 - 2026-12-13
### Added
* Re-exports the conversation operations, so an application imports this module alone and writes them under its alias.

## 0.6.3 - 2026-11-29
### Fixed
* Reads the current instant from the kernel clock, so its expiries, leeways, wake times and stored timestamps follow TELO_HOST_CLOCK_START like the rest of the application.

## 0.3.0 - 2026-11-09
### Fixed
* `requires.telo` now holds the measured floor, raised to the highest floor among the workspace modules this module imports.

## 0.2.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.2.0 - 2026-11-06
### Added
* A create naming an id that already exists answers that conversation's header unchanged instead of failing.
* A file registered with a binding is inserted already bound, in one transaction with the turn fence an append takes, so a superseded turn registers nothing; registering an id that already exists answers the stored row only when it is unreleased and pending (no binding) or bound to the binding's conversation, and is ERR_CONVERSATION_ATTACHMENT_NOT_FOUND otherwise, so an id never answers another conversation's file.
* Keeps the files each conversation holds in an attachments table, added by schema version 3, which a version-2 database upgrades to in place; files stored before it read as not found. Binding a file to a conversation and releasing it are each one conditional write on its row, so of an admission and an expiry pass racing for one file exactly one takes effect.
* New module: a SQL backend for the conversation store over any Sql.Connection (PostgreSQL, SQLite). It owns five tables under a configurable tablePrefix, indexed for the default newest-first listing as well as the archived-filtered one, records its schema version, upgrades an older layout in place at start and refuses a newer one.

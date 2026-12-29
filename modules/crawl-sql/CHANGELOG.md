# Changelog

## 0.5.0 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.4.0 - 2026-12-26
### Added
* Requires the next telo release, because the modules it imports now mark their retryable failures and repeated hazards.

## 0.2.0 - 2026-12-21
### Added
* CrawlSql.SiteStore is a shared SQL site store, so a SQL backend only supplies its connection and schema.

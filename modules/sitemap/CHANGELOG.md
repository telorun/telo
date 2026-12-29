# Changelog

## 0.3.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.3.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.2.0 - 2026-12-07
### Added
* New `Sitemap` module: `Sitemap.Parse` reads XML sitemaps, sitemap indexes and plain-text URL lists (one absolute URL per line; any other line is an `EntryFailure`), gzipped or not, as a stream of typed entries with `inScope`, reports a damaged entry in place, and refuses more than 50,000 entries or 50 MiB uncompressed.

# Changelog

## 0.2.0 - 2026-12-07
### Added
* New `Sitemap` module: `Sitemap.Parse` reads XML sitemaps, sitemap indexes and plain-text URL lists (one absolute URL per line; any other line is an `EntryFailure`), gzipped or not, as a stream of typed entries with `inScope`, reports a damaged entry in place, and refuses more than 50,000 entries or 50 MiB uncompressed.

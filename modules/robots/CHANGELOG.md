# Changelog

## 0.3.0 - 2026-12-20
### Added
* Requires the telo release its imported modules now require; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

## 0.2.0 - 2026-12-07
### Added
* New `robots` module implementing RFC 9309: `Robots.Parse` reads robots.txt text or a byte stream into `Robots.Rules`, `Robots.Fetch` (http and https URLs only) fetches a site's file as a stream, reads at most the first 512,000 bytes and applies the standard 4xx, 5xx and redirect outcomes, taking an optional `client`, `timeout` and `retry` that bound and re-attempt the request before a failing file counts as unreachable, and `Robots.allows` / `Robots.crawlDelay` answer from the rules.

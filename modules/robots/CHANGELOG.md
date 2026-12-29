# Changelog

## 0.6.0 - 2026-12-29
### Added
* Robots.Fetch sends its client's credential to the client's own origins only and raises ERR_HTTP_EGRESS_DENIED, never read as unreachable, for a destination the client's egress refuses.
  - Breaking: a credential or header goes only to the client's origins; list a site that needs them under the client's credentialOrigins.
  - A destination the client's egress refuses throws ERR_HTTP_EGRESS_DENIED, declared retryable: false.
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.5.0 - 2026-12-26
### Fixed
* A `robots.txt` fetch whose connection is lost is still `unreachable` now that `Http.Request` reports it as `ERR_NETWORK_CONNECTION_LOST`.

## 0.4.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.
* Robots.Fetch reads rules through the client's send, honouring proxy and TLS, and a module's code can call fetchRules from @telorun/robots.

## 0.3.0 - 2026-12-20
### Added
* Requires the telo release its imported modules now require; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

## 0.2.0 - 2026-12-07
### Added
* New `robots` module implementing RFC 9309: `Robots.Parse` reads robots.txt text or a byte stream into `Robots.Rules`, `Robots.Fetch` (http and https URLs only) fetches a site's file as a stream, reads at most the first 512,000 bytes and applies the standard 4xx, 5xx and redirect outcomes, taking an optional `client`, `timeout` and `retry` that bound and re-attempt the request before a failing file counts as unreachable, and `Robots.allows` / `Robots.crawlDelay` answer from the rules.

# Changelog

## 0.4.1 - 2026-12-31
### Fixed
* The journal expiry pass no longer logs its warnings under the trace of the request that happened to start it.

## 0.4.0 - 2026-12-29
### Added
* A page led where its host may not connect fails with the new `ERR_PLAYWRIGHT_EGRESS_DENIED`, which a `retry:` raises at once, as it now does `ERR_PLAYWRIGHT_ORIGIN_REFUSED`.
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.3.0 - 2026-12-26
### Added
* Breaking: a step written `replay: false` is retried by a plain `retry:` only after a failure proving nothing ran; `telo check` refuses it in a queue handler, a durable body or a retried sequence.

  - `ERR_PLAYWRIGHT_BROWSER_UNAVAILABLE` joins the failures after which nothing ran, beside `SESSION_MISDIRECTED`, `SESSION_OVERLOADED`, `HOST_OVERLOADED`, `JOURNAL_UNAVAILABLE` and `HOST_UNREACHABLE`

  - Drop `nonRetryable: [ERR_PLAYWRIGHT_OPERATION_FAILED, ERR_PLAYWRIGHT_OUTCOME_UNKNOWN]` from such a retry; it is no longer needed

## 0.2.0 - 2026-12-23
### Added
* New module `playwright`: drive a real web browser through 31 operations over any browser host, in sessions that survive a restart of the host.
  - `Playwright.Session` under `with:` holds a browser session as long as a scope; `OpenSession` and `CloseSession` hold one longer.
  - An operation per Playwright MCP tool (`Navigate`, `Click`, `TypeText`, `TakeSnapshot`, …), plus `GetContent` for the rendered HTML.
  - `Playwright.RenderPage` loads one address in a session of its own and answers its rendered HTML, status and headers.
  - A host given a `RecordStream.Journal` replays a session's steps in a new browser; `replay: false` keeps a step or a session out.
  - `@telorun/playwright` exports the host contract and a session engine for writing a browser host.

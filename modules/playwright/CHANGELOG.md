# Changelog

## 0.2.0 - 2026-12-23
### Added
* New module `playwright`: drive a real web browser through 31 operations over any browser host, in sessions that survive a restart of the host.
  - `Playwright.Session` under `with:` holds a browser session as long as a scope; `OpenSession` and `CloseSession` hold one longer.
  - An operation per Playwright MCP tool (`Navigate`, `Click`, `TypeText`, `TakeSnapshot`, …), plus `GetContent` for the rendered HTML.
  - `Playwright.RenderPage` loads one address in a session of its own and answers its rendered HTML, status and headers.
  - A host given a `RecordStream.Journal` replays a session's steps in a new browser; `replay: false` keeps a step or a session out.
  - `@telorun/playwright` exports the host contract and a session engine for writing a browser host.

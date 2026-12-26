# Changelog

## 0.3.0 - 2026-12-26
### Added
* `ERR_NETWORK_CONNECTION_LOST` is read as `ERR_PLAYWRIGHT_OUTCOME_UNKNOWN`, and a call that leaves the page as it is states `idempotent: true`, so the client's retry covers it.

## 0.2.0 - 2026-12-23
### Added
* New module `playwright-client`: drive a browser on another machine through a `PlaywrightClient.Host`, with every `playwright` operation from one import and no browser in the application.

  - An operation that changes the page is sent exactly once, whatever `retry` the `Http.Client` sets.

  - `timeout` bounds one call, a replay on the server included, with the operation's own `timeout` added.

  - `ERR_PLAYWRIGHT_HOST_UNREACHABLE`, `_HOST_REFUSED` and `_OUTCOME_UNKNOWN` tell a call that never ran from one that may have.

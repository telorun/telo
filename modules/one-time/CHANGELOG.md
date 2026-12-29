# Changelog

## 0.4.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.3.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.2.1 - 2026-11-29
### Fixed
* Reads the current instant from the kernel clock, so its expiries, leeways, wake times and stored timestamps follow TELO_HOST_CLOCK_START like the rest of the application.

## 0.2.0 - 2026-11-24
### Added
* New module: single-use links and typed codes over a durable key/value store. OneTime.Links and OneTime.Codes hold a set of tokens with an expiry and a waiting period before the same subject is issued another; OneTime.Issue, RedeemLink, RedeemCode and Revoke issue, open once, check a typed code with a bounded number of wrong guesses, and withdraw a token. A token can be bound to a holder, carries typed data to its redemption, and a refused issue or redemption is an outcome rather than an error. A failing store is ERR_ONE_TIME_STORE_UNAVAILABLE, a write that keeps losing the race is ERR_ONE_TIME_CONTENDED, and two sets claiming one name on one store are ONE_TIME_NAME_DUPLICATE at check and ERR_ONE_TIME_NAME_DUPLICATE at start.

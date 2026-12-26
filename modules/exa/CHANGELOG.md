# Changelog

## 0.14.0 - 2026-12-26
### Added
* `Exa` searches state `idempotent: true` beside their POST, so a search under a retry passes `telo check`.

## 0.13.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.11.0 - 2026-12-13
### Added
* The module re-exports the web-search contract's request and result shapes (`Query`, `Results`), so typing a search call needs no import of `web-search`.

## 0.10.0 - 2026-12-07
### Fixed
* Requires the next telo release, which its HTTP client dependency now needs: redirects are followed before success is judged and network failures carry declared codes.

## 0.9.0 - 2026-11-29
### Added
* The start of a recency window is computed from `clock.now`, so it reads the same instant as the rest of the expansion and follows a shifted clock under `TELO_HOST_CLOCK_START`.

## 0.8.3 - 2026-11-11
### Fixed
* The search engine's template body uses the built-in Telo.Sequence instead of the deprecated Run.Sequence, so using it no longer reports DEPRECATED_KIND.

## 0.8.2 - 2026-11-09
### Fixed
* `requires.telo` now holds the measured floor, raised to the highest floor among the workspace modules this module imports.

## 0.8.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.7.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.3.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.2.0 - 2026-09-30
### Added
* Web search through the Exa Search API. modules/exa implements the web search contract with no controller: it sends the query with highlights as the only contents, the country hint as userLocation, the recency hint as a start date and the configured moderation flag, returns each result's title, URL, highlights joined as snippet and publication date, and slices Exa's single list of at most 100 results with a cursor. An invalid key or a disabled feature is ERR_SEARCH_ACCESS_DENIED, 402 is ERR_SEARCH_QUOTA_EXCEEDED, 429 is ERR_SEARCH_RATE_LIMITED and any other failure ERR_SEARCH_FAILED.

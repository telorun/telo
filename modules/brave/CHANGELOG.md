# Changelog

## 0.14.0 - 2026-12-26
### Added
* Requires the next telo release, because the modules it imports now mark their retryable failures and repeated hazards.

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
* Web search through the Brave Search API. modules/brave implements the web search contract with no controller: it sends the query with Brave's country and search_lang codes where Brave has one, the recency hint as its freshness filter and the configured safe-search level, returns each web result's title, URL, description as snippet and page age as its date, and pages through Brave's ten offsets of 20 with a cursor issued while results remain on the page or Brave reports more. A rejected subscription token is ERR_SEARCH_ACCESS_DENIED, QUOTA_LIMITED is ERR_SEARCH_QUOTA_EXCEEDED, 429 is ERR_SEARCH_RATE_LIMITED and any other failure ERR_SEARCH_FAILED.

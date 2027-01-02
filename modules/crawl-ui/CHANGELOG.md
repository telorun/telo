# Changelog

## 0.7.0 - 2027-01-02
### Fixed
* Each page of `CrawlUi.SiteManager` draws one title; `SiteList` and `SiteDetail` draw it as the page's, so your page writes none.

## 0.6.0 - 2026-12-31
### Added
* The screens edit and show JSON and XML APIs: request bodies, formats and page links, and a preview takes requests.
  - The site form reads a page type as HTML, JSON or XML, and takes `mediaTypes`, `links` and `seeds.requests` with the body typed as JSON.
  - Previews take `requests`, show each page's request, format and excerpt, and `maxMarkupLength` is renamed `maxExcerptLength` in the API.
  - The site routes and screens open a stored definition they cannot read, answered as `unreadableDefinition`, so it can be corrected.
### Fixed
* The run and check panels of the crawl pages pass `telo check` where a run, a result or a failure may be absent.

## 0.5.0 - 2026-12-29
### Added
* Its screens and docs write page nodes as `ui` kinds (`Ui.Value`, `Ui.QueryView`, `Ui.NavigationPage`), so they need the `ui` release that declares them.

## 0.4.0 - 2026-12-26
### Added
* `CrawlUi.SiteManager` serves every crawl screen as one router to mount: the list at `/`, the form at `/-/new` and a site at `/{site}`, linked to each other.
* Requires the next telo release, because the modules it imports now mark their retryable failures and repeated hazards.

## 0.3.0 - 2026-12-23
### Added
* CrawlUi.Api serves the crawl over HTTP; CrawlUi.SiteList, SiteCreate and SiteDetail are its screens: a list, a short new-site form, and a site with a Manage tab and a two-box proposal form.
* Proposing a saved site from the manager keeps its `render`, so pages that need a browser are sampled rendered and the draft still renders them.

## 0.2.0 - 2026-12-21
### Added
* CrawlUi.Api serves the crawl's sites, runs and files as an HTTP API, and CrawlUi.Admin is an admin interface over them.

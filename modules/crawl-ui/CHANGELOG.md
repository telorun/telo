# Changelog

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

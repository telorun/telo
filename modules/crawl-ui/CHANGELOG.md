# Changelog

## 0.3.0 - 2026-12-23
### Added
* CrawlUi.Api serves the crawl over HTTP; CrawlUi.SiteList, SiteCreate and SiteDetail are its screens: a list, a short new-site form, and a site with a Manage tab and a two-box proposal form.
* Proposing a saved site from the manager keeps its `render`, so pages that need a browser are sampled rendered and the draft still renders them.

## 0.2.0 - 2026-12-21
### Added
* CrawlUi.Api serves the crawl's sites, runs and files as an HTTP API, and CrawlUi.Admin is an admin interface over them.

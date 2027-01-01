# Changelog

## 0.6.0 - 2026-12-31
### Added
* CrawlAi.SiteProposer proposes JSON and XML API sites as well as HTML ones, from an address and instructions alone.

  - Its page types can carry media types, namespaces and links, with JSON Pointer or XPath fields.
  - Samples show each page's media type and at most 50 of its links.
  - Breaking: a proposal's `maxMarkupLength` is now `maxExcerptLength`.

## 0.4.0 - 2026-12-26
### Added
* Requires the next telo release, because the modules it imports now mark their retryable failures and repeated hazards.

## 0.2.0 - 2026-12-21
### Added
* CrawlAi.SiteProposer proposes a Crawl.Site from a starting URL, and CrawlAi.LinkFilter decides which links to follow with a model.

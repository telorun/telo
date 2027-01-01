# Changelog

## 0.8.0 - 2026-12-31
### Added
* A crawl can read any API and format, hand whole files to handlers and send requests with a body; a saved `extract` now requires `kind`.
  - Any format is a page: `match.mediaTypes`, `extract` with any `Codec.Extraction`, and page type `links` building `Crawl.Request`s.
  - Handlers get whole file contents and `page.fileName`, `.link` and `.requestBody`; `maxBodyBytes` bounds every page.
  - A handler declaring no `record` is accepted beside a page type's `links` and is given none.
  - `seeds.requests` and `links` items with `body` send POSTs; saved sites and previews send them only with the crawler's `savedRequestBodies: true`.
  - Upgrade every worker before adding a site that sends bodies; `handled` now counts pages of every format and `identified` the rest.
  - A proposal's `repairs` now defaults to 4.
  - Proposal samples grow with the pages reached, and `CRAWL_PAGE_TYPE_UNSEEN` asks again about a kind of page the proposer was not shown.
  - Breaking: a proposer gets `previous.site` as a plain object: declare it `{ type: object }` instead of `Crawl.SiteDefinition`.
  - New codes: `ERR_CRAWL_PAGE_MALFORMED`, `ERR_CRAWL_LINKS_FAILED` and `CRAWL_REQUEST_BODY_NOT_ALLOWED`.
  - Breaking: `Crawl.ExtractionDefinition` is now `Crawl.HtmlExtractionDefinition`, `JsonExtractionDefinition` and `XmlExtractionDefinition`.
  - Breaking: a preview sample's `markup` is now `excerpt`, and `maxMarkupLength` is now `maxExcerptLength`.
  - `Crawl.GetSite` answers a stored definition it cannot read as `definition: null` with its members in `unreadableDefinition`, instead of `ERR_CRAWL_STORE_UNAVAILABLE`.
### Fixed
* A saved site too large or too costly to evaluate is refused or stopped instead of keeping the application busy, and a refusal says what is wrong as a full sentence.

  - Past its cost limit, `links.follow` or `match.when` of a saved site fails its page (`ERR_EVALUATION_LIMIT_EXCEEDED`).
  - A site of more than 256 KiB, 30,000 values or 5,000 expressions is refused with the issue `PREPARED_LIMIT_EXCEEDED`.
  - The answer refusing a saved site says what is wrong at its `pointer`, without the kind, name or tag that stood before it.

## 0.7.0 - 2026-12-29
### Added
* A site's credential goes to its client's origins only, and a destination the client's `egress` refuses fails the page at once.

  - A page, sitemap or robots.txt the client's `egress` refuses is `ERR_CRAWL_FETCH_FAILED` with `reason: egress`, dead-lettered on its first delivery.
  - Breaking: a site with a `credential` needs a client naming an origin, else it fails to start with `ERR_CRAWL_CREDENTIAL_ORIGINS_MISSING`; give that client `baseUrl` or `credentialOrigins`.
  - A site with a `credential` and no client at all is `CRAWL_CREDENTIAL_ORIGINS_MISSING` at `telo check`; a saved site naming no origin gets an issue at `/credential`.
  - A client of any kind counts, one setting its `baseUrl` in a `base:` included; one refusing the send for want of an origin fails the page with `reason: credential`.
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.6.0 - 2026-12-26
### Added
* Breaking: `ERR_CRAWL_FETCH_FAILED` carries `code: ERR_NETWORK_CONNECTION_LOST` for a lost connection that used to read `ERR_NETWORK_UNREACHABLE`; a handler matching only the latter misses it.
### Fixed
* Under `telo run --watch` an edit to a previewer or site proposal this module reads through its `previewer` or `proposal` field rebuilds what holds it.

## 0.5.0 - 2026-12-23
### Added
* A site's `render: { renderer, urls? }` loads matching pages with a renderer such as a browser.
  - A saved site names a renderer by a key of the crawler's `renderers`.
  - A render that ends at another URL is a redirect; `baseUrl` carries an address a script changed.
  - A failed render asks the client once: a download is recorded as a file, otherwise `ERR_CRAWL_RENDER_FAILED`.
### Fixed
* Forms and tables built on the crawl site and proposal shapes name every field and column in plain words, and each field's hint says what to type.

## 0.4.0 - 2026-12-21
### Added
* Crawl.Crawler is no longer a task: it is a wiring provider, and a site is stored and run through new kinds.
  - Break: write name:, sites: !ref <Alias>.sites and a Crawl.Site, then invoke Crawl.CrawlSite instead of running the crawler.
  - Crawl.Site, stored sites (Crawl.SaveSite, ListSites, GetSite) and Crawl.Worker with Crawl.StartRun, ListRuns and GetRun.
  - Per-site proxies, typed extraction, a link filter with remembered decisions and a file inventory (Crawl.ListFiles).
  - Failure and run history, and previews and proposals (Crawl.Preview, Crawl.ProposeSite).

## 0.3.0 - 2026-12-20
### Added
* Requires the telo release whose kernel-clock waits keep an application running; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME instead of ending mid-wait.
### Fixed
* Waits, timeouts and retries run on the application clock (ctx.clock), so a host stepping its time drives them, and housekeeping timers never keep a finished app alive.

## 0.2.0 - 2026-12-07
### Added
* New `crawl` module: `Crawl.Crawler` crawls a website from seed URLs and sitemaps until every in-scope page is covered, then returns the run's counts. It honours robots.txt per origin and a per-host delay and concurrency shared by every replica (a host that is busy reserves a deferred page its turn, so no worker waits), follows links within `scope` and `maxDepth`, holds every link, redirect, sitemap and entry to `scope` before any request, ends pages past `maxPages` at once, deduplicates normalized URLs per `run`, treats a redirect as a new frontier entry, recrawls with stored ETag / Last-Modified validators, and hands each page to a handler as a typed `Crawl.Page` (`page.document` is nullable only when `mediaTypes` lists a non-HTML type); `Crawl.FrontierEntry` is its frontier queue's message type, and its state is keyed by that queue's durable `name`. Each page is counted once, under its latest outcome. While it runs, `resources.<crawler>.status` holds the run's counts, updated with every page. Static checks `CRAWL_SEEDS_EMPTY`, `CRAWL_USER_AGENT_TOKEN_INVALID`, `CRAWL_FRONTIER_MESSAGE_TYPE_MISMATCH` and `CRAWL_FRONTIER_SHARED` each have an `ERR_` twin at creation; failures are `ERR_CRAWL_FETCH_FAILED`, `ERR_CRAWL_ROBOTS_UNREACHABLE` (a robots.txt that cannot be read: never cached, the page re-attempted under `retry`, then dead-lettered) and `ERR_CRAWL_STATE_UNAVAILABLE`.

# Crawl

Crawl websites on a schedule and hand every page to your own processing step. A `Crawl.Crawler` holds the wiring every site shares; each website is a `Crawl.Site` with its seeds, scope, depth, schedule and page types, or a `Crawl.SiteDefinition` saved at run time; a `Crawl.Worker` runs the sites in the background across any number of replicas, and `Crawl.CrawlSite` crawls one site in the calling process and returns the run's counts. An application holding only a `Crawl.RemoteCrawler` manages the sites another application crawls.

## Why use this

- **Polite by construction** — robots.txt is read once a day per host and every refused URL is skipped, and nothing is fetched from a host whose robots.txt cannot be read; a host gets the strictest pace any of the sites crawling it asks for, across every replica, and a host that is not ready yet reserves the page a later turn instead of holding a worker.
- **Stays in scope** — every link, redirect, sitemap and sitemap entry is held to the site's `scope`, so a robots.txt or sitemap listing another site sends no request there.
- **Scheduled and shared** — `schedule.every` makes a site due again; workers on several machines claim due sites, seed each run once and split its pages, and a run is recorded with its counts once nothing of it is left.
- **One page, one fetch** — URLs are normalized before they are queued (`?utm_…` and `#fragment` spellings are one page with a `Url.Normalize` that says so), and a URL is crawled once per run.
- **Cheap recrawls** — a run sends each page's stored ETag and Last-Modified; a 304, or a sitemap `lastmod` not after the last fetch, is `unchanged`, skips the handler and still covers the page's links. Editing a selector or a condition refetches every page in full.
- **Any format is a page** — a page type reads HTML, a JSON or XML API, a CSV or a PDF: its `extract` hands over one typed `record` whichever format it came from, `links` builds the next requests from ids and offsets with CEL, and a file's handler gets its whole content.
- **GraphQL and search endpoints** — a run starts from requests with a body and `links` pages through them; saved sites may send one only where the crawler allows it.
- **Typed end to end** — a page type's extraction is checked against the `record` its handler takes, its `links` against that record's fields, and `links.follow` and `match.when` against `Crawl.Page` and the link's `Telo.Url`, so `page.titel`, `record.articels` or a price read as text into a number is a `telo check` error.
- **Failures an admin can act on** — every run is kept with its counts and its failing pages grouped by cause (a gone page, a forbidden one, a field whose selector no longer matches, a body cut short, a handler's own error), each with a translatable message saying what to change and example pages with the link that led there; no body, credential or developer message is ever recorded.
- **Sites saved at run time, checked like declared ones** — `Crawl.SaveSite` judges a definition as `telo check` judges the same site declared — its conditions, its extraction against its handler's record, every key it names — against every running build of the crawler, and keeps it as an immutable revision runs use once activated; a run stays on the revision it started with.
- **Selectors checked on real pages** — `Crawl.Preview` fetches a definition's pages politely and answers each page's type and media type, the record read or why not, the links kept and an excerpt showing what selectors and pointers read, saving nothing.
- **Set up from the site itself** — `Crawl.ProposeSite` has a proposer (a model, or any operation of the contract) answer page types and link rules from sample pages, verifies each candidate on real pages, feeds the problems back, and saves only a passing one, as a draft for review.
- **Managed from another application** — a `Crawl.RemoteCrawler` saves, activates, starts and reads sites over the shared store, holding none of the crawler's handlers, credentials or keys.
- **A switch per site** — disabling a site stops its run at once, from any application sharing the store, and it stays off across deploys.
- **Links judged once** — a site's `links.filter` (a model, for instance) judges only the links the cheaper rules keep, each link's answer is remembered in the crawler's state so a revisited page costs no call, and `links.maxFilterCalls` bounds a run's calls exactly across replicas.
- **Script-built pages** — `render` names the URLs a renderer (a browser, or any operation of the contract) loads instead of the client, so a single-page application reaches the handler with its content; everything else stays a plain request, as does a download a renderer cannot load.
- **A route per site** — each site is fetched through the `Http.Client` it picks, with that client's proxy, TLS and headers, and its own credential in place of the client's, sent to that client's origins only; a destination the client's `egress` refuses fails the page at once; a failing proxy is recorded per site and client with what to change.
- **An inventory of linked files** — a response that is not HTML has its real type proven from its first 4 KiB and is kept per site with its size, name, the link that led to it and when it was seen, changed or went away; `Crawl.ListFiles` lists them by type.
- **Bounded** — `maxDepth`, `maxPages` (exact across replicas), `maxBodyBytes` and `maxLinksPerPage`; a file no page type reads is never read past its first 4 KiB.

## Kinds and shapes

| Name | What it is |
| --- | --- |
| `Crawl.Crawler` | The wiring every site of a crawler shares: frontier, state, site store, user agent, fetch settings, `timeout`, `retry` and the politeness floor. Never started or invoked. |
| `Crawl.Site` | One website: `seeds` (`urls`, `requests`, `sitemaps`), `scope`, `maxDepth`, `maxPages`, `politeness`, `links` (`selector`, `follow`, `filter`, `inputs`, `maxFilterCalls`), `credential`, `client`, `render` (`renderer`, `urls`), `schedule.every` and `pageTypes` (`match`, `extract`, `links`, `handler`). |
| `Crawl.Worker` | Runs a crawler's sites in the background: starts due runs, works the frontier, records finished runs. |
| `Crawl.CrawlSite` | Crawls one site (`inputs: { name }`) in the calling process and returns its `Crawl.RunCounts`. |
| `Crawl.StartRun` | Starts a site's run now (`{ name }` → `{ run }`) for the workers to work. |
| `Crawl.ListRuns` | A site's runs, newest first (`{ name, cursor?, limit? }` → `{ runs, total, next? }`). |
| `Crawl.GetRun` | One run of a site (`{ name, run }` → `Crawl.Run`). |
| `Crawl.ListFiles` | The files a site links to, newest first, by media type or range (`{ name, mediaTypes?, gone?, cursor?, limit? }` → `{ files, total, next? }`). |
| `Crawl.SetSiteEnabled` | Turns a site off or on (`{ actor, name, enabled }`); off stops its run at once. |
| `Crawl.SiteRegistry` | The abstract a site operation acts on; `Crawl.Crawler` and `Crawl.RemoteCrawler` implement it. |
| `Crawl.RemoteCrawler` | A crawler another application runs, reached through the shared site store: `name`, `sites`. |
| `Crawl.SaveSite` | Saves a `Crawl.SiteDefinition` as a new revision after judging it (`{ actor, site, expectedRevision? }` → `{ site, revision, changed }`). |
| `Crawl.ActivateSite` | Makes a saved revision the one runs use (`{ actor, name, revision }`). |
| `Crawl.DeleteSite` | Deletes a saved site with its revisions, runs and files (`{ name, expectedRevision? }`). |
| `Crawl.GetSite` | One site with a revision's definition (`unreadableDefinition` when it cannot be read as one), its current and last run, `review` and `issues` (`{ name, revision? }`). |
| `Crawl.ListSites` | The sites by name (`{ names?, cursor?, limit? }` → `{ sites, total, next? }`). |
| `Crawl.ListRevisions` | A site's revisions, newest first (`{ name, revisions?, cursor?, limit? }` → `{ revisions, total, next? }`), or only the numbers asked for. |
| `Crawl.GetCatalog` | The handler, link filter, credential, client, renderer and proposer keys the running crawler offers saved sites. |
| `Crawl.Preview` | Tries a definition on real pages, writing nothing (`{ site, samples?, urls?, requests?, maxExcerptLength? }` → `{ findings, handlers, samples }`). |
| `Crawl.StartPreview`, `Crawl.GetPreview`, `Crawl.ListPreviews` | A preview queued for the workers (`→ { preview }`), read by id, listed per site. |
| `Crawl.ProposeSite` | Has a proposer set a site up, verified, and saves it as a draft (`{ actor, proposer, site, instructions, handlers, samples?, maxExcerptLength?, repairs? }` → `{ name, revision, review, verification }`). |
| `Crawl.StartProposal`, `Crawl.GetProposal`, `Crawl.ListProposals` | A proposal queued for the workers (`→ { proposal }`), one per site at a time, read by id, listed. |
| `Crawl.SiteDefinition` | A site as saved at run time, naming the crawler's handlers, filters, credentials, clients and renderers by key; built from `Crawl.Seeds`, `Scope`, `Politeness`, `Schedule`, `Review`, `PageTypeDefinition`, `PageTypeMatch`, `HtmlExtractionDefinition`, `JsonExtractionDefinition`, `XmlExtractionDefinition`, `LinkRulesDefinition` (its `links`), `LinkFilterInputs`. |
| `Crawl.SiteSummary`, `Crawl.Revision`, `Crawl.Issue`, `Crawl.HandlerRecords`, `Crawl.ReviewReasons`, `Crawl.PreviewSample`, `Crawl.PreviewRequest`, `Crawl.ProposalRequest`, `Crawl.RequestFailure` | What the site operations answer, and what a proposer exchanges. |
| `Crawl.PreviewInput`, `Crawl.PreviewResult` | What a preview takes and what it found. |
| `Crawl.ProposalInput`, `Crawl.ProposalSite` | What a proposal is asked, and the part of the site its caller fixes (`site`). |
| `Crawl.Page` | What a page type's handler receives as `page`: `id`, `site`, `pageType`, `run`, `url`, `status`, `headers`, `mediaType`, `body`, `document`, `fileName`, `link`, `requestBody`, `depth`, `referrer`, `fetchedAt`. |
| `Crawl.Request` | An item a page type's `links` builds: `url`, `text`, and for a POST `body` and `contentType`. |
| `Crawl.SeedRequest`, `Crawl.RequestBody` | A request with a body a run starts from (`seeds.requests`), and what a body is: text, or an object or list. |
| `Crawl.RunCounts` | A run's counts: one per outcome, `extracted`, `linksFollowed`, `filterCalls`, `filterCacheHits`, `filterLimited`, `newFiles` and `crawled`. |
| `Crawl.File` | A file a site links to: `url`, `mediaType`, `size`, `fileName`, `lastModified`, `referrer`, `link`, `firstSeenAt`, `lastSeenAt`, `lastRun`, `changedAt`, `goneAt`. |
| `Crawl.Run` | A run: `run`, `revision`, `outcome`, `startedAt`, `finishedAt`, `counts`, `failures`. |
| `Crawl.Failure` | A failure group: `code`, its subject (`pageType`, `field`, `handler`, `status`, `reason`, `causeCode`), `pages`, `displayMessage`, `data` and `examples`. |
| `Crawl.Actor` | Who made a change: `{ kind: user \| system, id }`. |
| `Crawl.FrontierEntry` | The message type of the frontier queue: `site`, `run`, `type`, `url`, `depth`, `referrer`, `lastmod`, `link`. |
| `Crawl.Link` | A link as a page offered it: `url`, `text`, `rel`, `nofollow`. |
| `Crawl.SiteStore` | Durable storage for crawled sites: settings and revisions, schedule and claims, run history with counts and failure groups, the files a site links to, published catalogs and preview and proposal requests. `crawl-sqlite` and `crawl-postgres` export a ready one as `sites`. |

## Example

Crawl a catalogue every six hours and store each product's name and price, on one SQLite file:

```yaml
kind: Telo.Application
metadata: { name: CatalogueProducts, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@<version>
  CrawlSqlite: oci://ghcr.io/telorun/crawl-sqlite@<version>
  Html: oci://ghcr.io/telorun/html@<version>
  SQLite: oci://ghcr.io/telorun/sqlite@<version>
  Sql: oci://ghcr.io/telorun/sql@<version>
targets:
  - !ref CrawlSqlite.stack
  - !ref schema
  - !ref worker
variables:
  database: { env: PRODUCTS_DB, type: string, x-telo-type: Telo.HostPath, default: ./products.db }
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.database"
---
kind: SQLite.Table
metadata: { name: products }
table: products
columns:
  url: { type: text, primaryKey: true }
  name: { type: text, nullable: false }
  price: { type: real, nullable: false }
---
kind: SQLite.Schema
metadata: { name: schema }
connection: !ref db
tables: [!ref products]
---
kind: Crawl.Crawler
metadata: { name: crawler }
name: catalogue
frontier: !ref CrawlSqlite.frontier
state: !ref CrawlSqlite.state
sites: !ref CrawlSqlite.sites
userAgent: AcmeIndexer/1.0 (+https://indexer.acme.example/bot)
timeout: 1m
retry: { attempts: 3 }
---
kind: Crawl.Site
metadata: { name: shop }
crawler: !ref crawler
name: shop
seeds: { urls: ["https://shop.acme.example/"], sitemapsFromRobots: true }
scope: { exclude: ["/(cart|account|search)(/|$)"] }
maxDepth: 4
maxPages: 5000
politeness: { delay: 2s }
schedule: { every: 6h }
links: { follow: !cel "!('sort' in link.query)" }
pageTypes:
  - name: product
    match: { urls: ["/p/"] }
    extract:
      kind: Html.Extraction
      fields: { name: { selector: h1, type: text }, price: { selector: ".price", type: number } }
    handler:
      kind: Telo.Sequence
      inputType:
        kind: Telo.JsonSchema
        schema:
          type: object
          required: [record, page]
          properties:
            record: { type: object, required: [name, price], properties: { name: { type: string }, price: { type: number } } }
            page: { $ref: "telo:Crawl/Page" }
      steps:
        - name: save
          invoke: { kind: Sql.Command, connection: !ref db }
          inputs:
            sql: !sql >-
              INSERT INTO products (url, name, price)
              VALUES (${{ string(inputs.page.url) }}, ${{ inputs.record.name }}, ${{ inputs.record.price }})
              ON CONFLICT (url) DO UPDATE SET name = excluded.name, price = excluded.price
---
kind: Crawl.Worker
metadata: { name: worker }
crawler: !ref crawler
```

Every other page is still worked and its links followed. A site served by an API is crawled the same way, its links built from what it answers: see [An archive of an API](docs/crawler.md#an-archive-of-an-api). To crawl once and exit instead, replace the worker with a named `Crawl.CrawlSite` and list `- invoke: !ref crawlShop` with `inputs: { name: shop }` in `targets:`.

See [The crawler and its sites](docs/crawler.md) for every key, the outcomes, scheduling and how replicas cooperate, [The link filter](docs/link-filter.md) for judging links and remembering the answers, [Routes and proxies](docs/routes.md) for the client and credential each site is fetched with, [Files](docs/files.md) for the inventory of linked files, [Saved sites](docs/saved-sites.md) for sites saved at run time, their revisions and review, [Previewing a site](docs/preview.md) and [Proposing a site](docs/proposals.md) for trying a definition on real pages and having one proposed, [Two applications](docs/two-applications.md) for managing sites from an application that does not crawl, [Failures and run history](docs/failures.md) for every failure code and what it tells an admin to change, and [the site store contract](docs/store-contract.md) for what a storage backend implements.

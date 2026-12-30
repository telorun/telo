# Two applications

The application that crawls scales by replicas and holds everything a crawl runs: handlers, credentials, clients and their proxies, model keys, the frontier. The application people manage sites from holds none of it. Both share the site store's database: the crawler application declares a `Crawl.Crawler`, the managing one a `Crawl.RemoteCrawler` of the same `name`.

The crawler application:

```yaml
kind: Telo.Application
metadata: { name: SiteCrawler, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@<version>
  CrawlPostgres:
    source: oci://ghcr.io/telorun/crawl-postgres@<version>
    resources: { connection: !ref db }
  Postgres: oci://ghcr.io/telorun/postgres@<version>
  Console: oci://ghcr.io/telorun/console@<version>
needs:
  databaseAccess: { kind: Postgres.DatabaseAccess, env: { url: DATABASE_URL } }
targets:
  - !ref CrawlPostgres.stack
  - !ref worker
---
kind: Postgres.Connection
metadata: { name: db }
access: !ref databaseAccess
---
kind: Crawl.Crawler
metadata: { name: crawler }
name: shops
frontier: !ref CrawlPostgres.frontier
state: !ref CrawlPostgres.state
sites: !ref CrawlPostgres.sites
userAgent: AcmeIndexer/1.0 (+https://indexer.acme.example/bot)
timeout: 1m
retry: { attempts: 3 }
handlers:
  article: !ref saveArticle
---
kind: Telo.Sequence
metadata: { name: saveArticle }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [record, page]
    properties:
      record: { type: object, required: [title], properties: { title: { type: string } } }
      page: { $ref: "telo:Crawl/Page" }
steps:
  - name: write
    invoke: { kind: Console.WriteLine }
    inputs:
      output: !interpolate "${{ inputs.page.site.name }} article: ${{ inputs.record.title }}"
---
kind: Crawl.Worker
metadata: { name: worker }
crawler: !ref crawler
```

The managing application names the crawler and shares its database. The store's table belongs to the crawler application, which alone targets `CrawlPostgres.stack`; boot it first, since until it has created the table the managing application's calls fail with `ERR_CRAWL_STORE_UNAVAILABLE` and `reason: tableMissing`.

```yaml
kind: Telo.Application
metadata: { name: SiteManager, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@<version>
  CrawlPostgres:
    source: oci://ghcr.io/telorun/crawl-postgres@<version>
    resources: { connection: !ref db }
  Postgres: oci://ghcr.io/telorun/postgres@<version>
needs:
  databaseAccess: { kind: Postgres.DatabaseAccess, env: { url: DATABASE_URL } }
targets:
  - !ref operate
---
kind: Postgres.Connection
metadata: { name: db }
access: !ref databaseAccess
---
kind: Crawl.RemoteCrawler
metadata: { name: crawler }
name: shops
sites: !ref CrawlPostgres.sites
---
kind: Telo.Sequence
metadata: { name: operate }
steps:
  - name: save
    invoke: { kind: Crawl.SaveSite, crawler: !ref crawler }
    inputs:
      actor: { kind: system, id: onboarding }
      site:
        name: blog
        seeds: { urls: ["https://blog.acme.example/"] }
        pageTypes:
          - { name: post, extract: { kind: Html.Extraction, fields: { title: { selector: h1, type: text } } }, handler: article }
  - name: activate
    invoke: { kind: Crawl.ActivateSite, crawler: !ref crawler }
    inputs: { actor: { kind: system, id: onboarding }, name: blog, revision: !cel "steps.save.result.revision" }
```

## What each takes

`Crawl.RemoteCrawler` declares only `name` and `sites`. Every site operation acts on the `Crawl.SiteRegistry` abstract both kinds implement — `SaveSite`, `ActivateSite`, `SetSiteEnabled`, `DeleteSite`, `StartRun`, `GetSite`, `ListSites`, `ListRevisions`, `ListRuns`, `GetRun`, `GetCatalog` and the queued requests `StartPreview`, `GetPreview`, `ListPreviews`, `StartProposal`, `GetProposal`, `ListProposals` take either, a crawler application's workers running the requests. What fetches — `Crawl.CrawlSite`, `Crawl.Worker`, `Crawl.Preview`, `Crawl.ProposeSite` and a `Crawl.Site`'s `crawler` — takes a `Crawl.Crawler`; a remote crawler there is `REFERENCE_KIND_MISMATCH`. Two registries of one application naming one `name` on one store are `CRAWL_NAME_DUPLICATE` (at run, `ERR_CRAWL_NAME_DUPLICATE`), whichever kinds they are. A remote crawler runs nothing. `Crawl.StartRun` refuses a site another application declares with `ERR_CRAWL_SITE_NOT_ACTIVE` (`reason: declaredElsewhere`) before it answers that site's run in progress.

Both applications may run in one process or two: an `App.Instance` of the crawler application under `isolation: none` starts its worker and crawls saved sites as under `isolation: process`, the two sharing only the store. A test keeps `isolation: process`, so a crawler application that hangs or crashes ends alone, as deployed.

The managing application's `telo check` needs none of the crawler's secrets and checks a literal saved site for its shape only, since the keys it names are the other application's.

## The catalog

Each build of the crawler publishes what it offers saved sites into the site store — its **catalog**: the keys of `handlers`, `linkFilters`, `credentials`, `clients`, `renderers` and `proposers`, each handler's and filter's input and output contract, `savedRequestBodies`, the digest of the `Crawl.SiteDefinition` schema and the `crawl` version it runs. Its digest names the build. A `Crawl.Worker` publishes it at every pass and `Crawl.CrawlSite` while it drains; it is a lease lapsing 30 s after its last renewal, renewed only once less than half is left, so the writes do not grow with the replicas.

A saved site is judged against **every live catalog, plus this process's own crawler's** when it runs one; with none live, against the latest published. The first build that refuses it names itself in each issue's message, `(build 3f9a1c2b7d40, crawl 0.3.0) 'article' is not a key of the crawler's handlers (page)`. So during a rollout a key one live build lacks is refused until that build's catalog lapses, and an already saved site naming it reads `invalid` with the issue at its pointer. Verdicts are remembered per definition and catalog.

With no catalog ever published — the crawler application has never run against the store — `SaveSite` and `GetCatalog` fail with `ERR_CRAWL_CATALOG_UNAVAILABLE` (`reason: none`): start the crawler application, then save again; `GetSite` and `ListSites` then judge nothing. A catalog of a newer crawl than this application's is the same code with `reason: unreadable`: upgrade this application's crawl module.

**`Crawl.GetCatalog`** (`{}`) answers the keys every judging catalog holds — `handlers` (each with the JSON Schema of the `record` its input takes, or null), `linkFilters`, `credentials`, `clients`, `renderers`, `proposers` — for a form to offer as choices.

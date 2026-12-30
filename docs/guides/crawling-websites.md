---
description: "Crawl a changing list of websites and APIs: a crawler as wiring, sites declared or saved at run time, typed extraction from HTML, JSON and XML, link filtering and AI site setup, proxies, files, run history and admin screens."
---

# Crawling websites

You have a list of websites to read, and the list changes. An operator adds a
shop in a screen, a script adds a blog, each site is recrawled at its own pace,
each has pages worth reading and pages that are noise, and one of them must be
fetched through a proxy. This guide builds that up from one site fixed in a
manifest to sites saved while the application runs, set up by a model and
managed from a second application.

Every manifest below is checked by `telo check`. Imports are written with
`<version>`: take each module's version and pin from the hub.

## A crawler is wiring, a site is its own resource

A `Crawl.Crawler` holds what every site shares: where the queue of pages to
visit lives, the user agent, timeouts and retries, politeness, the handlers,
clients and credentials a site may name. It crawls nothing by itself and is
never listed in `targets:`. Each website is a `Crawl.Site` naming the crawler,
and crawling one is an invoke of `Crawl.CrawlSite`.

```yaml
kind: Telo.Application
metadata: { name: ShopTitles, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@<version>
  CrawlSqlite:
    source: oci://ghcr.io/telorun/crawl-sqlite@<version>
    needs: { store: !ref store }
  Console: oci://ghcr.io/telorun/console@<version>
  Html: oci://ghcr.io/telorun/html@<version>
needs: { store: { kind: Telo.DurableDirectory } }
targets:
  - !ref CrawlSqlite.stack
  - invoke: { kind: Crawl.CrawlSite, crawler: !ref shop }
    inputs: { name: shop }
---
kind: Crawl.Crawler
metadata: { name: shop }
name: shop
frontier: !ref CrawlSqlite.frontier
state: !ref CrawlSqlite.state
sites: !ref CrawlSqlite.sites
userAgent: AcmeIndexer/1.0 (+https://indexer.acme.example/bot)
timeout: 1m
retry: { attempts: 3 }
---
kind: Crawl.Site
metadata: { name: shopSite }
crawler: !ref shop
name: shop
seeds: { urls: ["https://shop.acme.example/"], sitemapsFromRobots: true }
scope: { exclude: ["/(cart|account)(/|$)"] }
maxDepth: 4
politeness: { delay: 2s }
links: { follow: !cel "!('sort' in link.query)" }
pageTypes:
  - name: product
    match: { urls: ["/p/"] }
    extract:
      kind: Html.Extraction
      fields:
        name: { selector: h1, type: text }
        price: { selector: ".price", type: number }
    handler: !ref printProduct
  - { name: other, match: {} }
---
kind: Telo.Sequence
metadata: { name: printProduct }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [record, page]
    properties:
      record: { type: object, required: [name, price], properties: { name: { type: string }, price: { type: number } } }
      page: { $ref: "telo:Crawl/Page" }
steps:
  - name: write
    invoke: { kind: Console.WriteLine }
    inputs:
      output: !interpolate "${{ inputs.record.name }} costs ${{ inputs.record.price }} (${{ inputs.page.url }})"
```

Three things to notice.

- `crawl-sqlite` (or `crawl-postgres`) supplies the `frontier`, `state` and
  `sites` the crawler wires together, and its `stack` creates their tables.
- A site lists **page types**, an ordered list where the first match wins. A
  page type's `match` takes `urls` patterns, a CSS `selector` and a `when`
  condition; an empty `match` matches every page of the format its `extract` reads, HTML without one.
- HTML is always a page. Any other response (JSON, XML, a PDF, a spreadsheet)
  is a page when a page type reads its media type (see
  [Crawling an API](#crawling-an-api)); otherwise it is identified and recorded
  as a file (see [Files](#files-a-site-links-to)).

### Typed extraction

A page type with an `extract` (here an `Html.Extraction`) hands its handler a
typed `record` beside the `page`. The handler's `inputType` says which record it takes, and
`telo check` holds the extraction's fields to it: a handler requiring a `price`
number that the extraction does not extract, or extracts as text, is refused
before the app runs, with the field's position. A page type with a handler and
no extraction needs only `page`.

A delivery is at least once, so a handler writes by `page.id` rather than
appending.

## Crawling an API

Many sites serve an empty HTML shell and publish their content through an API.
The same crawler reads it. `extract` takes `Json.Extraction` (fields named by
JSON Pointer) or `Xml.Extraction` (by XPath) as well as `Html.Extraction`, so a
page type over JSON needs no media type of its own: the extraction says what it
reads. A handler takes the same typed `record` whichever format it came from.

An API answers ids and offsets, not anchors. A page type's `links` is a CEL list
over `page` and `record` building the next requests: an address, or
`{ url, text, body }`. A request with a `body` is a POST, which is how a GraphQL
API is read.

```yaml
kind: Telo.Application
metadata: { name: RecordsArchive, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@<version>
  CrawlSqlite:
    source: oci://ghcr.io/telorun/crawl-sqlite@<version>
    needs: { store: !ref store }
  Json: oci://ghcr.io/telorun/json@<version>
  Xml: oci://ghcr.io/telorun/xml@<version>
  BlobFs: oci://ghcr.io/telorun/blob-fs@<version>
needs: { store: { kind: Telo.DurableDirectory } }
variables: { archive: { env: ARCHIVE_DIR, type: string, x-telo-type: Telo.HostPath } }
targets: [!ref CrawlSqlite.stack, !ref worker]
---
kind: BlobFs.Store
metadata: { name: archive }
root: !cel "variables.archive"
---
kind: Crawl.Crawler
metadata: { name: crawler }
name: records
frontier: !ref CrawlSqlite.frontier
state: !ref CrawlSqlite.state
sites: !ref CrawlSqlite.sites
userAgent: AcmeArchive/1.0 (+https://acme.example/bot)
maxBodyBytes: 52428800
timeout: 2m
retry: { attempts: 3 }
---
kind: Crawl.Site
metadata: { name: records }
crawler: !ref crawler
name: records
seeds:
  urls:
    - https://records.acme.example/api/menu/1/articles?limit=20&offset=0
    - https://records.acme.example/notices.xml
  requests:
    - url: https://records.acme.example/graphql
      body: { query: "{ products { id } }" }
schedule: { every: 24h }
pageTypes:
  - name: articleList
    match: { urls: ["/api/menu/[0-9]+/articles"] }
    extract:
      kind: Json.Extraction
      fields:
        limit: { pointer: /limit, type: integer }
        offset: { pointer: /offset, type: integer }
        total: { pointer: /total, type: integer }
        articles: { pointer: /articles, many: true, fields: { id: { pointer: /id, type: text } } }
    # The first page names every other one, so a listing costs one level of depth.
    links: !cel >-
      record.articles.map(a, '/api/articles/' + a.id)
      + (record.offset == 0
        ? range((record.total - 1) / record.limit).map(i, '?limit=' + string(record.limit) + '&offset=' + string((i + 1) * record.limit))
        : [])
  - name: article
    match: { urls: ["/api/articles/[0-9]+$"] }
    extract:
      kind: Json.Extraction
      fields:
        attachments:
          pointer: /attachments
          many: true
          nullable: true
          fields: { id: { pointer: /id, type: text }, name: { pointer: /name, type: text } }
    links: !cel >-
      record.attachments == null ? []
        : record.attachments.map(f, {'url': '/api/attachments/' + f.id, 'text': f.name})
    handler: !ref saveContent
  - { name: attachment, match: { urls: ["/api/attachments/"], mediaTypes: ["*/*"] }, handler: !ref saveContent }
  - name: notices
    match: { urls: ["/notices\\.xml$"] }
    extract:
      kind: Xml.Extraction
      namespaces: { n: "urn:acme:notices" }
      fields: { articles: { select: "/n:notices/n:notice/@article", type: text, many: true } }
    links: !cel "record.articles.map(id, '/api/articles/' + id)"
  - name: catalogue
    match: { urls: ["/graphql$"] }
    extract:
      kind: Json.Extraction
      fields: { products: { pointer: /data/products, many: true, fields: { id: { pointer: /id, type: text } } } }
    links: !cel "record.products.map(p, '/api/products/' + p.id)"
  - { name: product, match: { urls: ["/api/products/"], mediaTypes: [application/json] }, handler: !ref saveContent }
---
kind: Telo.Sequence
metadata: { name: saveContent }
inputType:
  kind: Telo.JsonSchema
  schema: { type: object, required: [page], properties: { page: { $ref: "telo:Crawl/Page" } } }
steps:
  - name: save
    invoke: { kind: BlobFs.Put, store: !ref archive }
    inputs:
      key: !cel "'records' + inputs.page.url.path"
      content: !cel "inputs.page.body"
      contentType: !cel "inputs.page.mediaType"
---
kind: Crawl.Worker
metadata: { name: worker }
crawler: !ref crawler
```

- **Lists.** A `many: true` field needs its list to be there, so an API that
  renames it fails visibly instead of ending the crawl at its first page. Each
  next page costs a level of `maxDepth`; name them all from the first, as above,
  or leave `maxDepth` out and bound the run with `scope` and `maxPages`.
- **Attachments and other files.** A page type reading a file's media type hands
  its handler the whole content as `page.body`, with `page.mediaType`,
  `page.fileName` and the `page.link` it was reached by. There is no separate
  download step, and the file stays in the [inventory](#files-a-site-links-to).
  `maxBodyBytes` bounds it.
- **Request bodies.** `seeds.requests` names the requests with a body a run
  starts from. An object or list is sent as JSON, or as a form when
  `contentType` says so; text is sent as written. A body is part of the page's
  identity, so two bodies at one address are two pages; `page.requestBody` tells
  a handler which it got. Send a body only to read: delivery is at least once,
  so a request may be repeated.
- **Asking for the format.** A page type with `match.urls` that reads something
  other than HTML also asks for it in `Accept`, which is what an API that
  answers HTML to browsers needs. JSON served as `text/plain` is read when the
  page type says `mediaTypes: [text/plain]`.

### Saved and proposed API sites

A [saved site](#sites-saved-while-the-app-runs) writes all of this as data:
`extract` with its `kind` (`Html.Extraction`, `Json.Extraction` or
`Xml.Extraction`), and `links` as CEL text. It sends no request body unless the
crawler sets `savedRequestBodies: true`, and its `links` then post only to the
addresses its `seeds.requests` name. A saved site can carry a stored credential,
so [give it a read-only one](./untrusted-input.md#request-bodies-of-saved-sites).

`Crawl.ProposeSite` takes an API's address as its seed and proposes JSON and XML
page types with their `links`. An API that answers bare ids does not say what
address an id has, so put it in the instructions: "every article's title and
attachments; an article is at /api/articles/<id>". Test a draft with
`Crawl.Preview`, whose `excerpt` shows a JSON answer with its keys and nesting,
long lists cut short.

## Sites saved while the app runs

A site written in a manifest changes with a deploy. To let people add and edit
sites in a running application, the same site has a second spelling, a
`Crawl.SiteDefinition`: plain data that names the crawler's handlers, filters,
clients and credentials by **key** instead of holding them. The crawler lists
those keys; the site names one:

```yaml
kind: Crawl.Crawler
metadata: { name: crawler }
name: shops
# frontier, state, sites, userAgent ...
handlers: { article: !ref saveArticle }
clients: { residential: { kind: Http.Client } }
```

`Crawl.SaveSite` stores a definition as an immutable revision. It is a draft
until `Crawl.ActivateSite` makes it the revision runs use, so an operator can
save, preview, and roll back to an older revision by activating it. A save
without `expectedRevision` only creates a site; with it, the save lands only if
nobody saved in between (`ERR_CRAWL_REVISION_CONFLICT`).

A saved site is judged **when it is saved**, as `telo check` judges a declared
one: a handler that is not a key of the crawler's `handlers`, a condition
reading `page.titel`, or an extraction field the handler's `record` cannot
take is refused as `ERR_CRAWL_SITE_INVALID`, with each finding at its pointer
into the definition. The site's `review` then keeps telling an admin what needs
attention: a `draft` waiting to be activated, an `invalid` site, or an
`extractionFailing` one whose pages mostly fail extraction.

A site's `name` is its identity: a name is one site whether it is declared or
saved. While an application declaring a site runs, no application can activate
or delete it, and the declaring one cannot save it either; another application
saves drafts only.

### Previewing a draft

`Crawl.Preview` runs a draft on a few real pages and writes nothing: for each
sample it answers the page type that matched, the extracted `record` or the
error, the links followed and dropped, and an `excerpt` of the response: reduced
markup for HTML, shortened JSON, other text as sent. `samples: 3` samples pages
from the seeds; `urls` previews pages you name.

## Two applications

The application that crawls scales by replicas and holds secrets: handlers,
credentials, proxies, model keys. The people who manage sites must not need
them. So the managing application declares a `Crawl.RemoteCrawler` instead,
with only the crawler's `name` and the shared `sites` store, and every site
operation works through it.

The crawler application, with a worker that runs every due site, a model
filtering links and proposing sites, proxies and a credential:

```yaml
kind: Telo.Application
metadata: { name: SiteIndexer, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@<version>
  CrawlPostgres:
    source: oci://ghcr.io/telorun/crawl-postgres@<version>
    resources: { connection: !ref db }
  CrawlAi: oci://ghcr.io/telorun/crawl-ai@<version>
  Postgres: oci://ghcr.io/telorun/postgres@<version>
  Html: oci://ghcr.io/telorun/html@<version>
  Console: oci://ghcr.io/telorun/console@<version>
  Http: oci://ghcr.io/telorun/http-client@<version>
  OpenAI: oci://ghcr.io/telorun/openai@<version>
needs:
  databaseAccess: { kind: Postgres.DatabaseAccess, env: { url: DATABASE_URL } }
secrets:
  openaiKey: { env: OPENAI_API_KEY, type: string }
  partnerKey: { env: PARTNER_API_KEY, type: string }
  proxyPassword: { env: PROXY_PASSWORD, type: string }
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
concurrency: 4
timeout: 1m
retry: { attempts: 3 }
politeness: { delay: 1s, concurrency: 2 }
runHistoryLimit: 30
fetch:
  client:
    kind: Http.Client
    proxy: { url: "http://proxy.acme.internal:3128", noProxy: ["*.acme.internal"] }
clients:
  direct: { kind: Http.Client }
  residential:
    kind: Http.Client
    credentialOrigins: ["https://blog.acme.example"]
    proxy:
      url: https://gw.proxyvendor.example:8443
      username: acme
      password: !cel "secrets.proxyPassword"
credentials:
  partner: { kind: Http.ApiKeyHeader, header: x-partner-key, key: !cel "secrets.partnerKey" }
handlers:
  product: !ref saveProduct
  article: !ref saveArticle
linkFilters:
  noise: !ref noiseFilter
proposers:
  openai:
    kind: CrawlAi.SiteProposer
    retry: { attempts: 2 }
    model: !ref model
---
kind: OpenAI.ChatModel
metadata: { name: model }
model: gpt-4o-mini
request:
  kind: Http.Request
  client:
    kind: OpenAI.Client
    credential: { kind: Http.BearerToken, token: !cel "secrets.openaiKey" }
options: { maxTokens: 8192 }
---
kind: CrawlAi.LinkFilter
metadata: { name: noiseFilter }
retry: { attempts: 3 }
model: !ref model
---
kind: Crawl.Worker
metadata: { name: worker }
crawler: !ref crawler
---
kind: Telo.Sequence
metadata: { name: saveProduct }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [record, page]
    properties:
      record: { type: object, required: [name, price], properties: { name: { type: string }, price: { type: number } } }
      page: { $ref: "telo:Crawl/Page" }
steps:
  - name: write
    invoke: { kind: Console.WriteLine }
    inputs:
      output: !interpolate "${{ inputs.page.site.name }}: ${{ inputs.record.name }} at ${{ inputs.record.price }}"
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
kind: Crawl.Site
metadata: { name: shopSite }
crawler: !ref crawler
name: shop
seeds: { urls: ["https://shop.acme.example/"], sitemapsFromRobots: true }
scope: { include: ["^https://shop\\.acme\\.example/"], exclude: ["/(cart|account)(/|$)"] }
maxDepth: 4
maxPages: 5000
schedule: { every: 6h }
review: { maxExtractionFailureRatio: 0.2 }
client: { kind: Http.Client, proxy: { url: "http://eu.proxy.acme.internal:3128" } }
links:
  selector: "main a[href]"
  follow: !cel "!('sort' in link.query)"
  filter: !ref noiseFilter
  inputs: { instructions: "Follow product and category pages; skip tags, pagination past page 3 and legal pages." }
  maxFilterCalls: 500
pageTypes:
  - name: product
    match: { urls: ["/p/"], when: !cel "page.depth > 0" }
    extract:
      kind: Html.Extraction
      fields: { name: { selector: h1, type: text }, price: { selector: ".price", type: number } }
    handler: !ref saveProduct
  - { name: other, match: {} }
```

The managing application shares the database and the crawler's `name`. The
site table belongs to the crawler application, the only one targeting
`CrawlPostgres.stack`, so boot it first: until it has created the table, the
managing application's calls fail with `ERR_CRAWL_STORE_UNAVAILABLE`
(`reason: tableMissing`). It mounts `CrawlUi.Api` over the remote crawler and serves the crawl screens as
one router; the API sits behind sign-in and a policy, so each write is attributed to
the signed-in user:

```yaml
kind: Telo.Application
metadata: { name: SiteManager, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@<version>
  CrawlPostgres:
    source: oci://ghcr.io/telorun/crawl-postgres@<version>
    resources: { connection: !ref db }
  CrawlUi: oci://ghcr.io/telorun/crawl-ui@<version>
  Postgres: oci://ghcr.io/telorun/postgres@<version>
  HttpServer: oci://ghcr.io/telorun/http-server@<version>
  Ui: oci://ghcr.io/telorun/ui@<version>
  UiReact: oci://ghcr.io/telorun/ui-react@<version>
  AuthBasic: oci://ghcr.io/telorun/auth-basic@<version>
  Identity: oci://ghcr.io/telorun/identity@<version>
  Crypto: oci://ghcr.io/telorun/crypto@<version>
  Authz: oci://ghcr.io/telorun/authz@<version>
needs:
  databaseAccess: { kind: Postgres.DatabaseAccess, env: { url: DATABASE_URL } }
secrets: { adaHash: { env: ADA_PASSWORD_HASH, type: string } }
ports: { http: { env: PORT, default: 8080, protocol: http } }
targets:
  - !ref server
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
kind: CrawlUi.Api
metadata: { name: crawlApi }
crawler: !ref crawler
---
kind: AuthBasic.Verifier
metadata: { name: basic }
realm: Sites
passwords:
  kind: Identity.PasswordVerifier
  hasher: { kind: Crypto.PasswordHash, algorithm: bcrypt }
  lookups:
    - kind: Identity.DeclaredUsers
      users:
        ada: { passwordHash: !cel "secrets.adaHash" }
---
kind: Authz.CelPolicy
metadata: { name: access }
rules:
  - when: !cel "principal != null && action.startsWith('GET ')"
  - when: !cel "principal != null && principal.subject == 'ada'"
---
kind: HttpServer.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - path: /api/crawl
    mount: !ref crawlApi
    authentication:
      verifiers: [{ verifier: !ref basic, from: { kind: HttpServer.FromBasic } }]
    authorization:
      policy: !ref access
      inputs: { action: !cel "request.method + ' ' + request.path" }
  - path: /
    mount: !ref app
    authentication:
      verifiers: [{ verifier: !ref basic, from: { kind: HttpServer.FromBasic } }]
---
kind: CrawlUi.SiteManager
metadata: { name: sites }
api: !ref crawlApi
basePath: /api/crawl
---
kind: UiReact.App
metadata: { name: app }
title: Sites
theme: !ref UiReact.defaultTheme
router: !ref sites
```

Each build of the crawler publishes a **catalog** into the store, the keys it
offers saved sites and the contract each handler takes. The managing
application judges a saved site against every live catalog, so a key one
replica lacks during a rolling deploy is refused rather than saved and failed
later. Its `telo check` can judge a literal site's shape only; the keys are the
crawler's own. Start the crawler application once before saving, or the save is
`ERR_CRAWL_CATALOG_UNAVAILABLE`.

## Filtering links

A page's links pass through cheaper tiers first: `scope`, `links.follow`,
`maxDepth`, the crawler's `maxLinksPerPage`. The survivors reach `links.filter`,
an operation that answers which to follow. `CrawlAi.LinkFilter` makes it a
model's judgement over any model provider: `/tag/*` and `/page/17` are dropped
by what the page says, not by a pattern. `links.inputs` carries the
instructions, and `links.maxFilterCalls` caps a run's calls across all replicas.

Each decision is kept for a while, so a link judged on one visit is not judged
again on the next recrawl. A filter that fails dead-letters the page as
`ERR_CRAWL_LINK_FILTER_FAILED`, with the model's own failure as its cause.

## Setting up a site with a model

`Crawl.StartProposal` (or `Crawl.ProposeSite`, in the crawler's own application)
asks a proposer for a candidate definition from the site's sample pages. The
caller fixes what an operator decides (the name, seeds, hosts, schedule, filter,
client); the proposer answers page types, selectors, links and scope. The candidate is
**verified on real pages** before it is kept: its selectors must extract what
the handler's `record` needs, every seed must stay in scope, and every page type
must match a page. Problems go back to the proposer for up to `repairs` tries,
and a passing candidate is saved as a **draft**, never activated.
`CrawlAi.SiteProposer` is a proposer over the same model providers; any
operation with the proposer contract is one too.

The onboarding application below previews, saves and activates a site, then
queues a proposal. `Start…` answers an id at once; `Crawl.GetPreview` and
`Crawl.GetProposal` read the state, and the admin screens poll them.

```yaml
kind: Telo.Application
metadata: { name: Onboard, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@<version>
  CrawlPostgres:
    source: oci://ghcr.io/telorun/crawl-postgres@<version>
    resources: { connection: !ref db }
  Postgres: oci://ghcr.io/telorun/postgres@<version>
needs:
  databaseAccess: { kind: Postgres.DatabaseAccess, env: { url: DATABASE_URL } }
targets:
  - !ref onboard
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
metadata: { name: onboard }
steps:
  - name: preview
    invoke: { kind: Crawl.StartPreview, crawler: !ref crawler }
    inputs:
      samples: 3
      maxExcerptLength: 4000
      site:
        name: blog
        seeds: { urls: ["https://blog.acme.example/"] }
        pageTypes:
          - name: article
            match: { urls: ["/20[0-9][0-9]/"] }
            extract: { kind: Html.Extraction, fields: { title: { selector: h1, type: text } } }
            handler: article
  - name: save
    invoke: { kind: Crawl.SaveSite, crawler: !ref crawler }
    inputs:
      actor: { kind: system, id: onboarding }
      site:
        name: blog
        seeds: { urls: ["https://blog.acme.example/"] }
        scope: { include: ["^https://blog\\.acme\\.example/"] }
        maxPages: 200
        schedule: { every: 1h }
        client: residential
        credential: partner
        links:
          selector: "main a[href]"
          follow: "!('sort' in link.query)"
          filter: noise
          inputs: { instructions: Articles only. }
          maxFilterCalls: 50
        pageTypes:
          - name: article
            match: { urls: ["/20[0-9][0-9]/"], when: "page.depth > 0" }
            extract: { kind: Html.Extraction, fields: { title: { selector: h1, type: text } } }
            handler: article
  - name: activate
    invoke: { kind: Crawl.ActivateSite, crawler: !ref crawler }
    inputs:
      actor: { kind: system, id: onboarding }
      name: blog
      revision: !cel "steps.save.result.revision"
  - name: propose
    invoke: { kind: Crawl.StartProposal, crawler: !ref crawler }
    inputs:
      actor: { kind: system, id: onboarding }
      proposer: openai
      handlers: [article]
      instructions: Capture each article's title.
      samples: 4
      repairs: 2
      site:
        name: magazine
        seeds: { urls: ["https://magazine.acme.example/"] }
        scope: { hosts: [magazine.acme.example] }
        maxPages: 500
        schedule: { every: 24h }
        links: { filter: noise, inputs: { instructions: Skip tag and author pages. }, maxFilterCalls: 100 }
```

## Proxies and routes

`proxy` on an `Http.Client` sends everything through that client by way of an
HTTP proxy, with Basic credentials and a `noProxy` list. The crawler's
`fetch.client` is how every site is fetched by default; a declared site's
`client`, or a saved site's key in the crawler's `clients`, is how that site is
fetched, and a `credential` the same way. A proxy's refusal is
`ERR_HTTP_PROXY_FAILED`, naming the setting to fix (`proxy.username` for a 407,
`proxy.noProxy` for a 403). robots.txt is read through the route of the first
site that needs it, and its rules are shared by every site crawling that host.

A site's `credential` goes to the origins of its client only (`baseUrl`,
`credentialOrigins`). A site with a `credential` whose client names none fails
the start with `ERR_CRAWL_CREDENTIAL_ORIGINS_MISSING`; one with no client at all
is `CRAWL_CREDENTIAL_ORIGINS_MISSING` at `telo check`, and a saved site gets an
issue at `/credential`.

When strangers may add sites, or a site's pages lead a crawler anywhere, a
fetch can reach what only you should: a cloud metadata endpoint, `localhost`, a
private network. Set `egress: [public]` on the `Http.Client` that fetches the
site, and on the `Pw.Host` that renders it. Every connection is judged as it
opens, redirects included. A page, sitemap or robots.txt it refuses fails with
`ERR_CRAWL_FETCH_FAILED` of `reason: egress`, and the page is dead-lettered on
its first delivery, since fetching it again is refused the same way.

## Files a site links to

Every file a site links to is recorded, of any format: it is identified from its
first bytes (a DOCX is a DOCX, not a ZIP), with its size, name, the page that
linked it and when it was first and last seen. Only the first 4 KiB are read,
unless a page type reads its media type, which hands the content to its handler.
`Crawl.ListFiles` lists them newest first, filtered by `mediaTypes`
(`application/pdf`, or a range such as `image/*`), and marks the ones that
stopped answering as gone.

## When a crawl fails

Every run is kept, with its counts and its failures grouped by cause: a page
type and field whose extraction fails, a status a host answers, a handler that
throws. Each group carries a message saying what to change, example pages with
the link text they were found by, and the count of pages. `Crawl.ListRuns` and
`Crawl.GetRun` read them; a site keeps its newest `runHistoryLimit` runs.

`I18n.translateRecord(error.displayMessage, request.lang, error.data)` shows a
failure's message in the viewer's language when your application lists
translation catalogs; the admin screens do it for you.

## The admin screens

`CrawlUi.SiteManager` is every screen as one router: the list at `/`, the form
at `/-/new` and a site at `/{site}`, linked to each other wherever it is mounted.
Give it as the application's `router`, or mount it under a prefix of a router
of your own (`mounts: [{ path: /sites, router: !ref sites }]`) and link to it
from a navbar with `{ kind: Ui.Link, text: Sites, to: { kind: Ui.Navigate, href: {
path: !ref sites } } }`. Two of them in one application each link only to their
own pages.

Each screen is also a composite you place on a page of your own, to lay the
pages out yourself. `CrawlUi.SiteList` is
the sites with their enabled state, review, current and last run and failed
pages. `CrawlUi.SiteCreate` is a short form adding a site, opened in a drawer:
its name, start addresses and schedule. `CrawlUi.SiteDetail` is one site a tab
at a time: its overview with failures and their examples, a Manage tab editing
every setting, page types and extraction fields included, its runs, its
revisions with Activate, its files, a preview and a proposal form. A PATCH on
`/sites/{name}` takes a JSON merge patch typed from the site's definition, so a
change to one key keeps the rest, and `If-Match` turns a stale edit into a 412.

## Moving from the old `Crawl.Crawler`

Before, one `Crawl.Crawler` crawled one site and held its seeds, scope, links
and handler; it was a task in `targets:`.

```yaml
kind: Crawl.Crawler
metadata: { name: shop }
frontier: !ref CrawlSqlite.frontier
state: !ref CrawlSqlite.state
userAgent: AcmeIndexer/1.0 (+https://indexer.acme.example/bot)
seeds: { urls: ["https://shop.acme.example/"] }
scope: { exclude: ["/(cart|account)(/|$)"] }
links: { follow: !cel "!('sort' in link.query)" }
handler: !ref saveProduct
inputs: { id: !cel "page.id" }
```

Now the crawler is wiring and the site is its own resource. Add `name:` and
`sites: !ref CrawlSqlite.sites` to the crawler, move `seeds`, `scope`,
`maxDepth`, `maxPages`, `politeness` and `links` to a `Crawl.Site` naming it,
turn the handler into a page type's `handler` (which receives `{ page }`, and
`record` with an extraction, instead of `inputs:`), and replace the crawler in
`targets:` with an invoke of `Crawl.CrawlSite` or a `Crawl.Worker`, as in the
first manifest above. The crawler's `mediaTypes` is gone: a page type says what
it reads with `match.mediaTypes` or its `extract`.

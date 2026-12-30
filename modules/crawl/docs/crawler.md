# The crawler and its sites

A crawl is three kinds of resource:

- **`Crawl.Crawler`** — the wiring every site of it shares: the frontier, the pacing state, the site store, the user agent, fetch settings, the per-entry `timeout` and `retry`, and the politeness floor. It is a provider: never invoked and never listed in `targets:` (`REFERENCE_KIND_MISMATCH`).
- **`Crawl.Site`** — one website: where it starts, its scope, depth and page budget, its own politeness, how often it is crawled, and its page types. It names its crawler at `crawler:`, and its `name` is its identity in the crawler's store, unique per crawler.
- **What runs a site** — `Crawl.CrawlSite` crawls one site in the calling process and returns the run's counts; `Crawl.Worker` runs every site of a crawler in the background, starting each run when the site is due; `Crawl.StartRun` asks for a run now and returns its id.

A site can also be saved at run time as a `Crawl.SiteDefinition` and managed from another application through a `Crawl.RemoteCrawler`: see [Saved sites](saved-sites.md) and [Two applications](two-applications.md).

```yaml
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
schedule: { every: 6h }
pageTypes:
  - name: page
    handler: !ref indexPage
---
kind: Crawl.Worker
metadata: { name: worker }
crawler: !ref shop
```

## The crawler

| Key | Default | Meaning |
| --- | --- | --- |
| `name` | required | The crawler's durable identity in the site store. Two crawlers on one store naming one `name` are `CRAWL_NAME_DUPLICATE`. |
| `frontier` | required | A `Queue.AddressableQueue` whose `messageType` is `Crawl.FrontierEntry`, shared by every site of the crawler. **Its `retention` must outlast the longest run.** |
| `state` | required | A `KvStore.Store` shared by every replica: host pacing, cached robots.txt rules, and each site's page records and link filter decisions. A run's page and filter call budgets live on the run in the site store. |
| `sites` | required | The `Crawl.SiteStore` the sites, their schedule and run history are kept in (`crawl-sqlite` and `crawl-postgres` export one as `sites`). |
| `userAgent` | required | The `User-Agent` header. Its first product name (`AcmeBot` in `AcmeBot/1.0 (+https://…)`) is the robots.txt token. |
| `politeness.delay` / `.concurrency` | 1s / 1 | The floor every host gets: a site or robots.txt can only make it stricter. |
| `concurrency` | 1 | Entries this process works on at once. |
| `maxBodyBytes` | 10 MiB | The largest page read, whatever its format; a file no page type reads is never read past its first 4 KiB. A page is held in memory whole beside what is parsed from it, so memory grows with `concurrency` × `maxBodyBytes`. |
| `maxLinksPerPage` | 1000 | The most links a page offers its link filter and follows: applied after `scope` and `links.follow`, before `links.filter`. |
| `statuses` | `[2xx]` | The statuses whose pages are worked, codes or classes. |
| `normalize` | `Url.normalize` | A `Url.Normalize` deciding when two URLs are one page. |
| `conditionalRequests` | `true` | Keep validators and send them on later runs. |
| `fetch.client` | the default client | The `Http.Client` a site that picks none is fetched through. |
| `fetch.timeout` / `.retry` | the client's | The per-request timeout in milliseconds and the retry policy every page, sitemap and robots.txt request uses, whichever client sends it. |
| `handlers` | `{}` | Operations a site saved at run time names by key as a page type's handler. |
| `linkFilters` | `{}` | Operations a saved site names by key at `links.filter`: input `links` (`Crawl.Link[]`) and the site's `links.inputs`, output `{ follow }`. |
| `credentials` | `{}` | `Http.Credential`s a saved site names by key at `credential`. |
| `clients` | `{}` | `Http.Client`s a saved site names by key at `client`. |
| `renderers` | `{}` | Operations a saved site names by key at `render.renderer`, each with the renderer contract of [`render`](#render). |
| `savedRequestBodies` | `false` | Whether saved sites, previews and proposals may send [request bodies](#requests-with-a-body). A saved site can name a stored credential, so with `true` whoever edits sites can write to that API. |
| `proposers` | `{}` | Operations answering a candidate definition, named by key by a site proposal: input `site`, `instructions`, `handlers` (`Crawl.HandlerRecords`), `samples` (`Crawl.PreviewSample[]`), `previous` (`{ site, issues }` or null); output `{ site, issues }`. `previous.site` and the output's `site` are plain objects, judged by the definition check. |
| `timeout` | required | How long one attempt at an entry may run. |
| `retry` | required | How a failed entry is re-attempted (`attempts` required). |
| `onDead` | — | `{ invoke, inputs }` run before an entry is dead-lettered, `inputs` evaluated for each such entry over `message`, `delivery` and `error`. |
| `runHistoryLimit` | 100 | Finished runs kept per site; older ones are deleted as a run completes. |

Each crawler needs a frontier of its own; two crawlers on one queue are refused (`CRAWL_FRONTIER_SHARED`). Every slot that a frontier delivery dispatches — a page type's `handler`, a site's `render.renderer`, `links.filter` and `credential`, the crawler's `handlers`, `linkFilters`, `credentials`, `renderers`, `proposers`, `normalize` and `onDead.invoke` — runs while the delivery holds its lease, so nothing there may park (`Durable.Sleep` there is `ZONE_REQUIREMENT_UNSATISFIED`, and `ERR_ZONE_REQUIRED` at run).

## A site

| Key | Default | Meaning |
| --- | --- | --- |
| `crawler` | required | The crawler the site is crawled through. |
| `name` | required | The site's identity in the store. Two sites of one crawler naming one `name` are `CRAWL_SITE_NAME_DUPLICATE`. |
| `seeds.urls` / `.sitemaps` | `[]` | Pages and sitemaps enqueued at depth 0 on every run. |
| `seeds.requests` | `[]` | [Requests with a body](#requests-with-a-body) enqueued at depth 0 on every run, each `{ url, body, contentType? }`. A site names at least one URL, request or sitemap (`CRAWL_SEEDS_EMPTY`). |
| `seeds.sitemapsFromRobots` | `false` | Also read the sitemaps the seed hosts' robots.txt lists. |
| `scope.hosts` | the seeds' hosts | `host` (any port), `host:port`, or `*.acme.example` (every subdomain). |
| `scope.include` / `.exclude` | — | RE2 patterns searched in the URL's text. With `include`, a URL must match one; one matching an `exclude` is out. |
| `maxDepth` | no limit | Links followed from a seed. Seeds and sitemap entries are depth 0; the next page of a listing costs a level ([paging](#paging-through-an-api)). |
| `maxPages` | no limit | Fetches in one run, across every replica; an entry past it is `limited`. |
| `politeness.delay` / `.concurrency` | the crawler's | What the site asks of every host it crawls; only a stricter value has an effect. |
| `links.selector` | `a[href], area[href]` | The elements of an HTML page whose `href` is a link; a page type's [`links`](#links-a-page-type-builds) adds others. |
| `links.follow` | every link | A `!cel` boolean over `link` (the normalized `Telo.Url`), `page` and `pageType`, evaluated for each link. |
| `links.filter` / `.inputs` / `.maxFilterCalls` | — | An operation judging, per link, the links the other rules keep, given `links` and `inputs`; at most `maxFilterCalls` calls a run. See [The link filter](link-filter.md). |
| `credential` | the client's | An `Http.Credential` the site's requests carry, in place of its client's own, to the origins of the site's client only; the client must name one (`baseUrl` or `credentialOrigins`), else the site fails to start with `ERR_CRAWL_CREDENTIAL_ORIGINS_MISSING` ([where it goes](routes.md#where-a-route-connects-and-what-it-carries)). |
| `client` | `fetch.client` | The `Http.Client` the site is fetched through, with its proxy, TLS and headers. See [Routes and proxies](routes.md). |
| `render` | — | `{ renderer, urls? }`: pages loaded by a renderer instead of the client; [below](#render). |
| `schedule.every` | — | The time from one run's start to the next's. Omitted, a run starts only when one is asked for. |
| `pageTypes` | `[]` | How a page is classified; below. |
| `review.maxExtractionFailureRatio` | — | Flags the site `extractionFailing` when its last completed run's extraction failures exceed this share. |

## Page types

`pageTypes` is an ordered list; the first page type a page matches is its type, given as `page.pageType`. A page type is `{ name, match, extract?, links?, handler? }`:

- `match.urls` (RE2 patterns; one must match), `match.mediaTypes` ([the types it reads](#what-is-a-page)), `match.selector` (a CSS selector an element must match, so an HTML page only) and `match.when` (a `!cel` boolean over `page`, evaluated for each page) are ANDed; an empty `match` matches every page of the format its `extract` reads, HTML without one.
- `handler` is a `Telo.Operation` given `{ page }`, a `Crawl.Page`. Its input contract must take `page`.
- `extract` is any `Codec.Extraction`; the record it reads is given to the handler, and to `links`, as `record` beside `page`. See [Reading values](#reading-values).
- `links` is a `!cel` list of further pages. See [Links a page type builds](#links-a-page-type-builds).

An HTML page matching no page type, or one with none of the three keys, is still worked and its links followed. Per page the order is: extract, `handler`, the page type's `links`, then for each link `scope`, `scope.include` / `exclude`, `links.follow`, `maxDepth`, `maxLinksPerPage`, `links.filter`, enqueue. A page whose body is no document of its format, or whose extraction finds a required field missing or unconvertible, is `extractionFailed`: its handler and its page type's `links` are skipped, an HTML page's anchors are still followed, and it is not retried.

```yaml
pageTypes:
  - name: product
    match: { urls: ["/p/"], selector: "[itemtype$=Product]" }
    extract:
      kind: Html.Extraction
      fields: { name: { selector: h1, type: text }, price: { selector: ".price", type: number } }
    handler: !ref saveProduct
  - { name: other, match: {} }
```

`page.id` is the entry's id, the same on every delivery of the page in one run: delivery is at least once, so key a write by it. `page.site` is `{ id, name, revision }`, `revision` null for a site declared in a manifest. `page.mediaType` is the type the first bytes prove, else the declared one; `page.body` the whole body as bytes, whatever the format; `page.document` the parsed page, holding no nodes when the page is not HTML. `page.fileName` is the name `Content-Disposition` gives, `page.link` the `Crawl.Link` the page was reached by and `page.requestBody` the body it was requested with, as sent, each null when there is none. One address holds as many pages as there are bodies sent to it, so a handler that stores by address keys its write by `page.requestBody` too.

### What is a page

HTML is always a page. Any other response is a page when a page type reads its media type and its address: both `match.urls` and the types must fit. The types a page type reads are the first of these it has:

1. `match.mediaTypes` — exact types (`application/pdf`), ranges (`image/*`, `*/*`) and suffix ranges (`application/*+json`);
2. the types its `extract` reads: JSON (`application/json`, `application/*+json`), XML (`application/xml`, `text/xml`, `application/*+xml`), HTML, or what another module's kind says;
3. HTML.

So a page type extracting JSON writes no media type. A page is then read whole; `match.selector` and `match.when` decide afterwards, and a response that is not HTML and that they turn away is a [file](files.md), like every response no page type reads.

- **One type is judged everywhere**: what the first 4 KiB prove, else what the server declares. A PDF sent as `application/octet-stream` is read by `application/pdf`.
- **A text format is never guessed.** For JSON served as `text/plain` write `mediaTypes: [text/plain]`, and tell it apart by `urls`; without it the response is a file, and a [preview](preview.md) shows its media type and no page type.
- **`match.urls` also asks for the format.** Where page types with written `urls` match the address and read something other than HTML, the request's `Accept` header names their types, then `*/*;q=0.1`; every other request sends `text/html, application/xhtml+xml, */*;q=0.8`. An API that answers HTML unless asked for JSON therefore needs `urls` on its page type. A page type without `urls` takes what arrives and never asks. A suffix range is not something a request can name, so a vendor's type is asked for by listing it: `mediaTypes: [application/vnd.acme.v2+json]`.

### Reading values

`extract` takes any kind extending `Codec.Extraction`, and its fields type `record`:

| Kind | Reads | A field's place |
| --- | --- | --- |
| `Html.Extraction` | HTML | `selector`, CSS |
| `Json.Extraction` | JSON | `pointer`, a JSON Pointer |
| `Xml.Extraction` | XML | `select`, an XPath over the declared `namespaces` |
| a kind of another module | what it says | its own |

One handler can take the same `record` from an HTML site and an API. `telo check` holds the extraction's fields to the handler's `record` (`CONTRACT_INPUTS_MISMATCH`), gives a handler that declares no `record` none when the page type's `links` reads it, and refuses one on a page type without `links` (`CONTRACT_SLOT_INPUTS_UNDECLARED`), a handler requiring `record` on a page type that extracts none (`CONTRACT_SLOT_INPUTS_UNSATISFIABLE`), `extract` with neither `handler` nor `links` (`SCHEMA_VIOLATION`) and a kind that is no extraction (`REFERENCE_KIND_MISMATCH`). A format no kind reads needs no extraction: a handler has the bytes in `page.body`, and `links` can call a function on them.

A body that is no document of the format — cut short, or another format — is `ERR_CRAWL_PAGE_MALFORMED`; a missing or unconvertible field is `ERR_CRAWL_EXTRACTION_FAILED` naming the field and its place. A JSON field with `many: true` needs its list to be there, so an API that renames it fails instead of ending the crawl at its first page.

### Links a page type builds

An API answers ids and offsets, not anchors. `links` turns them into requests: a list over `page` and, with `extract`, `record`, each item an address as text, a `Telo.Url`, or a `Crawl.Request` (`{ url, text?, body?, contentType? }`; with a `body` it is a [POST](#requests-with-a-body)).

```yaml
pageTypes:
  - name: articleList
    match: { urls: ["/api/menu/[0-9]+/articles"] }
    extract:
      kind: Json.Extraction
      fields: { articles: { pointer: /articles, many: true, fields: { id: { pointer: /id, type: text }, title: { pointer: /title, type: text } } } }
    links: !cel "record.articles.map(a, {'url': '/api/articles/' + a.id, 'text': a.title})"
  # A CSV read by a function.
  - name: prices
    match: { mediaTypes: [text/csv] }
    links: !cel "Csv.parse(string(page.body)).map(r, '/api/products/' + r.sku)"
```

- An address resolves against the page as an `href` does. An item naming no http(s) address is dropped, counted among the dropped links and logged at `warn`, once per page.
- `text` becomes the link's text, which the [link filter](link-filter.md), the [file listing](files.md) and failure examples show.
- On an HTML page they come before the elements `links.selector` finds; all then pass the same rules, `maxLinksPerPage` included.
- `record.articels` is `CEL_UNKNOWN_FIELD`, `record` without `extract` `CEL_UNKNOWN_IDENTIFIER`, and an item of another type `CEL_TYPE_ERROR`.
- An expression that fails, an item of another shape or a body that [cannot be sent](#requests-with-a-body) is `ERR_CRAWL_LINKS_FAILED`: the page is dead-lettered at once, nothing of it is followed, and its handler's write stays.
- The links a page kept are stored with its record, so an API list answering 304 follows its articles again.

### Paging through an API

Following "the next page" costs a level of `maxDepth` for each page. Either leave `maxDepth` out and bound the run with `scope` and `maxPages`, or, when the API states a total, name every page from the first:

```yaml
links: !cel >-
  record.articles.map(a, '/api/articles/' + a.id)
  + (record.offset == 0
    ? range((record.total - 1) / record.limit).map(i, '?limit=' + string(record.limit) + '&offset=' + string((i + 1) * record.limit))
    : [])
```

The whole listing is then one level deep. All those links count against the first page's `maxLinksPerPage`, so raise it for a listing of more than about a thousand pages.

### Requests with a body

A request with a `body` is a POST; there is no `method` key. A run starts from them at `seeds.requests`, and `links` builds more:

```yaml
seeds:
  requests:
    - url: https://records.acme.example/graphql
      body: { query: "{ products { id name } }" }
    - url: https://records.acme.example/api/search
      contentType: application/x-www-form-urlencoded
      body: { phrase: budget, archived: "true" }
```

| `body` | `contentType` | Sent as |
| --- | --- | --- |
| text | omitted: `text/plain;charset=UTF-8` | the text as written |
| object or list | omitted: `application/json` | JSON, object keys sorted |
| object | `application/x-www-form-urlencoded` | a form, names sorted |

`contentType` is a lower-case media type. A form holds texts, numbers and booleans only: an object or list inside one, or a list as the whole form, is refused (`SCHEMA_VIOLATION` in `seeds.requests`, `ERR_CRAWL_LINKS_FAILED` from `links`). Write a repeated name as text, `body: "tag=a&tag=b"`.

- **Identity** is the address, the content type and the body as sent, so one object written in two key orders is one page, and two bodies sent to one address are two.
- **It must only read.** Delivery is at least once and the request is re-attempted like a GET, so never give a crawl a body that writes.
- **Redirects**: 301, 302 and 303 continue as a GET; 307 and 308 repeat the body.
- **It is never conditional, never rendered and never listed as a file**, so it is fetched whole on every run. A list answering 304 still follows the requests its links built.
- **Link filters judge addresses**, so requests to one address are kept or dropped together.
- **Its size** is bounded by the frontier's `maxMessageBytes`, since it travels in the queue: a computed body over it is `ERR_CRAWL_LINKS_FAILED`, not retried, and a seed's is the queue's `ERR_QUEUE_MESSAGE_TOO_LARGE` when the run starts. A 307 or 308 that repeats a body to an address long enough to take the message over it fails the redirecting page as `ERR_CRAWL_HANDLER_FAILED` with that code as `causeCode`, not retried. A page whose kept links no longer fit a lowered limit is fetched whole again, and fails as a computed body over it does.
- A [saved site](saved-sites.md#request-bodies) sends one only where its crawler allows it.

**Upgrade every worker of a crawler before adding a site that uses bodies**: an older worker cannot read such a frontier entry.

### An archive of an API

Lists, articles and their attachments from an API, an XML feed, a CSV price list, a form-encoded search and a GraphQL catalogue read page by page, each document stored as it was sent:

```yaml
kind: Telo.Application
metadata: { name: RecordsArchive, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@<version>
  CrawlStore: { source: "oci://ghcr.io/telorun/crawl-sqlite@<version>", needs: { store: !ref store } }
  Json: oci://ghcr.io/telorun/json@<version>
  Xml: oci://ghcr.io/telorun/xml@<version>
  Csv: oci://ghcr.io/telorun/csv-codec@<version>
  BlobFs: oci://ghcr.io/telorun/blob-fs@<version>
needs: { store: { kind: Telo.DurableDirectory } }
variables: { archive: { env: ARCHIVE_DIR, type: string, x-telo-type: Telo.HostPath } }
targets: [!ref CrawlStore.stack, !ref worker]
---
kind: BlobFs.Store
metadata: { name: archive }
root: !cel "variables.archive"
---
kind: Crawl.Crawler
metadata: { name: crawler }
name: records
frontier: !ref CrawlStore.frontier
state: !ref CrawlStore.state
sites: !ref CrawlStore.sites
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
  urls: [https://records.acme.example/api/menu/1/articles?limit=20&offset=0, https://records.acme.example/notices.xml, https://records.acme.example/prices.csv]
  requests:
    - url: https://records.acme.example/graphql
      body: { query: "query($after: String) { products(after: $after) { nodes { id name } pageInfo { hasNextPage endCursor } } }" }
    - url: https://records.acme.example/api/search
      contentType: application/x-www-form-urlencoded
      body: { phrase: budget, archived: "true" }
maxPages: 20000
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
  - name: prices
    match: { mediaTypes: [text/csv] }
    links: !cel "Csv.parse(string(page.body)).map(r, '/api/products/' + r.sku)"
  - { name: product, match: { urls: ["/api/products/"], mediaTypes: [application/json] }, handler: !ref saveContent }
  - name: search
    match: { urls: ["/api/search$"] }
    extract:
      kind: Json.Extraction
      fields: { articles: { pointer: /results, many: true, fields: { id: { pointer: /id, type: text } } } }
    links: !cel "record.articles.map(a, '/api/articles/' + a.id)"
  - name: catalogue
    match: { urls: ["/graphql$"] }
    extract:
      kind: Json.Extraction
      fields:
        hasNext: { pointer: /data/products/pageInfo/hasNextPage, type: boolean }
        cursor: { pointer: /data/products/pageInfo/endCursor, type: text, nullable: true }
    links: !cel >-
      record.hasNext && record.cursor != null
        ? [{'url': '/graphql', 'body': {
            'query': 'query($after: String) { products(after: $after) { nodes { id name } pageInfo { hasNextPage endCursor } } }',
            'variables': {'after': record.cursor}}}]
        : []
    # Every page of the catalogue has one address, so its body tells them apart.
    handler:
      kind: Telo.Sequence
      inputType:
        kind: Telo.JsonSchema
        schema: { type: object, required: [page], properties: { page: { $ref: "telo:Crawl/Page" } } }
      steps:
        - name: save
          invoke: { kind: BlobFs.Put, store: !ref archive }
          inputs:
            key: !cel "'catalogue/' + sha256(inputs.page.requestBody == null ? '' : inputs.page.requestBody) + '.json'"
            content: !cel "inputs.page.body"
            contentType: application/json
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

## `render`

A page whose content scripts build reaches a handler as an empty shell when it is requested with a client. `render` names the pages a renderer loads instead:

```yaml
kind: Crawl.Site
metadata: { name: shopSite }
crawler: !ref shop
name: shop
seeds: { urls: ["https://shop.acme.example/"] }
render:
  renderer: { kind: Acme.RenderPage }
  urls: ["^https://shop.acme.example/app/"]
pageTypes:
  - { name: page, handler: !ref indexPage }
```

Any operation with the renderer contract serves, such as one that loads the address in a browser:

| | |
| --- | --- |
| Inputs | `url`, `userAgent` (the crawler's), `timeout` (the time there is to render the page), `maxBytes` (the crawler's `maxBodyBytes`) |
| Answer | `url` (the address of the response that loaded the document), its `status` and `headers`, `html`, and optionally `baseUrl` (the address relative links resolve against when a script changed it; `url` when omitted) |

A renderer declares each of those four in its input contract (`CONTRACT_SLOT_INPUTS_UNDECLARED` otherwise). One requiring another input is `CONTRACT_SLOT_INPUTS_UNSATISFIABLE`, one whose declared output is not that answer `REFERENCE_OUTPUT_MISMATCH`. It runs while the frontier delivery holds its lease, so it may not park.

`urls` are RE2 patterns searched in the URL's text, as `scope.include` is; omitted, every page is rendered. A saved site, and a proposal's `site`, write `render: { renderer: browser, urls: [...] }` with a key of the crawler's `renderers`:

```yaml
kind: Crawl.Crawler
metadata: { name: shop }
# …the crawler's wiring
renderers:
  browser: { kind: Acme.RenderPage }
```

What a rendered page keeps and changes:

- **Only HTML is rendered.** robots.txt and sitemaps go through the site's client, and so does every other response: a URL the renderer's response declares as something other than HTML is requested again through the client, whole, and is a page or a [file](files.md) by [the same rule](#what-is-a-page) as anywhere else; a URL recorded as a file is asked of the client first. A download a renderer cannot load is a failed render, so the client is asked for it (below) with the same result. **Keep an API's addresses out of `render.urls`**: each would cost a wasted render.
- **Robots and pacing hold.** robots.txt is checked and the host's turn taken before the render. **The requests a page's own scripts, styles and images make are not paced by the crawl**; where that matters, have the renderer block them.
- **No conditional requests.** A renderer is sent no validator, so a rendered page is loaded on every run unless a sitemap's `lastmod` says it did not change.
- **A render that ends elsewhere is a redirect.** The answer's `url` and the entry's URL are normalized and compared without their fragments. When they differ, the document is dropped, the entry is `redirected` whatever the status or type, and the target is queued as a fetched redirect's is: in scope only, at the same depth, and robots.txt, pacing, `maxPages`, deduplication and `render.urls` apply to it at its own visit. A renderer that answers a 3xx with a `Location` itself is followed as a fetched one is. The browser has already requested a redirect target once before the crawl learns of it, so robots.txt keeps that target's content from the handler but cannot prevent that request.
- **An address a script changed is no redirect.** When the answer's `url` is the entry's, the page is handled under the entry's URL (`page.url`, `match.urls`), and its relative links resolve against `baseUrl`.
- **The page is UTF-8 HTML.** `page.body` is the rendered document, `page.mediaType` `text/html`, `page.status` and `page.headers` what the renderer answered. A 404, 429 or 5xx fails as a fetched one does.
- **Time.** `timeout` is what is left of the attempt's `timeout`, or `fetch.timeout` when that is shorter; the call is cancelled when it passes. The client's requests after a render — a declared file requested again, and the ask after a failure — end with the attempt's time as a whole, the body as far as it is read included, not only the response headers; a file requested again that runs out of it is `ERR_CRAWL_FETCH_FAILED` (`code` `ERR_NETWORK_TIMEOUT`).
- **Failure.** When a renderer fails, answers another shape or does not answer in time, the site's client is asked once for the URL, with its `credential`, `fetch.timeout` and `fetch.retry`, no validators, within the time the attempt has left and in the host turn already taken. A status in `statuses` with a type other than HTML is worked as a page or recorded as a file; a redirect is followed. Anything else — an HTML page, another status, a failed request — fails the page with `ERR_CRAWL_RENDER_FAILED` (the renderer's `causeCode`, its message saying what the client answered), re-attempted under `retry`. The client is not asked when the crawl is cancelled, no time is left, or this attempt already asked it. A type is judged from the first bytes, so a PDF served as `text/html` is still found. A preview does the same. The client's `credential`, `client` and `fetch.retry` do not reach the renderer.

Changing `render` fetches every page in full on the next run.

## Running a site

**`Crawl.CrawlSite`** (`crawler:`; call input `{ name }`) starts a run of the site, or resumes the one in progress, seeds it when nobody has, works only that run's entries of the shared frontier in the calling process, records the run and returns its counts. It returns once nothing of its run is pending, scheduled or running, whatever other sites' runs hold. It fails with `ERR_CRAWL_SITE_NOT_FOUND`, `ERR_CRAWL_SITE_DISABLED`, `ERR_CRAWL_SITE_NOT_ACTIVE` (another application declares the site) or `ERR_CRAWL_RUN_ABANDONED`.

**`Crawl.Worker`** (`crawler:`, a service in `targets:`) runs every site of its crawler in the background, with any number of replicas:

- Every pass it renews the claim of each site this application declares (a lease of 30 s on the store's clock, renewed under 15 s left), and a declared site seen for the first time is due at once.
- It claims due sites under a fenced lease, records a run, cancels the site's dead entries of earlier runs, enqueues the seeds and marks the run seeded. A claimer that crashes is replaced once its lease lapses; two replicas over one due site record one run and one set of seeds.
- One replica at a time probes each seeded run every 5 s; a run with no pending, scheduled or running entry is completed in one transaction — its record written with its counts, the site's next due instant set `schedule.every` after the run started, and runs past `runHistoryLimit` deleted — and its entries are then swept.
- It claims queued previews and proposals, at most two of each at once per replica, and runs them beside its passes ([Proposing a site](proposals.md#requests-run-on-workers)).
- It waits for the earliest due instant the store reports, at most 5 s.

**`Crawl.StartRun`** (`crawler:`; `{ name }` → `{ run }`) records a run now — unseeded, for a worker to seed — or answers the run in progress.

**`Crawl.SetSiteEnabled`** turns a site off and on, stopping its run at once; **`Crawl.ListRuns`** and **`Crawl.GetRun`** read its runs with their counts and failures. See [Failures and run history](failures.md).

Runs of one site never overlap, and missed instants are skipped. A replica that cannot prepare an entry's configuration — a declared site's run reached by a replica that does not declare it, or a saved revision its build cannot prepare — sets it aside for 30 s without counting an attempt and stamps the run — at its seed, too, when no replica has seeded it yet; a run no replica could prepare for 10 minutes is abandoned (`unprepared`) by the worker that next claims it. `Crawl.CrawlSite` is the only crawler there, so it abandons such a run at once and fails with `ERR_CRAWL_RUN_ABANDONED` (`reason: unprepared`) instead of answering an empty run.

## Scope, politeness and robots.txt

Every URL is normalized before it is enqueued — seeds, links, sitemap entries and redirect targets alike — and its text, with the content type and body of a [request that has one](#requests-with-a-body), is the dedupe key: an entry's id is `<site id>/<run id>/<request digest>`. The scope is applied to every link, redirect target and sitemap entry, and every entry is held to it again before any request; one out of scope is `skipped`. Only `http` and `https` URLs are fetched.

Before any request, an entry is worked only while its site's row holds the entry's run; otherwise it settles `skipped`.

robots.txt is per origin, fetched through the client and credential of the site that first needs it, read through `state` (cached 24 hours, shared by every site and client) and checked against the group naming the user agent's token; a refused URL is `disallowed`. An unreachable robots.txt allows nothing: the entry fails with `ERR_CRAWL_ROBOTS_UNREACHABLE`, is re-attempted under `retry` and dead-lettered once its attempts are spent. The failure is remembered for a minute per host and route — the crawler's default client, a saved site's client key, or a declared site's own client — so a first attempt on that route fails at once while a re-attempt reads robots.txt again, and one broken proxy blocks no other route to the host.

**A host gets the strictest pace asked of it**, whichever client each site goes through: the largest delay and the smallest concurrency among the crawler's floor, robots.txt's Crawl-delay and the `politeness` of every site currently crawling it. Each site stamps its demand on the host record as it takes a slot, lapsing a minute after the attempt `timeout`, so the host returns to the floor once the strict site stops. A request takes a free slot by compare-and-set and frees it the delay after its response; with no free slot, the entry is deferred — no worker waits — to a slot reserved for it.

## Fetching and recrawling

Every page, sitemap and robots.txt request but a [rendered page](#render) goes through the site's route: its client, its credential, the crawler's `userAgent`, `fetch.timeout` and `fetch.retry` ([Routes and proxies](routes.md)). Requests follow no redirects: a 301, 302, 303, 307 or 308 with a resolvable `Location` is `redirected`, and the target is enqueued as an entry of the same type, depth and link, with the same body after a 307 or 308. A page's response is then classified: a status outside `statuses` is `httpError`; a response that is not HTML is recorded as a file from its first 4 KiB ([Files](files.md)), and `identified` when it is [no page](#what-is-a-page); a page whose `Content-Length` is over `maxBodyBytes`, or whose body grows past it, is `skipped`. The [`Accept` header](#what-is-a-page) asks for what the address's page types read.

**Page records.** A worked page's validators and the links its chain kept are stored per site and URL, with the **result digest** they were decided under: a digest over `scope`, `links.selector`, `links.follow`, `links.filter`, `links.inputs`, `credential`, `pageTypes` (with the settings and media types of each extraction) and `render` — not `client`, `schedule`, `politeness` or the budgets, so changing a site's route refetches nothing. A record is used only while its digest equals the site's, so after an edit of a selector, a pointer or a namespace every page is fetched without validators and its handler runs; and only when it holds the links the entry's depth needs. With `conditionalRequests`, a later run sends the stored `If-None-Match` / `If-Modified-Since` and a 304 is `unchanged`; a sitemap entry whose `lastmod` is not after the last fetch is `unchanged` without a request; either way the stored links are enqueued again. No record is written for a page that failed extraction or whose links or filter failed, so the next run fetches it in full; a link set cut by `maxDepth` or a spent filter budget is kept as absent, so the next run fetches the page in full. A record lives at least 30 days and at least two of the site's `schedule.every`.

## Outcomes and counts

| Outcome | When |
| --- | --- |
| `handled` | A page of any format worked through its page type, or an HTML page matching none. |
| `unchanged` | A 304 to the stored validators, or a sitemap `lastmod` not after the last fetch; a file so answered is seen again. |
| `extractionFailed` | The page's body is no document of the format its page type's extraction reads, or a required field is missing or unconvertible. |
| `identified` | A response that is not HTML and that no page type matched: a file, recorded. |
| `redirected` | Answered with a redirect, or [rendered](#render) at another URL. |
| `httpError` | A status outside `statuses`. |
| `failed` | Its attempt failed; dead-lettered once its attempts are spent. |
| `disallowed` | robots.txt refuses the URL. |
| `limited` | `maxPages` already taken in this run. |
| `skipped` | Out of scope when its turn came, or an oversized body. |
| `sitemap` | A sitemap read. |

Each entry settles its outcome in the site store under its delivery's attempt, so a run's counts are exact across replicas and redeliveries. `Crawl.RunCounts` reports, beside `run`, one count per outcome (`sitemaps` for `sitemap`), `extracted`, `linksFollowed` (links the chain kept, before the frontier's dedupe), `filterLimited` (pages whose undecided links a spent filter budget left unfollowed), `filterCalls` (filter budget units spent), `filterCacheHits` (links answered from a saved decision), `newFiles` (files first seen in this run), and `crawled`: every entry not `disallowed`, `limited`, `skipped` or a sitemap. `maxPages` is exact across replicas: an attempt takes one of the run's fetches in the site store before it waits for the host, and keeps it across its deferrals. The budget has no expiry: a run paused for any time resumes with what it already took.

## Failures

What an entry's failure does to the entry; what a run records about it, and the message telling an admin what to change, is in [Failures and run history](failures.md).

| Code | When | What happens |
| --- | --- | --- |
| `ERR_CRAWL_FETCH_FAILED` | A request failed with `ERR_NETWORK_UNREACHABLE`, `ERR_NETWORK_CONNECTION_LOST`, `ERR_NETWORK_TIMEOUT` or `ERR_HTTP_PROXY_FAILED` after the fetch's retries, or the client's `egress` refused the destination of a page, sitemap or robots.txt (`ERR_HTTP_EGRESS_DENIED`), or had no origin to send the site's `credential` to (`ERR_HTTP_CREDENTIAL_ORIGINS_MISSING`). `data`: `url`, `code`, `reason` (`proxy` for the proxy, `egress` for a refused destination, `credential` for a client naming no origin), `client`, and `proxy` / `proxyStatus` for the proxy. | Dead-lettered at once, with no second retry layer; a refused destination was never asked. |
| `ERR_CRAWL_ROBOTS_UNREACHABLE` | The host's robots.txt answered a 5xx or could not be fetched, the proxy included. `data`: `origin`, `url`, `reason`, `client`, and `proxy` / `proxyStatus` for the proxy. | Re-attempted under `retry`, then dead-lettered. |
| `ERR_CRAWL_RENDER_FAILED` | The site's renderer failed, answered no rendered page or did not answer in time, and the client got neither a file nor a redirect. `data`: `url`, `causeCode`. | Re-attempted under `retry`, then dead-lettered. |
| `ERR_CRAWL_LINKS_FAILED` | The page type's `links` failed to evaluate, held an item that is no request, or asked for a body that cannot or may not be sent. `data`: `url`, `pageType`, `causeCode`. | Dead-lettered at once; the handler's write stays, nothing is followed, and the next run works the page again. |
| `ERR_CRAWL_LINK_FILTER_FAILED` | The site's link filter failed. `data`: `url`, `causeCode`. | Dead-lettered at once; the handler's write stays, the links are not followed, and the next run works the page again. |
| `ERR_CRAWL_STATE_UNAVAILABLE` | The state store failed, or lost 64 conditional writes in a row on one key. | Re-attempted under `retry`. |
| `ERR_CRAWL_STORE_UNAVAILABLE` | The site store failed (`reason: unreachable`), or its table does not exist yet (`reason: tableMissing`). | Re-attempted under `retry`; a site operation fails with it. |
| a handler's own failure | The handler failed. | Re-attempted under `retry`, then dead-lettered; recorded as `ERR_CRAWL_HANDLER_FAILED`. |

A dead entry belongs to its run: the next run of the site cancels the site's dead entries of earlier runs (reason `superseded`) and fetches the page again, so a page that keeps failing holds one run's dead entry at most.

## Static checks

`telo check` refuses each of these, and so does the run:

| Code | Runtime twin | When |
| --- | --- | --- |
| `CRAWL_SEEDS_EMPTY` | `ERR_CRAWL_SEEDS_EMPTY` | A site with no seed URL and no seed sitemap. |
| `CRAWL_SITE_NAME_DUPLICATE` | `ERR_CRAWL_SITE_NAME_DUPLICATE` | Two sites of one crawler name one site. |
| `CRAWL_NAME_DUPLICATE` | `ERR_CRAWL_NAME_DUPLICATE` | Two crawlers on one site store name one crawler. |
| `CRAWL_FRONTIER_MESSAGE_TYPE_MISMATCH` | `ERR_CRAWL_FRONTIER_MESSAGE_TYPE_MISMATCH` | The frontier's `messageType` is not `Crawl.FrontierEntry`. |
| `CRAWL_FRONTIER_SHARED` | `ERR_CRAWL_FRONTIER_SHARED` | Another crawler uses the same frontier. |
| `CRAWL_USER_AGENT_TOKEN_INVALID` | `ERR_CRAWL_USER_AGENT_TOKEN_INVALID` | The user agent's first product name is not letters, `-` and `_`. |

The `CRAWL_*` codes are reported as `RESOURCE_RULE_VIOLATED` naming the rule (`CRAWL_CREDENTIAL_ORIGINS_MISSING`: a site with a `credential` fetched through the crawler's default client, which names no origin; a client you name is judged at the start, as `ERR_CRAWL_CREDENTIAL_ORIGINS_MISSING`); a name or user agent computed past the check is refused by the run alone. `links.follow` and `match.when` are type-checked over `link`, `page` and `pageType` (`CEL_UNKNOWN_FIELD` for `page.titel`), a page type's `links` over `page` and the `record` its extraction reads, its extraction and handler as above, `normalize` as a `Url.Normalize`, a link filter against what it is given — `links` and `links.inputs`, never the page (`CONTRACT_SLOT_INPUTS_UNSATISFIABLE`) — and a `credential` or `client` by its kind.

A frontier whose backend implements another generation of the queue store contract than the `queue` module the crawler is built against is refused when the crawler is created, with `ERR_QUEUE_STORE_ABI_UNSUPPORTED` (the `queue` module's store contract, "Recognition").

## Moving from the crawler as an operation

A crawler that held its site and was invoked becomes a crawler, a site and a site crawl:

- add `name:` and `sites: !ref <Alias>.sites` to the crawler, and remove `seeds`, `scope`, `maxDepth`, `maxPages`, `links`, `handler`, `inputs` and `mediaTypes` from it;
- declare a `Crawl.Site` naming the crawler, holding `seeds`, `scope`, `maxDepth`, `maxPages` and `links`, with one page type whose `handler` takes `page` (`$ref: "telo:Crawl/Page"`) and reads what `inputs:` read as `inputs.page.…`;
- invoke a named `Crawl.CrawlSite` with `inputs: { name }` where the crawler was invoked, or start a `Crawl.Worker`; a `run` input and the crawler's `status` counts are gone — a run's counts are what `CrawlSite` returns.

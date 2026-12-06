# Crawl

Crawl a website and hand every page to your own processing step. `Crawl.Crawler` starts from seed URLs and sitemaps, follows links within a declared scope and depth, honours robots.txt and a per-host delay shared by every worker, and returns the run's counts once every in-scope page is covered.

## Why use this

- **Polite by construction** — robots.txt is read once a day per site and every refused URL is skipped, and nothing is fetched from a site whose robots.txt cannot be read; requests to one host are spaced by `politeness.delay`, raised to the site's Crawl-delay, across every replica, and a host that is not ready yet reserves the page a later turn instead of holding a worker.
- **Stays in scope** — every link, redirect, sitemap and sitemap entry is held to `scope`, so a robots.txt or sitemap listing another site sends no request there.
- **Resumable and shared** — the frontier is a durable queue: a run interrupted and started again with the same `run` picks up where it stopped, and several processes running the same crawler split the pages between them.
- **One page, one fetch** — URLs are normalized before they are queued (`?utm_…` and `#fragment` spellings are one page with a `Url.Normalize` that says so), and a URL is crawled once per run.
- **Cheap recrawls** — a new `run` sends each page's stored ETag and Last-Modified; a 304, or a sitemap `lastmod` not after the last fetch, is `unchanged`, skips the handler and still covers the page's links.
- **Typed end to end** — `inputs` and `links.follow` are checked against `Crawl.Page` and the link's `Telo.Url`, and `inputs` against the handler's own contract, so `page.titel` is a `telo check` error.
- **Observable** — while a crawler runs, `resources.<name>.status` holds the run's counts and updates with every page, so a dashboard or a test reads progress without invoking anything.
- **Bounded** — `maxDepth`, `maxPages` (exact across replicas), `maxBodyBytes` and `maxLinksPerPage`; a body of a media type not asked for is abandoned unread.

## Kinds and shapes

| Name | What it is |
| --- | --- |
| `Crawl.Crawler` | A run that crawls until the site is covered and returns its counts. |
| `Crawl.Page` | What the handler's `inputs` read as `page`; `document` is null for a page that is not HTML: `id`, `run`, `url`, `status`, `headers`, `mediaType`, `body`, `document`, `depth`, `referrer`, `fetchedAt`. |
| `Crawl.FrontierEntry` | The message type of the frontier queue: `run`, `type`, `url`, `depth`, `referrer`, `lastmod`. |

## Example

Crawl a catalogue site and store each page's title, on one SQLite file:

```yaml
kind: Telo.Application
metadata: { name: CatalogueTitles, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@<version>
  QueueSqlite: oci://ghcr.io/telorun/queue-sqlite@<version>
  KvStoreSql: oci://ghcr.io/telorun/kv-store-sql@<version>
  SQLite: oci://ghcr.io/telorun/sqlite@<version>
  Sql: oci://ghcr.io/telorun/sql@<version>
  Html: oci://ghcr.io/telorun/html@<version>
targets:
  - !ref schema
  - !ref catalogue
variables:
  database: { env: CRAWL_DB, type: string, x-telo-type: Telo.HostPath, default: ./crawl.db }
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.database"
---
kind: QueueSqlite.Table
metadata: { name: frontierTable }
table: crawl_frontier
---
kind: SQLite.Table
metadata: { name: titles }
table: titles
columns:
  page_id: { type: text, primaryKey: true }
  url: { type: text, nullable: false }
  title: { type: text, nullable: false }
---
kind: SQLite.Schema
metadata: { name: schema }
connection: !ref db
tables: [!ref frontierTable, !ref titles]
---
kind: QueueSqlite.Queue
metadata: { name: frontier }
connection: !ref db
schema: !ref schema
table: !ref frontierTable
name: catalogue
retention: 7d
messageType: !ref Crawl.FrontierEntry
---
kind: Crawl.Crawler
metadata: { name: catalogue }
frontier: !ref frontier
state: { kind: KvStoreSql.Store, connection: !ref db, table: crawl_state }
userAgent: AcmeIndexer/1.0 (+https://indexer.acme.example/bot)
seeds: { urls: ["https://shop.acme.example/"], sitemapsFromRobots: true }
scope: { exclude: ["/(cart|account|search)(/|$)"] }
maxDepth: 4
maxPages: 5000
politeness: { delay: 2s }
links:
  follow: !cel "!('sort' in link.query)"
handler:
  kind: Telo.Sequence
  inputType:
    kind: Telo.JsonSchema
    schema:
      type: object
      required: [id, url, document]
      properties:
        id: { type: string }
        url: { type: string }
        document: { $ref: "telo:Html/Parsed" }
  steps:
    - name: read
      invoke:
        kind: Html.Extraction
        fields: { title: { selector: title, type: text, nullable: true } }
      inputs: { document: !cel "inputs.document" }
    - name: save
      invoke: { kind: Sql.Command, connection: !ref db }
      inputs:
        sql: !sql >-
          INSERT INTO titles (page_id, url, title)
          VALUES (${{ inputs.id }}, ${{ inputs.url }}, ${{ steps.read.result.fields.title == null ? '' : steps.read.result.fields.title }})
          ON CONFLICT (page_id) DO UPDATE SET title = excluded.title
inputs:
  id: !cel "page.id"
  url: !cel "string(page.url)"
  document: !cel "page.document"
timeout: 1m
retry: { attempts: 3 }
```

With the default `mediaTypes`, every page is HTML, so `page.document` is never null in `inputs`; listing another media type makes it nullable and `telo check` asks for a guard. Run it again to resume; pass a new `run` (`invoke: !ref catalogue` with `inputs: { run: … }`, from a `Scheduler.Cron` say) to recrawl what changed.

See [The crawler](docs/crawler.md) for every key, the outcomes and how replicas cooperate.

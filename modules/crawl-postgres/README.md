# Crawl — PostgreSQL

Keep a crawl's frontier and state in PostgreSQL, so crawler replicas on many machines drain one frontier and share one politeness budget. This is the wiring for [`crawl`](https://hub.telo.run/module/oci/ghcr.io/telorun/crawl/): one import gives a `Crawl.Crawler` the frontier, state and site store it needs, with no queue, table or store to declare.

## Why use this

- **One import** — `frontier`, `state` and `sites` are ready instances; the crawler's `frontier:`, `state:` and `sites:` are `!ref CrawlStore.frontier`, `!ref CrawlStore.state` and `!ref CrawlStore.sites`.
- **Sites shared by every replica** — `sites` keeps each site's settings, revisions, schedule, run history and the files it links to, judged on the database's clock.
- **A cluster crawls as one** — replicas split the frontier between them, and per-host delays and `maxPages` hold across all of them.
- **Resumes after a restart** — a run a restart interrupted is resumed where it stopped, since its entries and counts are in the database.
- **Starts in one line** — the exported `stack` creates the tables; an application lists it once in `targets:`.
- **Sites managed from another application** — an application managing sites imports this module with the same `name` on the same database and hands `sites` to a `Crawl.RemoteCrawler`; only the crawler application lists `stack`.
- **Several crawls, one database** — `name` names the queue and the tables, so two imports with different names do not meet.

## Exports

| Name | What it is |
| --- | --- |
| `frontier` | The URL frontier, a durable queue of `Crawl.FrontierEntry`. |
| `state` | The key/value store holding pacing, robots rules, page records and page budgets. |
| `sites` | The site store: sites, revisions, claims, runs, failure groups, files, catalogs and requests, in `<name>_sites`. |
| `stack` | A `Telo.Target` that creates the tables; list it in `targets:` before anything that crawls. |
| `Table`, `SiteStore` | Kinds for a site store in a table the application names. |

| Input | Default | What it is |
| --- | --- | --- |
| resource `connection` | required | The `PostgreSQL.Connection` the tables live on. |
| variable `name` | `crawl` | Names the queue, the tables and the migration ledger. |
| variable `retention` | `720h` | How long a completed URL stays seen; it must outlast the longest run. |

## Example

```yaml
imports:
  PostgreSQL: oci://ghcr.io/telorun/postgres@<version>
  Crawl: oci://ghcr.io/telorun/crawl@<version>
  CrawlStore:
    source: oci://ghcr.io/telorun/crawl-postgres@<version>
    resources: { connection: !ref db }
targets:
  - !ref CrawlStore.stack
  - !ref worker
---
kind: Crawl.Crawler
metadata: { name: crawler }
name: catalogue
frontier: !ref CrawlStore.frontier
state: !ref CrawlStore.state
sites: !ref CrawlStore.sites
# userAgent, timeout, retry … as in the crawl module
---
kind: Crawl.Worker
metadata: { name: worker }
crawler: !ref crawler
# each website is a Crawl.Site naming crawler: !ref crawler
```

More in [docs/postgres.md](./docs/postgres.md).

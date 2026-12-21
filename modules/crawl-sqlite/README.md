# Crawl — SQLite

Keep a crawl's frontier and state in a SQLite file, so a crawl on one machine survives a restart and resumes where it stopped. This is the wiring for [`crawl`](https://hub.telo.run/module/oci/ghcr.io/telorun/crawl/): one import gives a `Crawl.Crawler` the frontier, state and site store it needs, with no queue, table or store to declare.

## Why use this

- **One import** — `frontier`, `state` and `sites` are ready instances; the crawler's `frontier:`, `state:` and `sites:` are `!ref CrawlStore.frontier`, `!ref CrawlStore.state` and `!ref CrawlStore.sites`.
- **Sites shared by every replica** — `sites` keeps each site's settings, revisions, schedule, run history and the files it links to, judged on the database's clock.
- **Resumes after a restart** — the database lives in a durable directory the host provides, so a run interrupted by a restart is resumed where it stopped, and the next run sends the validators kept there.
- **Starts in one line** — the exported `stack` creates the tables; an application lists it once in `targets:`.
- **Several crawls, one directory** — `name` names the queue, the tables and the file, so two imports with different names do not meet.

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
| need `store` | required | A `Telo.DurableDirectory` the database file `<name>.db` is created in. |
| variable `name` | `crawl` | Names the queue, the tables, the file and the migration ledger. |
| variable `retention` | `720h` | How long a completed URL stays seen; it must outlast the longest run. |

## Example

```yaml
imports:
  Crawl: oci://ghcr.io/telorun/crawl@<version>
  CrawlStore:
    source: oci://ghcr.io/telorun/crawl-sqlite@<version>
    needs: { store: !ref store }
needs:
  store: { kind: Telo.DurableDirectory }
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

Without the forwarded need, `telo run` reads the directory from `TELO_NEED_CRAWL_STORE__STORE__PATH` (the import's alias, then `store`). More in [docs/sqlite.md](./docs/sqlite.md).

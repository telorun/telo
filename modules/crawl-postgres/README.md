# Crawl — PostgreSQL

Keep a crawl's frontier and state in PostgreSQL, so crawler replicas on many machines drain one frontier and share one politeness budget. This is the wiring for [`crawl`](https://hub.telo.run/module/oci/ghcr.io/telorun/crawl/): one import gives a `Crawl.Crawler` the two instances it needs, with no queue, table or store to declare.

## Why use this

- **One import** — `frontier` and `state` are ready instances; the crawler's `frontier:` and `state:` are `!ref CrawlStore.frontier` and `!ref CrawlStore.state`.
- **A cluster crawls as one** — replicas split the frontier between them, and per-host delays and `maxPages` hold across all of them.
- **Resumes after a restart** — an interrupted run started again with the same `run` fetches only what is left.
- **Starts in one line** — the exported `stack` creates the tables; an application lists it once in `targets:`.
- **Several crawls, one database** — `name` names the queue and the tables, so two imports with different names do not meet.

## Exports

| Name | What it is |
| --- | --- |
| `frontier` | The URL frontier, a durable queue of `Crawl.FrontierEntry`. |
| `state` | The key/value store holding pacing, robots rules, validators and run counts. |
| `stack` | A `Telo.Target` that creates the tables; list it in `targets:` before the crawler. |

| Input | Default | What it is |
| --- | --- | --- |
| resource `connection` | required | The `PostgreSQL.Connection` the tables live on. |
| variable `name` | `crawl` | Names the queue and the tables. |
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
  - !ref catalogue
---
kind: Crawl.Crawler
metadata: { name: catalogue }
frontier: !ref CrawlStore.frontier
state: !ref CrawlStore.state
# userAgent, seeds, handler, timeout, retry … as in the crawl module
```

More in [docs/postgres.md](./docs/postgres.md).

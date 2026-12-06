# Crawl — SQLite

Keep a crawl's frontier and state in a SQLite file, so a crawl on one machine survives a restart and resumes where it stopped. This is the wiring for [`crawl`](https://hub.telo.run/module/oci/ghcr.io/telorun/crawl/): one import gives a `Crawl.Crawler` the two instances it needs, with no queue, table or store to declare.

## Why use this

- **One import** — `frontier` and `state` are ready instances; the crawler's `frontier:` and `state:` are `!ref CrawlStore.frontier` and `!ref CrawlStore.state`.
- **Resumes after a restart** — the database lives in a durable directory the host provides, so an interrupted run started again with the same `run` fetches only what is left.
- **Starts in one line** — the exported `stack` creates the tables; an application lists it once in `targets:`.
- **Several crawls, one directory** — `name` names the queue, the tables and the file, so two imports with different names do not meet.

## Exports

| Name | What it is |
| --- | --- |
| `frontier` | The URL frontier, a durable queue of `Crawl.FrontierEntry`. |
| `state` | The key/value store holding pacing, robots rules, validators and run counts. |
| `stack` | A `Telo.Target` that creates the tables; list it in `targets:` before the crawler. |

| Input | Default | What it is |
| --- | --- | --- |
| need `store` | required | A `Telo.DurableDirectory` the database file `<name>.db` is created in. |
| variable `name` | `crawl` | Names the queue, the tables and the file. |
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
  - !ref catalogue
---
kind: Crawl.Crawler
metadata: { name: catalogue }
frontier: !ref CrawlStore.frontier
state: !ref CrawlStore.state
# userAgent, seeds, handler, timeout, retry … as in the crawl module
```

Without the forwarded need, `telo run` reads the directory from `TELO_NEED_CRAWL_STORE__STORE__PATH` (the import's alias, then `store`). More in [docs/sqlite.md](./docs/sqlite.md).

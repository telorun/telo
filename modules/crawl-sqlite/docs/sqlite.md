---
description: "The SQLite wiring of the crawl module: what one import exports, the durable directory it needs, and how two crawls share a directory."
sidebar_label: Crawl — SQLite
---

# `CrawlSqlite`

> Examples assume this module is imported under alias `CrawlStore` and `crawl` under `Crawl`.

How a crawl behaves is [`crawl`'s](https://hub.telo.run/module/oci/ghcr.io/telorun/crawl/); this page is what the SQLite wiring decides.

## What one import holds

A SQLite file `<name>.db` inside the durable directory, with a table `<name>_frontier` for the queue named `<name>` and a table `<name>_state` for the key/value store. `stack` runs the schema that creates the frontier table; the state table is created by the store on first use.

An application starts the stack, then the crawler:

```yaml
targets:
  - !ref CrawlStore.stack
  - !ref catalogue
```

## The durable directory

The library asks for a `Telo.DurableDirectory` named `store`, with the default `single-writer` access: SQLite relies on file locks, so no second process may open the file. Forward the application's own need, or supply a fulfilment, at the import:

```yaml
imports:
  CrawlStore:
    source: oci://ghcr.io/telorun/crawl-sqlite@<version>
    needs: { store: !ref store }
```

For a crawl on several machines use `crawl-postgres`.

## Two crawls in one directory

Import the library twice with different `name` variables. Each gets its own file, queue and tables. Two imports with one `name` share a file and so a queue name, which is refused.

## Retention

`retention` is how long a completed URL stays seen. A run longer than it crawls URLs found late a second time, so set it above the longest run. The default is 30 days.

---
description: "The PostgreSQL wiring of the crawl module: what one import exports, the connection it borrows, and how replicas and several crawls share a database."
sidebar_label: Crawl — PostgreSQL
---

# `CrawlPostgres`

> Examples assume this module is imported under alias `CrawlStore` and `crawl` under `Crawl`.

How a crawl behaves is [`crawl`'s](https://hub.telo.run/module/oci/ghcr.io/telorun/crawl/); this page is what the PostgreSQL wiring decides.

## What one import holds

A table `<name>_frontier` for the queue named `<name>` and a table `<name>_state` for the key/value store, both on the connection the application hands over. `stack` runs the schema that creates the frontier table; the state table is created by the store on first use.

```yaml
targets:
  - !ref CrawlStore.stack
  - !ref catalogue
```

## Replicas

Run the same application on several machines against one database. Each replica drains the one frontier, host slots and the page budget are settled in the state table by compare-and-set, and each returns when the frontier is empty everywhere.

## Two crawls in one database

Import the library twice with different `name` variables. Each gets its own queue and tables. Two imports with one `name` claim one queue name and are refused.

## Retention

`retention` is how long a completed URL stays seen. A run longer than it crawls URLs found late a second time, so set it above the longest run. The default is 30 days.

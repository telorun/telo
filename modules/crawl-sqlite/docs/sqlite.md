---
description: "The SQLite wiring of the crawl module: what one import exports, the durable directory it needs, a site store in a table of your own, and how two crawls share a directory."
sidebar_label: Crawl — SQLite
---

# `CrawlSqlite`

> Examples assume this module is imported under alias `CrawlStore` and `crawl` under `Crawl`.

How a crawl behaves is [`crawl`'s](https://hub.telo.run/module/oci/ghcr.io/telorun/crawl/); this page is what the SQLite wiring decides.

## What one import holds

A SQLite file `<name>.db` inside the durable directory, with a table `<name>_frontier` for the queue named `<name>`, a table `<name>_state` for the key/value store and a table `<name>_sites` for the site store `sites`. `stack` runs the schema that creates the frontier and site tables; the state table is created by the store on first use.

The schema's migration ledger is named after the stack's `name` (`telo_schema_<name>_*` tables in the file).

An application starts the stack, then what crawls:

```yaml
targets:
  - !ref CrawlStore.stack
  - !ref worker
```

## The durable directory

The library asks for a `Telo.DurableDirectory` named `store`, with the default `single-writer` access: SQLite relies on file locks, so no second process may open the file. Forward the application's own need, or supply a fulfilment, at the import:

```yaml
imports:
  CrawlStore:
    source: oci://ghcr.io/telorun/crawl-sqlite@<version>
    needs: { store: !ref store }
```

A SQLite store therefore belongs to one application: a crawler application and another application managing its sites cannot share it. Manage sites from the crawler application itself, or keep them in `crawl-postgres`, whose store two applications share. For a crawl on several machines use `crawl-postgres` too.

## A site store in a table of your own

The ready `sites` store keeps its rows in `<name>_sites`. An application that keeps sites under its own table name, in its own schema, declares the table with this module's `Table` kind — the application names the table; its columns and indexes belong to the store — lists it in its engine `Schema`, and declares a `SiteStore` over it:

```yaml
kind: CrawlStore.Table
metadata: { name: siteTable }
table: acme_sites
---
kind: CrawlStore.SiteStore
metadata: { name: siteStore }
connection: !ref db
schema: !ref schema
table: !ref siteTable
```

`schema` must list `siteTable` and sit on `connection`. How the store keeps its rows, judges time and claims sites is [`crawl-sql`'s](https://hub.telo.run/module/oci/ghcr.io/telorun/crawl-sql/).

## Two crawls in one directory

Import the library twice with different `name` variables. Each gets its own file, queue and tables. Two imports with one `name` share a file and so a queue name, which is refused.

## Retention

`retention` is how long a completed URL stays seen. A run longer than it crawls URLs found late a second time, so set it above the longest run. The default is 30 days.

## Upgrading from 0.3

Earlier releases kept the schema's history in the default ledger (`telo_schema_migrations`, `telo_schema_versions`, `telo_schema_tombstones`). From this release it is `telo_schema_<name>_*`, which starts empty; the old ledger tables are no longer read and stay in the file until you drop them. Keep the `name` you used before, since it also names the file, the queue and the tables.

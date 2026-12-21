---
description: "The PostgreSQL wiring of the crawl module: what one import exports, the connection it borrows, a site store in a table of your own, and how replicas, two applications and several crawls share a database."
sidebar_label: Crawl — PostgreSQL
---

# `CrawlPostgres`

> Examples assume this module is imported under alias `CrawlStore` and `crawl` under `Crawl`.

How a crawl behaves is [`crawl`'s](https://hub.telo.run/module/oci/ghcr.io/telorun/crawl/); this page is what the PostgreSQL wiring decides.

## What one import holds

A table `<name>_frontier` for the queue named `<name>`, a table `<name>_state` for the key/value store and a table `<name>_sites` for the site store `sites`, all on the connection the application hands over. `stack` runs the schema that creates the frontier and site tables; the state table is created by the store on first use.

The schema's migration ledger is named after the stack's `name` (`telo_schema_<name>_*` tables), so two stacks with different names share a database without sharing a history.

```yaml
targets:
  - !ref CrawlStore.stack
  - !ref worker
```

## Replicas

Run the same application on several machines against one database. Each replica's worker claims due sites and drains the one frontier, host slots are settled in the state table by compare-and-set, and a run's counts and page and filter call budgets are settled in the site table, exact across replicas.

During a rolling deploy, replicas of two releases share the tables. A release that changes one of the store's indexes adds it under a new name rather than redefining the old one, so neither release rebuilds the other's indexes.

## Two applications

A crawler application and an application managing its sites through a `Crawl.RemoteCrawler` share one database. The site table has one managing application, the crawler's: only it lists `stack` in `targets:`. The managing application imports this module with the same `name` on the same database, hands `sites` to its remote crawler and targets nothing of this module:

```yaml
imports:
  CrawlStore:
    source: oci://ghcr.io/telorun/crawl-postgres@<version>
    resources: { connection: !ref db }
targets:
  - !ref operate
---
kind: Crawl.RemoteCrawler
metadata: { name: crawler }
name: shops
sites: !ref CrawlStore.sites
```

Boot the crawler application first. Until it has created the table, every site operation of the managing application fails with `ERR_CRAWL_STORE_UNAVAILABLE` and `reason: tableMissing`.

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

An application's own tables sit beside the crawl's in one database: declare a `Postgres.Schema` for them and list both it and `CrawlStore.stack` in `targets:`. The application's schema keeps its history in the default `telo_schema_*` ledger, the crawl stack's in `telo_schema_<name>_*`, so neither reconciles the other's tables.

```yaml
targets:
  - !ref appSchema
  - !ref CrawlStore.stack
---
kind: Postgres.Schema
metadata: { name: appSchema }
connection: !ref db
tables: [!ref notes]
```

If the application's schema names a `ledger`, it must differ from the stack's `name`.

## Two crawls in one database

Import the library twice with different `name` variables. Each gets its own queue, tables and migration ledger, and reads only its own sites and runs; a site of one crawl is not found by the other. Two imports with one `name` claim one queue name and are refused.

```yaml
imports:
  Shops: { source: oci://ghcr.io/telorun/crawl-postgres@<version>, variables: { name: shops }, resources: { connection: !ref db } }
  Blogs: { source: oci://ghcr.io/telorun/crawl-postgres@<version>, variables: { name: blogs }, resources: { connection: !ref db } }
targets:
  - !ref Shops.stack
  - !ref Blogs.stack
```

## Upgrading from 0.3

Earlier releases kept the schema's history in the default ledger (`telo_schema_migrations`, `telo_schema_versions`, `telo_schema_tombstones`). From this release it is `telo_schema_<name>_*` (`telo_schema_crawl_*` for the default `name`), which starts empty; the old ledger tables are no longer read and stay in the database until you drop them. Keep the `name` you used before, since it also names the queue and the tables.

## Retention

`retention` is how long a completed URL stays seen. A run longer than it crawls URLs found late a second time, so set it above the longest run. The default is 30 days.

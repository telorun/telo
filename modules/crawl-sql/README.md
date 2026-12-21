# Crawl storage — SQL

Crawled websites kept in the application's own database. This is the shared half of the SQL site stores: it owns the site store contract's implementation, and the engine modules — [`crawl-sqlite`](https://hub.telo.run/module/oci/ghcr.io/telorun/crawl-sqlite/) and [`crawl-postgres`](https://hub.telo.run/module/oci/ghcr.io/telorun/crawl-postgres/) — add the table kind, the concrete store and a ready `sites` instance. Import an engine module, not this one.

## Why use this

- **Your own database** — every site, revision, run, failure group, file, catalog and request lives in one table you declare and list in the engine `Schema`, which creates and migrates it.
- **One clock for every replica** — claims, due instants, probe turns and expiries are judged on the database's clock, so replicas whose host clocks disagree still agree on who holds a site.
- **Exact counts under redelivery** — each page's contribution to its run is one row, replaced only by a later delivery, so a run's counts and failure groups count every page once.
- **Fenced claims** — a site, a run probe and a request are claimed under a token that only grows, so a replica whose claim was taken over writes nothing.

## Kinds

| Kind | Role | Purpose |
| --- | --- | --- |
| `CrawlSql.SiteStore` | abstract | The contract an engine's `SiteStore` implements: `connection`, `schema` and the `table`. |

See [docs/sql-store.md](docs/sql-store.md) for the table, the clock and the statements, and [the site store contract](https://hub.telo.run/module/oci/ghcr.io/telorun/crawl/) it implements.

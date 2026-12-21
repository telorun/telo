---
description: "How the SQL site store keeps crawled sites in one table: row kinds, the database clock, conditional writes, entry rows and failure groups, and the indexes each read rests on."
sidebar_label: Crawl — SQL store
---

# `CrawlSql`

How a site store behaves is [`crawl`'s site store contract](https://hub.telo.run/module/oci/ghcr.io/telorun/crawl/); this page is what the SQL implementation decides. Import [`crawl-sqlite`](https://hub.telo.run/module/oci/ghcr.io/telorun/crawl-sqlite/) or [`crawl-postgres`](https://hub.telo.run/module/oci/ghcr.io/telorun/crawl-postgres/): each holds a `Table` kind, a `SiteStore` narrowing the slots to its own kinds, and a ready `sites` store whose table its `stack` creates.

## One table

A store keeps every row in one table the application names, declared with the engine module's `Table` kind and listed in the engine `Schema`, which creates and migrates it; the store issues no DDL. Every column is internal, so no row contract sees one. Rows are told apart by `row_kind`:

| Row kind | One per | Holds |
| --- | --- | --- |
| `site` | crawler and site name | enabled, the declared claim, active and latest revision, due instant, due claim, the run in progress, who created and changed it |
| `revision` | site and number | the document, its digest, who saved it and when |
| `run` | run | pin, start, finish, outcome, reason and every count, and the page fetches and filter calls taken (`fetches_taken`, `filter_calls_taken`) |
| `failure` | finished run and failure group | code, subject, pages, data and examples |
| `entry` | run and URL | one page's outcome, counts and failure under its latest delivery |
| `fetch` | run and URL | the latest attempt that took a page fetch of the run's budget |
| `file` | site and URL | the file's last known answer, first and last sighting and run, change and gone instants |
| `catalog` | crawler and digest | the catalog document and its lease |
| `preview`, `proposal` | request | input, state, claim, result or failure, expiry |

Every row carries the crawler's `name`, and no call reads another crawler's rows, so several crawlers share one table. There are no foreign keys; deleting a site deletes its rows of every kind in one transaction.

## The database clock

A transaction reads the database's current instant once, at its first need, and binds that instant wherever it writes or compares one, so a lease written by one replica is judged by another on the same clock, and two columns one call writes hold the same instant. A span — a lease, an expiry, a due delay — is added to that instant. Instants are stored in the engine's timestamp form: fixed-width UTC text on SQLite, `timestamptz` on PostgreSQL. A schema instance that cannot render the current instant, bind one, skip locked rows or bind a list as one value is refused when the store is created.

## Conditional writes

Every write that must happen once is one statement whose `WHERE` holds the expectation — a site's latest revision, a claim's token, the run a site holds — and that answers the row it changed, so two replicas racing for one site, one name or one revision get one winner. A claim of due sites, a probe turn, a request claim, a sweep and a purge select their rows with the engine's lock-skipping clause, so concurrent claimants pass over each other's rows; SQLite has one writer, so a transaction takes its write lock when it opens.

## Entries and failure groups

Each settled frontier entry is one `entry` row keyed by run and URL digest, written by an insert that runs only while the site row still holds the run and that replaces an existing row only from an equal or higher delivery attempt. A run's counts are a `GROUP BY` over its entries, so reading a running run's counts costs every entry it has settled; its failure groups are read in one statement — each group's size, first instant and first 10 pages, by window functions — and capped in code: the first 50 groups with a subject, the rest folded into their code's group with no subject. A file sighting is written the same way, by an insert that runs only while the site row still holds the sighting's run, so a delivery of a run another run replaced, or that ended, adds and changes no file. Finishing a run writes its counts onto the `run` row and one `failure` row per group, so a finished run reads the same after its entries are swept. A run's budgets are two counters on its `run` row, separate from the settled `filter_calls` count, which a redelivery resets: `takeFilterCall` is one `UPDATE` that adds one while the counter is below `max` and the site row still holds the run, and `takeFetch` is the same `UPDATE` on `fetches_taken`, run only while no `fetch` row of the URL holds the attempt or a higher one, followed by the upsert of that row. The counter is taken first, so a crash between the two takes again and under-spends, and the database's conditional update serializes racing takes. Nothing expires: the counters are deleted with the run. A sweep deletes the entries and `fetch` rows of finished runs in bounded batches, one run at a time, marking a run swept once none is left; `pruneRuns` and `deleteSite` delete them with their runs.

## What each read rests on

An index whose columns, uniqueness or predicate change ships under a new name, never under the name it had, so replicas of two releases running side by side during a rollout never rebuild each other's indexes.

Every index is partial on the row kind it serves, so writing an entry maintains only the entry indexes, and each statement names its row kind as a literal so the engine matches it to the index:

- a site by name (unique) and by its due instant; any row by public id (unique);
- revisions by site and number (unique);
- runs by site and start, for history pages, and by crawler, state and start, for sweeps;
- failure rows by run; fetch rows by run and URL digest (unique, `crawl_<table>_fetch`); entries by run and URL digest (unique), and a run's failed entries by run, code, settling instant and URL digest, so a running run's failure groups read only its failed entries;
- files by site and URL digest (unique), by site and first sighting — two indexes, one over the files still answering and one over those gone, so a page of either kind reads only its own rows and a listing of both merges a page from each — and by site and last run, for pruning;
- catalogs by crawler and digest (unique); a write of a catalog deletes the crawler's lapsed catalogs older than its newest live one, so the catalogs a read visits stay few;
- requests by crawler, state and creation, for claims and purges, and by crawler, name and creation, for listings; proposals also by crawler and creation, and a unique index over the pending or running proposal of each name.

On PostgreSQL the name, public id and URL digest columns compare in binary order (`collation: C`), so a listing's order and its paging positions are the same on both engines.

# Site store contract

This page is normative for a **storage backend**: a kind extending `Crawl.SiteStore`. Its instance is written against the TypeScript interfaces the module ships through its `exports.code` specifier:

```ts
import { isCrawlSiteStore, type CrawlSiteStore, type SiteStoreTransaction } from "@telorun/crawl";
```

Importing them is optional: the crawl recognises a store by its methods alone (`isCrawlSiteStore`).

## The division of labour

**A store stores and answers outcomes.** Which site runs where, what a revision must hold, when a site is due again, how a run completes, every refusal code and every message are decided by the crawl's operations and worker, once, for every backend. A store method answers data, `undefined` or `false` for "not so", never an error code; a failure of the storage itself is thrown, and the caller reports it as `ERR_CRAWL_STORE_UNAVAILABLE` (`reason: unreachable`). A store whose table does not exist yet — the application that creates it has not booted — throws a `SiteStoreTableMissing` (any error carrying `siteStoreTableMissing: true`, `isSiteStoreTableMissing`), which the caller reports with `reason: tableMissing`.

**A store judges time on its own clock.** Every lease, due instant, claim, probe turn and expiry is compared against the store's clock: a caller hands in durations (`Telo.Duration` values) and reads instants (`Telo.Timestamp` values) back. Replicas whose host clocks disagree still agree on who holds a claim. An instant a caller hands in (`dueAt: { at }`, a paging position, a run's `startedAt`) is one the store answered earlier.

**One transaction, one instant.** `tx.now()` is the transaction's reading of the clock, taken at its first need; every instant the transaction writes or compares is that one, so two columns one call writes hold the same instant, and `observedAt` on every site it answers is it.

**A store keeps documents whole.** A revision's document, a catalog, a request's input, result and failure, a failure's `data` and an example's `data` are plain JSON, kept and answered unchanged. A store never reads inside them.

**Identity is the caller's.** Public ids — `sit_…`, `run_…`, `prv_…`, `prp_…` — are minted by the caller and stored as given; a store keeps any internal key of its own and never answers it.

**Every row belongs to one crawler.** Every method takes the crawler's durable `name` as `crawler`, and nothing one crawler stores is seen by another's calls.

## The store

- `transaction(body, ctx?)` — runs `body` in one transaction and answers what it returns. A throw from `body` rolls back every write it made. Rows read with `lock: true` are held until the transaction ends. `claimDue`, `probeRuns`, `claimRequest`, `sweepEntries` and `purgeRequests` pass over rows another open transaction holds.

## Sites

A site row is `StoredSite`: `id`, `crawler`, `name` (unique per crawler), `enabled`, `declaredUntil` and `declared` (the declared claim and whether it is live at `observedAt`), `activeRevision`, `latestRevision` (0 for none), `dueAt`, `claim` (`{ owner, token, until }`, live or lapsed, null when released), `run` (`{ id, revision, startedAt, seeded, unpreparedAt }`, `revision` null for a run pinned to the declaration), `probeUntil`, `createdAt` / `createdBy`, `updatedAt` / `updatedBy` and `observedAt`.

- `site({ crawler, id | name, lock? })` — one row, or `undefined`.
- `sites({ crawler, names?, after?, limit })` — rows in ascending `name` by code point, strictly after `after`; `names` restricts them, an empty list answering none.
- `countSites({ crawler, names? })`.
- `insertSite({ crawler, id, name, enabled, actor })` — a row with no revision, no active revision and no due instant; `undefined` when the name is taken.
- `updateSite({ crawler, id, expect?, set, actor })` — **one conditional write**: the patch lands only when every expectation holds, answering the row after it, else `undefined`. Every update records `actor` and the instant.
  - Expectations: `latestRevision`, `activeRevision` (null: none), `enabled`, `declared` (the claim live or not), `claimToken` (a claim is held under this token), `claimFree` (no live claim), `runId` (null: none), `runSeeded`, `runUnprepared` (the stamp set or not).
  - Patch: `enabled`, `activeRevision`, `latestRevision`, `dueAt` (`{ at }`, `{ in }` from the transaction's instant, or null), `claim` (`{ owner, lease }` takes a new claim and grows the token by one; null releases it and keeps the token), `claimLease` (extends the held claim, same token), `run` (`{ id, revision, startedAt }` sets the run unseeded, unstamped and unprobed; null clears it), `runSeeded: true`, `runUnprepared` (true stamps the transaction's instant unless a stamp is set, false clears it).
  - Members acting on one claim or run combine: beside a `claim` that takes one, `claimLease` is that claim's lease; beside a `run` that sets one, `runSeeded` and `runUnprepared` set that run's flags (`runUnprepared: true` stamps the transaction's instant). Beside `claim: null` or `run: null` they change nothing.
- `claimDeclared({ crawler, sites: [{ name, id }], lease, renewBelow, actor })` — for each name (a repeated name counts once, its first id kept), one outcome:
  - `created`: no row existed; one is created enabled, due now, with its declared claim, under the given id.
  - `taken`: the row's claim was not live; it is claimed, `activeRevision` is cleared and the site is due now. `enabled` is never changed.
  - `renewed`: the claim was live with less than `renewBelow` left; it now lasts `lease` from the transaction's instant.
  - `held`: the claim was live with at least `renewBelow` left, or another transaction claimed it in between; nothing is written.
- `claimDue({ crawler, owner, lease, limit, declaredNames })` — claims, under a fresh token each, up to `limit` rows that are enabled, hold no live claim, have work and that this caller may run, earliest first, and answers them claimed. A row has work when it has no run and is due, or holds a run not yet seeded. A caller may run a new run of a row whose declared claim is live only under a name in `declaredNames`, of any other row only with an active revision, and a run in progress pinned to a revision always, pinned to the declaration only under a name in `declaredNames`. The list may be long: a backend is not limited by its length.
- `nextDue({ crawler, declaredNames })` — how long until a row `claimDue` would claim with the same names has work (the later of its due instant and the lapse of a live claim; now for an unseeded run), `0` when one has already; `undefined` for none.
- `probeRuns({ crawler, interval, limit })` — takes the probe turn of up to `limit` rows holding a seeded run whose turn has lapsed, for `interval`, oldest run first.
- `deleteSite({ crawler, id, expect? })` — when the expectations hold, deletes the row with its revisions, runs, failure groups, entries, taken fetches and files in the transaction; `false` when nothing was deleted.

## Revisions

A revision is `StoredRevision`: `site`, `revision`, `digest`, `document`, `savedAt` and `savedBy`. It is written once and never changed.

- `revisions({ crawler, site, revisions?, before?, limit? })` — newest first; `revisions` restricts them to those numbers, `before` to lower numbers.
- `insertRevision({ crawler, site, revision, digest, document, actor })` — `undefined` when the number is taken.

## Runs

A run is `RunRecord`: `id`, `site`, `revision` (null for the declaration), `state` (`running` | `finished`), `outcome` (`completed` | `abandoned`, null while running), `reason`, `startedAt`, `finishedAt` and `counts` (null while running). Its counts are `RunCounts`: `handled`, `unchanged`, `extractionFailed`, `identified`, `redirected`, `httpError`, `failed`, `disallowed`, `limited`, `skipped` and `sitemaps` — entries by outcome — and `extracted`, `filterLimited`, `linksFollowed`, `filterCalls`, `filterCacheHits` and `newFiles`, the sums of what entries contributed.

- `insertRun({ crawler, site, id, revision })` — records the run as started at the transaction's instant.
- `runs({ crawler, site, before?, limit })` — newest first by `startedAt`, then id; `before: { startedAt, run }` continues after that run.
- `countRuns`, `run({ crawler, site, run })`.
- `lastCompletedRun({ crawler, site, outcomes? })` — the newest finished run whose outcome is listed (both by default).
- `runTotals({ crawler, run })` — a running run's counts aggregated from its entries, a finished one's from its record; `undefined` for an unknown run.
- `runFailures({ crawler, run, examples })` — the run's failure groups (below); with `examples: false`, each group's `examples` is empty.
- `finishRun({ crawler, site, run, outcome, reason, failures })` — when the run is running, finishes it at the transaction's instant, records its counts and failure groups as its entries hold them and adds `failures` — failures of the run itself, `{ code, subject?, data }`, each subject member not given null, with `pages: 0` — after them; else `undefined`. It does not touch the site row: the caller clears the run there in the same transaction.
- `pruneRuns({ crawler, site, keep })` — deletes the site's finished runs beyond the newest `keep`, with their failure groups, entries and taken fetches, and every file of the site last seen in one of them; answers how many runs it deleted. A running run is never pruned.

## Entries

An entry is one frontier entry's contribution to its run, under one delivery: `EntrySettlement` — `site`, `run`, `urlKey` (unique within the run), `attempt`, `url`, `outcome`, `counts` (`extracted`, `filterLimited`, `linksFollowed`, `filterCalls`, `filterCacheHits`, `newFiles`) and `failure` (`code`, the subject — `pageType`, `field`, `handler`, `status`, `reason`, `causeCode`, each null where the code has none — `referrer`, `linkText`, `displayMessage` and `data`, or null).

- `settleEntry(entry)` — writes the contribution when the site row still holds the run and no contribution of a higher `attempt` stands; an equal attempt replaces it. Answers whether it was written. So a run's counts are exact under redelivery: each entry counts once, as its latest delivery settled it.
- `sweepEntries({ crawler, limit })` — deletes up to `limit` entries and taken fetches of finished runs (each counted) and answers `{ deleted, more }`, `more` telling whether a finished run still holds either. A finished run's counts and failures stay on its record.
- `takeFetch({ crawler, site, run, urlKey, attempt, max })` — takes one of the run's `max` page fetches for an entry's attempt, as one conditional write: `true` when the attempt holds a fetch (already, or newly taken because the run's taken count is below `max`), `false` when the budget is spent, `undefined`, writing nothing, when the site row no longer holds the run (as `upsertFile`). The take is recorded per run and `urlKey` with the latest attempt that took it: a redelivered attempt with a higher number takes again, the deferrals of one attempt keep the fetch they took, and repeating an attempt answers `true` without taking again.
- `takeFilterCall({ crawler, site, run, max })` — takes one of the run's `max` link filter calls, with the same three answers and no marker.

A take is never handed back, so a worker that crashed after taking under-spends the budget and none over-spends it. The budgets belong to the run: they have no expiry, so a run paused for any time keeps what it took, and `finishRun`'s record, `pruneRuns` and `deleteSite` delete the run's takes with the run.

### Failure groups

A run's failing entries are grouped by code and subject. Groups with a subject are ordered by the instant their first entry settled, then code, then subject; **a run holds the first 50**, and an entry of any later subject joins its code's group with no subject, which does not count toward the 50. Each group is `RunFailure`: the code and subject, `pages` (its entries), `data` (its first entry's) and `examples` — its first 10 entries, oldest first, each `{ url, referrer, pageType, linkText, displayMessage, data }`. Groups are answered in the same order, a run's own failures last.

## Files

A file is `StoredFile`: `site`, `urlKey` (unique per site), `url`, `mediaType`, `size`, `fileName`, `lastModified`, `etag`, `referrer`, `link` (`{ url, text, rel, nofollow }` or null), `firstSeenAt`, `lastSeenAt`, `firstRun`, `lastRun`, `changedAt` and `goneAt`.

- `upsertFile(sighting)` — records one sighting in a run, **only while the site row still holds that run**; else it writes nothing and answers `undefined`, so a delivery of a run another run replaced or that ended adds no file and changes none. `lastSeenAt` and `lastRun` move. A first sighting takes every member, `changedAt` its instant and `goneAt` too when it answered `gone`. After that, by `response`:
  - `fetched` — every member is taken, `goneAt` cleared, and `changedAt` moves when `etag`, `lastModified` or `size` differs (null equals only null);
  - `notModified` — seen only, `goneAt` cleared;
  - `gone` — `goneAt` is set unless it is.
  Answers the file and `newInRun`: whether its first sighting was in this sighting's run, the same for every redelivery.
- `files({ crawler, site, mediaTypes?, gone?, before?, limit })` — newest `firstSeenAt` first, then `urlKey` descending. `mediaTypes` holds exact types and ranges (`application/*`, `*/*`), an empty list matching none; `gone: true` answers gone files only, `false` present ones only.
- `countFiles` — the same filters.

## Catalogs

A catalog is `StoredCatalog`: `crawler`, `digest`, `document`, `firstPublishedAt`, `publishedAt` (the last publication or renewal), `expiresAt` and `live`.

- `publishCatalog({ crawler, digest, document, lease, renewBelow })` — writes the catalog, or renews its lease when less than `renewBelow` is left (a lapsed one included), to `lease` from the transaction's instant; answers it and whether it was written. Writes per build do not grow with the number of replicas publishing it.
- `liveCatalogs({ crawler })` — unexpired ones, newest `publishedAt` first.
- `latestCatalog({ crawler })` — the one published or renewed last, live or not.

A write of `publishCatalog` deletes the crawler's lapsed catalogs published or renewed before its newest live one, so the catalogs a crawler keeps are those live plus at most the ones lapsed since the newest live one's last renewal; with none live nothing is deleted, and `latestCatalog` still answers the last one. A lapsed catalog deleted that way and published again is a new one, with a new `firstPublishedAt`.

## Requests

A preview or proposal request is `StoredRequest`: `kind`, `id`, `crawler`, `name` (the site name, or null), `digest` (of `input`), `input`, `state` (`pending` | `running` | `completed` | `failed`), `actor`, `createdAt`, `startedAt`, `finishedAt`, `result`, `failure`, `claim` and `expiresAt`.

- `insertRequest({ kind, id, crawler, name, digest, input, actor })` — stores it pending: `{ status: created }`. **One proposal per crawler and name is pending or running at a time**: while one is, a proposal for that name is not stored, and `{ status: inProgress, request }` answers the one in progress, whose `digest` tells a repeat from another request.
- `request({ crawler, kind, id })`; `requests({ crawler, kind, name?, before?, limit })` — newest `createdAt` first, then id.
- `countRequests({ crawler, kind, name? })` — how many requests `requests` lists across every page with the same `kind` and `name`.
- `claimRequest({ crawler, kind, owner, lease })` — claims the oldest pending request, or a running one whose claim lapsed, under a fresh token; it becomes `running`, `startedAt` set at its first claim.
- `renewRequest({ …, token, lease })` / `finishRequest({ …, token, state, result, failure, retention })` — act only while the token holds the claim, answering whether they did. A finished request is kept for `retention`.
- `purgeRequests({ crawler, kind, limit })` — deletes up to `limit` finished requests past their retention.

## What every backend must hold

- Every conditional write is one statement, or holds what it read locked: two replicas racing for one claim, one name or one revision number get one winner.
- A fencing token only grows, so a holder whose claim was taken over writes nothing under its old token.
- Paging orders are total: equal instants are ordered by the id or key named above.

[`crawl-sql`](https://hub.telo.run/module/oci/ghcr.io/telorun/crawl-sql/) is the backend for SQLite and PostgreSQL. A backend proves itself against the contract suite at `tests/__fixtures__/site-store-suite`, a library taking its store as the `store` resource input.

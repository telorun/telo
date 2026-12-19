---
status: draft
priority: medium
depends-on: []
packages: [modules/crawl, modules/crawl-sql, modules/crawl-sqlite, modules/crawl-postgres, modules/crawl-ai, modules/html, modules/queue, modules/queue-sql, modules/queue-sqlite, modules/queue-postgres, analyzer, apps/authoring-agent, apps/hub]
refinement: not-ready
---

# Crawl sites

## Problem

`Crawl.Crawler` crawls one site per declaration, and everything about that site is fixed in the manifest. An application that crawls a changing list of websites cannot be written.

- **Sites are created while the app runs.** An operator adds a site in a screen, an API call or an AI-assisted flow. Today each site needs a manifest edit and a deploy: its seeds, scope patterns, depth, politeness and handler are all keys of the crawler.
- **Each site has its own frequency.** A news site is recrawled hourly, a catalogue weekly. Today a `Scheduler.Cron` per site is wired by hand, and its schedule is fixed at load.
- **What to crawl is per site.** URL patterns, CSS selectors, which pages are listings, which are articles, which are noise. Nothing stores these as data that can be edited, versioned and judged before it runs.
- **Setting up a site is manual and error-prone.** Someone reads the site and writes selectors and patterns by hand, with no check that they work on real pages before the crawl starts.
- **Noise pages cannot be filtered by judgement.** `links.follow` is a pure CEL boolean over the link and page. It cannot call anything, so a model cannot decide that `/tag/*` and `/page/17` are not worth following.

Keyed pools (one crawler member per site) were weighed and lose: a member's fields are fixed when it is built, so a stored `links.follow` cannot be typed CEL and extraction selectors taken from data leave the output untyped; an edit takes effect only when the member retires; and every replica would build workers for every active site.

## Constraints

None.

## Surface

**Added**
- `Crawl.Site` — a provider holding one site's configuration. It is declared in a manifest or saved at run time, and both are judged as the same kind.
- `Crawl.Site` keys `crawler`, `name`, `seeds`, `scope`, `maxDepth`, `maxPages`, `politeness`, `links.selector`, `links.follow`, `links.filter`, `links.inputs`, `links.maxFilterCalls`, `credential`, `schedule.every`, `pageTypes`, `review.maxExtractionFailureRatio` — what a site says about itself. `name` is the site's durable identity, unique per crawler.
- `Crawl.Site` page-type keys `pageTypes[].name`, `pageTypes[].match.urls`, `pageTypes[].match.selector`, `pageTypes[].match.when`, `pageTypes[].extract`, `pageTypes[].record` — an ordered list, the first match wins; the `match` conditions are ANDed. `extract` is an `Html.Extraction` and requires `record`; `record` is the operation called for the page.
- `Crawl.SiteDefinition` — the stored spelling of a `Crawl.Site`: keys where a declared site writes references, and `extract` without its `kind`.
- `Crawl.Crawler` keys `store`, `credentials`, `records`, `linkFilters` — what a crawler offers its stored sites: each a map from a key to a reference.
- `Crawl.Worker` (key `crawler`) — a service that claims due sites and drains the frontier; listed in `targets:`.
- `Crawl.SiteStore` — the abstract a site store implements, with a SQL family: `crawl-sql` (the engine-neutral store) and `crawl-sqlite` / `crawl-postgres`.
- `CrawlSqlite.SiteStore` / `CrawlPostgres.SiteStore` and `SiteTable` — the engine stores and their table; both modules also export a `sites` instance and list the table in their exported `stack`.
- Operations, each holding `crawler`:
  - `Crawl.SaveSite` — `{ actor, site, expectedVersion? }` → `{ site, revision, version, changed }`.
  - `Crawl.ActivateSite` — `{ actor, name, revision }`.
  - `Crawl.SetSiteEnabled` — `{ actor, name, enabled }`.
  - `Crawl.DeleteSite` — `{ actor, name }`.
  - `Crawl.GetSite` — `{ name }` → the site, its `activeRevision`, `lastRun` (`run`, `revision`, `startedAt`, `finishedAt`, `counts`) and `review`.
  - `Crawl.ListSites` — `{ cursor?, limit? }`, the same per site.
  - `Crawl.StartRun` — `{ name }` → `{ run }`, starts a run now.
  - `Crawl.CrawlSite` — `{ name }` → the run counts; starts or resumes a run and works the frontier in the calling process.
  - `Crawl.Preview` — `{ site, samples | urls }` → the findings and, per sample, status, page type, extracted record or error, and links followed and dropped; writes nothing.
- `Crawl.Link`, `Crawl.Actor` — shapes.
- `Html.Field` — the extraction field vocabulary, exported as a named shape; html also exports its extraction as code.
- `CrawlAi.ProposeSite` (keys `crawler`, `model`; inputs `actor`, `seed`, `instructions`, `records`) — samples a site, asks a model for the parts of a definition it may decide, verifies them with `Crawl.Preview`, saves a passing one as a draft.
- `CrawlAi.LinkFilter` (key `model`; reads `instructions` from `links.inputs`) — a link filter whose decision is a model's.
- Run counts `extracted`, `extractionFailed`, `filterLimited` (every count is of pages); `Crawl.Page` members `site` (`id`, `name`, `revision`, null for a declared site) and `pageType`; `Crawl.FrontierEntry` member `site`.
- Site id `sit_` followed by 22 base-62 characters; frontier entry id `<site id>/<run id>/<url digest>`.
- Derived review reasons `draft`, `invalid`, `extractionFailing`.
- Codes `ERR_CRAWL_SITE_INVALID` (`data.issues`: `{ pointer, code, message }`), `ERR_CRAWL_VERSION_CONFLICT`, `ERR_CRAWL_SITE_NOT_FOUND`, `ERR_CRAWL_REVISION_NOT_FOUND`, `ERR_CRAWL_SITE_READ_ONLY` (a name this crawler declares), `ERR_CRAWL_SITE_DISABLED` (`Crawl.StartRun` / `Crawl.CrawlSite` on a disabled site), `ERR_CRAWL_RUN_STOPPED` (`data: { name, run }`; a `Crawl.CrawlSite` run that ended without completing); rule `CRAWL_SITE_NAME_DUPLICATE` and its twin `ERR_CRAWL_SITE_NAME_DUPLICATE`.
- Modules `crawl-sql` and `crawl-ai`, each with its own `LICENSE` (MIT), listed in the root `LICENSE`.
- `docs/guides/crawl-sites.md` — the guide.

**Changed**
- `Crawl.Crawler` — becomes wiring only (`frontier`, `state`, `store`, `userAgent`, `mediaTypes`, `statuses`, `fetch`, `normalize`, `concurrency`, `maxBodyBytes`, `maxLinksPerPage`, `timeout`, `retry`, `onDead`, plus the new keys); `store` is required for every crawler, and `maxBodyBytes` / `maxLinksPerPage` stay crawler-wide ceilings no site can set (`maxLinksPerPage` now applies after the cheap link tiers and before `links.filter`). This is a break: ship it as an `Added` fragment that states it and what to write instead (`store: !ref <Alias>.sites` with `crawl-sqlite` / `crawl-postgres`).
- Outcome `skipped` — also an entry whose site is deleted or disabled, or whose run was stopped, when its turn came.
- `Queue.Stats` — takes `idPrefix` (count only messages whose id starts with it) and `limit` (count at most that many per state, reporting `exact: false` past it); every `AddressableQueue` backend answers both, and `queue-sqlite` / `queue-postgres` tables gain one index on queue, state and id.
- `Crawl.RunCounts` — gains the new counts; `Crawl.Visit` and `Crawl.Progress` work and report per site and run.
- `Html.Extraction` — its field vocabulary becomes the exported `Html.Field`; behaviour unchanged.
- Every `Crawl.*` frontier id and `state` key — scoped by site and run: `crawl/<queue name>/<site>/<run>/…`; host slots and robots rules stay per host.
- `crawl-sqlite` / `crawl-postgres` — also export `sites`.
- The analyzer's reader of `outputTo` — a member fed by a sibling slot counts as passed only where that sibling holds a value; its text states that the pointer is read from the object enclosing the slot, the item for a slot in a list.

**Removed**
- `Crawl.Crawler` site keys `seeds`, `scope`, `maxDepth`, `maxPages`, `politeness`, `links` (they move to `Crawl.Site`), and the per-page keys `handler` and `inputs` (replaced by a page type's `record`).

## Vocabulary

`+0 −0`

Every name above is a module kind, key or shape. Typed extraction uses the `outputTo` relation `x-telo-ref` already has, read per list item; the analyzer change is how an existing annotation is read, not a new term. Outside `crawl`, only `Queue.Stats` (`idPrefix`, `limit`) is widened, which is module surface.

## Impact

- **Performance:**
  - A frontier entry costs one lookup in a bounded per-replica cache of prepared revisions plus the site's state reads.
  - The link filter runs at most once per changed page whose links no cheaper tier decided, bounded exactly per run by `links.maxFilterCalls`.
  - Run completion costs, per in-progress run every 5 s, one conditional write on its site row and one probe of at most three index seeks, whichever replica takes it, independent of the replica count and the run's size; every queue table carries one more index; each delivery reads its site row once.
- **Complexity:** a maintainer keeps one stored-site lifecycle (immutable revisions, activation, derived review), one due-claim lease doing both starting and probing, a prefix-count completion probe with its queue index, a stored-to-declared rendering of a site, a prepared-revision cache and one filter chain, across `crawl`, `crawl-sql`, two engines, four queue modules, `html`, `crawl-ai` and the analyzer, plus a break to every existing `Crawl.Crawler` manifest.

## Solution

### A site is one kind with two spellings

*Before:* a site is the keys of one `Crawl.Crawler` in a manifest.

*After:* a **`Crawl.Site`** is a `Telo.Provider` carrying a site's whole configuration, and a **`Crawl.Crawler`** is the wiring every site shares: the frontier, the state store, the site store, the user agent, the HTTP client, concurrency, timeout and retry, plus the maps stored sites name keys of (`credentials`, `records`, `linkFilters`).

A site is declared in a manifest (it names its crawler at `crawler`) or saved at run time through `Crawl.SaveSite` as a `Crawl.SiteDefinition`. The two are one kind judged one way: the definition is rendered into a `Crawl.Site` declaration, which `ctx.prepareDeclaration` judges as `telo check` judges the declared one, exactly as `AlertRules.SaveGroup` renders a group. The spellings differ in two places only: a declared site writes references (`record: !ref saveProduct`, `links.filter: !ref noiseFilter`) and an inline `kind: Html.Extraction`, and a stored site writes the keys of the crawler's maps (`record: product`) and `extract: { fields }`. A saved site cannot name a resource.

Only `links.follow` (over `link`, `page` and `pageType`) and `pageTypes[].match.when` (over `page`) are runtime CEL, annotated `x-telo-eval: runtime` with their own `x-telo-context` regions; every other field keeps the provider's compile-time evaluation. `page.document` is non-null in `links.follow` (links are read from HTML pages only) and nullable in `match.when`, where it must be guarded.

*Verify:* the same site declared and then saved yields the same diagnostic codes at the same relative pointers; one whose `links.follow` reads `page.titel` is `CEL_UNKNOWN_FIELD` in `telo check` and, passed to `Crawl.SaveSite`, `ERR_CRAWL_SITE_INVALID` carrying that code at `/site/links/follow`, with nothing stored; `link` in `match.when` is refused and `page.document` there asks for a guard.

### What a site says

- **Seeds and scope.** `seeds` (`urls`, `sitemaps`, `sitemapsFromRobots`), `scope` (`hosts`, `include`, `exclude`; RE2 over the URL text), `maxDepth`, `maxPages` and `politeness` (`delay`, `concurrency`), with the meaning they have on a crawler today.
- **Links.** `links.selector` (CSS) names the elements whose `href` is a link. `links.follow` is a `!cel` boolean. `links.filter` names a link filter; `links.inputs` are its remaining arguments; `links.maxFilterCalls` bounds how often it is called per run, exactly across replicas.
- **Credential.** `credential` names an `Http.Credential`. A secret is never stored in a site.
- **Frequency.** `schedule.every` is a `Telo.Duration`; absent means runs are started by hand.
- **Page types.** An ordered list; the first whose `match` holds names the page. `match.urls` (RE2), `match.selector` (a CSS selector present on the page) and `match.when` (a `!cel` boolean) are ANDed. A page type has one of three forms. With `extract` and `record`, the page's extraction is handed to `record` as `{ record, page, site }`. With `record` alone, `record` is called with `{ page, site }`: whole-page processing for that site and page type. With neither, the page is classified and its links followed. `extract` without `record` is a `SCHEMA_VIOLATION`. A crawler-wide handler no longer exists: `record` is the only per-page step, so a retry reruns one seam and a stored site chooses its own.
- **Review.** `review.maxExtractionFailureRatio` is the share of extraction failures in a completed run above which the site is flagged.

### Typed extraction

`pageTypes[].extract` is a reference slot of kind `Html.Extraction` (a dependency, so an inline declaration is admitted in a declared and a prepared document alike) and `pageTypes[].record` a reference slot to an operation, joined by the existing `outputTo` relation, read from the list item: the extraction's projected output (`fields`) must fit the `record` member of the operation's input contract. The data supplies only the selectors; the record's type is fixed by the manifest, so the model proposes selectors and never output shapes. A number field read onto a string property is `CONTRACT_INPUTS_MISMATCH` at `/site/pageTypes/0/extract`; an unknown stored record key is `UNRESOLVED_REFERENCE` at `/site/pageTypes/0/record`; `Html.Extraction`'s own checks (CSS selector format, `attr` required for `attr` and `url`, `many` excluding `nullable`) apply to stored data with nothing added. A `record` alone, whose operation requires a `record` member, is `CONTRACT_SLOT_INPUTS_UNSATISFIABLE`, because a fed member counts as passed only where its source slot is written. At run time the crawler extracts by reading the evaluated declaration's `fields` through `html`'s exported extraction code, so a declared and a stored site take one path.

*Verify:* for two page types, the first mismatched and the second matching, `telo check` reports exactly one `CONTRACT_INPUTS_MISMATCH`, at the first's `extract`, on both analyzers (a check-conformance vector with an `outputTo` slot inside a list item, covering the valid join, a pointer naming nothing in the item and the mismatch); the same site passed to `Crawl.SaveSite` answers it as `ERR_CRAWL_SITE_INVALID`.

### Storage

`crawl-sql` holds the engine-neutral store and the abstracts; `crawl-sqlite` and `crawl-postgres` each hold a `SiteTable` (extending the engine `Table` with `base:`, every column internal, listed in the engine `Schema`) and a `SiteStore` narrowing the slots — the split `queue-sql` and `alert-rules-sql` already use. SQL, never a key/value store: finding due sites, paging `ListSites` and listing a site's revisions are indexed reads there, and cost grows with the number of sites in a KV store.

- **A site row** holds its internal id, public id `sit_…`, the crawler's durable identity (its frontier queue's `name`), the site `name` (unique per crawler), `enabled`, `activeRevision`, a version for conditional saves, the due instant, the due-claim token and expiry, `run` (`id`, `revision`, `startedAt`, `seeded`) while one is in progress, `lastRun`, and who created and last changed it.
- **Revisions** are immutable rows `(site, number)`: the stored document, its digest, who saved it (`actor: { kind: user | system, id }`, required on every change) and when.
- **Lifecycle:** `SaveSite` (a new revision, never active by itself; an equal digest answers `changed: false`; `expectedVersion` makes it conditional, `ERR_CRAWL_VERSION_CONFLICT`), `ActivateSite` (any revision, rollback included; allowed on a disabled site, which stays disabled), `SetSiteEnabled` (below), and `DeleteSite` (deletes the row and its revisions in one transaction; entries still in flight settle as `skipped`, the site not being found). `enabled` is shown as stored and is not a review reason. `ListSites` and `GetSite` derive `review`: `draft` (a revision above the active one, or none active), `invalid` (the active revision no longer prepares, for example after the manifest dropped a record key) and `extractionFailing` (`lastRun` is over the site's ratio). Nothing derived is stored.

*Verify:* removing a record key from the manifest makes every stored site naming it `invalid` in `ListSites`, and it is not run; editing a site mid-run leaves that run on its pinned revision and the next run uses the new one.

### Declared sites and stored sites together

A site's identity is its required `name`, on both, never `metadata.name`, so renaming a resource cannot orphan a schedule. Every kind holding `crawler` that reads sites (`Crawl.Worker`, the operations) finds declared sites by reading the sites that name that crawler, as `AlertRules.Ruler` reads its groups. A declared site gets a schedule row on first sight by a conditional insert keyed by name; its entries are worked from the working replica's own declaration, with `Crawl.Page.site.revision` null.

**A name the crawler declares is the declared site, always.** `SaveSite`, `ActivateSite`, `SetSiteEnabled` and `DeleteSite` refuse it with `ERR_CRAWL_SITE_READ_ONLY`. The conditional write in which a declaration first claims a row that already holds stored revisions clears the row's `activeRevision`, recording the crawler as `actor: { kind: system, id: <frontier queue name> }` and leaving the revisions untouched. When the declaration is removed, a row with revisions is listed again with `review: [draft]` and is not run until `ActivateSite`; a row without revisions is never listed. So a manifest that passes `telo check` is what runs, a removed declaration never silently resumes an old stored configuration, and replicas differing in whether they declare a name cannot alternate between two configurations. A run in progress when a declaration claims its name continues under the declaration, as under a deploy.

`CRAWL_SITE_NAME_DUPLICATE` (twinned by `ERR_CRAWL_SITE_NAME_DUPLICATE` at creation) compares `name` among declared sites naming one crawler; a clash with a stored site cannot be static.

*Verify:* two declared sites named `shop` on one crawler fail `telo check`; save `shop`, then declare it: the declaration runs and `GetSite` answers it with `revision: null`; remove the declaration: `ListSites` shows `shop` as `draft` and it does not run until `ActivateSite`.

### One shared frontier

Every site is crawled from its crawler's single frontier. A frontier entry carries its site, and its id is `<site id>/<run id>/<url digest>`. On every delivery, before robots, host slots, any request or either limit, an entry is worked only while its site row exists and holds the entry's run as `run`; otherwise it settles `skipped`. That one keyed read covers a deleted site, a disabled one, a run stopped by disable then enable, and a dead entry requeued with `Queue.Requeue` after its run completed (which would otherwise fetch and count into a run already copied to `lastRun`); an entry deferred for a host slot is checked again on its next delivery. Run budgets, outcome markers and counts are keyed per site and run; host slots, robots rules and conditional-request validators stay per host, so two sites on one host share one politeness budget. Each replica keeps prepared revisions in a bounded least-recently-used cache and releases an evicted one. A missing required field is counted `extractionFailed` and is not retried, since it cannot change on a retry. The links kept for a page are those that survived the whole chain, keyed by site and revision (a declared site by its declaration digest), so an unchanged page on a later run enqueues them again without calling the filter.

*Verify:* 1,000 sites on two replicas run with each replica's worker count equal to its `concurrency`.

### Scheduling and run completion

`schedule.every` and the due instant live on the site row, so a frequency change takes effect in the same write as the edit. `Crawl.Worker`, a service listed in `targets:`, claims due sites by a conditional write (a lease with a fencing token) that writes `run` with `seeded: false`, enqueues the seeds (deduplicated by id), then sets `seeded`; a claimer that crashes is replaced when its lease expires and seeds again. The phase of a site is set when it is activated, so sites with one interval do not all start together.

A run is complete when it is seeded and the frontier holds no pending, scheduled or running entry whose id starts with the run's prefix (dead entries count as settled): the crawler's existing "nothing left on any replica" signal, narrowed to the run. While `run` is set the due instant means "probe completion next", taken by the same conditional write as a start, so one replica probes per interval whatever the replica count; the probe is `Queue.Stats` with `idPrefix` and `limit: 1`, at most three index seeks. One conditional write on the site row records completion — `lastRun` set with the counts, `run` cleared, the due instant advanced to the run's start plus `every`, or to now when that has passed — so two replicas racing produce one completion. `lastRun` is always the last run that completed. Runs never overlap and missed instants are skipped. A worker's cadence is fixed, not a key: it runs its next pass at the earliest due instant the store reports, at most 5 s away, so an edit made on another replica is seen within 5 s, and a probe that finds the run incomplete is due again in 5 s. `Crawl.StartRun` starts a run now and returns `{ run }`; `Crawl.CrawlSite` starts or resumes one, works the frontier in the calling process, probes its own run and returns the counts, for one-shot apps and tests.

`SetSiteEnabled false` is one conditional write that sets `enabled: false`, clears `run` and nulls the due instant: a run in progress is abandoned, never becoming `lastRun`, so a truncated run is never judged for `extractionFailing`, and a probe or start racing it loses its write. A disabled site is never claimed, because its due instant is null. Deliveries already past the per-delivery check finish their fetch and their `record` call (nothing is cancelled mid-write), count into the abandoned run's keys and expire by TTL; every later delivery of the run settles `skipped`. `SetSiteEnabled true` sets the due instant to the next instant of the site's phase that is not in the past (null with no `schedule.every`), so disable then enable stops the run and keeps the schedule. `Crawl.StartRun` and `Crawl.CrawlSite` on a disabled site fail with `ERR_CRAWL_SITE_DISABLED`, and a `Crawl.CrawlSite` whose run ends without completing under it (the site disabled, deleted, or disabled and enabled again) fails with `ERR_CRAWL_RUN_STOPPED`, never returning partial counts as a run's.

*Verify:* killing a replica mid-page and redelivering still completes the run once and makes the site due again; changing a site from `1d` to `1h` on another replica with no run in progress makes it due within 5 s; two replicas over one due site produce one `lastRun` and one set of seeds; with 4 replicas and 50 in-progress runs there is one probe per run per 5 s, and probe time is flat between a 1k-entry and a 1M-entry run; disabling a site mid-run makes no further request for it past the in-flight deliveries, leaves `GetSite` at `enabled: false` with the previous `lastRun`, and drains the frontier as `skipped` with no host slot taken; disable then enable then `StartRun` gives a new run whose probe ignores the old run's leftovers; a dead entry requeued after completion settles `skipped` and leaves `lastRun` unchanged; `Crawl.CrawlSite` fails with `ERR_CRAWL_RUN_STOPPED` when its site is disabled under it.

### Bounded state

Every run-scoped key (page budget, filter budget, outcome markers, counts) is written with a TTL equal to the frontier's `retention` (`KvStore.Store` takes one on every write), and a completed run's counts are copied onto `lastRun`, so nothing is read from the store after the run. Documents state that per-page outcomes are readable for `retention` after a run and its counts for good through `lastRun`.

*Verify:* after `retention` past a completed run no key under its prefix exists, and `GetSite` still answers its counts.

### The link filter is a chain

For each page the links are decided in order: `scope`, `scope.include` / `exclude`, `links.follow`, `maxDepth`, the crawler's `maxLinksPerPage` cap, and only then the filter — one call per page, with the page's remaining links (at most `maxLinksPerPage`) as a batch. The cap therefore bounds both what is enqueued from a page and what a paid filter receives; it and `maxBodyBytes` are crawler-wide ceilings sized to a replica's memory, which a stored site written through an API or by a model must not raise, so a site carrying either is `ERR_CRAWL_SITE_INVALID`. A filter is any operation whose contract is: input `page`, `links` (a list of `Crawl.Link`: `url`, `text`, `rel`, `nofollow`) and the site's `links.inputs`; output `{ follow }`, the URLs to follow. The answer is intersected with the links offered, so no filter can widen scope. `links.maxFilterCalls` is exact: each call reserves one unit by compare-and-set before it is made, as `maxPages` does, because model calls cost money and the budget is what the operator sets; when it is spent, a page's undecided links are not followed and the page is counted in `filterLimited`. A site with no `links.filter` costs nothing. A model's decision is never stored as a rule: a generalized decision belongs in the site's `scope` or `links.follow`, where `CrawlAi.ProposeSite` proposes it, `Crawl.Preview` verifies it and `Crawl.ActivateSite` makes it live.

*Verify:* a filter answering a URL out of scope gets nothing enqueued for it; with `maxFilterCalls: 2`, three pages on two replicas make exactly two calls; a recrawl of unchanged pages under the same revision makes no filter call; a page of 5,000 in-scope links under a filter yields one filter call with at most 1,000 links; a body over the crawler's `maxBodyBytes` is `skipped` unread.

### Preview and AI setup

`Crawl.Preview` takes a site definition and either sample URLs or a sample count, and answers the save's findings plus, per sample, the status, the page type, the extracted record or its error, and the links followed and dropped. It fetches politely through the crawler, writes nothing and is bounded by its sample count. It lives in `crawl` because it judges any site whoever wrote it.

`CrawlAi.ProposeSite` (a templated kind with no controller, over `Ai.StructuredOutput`, `Crawl.Preview` and `Crawl.SaveSite`) takes the caller's `seed`, `actor` and the record keys the model may use. It samples the seed, its sitemaps and a few of its links; asks the model for a definition against the `Crawl.SiteDefinition` schema with `seeds`, `scope.hosts`, `crawler` and `credential` removed, so the proposal can only narrow the crawl (page types, `links`, `scope.include` / `exclude`, depth) and the caller's seed and its host are what is crawled; verifies the candidate with `Crawl.Preview` on the samples and on a held-out set; feeds failures back in a bounded loop; and saves a passing candidate as a draft revision under the caller's actor. It never activates: `Crawl.ActivateSite` is called by the application, straight after a passing verification or behind a human review. No credential reaches the model. `CrawlAi.LinkFilter` is the crawl-time filter, a templated operation fitting the contract above that takes the site's `instructions` through `links.inputs`.

*Verify:* a proposal whose selectors miss a required field on a sample is never saved; a passing proposal leaves a draft with the previous active revision unchanged; the model's request schema holds no `seeds` or `scope.hosts`; the request contains no credential value.

## Decisions

- **`crawl` grows and stays AI-free; AI is a separate `crawl-ai`.** The site's keys need one home, and the engine that reads them per entry is `crawl`'s. A separate multi-site module would keep the site keys twice and still force the engine change into `crawl`. AI inside `crawl` would make every crawler import model vocabulary for one optional strategy.
- **One kind, two spellings; a Provider.** A site has no lifecycle of its own, it is configuration others read, like `AlertRules.RuleGroup`. A list on the crawler is not a resource, so it cannot be prepared on its own and the editor shows one growing node; a thin provider over a shape would not be judged as a declaration (no `outputTo`, no slot inputs, no CEL contexts); `Telo.Type` has no instance, `Telo.Service` would start nothing and an Operation would make a site something called rather than read.
- **Typed by `outputTo`, not by a call-site check.** `fields` is data no projection reads per list item, so the check the first draft named was unreachable. The one reader of `outputTo` already resolves a pointer against the enclosing list item, so a relative-slot form, a `Crawl.PageType` resource per page type, or nesting `record` under `extract` would only be second spellings of the same join; a new annotation shape would add vocabulary, and run-time validation would leave every misfit silent until pages fail.
- **No crawler-wide handler.** `record` is the one per-page step and is optional with `extract` absent. A crawler-level handler is a second seam stored sites cannot choose, with an order and a retry that reruns both; a handler on the site is the same second step one level down; making `extract` always required would force whole-page processing to be an extraction with no fields. The cost is the analyzer refinement that a fed member counts only where its source is written, so a `record` alone cannot pass `telo check` and fail at dispatch.
- **Stored in SQL, revisions immutable, lifecycle derived.** A stored draft / needs-review column would be a second source beside the facts it derives from. KV cannot find due sites or page a list without reading every site.
- **One shared frontier with a site on every entry**, as Heritrix, StormCrawler and Frontera partition one frontier by host. One crawler per site (Scrapy, Crawlee) fits sites that are code, not data; N frontier queues would each be polled by every replica even when idle.
- **Identity is `name`; a declaration always wins its name.** `metadata.name` as identity orphans a schedule on rename; syncing declared sites as read-only rows holding the document cannot hold references and would need holds to protect state a rolling replica still uses; reading declarations alone would leave a second, KV-based schedule path beside the SQL one. "Stored wins" would let data no check can see override a manifest that passed `telo check`, and refusing at boot would make `telo check` and the run disagree on database contents; hand-back without clearing `activeRevision` would silently resume an old stored configuration. (alert-rules has the opposite precedence and the same failure; this plan reports it and changes nothing there.)
- **Completion is derived from the frontier, not counted, and probed by one replica.** A sharded outstanding counter, or an idempotent per-entry settle, spans two stores and is wrong after a crash or a redelivery, so a site is never due again; a run deadline truncates long runs or keeps finished ones open; probing on the last settle loses its only trigger in a crash. Every replica probing every run costs replicas × runs per poll, so the probe is claimed through the due instant already on the row; and an unbounded prefix count rescans a whole run per probe, so `Queue.Stats` takes `limit`.
- **Every crawler has a site store.** A declared site's run state has one home, its site row; a KV path for declared-only crawlers would keep two scheduling and completion paths and make adding a worker or a stored site a migration of live run state. The cost is one reference line (`store: !ref <Alias>.sites`) in an import the app already has, and a crawler without it is a `SCHEMA_VIOLATION`.
- **Disabling stops the run.** A run is pinned to its revision, so editing a site cannot fix a run caught in a crawl trap or spending a paid filter; finishing the run on disable would leave `DeleteSite`, which destroys the revisions, as the only way to stop it, and settling the rest as `skipped` then completing would judge `lastRun` and `extractionFailing` on a truncated run. One per-delivery check on the site row covers delete, disable, a stopped run and a stale requeue.
- **A worker's cadence is not a key.** The next due instant is read exactly from the store, so an interval only bounds how soon a remote edit is seen; every pass is at most 5 s away and a probe repeats every 5 s. (`Queue.Worker` and `AlertRules.Evaluator` expose no such key either.)
- **`maxBodyBytes` and `maxLinksPerPage` stay crawler ceilings.** They bound a replica's memory and a paid filter's batch, which belong to whoever sizes the deployment, not to data written through an API or by a model; a site-level override or a lower per-site value would add keys and a min rule for a lowering nothing needs.
- **State is bounded by TTL.** Resetting per run is a write per key a KV store with no listing cannot enumerate, and a sweep job is a component a TTL makes unnecessary.
- **The filter is a contract-typed slot after cheap tiers, not a handler decision, and it learns nothing.** Scrapy and Crawlee let the callback decide what to follow because the handler is site code; here the handler is the app's record pipeline, and merging the two would make a retry redo navigation and make every handler reimplement scope and budget. A model-written URL rule that takes precedence, persists and is never reviewed can silently shrink every later crawl, and run-scoped, contradiction-checked or flagged-after-the-fact variants only narrow that; reviewed generalization lives in the site definition. `links.follow` stays a pure CEL boolean and is not the only seam. An approximate call budget would let a site overspend a paid model.
- **AI sets up sites and filters links; it does not classify pages at crawl time.** Page types stay deterministic and reproducible; a model runs once per site setup and once per undecided changed page.
- **Verification belongs to `crawl`, proposing to `crawl-ai`.** Verification judges any site whoever wrote it. A proposer that activates by a flag is two hard-coded behaviours where composing the operations expresses both. The proposer fixes seeds and hosts itself, so a clamp and its refusal code are unnecessary; refusing a wider host list in `Crawl.Preview` would refuse legitimate multi-host sites.
- **Scheduling on the site row, not `Scheduler.Cron`, a generic stored-schedule primitive, or aligned instants.** A cron per site is fixed at load; a generic schedule row would be a second source for a frequency whose next instant depends on the run's completion; aligned instants start every daily site at midnight.
- **Kept and removed.** `actor` stays on every change so a revision that widened a crawl is attributable; `Crawl.Link` stays a shape so a filter written as a sequence is typed. Domain events, run rows and `ListRuns`, soft delete, on-behalf-of, a stored verification summary and learned rules are not added: nothing consumes them, and each adds a table, column or emit slot to maintain. Enable and disable are one operation over one `enabled` value, since two kinds would differ only by that value.
- **CSS only.** XPath is dropped; selectors are `Html.Field` entries and `links.selector`.
- **Keyed pools are not used and not a dependency.** The keyed-pools draft also lacks a member built from a stored prepared declaration, invalidation by version and service members; those belong to its own plan.
- **`Crawl.CrawlSite` and `Crawl.StartRun` stay two operations.** Their contracts differ (`Crawl.RunCounts` against `{ run }`), and `CrawlSite` also works the frontier in-process for apps with no worker; a `wait:` flag would switch between hard-coded behaviours.

## Complete example after the change

*Before* — one site, fixed in the manifest, on one SQLite file:

```yaml
kind: Telo.Application
metadata: { name: ShopTitles, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@<version>
  CrawlSqlite: oci://ghcr.io/telorun/crawl-sqlite@<version>
targets:
  - !ref shop
---
kind: Crawl.Crawler
metadata: { name: shop }
frontier: !ref CrawlSqlite.frontier
state: !ref CrawlSqlite.state
userAgent: AcmeIndexer/1.0 (+https://indexer.acme.example/bot)
seeds: { urls: ["https://shop.acme.example/"], sitemapsFromRobots: true }
scope: { exclude: ["/(cart|account)(/|$)"] }
maxDepth: 4
politeness: { delay: 2s }
links: { follow: !cel "!('sort' in link.query)" }
handler:
  kind: Telo.Sequence
  inputType:
    kind: Telo.JsonSchema
    schema: { type: object, required: [id], properties: { id: { type: string } } }
  steps: []
inputs: { id: !cel "page.id" }
timeout: 1m
retry: { attempts: 3 }
```

*After, the same app migrated* — the crawler is wiring, the site is its own resource, the old handler is the page type's `record` (it now takes `{ page, site }`, so what `inputs: { id: … }` mapped is read as `inputs.page.id`), and the crawler gains `store` because a declared site keeps its schedule there. The `targets:` entry invokes `Crawl.CrawlSite` instead of the crawler:

```yaml
kind: Telo.Application
metadata: { name: ShopTitles, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@<version>
  CrawlSqlite: oci://ghcr.io/telorun/crawl-sqlite@<version>
targets:
  - invoke: { kind: Crawl.CrawlSite, crawler: !ref shop }
    inputs: { name: shop }
---
kind: Crawl.Crawler
metadata: { name: shop }
frontier: !ref CrawlSqlite.frontier
state: !ref CrawlSqlite.state
store: !ref CrawlSqlite.sites
userAgent: AcmeIndexer/1.0 (+https://indexer.acme.example/bot)
timeout: 1m
retry: { attempts: 3 }
---
kind: Crawl.Site
metadata: { name: shopSite }
crawler: !ref shop
name: shop
seeds: { urls: ["https://shop.acme.example/"], sitemapsFromRobots: true }
scope: { exclude: ["/(cart|account)(/|$)"] }
maxDepth: 4
politeness: { delay: 2s }
links: { follow: !cel "!('sort' in link.query)" }
pageTypes:
  - name: page
    match: {}
    record:
      kind: Telo.Sequence
      inputType:
        kind: Telo.JsonSchema
        schema:
          type: object
          required: [page, site]
          properties: { page: { $ref: "telo:Crawl/Page" }, site: { type: object } }
      steps: []
```

*After, the full feature* — a crawler with a worker on every replica, a declared site with a frequency, a credential, a review threshold, typed extraction and a model filtering noise links, and an `operate` sequence showing what an operator's API calls:

```yaml
kind: Telo.Application
metadata: { name: SiteIndexer, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@<version>
  CrawlSqlite: oci://ghcr.io/telorun/crawl-sqlite@<version>
  CrawlAi: oci://ghcr.io/telorun/crawl-ai@<version>
  Html: oci://ghcr.io/telorun/html@<version>
  Http: oci://ghcr.io/telorun/http-client@<version>
  Anthropic: oci://ghcr.io/telorun/anthropic@<version>
variables:
  actor: { env: OPERATOR, type: string, default: ada }
secrets:
  anthropicKey: { env: ANTHROPIC_API_KEY, type: string }
  shopKey: { env: SHOP_API_KEY, type: string }
targets:
  - !ref worker
  - !ref operate
---
kind: Crawl.Crawler
metadata: { name: crawler }
frontier: !ref CrawlSqlite.frontier
state: !ref CrawlSqlite.state
store: !ref CrawlSqlite.sites
userAgent: AcmeIndexer/1.0 (+https://indexer.acme.example/bot)
concurrency: 4
timeout: 1m
retry: { attempts: 3 }
records:
  product: !ref saveProduct
  article:
    kind: Telo.Sequence
    inputType:
      kind: Telo.JsonSchema
      schema:
        type: object
        required: [record, page, site]
        properties:
          record: { type: object, required: [title], properties: { title: { type: string } } }
          page: { $ref: "telo:Crawl/Page" }
          site: { type: object }
    steps: []
linkFilters: { noise: !ref noiseFilter }
---
kind: Crawl.Worker
metadata: { name: worker }
crawler: !ref crawler
---
kind: Telo.Sequence
metadata: { name: saveProduct }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [record, page, site]
    properties:
      record: { type: object, required: [name, price], properties: { name: { type: string }, price: { type: number } } }
      page: { $ref: "telo:Crawl/Page" }
      site: { type: object }
steps: []
---
kind: CrawlAi.LinkFilter
metadata: { name: noiseFilter }
model:
  kind: Anthropic.MessagesModel
  model: claude-sonnet-5-5
  maxTokens: 4096
  request:
    kind: Http.Request
    client:
      kind: Anthropic.Client
      credential: { kind: Http.ApiKeyHeader, header: x-api-key, key: !cel "secrets.anthropicKey" }
---
kind: Crawl.Site
metadata: { name: shopSite }
crawler: !ref crawler
name: shop
seeds: { urls: ["https://shop.acme.example/"], sitemaps: ["https://shop.acme.example/sitemap.xml"], sitemapsFromRobots: true }
scope: { exclude: ["/(cart|account)(/|$)"] }
maxDepth: 4
politeness: { delay: 2s }
schedule: { every: 6h }
credential: { kind: Http.ApiKeyHeader, header: x-shop-key, key: !cel "secrets.shopKey" }
review: { maxExtractionFailureRatio: 0.2 }
links:
  follow: !cel "!('sort' in link.query)"
  filter: !ref noiseFilter
  inputs: { instructions: Follow product and category pages; skip tags, pagination past page 3 and legal pages. }
  maxFilterCalls: 500
pageTypes:
  - name: product
    match: { urls: ["/p/"], selector: "[itemtype$=Product]", when: !cel "page.document != null" }
    extract:
      kind: Html.Extraction
      fields: { name: { selector: h1, type: text }, price: { selector: ".price", type: number } }
    record: !ref saveProduct
  - { name: other, match: {} }
---
kind: Telo.Sequence
metadata: { name: operate }
steps:
  - name: preview
    invoke: { kind: Crawl.Preview, crawler: !ref crawler }
    inputs:
      samples: 3
      site:
        name: blog
        seeds: { urls: ["https://blog.acme.example/"] }
        schedule: { every: 1h }
        pageTypes:
          - name: article
            match: { urls: ["/20[0-9][0-9]/"] }
            extract: { fields: { title: { selector: h1, type: text } } }
            record: article
  - name: save
    invoke: { kind: Crawl.SaveSite, crawler: !ref crawler }
    inputs:
      actor: { kind: user, id: !cel "variables.actor" }
      site:
        name: blog
        seeds: { urls: ["https://blog.acme.example/"] }
        schedule: { every: 1h }
        pageTypes:
          - name: article
            match: { urls: ["/20[0-9][0-9]/"] }
            extract: { fields: { title: { selector: h1, type: text } } }
            record: article
  - name: activate
    invoke: { kind: Crawl.ActivateSite, crawler: !ref crawler }
    inputs: { actor: { kind: user, id: !cel "variables.actor" }, name: blog, revision: !cel "steps.save.result.revision" }
  - name: edit
    invoke: { kind: Crawl.SaveSite, crawler: !ref crawler }
    inputs:
      actor: { kind: user, id: !cel "variables.actor" }
      expectedVersion: !cel "steps.save.result.version"
      site:
        name: blog
        seeds: { urls: ["https://blog.acme.example/"] }
        schedule: { every: 30m }
        pageTypes:
          - name: article
            match: { urls: ["/20[0-9][0-9]/"] }
            extract: { fields: { title: { selector: h1, type: text } } }
            record: article
  - name: start
    invoke: { kind: Crawl.StartRun, crawler: !ref crawler }
    inputs: { name: blog }
  - name: read
    invoke: { kind: Crawl.GetSite, crawler: !ref crawler }
    inputs: { name: blog }
  - name: all
    invoke: { kind: Crawl.ListSites, crawler: !ref crawler }
    inputs: {}
  - name: pause
    invoke: { kind: Crawl.SetSiteEnabled, crawler: !ref crawler }
    inputs: { actor: { kind: user, id: !cel "variables.actor" }, name: blog, enabled: false }
  - name: drop
    invoke: { kind: Crawl.DeleteSite, crawler: !ref crawler }
    inputs: { actor: { kind: user, id: !cel "variables.actor" }, name: blog }
```

What the operations answer. `preview` (the `article` page type extracts a title and the sample pages carry one):

```yaml
findings: []
samples:
  - { url: "https://blog.acme.example/2026/launch", status: 200, pageType: article, record: { title: Launch day }, followed: 14, dropped: 3 }
  - { url: "https://blog.acme.example/2026/roadmap", status: 200, pageType: article, record: { title: Roadmap }, followed: 9, dropped: 1 }
  - { url: "https://blog.acme.example/about", status: 200, pageType: null, followed: 4, dropped: 0 }
```

`save` answers `{ site: sit_4GdQpW3nZ0aKq7bR1uXy8c, revision: 1, version: 1, changed: true }` (a save whose digest equals the latest revision answers the same revision with `changed: false`), `edit` revision 2 at version 2, and `read`:

```yaml
site: sit_4GdQpW3nZ0aKq7bR1uXy8c
name: blog
enabled: true
activeRevision: 1
review: [draft]
lastRun: null
```

(`lastRun` is null because `start` only started the first run; `review: [draft]` because `edit` saved revision 2 above the active one, which `Crawl.ActivateSite` clears. A `Crawl.GetSite` after the run completes answers `lastRun: { run: r_01J9, revision: 1, startedAt: "2026-12-19T08:00:00Z", finishedAt: "2026-12-19T08:07:41Z", counts: { handled: 212, unchanged: 0, extracted: 190, extractionFailed: 4, filterLimited: 0 } }`, and the `pause` step then makes it answer `enabled: false` with that same `lastRun`.)

A site written wrongly is refused with the findings as data and nothing stored. Each refusal below is produced by the input shown before it, against the `operate` application's crawler.

A `title` read as a number onto the string `title` of `article`, and a record key the crawler does not list:

```yaml
- name: misfit
  invoke: { kind: Crawl.SaveSite, crawler: !ref crawler }
  inputs:
    actor: { kind: user, id: ada }
    site:
      name: journal
      seeds: { urls: ["https://journal.acme.example/"] }
      pageTypes:
        - name: article
          match: { urls: ["/20[0-9][0-9]/"] }
          extract: { fields: { title: { selector: h1, type: number } } }
          record: article
        - name: post
          match: { urls: ["/posts/"] }
          extract: { fields: { title: { selector: h1, type: text } } }
          record: post
```

```
ERR_CRAWL_SITE_INVALID  2 issues
  /site/pageTypes/0/extract  CONTRACT_INPUTS_MISMATCH  extract output { title: number } does not fit record 'article' { title: string }
  /site/pageTypes/1/record   UNRESOLVED_REFERENCE      'post' is not a key of the crawler's records (product, article)
```

A stale `expectedVersion` (the `edit` step with `expectedVersion: 2` while `blog` is at version 3), a site that does not exist (`Crawl.GetSite` with `name: journal`), an activation of a revision that does not exist (`Crawl.ActivateSite` with `name: blog, revision: 9`), a write to a name the crawler declares (`Crawl.SaveSite` with `name: shop`), and starting a disabled site (`Crawl.StartRun` with `name: blog` after `pause`):

```
ERR_CRAWL_VERSION_CONFLICT  blog is at version 3, not 2
ERR_CRAWL_SITE_NOT_FOUND  no site named 'journal' on crawler 'crawler'
ERR_CRAWL_REVISION_NOT_FOUND  site 'blog' has no revision 9
ERR_CRAWL_SITE_READ_ONLY  shop is declared by crawler 'crawler' and cannot be changed through the store
ERR_CRAWL_SITE_DISABLED  site 'blog' is disabled
```

Static refusals in `telo check`. A second declared site with the same `name` beside `shopSite`:

```yaml
kind: Crawl.Site
metadata: { name: shopSiteCopy }
crawler: !ref crawler
name: shop
seeds: { urls: ["https://shop.example/"] }
```

and `shopSite`'s second page type given a `record` alone whose operation requires an extraction:

```yaml
  - { name: other, match: {}, record: !ref saveProduct }
```

```
site-indexer.yaml:112:1  error  Crawl.Site/shopSiteCopy and Crawl.Site/shopSite both name 'shop' on crawler 'crawler'  CRAWL_SITE_NAME_DUPLICATE
site-indexer.yaml:109:5  error  Crawl.Site/shopSite: pageTypes[1].record 'saveProduct' requires 'record', which this page type does not supply  CONTRACT_SLOT_INPUTS_UNSATISFIABLE
```

and, from the earlier `telo check` of `shopSite`, `price: { selector: ".price", type: text }` in place of `type: number`:

```
site-indexer.yaml:99:7   error  Crawl.Site/shopSite: pageTypes[0].extract output { name: string, price: string }
                                does not fit saveProduct's record { name: string, price: number }  CONTRACT_INPUTS_MISMATCH
```

A crawler left without `store` after the migration:

```
site-indexer.yaml:20:1   error  Crawl.Crawler/crawler: missing required property 'store'  SCHEMA_VIOLATION
```

A model proposes a site, which is verified on samples and saved as a draft for review; the one-shot `Crawl.CrawlSite` form (no worker) waits for completion and returns the counts:

```yaml
kind: Telo.Application
metadata: { name: ProposeAndCrawl, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@<version>
  CrawlSqlite: oci://ghcr.io/telorun/crawl-sqlite@<version>
  CrawlAi: oci://ghcr.io/telorun/crawl-ai@<version>
  Http: oci://ghcr.io/telorun/http-client@<version>
  Anthropic: oci://ghcr.io/telorun/anthropic@<version>
secrets:
  anthropicKey: { env: ANTHROPIC_API_KEY, type: string }
targets:
  - !ref run
---
kind: Crawl.Crawler
metadata: { name: crawler }
frontier: !ref CrawlSqlite.frontier
state: !ref CrawlSqlite.state
store: !ref CrawlSqlite.sites
userAgent: AcmeIndexer/1.0 (+https://indexer.acme.example/bot)
concurrency: 4
timeout: 1m
retry: { attempts: 3 }
records:
  article:
    kind: Telo.Sequence
    inputType:
      kind: Telo.JsonSchema
      schema:
        type: object
        required: [record, page, site]
        properties:
          record: { type: object, required: [title], properties: { title: { type: string } } }
          page: { $ref: "telo:Crawl/Page" }
          site: { type: object }
    steps: []
---
kind: Telo.Sequence
metadata: { name: run }
steps:
  - name: propose
    invoke:
      kind: CrawlAi.ProposeSite
      crawler: !ref crawler
      model:
        kind: Anthropic.MessagesModel
        model: claude-sonnet-5-5
        maxTokens: 4096
        request:
          kind: Http.Request
          client:
            kind: Anthropic.Client
            credential: { kind: Http.ApiKeyHeader, header: x-api-key, key: !cel "secrets.anthropicKey" }
    inputs:
      actor: { kind: system, id: onboarding }
      seed: "https://magazine.acme.example/"
      instructions: Articles only; skip author and tag listings.
      records: [article]
  - name: activate
    invoke: { kind: Crawl.ActivateSite, crawler: !ref crawler }
    inputs: { actor: { kind: system, id: onboarding }, name: !cel "steps.propose.result.name", revision: !cel "steps.propose.result.revision" }
  - name: crawl
    invoke: { kind: Crawl.CrawlSite, crawler: !ref crawler }
    inputs: { name: !cel "steps.propose.result.name" }
outputs: { review: !cel "steps.propose.result.review", counts: !cel "steps.crawl.result" }
```

`propose` answers the draft's `name` (`magazine`), `revision` (1), `review: [draft]` and a `verification` per sample like `preview`'s; after `activate` the site is the active revision and `crawl` returns the run's counts. If a declared site named `magazine` later takes that name and is then removed again, `ListSites` shows the stored one as `{ name: magazine, review: [draft] }` and it does not run until `Crawl.ActivateSite` is called again.

## Housekeeping

- **Agreement suite.** `tests/check-run-agreement.yaml` and each module's own `tests/` gain a row for `CRAWL_SITE_NAME_DUPLICATE`, `UNRESOLVED_REFERENCE` on `record` / `credential` / `links.filter`, `links.inputs` against the filter's contract, the extraction-fits-record check, and `record` alone against an operation requiring `record` (`CONTRACT_SLOT_INPUTS_UNSATISFIABLE`), in both halves.
- **Analyzer.** A check-conformance vector with an `outputTo` slot inside a list item (both analyzers); the fed-member refinement in the Node and Rust readers of `outputTo`; the analyzer guide's `outputTo` text.
- **Queue contract.** `idPrefix` and `limit` on `Queue.Stats` join the store contract and its contract suite so every backend answers them, and the queue / state / id index is declared in `queue-sqlite` and `queue-postgres`.
- **Docs.** `modules/crawl/docs/crawler.md` is rewritten for the split and gains site, storage, filter, scheduling (the disable / enable / delete state machine, `lastRun` as the last completed run, the 5 s cadence) and preview documents, and both wirings of `store` (the engine module's `sites`, or a declared `SiteTable` and `SiteStore`); `crawl-sql`, `crawl-sqlite`, `crawl-postgres` and `crawl-ai` each get `docs/` and a README; `queue` documents `idPrefix` and `limit`; `crawl`'s README example migrates; hub descriptions and categories follow the manifest-description rule. `docs/guides/crawl-sites.md` is the guide.
- **Migration.** The in-repo manifests and tests using the old `Crawl.Crawler` keys move to `Crawl.Site` as the migrated example shows; the library repairs its own spellings with `migrations:` where a rewrite is mechanical.
- **Grammar floors.** `telo release floor` measures every module and app that writes the new kinds, and apps writing `record` without `extract`.
- **Releases.** One `Added` fragment per unit (`modules/crawl`, `modules/crawl-sql`, `modules/crawl-sqlite`, `modules/crawl-postgres`, `modules/crawl-ai`, `modules/html`, `modules/queue`, `modules/queue-sql`, `modules/queue-sqlite`, `modules/queue-postgres`, `analyzer`), the `crawl` one stating the break and what to write instead.
- **Licensing.** `crawl-sql` and `crawl-ai` carry `license: MIT` and their own `LICENSE`; neither depends on a Sustainable Use package.
- **Benefits ledger.** Two entries in `docs/guides/what-you-get.md`: runtime-managed crawl sites, type-checked at save; and AI site setup verified against sample pages.
- **Authoring agent.** `apps/authoring-agent/chat/primer.md` explains sites, the filter chain, the proposer and which fields the model decides; the hub guide `guide_design_library` is checked for any change to the library-design surface.

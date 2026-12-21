---
status: done
priority: medium
depends-on: []
packages: [modules/crawl, modules/crawl-sql, modules/crawl-sqlite, modules/crawl-postgres, modules/crawl-ai, modules/crawl-ui, modules/http-client, modules/openai, modules/anthropic, modules/html, modules/media-type, modules/queue, modules/queue-sql, modules/queue-sqlite, modules/queue-postgres, analyzer, cel, templating, packages/ide-support, apps/authoring-agent, apps/hub]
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
- **A crawl cannot be looked into.** Only a run's counts are kept, no links are counted, no failure says what to do, and nothing shows any of it on a screen.
- **A crawl cannot choose its way out.** Nothing sets an HTTP proxy, neither for a whole crawl nor for one site.
- **A model's judgement would be bought again on every visit.** A server sending no cache headers makes every recrawl a full refetch, so the same links would be judged each time.
- **A crawl cannot find the files a site links to.** Documents of any format (PDF, DOCX and others nobody knows in advance) are refused as failures and nothing is kept about them.
- **The people managing sites use another application than the one crawling.** The crawler scales on its own; the user-facing application must manage sites without holding its handlers, secrets, proxies or model keys.

Keyed pools (one crawler member per site) were weighed and lose: a member's fields are fixed when it is built, so a stored `links.follow` cannot be typed CEL and extraction selectors taken from data leave the output untyped; an edit takes effect only when the member retires; and every replica would build workers for every active site.

## Constraints

- Crawling decision made with AI must work with both openai and anthropic modules
- There can't be a module per AI model provider (crawl-ai-anthropic, crawl-ai-openai, etc. are not allowed)
- Crawling stats (errors, pages crawled, links followed) must be recorded and accessible in a separate UI module. 
- Crawling error messages must be actionable so that admins could take appropriate actions to resolve issues.

## Surface

**Added**
- `Crawl.Site` — a provider holding one site's configuration, declared in a manifest or saved at run time, judged as one kind.
- `Crawl.Site` keys `crawler`, `name`, `seeds`, `scope`, `maxDepth`, `maxPages`, `politeness`, `links.selector`, `links.follow`, `links.filter`, `links.inputs`, `links.maxFilterCalls`, `credential`, `client`, `schedule.every`, `pageTypes`, `review.maxExtractionFailureRatio` — what a site says about itself; `name` is its durable identity, unique per crawler.
- `Crawl.Site` page-type keys `pageTypes[].name`, `.match.urls`, `.match.selector`, `.match.when`, `.extract`, `.handler` — an ordered list, first match wins; `handler` is the operation called for the page.
- `Crawl.SiteDefinition` — the stored spelling of a `Crawl.Site`.
- `Crawl.LinkRulesDefinition` — a shape: a stored site's `links` (`selector`, `follow`, `filter`, `inputs`, `maxFilterCalls`).
- `Crawl.ProposalSite` — a shape: what a proposal's caller fixes of the site, the type of `site` in `Crawl.ProposalInput`.
- `Crawl.PreviewInput`, `Crawl.PreviewResult`, `Crawl.ProposalInput`, `Crawl.RequestFailure` — exported shapes: a preview's input and result, a proposal's input, a queued request's failure.
- `CrawlUi.SitePatchEntry` — a shape: the merge-patch body of `PATCH /sites/{name}`, a site's definition without `name`.
- `Crawl.SiteRegistry` — the abstract the site operations act on (`name`, `sites`), implemented by `Crawl.Crawler` and `Crawl.RemoteCrawler`.
- `Crawl.RemoteCrawler` — a crawler run by another application; declares only `name` and `sites`.
- `Crawl.Crawler` keys `name`, `sites`, `credentials`, `handlers`, `linkFilters`, `clients`, `proposers` — its durable identity, the site store, and the maps stored sites and requests name keys of.
- `Http.Proxy` — a shape: `url`, `username`, `password`, `noProxy`.
- `Http.Tls` — the client TLS shape, referenced by `Client.tls`, `Proxy.tls` and the OpenAI and Anthropic clients.
- `Http.Client` key `proxy` (`Http.Proxy` or null); `OpenAI.Client` and `Anthropic.Client` take it too.
- `ERR_HTTP_PROXY_FAILED` (`data: { url, proxy, reason, status, cause, resource, setting }`).
- `Crawl.Crawler` key `runHistoryLimit` — run records kept per site, default 100.
- `Crawl.Worker` (key `crawler`) — a service that claims due sites and drains the frontier.
- `Crawl.SiteStore` — the abstract a site store implements.
- `CrawlSql.SiteStore` — the SQL family's abstract over it.
- `CrawlSqlite.SiteStore` / `CrawlPostgres.SiteStore` (keys `connection`, `schema`, `table`) and `CrawlSqlite.Table` / `CrawlPostgres.Table` (key `table`) — the engine store and its one table.
- `CrawlSqlite.sites` / `CrawlPostgres.sites` — a ready store; the exported `stack` also creates its tables.
- `Crawl.SaveSite` — `{ actor, site, expectedRevision? }` → `{ site, revision, changed }`; `site` is typed `Crawl.SiteDefinition`; without `expectedRevision` it only creates.
- `Crawl.ActivateSite` — `{ actor, name, revision }`.
- `Crawl.SetSiteEnabled` — `{ actor, name, enabled }`.
- `Crawl.DeleteSite` — `{ name }`.
- `Crawl.GetSite` — `{ name, revision? }` → `site`, `name`, `enabled`, `declared`, `activeRevision`, `latestRevision`, `revision`, `definition`, `currentRun`, `lastRun`, `review`, `issues`.
- `Crawl.File` — a shape: `url`, `mediaType`, `size`, `fileName`, `lastModified`, `referrer`, `link`, `firstSeenAt`, `lastSeenAt`, `lastRun`, `changedAt`, `goneAt`.
- `Crawl.ListFiles` — `{ name, mediaTypes?, cursor?, limit? }` → `{ files, total, next? }`, newest `firstSeenAt` first.
- Outcome `identified`; run counts `identified`, `newFiles`; `Crawl.FrontierEntry` member `link`; failure example member `linkText`.
- `Crawl.ListSites` — `{ cursor?, limit? }` → `{ sites, total, next? }`, each as `GetSite` without `revision`, `definition`, `issues` and `currentRun.counts`, `lastRun` failures without examples.
- `Crawl.ListRevisions` — `{ name, revisions?, cursor?, limit? }` → `{ revisions: [{ revision, savedAt, savedBy }], total, next? }`, newest first; `revisions` (≤100) answers only those numbers.
- `Crawl.ListRuns` — `{ name, cursor?, limit? }` → `{ runs, total, next? }`, newest first.
- `Crawl.StartRun` — `{ name }` → `{ run }`.
- `Crawl.CrawlSite` — `{ name }` → the run counts, working the run in the calling process.
- `Crawl.Preview` — `{ site, samples | urls, maxMarkupLength? }` (`site` typed `Crawl.SiteDefinition`) → findings, `handlers` (each handler key's `record` schema, or null) and, per sample, `url`, `status`, `pageType`, `record` or `error`, `followed`, `dropped`, `markup`; writes nothing.
- `Crawl.StartPreview` → `{ preview }`, `Crawl.GetPreview` — `{ preview }` → `{ preview, state, createdAt, startedAt, finishedAt, result, failure }`.
- `Crawl.StartProposal` → `{ proposal }`, `Crawl.GetProposal` — `{ proposal }` → `{ proposal, name, state, actor, createdAt, startedAt, finishedAt, revision, review, verification, failure }`.
- `Crawl.ProposeSite` — `{ actor, proposer, site, instructions, handlers, samples?, maxMarkupLength?, repairs? }` → `{ name, revision, review, verification }`.
- Request `state` `pending` | `running` | `completed` | `failed`; `failure` `{ code, displayMessage, data }`; ids `prv_` / `prp_` followed by 22 base-62 characters.
- `Crawl.Link`, `Crawl.Actor`, `Crawl.PreviewSample` — shapes.
- `Html.Field` — the extraction field vocabulary as an exported shape, the one definition `Html.Extraction` references.
- `@telorun/html` — `html`'s code specifier for its extraction (`extractFields`, the `Field` type and a guard).
- `@telorun/crawl` — `crawl`'s code specifier, the site-store contract a backend implements; `@telorun/http-client` — `Http.Client`'s, with `send`, `isHttpClient` and `defaultClient`; `@telorun/robots` — `fetchRules`.
- `Http.Client.send(request, options, invokeCtx)` — the one method that sends: credential, redirects, retry, the single 401 re-ask and proxy failure mapping; `Http.Request` is the declarative operation over it.
- `Crawl.GetCatalog`, `Crawl.GetRun`, `Crawl.ListPreviews`, `Crawl.ListProposals`; `Crawl.ListSites` input `names?`, `Crawl.ListRevisions` input `revisions?`, `Crawl.DeleteSite` input `expectedRevision?`, `Crawl.ListFiles` input `gone?`.
- `I18n.RecordTranslator` and the CEL function `I18n.translateRecord(record, lang?, values?)` — a failure's `displayMessage` record shown in the viewer's language.
- `Ui.RepeaterField` — a list or map of records entered as rows of nested fields.
- CEL core function `mergePatch(map, map)`, and `x-telo-synthesized-schema` operator `{ mergePatch: <S> }`.
- Controller protocol `ctx.resolveContract(pointer)` and `ctx.prepareDeclaration` option `standIns`; `ctx.readPlainEncoded` option `from` (`json` | `text`).
- Run ids `run_` followed by 22 base-62 characters.
- `CrawlAi.SiteProposer` — keys `model`, `retry`; inputs `site`, `instructions`, `handlers`, `samples`, `previous`; outputs `site`, `issues`.
- `CrawlAi.LinkFilter` — keys `model`, `retry`; reads `instructions` from `links.inputs`.
- `CrawlUi.Api` (key `crawler`) — the routes under `/sites` (with `/sites/{name}/files`), `/previews`, `/proposals`, `/handlers`, `/link-filters`, `/credentials`, `/clients` and `/proposers`.
- `CrawlUi.Admin` (keys `api`, `basePath`) — screens to manage sites and read their runs and failures.
- Run counts `sitemaps`, `crawled`, `extracted`, `extractionFailed`, `filterLimited`, `linksFollowed`, `filterCalls`, `filterCacheHits`.
- Run record `run`, `revision`, `outcome` (`completed` | `abandoned`), `startedAt`, `finishedAt`, `counts`, `failures`; a failure is `{ code, pageType, field, handler, status, reason, causeCode, pages, displayMessage, examples: [{ url, referrer, pageType, linkText, displayMessage }] }`, a subject member null where the code has none.
- `Crawl.Page` members `site` (`id`, `name`, `revision`, null revision for a declared site) and `pageType`; `Crawl.FrontierEntry` member `site`.
- Site id `sit_` followed by 22 base-62 characters; frontier entry id `<site id>/<run id>/<url digest>`.
- Review reasons `draft`, `invalid`, `extractionFailing`.
- Proposal issue codes `CRAWL_PAGE_TYPE_UNMATCHED`, `CRAWL_PROPOSAL_HANDLER_MISSING`, `CRAWL_SEED_OUT_OF_SCOPE`.
- Refusal codes `ERR_CRAWL_SITE_INVALID` (`data.issues`: `{ pointer, code, message }`), `ERR_CRAWL_REVISION_CONFLICT` (`data: { name, expected, latest }`), `ERR_CRAWL_CURSOR_INVALID`, `ERR_CRAWL_PROPOSAL_UNVERIFIED` (`data: { name, repairs, issues, verification }`), `ERR_CRAWL_SITE_NOT_FOUND`, `ERR_CRAWL_REVISION_NOT_FOUND`, `ERR_CRAWL_SITE_READ_ONLY`, `ERR_CRAWL_SITE_DISABLED`, `ERR_CRAWL_RUN_ABANDONED` (`data: { name, run, reason }`, reason `disabled` | `replaced` | `unprepared`), `ERR_CRAWL_SITE_NOT_ACTIVE` (`data: { name, reason }`, reason `draft` | `declaredElsewhere`); `ERR_CRAWL_CATALOG_UNAVAILABLE`, `ERR_CRAWL_PREVIEW_NOT_FOUND`, `ERR_CRAWL_PROPOSAL_NOT_FOUND`, `ERR_CRAWL_PROPOSAL_IN_PROGRESS` (`data: { name, proposal }`); rules `CRAWL_SITE_NAME_DUPLICATE`, `CRAWL_NAME_DUPLICATE` and their twins `ERR_CRAWL_SITE_NAME_DUPLICATE`, `ERR_CRAWL_NAME_DUPLICATE`.
- Failure codes `ERR_CRAWL_PAGE_DISALLOWED`, `ERR_CRAWL_PAGE_NOT_FOUND`, `ERR_CRAWL_PAGE_FORBIDDEN`, `ERR_CRAWL_PAGE_RATE_LIMITED`, `ERR_CRAWL_PAGE_SERVER_ERROR`, `ERR_CRAWL_PAGE_STATUS_REFUSED`, `ERR_CRAWL_PAGE_TOO_LARGE`, `ERR_CRAWL_EXTRACTION_FAILED`, `ERR_CRAWL_HANDLER_FAILED`, `ERR_CRAWL_LINK_FILTER_FAILED`, `ERR_CRAWL_RUN_EMPTY`.
- `Queue.Worker` key `idPrefix` and `Queue.Drain` input `idPrefix` — claim only messages whose id starts with it; `Drain` returns once none is left. `Postgres.Table` column key `collation`.
- CEL macros `transformList`, `transformMap`, `transformMapEntry`, `existsOne`.
- Modules `crawl-sql`, `crawl-ai`, `crawl-ui`, each with its own `LICENSE` (MIT), listed in the root `LICENSE`.
- `docs/guides/crawling-websites.md` — the guide.

**Changed**
- `Queue.Drain` — a `Telo.Operation`, no longer a `Telo.Task`; answers its counts as output, has no `status`.
- `Http.Request` — a declarative operation over `Http.Client.send`; `Robots.Fetch` — a controller over `fetchRules`; both keep their schemas.
- `x-telo-eval: runtime` — the same in every role: never evaluated at creation, the controller expands it per occasion; a provider field declaring a context region without the mark is `CEL_UNKNOWN_IDENTIFIER`.
- `Http.Server` — every declared request part is read and judged by the runtime's one validator (`readPlainEncoded` with `from`); a refusal is `ERR_INPUT_INVALID` with `data.issues`.
- `Telo.Application` `targets:` — an inline invoke step's target is extracted as a `Telo.Sequence` step's is.
- `MediaType.Detector` — proves DOCX, XLSX, PPTX and OpenDocument types from the first 4 KiB.
- `Crawl.Crawler` `state` stays a wiring key; counts and failures live in the site store, not in it.
- `Crawl.Crawler` — a `Telo.Provider` holding wiring only (`frontier`, `state`, `userAgent`, `statuses`, `fetch`, `normalize`, `conditionalRequests`, `concurrency`, `maxBodyBytes`, `maxLinksPerPage`, `timeout`, `retry`, `onDead`, `politeness`, plus the new keys); `politeness` becomes the floor every host gets; never invoked or listed in `targets:`; `name` and `sites` are required; `maxLinksPerPage` applies after the cheap link tiers and before `links.filter`. A break: an `Added` fragment states it and what to write instead (`name:`, `sites: !ref <Alias>.sites`, an invoke of `Crawl.CrawlSite`).
- `all`, `exists` — also take a two-variable form.
- `Queue.List` — takes `idPrefix`.
- `CRAWL_SEEDS_EMPTY` — now a rule of `Crawl.Site`.
- Outcome `skipped` — also an entry whose site is deleted or disabled, or whose run was abandoned; no longer a refused media type.
- `Crawl.Page.document` — never null: only HTML is a page.
- `maxBodyBytes` — bounds HTML bodies only.
- `Crawl.RunCounts` — gains the new counts.
- `ERR_CRAWL_FETCH_FAILED` — gains `data.reason`, `proxy` among its values.
- `ERR_CRAWL_ROBOTS_UNREACHABLE` — gains `data.reason`; recorded per host and client.
- `Queue.Stats` — takes inputs `idPrefix` and `limit` (count at most that many per state, `exact: false` past it); `queue-sqlite` / `queue-postgres` tables gain one index on queue, state and id.
- `Html.Extraction` — its field vocabulary is `Html.Field`; behaviour unchanged.
- Crawl state keys — scoped `crawl/<crawler name>/<site>/<run>/…`; host slots and robots rules stay per host; a page record is keyed by site and URL.
- `x-telo-known-values` — its strict half refuses a `keysOf` only when no kind the slot accepts declares the pointer.
- `outputTo` — a member fed by a sibling slot counts as passed only where that sibling holds a value; the pointer is read from the object enclosing the slot, the item for a slot in a list.

**Removed**
- `ERR_RUNTIME_EVAL_WITHOUT_INVOKE` — `x-telo-eval: runtime` is legal in every role.
- `Http.Request` and `Robots.Fetch` no longer hold their own copy of the send and robots rules.
- `Crawl.Crawler` key `mediaTypes` — HTML is parsed, every other type is identified.
- `Crawl.Crawler` site keys `seeds`, `scope`, `maxDepth`, `maxPages`, `links` (now `Crawl.Site`'s), and `handler`, `inputs` (now a page type's `handler`).
- `Crawl.Crawler`'s `run` input, `Crawl.RunCounts` result and observed `status` counts.

## Vocabulary

`+5 −0`, and four annotations widened

- **`transformMapEntry`, `transformMap`, `transformList`, `existsOne`** — cel-spec's two-variable comprehension library, adopted whole, with the two-variable forms of `all` and `exists`. `existsOne` is cel-spec's spelling, beside the one-variable `exists_one`, so an expression runs on other CEL engines.
  - **Need:** `CrawlAi.SiteProposer`'s model answers extraction fields as a list of named records, because neither provider accepts a map in a structured answer; `extract.fields` is a map, so the templated kind builds one in a typed `!cel` step.
  - **Cheaper options:** `merge`, `keys` and `values` cannot build a map from a list; `Collection.Fold` builds it, but its CEL reads `inputs` untyped, so a wrong member read passes `telo check`; a controller in `crawl-ai` gives up the templated module and Rust portability.
  - **Future uses:** `headers: !cel "inputs.rows.transformMapEntry(i, r, {r.name: r.value})"` for request headers stored as rows; `labels: !cel "inputs.tags.transformMapEntry(i, t, {t.key: t.value})"`.
  - **Editor:** completion lists no macro today. The CEL catalog gains a macro section (name, receiver, each form's signature, description), and the language server offers every macro from it after a list or map receiver, with hover and signature.
- **`x-telo-known-values`, widened** — a `keysOf` reaching a map that only some kinds of a slot declare is accepted; a kind without the map checks nothing there.
  - **Need:** `Crawl.SiteDefinition`'s `handler` names `keysOf: /crawler/handlers`, and `crawler` takes a `Crawl.SiteRegistry`, of which `Crawl.RemoteCrawler` has no `handlers`.
  - **Cheaper options:** a second definition shape per variant is two spellings of one concept; dropping the annotation loses the check and completion where the crawler is in the same manifest; no module can do it.
  - **Future uses:** an operation over a local or remote variant of an engine, such as `invoke: { kind: AlertRules.SaveRule, ruler: !ref remoteRuler }`, its source key checked only on a local ruler.
  - **Editor:** the existing known-values reader completes keys where the map exists and offers none where it does not.

- **`mergePatch(map, map): map`** — RFC 7396 merge of a patch into a document: recursive, a `null` member removes, a list replaces.
  - **Need:** `CrawlUi`'s `PATCH /sites/{name}` applies a partial body to a site's definition.
  - **Cheaper options:** `merge` is shallow and cannot remove a member; a step per key cannot follow a nested patch; a module function loses the type of the result.
  - **Future uses:** `mergePatch(current, patch)` in a data-model collection's `PATCH <basePath>/<key>`.
  - **Editor:** the catalog lists it, so completion, hover and signature help come from the existing function reader.
- **`x-telo-schema-projection`, widened** — it follows a `$ref` into a named shape.
  - **Need:** a stored site's `extract` fields are typed through `Html.Field`, an exported shape.
  - **Cheaper options:** copying the shape into every consumer drifts; no module can do it.
  - **Future uses:** any projection over a record whose members are shapes.
  - **Editor:** the existing projection reader.
- **`x-telo-synthesized-schema`, widened** — the operator `{ mergePatch: <S> }`, the schema of an RFC 7396 patch of `S`.
  - **Need:** a `PATCH` body cannot be typed or decoded without it.
  - **Cheaper options:** `omit`, `pick` and `stringify` cannot make members optional and nullable.
  - **Future uses:** crud's PATCH body; a data-model collection's `PATCH <basePath>/<key>`.
  - **Editor:** the existing synthesized-schema reader feeds completion and hover.
- **`x-telo-eval: runtime`, widened to every role** — a Provider's or Service's field is left compiled and expanded by its controller per occasion.
  - **Need:** `Crawl.Site`'s `links.follow` and `match.when` read a link and a page, which exist only per page.
  - **Cheaper options:** a kind per role repeats the rule; computing at creation cannot read the page.
  - **Future uses:** an alert rule's condition on a provider; a service hook's inputs.
  - **Editor:** the existing eval reader; the diagnostic names the annotation to add.

The typed extraction join reuses `outputTo` with no new shape, and every other addition is module surface.

## Impact

- **Performance:** a frontier entry costs a keyed site-row read and a bounded cache lookup (a miss re-prepares the revision), a failed page one more compare-and-set, an in-progress run one conditional write and a three-seek probe per 5 s, completion one transaction, `ListSites` a preparation per listed site, and every queue table one more index; claiming a run cancels the site's dead entries, a worker pass renews its declared claims, a failed page writes one log record, a filtered page costs one state read per offered link (up to `maxLinksPerPage`; `KvStore.Store` has no batch read) and a write per new or renewed decision, each worker build renews one catalog, workers also claim preview and proposal requests, and each linked file costs a request, up to 4 KiB read and one row write per run.
- **Complexity:** a maintainer keeps a stored-site lifecycle, leased declared-name claims with parking and abandonment, run records with a dozen failure codes, three parallel site schemas, three new modules, prefix-scoped queue consumption, host pacing demands, the comprehension library in two CEL engines with a macro catalog for editors, saved filter decisions with a sliding expiry, a proxy path in `http-client`, published catalogs judged per live build, preview and proposal request rows, admin screens with about twenty routes, a per-site file inventory, and every existing `Crawl.Crawler` manifest breaks once.

## Solution

### The crawler is wiring

*Before:* `Crawl.Crawler` is an operation holding one site and its handler. *After:* it is a `Telo.Provider` holding what every site shares, the pattern `AlertRules.Ruler` has: a `Crawl.Worker` and the operations act on it, and each finds declared sites as the `Crawl.Site` resources naming it. It is identified by its `name`.

Slots the frontier's deliveries dispatch are `use: trigger.inbound` — the crawler's `handlers.*`, `linkFilters.*`, `proposers.*`, `normalize` and `onDead.invoke`, and a site's `pageTypes[].handler` and `links.filter` — and each provides the `noSuspend` zone, as `Queue.Consumer` does. Every other slot is a dependency.

The crawler's `politeness` (`delay` 1s, `concurrency` 1 by default) is the floor every host gets.

*Verify:* a handler holding `Durable.Sleep` is `ZONE_REQUIREMENT_UNSATISFIED`; `targets: [!ref crawler]` is `REFERENCE_KIND_MISMATCH`; a declared site's handler is never reported as never run.

### Two applications

The site operations act on `Crawl.SiteRegistry` (`name`, `sites`, `state`), with two variants: `Crawl.Crawler`, run in this application, and `Crawl.RemoteCrawler`, run by another, which declares only those three keys. `SaveSite`, `ActivateSite`, `SetSiteEnabled`, `DeleteSite`, `StartRun`, `GetSite`, `ListSites`, `ListRevisions`, `ListRuns`, `ListFiles`, `StartPreview`, `GetPreview`, `StartProposal`, `GetProposal` and `CrawlUi.Api` take either; `Preview`, `ProposeSite`, `CrawlSite`, `Worker` and `Crawl.Site`'s `crawler` take a `Crawl.Crawler`. A user-facing application holds no handler, client, credential, proxy, model key or frontier; it shares the database. Two registries of one application naming one `name` on one store are `CRAWL_NAME_DUPLICATE`.

**The catalog.** A process that runs crawl work publishes its crawler's catalog into the site store: the keys of `handlers`, `linkFilters`, `credentials`, `clients` and `proposers`, each handler's and filter's input contract, the `Crawl.SiteDefinition` schema and `crawl` version it runs, and a digest. `Crawl.Worker` publishes at start and `CrawlSite` while draining; it is a lease lapsing 30 s after its last renewal, renewed only past half, so writes per build do not grow with replicas.

**Judging a stored site or a request** uses every live catalog, plus the calling process's own crawler when it has one; with none live, the latest one; with none ever published, `ERR_CRAWL_CATALOG_UNAVAILABLE` ("start the crawler application, then save again"). The verdict is the one a worker would give. When builds disagree, the message names the refusing build. So during a rollout a key a build lacks is refused until that build's catalog lapses, and parking and abandonment remain only as a backstop.

*Verify:* an application declaring only a `Crawl.RemoteCrawler` saves and activates sites a separate crawler application runs, and passes `telo check` with no handler secret; with two builds live, one lacking `article`, a save naming it is refused naming that build and accepted within 30 s of its stopping; with no crawler ever run the save is `ERR_CRAWL_CATALOG_UNAVAILABLE`; catalog writes do not grow with the replica count.

### A site is one kind with two spellings

A site is declared in a manifest (it names its crawler at `crawler`) or saved at run time through `Crawl.SaveSite` as a `Crawl.SiteDefinition`. The definition is rendered into a `Crawl.Site` declaration, which `ctx.prepareDeclaration` judges as `telo check` judges a declared one. The spellings differ in three places: a declared site writes references (`handler: !ref saveProduct`, `links.filter: !ref noiseFilter`, `client: !ref euClient`) and an inline `kind: Html.Extraction`; a stored site writes keys of the crawler's maps (`handler: product`, `links.filter: noise`, `credential: partner`, `client: residential`) and `extract: { fields }`; and a stored `links.follow` or `match.when` is CEL source in a plain string, as `AlertRules.RuleDefinition` spells `condition`. A saved site cannot name a resource.

The `site` input of `SaveSite` and `Preview` is typed `Crawl.SiteDefinition`, whose `handler`, `links.filter`, `credential` and `client` carry `x-telo-known-values` over the crawler's maps. So `telo check` refuses a literal site's wrong shape (`SCHEMA_VIOLATION`) and, where the crawler is declared in the same manifest, an unknown key (`VALUE_UNKNOWN`); its CEL, the extraction fit and a `handler` requiring `record` are judged at the call, against the catalogs. An application holding a `Crawl.RemoteCrawler` checks the shape only and completes no keys in its manifest. A site that must be checked whole is declared.

Only `links.follow` (over `link`, `page`, `pageType`) and `pageTypes[].match.when` (over `page`) are runtime CEL. `page.document` is never null: only an HTML response is a page.

*Verify:* a site whose `links.follow` reads `page.titel` is `CEL_UNKNOWN_FIELD` in `telo check` and, saved, `ERR_CRAWL_SITE_INVALID` carrying that code at `/site/links/follow`, with nothing stored.

### What a site says

- **Seeds and scope.** `seeds`, `scope` (`hosts`, `include`, `exclude`), `maxDepth` and `maxPages`, with the meaning they have on a crawler today.
- **Politeness.** `politeness` (`delay`, `concurrency`) can only tighten the crawler's.
- **Links.** `links.selector` (CSS) names the elements whose `href` is a link; `links.follow` is a `!cel` boolean; `links.filter` names a link filter, `links.inputs` are its other arguments and `links.maxFilterCalls` bounds its calls per run.
- **Credential** names an `Http.Credential`; a secret is never stored in a site.
- **Client.** `client` names the `Http.Client` the site is fetched through, and with it its proxy.
- **Frequency.** `schedule.every`, a `Telo.Duration`; absent, runs are started by hand.
- **Page types.** `match.urls` (RE2), `match.selector` and `match.when` are ANDed. With `extract` and `handler`, the handler receives `{ record, page }`; with `handler` alone, `{ page }`; with neither, the page is classified and its links followed. `extract` without `handler` is a `SCHEMA_VIOLATION`. There is no crawler-wide handler.
- **Review.** `review.maxExtractionFailureRatio` flags a site whose last completed run exceeds it.

### Proxies and routes

`Http.Client` takes `proxy`, so every HTTP consumer gets it and not only the crawler. `Http.Proxy` is `url` (`http` or `https`, no user, password or path), `username`, `password` (requires `username`, sensitive) and `noProxy` (hosts that go direct: `host`, `host:port`, `*.suffix` or an IP). Absent or null is a direct connection. `HTTPS_PROXY` and `NO_PROXY` are not read by themselves; an application binds them to variables. `https` origins are tunnelled with CONNECT and the client's `tls` applies to the origin; `http` origins are forwarded. The client's `credential` and `headers` never reach the proxy over a tunnelled (`https`) request; a forwarded `http` request shows the proxy its headers.

A crawl has a default route and others by name. `fetch.client` is the default. A site's `client` picks another: a declared site writes an `Http.Client`, a stored site a key of the crawler's `clients`. A site goes direct by picking a client with no proxy. The chosen client brings its `proxy`, `tls`, `headers` and `credential`; `userAgent`, `Accept`, `fetch.timeout` and `fetch.retry` still apply, and the site's `credential` wins over the client's.

Sitemaps are fetched through their site's client, and robots.txt through the client of the site that first needs it. Rules read are shared per host; an unreachable robots.txt is recorded per host and client, so one broken proxy blocks no other route. Host pacing stays per host across clients. `Preview` fetches through the definition's `client`.

A proxy that cannot be reached, or answers with a refusal, is `ERR_HTTP_PROXY_FAILED`, retried except on 403 and 407. The crawl records it as `ERR_CRAWL_FETCH_FAILED` or `ERR_CRAWL_ROBOTS_UNREACHABLE` with `reason: proxy`, naming the site, the proxy host and the client. A key removed from `clients` makes a stored site `invalid`.

*Verify:* against a test proxy, a crawl's pages, sitemaps, robots.txt and preview arrive there and a `noProxy` host never does; a site with `client: direct` reaches its origin directly; a 407 is one attempt whose run failure names `proxy.username`; a sentinel proxy password appears in no log, record or error; `telo check` refuses a password inside `proxy.url`; an `OpenAI.Client` and an `Anthropic.Client` with `proxy` send their model calls through it.

### Typed extraction

`pageTypes[].extract` is a slot of kind `Html.Extraction`, joined to `pageTypes[].handler` by the existing `outputTo` relation read from the list item: the extraction's output must fit the `record` member of the handler's input contract. The data supplies selectors; the record's type is fixed by the manifest. A number read onto a string property is `CONTRACT_INPUTS_MISMATCH`; a handler key that is no key of the crawler's, arriving computed, is `UNRESOLVED_REFERENCE`; a `handler` alone whose operation requires `record` is `CONTRACT_SLOT_INPUTS_UNSATISFIABLE`. At run time the crawler extracts from the evaluated declaration's `fields` through `@telorun/html`. A stored site's `fields` is typed by `Html.Field`.

*Verify:* a check-conformance vector with an `outputTo` slot inside a list item, on both analyzers, covers the valid join, a pointer naming nothing in the item and the mismatch.

### Storage

`crawl-sql` holds the engine-neutral store and the `CrawlSql.SiteStore` abstract; `crawl-sqlite` and `crawl-postgres` hold one `Table` and a `SiteStore` over it, the split `queue-sql` and `alert-rules-sql` use.

- **A site row** holds its internal id, public id, the crawler's `name`, the site `name`, `enabled`, the declared claim's expiry, `activeRevision`, `latestRevision`, the due instant, the due-claim token and expiry, the run in progress (`id`, pin — a revision or the declaration — `startedAt`, `seeded`, and when it was first found unpreparable) and who created and last changed it.
- **Revisions** are immutable rows of the one table: document, digest, `actor: { kind: user | system, id }` and instant.
- **Run records** are rows of the same table. `lastRun` is the newest completed one, derived, never copied.
- **Catalogs** (by crawler name and digest) and **preview and proposal requests** are rows of the same table.
- **Lifecycle:** `SaveSite` writes a new revision, never active by itself; an equal digest answers `changed: false`; `expectedRevision` makes it conditional on `latestRevision`, else `ERR_CRAWL_REVISION_CONFLICT`; without it the call only creates, and an existing name is that code with `expected: null`. `ActivateSite` activates any revision, rollback included. `DeleteSite` deletes the row, its revisions, runs and files in one transaction. `review` is derived: `draft` (a revision above the active one, or none active), `invalid` (a live catalog cannot prepare the active or running configuration; `issues` names each key) and `extractionFailing`.

*Verify:* removing a handler key makes every stored site naming it `invalid`, with `issues` at `/pageTypes/0/handler`; `GetSite` after a second save answers `latestRevision: 2` and its definition; editing mid-run leaves the run on its pinned revision.

### Declared sites and stored sites together

A site's identity is `name`, never `metadata.name`. A declared site gets its row on first sight, keyed by name. `CRAWL_SITE_NAME_DUPLICATE` compares names among declared sites of one crawler.

A replica that declares a name claims its row: a conditional write (creating the row if none exists) that clears `activeRevision` when stored revisions exist. A run in progress finishes on its pinned revision; the next is the declaration's. The claim is a lease: each `Crawl.Worker` pass, and `Crawl.CrawlSite` while draining, renews it for every declared name, and it lapses 30 s after the last renewal on the database's clock. A row is `declared` while its claim is live.

| On a `declared` row | Replica that declares the name | Replica that does not |
|---|---|---|
| `SaveSite` | `ERR_CRAWL_SITE_READ_ONLY` | saves a revision |
| `ActivateSite`, `DeleteSite` | `ERR_CRAWL_SITE_READ_ONLY` | `ERR_CRAWL_SITE_READ_ONLY` |
| `StartRun`, `CrawlSite` | run it | `ERR_CRAWL_SITE_NOT_ACTIVE` (`declaredElsewhere`) |

`SetSiteEnabled` works on every row from any replica. A claim never changes `enabled`: a row it creates starts enabled, and a disabled site stays disabled across deploys.

Once the claim lapses, every store operation works: a row with revisions lists as `draft` and runs only after `ActivateSite`, which abandons a run still pinned to the declaration (`replaced`).

**Replicas on different builds.** A declared site's run is pinned to "the declaration", which is each replica's own build's: during a rollout two builds work one run, each under its own. A replica that cannot prepare an entry's pinned configuration parks it: it defers it 30 s without counting an attempt and never settles it. The first such delivery stamps the run; a replica that can prepare it clears the stamp when it probes. A probe finding the stamp older than 10 minutes abandons the run (`unprepared`).

*Verify:* of two applications on one store, only the one declaring `shop` runs it, and `ActivateSite` from the other is `ERR_CRAWL_SITE_READ_ONLY` until 30 s after the declaring one stops; after a handler key is removed, its run is abandoned within 10 minutes and no page is reached.

### One frontier, one check per delivery

Every site is crawled from its crawler's frontier; an entry carries the link it was first enqueued from, across redirects. Before robots, host slots or any request, an entry is worked only while its site row holds the entry's run; otherwise it settles `skipped`. Each replica keeps prepared revisions in a bounded least-recently-used cache.

Per HTML page, in order: extract → `handler` → `scope` → `scope.include` / `exclude` → `links.follow` → `maxDepth` → `maxLinksPerPage` → filter → enqueue. A missing required field makes the entry's outcome `extractionFailed`: the handler is skipped, the links are still followed, and it is not retried.

**Politeness** protects a host, which has one capacity. A host gets the strictest of the crawler's floor, the `politeness` of every site currently crawling it and robots Crawl-delay: the largest delay, the smallest concurrency. Each site's demand is stamped on the host record, with an expiry, as it takes a lane.

**Page records.** One per site and URL: validators, sitemap `lastmod`, kept links and the **result digest** it was decided under, over only what changes a page's result: `scope`, `links.selector`, `links.follow`, `links.filter`, `links.inputs`, `credential` and `pageTypes`; not `client`, so changing a route refetches nothing. A record is used only while its digest equals the one the working replica computes; otherwise the page is fetched unconditionally. No record is written after `extractionFailed`, a dead page, or a failed handler or filter. A link set cut by `maxDepth` or `filterLimited` is marked absent, and a conditional request is sent only when the record answers the page whole at the entry's depth.

*Verify:* after a selector edit, an unchanged page is fetched without `If-None-Match` and its handler runs; after a revision changing only `schedule.every`, unchanged pages answer 304 with no filter call; a page that failed extraction is fetched in full next run; with sites at `delay` 10s and 0s on one host, requests are at least 10s apart, and return to the floor once the strict run ends.

### Files

A response that is not HTML is a file: identified, recorded, never downloaded. The crawl makes the same conditional GET it makes for a page, under robots.txt, politeness, the site's client and `maxPages`, reads the headers and at most 4 KiB, and abandons the rest. The type is what `media-type` proves from those bytes against the declared `Content-Type`, so a mislabelled file gets its real type; `Accept` is `text/html, application/xhtml+xml, */*;q=0.8`. No key selects files: `scope`, `links.follow` and `links.filter` decide which links are requested, and the type filter applies when the list is read.

One row per crawler, site and normalized URL, in the site store: `url` (after redirects), `mediaType`, `size` (`Content-Length`, or the length of a body that ended within 4 KiB, else null), `fileName` (`Content-Disposition`), `lastModified`, `referrer` and `link` (the `Crawl.Link` it was reached by, text cut at 500 characters), `firstSeenAt`, `lastSeenAt`, `lastRun`, `changedAt` (first sight, then moved by a different ETag, `Last-Modified` or size) and `goneAt` (set on 404 or 410, cleared when it answers again). A 304, or a sitemap `lastmod` that is not newer, counts as seen and unchanged. Two URLs serving the same bytes are two rows. The transaction that prunes runs beyond `runHistoryLimit` also deletes files last seen only in a pruned run.

`Crawl.ListFiles` reads them, `mediaTypes` accepting ranges such as `application/*`; there is no callback per new file. Downloading and reading files is a later plan's, which builds on this inventory.

*Verify:* a page linking a PDF, a DOCX served as `application/octet-stream` and a `/d?id=` endpoint answering a PDF gives three rows with the right types and no body read past 4 KiB; a second run with validators answers 304 with `newFiles: 0` and `lastSeenAt` moved; a changed ETag moves `changedAt`; a 404 sets `goneAt`; with `runHistoryLimit: 3` a file unseen for four runs is no longer listed; `ListFiles` with `mediaTypes: [application/pdf]` through a `Crawl.RemoteCrawler` returns only the PDF.

### Scheduling and run completion

`Crawl.Worker` claims due sites by a conditional write (a lease with a fencing token) that records the run with `seeded: false`, enqueues the seeds, then sets `seeded`; a claimer that crashes is replaced when its lease expires. Activating or enabling a site, and first claiming a declared one, make it due at once; the next run is due `every` after the last one started, or at once when that has passed. Runs never overlap and missed instants are skipped.

A run is complete when it is seeded and no pending, scheduled or running entry has the run's prefix `<site id>/<run id>/`. While a run is set, one replica per 5 s probes it (`Queue.Stats` with `idPrefix`, `limit: 1`). Completion is one transaction: insert the run record, the conditional site-row write, delete the site's runs beyond `runHistoryLimit`. A worker's next pass is at the earliest due instant the store reports, at most 5 s away.

**Retrying a failed page.** A failed page has no page record, so the next run fetches it again; `Crawl.StartRun` starts one now. A dead entry belongs to its run and is not requeued: a worker claiming a site's next run first cancels the site's dead entries of earlier runs (`Queue.List` with `idPrefix`, `Queue.Cancel` with reason `superseded`), and `retention` purges them. A deleted site's pending entries settle `skipped` and its dead ones expire with `retention`. `onDead` still runs once per page that fails for good, and is where an application sees the developer message.

`Crawl.StartRun` returns `{ run }`, the run in progress when there is one; it records a new run unseeded, and a worker seeds it. `Crawl.CrawlSite` starts or resumes a run, drains its prefix in the calling process with `idPrefix`, completes it and returns the counts; a run abandoned under it fails with `ERR_CRAWL_RUN_ABANDONED`, a site deleted under it with `ERR_CRAWL_SITE_NOT_FOUND`.

`SetSiteEnabled false` is one transaction that clears the run and the due instant and records the run as `abandoned` with its counts so far. Deliveries already past the per-delivery check finish; later ones settle `skipped`. `StartRun` and `CrawlSite` on a disabled site fail with `ERR_CRAWL_SITE_DISABLED`.

*Verify:* a site with a permanently failing page holds at most one run's dead entries after five runs; disabling a declared site from any replica stops it and it stays stopped after a restart; two replicas over one due site produce one run record and one set of seeds; killing a replica mid-page still completes the run once; `CrawlSite` returns while another site's run has pending entries; disabling mid-run makes no further request past the in-flight deliveries.

### The link filter is a chain's last tier

The filter judges links that survived the cheaper tiers (at most `maxLinksPerPage`). Its contract: input `links` (`Crawl.Link`: `url`, `text`, `rel`, `nofollow`) and the site's `links.inputs`; output `{ follow }`, a list of URLs, intersected with those offered. Each link is judged on its own, and the filter gets no `page`; a rule that depends on the page belongs in `links.follow`.

**Decisions are remembered per link** in the crawler's `state` (a `KvStore.Store`, not a cache, which may evict at any time). The key is the site, the filter, `links.inputs` and the link's `url`, `text`, `rel` and `nofollow`; the value is follow or drop. The filter is called only with links that have no decision, and not at all when there are none, so a revisited page costs no model call even from a server that sends no validators. A decision lives as long as a page record and is renewed while the link keeps being offered. It is on for every filter. Editing `links.inputs` or `links.filter` judges every link again; changing only the model does not, and a link whose text changes is judged again. A saved decision answers the identical link only and is never generalized into a rule.

Each call first reserves one unit of `maxFilterCalls` by compare-and-set; a spent budget leaves undecided links unfollowed, still applies saved decisions, and counts the page `filterLimited`. Two replicas may judge one new link at once.

A filter that fails dead-letters the page at once as `ERR_CRAWL_LINK_FILTER_FAILED`, saving no decision: the handler's write stays, the links are not followed, and the next run runs the handler again (key writes across runs by `page.url`).

*Verify:* a filter answering a URL out of scope gets nothing enqueued for it; with `maxFilterCalls: 2`, three pages of new links on two replicas make exactly two calls; a filter that throws leaves a dead page after one call and the handler's write in place; a second run against a server with no validators, over the same links and changed page text, makes no call; a page gaining one link sends only that link; a decision made on one replica is used by another; editing `links.inputs` judges every link again and editing `pageTypes` judges none; a filter whose contract requires `page` is refused by `telo check`.

### Stats and errors

**Counted per page entry, once.** One outcome per entry, under its latest delivery: the existing ones, `extractionFailed` or `identified` (a file). Beside it, `extracted`, `filterLimited`, `linksFollowed` (links the chain kept from the page, before the frontier's dedupe), `filterCalls` (budget units spent), `filterCacheHits` (offered links answered from a saved decision) and `newFiles` (files first seen in this run). Counts are exact across replicas and redeliveries. "Pages crawled" is derived: every entry whose outcome is not `disallowed`, `limited` or `skipped`.

**Failures are grouped per run by code and subject** — page type and field for extraction; page type, handler and `causeCode` (the handler's error code, null when it has none) for a handler; `causeCode` for a filter; the status for a refused status; the reason for a fetch failure, with the proxy's status when the reason is `proxy`: a count of pages and the first 10 examples (`url`, `referrer`, `pageType`, `linkText`, message), so a broken document link names its text and the page to fix. A run holds at most 50 groups; past that, a page joins its code's group with no subject. Each code declares a `displayMessage` naming the cause, the subject, the page or site, and what to change; it is rendered into a text record, so an application's `translations:` apply. A handler failure's examples carry the handler's own `displayMessage` when it has one; otherwise the text names `causeCode`, or, with no code, points to the one error log record the crawl writes per dead page, naming site, run and URL. A run that stopped, or found nothing, is a failure of the run record with `pages: 0`.

| Failure | Code | The message tells the admin to |
|---|---|---|
| robots.txt refuses | `ERR_CRAWL_PAGE_DISALLOWED` | drop the URL from seeds or scope, or have the owner allow `userAgent` |
| robots.txt unreachable | `ERR_CRAWL_ROBOTS_UNREACHABLE` | check the host is up |
| 404, 410 | `ERR_CRAWL_PAGE_NOT_FOUND` | fix the link on the referrer, or the seed or sitemap |
| 401, 403, 407 | `ERR_CRAWL_PAGE_FORBIDDEN` | check the site's `credential` and the crawler's `userAgent` |
| 429 | `ERR_CRAWL_PAGE_RATE_LIMITED` | raise the site's or the crawler's `politeness.delay` |
| 5xx | `ERR_CRAWL_PAGE_SERVER_ERROR` | retry later or contact the site |
| another refused status | `ERR_CRAWL_PAGE_STATUS_REFUSED` | add it to `statuses`, or exclude the URL |
| DNS, TLS, refused, reset, timeout | `ERR_CRAWL_FETCH_FAILED` (`reason`) | check the host name or certificate, or raise `fetch.timeout` |
| proxy unreachable or refusing | `ERR_CRAWL_FETCH_FAILED`, `ERR_CRAWL_ROBOTS_UNREACHABLE` (`proxy`) | 407: check `proxy.username` / `password`; 403: ask the proxy's administrator or add the host to `noProxy`; 5xx: retry later; no answer: check `proxy.url`; or choose another `client` |
| body too large | `ERR_CRAWL_PAGE_TOO_LARGE` | raise `maxBodyBytes`, or add the URL to `scope.exclude` |
| field missing or unconvertible | `ERR_CRAWL_EXTRACTION_FAILED` | fix the field's selector in the page type (check it with `Crawl.Preview`), or make it `nullable` |
| handler failed after retries | `ERR_CRAWL_HANDLER_FAILED` | act on the handler's own message or `causeCode`; the next run retries, or call `StartRun` |
| filter or model failed | `ERR_CRAWL_LINK_FILTER_FAILED` | follow the model's message; the next run retries, or call `StartRun` |
| state store failed | `ERR_CRAWL_STATE_UNAVAILABLE` | check the state store's database |
| run stopped | `ERR_CRAWL_RUN_ABANDONED` | read the `reason`: disabled, replaced by a revision, or no replica could prepare it |
| seeds yield nothing | `ERR_CRAWL_RUN_EMPTY` | check `seeds` and the run's other failures |

`crawl-ai`'s kinds re-declare each model code they let through with its own message (check the API key; check the account quota; lower `maxLinksPerPage`; raise the model's `maxTokens`).

**Never recorded:** page bodies, markup, extracted values, model prompts and answers, request headers, credentials, URL userinfo, or a foreign error's developer message (that stays in the dead letter). URLs are cut at 2,048 characters and foreign values at 500.

While a run is in progress, counts, failures and budgets live in the site store; `GetSite` answers them as `currentRun`. A page record and a link decision are kept the larger of 30 days and twice `schedule.every`, a finished preview or proposal 30 days, and run records last until `runHistoryLimit` or `DeleteSite`.

*Verify:* two replicas over one run with forced redeliveries give a run record whose counts equal the frontier's entries by outcome; a 403 records `ERR_CRAWL_PAGE_FORBIDDEN` naming `credential`; `runHistoryLimit: 3` keeps three of five runs; a credential carrying a sentinel value and a body carrying another appear in no record.

### The admin screens: `crawl-ui`

`CrawlUi.Api` is a mount over a `Crawl.SiteRegistry`; `CrawlUi.Admin` is one composite over it. It shows each site's files with a type filter, gone ones included, and sites with `enabled`, `review`, `issues`, runs, pages crawled, links followed, filter calls, cache hits and failures with their messages and examples, and creates, edits, previews, proposes, activates, enables, disables, starts and deletes sites. Declared sites are read-only. Previews and proposals reload every 5 s. The actor is the request's principal, `{ kind: system, id: ui }` for an anonymous caller. Authorization is the mount's `authorization:`; `crawl-ui` declares none, and a caller without write permission sees the controls and gets the 403's message.

| Route | Operation |
|---|---|
| `GET /sites?limit&cursor`, `GET /sites/{name}` (with `definition`, `ETag` = `latestRevision`) | `ListSites`, `GetSite` |
| `POST /sites` (create), `PATCH /sites/{name}` (merge patch, `If-Match` = `expectedRevision`), `DELETE /sites/{name}` | `SaveSite`, `DeleteSite` |
| `POST /sites/{name}/activate`, `/enable`, `/disable` | `ActivateSite`, `SetSiteEnabled` |
| `POST /sites/{name}/runs`, `GET /sites/{name}/runs?limit&cursor` | `StartRun`, `ListRuns` |
| `GET /sites/{name}/files?limit&cursor&mediaTypes` | `ListFiles` |
| `GET /sites/{name}/revisions`, `GET /sites/{name}/revisions/{revision}` | `ListRevisions`, `GetSite` |
| `POST /previews`, `GET /previews/{preview}`, `POST /proposals`, `GET /proposals/{proposal}` | the request operations |
| `GET /handlers`, `/link-filters`, `/credentials`, `/clients`, `/proposers` | catalog keys as option lists, a handler with its `record` |

Paged answers are `{ rows, total, next? }`, `limit` 1–100, default 25. Errors are `application/problem+json` with the display message as `detail`: 400 `ERR_CRAWL_SITE_INVALID`, `ERR_CRAWL_CURSOR_INVALID`, `ERR_INPUT_INVALID`; 403 `ERR_CRAWL_SITE_READ_ONLY` or the policy; 404 the not-found codes; 409 `ERR_CRAWL_REVISION_CONFLICT` without `If-Match`, `ERR_CRAWL_PROPOSAL_IN_PROGRESS`, `ERR_CRAWL_SITE_DISABLED`, `ERR_CRAWL_SITE_NOT_ACTIVE`; 412 `ERR_CRAWL_REVISION_CONFLICT` under `If-Match`; 503 `ERR_CRAWL_CATALOG_UNAVAILABLE`, `ERR_CRAWL_STATE_UNAVAILABLE`. It follows `alert-rules-ui`, imports `crawl`, `ui`, `http-server` and `data-model`, and no core module imports it.

*Verify:* a signed-in user creates, edits, previews, proposes, activates and starts a site from the screens, and the revision's `savedBy` is their subject; a stale `If-Match` is 412; a policy refusing `POST` is 403 with nothing stored; with 30 sites, `GET /sites?limit=25` answers 25 rows, `total: 30` and a `next` yielding 5.

### Preview and AI setup

`Crawl.Preview` judges a definition and fetches politely through the crawler, bounded by its sample count. Each sample carries `markup`: elements, text and the attributes selectors read (`id`, `class`, `itemtype`, `itemprop`, `role`, `href`, `rel`), without scripts, styles or comments, cut at `maxMarkupLength` (default 20,000), null for a sample that is not HTML, which is a file and has no page type. A definition with no page types is how a page is sampled. `Preview` never calls `links.filter`, so it spends no model call and `followed` lists the links the earlier tiers kept. The answer's `handlers` gives, per key of the crawler's `handlers`, the plain schema of the `record` its input contract takes.

**Requests run on workers.** `StartPreview` and `StartProposal` write a request row that a `Crawl.Worker` claims under a lease with a fencing token; `GetPreview` and `GetProposal` read it, so no user request stays open. Their input is judged against the live catalogs as a site is, and a refusal is `ERR_CRAWL_SITE_INVALID` with pointers into it (`/site/…`, `/proposer`), nothing stored. One proposal per site name runs at a time: a repeat with equal input answers it, another input is `ERR_CRAWL_PROPOSAL_IN_PROGRESS`. A finished request is kept 30 days. `samples` and `urls` are at most 20, and fetches keep the crawler's host pacing.

**The proposal loop** is `crawl`'s, run by `Crawl.ProposeSite` in process and by a proposal request: sample, ask the `proposer` (a key of the crawler's `proposers`), verify with `Preview` on the samples and on URLs they followed that were not sampled, feed issues back up to `repairs` times, save a passing candidate as a draft under `actor`, conditional on the revision it started from. The caller supplies `site` (`name`, `seeds`, `scope.hosts`, `maxPages`, `politeness`, `schedule`, `credential`, `client`, `links.filter`, `links.inputs`, `links.maxFilterCalls`, `review`), `handlers` (the keys a proposal may use) and `instructions`. A candidate passes only when no sample has an error, every seed is in scope (`CRAWL_SEED_OUT_OF_SCOPE`), at least one page type names an allowed handler (`CRAWL_PROPOSAL_HANDLER_MISSING`) and each such page type matches a verified page (`CRAWL_PAGE_TYPE_UNMATCHED`). When none passes, nothing is saved and the failure is `ERR_CRAWL_PROPOSAL_UNVERIFIED`, its message naming the first issue, `samples` and `repairs`. A proposal never activates, and no credential reaches the model.

`crawl-ai` is templated: no controller and no provider code; each `model` takes any `Ai.Model`, and neither kind sets provider `options`.

- **`CrawlAi.SiteProposer`** answers one candidate. The model sees the record schema of each allowed handler, each sample's URL and `markup`, and the previous candidate's issues, and answers only page types, fields, `links.selector`, `links.follow`, `scope.include` / `exclude` and `maxDepth`. It calls no `crawl` operation.
- Its answer schema is flat and closed, every member required and nullable where optional, with no map, recursion or `if`/`then`: `pageTypes` of `{ name, match: { urls, selector, when }, handler }`; `fields` of `{ pageType, parent, name, selector, type, attr, many, nullable }`, `parent` null or a top-level field of that page type; `links`, `scope`, `maxDepth`.
- A typed `!cel` step turns it into a definition with `transformMapEntry` and `compact`; a bad `parent` or a duplicate name is returned in `issues`.
- **`CrawlAi.LinkFilter`** has the model judge each link on its own and answer indices into those offered, which the template maps to URLs, dropping any out of range. It uses no repairs, retries transient model failures under its own `retry`, and treats terminal model codes as not retryable.

*Verify:* killing a worker mid-proposal still completes it once; a proposer written as a `Telo.Sequence` gets the same repair loop; against a stub endpoint of each provider, `SiteProposer` and `LinkFilter` send their schema, OpenAI with `strict: true`, Anthropic without `ERR_MODEL_REQUEST_REJECTED`; a proposal naming a handler outside `handlers`, missing a required field on a sample, or with a handler page type matching no verified page is never saved; the draft's `name`, `schedule` and `scope.hosts` equal the caller's; the request holds no credential value.

## Decisions

- **`crawl` grows and stays AI-free; `crawl-ai` is separate and templated over any `Ai.Model`.** The site's keys need one home, the engine that reads them. A separate multi-site module would keep the keys twice; AI inside `crawl` would make every crawler import model vocabulary.
- **A site is one kind with two spellings, a Provider.** It is configuration others read, like `AlertRules.RuleGroup`. A list on the crawler cannot be prepared on its own and the editor shows one growing node; a thin provider over a shape is not judged as a declaration; `Telo.Type` has no instance, `Telo.Service` would start nothing, an Operation would make a site something called.
- **The crawler is a Provider.** Kept as an Operation it is a second way to start a crawl, over an invocation contract describing a run a stored site never gets. `use: call` on its or a site's slots claims a provider transfers control in its own invocation; `use: dependency` hides every handler from the zone and never-run analysis.
- **Typed by `outputTo`, not a call-site check.** `fields` is data no projection reads per list item; a relative-slot form, a page-type kind or nesting the handler under `extract` are second spellings of one join; a new annotation adds vocabulary; run-time validation is silent until pages fail.
- **No crawler-wide handler.** A crawler-level one is a second seam stored sites cannot choose, with an order and a retry that reruns both; a site-level one is the same step one level down; making `extract` required would force whole-page processing into an extraction with no fields.
- **Stored in SQL, revisions immutable, review derived.** A stored status column is a second source; KV cannot find due sites or page a list.
- **One shared frontier**, as Heritrix, StormCrawler and Frontera partition one by host. One crawler per site fits sites that are code; a queue per site is polled by every replica even when idle.
- **Identity is `name`; a declaration wins its name.** `metadata.name` orphans a schedule on rename; read-only rows mirroring declared sites cannot hold references; separate namespaces make `GetSite { name }` ambiguous; dropping declared sites loses `telo check`; reading declarations alone leaves a second, KV-based schedule path beside the SQL one; "stored wins" lets unchecked data override a checked manifest; refusing at boot makes check and run disagree; handing back without clearing `activeRevision` silently resumes an old configuration. (alert-rules has the opposite precedence and the same failure; this plan changes nothing there.)
- **Unpreparable entries are parked, then abandoned.** Retry-then-dead-letter loses legitimate work on every rolling deploy; parking with no bound leaves a run stuck for ever, unlisted when its declaration was removed.
- **A declared claim is a lease.** A takeover by `ActivateSite` or `DeleteSite` is silently undone by a replica still declaring the name, losing run history; a marker recording the release dies with the deleted row; with no hand-back a removed declaration stays read-only for ever.
- **One code for a site that cannot run here**, its `reason` choosing the remedy: a caller handles both the same way.
- **A handler failure keeps its code and its own `displayMessage`.** A code with no remedy is not actionable, and `reason` stays a closed crawl vocabulary.
- **An extraction failure still follows links**, or one broken selector on a listing silently cuts off everything beneath it.
- **`Preview` does not call the filter.** It would bill a model on every sample and repair, for a filter a proposal cannot change.
- **A proposal passes only when every handler page type has matched a page**; one record overall lets a broken page type pass beside a working one.
- **`Html.Field` is the one definition.** An exported shape the extraction references, so the extraction's output and a stored site's fields are typed through one vocabulary and cannot drift.
- **Completion is derived from the frontier and probed by one replica.** A counter spans two stores and is wrong after a crash; a run deadline truncates or lingers; probing on the last settle loses its trigger in a crash; every replica probing costs replicas × runs; an unbounded prefix count rescans a whole run per probe, so `Queue.Stats` takes `limit`.
- **`CrawlSite` drains its own prefix.** A stop condition on `Queue.Drain` still works other sites' entries first; start-and-wait makes a one-shot app run a worker it cannot exit; removing `CrawlSite` makes every one-shot app poll.
- **`CrawlSite` and `StartRun` stay two operations.** Their contracts differ; a `wait:` flag would switch between hard-coded behaviours.
- **Every crawler has a site store.** A KV path for declared-only crawlers is a second scheduling path and a live migration of run state.
- **Disabling stops the run.** A run is pinned, so an edit cannot fix a crawl trap; finishing on disable leaves `DeleteSite` as the only stop; completing a truncated run would judge it.
- **A worker's cadence is not a key**, as on `Queue.Worker` and `AlertRules.Evaluator`.
- **`maxBodyBytes` and `maxLinksPerPage` stay crawler ceilings**, with no site override. They bound a replica's memory and a paid filter's batch, which data written through an API or by a model must not raise; a lower per-site value adds keys and a min rule.
- **State is bounded by TTL and a history count.** A store with no listing cannot reset keys, and a TTL makes a sweep job unnecessary; a run's budgets are the run's own and are deleted with it.
- **A page record is reused only while the same result digest holds.** Per-host validators stop the crawl at the first 304 after an edit; keying by revision refetches and re-filters the site on a retune; dropping kept links does so on every run.
- **A declared site's run is not pinned to a digest.** No remaining replica can read an old declaration, so a deploy editing a site would abandon its run.
- **A failed page is retried by the next run.** Working requeued entries of completed runs reopens finished records and still grows the frontier; cancelling dead entries at completion misses abandoned runs.
- **A host gets the strictest pace asked of it.** Per-site lanes let the host see their sum, so the 429 remedy fails; site-owned pacing lets API- or model-written data drop below the floor; crawler-only pacing needs a redeploy to slow one fragile host.
- **A declared site can be disabled at run time.** `enabled` is operational state, not a `Crawl.Site` key, and a redeploy is too slow to stop a crawl trap.
- **`site` is typed on `SaveSite` and `Preview`.** Untyped, an author gets no completion, form or static refusal.
- **The proposer reads each handler's record schema.** A caller-written description is a second copy that drifts from the contract; a null `revision` hides a failed proposal.
- **Macros are listed for editors.** A term the editor cannot show does not belong in the built-in vocabulary.
- **The filter is a contract-typed slot after cheap tiers, gets no `page`, and the crawler remembers its answers per link.** Here the handler is the app's record pipeline, so a callback deciding what to follow would make a retry redo navigation and every handler reimplement scope and budget. A persisted model-written rule silently shrinks later crawls, and run-scoped, contradiction-checked or flagged-afterwards variants only narrow that; `links.follow` stays pure and is not the only seam. With `page` in the input no key is truthful: covering the body misses on every dynamic page, skipping it serves stale answers. A decision per page's link set re-judges every link of a changing page. `Cache.View` or the cache module may evict at any time, is per replica or another service, and the crawler passes it no key. An approximate budget overspends a paid model. A batch-size key turns one counted call into several; following nothing on failure hides it; following all widens the crawl.
- **A site picks a client, not a proxy.** A map of proxies over one client, or a proxy per request, needs a per-call override and loses the certificate a TLS-inspecting proxy needs. A crawler-only key is a second proxy concept; environment variables read implicitly are invisible to `telo check`; rotation works against politeness.
- **AI sets up sites and filters links; it does not classify pages at crawl time.** Page types stay deterministic; a model runs once per setup and once per page with links it has not judged.
- **Verification and the repair loop belong to `crawl`; a proposer answers one candidate.** So every proposer, AI or not, is verified, and a proposer need not reference its crawler, which would be an init cycle. A proposer that activates by a flag is two hard-coded behaviours; refusing a wider host list in `Preview` would refuse legitimate multi-host sites, and the caller fixes the hosts anyway. A separate sampling operation is a second fetch surface; returning the parsed document is several times the body; a plain request bypasses robots and politeness.
- **A closed flat answer schema, converted in typed CEL.** A text answer is untyped and every malformed one costs a preview; a list-based stored spelling puts a provider limit into a generic shape that still is not a usable model schema; `Collection.Fold` reads the answer untyped; a controller gives up the templated module.
- **Run history lives in the site store.** A metric series holds no run identity, URL or message and exists only when a sink is attached; domain events have no consumer; per-page rows grow with pages × runs.
- **Failures are grouped codes with a stated remedy, per subject.** Grouping by code alone names one broken field and hides the others, and a subject per example hides those past the tenth; a developer message per page is unbounded and carries whatever a handler wrote; one HTTP class mixes a credential problem with a dead link; a keyed translation set cannot load on the Rust kernel.
- **One `Admin` composite manages and shows.** Read-only, every user-facing application writes the same routes and forms and keeps them in step with `crawl`; a dashboard beside an admin console is two kinds to merge later.
- **Workers publish a catalog; a remote crawler declares three keys.** An HTTP API on the crawler application makes every call untyped, puts user traffic on crawling replicas and needs service credentials; a shared library puts handlers and their secrets in the user-facing application and redeploys both for every change; a contract kind beside an execution kind writes each handler twice.
- **Previews and proposals are requests the workers run.** A queue job polled by status carries no result and the caller holds no frontier; a synchronous call holds a user request for minutes; running in the caller puts egress and model keys there.
- **Review reads what it decides on, and a save is conditional on the revision.** Without revision numbers and definitions a draft cannot be reviewed or rolled back; with no conditional save edits are lost silently; a row-wide counter beside the revision would refuse an edit whenever a run ticked over.
- **Scheduling on the site row**, not a cron per site (fixed at load), a generic schedule row (a second source for an instant that depends on completion) or aligned instants (every daily site at midnight).
- **`actor` is on every recorded change**, so a revision that widened a crawl is attributable. `Crawl.Link` stays a shape so a filter written as a sequence is typed. Enable and disable are one operation over one `enabled` value. Domain events, soft delete, on-behalf-of, a stored verification summary and learned rules are not added.
- **CSS only.** XPath is dropped.
- **Files are identified, not downloaded.** A HEAD request answers wrongly on dynamic endpoints and CDNs and needs a second request; a URL alone types no opaque download link and sees no broken one; downloading whole spends bandwidth on every run for a reader that is another plan's.
- **Every non-HTML response is a file, so `mediaTypes` is gone.** Choosing types per site or page type needs formats known in advance and hides the rest.
- **The file inventory lives in the site store, pruned with run history.** Key-value state cannot be listed; a row per file per run grows without bound. A callback per new file is a second push seam beside the page-type handler.
- **Keyed pools are not used and not a dependency.** A member built from a stored prepared declaration, invalidation by version and service members belong to their own plan.

## Complete example after the change

*Before* — one site, fixed in the manifest:

```yaml
kind: Telo.Application
metadata: { name: ShopTitles, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@0.2.1
  CrawlSqlite: oci://ghcr.io/telorun/crawl-sqlite@0.3.1
targets:
  - !ref CrawlSqlite.stack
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

*After, the same app* — the crawler is wiring, the site is its own resource, the handler receives `{ page }`, and the target invokes `Crawl.CrawlSite`:

```yaml
kind: Telo.Application
metadata: { name: ShopTitles, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@0.3.0
  CrawlSqlite: oci://ghcr.io/telorun/crawl-sqlite@0.4.0
targets:
  - !ref CrawlSqlite.stack
  - invoke: { kind: Crawl.CrawlSite, crawler: !ref shop }
    inputs: { name: shop }
---
kind: Crawl.Crawler
metadata: { name: shop }
name: shop
frontier: !ref CrawlSqlite.frontier
state: !ref CrawlSqlite.state
sites: !ref CrawlSqlite.sites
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
    handler:
      kind: Telo.Sequence
      inputType:
        kind: Telo.JsonSchema
        schema: { type: object, required: [page], properties: { page: { $ref: "telo:Crawl/Page" } } }
      steps: []
```

*After, the full feature* — a worker, a declared site with typed extraction, a model filtering noise links, the admin screens, and an `operate` sequence showing what an operator's API calls:

```yaml
kind: Telo.Application
metadata: { name: SiteIndexer, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@0.3.0
  CrawlSqlite: oci://ghcr.io/telorun/crawl-sqlite@0.4.0
  CrawlAi: oci://ghcr.io/telorun/crawl-ai@0.1.0
  CrawlUi: oci://ghcr.io/telorun/crawl-ui@0.1.0
  Html: oci://ghcr.io/telorun/html@0.5.0
  Console: oci://ghcr.io/telorun/console@0.19.7
  Http: oci://ghcr.io/telorun/http-client@0.27.0
  HttpServer: oci://ghcr.io/telorun/http-server@0.50.0
  Ui: oci://ghcr.io/telorun/ui@0.21.0
  UiReact: oci://ghcr.io/telorun/ui-react@0.23.1
  OpenAI: oci://ghcr.io/telorun/openai@0.27.0
variables:
  actor: { env: OPERATOR, type: string, default: ada }
secrets:
  openaiKey: { env: OPENAI_API_KEY, type: string }
  shopKey: { env: SHOP_API_KEY, type: string }
  partnerKey: { env: PARTNER_API_KEY, type: string }
  proxyPassword: { env: PROXY_PASSWORD, type: string }
ports: { http: { env: PORT, default: 8080, protocol: http } }
targets:
  - !ref CrawlSqlite.stack
  - !ref server
  - !ref worker
  - !ref operate
---
kind: Crawl.Crawler
metadata: { name: crawler }
name: shops
frontier: !ref CrawlSqlite.frontier
state: !ref CrawlSqlite.state
sites: !ref CrawlSqlite.sites
userAgent: AcmeIndexer/1.0 (+https://indexer.acme.example/bot)
concurrency: 4
timeout: 1m
retry: { attempts: 3 }
politeness: { delay: 1s, concurrency: 2 }
runHistoryLimit: 30
fetch:
  client:
    kind: Http.Client
    proxy: { url: "http://proxy.acme.internal:3128", noProxy: ["*.acme.internal"] }
clients:
  direct: { kind: Http.Client }
  residential:
    kind: Http.Client
    proxy:
      url: https://gw.proxyvendor.example:8443
      username: acme
      password: !cel "secrets.proxyPassword"
credentials:
  partner: { kind: Http.ApiKeyHeader, header: x-partner-key, key: !cel "secrets.partnerKey" }
handlers:
  product: !ref saveProduct
  article:
    kind: Telo.Sequence
    inputType:
      kind: Telo.JsonSchema
      schema:
        type: object
        required: [record, page]
        properties:
          record: { type: object, required: [title], properties: { title: { type: string } } }
          page: { $ref: "telo:Crawl/Page" }
    steps: []
linkFilters:
  noise: !ref noiseFilter
  followable:
    kind: Telo.Sequence
    inputType:
      kind: Telo.JsonSchema
      schema:
        type: object
        required: [links]
        properties:
          links: { type: array, items: { $ref: "telo:Crawl/Link" } }
    outputType:
      kind: Telo.JsonSchema
      schema: { type: object, required: [follow], properties: { follow: { type: array, items: { type: string } } } }
    steps: []
    outputs:
      follow: !cel "inputs.links.filter(l, !l.nofollow).map(l, l.url)"
proposers:
  openai:
    kind: CrawlAi.SiteProposer
    retry: { attempts: 2 }
    model:
      kind: OpenAI.ChatModel
      model: gpt-4o-mini
      request:
        kind: Http.Request
        client:
          kind: OpenAI.Client
          credential: { kind: Http.BearerToken, token: !cel "secrets.openaiKey" }
      options: { maxTokens: 8192 }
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
    required: [record, page]
    properties:
      record: { type: object, required: [name, price], properties: { name: { type: string }, price: { type: number } } }
      page: { $ref: "telo:Crawl/Page" }
steps:
  - name: write
    invoke: { kind: Console.WriteLine }
    inputs:
      output: !interpolate "${{ inputs.page.site.name }} ${{ inputs.page.pageType }}: ${{ inputs.record.name }} at ${{ inputs.record.price }}"
---
kind: CrawlAi.LinkFilter
metadata: { name: noiseFilter }
retry: { attempts: 3 }
model:
  kind: OpenAI.ChatModel
  model: gpt-4o-mini
  request:
    kind: Http.Request
    client:
      kind: OpenAI.Client
      proxy: { url: "http://proxy.acme.internal:3128" }
      credential: { kind: Http.BearerToken, token: !cel "secrets.openaiKey" }
  options: { maxTokens: 4096 }
---
kind: Crawl.Site
metadata: { name: shopSite }
crawler: !ref crawler
name: shop
seeds: { urls: ["https://shop.acme.example/"], sitemaps: ["https://shop.acme.example/sitemap.xml"], sitemapsFromRobots: true }
scope: { include: ["^https://shop\\.acme\\.example/"], exclude: ["/(cart|account)(/|$)"] }
maxDepth: 4
maxPages: 5000
politeness: { delay: 2s, concurrency: 1 }
schedule: { every: 6h }
credential: { kind: Http.ApiKeyHeader, header: x-shop-key, key: !cel "secrets.shopKey" }
review: { maxExtractionFailureRatio: 0.2 }
client:
  kind: Http.Client
  proxy: { url: "http://eu.proxy.acme.internal:3128" }
links:
  selector: "main a[href]"
  follow: !cel "!('sort' in link.query)"
  filter: !ref noiseFilter
  inputs: { instructions: "Follow product and category pages; skip tags, pagination past page 3 and legal pages." }
  maxFilterCalls: 500
pageTypes:
  - name: product
    match: { urls: ["/p/"], selector: "[itemtype$=Product]", when: !cel "page.depth > 0" }
    extract:
      kind: Html.Extraction
      fields: { name: { selector: h1, type: text }, price: { selector: ".price", type: number } }
    handler: !ref saveProduct
  - { name: other, match: {} }
---
kind: CrawlUi.Api
metadata: { name: crawlApi }
crawler: !ref crawler
---
kind: HttpServer.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  # anonymous callers may manage sites here: for a local trial only, SiteManager below signs users in
  - { path: /api/crawl, mount: !ref crawlApi, authentication: { anonymous: allow } }
  - { path: /, mount: !ref app, authentication: { anonymous: allow } }
---
kind: UiReact.App
metadata: { name: app }
title: Crawls
theme: !ref UiReact.defaultTheme
pages:
  - kind: Ui.Page
    path: /
    title: Crawls
    children:
      - type: composite
        ref: { kind: CrawlUi.Admin, api: !ref crawlApi, basePath: /api/crawl }
---
kind: Telo.Sequence
metadata: { name: operate }
steps:
  - name: preview
    invoke: { kind: Crawl.Preview, crawler: !ref crawler }
    inputs:
      samples: 3
      maxMarkupLength: 4000
      site:
        name: blog
        seeds: { urls: ["https://blog.acme.example/"] }
        client: residential
        pageTypes:
          - name: article
            match: { urls: ["/20[0-9][0-9]/"] }
            extract: { fields: { title: { selector: h1, type: text } } }
            handler: article
  - name: previewOne
    invoke: { kind: Crawl.Preview, crawler: !ref crawler }
    inputs:
      urls: ["https://blog.acme.example/2026/launch"]
      site:
        name: blog
        seeds: { urls: ["https://blog.acme.example/"] }
  - name: save
    invoke: { kind: Crawl.SaveSite, crawler: !ref crawler }
    inputs:
      actor: { kind: user, id: !cel "variables.actor" }
      site:
        name: blog
        seeds: { urls: ["https://blog.acme.example/"] }
        scope: { include: ["^https://blog\\.acme\\.example/"] }
        maxPages: 200
        schedule: { every: 1h }
        credential: partner
        client: residential
        links: { selector: "main a[href]", follow: "!('sort' in link.query)", filter: noise, inputs: { instructions: Articles only. }, maxFilterCalls: 50 }
        pageTypes:
          - name: article
            match: { urls: ["/20[0-9][0-9]/"], when: "page.depth > 0" }
            extract: { fields: { title: { selector: h1, type: text } } }
            handler: article
  - name: activate
    invoke: { kind: Crawl.ActivateSite, crawler: !ref crawler }
    inputs: { actor: { kind: user, id: !cel "variables.actor" }, name: blog, revision: !cel "steps.save.result.revision" }
  - name: edit
    invoke: { kind: Crawl.SaveSite, crawler: !ref crawler }
    inputs:
      actor: { kind: user, id: !cel "variables.actor" }
      expectedRevision: !cel "steps.save.result.revision"
      site:
        name: blog
        seeds: { urls: ["https://blog.acme.example/"] }
        schedule: { every: 30m }
        client: direct
        links: { filter: followable }
        pageTypes:
          - name: article
            match: { urls: ["/20[0-9][0-9]/"] }
            extract: { fields: { title: { selector: h1, type: text } } }
            handler: article
  - name: draft
    invoke: { kind: Crawl.GetSite, crawler: !ref crawler }
    inputs: { name: blog }
  - name: previous
    invoke: { kind: Crawl.GetSite, crawler: !ref crawler }
    inputs: { name: blog, revision: 1 }
  - name: revisions
    invoke: { kind: Crawl.ListRevisions, crawler: !ref crawler }
    inputs: { name: blog, limit: 10 }
  - name: crawl
    invoke: { kind: Crawl.CrawlSite, crawler: !ref crawler }
    inputs: { name: blog }
  - name: again
    invoke: { kind: Crawl.StartRun, crawler: !ref crawler }
    inputs: { name: blog }
  - name: pause
    invoke: { kind: Crawl.SetSiteEnabled, crawler: !ref crawler }
    inputs: { actor: { kind: user, id: !cel "variables.actor" }, name: blog, enabled: false }
  - name: stopShop
    invoke: { kind: Crawl.SetSiteEnabled, crawler: !ref crawler }
    inputs: { actor: { kind: user, id: !cel "variables.actor" }, name: shop, enabled: false }
  - name: resumeShop
    invoke: { kind: Crawl.SetSiteEnabled, crawler: !ref crawler }
    inputs: { actor: { kind: user, id: !cel "variables.actor" }, name: shop, enabled: true }
  - name: runs
    invoke: { kind: Crawl.ListRuns, crawler: !ref crawler }
    inputs: { name: blog, limit: 10 }
  - name: files
    invoke: { kind: Crawl.ListFiles, crawler: !ref crawler }
    inputs: { name: shop, mediaTypes: [application/pdf, application/vnd.openxmlformats-officedocument.wordprocessingml.document], limit: 25 }
  - name: all
    invoke: { kind: Crawl.ListSites, crawler: !ref crawler }
    inputs: { limit: 10 }
  - name: more
    when: !cel "has(steps.all.result.next)"
    invoke: { kind: Crawl.ListSites, crawler: !ref crawler }
    inputs: { cursor: !cel "steps.all.result.next", limit: 10 }
  - name: drop
    invoke: { kind: Crawl.DeleteSite, crawler: !ref crawler }
    inputs: { name: blog }
  - name: startPreview
    invoke: { kind: Crawl.StartPreview, crawler: !ref crawler }
    inputs: { samples: 3, site: { name: docs, seeds: { urls: ["https://docs.acme.example/"] } } }
  - name: readPreview
    invoke: { kind: Crawl.GetPreview, crawler: !ref crawler }
    inputs: { preview: !cel "steps.startPreview.result.preview" }
  - name: startProposal
    invoke: { kind: Crawl.StartProposal, crawler: !ref crawler }
    inputs:
      actor: { kind: user, id: !cel "variables.actor" }
      proposer: openai
      site: { name: docs, seeds: { urls: ["https://docs.acme.example/"] } }
      instructions: Articles only.
      handlers: [article]
  - name: readProposal
    invoke: { kind: Crawl.GetProposal, crawler: !ref crawler }
    inputs: { proposal: !cel "steps.startProposal.result.proposal" }
```

What `preview` answers, the first of its three samples shown:

```yaml
findings: []
handlers:
  product: { record: { type: object, required: [name, price], properties: { name: { type: string }, price: { type: number } } } }
  article: { record: { type: object, required: [title], properties: { title: { type: string } } } }
samples:
  - url: "https://blog.acme.example/2026/launch"
    status: 200
    pageType: article
    record: { title: Launch day }
    followed: ["https://blog.acme.example/2026/roadmap", "https://blog.acme.example/about"]
    dropped: 3
    markup: "<main><h1 class=\"title\">Launch day</h1><a href=\"/2026/roadmap\">Roadmap</a></main>"
```

`save` answers `{ site: sit_4GdQpW3nZ0aKq7bR1uXy8c, revision: 1, changed: true }`, `edit` revision 2, `draft` `activeRevision: 1, latestRevision: 2, review: [draft]`, `again` `{ run: r_02 }`. `runs` (each `displayMessage` shown as its text):

```yaml
runs:
  - run: r_02
    revision: 1
    outcome: abandoned
    startedAt: "2026-12-19T08:08:00Z"
    finishedAt: "2026-12-19T08:08:02Z"
    counts: { run: r_02, handled: 0, unchanged: 0, skipped: 0, disallowed: 0, httpError: 0, limited: 0, failed: 0, redirected: 0, extracted: 0, extractionFailed: 0, filterLimited: 0, filterCalls: 0, filterCacheHits: 0, identified: 0, newFiles: 0, linksFollowed: 0 }
    failures:
      - { code: ERR_CRAWL_RUN_ABANDONED, pageType: null, field: null, handler: null, status: null, reason: disabled, causeCode: null, pages: 0, displayMessage: "Site blog was disabled. Enable it to crawl it again.", examples: [] }
  - run: r_01
    revision: 1
    outcome: completed
    startedAt: "2026-12-19T08:00:00Z"
    finishedAt: "2026-12-19T08:07:41Z"
    counts: { run: r_01, handled: 208, unchanged: 0, skipped: 0, disallowed: 2, httpError: 1, limited: 0, failed: 0, redirected: 3, extracted: 190, extractionFailed: 4, filterLimited: 0, filterCalls: 42, filterCacheHits: 610, identified: 9, newFiles: 2, linksFollowed: 214 }
    failures:
      - { code: ERR_CRAWL_PAGE_DISALLOWED, pageType: null, field: null, handler: null, status: null, reason: null, causeCode: null, pages: 2, displayMessage: "2 pages of blog are refused by robots.txt. Drop them from the seeds or scope, or ask the site to allow AcmeIndexer.", examples: [{ url: "https://blog.acme.example/drafts", referrer: "https://blog.acme.example/", pageType: null, linkText: "Drafts", displayMessage: "robots.txt refuses https://blog.acme.example/drafts." }] }
      - { code: ERR_CRAWL_EXTRACTION_FAILED, pageType: article, field: title, handler: null, status: null, reason: null, causeCode: null, pages: 4, displayMessage: "4 pages no longer match the selector of 'title' in page type 'article'. Check it with Crawl.Preview, or make the field nullable.", examples: [{ url: "https://blog.acme.example/2026/draft", referrer: "https://blog.acme.example/", pageType: article, linkText: "Upcoming post", displayMessage: "https://blog.acme.example/2026/draft has no element matching 'h1' for 'title'." }] }
      - code: ERR_CRAWL_PAGE_NOT_FOUND
        pageType: null
        field: null
        handler: null
        status: null
        reason: null
        causeCode: null
        pages: 1
        displayMessage: "1 page of blog is gone. Fix the link on the referring page, or the seed or sitemap."
        examples:
          - { url: "https://blog.acme.example/2025/old", referrer: "https://blog.acme.example/archive", pageType: null, linkText: "Old post", displayMessage: "https://blog.acme.example/2025/old answered 404. Fix the link on https://blog.acme.example/archive." }
```

`files` answers one row per file `shop` links to; a site needs no key to collect them:

```yaml
files:
  - url: "https://shop.acme.example/docs/manual.pdf"
    mediaType: application/pdf
    size: 2411520
    fileName: manual.pdf
    lastModified: "2026-03-12T09:00:00Z"
    referrer: "https://shop.acme.example/p/42"
    link: { url: "https://shop.acme.example/d?id=8812", text: User manual, rel: [], nofollow: false }
    firstSeenAt: "2026-12-18T02:00:11Z"
    lastSeenAt: "2026-12-20T06:00:09Z"
    lastRun: r_07
    changedAt: "2026-12-18T02:00:11Z"
    goneAt: null
total: 1
```

After a deploy removes `article` from the crawler's `handlers` while `blog` is being crawled, `GetSite { name: blog }` answers:

```yaml
site: sit_4GdQpW3nZ0aKq7bR1uXy8c
name: blog
enabled: true
declared: false
activeRevision: 1
latestRevision: 1
revision: 1
definition:
  name: blog
  seeds: { urls: ["https://blog.acme.example/"] }
  pageTypes:
    - { name: article, match: { urls: ["/20[0-9][0-9]/"] }, extract: { fields: { title: { selector: h1, type: text } } }, handler: article }
review: [invalid]
issues:
  - { pointer: /pageTypes/0/handler, code: UNRESOLVED_REFERENCE, message: "'article' is not a key of the crawler's handlers (product)" }
currentRun:
  run: r_05
  revision: 1
  startedAt: "2026-12-20T09:00:00Z"
  counts: { run: r_05, handled: 12, unchanged: 0, skipped: 0, disallowed: 0, httpError: 0, limited: 0, failed: 0, redirected: 0, extracted: 12, extractionFailed: 0, filterLimited: 0, filterCalls: 3, filterCacheHits: 40, identified: 1, newFiles: 1, linksFollowed: 31 }
  failures: []
lastRun: null
```

The dashboard reads the same through `CrawlUi.Api`:

```http
GET /api/crawl/sites?limit=1

200 OK
{ "rows": [ { "site": "sit_4GdQpW3nZ0aKq7bR1uXy8c", "name": "blog", "enabled": true, "declared": false, "activeRevision": 1, "latestRevision": 1, "review": ["invalid"],
      "currentRun": { "run": "r_05", "revision": 1, "startedAt": "2026-12-20T09:00:00Z" }, "lastRun": null } ],
  "total": 2, "next": "eyJuIjoiYmxvZyJ9" }

GET /api/crawl/sites/blog

200 OK
ETag: "1"
{ "site": "sit_4GdQpW3nZ0aKq7bR1uXy8c", "name": "blog", "enabled": true, "declared": false, "activeRevision": 1, "latestRevision": 1, "revision": 1, "review": ["invalid"],
  "definition": { "name": "blog", "seeds": { "urls": ["https://blog.acme.example/"] }, "pageTypes": [ { "name": "article", "match": { "urls": ["/20[0-9][0-9]/"] }, "extract": { "fields": { "title": { "selector": "h1", "type": "text" } } }, "handler": "article" } ] },
  "issues": [ { "pointer": "/pageTypes/0/handler", "code": "UNRESOLVED_REFERENCE", "message": "'article' is not a key of the crawler's handlers (product)" } ],
  "currentRun": { "run": "r_05", "revision": 1, "startedAt": "2026-12-20T09:00:00Z",
    "counts": { "run": "r_05", "handled": 12, "unchanged": 0, "skipped": 0, "disallowed": 0, "httpError": 0, "limited": 0, "failed": 0, "redirected": 0, "extracted": 12, "extractionFailed": 0, "filterLimited": 0, "filterCalls": 3, "filterCacheHits": 40, "identified": 1, "newFiles": 1, "linksFollowed": 31 },
    "failures": [] },
  "lastRun": null }

GET /api/crawl/sites/shop/runs?limit=1

200 OK
{ "rows": [ { "run": "r_07", "revision": null, "outcome": "completed", "startedAt": "2026-12-20T06:00:00Z", "finishedAt": "2026-12-20T06:04:10Z",
      "counts": { "run": "r_07", "handled": 90, "unchanged": 1100, "skipped": 0, "disallowed": 0, "httpError": 0, "limited": 0, "failed": 1, "redirected": 0, "extracted": 90, "extractionFailed": 0, "filterLimited": 0, "filterCalls": 6, "filterCacheHits": 5200, "identified": 48, "newFiles": 3, "linksFollowed": 2048 },
      "failures": [ { "code": "ERR_CRAWL_HANDLER_FAILED", "pageType": "product", "field": null, "handler": "saveProduct", "status": null, "reason": null, "causeCode": "ERR_WAREHOUSE_DENIED", "pages": 1,
        "displayMessage": "1 product page could not be saved by saveProduct (ERR_WAREHOUSE_DENIED). Act on its message; the next run retries, or start one now.",
        "examples": [ { "url": "https://shop.acme.example/p/42", "referrer": "https://shop.acme.example/", "pageType": "product", "linkText": "Blue mug", "displayMessage": "The warehouse refused the key. Rotate the warehouse API key." } ] } ] } ],
  "total": 30, "next": "eyJyIjoicl8wNyJ9" }

GET /api/crawl/sites/journal

404 Not Found
Content-Type: application/problem+json
{ "status": 404, "code": "ERR_CRAWL_SITE_NOT_FOUND", "detail": "No site named 'journal' on this crawler. Check the name in the site list." }
```

A literal site with an unknown handler key or a crawler ceiling is refused by `telo check`; one whose extraction does not fit is refused at the call. Each step is added to the `operate` sequence:

```yaml
- name: unknownKey
  invoke: { kind: Crawl.SaveSite, crawler: !ref crawler }
  inputs:
    actor: { kind: user, id: ada }
    site:
      name: journal
      seeds: { urls: ["https://journal.acme.example/"] }
      pageTypes:
        - { name: post, match: { urls: ["/posts/"] }, handler: post }
- name: ceiling
  invoke: { kind: Crawl.SaveSite, crawler: !ref crawler }
  inputs:
    actor: { kind: user, id: ada }
    site: { name: journal, seeds: { urls: ["https://journal.acme.example/"] }, maxBodyBytes: 100000000 }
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
          handler: article
- name: misspelt
  invoke: { kind: Crawl.SaveSite, crawler: !ref crawler }
  inputs:
    actor: { kind: user, id: ada }
    site: { name: journal, seeds: { urls: ["https://journal.acme.example/"] }, links: { follow: "page.titel == 'x'" } }
- name: unknownClient
  invoke: { kind: Crawl.SaveSite, crawler: !ref crawler }
  inputs:
    actor: { kind: user, id: ada }
    site: { name: journal, seeds: { urls: ["https://journal.acme.example/"] }, client: vpn }
```

```
telo check
error  Telo.Sequence/operate: unknownKey: "post" is not one of product, article.   VALUE_UNKNOWN
error  Telo.Sequence/operate: ceiling: inputs.site has no property 'maxBodyBytes'  SCHEMA_VIOLATION
error  Telo.Sequence/operate: unknownClient: "vpn" is not one of direct, residential.  VALUE_UNKNOWN

at the call
ERR_CRAWL_SITE_INVALID  /site/pageTypes/0/extract  CONTRACT_INPUTS_MISMATCH  extract output { title: number } does not fit handler 'article' { title: string }
ERR_CRAWL_SITE_INVALID  /site/links/follow         CEL_UNKNOWN_FIELD         page has no field 'titel'
```

The other refusals, from: `edit` with `expectedRevision: 2` once `blog` is at revision 3; `GetSite` with `name: journal`; `ActivateSite` with `revision: 9`; `SaveSite` with `name: shop`; `ActivateSite` with `name: shop` from an application that does not declare it; `StartRun` after `pause`; `ListRuns` with `cursor: nonsense`; and `CrawlSite` while another process disables its site:

```
ERR_CRAWL_REVISION_CONFLICT   blog's latest revision is 3, not 2
ERR_CRAWL_SITE_NOT_FOUND      no site named 'journal' on crawler 'crawler'
ERR_CRAWL_REVISION_NOT_FOUND  site 'blog' has no revision 9
ERR_CRAWL_SITE_READ_ONLY      shop is declared by crawler 'crawler' and cannot be changed through the store
ERR_CRAWL_SITE_READ_ONLY      shop is declared by a running application; change its manifest, or stop it and retry after 30 s
ERR_CRAWL_SITE_DISABLED       site 'blog' is disabled
ERR_CRAWL_CURSOR_INVALID      the cursor is not one ListRuns answered
ERR_CRAWL_RUN_ABANDONED       run r_03 of site 'blog' was abandoned (disabled)
```

What `telo check` refuses, each made by one edit to the full application: a second site named `shop`; `handler: !ref saveProduct` on the `other` page type, which supplies no record; `price: { selector: ".price", type: text }`; `sites` left out of the crawler; `extract` without `handler`; a password written inside `fetch.client.proxy.url`; and `- !ref crawler` in `targets:`.

```
error  Crawl.Site/shopSiteCopy and Crawl.Site/shopSite both name 'shop' on crawler 'crawler'       CRAWL_SITE_NAME_DUPLICATE
error  Crawl.Site/shopSite: pageTypes[1].handler requires 'record', which this page type does not supply  CONTRACT_SLOT_INPUTS_UNSATISFIABLE
error  Crawl.Site/shopSite: pageTypes[0].extract output { name, price: string } does not fit { name, price: number }  CONTRACT_INPUTS_MISMATCH
error  Crawl.Crawler/crawler: missing required property 'sites'                                     SCHEMA_VIOLATION
error  Crawl.Site/shopSite: pageTypes[0] has 'extract' without 'handler'                            SCHEMA_VIOLATION
error  Telo.Application/SiteIndexer: targets[4] 'crawler' is not an executable or a service        REFERENCE_KIND_MISMATCH
error  Crawl.Crawler/crawler: fetch.client.proxy.url must not carry a user or password           SCHEMA_VIOLATION
```

When the `residential` proxy refuses the sign-in, the run of `blog` records:

```yaml
failures:
  - code: ERR_CRAWL_FETCH_FAILED
    pageType: null
    field: null
    handler: null
    status: 407
    reason: proxy
    causeCode: null
    pages: 12
    displayMessage: "12 pages of blog were not fetched: proxy gw.proxyvendor.example of client 'residential' refused the sign-in (407). Check its proxy.username and proxy.password, or choose another client."
    examples:
      - { url: "https://blog.acme.example/2026/launch", referrer: "https://blog.acme.example/", pageType: null, linkText: "Launch day", displayMessage: "Proxy gw.proxyvendor.example answered 407." }
```

A model proposes two sites in process, each verified and saved as a draft; one is activated and crawled with no worker, the other waits for review. The proposers and the link filter run on Anthropic and OpenAI:

```yaml
kind: Telo.Application
metadata: { name: ProposeAndCrawl, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@0.3.0
  CrawlSqlite: oci://ghcr.io/telorun/crawl-sqlite@0.4.0
  CrawlAi: oci://ghcr.io/telorun/crawl-ai@0.1.0
  Http: oci://ghcr.io/telorun/http-client@0.27.0
  Anthropic: oci://ghcr.io/telorun/anthropic@0.16.0
  OpenAI: oci://ghcr.io/telorun/openai@0.27.0
secrets:
  anthropicKey: { env: ANTHROPIC_API_KEY, type: string }
  openaiKey: { env: OPENAI_API_KEY, type: string }
targets:
  - !ref CrawlSqlite.stack
  - !ref run
---
kind: Crawl.Crawler
metadata: { name: crawler }
name: onboarding
frontier: !ref CrawlSqlite.frontier
state: !ref CrawlSqlite.state
sites: !ref CrawlSqlite.sites
userAgent: AcmeIndexer/1.0 (+https://indexer.acme.example/bot)
concurrency: 4
timeout: 1m
retry: { attempts: 3 }
handlers:
  article:
    kind: Telo.Sequence
    inputType:
      kind: Telo.JsonSchema
      schema:
        type: object
        required: [record, page]
        properties:
          record: { type: object, required: [title], properties: { title: { type: string } } }
          page: { $ref: "telo:Crawl/Page" }
    steps: []
linkFilters:
  noise:
    kind: CrawlAi.LinkFilter
    retry: { attempts: 3 }
    model:
      kind: Anthropic.MessagesModel
      model: claude-sonnet-5-5
      maxTokens: 4096
      request:
        kind: Http.Request
        client:
          kind: Anthropic.Client
          proxy: { url: "http://proxy.acme.internal:3128" }
          credential: { kind: Http.ApiKeyHeader, header: x-api-key, key: !cel "secrets.anthropicKey" }
proposers:
  anthropic:
    kind: CrawlAi.SiteProposer
    retry: { attempts: 2 }
    model:
      kind: Anthropic.MessagesModel
      model: claude-sonnet-5-5
      maxTokens: 8192
      request:
        kind: Http.Request
        client:
          kind: Anthropic.Client
          credential: { kind: Http.ApiKeyHeader, header: x-api-key, key: !cel "secrets.anthropicKey" }
  openai:
    kind: CrawlAi.SiteProposer
    model:
      kind: OpenAI.ChatModel
      model: gpt-4o-mini
      request:
        kind: Http.Request
        client:
          kind: OpenAI.Client
          credential: { kind: Http.BearerToken, token: !cel "secrets.openaiKey" }
      options: { maxTokens: 8192 }
---
kind: Telo.Sequence
metadata: { name: run }
steps:
  - name: propose
    invoke: { kind: Crawl.ProposeSite, crawler: !ref crawler }
    inputs:
      actor: { kind: system, id: onboarding }
      proposer: anthropic
      samples: 4
      maxMarkupLength: 15000
      repairs: 2
      site:
        name: magazine
        seeds: { urls: ["https://magazine.acme.example/"] }
        scope: { hosts: [magazine.acme.example] }
        maxPages: 500
        schedule: { every: 24h }
        links: { filter: noise, inputs: { instructions: Skip tag and author pages. }, maxFilterCalls: 100 }
      instructions: Articles only.
      handlers: [article]
  - name: proposeNews
    invoke: { kind: Crawl.ProposeSite, crawler: !ref crawler }
    inputs:
      actor: { kind: system, id: onboarding }
      proposer: openai
      site: { name: news, seeds: { urls: ["https://news.acme.example/"] }, politeness: { delay: 5s } }
      instructions: News articles only.
      handlers: [article]
  - name: activate
    invoke: { kind: Crawl.ActivateSite, crawler: !ref crawler }
    inputs: { actor: { kind: system, id: onboarding }, name: !cel "steps.propose.result.name", revision: !cel "steps.propose.result.revision" }
  - name: crawl
    invoke: { kind: Crawl.CrawlSite, crawler: !ref crawler }
    inputs: { name: !cel "steps.propose.result.name" }
outputs: { awaitingReview: !cel "steps.proposeNews.result.name", counts: !cel "steps.crawl.result" }
```

`propose` answers `{ name: magazine, revision: 1, review: [draft], verification }`, `verification` a list of `Crawl.PreviewSample`. A `Crawl.CrawlSite` on `news`, still a draft, is refused:

```
ERR_CRAWL_SITE_NOT_ACTIVE  site 'news' has no active revision. Activate revision 1.
```

When no candidate passes, nothing is saved:

```
ERR_CRAWL_PROPOSAL_UNVERIFIED  No proposal for site 'news' passed verification after 2 repairs: /pageTypes/0 CRAWL_PAGE_TYPE_UNMATCHED, page type 'article' matched none of 4 pages. Check that the site holds such pages, or raise samples or repairs.
```

Two applications over one database. The crawler application scales by replicas and holds everything it runs:

```yaml
kind: Telo.Application
metadata: { name: SiteCrawler, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@0.3.0
  CrawlPostgres:
    source: oci://ghcr.io/telorun/crawl-postgres@0.4.0
    resources: { connection: !ref db }
  CrawlAi: oci://ghcr.io/telorun/crawl-ai@0.1.0
  Http: oci://ghcr.io/telorun/http-client@0.27.0
  Anthropic: oci://ghcr.io/telorun/anthropic@0.16.0
  Postgres: oci://ghcr.io/telorun/postgres@0.15.0
needs:
  databaseAccess: { kind: Postgres.DatabaseAccess, env: { url: DATABASE_URL } }
secrets:
  anthropicKey: { env: ANTHROPIC_API_KEY, type: string }
targets:
  - !ref CrawlPostgres.stack
  - !ref worker
---
kind: Postgres.Connection
metadata: { name: db }
access: !ref databaseAccess
---
kind: Crawl.Crawler
metadata: { name: crawler }
name: shops
frontier: !ref CrawlPostgres.frontier
state: !ref CrawlPostgres.state
sites: !ref CrawlPostgres.sites
userAgent: AcmeIndexer/1.0 (+https://indexer.acme.example/bot)
concurrency: 4
timeout: 1m
retry: { attempts: 3 }
handlers:
  article:
    kind: Telo.Sequence
    inputType:
      kind: Telo.JsonSchema
      schema:
        type: object
        required: [record, page]
        properties:
          record: { type: object, required: [title], properties: { title: { type: string } } }
          page: { $ref: "telo:Crawl/Page" }
    steps: []
proposers:
  anthropic:
    kind: CrawlAi.SiteProposer
    model:
      kind: Anthropic.MessagesModel
      model: claude-sonnet-5-5
      maxTokens: 8192
      request:
        kind: Http.Request
        client:
          kind: Anthropic.Client
          credential: { kind: Http.ApiKeyHeader, header: x-api-key, key: !cel "secrets.anthropicKey" }
---
kind: Crawl.Worker
metadata: { name: worker }
crawler: !ref crawler
```

The user-facing application names the crawler and shares its database:

```yaml
kind: Telo.Application
metadata: { name: SiteManager, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@0.3.0
  CrawlPostgres:
    source: oci://ghcr.io/telorun/crawl-postgres@0.4.0
    resources: { connection: !ref db }
  CrawlUi: oci://ghcr.io/telorun/crawl-ui@0.1.0
  Postgres: oci://ghcr.io/telorun/postgres@0.15.0
  HttpServer: oci://ghcr.io/telorun/http-server@0.50.0
  Ui: oci://ghcr.io/telorun/ui@0.21.0
  UiReact: oci://ghcr.io/telorun/ui-react@0.23.1
  AuthBasic: oci://ghcr.io/telorun/auth-basic@0.4.0
  Identity: oci://ghcr.io/telorun/identity@0.4.0
  Crypto: oci://ghcr.io/telorun/crypto@0.2.4
  Authz: oci://ghcr.io/telorun/authz@0.4.0
needs:
  databaseAccess: { kind: Postgres.DatabaseAccess, env: { url: DATABASE_URL } }
secrets:
  adaHash: { env: ADA_PASSWORD_HASH, type: string }
ports: { http: { env: PORT, default: 8080, protocol: http } }
targets:
  - !ref server
---
kind: Postgres.Connection
metadata: { name: db }
access: !ref databaseAccess
---
kind: Crawl.RemoteCrawler
metadata: { name: crawler }
name: shops
sites: !ref CrawlPostgres.sites
state: !ref CrawlPostgres.state
---
kind: CrawlUi.Api
metadata: { name: crawlApi }
crawler: !ref crawler
---
kind: AuthBasic.Verifier
metadata: { name: basic }
realm: Sites
passwords:
  kind: Identity.PasswordVerifier
  hasher: { kind: Crypto.PasswordHash, algorithm: bcrypt }
  lookups:
    - kind: Identity.DeclaredUsers
      users:
        ada: { passwordHash: !cel "secrets.adaHash" }
---
kind: Authz.CelPolicy
metadata: { name: access }
rules:
  - when: !cel "principal != null && action.startsWith('GET ')"
  - when: !cel "principal != null && principal.subject == 'ada'"
---
kind: HttpServer.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - path: /api/crawl
    mount: !ref crawlApi
    authentication:
      verifiers: [{ verifier: !ref basic, from: { kind: HttpServer.FromBasic } }]
    authorization:
      policy: !ref access
      inputs: { action: !cel "request.method + ' ' + request.path" }
  - path: /
    mount: !ref app
    authentication:
      verifiers: [{ verifier: !ref basic, from: { kind: HttpServer.FromBasic } }]
---
kind: UiReact.App
metadata: { name: app }
title: Sites
theme: !ref UiReact.defaultTheme
pages:
  - kind: Ui.Page
    path: /
    title: Sites
    children:
      - type: composite
        ref: { kind: CrawlUi.Admin, api: !ref crawlApi, basePath: /api/crawl }
```

What its API answers:

```http
POST /api/crawl/sites
{ "name": "news", "seeds": { "urls": ["https://news.acme.example/"] } }

201 Created
ETag: "1"
{ "site": "sit_7TqLm2XcVb9RkPzN4wYd1a", "revision": 1, "changed": true }

PATCH /api/crawl/sites/news
If-Match: "1"
{ "schedule": { "every": "1h" } }

200 OK
ETag: "2"
{ "site": "sit_7TqLm2XcVb9RkPzN4wYd1a", "revision": 2, "changed": true }

PATCH /api/crawl/sites/news
If-Match: "1"
{ "maxDepth": 2 }

412 Precondition Failed
Content-Type: application/problem+json
{ "status": 412, "code": "ERR_CRAWL_REVISION_CONFLICT", "detail": "news is at revision 2, not 1. Reload it and apply your change again." }

POST /api/crawl/sites/news/activate
{ "revision": 2 }

204 No Content

POST /api/crawl/sites/news/runs

201 Created
{ "run": "r_01" }

POST /api/crawl/sites/news/disable

204 No Content

POST /api/crawl/sites/news/enable

204 No Content

GET /api/crawl/sites/news/revisions

200 OK
{ "rows": [ { "revision": 2, "savedAt": "2026-12-20T10:01:00Z", "savedBy": { "kind": "user", "id": "ada" } }, { "revision": 1, "savedAt": "2026-12-20T10:00:00Z", "savedBy": { "kind": "user", "id": "ada" } } ], "total": 2 }

GET /api/crawl/sites/news/revisions/1

200 OK
{ "site": "sit_7TqLm2XcVb9RkPzN4wYd1a", "name": "news", "revision": 1, "definition": { "name": "news", "seeds": { "urls": ["https://news.acme.example/"] } } }

GET /api/crawl/handlers

200 OK
{ "rows": [ { "key": "article", "record": { "type": "object", "required": ["title"], "properties": { "title": { "type": "string" } } } } ], "total": 1 }

GET /api/crawl/link-filters

200 OK
{ "rows": [], "total": 0 }

GET /api/crawl/credentials

200 OK
{ "rows": [], "total": 0 }

GET /api/crawl/clients

200 OK
{ "rows": [], "total": 0 }

GET /api/crawl/proposers

200 OK
{ "rows": [ { "key": "anthropic" } ], "total": 1 }

POST /api/crawl/previews
{ "samples": 1, "site": { "name": "news", "seeds": { "urls": ["https://news.acme.example/"] } } }

202 Accepted
{ "preview": "prv_3HcQw8LnTz5VbXk2RmJd7p" }

GET /api/crawl/previews/prv_3HcQw8LnTz5VbXk2RmJd7p

200 OK
{ "preview": "prv_3HcQw8LnTz5VbXk2RmJd7p", "state": "completed", "createdAt": "2026-12-20T10:02:00Z", "startedAt": "2026-12-20T10:02:01Z", "finishedAt": "2026-12-20T10:02:04Z",
  "result": { "findings": [], "handlers": { "article": { "record": { "type": "object", "required": ["title"], "properties": { "title": { "type": "string" } } } } },
    "samples": [ { "url": "https://news.acme.example/", "status": 200, "pageType": null, "followed": ["https://news.acme.example/a1"], "dropped": 2, "markup": "<main><a href=\"/a1\">Story</a></main>" } ] },
  "failure": null }

POST /api/crawl/proposals
{ "proposer": "anthropic", "site": { "name": "wire", "seeds": { "urls": ["https://wire.acme.example/"] } }, "instructions": "Articles only.", "handlers": ["article"] }

202 Accepted
{ "proposal": "prp_9KdRt4XwQa1NzMv6BpLc3s" }

POST /api/crawl/proposals
{ "proposer": "anthropic", "site": { "name": "wire", "seeds": { "urls": ["https://wire.acme.example/"] } }, "instructions": "Everything.", "handlers": ["article"] }

409 Conflict
Content-Type: application/problem+json
{ "status": 409, "code": "ERR_CRAWL_PROPOSAL_IN_PROGRESS", "detail": "A proposal for wire is already running (prp_9KdRt4XwQa1NzMv6BpLc3s). Wait for it to finish." }

GET /api/crawl/proposals/prp_9KdRt4XwQa1NzMv6BpLc3s

200 OK
{ "proposal": "prp_9KdRt4XwQa1NzMv6BpLc3s", "name": "wire", "state": "failed", "actor": { "kind": "user", "id": "ada" }, "createdAt": "2026-12-20T10:03:00Z", "startedAt": "2026-12-20T10:03:01Z", "finishedAt": "2026-12-20T10:05:40Z", "revision": null, "review": null, "verification": null,
  "failure": { "code": "ERR_CRAWL_PROPOSAL_UNVERIFIED", "displayMessage": "No proposal for site 'wire' passed verification. Check that the site holds such pages, or raise samples or repairs.", "data": { "name": "wire", "repairs": 1, "issues": [ { "pointer": "/pageTypes/0", "code": "CRAWL_PAGE_TYPE_UNMATCHED", "message": "page type 'article' matched none of 4 pages" } ], "verification": [] } } }

GET /api/crawl/sites/news/files?mediaTypes=application/pdf

200 OK
{ "rows": [ { "url": "https://news.acme.example/reports/2026.pdf", "mediaType": "application/pdf", "size": 1048576, "fileName": null, "lastModified": null, "referrer": "https://news.acme.example/reports", "link": { "url": "https://news.acme.example/reports/2026.pdf", "text": "Annual report 2026", "rel": [], "nofollow": false }, "firstSeenAt": "2026-12-20T10:10:00Z", "lastSeenAt": "2026-12-20T10:10:00Z", "lastRun": "r_01", "changedAt": "2026-12-20T10:10:00Z", "goneAt": null } ], "total": 1 }

DELETE /api/crawl/sites/news

204 No Content
```

Refused: a user who may only read sends `POST /api/crawl/sites` and gets 403; a save before the crawler application has ever run is 503; and `telo check` refuses a `Crawl.Preview` given the remote crawler, or a second registry with its name:

```
503  ERR_CRAWL_CATALOG_UNAVAILABLE  No crawler named 'shops' has run against this store, so the site cannot be checked. Start the crawler application, then save again.

telo check
error  Telo.Sequence/check: 'crawler' of Crawl.Preview takes a Crawl.Crawler, not a Crawl.RemoteCrawler   REFERENCE_KIND_MISMATCH
error  Crawl.RemoteCrawler/other and Crawl.RemoteCrawler/crawler both name 'shops' on one store           CRAWL_NAME_DUPLICATE
```

An application that keeps sites in its own database, under its own table names:

```yaml
kind: Telo.Application
metadata: { name: OwnTables, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@0.3.0
  CrawlPostgres:
    source: oci://ghcr.io/telorun/crawl-postgres@0.4.0
    resources: { connection: !ref db }
  Postgres: oci://ghcr.io/telorun/postgres@0.15.0
needs:
  databaseAccess: { kind: Postgres.DatabaseAccess, env: { url: DATABASE_URL } }
targets:
  - !ref schema
  - !ref CrawlPostgres.stack
  - !ref worker
---
kind: Postgres.Connection
metadata: { name: db }
access: !ref databaseAccess
---
kind: CrawlPostgres.Table
metadata: { name: siteTable }
table: acme_sites
---
kind: Postgres.Schema
metadata: { name: schema }
connection: !ref db
tables: [!ref siteTable]
---
kind: Crawl.Crawler
metadata: { name: crawler }
name: shops
frontier: !ref CrawlPostgres.frontier
state: !ref CrawlPostgres.state
sites:
  kind: CrawlPostgres.SiteStore
  connection: !ref db
  schema: !ref schema
  table: !ref siteTable
userAgent: AcmeIndexer/1.0 (+https://indexer.acme.example/bot)
timeout: 1m
retry: { attempts: 3 }
---
kind: Crawl.Worker
metadata: { name: worker }
crawler: !ref crawler
```

The queue's new inputs and key, on a queue of an application's own:

```yaml
kind: Telo.Application
metadata: { name: TenantJobs, version: 1.0.0 }
imports:
  Queue: oci://ghcr.io/telorun/queue-sqlite@0.10.0
  SQLite: oci://ghcr.io/telorun/sqlite@0.18.1
targets:
  - !ref schema
  - !ref run
---
kind: SQLite.Connection
metadata: { name: db }
file: ":memory:"
---
kind: Queue.Table
metadata: { name: jobTable }
table: jobs
---
kind: SQLite.Schema
metadata: { name: schema }
connection: !ref db
tables: [!ref jobTable]
---
kind: Queue.Queue
metadata: { name: jobs }
connection: !ref db
schema: !ref schema
table: !ref jobTable
name: jobs
retention: 24h
messageType:
  kind: Telo.JsonSchema
  schema: { type: object, properties: { n: { type: integer } } }
---
kind: Telo.Sequence
metadata: { name: run }
steps:
  - name: add
    invoke: { kind: Queue.Enqueue, queue: !ref jobs }
    inputs: { id: acme/1, message: { n: 1 } }
  - name: backlog
    invoke: { kind: Queue.Stats, queue: !ref jobs }
    inputs: { idPrefix: acme/, limit: 100 }
  - name: dead
    invoke: { kind: Queue.List, queue: !ref jobs }
    inputs: { state: dead, idPrefix: acme/ }
  - name: drain
    invoke:
      kind: Queue.Drain
      queue: !ref jobs
      invoke:
        kind: Telo.Sequence
        inputType: { kind: Telo.JsonSchema, schema: { type: object, properties: { n: { type: integer } } } }
        steps: []
      inputs: { n: !cel "message.n" }
      timeout: 1m
      retry: { attempts: 3 }
    inputs: { idPrefix: acme/ }
```

The new CEL macros turn rows into a map; today `telo check` refuses `transformMapEntry` as an unknown function:

```yaml
kind: Telo.Application
metadata: { name: FieldsByName, version: 1.0.0 }
targets:
  - invoke:
      kind: Telo.Sequence
      inputType:
        kind: Telo.JsonSchema
        schema:
          type: object
          properties:
            rows: { type: array, items: { type: object, required: [name, selector], properties: { name: { type: string }, selector: { type: string } } } }
      steps: []
      outputs:
        fields: !cel "inputs.rows.transformMapEntry(i, r, {r.name: r.selector})"
        names: !cel "inputs.rows.transformList(i, r, r.name)"
        lengths: !cel "{'title': 'h1'}.transformMap(k, v, size(v))"
        allFilled: !cel "{'title': 'h1'}.all(k, v, size(v) > 0)"
        anyHeading: !cel "inputs.rows.exists(i, r, r.selector == 'h1')"
        oneHeading: !cel "inputs.rows.existsOne(i, r, r.selector == 'h1')"
    inputs:
      rows: [{ name: title, selector: h1 }]
```

## Refined decisions

Where this section and earlier text of the plan disagree, this section wins.

### CEL (`cel/nodejs`, `cel/rust`)

- cel-go's `ext.TwoVarComprehensions` is adopted whole, always on, identical in both engines: `all`, `exists`, `existsOne` and its alias `exists_one` (3 arguments), `transformList`, `transformMap`, `transformMapEntry` (3 or 4 arguments, the 4th form's extra argument is a `bool` filter). The cel-spec `macros2` rows already in `templating/cel-conformance/language.json` (today `deviation.reason: extension-library`) lose their deviation and record cel-spec's values on both engines. New `telo/twoVariableComprehension/*` rows cover `transformMapEntry` over list and map with and without filter, a duplicate key including `1`/`1u`, a non-map transform, equal variable names, three-argument `exists_one`, record and union receivers. The `cel/nodejs/CLAUDE.md` boundary reads: three cel-go libraries ship — optional (under `enableOptionalTypes`), bindings, two-variable comprehensions (always); its lines saying the engine has no two-variable form and `all/3` is not a form go.
- Bindings: list → (index `int`, element); map → (key, value); schema record → (`string`, union of field types); union receiver → every member iterated. `all`/`exists`/`existsOne` answer `bool` with a `bool` predicate; `transformList` → `list<T>`; `transformMap` → `map<int,T>` over a list, `map<K,T>` over a map; `transformMapEntry` → the transform's type read as a map (a record joins as `map<string,…>`; non-map is `CEL_TYPE_ERROR` at check). `all`/`exists` short-circuit, `existsOne` does not; transform element errors propagate; `transformMapEntry` inserts every entry of each transform's map and a repeated key (Telo map-key identity) is the `duplicate_map_key` evaluation error worded `transformMapEntry: …`, pinned by a row. Equal variable names are `CEL_INVALID_ARGUMENT` from the macro-shape pass. Results keep receiver order.
- Macro catalog: new data file `cel/nodejs/src/signatures/macros.json`, one entry per (name, arity): `name`, `form` (`receiver` | `global` | `namespace`), `namespace?`, `arity`, `variables` (binding argument positions), `scoped` (argument positions evaluated with them), `receivers` (`list` | `map` | `optional`), `signatures` (display texts), `library` (`cel-spec` | `optional` | `bindings` | `two-variable-comprehensions`), `summary`; it lists every macro the engines expand (`has`, `map`, `filter`, `optMap`, `optFlatMap`, `cel.bind` included). Both engines derive their binding table from it (Rust via `include_str!`); `check:signatures` validates it. The binding table's `variableArgument` becomes a `variables` list, read by every binder-aware reader (free variables, `rootMemberReads`, `substituteRootMembers`, nullable-access rebinding, ide-support rename/definition/binding lookup). The environment answers `definitions().macros` filtered by its options. ide-support offers matching receiver macros after a member dot on a list/map (or optional), sorted after fields, `has` at root, `bind` under `cel.`; hover and signature help read the same listing. `telo cel functions` lists them with `category: "macro"` and `receiver` under a "macros" heading.
- A change to emitted JS text bumps `EMITTER_FORMAT_GENERATION` and repins its test.
- `mergePatch(map, map): map`, a new core catalog function (RFC 7396: recursive; a `null` member removes; a list replaces), both engines with conformance rows and catalog entry. Vocabulary is `+5 −0`, two annotations widened.

### Analyzer

- `x-telo-known-values` strict half: for each kind a slot names, read that kind's schema and every assignable kind's; refuse only when none declares the pointer (Node `kindPointerReach`, Rust `slot_schemas` in `annotation_declarations.rs`). The value half is unchanged. Check-conformance row `known-values-abstract-slot` on both analyzers.
- `outputTo` already reads the enclosing list item. Refinement in Node `fedMembers` (`reach-sites.ts`): a member counts as fed only where the enclosing object (declaration or list item) holds a value at the sibling key — `!ref`, inline declaration or expression counts; absent or `null` does not; a value under a choice is held where the choice holds it. Node only (Rust has no contract pass). Check-conformance row `output-to-list-item` on both analyzers covers the valid join and a pointer naming nothing in the item (`X_TELO_REF_INVALID_OUTPUT_TO`); the mismatch and fed-member refinement are Node analyzer unit tests.
- `x-telo-schema-projection` follows a `$ref` into a named shape (Node `schema-projection.ts` uses `followSchemaReferences` over the named-shape lookup; same in Rust `schema_projection.rs`).

### Proxy

- `Http.Proxy` is an exported named shape: `url` (`Telo.Url`, `http`/`https`, no user, password, query or non-root path), `username`, `password` (sensitive, requires `username`), `noProxy`, `tls`. `Client.proxy` is `anyOf [Proxy, null]`. `Proxy.tls` reuses the Client's TLS shape (moved to one shared shape) and governs only the connection to an `https` proxy; a literal `http` url with `tls` is refused by schema. `Client.tls` stays the origin's.
- `noProxy` is http-client's own matcher (never undici's env-reading agent): `host` (case-insensitive), `host:port`, `*.suffix` (any depth, not the apex), IPv4/IPv6 literal, CIDR; matched against the URL host as written, on every redirect hop. Basic proxy auth only.
- `ERR_HTTP_PROXY_FAILED` in `Http.Request` `throws:` with `data: { url (redacted), proxy (host:port), reason: unreachable|tls|refused, status (null unless refused), cause (portable network reason or null), resource (client name or null), setting }`; `setting` is `proxy.username` (407), `proxy.noProxy` (403), `proxy.tls` (tls), else `proxy.url`. On a forwarded `http` origin only 407 is the proxy's. Never parse messages (open CONNECT through undici `connect` if a status is needed). Retried for `unreachable`, `tls`, 429 and 5xx; any other refusal is terminal; the rule sits beside the network-failure retry classification.
- `OpenAI.Client` and `Anthropic.Client` add `proxy` and `tls` and forward both in `base:`. Their request-rejection mapping sends proxy 403/407 to `ERR_MODEL_REQUEST_REJECTED`, other proxy failures to `ERR_MODEL_UNREACHABLE`, message naming the proxy.

### media-type

- OpenDocument (ODT, ODS, ODP, ODG) via offset signatures (`PK\x03\x04` at 0, `mimetype` at 30, type text at 38, its length as LE u32 at 22).
- OOXML via a new part `{ "zipEntry": { "name" | "prefix" } }` in `media-types.json`: walk ZIP local headers from 0 (name length +26, extra +28, compressed size +18), stopping at a header past 4096 bytes, a data-descriptor entry (flag bit 3) or a non-header. DOCX = zip magic + name `[Content_Types].xml` + prefix `word/`; XLSX `xl/`; PPTX `ppt/`; all keep `container: application/zip`.
- Proof outside the window: a declared Office type stands (vouched by container); generic/absent declaration is `application/zip`. `mislabelled` is false when proven equals declared or either is the other's container; `mediaType` is then the more specific. blob's pattern needs no change.

### html

- `Html.Field` is the one definition: an exported named shape (`exports.resources`), recursion by its own `#`, referenced by `Html.Extraction` as `telo://Self/Field`. No copy, no equality test.
- Code export `{ specifier: "@telorun/html", format: js, path: ./nodejs/html-code.mjs, source: ./nodejs/src/html-code.ts }`; the private package `@telorun/html-build` is renamed `@telorun/html`. It exports `extractFields(fields, document)` (the Extraction controller calls it too), the `Field` type and a guard reading an extraction instance's evaluated `fields`. The `ERR_HTML_FIELD_*` failures gain `data.field` (dotted path).

### Queue

- Required of every store (no capability flag): `ClaimRequest.idPrefix?`, `hasWork({ idPrefix? })`, `ListRequest.idPrefix?`, `stats({ idPrefix?, limit? })`. With `limit` each state is counted exactly up to it; a count reaching it is reported as `limit` with `exact: false`; `oldestPendingAge` stays exact.
- Prefix match is code-point exact as `id >= prefix AND id < successor(prefix)` (increment last code point, skip surrogates, carry past U+10FFFF; all-max has no upper bound). `Postgres.Table` gains a column `collation` key and queue-postgres declares the message-id column `collation: C` (so `modules/postgres` is touched too).
- One new index `(queue_name, state, <id column>)` in both engines.
- `Queue.Worker.idPrefix` is a resource field (`minLength: 1`). `Queue.Drain` takes `idPrefix` as a call input, not a field, and returns only when no pending, scheduled or running entry has it. `Queue.List` input `idPrefix`: scoped listing pages in id order, cursor binds the prefix. `Queue.Stats` gains `inputType { idPrefix?, limit? >= 1 }`.

### Stored sites: how they are judged

- The definition is rendered as one `kind: Self.Site` document and prepared through the registry instance's own ctx. `pageTypes[i].handler`, `links.filter`, `credential`, `client` and `crawler` are filled by **stand-ins**, never `references`. Extraction is inline `{ kind: Html.Extraction, fields }`. `links.follow` / `match.when` are written `!cel <JSON string>`; any user string holding `${{` is written `!literal`. Document pointers equal definition pointers (unit-tested); `/site` is prefixed for `SaveSite`/`Preview` inputs, review `issues` keep the bare pointer; `UNRESOLVED_REFERENCE` at a key slot gets crawl's own message naming the existing keys; a finding at `/kind` or `/crawler` is `ERR_FATAL`.
- `pageTypes[].extract` is `use: dependency` with `outputTo: { slot: /handler, member: record, from: /fields }`; the crawler reads the evaluated `fields` and extracts through `@telorun/html`.
- New kernel seam (controller protocol Surface, not Vocabulary): `ctx.resolveContract(pointer)` (protocol `Ref.Contract`) returns `{ kind, role, inputType, outputType }` of the target at one of the resource's own reference sites, schemas self-contained (named shapes under `$defs`), plain JSON; `ctx.prepareDeclaration(text, { standIns })` where `standIns` maps a document pointer to `{ kind, inputType?, outputType? }`: the slot is judged against a target known only by kind and contract (kind acceptance, `outputTo`, required members, input fit), rules reading through it see `{ kind }`, nothing is created or dispatched, a malformed stand-in is `ERR_INVALID_VALUE`. Kernel, analyzer, SDK, `kernel/specs/controller-protocol.md` §7.9; the Rust kernel serves neither.
- Catalog: `{ version: 1, crawler, crawl: <module version>, definitionSchema: <digest>, handlers: { key: { inputType } }, linkFilters: { key: { inputType } }, credentials: [], clients: [], proposers: [] }`, digest sha256 of canonical JSON, computed at crawler `init()` without I/O, published by workers and `CrawlSite`. Stand-ins: handler and filter `{ kind: Telo.Operation, inputType }`, credential `{ kind: Http.Credential }`, client `{ kind: Http.Client }`, crawler `{ kind: Self.Crawler }`. Workers judge stored sites against stand-ins built from their own catalog, so both verdicts come from one path. Verdict: every live catalog digest plus the caller's own; with none live the latest by publish time; none ever `ERR_CRAWL_CATALOG_UNAVAILABLE`; the first refusing catalog's issues, message prefixed `(build <12 hex>, crawl <version>)`; an unreadable catalog is `ERR_CRAWL_CATALOG_UNAVAILABLE` telling to upgrade. Each registry keeps a verdict LRU (1024) keyed (definition digest, catalog digest).

### Crawler, sites, dispatch

- `trigger.inbound` slots on a Provider, each providing `noSuspend`: crawler `handlers.*`, `linkFilters.*`, `proposers.*`, `normalize`, `onDead.invoke`; site `pageTypes[].handler`, `links.filter`. Dependency slots: `frontier`, `state`, `sites`, `fetch.client`, `clients.*`, `credentials.*`, site `crawler`, `credential`, `client`, `extract`. Stored sites' targets are invoked by key through the crawler's own slots (`ensureKindRef` + `ctx.invoke`); a declared site's through closures its `Crawl.Site` controller exposes. A frontier delivery passes its own context; `CrawlSite`/`ProposeSite` dispatch through `ctx.rootContext({ cancellation })`.
- A declared `Crawl.Site` registers with its injected crawler in `init()` and returns the inverse; a second name is `ERR_CRAWL_SITE_NAME_DUPLICATE`. No `callsCoReferrers`.
- Declared `handlers`, `linkFilters`, `credentials`, `clients`, `proposers` default to `{}` so an absent map answers `VALUE_UNKNOWN`.
- There are no proposer or link-filter abstracts: `linkFilters.*`, `links.filter` and `proposers.*` are `Telo.Operation` slots declaring `inputType`/`outputType`. Filter: `links` (`Crawl.Link[]`) plus `links.inputs` in, `{ follow: [string] }` out (site slot pairs `inputs: /links/inputs`; crawler map uses `restInputs: data`). Proposer: `site` (`Crawl.SiteDefinition`), `instructions`, `handlers` (`Crawl.HandlerRecords`: key → `{ record }`, a JSON Schema or null), `samples` (`Crawl.PreviewSample[]`), `previous` (`{ site, issues }` or null) in; `{ site, issues: [Crawl.Issue] }` out. `Crawl.Issue` is `{ pointer, code, message }`, the one spelling everywhere.
- `run_` + 22 base-62 is the run id (the plan's `r_01` examples read so); site id `sit_…`; internal keys UUIDv7; frontier entry id `<site>/<run>/<digest>`; digests are unpadded base64url sha256 of the normalized text.
- Entry outcomes, closed: `handled` (an HTML page through the chain, handler or not), `unchanged`, `extractionFailed`, `identified`, `redirected`, `httpError`, `failed`, `disallowed`, `limited`, `skipped`, `sitemap`. A too-large body is `skipped`; a 304 file `unchanged`. `Crawl.RunCounts` gains `sitemaps` and `crawled` (computed by crawl: entries whose outcome is not `disallowed`, `limited`, `skipped` or `sitemap`).
- Failure groups cap at 50 subject groups; a page opening a 51st joins its code's subject-less group, which does not count. Each group and example carries `data`; `displayMessage` is `ctx.declaredDisplayMessage(code, data)` at read on the registry ctx (codes declared with `data` under `Crawl.SiteRegistry` `throws.codes`); a handler's own `displayMessage` is stored formatted, cut at 500.
- Every site-store lease, due instant, claim, probe and expiry uses the **database clock** (durations in, database instants out; a store without `currentInstant`/`currentInstantPlus` is refused at creation). KV values keep `ctx.now()`.
- Declared claims are written only by a `Crawl.Worker` pass and `CrawlSite` while draining, renewed under 15 s left, never released, only lapse.
- Prepared revisions: per-replica LRU of 256 handles keyed (site id, revision, own catalog digest), evicted handles `release()`d.

### State keys (`KvStore.Store`; counts and failures are NOT here)

- `crawl/<crawler>/host/<host>` `{ lanes, tail, fetchMs, demands: { <site>: { delayMs, concurrency, until } } }`, demand stamped as a lane is taken, expiring at lease + 60 s; `…/slot/<host>/<urlDigest>`; `…/robots/<origin>`; `…/robots/<origin>/unreachable/<route>` (`default`, `client:<key>`, `site:<site id>`); `crawl/<crawler>/<site>/page/<urlDigest>` (TTL: the larger of 30 days and twice `schedule.every`); `…/<site>/link/<digest>` of `[filter id (key:<k> | ref:<kind>/<name>), links.inputs, url, text, sorted rel, nofollow]` → `{ follow, renewedAt }`, rewritten past half TTL; a run's page and filter call budgets are not here: they live on the run in the site store.
- Counts and failures live in the site store: each entry settle upserts its latest delivery's contribution and counts/groups are aggregated from those rows, exact under redelivery.
- A run's budgets live on its `run` row in the site store: `takeFetch` and `takeFilterCall` each take one unit by one conditional write while the run's counter (`fetches_taken`, `filter_calls_taken`) is below the limit and the site still holds the run, and `takeFetch` records the latest attempt that took a URL as a `fetch` row. A take is never handed back, so a crash under-spends and none over-spends, and nothing expires: a run paused for any time keeps what it took. The takes are deleted with the run.

### Storage

- One table per store: `CrawlSqlite.Table` / `CrawlPostgres.Table` (author field `table`, every column internal); `SiteStore` keys `connection`, `schema`, `table`; no foreign keys. No `SiteTable`/`RunTable`/`FileTable`.
- Row kinds: `site`, `revision`, `run`, `failure`, `entry`, `fetch`, `file`, `catalog`, `preview`, `proposal`. Columns: `id` (PK), `row_kind`, `crawler`, `site_id`, `public_id`, `name`, `revision`, `digest`, `run_id`, `first_run_id`, `url_key`; site `enabled`, `declared_until`, `active_revision`, `latest_revision`, `due_at`, `claim_owner`, `claim_token`, `claim_until`, `run_seeded`, `run_unprepared_at`, `probe_until`; `fetches_taken`, `filter_calls_taken`; `state`, `outcome`, `reason`, `started_at`, `finished_at`, `expires_at`; `created_at`, `created_by_kind`, `created_by_id`, `updated_at`, `updated_by_kind`, `updated_by_id`; one integer column per count (an entry row holds its own contribution); `url`, `referrer`, `link_text`, `page_type`, `field`, `handler`, `status`, `cause_code`, `code`, `pages`, `media_type`, `size`, `file_name`, `last_modified`, `etag`, `first_seen_at`, `last_seen_at`, `changed_at`, `gone_at`; JSON only for `doc`, `data`, `message`, `result`, `failure`.
- Indexes (two or more columns, partial where a row kind needs it): unique `(crawler,name)` on `site`; unique `(row_kind,public_id)`; unique `(site_id,revision)` on `revision`; `(row_kind,crawler,due_at)`; `(site_id,row_kind,started_at,id)`; unique `(run_id,url_key)` on `entry` and on `fetch`; unique `(site_id,url_key)` on `file`; `(site_id,row_kind,first_seen_at,id)`; unique `(crawler,digest)` on `catalog`; `(row_kind,crawler,state,created_at)`; unique `(crawler,name)` on a `pending`/`running` `proposal`.
- Store contract (`@telorun/crawl` code specifier, recognised by its methods): `transaction(body, ctx)` offering `site`, `sites` (page by name), `countSites`, `insertSite`, conditional `updateSite`, `claimDeclared`, `claimDue`, `nextDue`, `probeRuns`, `deleteSite`; `revisions`, `insertRevision`; `insertRun`, `runs`, `run`, `lastCompletedRun`, `runTotals`, `runFailures` (cap and examples applied), `finishRun`, `pruneRuns` (also deletes files last seen only in a pruned run); `settleEntry` (upsert), `sweepEntries` (bounded); `upsertFile`, `files`, `countFiles`; `publishCatalog`, `liveCatalogs`, `latestCatalog`; `insertRequest`, `request`, `claimRequest`, `renewRequest`, `finishRequest`, `purgeRequests`. Every store call is guarded by `ERR_CRAWL_STORE_UNAVAILABLE` (HTTP 503).
- `crawl` declares `lifecycle: shared` and `exports.code`; crawl-sqlite and crawl-postgres import `Crawl` and `CrawlSql` with `reexport: true`.
- `Crawl.SiteRegistry` is `{ name, sites }`; `Crawl.RemoteCrawler` declares only those (no `state`).

### Worker, CrawlSite, duplicates

- Crawl never drives the queue store directly. `Crawl.Worker` is a templated service: `Self.Visit` (operation controller, one entry), `Self.Scheduler` (service controller: due claims, seeding, claim renewal, catalog publish, completion probe, request claims; holds `Queue.EnqueueMany`, `Queue.Stats` with `idPrefix`, `limit: 1`, `Queue.List`, `Queue.Cancel` as `use: call` entries) and a `Queue.Worker` over `self.crawler.frontier` invoking visit. `Crawl.CrawlSite` is a templated operation: `Queue.Drain` + `Self.SiteRun` (claims/resumes, renews claims and catalog as an effect for the drain, drains the run prefix, completes, disposes). A crossed `self.crawler.<field>` may come without defaults; guard expressions.
- `CRAWL_SITE_NAME_DUPLICATE`: resource rule on `Crawl.Site`, `coReferrers: /crawler`, `!coReferrers.exists(o, o.name == self.name)`. `CRAWL_NAME_DUPLICATE`: resource rule on the `Crawl.SiteRegistry` abstract (which declares `sites`), `coReferrers: /sites`; runtime twin at registry `init()` from a WeakMap keyed by store instance, then name.

### Per-occasion CEL and boot targets

- `x-telo-eval: runtime` means the same in every role: never evaluated at creation; the kind's controller evaluates it on each occasion through `ctx.expandValue` with the bindings its `x-telo-context` region declares. The kernel stops raising `ERR_RUNTIME_EVAL_WITHOUT_INVOKE` (removed from `docs/reference/diagnostics.md`). An `x-telo-context` binding with no `x-telo-context-eval` does not exist at a `compile` site: a Provider field that declares a region but is not marked `runtime` is `CEL_UNKNOWN_IDENTIFIER` at check, its message saying the field is evaluated when the resource is created and that the kind marks per-occasion fields `x-telo-eval: runtime`. The `ctx.prepareDeclaration` creation pipeline leaves runtime fields compiled in every role. A runtime mark covers exactly its own subtree, in every role and under every kind of compile path (a provider's `**`, a `base:` child, an explicit `x-telo-eval: compile` container): an expression at or beneath a runtime-marked place is runtime, any other place a compile path covers is compile — an expression written above a runtime field included, its result filling the field with plain data — and a creation-time place cannot read a per-occasion binding (`CEL_UNKNOWN_IDENTIFIER`). The kernel's creation-time expansion (`create()`, prepared declarations, boot entries) leaves each runtime place as a hole and evaluates everything else; `analyzer/eval-mode-conformance/` pins both halves. So a declared site's and a stored site's fields arrive evaluated, and the controllers expand only `links.follow`, `pageTypes[].match.when` and `onDead.inputs`, per occasion. Crawl marks `links.follow`, `pageTypes[].match.when` and `onDead.inputs` (not `onDead.invoke`) `x-telo-eval: runtime`; `modules/crawl` carries a `restrictions:` entry requiring a telo release without the refusal. Vocabulary: `x-telo-eval: runtime` widened to every role. Agreement rows with invented `Acme.*` kinds in both halves: a provider field marked `runtime` with a region binding accepts; the same field without the mark refuses (`CEL_UNKNOWN_IDENTIFIER` at check, refusal at creation); a service kind with a `runtime` field accepts; the existing `REF_SLOT_COMPUTED` rows stay green.
- The root Application's `targets:` inline invoke steps get their `invoke:` target extracted exactly as a `Telo.Sequence` step's is, in the one normalization pass `telo check` and the load share (today `normalize-inline-resources` skips system kinds before extracting step targets, so any inline step target is `INVALID_REFERENCE`). A bare inline declaration as a target item stays refused. Agreement rows: an Application whose `targets:` holds an inline invoke step of a templated kind with a `!ref` slot plus `inputs:` accepts and runs in both halves; a bare inline declaration item refuses in both. The plan's first "after" example stays as written.

### Per-site client and credential: the client sends

- An `Http.Client` instance owns the whole send through one published method, `send(request, options, invokeCtx)`, exported as the `@telorun/http-client` code specifier (`exports.code` on `Http.Client`) with the guard `isHttpClient` and `defaultClient(ctx)`; contract normative in `modules/http-client/docs/client-contract.md`. `request` is `Http.Request`'s `inputType`; `options` are `credential` (an invocable with `Http.Credential`'s contract; REPLACES the client's own, header order client defaults < credential < the request's own headers; dropped on a cross-origin redirect), `timeout`, `maxRedirects`, `retry`, `success`, `retryOn`, `retryAfter`, `throwOnHttpError`; each falls back to the client's setting, then the default. It answers `Http.Request`'s output and throws its codes. The engine (executeWithRetry, credential application, the single 401 re-ask with `forceRefresh: true` not counted against `retry`, redirects, timeout, proxy failure mapping) moves into `send`; `Http.Request` becomes the declarative operation over it. No module outside http-client reads a client's `transport()` or `credential()`; `forceRefresh: true` is set in exactly one place. `modules/alerting-http` `RemoteCall.send` moves onto `send` (removes its copy of the 401 re-ask; `Fixed`).
- `@telorun/robots` exports `fetchRules(client, { url, userAgent }, { credential, timeout, retry }, invokeCtx)` holding the RFC 9309 fetch rule once (2xx parsed; 4xx or more than five redirects = unavailable; 5xx or network/timeout/proxy failure = unreachable; other failures rethrown). `Robots.Fetch` keeps its schema and becomes a controller over it (client or `defaultClient(ctx)`); its CEL copy of the rule goes.
- Crawl picks a route per fetch (page, sitemap, robots.txt, preview): client = declared site's `client`, or stored site's `clients[<key>]`, else the crawler's `fetch.client`, else `defaultClient(ctx)`; credential = declared site's `credential` or stored `credentials[<key>]`, passed to `send` as `credential`, none passed when the site names none. Visit code reaches clients through the crawler instance (which resolves its slots) or the closures a declared `Crawl.Site` exposes. Pages and sitemaps pass `timeout`/`retry` from `crawler.fetch`, `maxRedirects: 0` (the crawl follows redirects as frontier entries), `throwOnHttpError: false`, `responseType: stream`, the `User-Agent` and `Accept` headers; robots rules stay shared per host, unreachable recorded per route (`default`, `client:<key>`, `site:<site id>`). The `Crawl.Visit` template no longer declares `Http.Request` / `Robots.Fetch`; `Crawl.Visitor` loses its `request` and `robots` slots. This OVERRULES the "Crawler, sites, dispatch" bullet: `credentials.*` and `Crawl.Site.credential` are `use: trigger.inbound` slots providing `noSuspend` (a credential body holding `Durable.Sleep` is `ZONE_REQUIREMENT_UNSATISFIED` at check and `ERR_ZONE_REQUIRED` at run, rows in crawl's `tests/`; a credential is never reported never-run); `fetch.client`, `clients.*`, `Crawl.Site.client` stay `use: dependency`. `credential` stays in the result digest, `client` stays out.
- Packages gain `modules/alerting-http`, `modules/robots`.

### Request validation, PATCH bodies, display messages (`http-server`, analyzer, `i18n`)

- `http-server` stops building its own validator (`validatorOver`, `textPartValidator`, the validation-issue mapping are removed; Fastify's validator compiler is a pass-through, route schemas still register as plain twins for OpenAPI and response serialization). Every declared part of a request is read and judged once by the runtime's one engine through `ctx.readPlainEncoded(value, declared, { validated: false, from })`; `from: "json" | "text"` is a new option (controller-protocol member, documented in the SDK interface doc, `kernel/specs/controller-protocol.md`, `sdk/nodejs/CLAUDE.md`, the Rust half where the protocol carries it): body is `json`; query, params, headers, cookies are `text`, reading each scalar string into the type its slot declares (integer, number, boolean, null by their JSON text; a single value at a list slot becomes a one-item list) — exactly the coercions Fastify applied before, nothing else. `readPlainEncoded` fills declared `default:`s into what it answers (kernel unit test). A refusal is 400 `ERR_INPUT_INVALID` with `data.issues: [{ pointer: "/<location>/…", keyword, params }]`. `modules/crud`'s `Patcher` compiles through `ctx.createSchemaValidator` instead of a private Ajv. Tests in http-server: a body slot with `format: css-selector` accepts a valid selector and answers 400 with the checker's reason for `div[`; a query `limit=5` reaches CEL as an int; `?a=x` at a list slot reaches CEL as `["x"]`. Verify: no `new Ajv` remains in http-server or crud. Packages gain `modules/crud`, `modules/i18n`.
- `x-telo-synthesized-schema` gains the operator `{ mergePatch: <S> }`: the schema of an RFC 7396 merge-patch document of S. Root is an object (a non-object root is `SYNTHESIZED_SCHEMA_INVALID` in the strict half). Object nodes: each `properties` member becomes its patch or `null`, `additionalProperties`/`patternProperties` likewise, `additionalProperties: false` stays closed, `required` dropped, `minProperties`/`maxProperties`/`dependencies`/`if`/`then`/`else`/`not` dropped, `propertyNames` kept. `anyOf`/`oneOf` become `anyOf` of each branch's patch, `allOf` becomes `allOf` of each part's patch. Arrays unchanged (whole replacement) plus `null`. Leaves (scalars, `enum`/`const`, any node with `x-telo-type`) kept plus `null`. `default:` removed at every depth. `$ref` to a local def or named shape is followed, each shape reached becoming one local `$defs` entry (recursive shapes such as `Html.Field` terminate). Node `synthesized-schema.ts`, the Rust twin, rows in `analyzer/synthesized-schema-conformance/` (nested optional and nullable members; a list kept whole; `oneOf` → `anyOf`; default stripping; a recursive named shape; a closed object staying closed); `docs/extend/synthesized-schemas.md`; the analyzer guide's bullet. Vocabulary: three annotations widened, the third being `x-telo-synthesized-schema` (Need: a PATCH body cannot be typed or decoded without it; cheaper options: `omit`/`pick`/`stringify` cannot make members optional and nullable; Future uses: crud's PATCH body, a data-model collection's `PATCH <basePath>/<key>` typed from `schemas.update`; Editor: the existing synthesized-schema reader feeds completion and hover). The core CEL `mergePatch` stays and merges typed values.
- `CrawlUi.SitePatch` is a `Telo.Type` whose root synthesizes `{ mergePatch: { schema: { $ref: "telo:CrawlUi/SiteFields" } } }`; the PATCH route's body is `application/merge-patch+json` of it (a patch naming `name` is refused by the shape) and its steps are GetSite → `merge(mergePatch(definition, patch), {'name': name})` → SaveSite (SaveSite's contract judges the merged definition whole). Tests: PATCH `{"schedule":{"every":"1h"}}` gives 200 and `3600s`; PATCH `{"name":"x"}` gives 400; PATCH `{"schedule":null}` removes the schedule; a stale `If-Match` is 412; `telo check` refuses a literal patch holding `schedule: { every: 5 }`.
- `crawl` answers each failure as a `displayMessage` TextRecord plus its `data` and never formatted text. `i18n` gains `I18n.RecordTranslator`, a `Telo.Callable` exported as `I18n.translateRecord(record, lang?, values?)` over `ctx.translations.translate` plus the SDK's `formatDisplayMessage`: `record` is `telo://manifest#/$defs/TextRecord`, `values` an object, it returns a string; `lang` defaults to the application's `lang:`; translation is RFC 4647 lookup through the layered set (built-ins, then each listed catalog in order, matched by text and context); a `computed: true` record (a handler's own message, already formatted) is formatted as written and never translated. crawl-ui calls it with `request.lang` and the failure's `data` (`shownRun`, `shownRequestFailure` take `lang`); the internal `CrawlUi.DisplayText` is removed. Tests: a failure shown in `pl` when the application lists a `pl` catalog and the request sends `Accept-Language: pl`, else English; `/sites/{name}/runs/{run}` shows no leftover placeholder braces. `i18n` docs, README, a benefits-ledger entry and a primer line.
- `Crawl.ListFiles` gains the input `gone?` (true: only files that went away; false: only files still answering; omitted: both); the route maps `goneAt.absent=true` to `gone: false`; the cursor binds `gone` as it binds `mediaTypes`; the file index ordering a site's files gains the gone/answering split (in both engine tables) so a page reads at most `limit` rows; a counter test over 10,000 answering and 3 gone files.
- Every `throws.codes` entry of every crawl kind whose failure can reach a caller carries a `displayMessage` at the kind that declares it (public operations plus `SiteRun`, `Previewer`, `SiteProposal`; a code with a `reason` names every reason in one sentence, the message profile has no select): `ERR_CRAWL_SITE_NOT_FOUND` ("There is no site named {$name}. Check the name in the site list." plus, in `CrawlSite`/`SiteRun`, "or it was deleted while it was crawled"), `ERR_CRAWL_SITE_DISABLED` ("Site {$name} is disabled. Enable it, then start the run again."), `ERR_CRAWL_SITE_NOT_ACTIVE` ("Site {$name} cannot run here ({$reason}). draft: activate one of its revisions. declaredElsewhere: another application declares it in its manifest; start the run from that application."), `ERR_CRAWL_RUN_NOT_FOUND` ("Site {$name} has no run {$run}. Pick one from its runs; runs past the crawler's runHistoryLimit are deleted."), `ERR_CRAWL_RUN_ABANDONED` (the registry's existing message), `ERR_CRAWL_CURSOR_INVALID` ("This page cursor does not belong to this list or its filters. Read the list again from its first page."), `ERR_CRAWL_STORE_UNAVAILABLE` ("The crawl's site store could not be read or written. Check that its database is reachable, then try again."), `ERR_CRAWL_STATE_UNAVAILABLE` on `Preview`, `ProposeSite`, `Previewer`, `SiteProposal` ("The crawl's state store could not be read or written. Check its database, then try again."). A crawl unit test reads `modules/crawl/telo.yaml` and fails on any `throws.codes` entry without a `displayMessage` outside `Visit`/`Visitor`; crawl-ui 404, 409 and 503 tests assert a non-empty problem `detail`.

### Queue store ABI, base URL join, site-store ownership

- Every queue store answers a method `abi()` with `"queue_store-1"` (`QUEUE_STORE_ABI` exported by `@telorun/queue`); `isQueueStore` / `isAddressableQueueStore` accept a value only when it has every method AND answers that ABI; every place that resolves a queue store (the queue operations, consumer delivery for `Queue.Worker`/`Queue.Drain`, crawl's `frontier`) goes through ONE reader exported from `@telorun/queue`, which refuses a method-complete store with no or a different ABI as `ERR_QUEUE_STORE_ABI_UNSUPPORTED` (data `{ abi: <answered or null>, supported: ["queue_store-1"] }`, message naming the resource, its kind, the ABI found and the "Id prefixes" and `stats` sections of `docs/store-contract.md`); no call site passes the bare guard to `resolveRef`. `queue-sql` answers it. `docs/store-contract.md` "Recognition" becomes methods plus `abi()`, a new section "How the contract changes" (an optional member a store may ignore keeps the ABI; a member a store must honour, a changed signature or a new required method moves the contract to `queue_store-2`), the code listed. Tests: method-complete object with no `abi` refused with `abi: null`; another ABI refused; `queue_store-1` passes; worker-loop fake store answers it; queue-sql asserts its store answers it.
- `Http.Client.send` joins a relative request `url` to the client's `baseUrl`: a `url` starting `http://` or `https://` (any case) is used as written; any other is joined with exactly one `/` between the base's trailing `/`s and the reference's leading `/`s; an empty reference gives the base unchanged; the query is appended after the join. Documented with a table in `docs/client-contract.md`, one sentence each in the `Http.Client.baseUrl` and `Http.Request.url` descriptions. alerting-http and prometheus keep passing their own `url` with trailing slashes trimmed plus their API path and never read `baseUrl`. Unit table: `http://h`+`/a`→`http://h/a`; `http://h/`+`/a`→`http://h/a`; `http://h/api`+`users`→`http://h/api/users`; `http://h/api/`+empty→`http://h/api/`; `HTTPS://o/y` as is; `http://h`+`httpbin/x`→`http://h/httpbin/x`; a manifest test where a client `baseUrl` ends in `/` and `Http.Request url: /echo` reaches `/echo`; an alerting-http test where a Manager with `url: /` over a client whose `baseUrl` ends in `/` posts to `/api/v2/alerts`.
- The site store's tables have ONE managing application: the crawler application alone targets `CrawlPostgres.stack`; the managing application imports crawl-postgres with the same `name` on the same database, uses `CrawlPostgres.sites` and targets no `stack` (it needs the crawler application booted once first; before that calls fail `ERR_CRAWL_STORE_UNAVAILABLE` with `reason: tableMissing`). The stack's schema names its own ledger after `name` (`ledger: !cel "variables.name"`) in crawl-postgres and crawl-sqlite, so the own-table recipe and two crawl imports on one connection boot; `name` gains `pattern: "^[a-z][a-z0-9_]*$"`; `Schema.ledger` in `postgres` and `sqlite` is marked `x-telo-eval: compile`; a changed index ships under a new name, never with changed `columns`/`unique`/`where` under an unchanged name (rolling deploys never rebuild each other's indexes). crawl-sql recognises the engine's missing-table error through a `@telorun/sql` classifier next to `isUniqueViolation`; `ERR_CRAWL_STORE_UNAVAILABLE` gains `data.reason` (`unreachable` | `tableMissing`) and its displayMessage names both. Upgrading from crawl-postgres 0.4.0 moves the stack's history to the `<name>` ledger. crawl-sqlite docs say two applications cannot share a SQLite store. Tests in `modules/crawl-postgres/tests/integration/`: `remote-crawler.yaml` drops the managing application's stack target; new `own-table.yaml` (application's own `Postgres.Schema` without a ledger plus the stack boots; SaveSite/ActivateSite/CrawlSite over a served page; `acme_sites` holds the site, `crawl_sites` none); new `two-crawls.yaml` (imports `alpha` and `beta` on one connection, both stacks, a site saved through each, each table holds only its own); a `GetSite` before any stack ran answers `tableMissing`. The plan's SiteManager example drops the `stack` target.

### Additional operations and shapes (`crawl`)

- New `Crawl.GetCatalog` (keys every live catalog holds, handlers with `record`; `ERR_CRAWL_CATALOG_UNAVAILABLE` if none ever), `Crawl.GetRun { name, run }`, `Crawl.ListPreviews { name, cursor?, limit? }` (rows without `result`), `Crawl.ListProposals { name?, cursor?, limit? }`; `ListSites` takes `names?` (≤100), `ListRevisions` `revisions?` (≤100, so a chosen revision is labelled as a run is); `DeleteSite` takes `expectedRevision?`.
- Exported named shapes: `SiteDefinition`, `Seeds`, `Scope`, `Politeness`, `Schedule`, `Review`, `PageTypeMatch`, `PageTypeDefinition`, `ExtractionDefinition`, `LinkRulesDefinition` (the type of `SiteDefinition.links`; `Crawl.Site.links` is not typed from it), `LinkFilterInputs`, `Issue`, `HandlerRecords`, `Link`, `PreviewSample`, `File`, `SiteSummary`, `Run`, `Failure`, `Revision`, `PreviewInput`, `PreviewResult`, `ProposalSite` (the type of `ProposalInput.site`), `ProposalInput`, `RequestFailure`, `PreviewRequest`, `ProposalRequest`. `crawl-ui` references them by canonical id and declares no copy.

### `ui`: `Ui.RepeaterField`

- One generic field kind entering a list or map of records: `model`, `fields`, `groups` with `Ui.ObjectField`'s grammar and rules. List rows are added, removed, moved; map rows also enter a key (checked against the key pattern; empty or repeated refused). Each row is sent whole; members no nested field enters are kept as read. `ui-react` draws it (wire field-spec branch `repeater`, popover-capable); 400 issues land at `/body/<property>/<index|key>/<rest>`. `ui` conformance rows, `docs/field-kinds.md`, benefits-ledger entry, fragments for `ui` and `ui-react`. `ui` names no crawl concept.

### `crawl-ui`

- Imports `crawl`, `ui`, `http-server`, `data-model`, `html`. One `CrawlUi.Admin` composite (`api`, `basePath`), the `alert-rules-ui` pattern, selection held in an addressed `Ui.Form` (`state: { key: crawlSelection, address: true }` over `{ site, revision?, run?, proposal? }`), no routed pages. Contents: sites `Ui.Listing` over `<basePath>/sites` (key `name`, `reloadEvery: 30s`; name, enabled, declared, review, revisions, current run start, last run outcome and finish, `crawled`, `linksFollowed`, `filterCalls`, `filterCacheHits`, failure pages; row actions Start run, Enable, Disable, delete); a New-site mutation form posting `SiteDefinition` to `POST /sites` (`afterSubmit: again`); the selection form; addressed `tabs`: Overview (query `GET /sites/{site}` every 5 s: enabled, review, issues, current and last run counts and failures with nested examples, Activate latest), Edit (record form, hidden for declared), Revisions (listing with Activate; definition via `?revision=`), Runs (listing; failures via `GET /sites/{site}/runs/{run}`), Files (listing with a `Ui.Filters` bar, gone included), Preview (form to `POST /sites/{site}/previews`, latest result every 5 s), Propose (form to `POST /proposals`, proposals listing every 5 s, chosen proposal's verification).
- Edit form: `pageTypes` a repeater over `Crawl.PageTypeDefinition` (`name`; `match` object field; `handler` choice over `/handlers`; `extract` object holding a `fields` repeater over `Html.Field` with `selector`, `type`, `attr` (for `attr`/`url`), `many`, `nullable`, nesting one more repeater; deeper kept as read); `links.inputs` a `ParsedTextField` (JSON) over `Crawl.LinkFilterInputs` using `/json/parse` and `/json/format`.
- Shapes `CrawlUi.SiteFields` (definition without `name`), `RunRow`, `RevisionRow`, `FileRow` (= `Crawl.File` + `site`, `topLevelType`, `x-telo-synthesized-schema`).
- File type filter: `mediaType in` (exact) and `topLevelType in` (fixed enum of top-level types); the route turns `topLevelType` alone into `t/*` ranges for `ListFiles.mediaTypes`, `mediaType` alone into exact types, both into the exact types whose top level is in the set. No new data-model operator.
- Routes (paging `{ rows, total, next }`, limit 1–100 default 25; deep paged members are renamed `rows`): `GET /sites?limit&cursor&name.in`; `GET /sites/{name}[?revision]` (`ETag` `"<latestRevision>"`); `POST /sites` (201, ETag, body as GET); `PATCH /sites/{name}` (`If-Match` optional: GetSite at that revision else latest, `mergePatch(definition, body)` keeping `name`, SaveSite with `expectedRevision`; 200, ETag, body as GET); `DELETE /sites/{name}` (`If-Match` → `expectedRevision`; 204); `POST /sites/{name}/activate` `{ revision }`, `/enable`, `/disable` (204); `POST /sites/{name}/runs` (201 `{ run }`); `GET /sites/{name}/runs/{run}`; `GET /runs|/revisions|/files?site=…` (each 400 `ERR_INPUT_INVALID` without `site`; `/runs` also `run.in`, `/revisions` `revision.in`; `/files` also `mediaType.in`, `topLevelType.in`, `goneAt.absent`); `POST /previews` and `POST /sites/{name}/previews` (`revision?`; 202 `{ preview }`); `GET /previews/{preview}`; `GET /sites/{name}/previews/latest` (404 `ERR_CRAWL_PREVIEW_NOT_FOUND`); `POST /proposals` (202); `GET /proposals?site&limit&cursor` (site optional); `GET /proposals/{proposal}`; `GET /handlers|/link-filters|/credentials|/clients|/proposers` (`key.in`, via `GetCatalog`); `POST /json/parse` `{ text }` → `{ value }` (400 at `/body/text`), `POST /json/format` `{ value }` → `{ text }`.
- Errors `application/problem+json`, `detail` = display message: 400 `ERR_CRAWL_SITE_INVALID` (issues mapped to `{ pointer: "/body" + rest after "/site", keyword: invalid, params: { code, message } }`), `ERR_CRAWL_CURSOR_INVALID`, `ERR_INPUT_INVALID`; 403 read-only or policy; 404 not-found codes; 409 revision conflict with no `if-match` header, proposal in progress, disabled, not active; 412 revision conflict with `if-match`; 503 catalog, state or store unavailable. Actor: principal subject, else `{ kind: system, id: ui }`.

### `crawl-ai`

- Templated, `extends: Telo.Operation`, imports `crawl` (shapes only) and `ai`. Each `invoke:` is an internal `Telo.Sequence` (the `searxng` precedent): one step calls an inline `Ai.StructuredOutput` over `self.model` (proposer default repairs; filter `repairs: 0`) with `retry` built from the kind's `retry` (`telo://manifest#/$defs/RetryPolicy`), adding the terminal codes to `nonRetryable`, `retryAfter` from `error.data.retryAfterSeconds`; a `catch` with a `switch` rethrows each code under the same code with the kind's own `displayMessage`, declared in `throws.codes`. Terminal: `ERR_MODEL_ACCESS_DENIED` (API key), `ERR_MODEL_QUOTA_EXCEEDED` (quota), `ERR_MODEL_CONTEXT_TOO_LONG` (filter: lower `maxLinksPerPage`; proposer: lower `samples`/`maxMarkupLength`), `ERR_MODEL_CONTENT_REFUSED`, `ERR_MODEL_REQUEST_REJECTED`, `ERR_MODEL_CONTENT_UNSUPPORTED`, `ERR_AI_STRUCTURED_OUTPUT_REFUSED`. Retried: rate limited, unavailable, timeout, unreachable, response invalid, `ERR_AI_STRUCTURED_OUTPUT_INVALID` (raise `maxTokens`).
- Answer schema: a static named shape using only `type` (leaves may be `[T,"null"]`), `properties`, `required` (every member), `additionalProperties: false`, `items`, `enum` (non-null leaves), `description`; no nullable objects, maps, `$ref`, `if`, `anyOf`, bounds, `pattern`. `handler` is `[string,"null"]`. LinkFilter answers `{ follow: [integer] }` indices; out-of-range dropped. Conversion uses `transformMapEntry` and `compact`, after checking rows with `existsOne`/`filter`; dropped rows go to `issues` as `CRAWL_AI_FIELD_NAME_DUPLICATE`, `CRAWL_AI_FIELD_PARENT_UNKNOWN`, `CRAWL_AI_FIELD_PAGE_TYPE_UNKNOWN`; nested `fields` written only when non-empty.

### Releases, versions, examples

- Delete `.changes/pending/added-crawl-crawler-is-an-operation-instead.yaml`; the one `crawl` `Added` fragment states the break from the released crawl (where `Crawl.Crawler` was a task) and what to write instead: `name:`, `sites: !ref <Alias>.sites`, a `Crawl.Site`, an invoke of `Crawl.CrawlSite`.
- Fragment units also include `templating` and `packages/ide-support` (where their content changes), `modules/postgres`, `modules/ui`, `modules/ui-react`.
- The plan's examples read with the next minor of each changed module and the current versions of unchanged ones; write answers are the stored site plus `ETag`; per-site list URLs are the `?site=` collections; `?revision=1` replaces `/revisions/1`.

## Housekeeping

- **Agreement and module tests.** `tests/check-run-agreement.yaml` and the modules' `tests/` gain rows for `CRAWL_SITE_NAME_DUPLICATE`, `UNRESOLVED_REFERENCE` on `handler` / `credential` / `links.filter`, `links.inputs` against the filter's contract, the extraction fit, a `handler` alone requiring `record`, `VALUE_UNKNOWN` / `SCHEMA_VIOLATION` on a literal `site` input, and a filter requiring `page`, in both halves; and a unit test pins the result digest's key list.
- **Two applications.** Agreement rows for `CRAWL_NAME_DUPLICATE` and `REFERENCE_KIND_MISMATCH` on `Preview`, `ProposeSite`, `CrawlSite` and `Worker`; a test that a verdict against a catalog equals the verdict against the declaration it came from; tests for each `crawl-ui` route, 409 and 412 included.
- **Analyzer.** The `x-telo-known-values` widening and its check-conformance vector, on both analyzers; the check-conformance vector for `outputTo` in a list item; the fed-member refinement in the Node and Rust readers; the analyzer guide.
- **CEL.** The comprehension library in the Node and Rust engines, its cel-spec conformance rows answered on both; the macro catalog, held equal across them, and its completion, hover and signature in the language server.
- **Type detection.** `media-type` proves the Office Open XML and OpenDocument types from the first 4 KiB of the content; today a DOCX sent with a generic type reads as `application/zip`.
- **Queue contract.** `idPrefix` on claim, stats and listing, and `limit` on stats, join the store contract and its contract suite; the queue / state / id index in `queue-sqlite` and `queue-postgres`.
- **Proxy.** `Http.Proxy` and `Client.proxy` in `http-client` with a docs page; `OpenAI.Client` and `Anthropic.Client` forward it.
- **Docs.** `crawl`'s docs are rewritten for the split, with site, proxy, storage, filter, scheduling (disable, delete, rolling deploy), recrawl, failure-table, files and preview pages; `crawl-sql`, `crawl-sqlite`, `crawl-postgres`, `crawl-ai` and `crawl-ui` each get `docs/` and a README; `queue` documents `idPrefix` and `limit`; hub descriptions and categories follow the manifest-description rule; `docs/guides/crawling-websites.md` is the guide, listed in `pages/sidebars.ts`.
- **Migration.** In-repo manifests and tests move as the migrated example shows; mechanical rewrites go in the library's `migrations:`.
- **Grammar floors.** `telo release floor` for every module and app writing the new kinds, keys or macros.
- **Releases.** One `Added` fragment per unit (`modules/media-type`, `modules/http-client`, `modules/openai`, `modules/anthropic`, `modules/crawl`, `modules/crawl-sql`, `modules/crawl-sqlite`, `modules/crawl-postgres`, `modules/crawl-ai`, `modules/crawl-ui`, `modules/html`, `modules/queue`, `modules/queue-sql`, `modules/queue-sqlite`, `modules/queue-postgres`, `analyzer`, `cel`), the `crawl` one stating the break and what to write instead.
- **Licensing.** `crawl-sql`, `crawl-ai` and `crawl-ui` carry `license: MIT` and their own `LICENSE`, depending on no Sustainable Use package.
- **Benefits ledger.** Entries in `docs/guides/what-you-get.md`, each one bold name: crawl sites managed at run time and type-checked when saved; site setup by a model verified against sample pages; run history with failures an admin can act on; a list turned into a map in CEL (`transformMapEntry`); merge-patch bodies typed from the model; site management screens from an application separate from the crawler; an inventory of every file a site links to; an outbound HTTP proxy per client and per crawled site; link filtering that judges each link once; forms entering lists and maps of records (`Ui.RepeaterField`); failure messages in the viewer's language (`I18n.translateRecord`); stored declarations checked against a contract (`resolveContract`).
- **Authoring agent.** The primer explains sites (declared and saved), the filter chain, the two applications, the proposer and the admin screens, the two-variable CEL macros and `mergePatch`, `x-telo-eval: runtime` in every role, request reading by the runtime's validator, `I18n.translateRecord`, `Ui.RepeaterField`, proxies and Office type detection; `guide_build_ui` names `Ui.RepeaterField` and `guide_design_library` names exported shapes and `exports.code`.

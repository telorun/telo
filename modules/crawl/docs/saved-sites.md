# Saved sites

A site is one kind with two spellings. Declared in a manifest it is a `Crawl.Site`, its handlers and extractions written as resources. Saved at run time it is a `Crawl.SiteDefinition` — data an operator writes through a screen, an API or a script — saved in the crawler's site store as an immutable revision and run once a revision is activated.

```yaml
- name: save
  invoke: { kind: Crawl.SaveSite, crawler: !ref crawler }
  inputs:
    actor: { kind: user, id: ada }
    site:
      name: blog
      seeds: { urls: ["https://blog.acme.example/"] }
      scope: { include: ["^https://blog\\.acme\\.example/"] }
      schedule: { every: 1h }
      links: { selector: "main a[href]", follow: "!('sort' in link.query)" }
      pageTypes:
        - name: article
          match: { urls: ["/20[0-9][0-9]/"], when: "page.depth > 0" }
          extract: { kind: Html.Extraction, fields: { title: { selector: h1, type: text } } }
          handler: article
- name: activate
  invoke: { kind: Crawl.ActivateSite, crawler: !ref crawler }
  inputs: { actor: { kind: user, id: ada }, name: blog, revision: !cel "steps.save.result.revision" }
```

## Two spellings of one site

A definition holds the keys of a `Crawl.Site` but `crawler`, spelled so that it holds no secret and names no resource:

| | Declared `Crawl.Site` | Saved `Crawl.SiteDefinition` |
| --- | --- | --- |
| a page type's handler | `handler: !ref saveArticle` | `handler: article`, a key of the crawler's `handlers` |
| the link filter | `links.filter: !ref noiseFilter` | `links.filter: noise`, a key of the crawler's `linkFilters` |
| the credential | `credential: { kind: Http.ApiKeyHeader, … }` | `credential: partner`, a key of the crawler's `credentials` |
| the client | `client: !ref euClient` | `client: residential`, a key of the crawler's `clients` |
| the renderer | `render.renderer: !ref renderPage` | `render.renderer: browser`, a key of the crawler's `renderers` |
| an extraction | `extract`, any `Codec.Extraction` | `extract` with `kind: Html.Extraction`, `Json.Extraction` or `Xml.Extraction` and that kind's settings |
| `links.follow`, `match.when`, a page type's `links` | `!cel "page.depth > 0"` | the CEL source as a string, `"page.depth > 0"` |

The shapes a definition is made of are exported for applications to type their own inputs with: `Crawl.Seeds`, `Scope`, `Politeness`, `Schedule`, `Review`, `PageTypeMatch`, `PageTypeDefinition`, `HtmlExtractionDefinition`, `JsonExtractionDefinition`, `XmlExtractionDefinition` (the three forms of `extract`, told apart by `kind`), `LinkRulesDefinition` (the type of `links`), `LinkFilterInputs`; findings are `Crawl.Issue` (`{ pointer, code, message }`).

A site reading an API, saved as data:

```yaml
site:
  name: records
  seeds: { urls: ["https://records.acme.example/api/menu/1/articles"] }
  pageTypes:
    - name: list
      match: { urls: ["/api/menu/[0-9]+/articles"] }
      extract:
        kind: Json.Extraction
        fields: { articles: { pointer: /articles, many: true, fields: { id: { pointer: /id, type: text } } } }
      links: "record.articles.map(a, '/api/articles/' + a.id)"
    - name: article
      match: { urls: ["/api/articles/[0-9]+$"] }
      extract: { kind: Json.Extraction, fields: { title: { pointer: /title, type: text } } }
      handler: article
```

A saved site reads records from these three formats; for another its handler gets the whole body. `kind` is required when a site is saved. A definition stored before it was, holding `extract: { fields }`, is read as `Html.Extraction` and keeps its page records.

`credential`, `client`, `links.filter`, `links.inputs` and `links.maxFilterCalls` are checked wherever a site is judged (a `credential` through a client naming no origin is an issue `CRAWL_CREDENTIAL_ORIGINS_MISSING` at `/credential`; the running client answers, and a catalog or client of an older build that cannot say leaves it unjudged), and a run applies them as a declared site's: see [Routes and proxies](routes.md) and [The link filter](link-filter.md).

## How a saved site is judged

`telo check` judges a literal `site` input by its shape: a key a definition does not hold is `CONTRACT_INPUTS_MISMATCH`, and where the crawler is declared in the same manifest a key it lacks is `VALUE_UNKNOWN` (`"post" is not one of product, article.`). A site handed to a `Crawl.RemoteCrawler` is checked for its shape only.

At the call, `Crawl.SaveSite` judges the definition as `telo check` judges the same site declared: it is rendered as a `Crawl.Site` declaration and prepared through the crawler, each key filled by what the key names — a handler or filter by its input contract, a credential or client by its kind, a renderer as an operation. So a condition reading `page.titel`, or `links` reading `record.articels`, is `CEL_UNKNOWN_FIELD`, an XPath using an undeclared prefix `XPATH_PREFIX_UNDECLARED` at its field, an extraction its handler's `record` cannot take `CONTRACT_INPUTS_MISMATCH`, a handler requiring `record` on a page type that extracts none `CONTRACT_SLOT_INPUTS_UNSATISFIABLE`, no seed URL, request or sitemap `CRAWL_SEEDS_EMPTY`, and a key the crawler lacks `UNRESOLVED_REFERENCE` naming the keys it holds. A handler that declares no `record` is given none when the page type's `links` reads it, and is refused on a page type without `links` (`CONTRACT_SLOT_INPUTS_UNDECLARED`). The call fails with `ERR_CRAWL_SITE_INVALID` and stores nothing; `data.issues` lists each finding with its pointer into the input:

```yaml
code: ERR_CRAWL_SITE_INVALID
data:
  name: blog
  issues:
    - { pointer: /site/links/follow, code: CEL_UNKNOWN_FIELD, message: "(build 3f9a1c2b7d40, crawl 0.3.0) 'page.titel' is not defined…" }
```

A definition holding more than 256 KiB, 30,000 values (each list item and each member counted), 5,000 expressions or 1,000 inline declarations is the one issue `PREPARED_LIMIT_EXCEEDED` at `/site`, its message naming the limit.

The verdict is the one every running build of the crawler would give — see [Two applications](two-applications.md) for catalogs and which builds judge.

A saved condition cannot keep the crawler busy. Over one page, `match.when`, a page type's `links` and `links.follow` together may cost 1,000,000 units and 1,000 more per link the page holds; a unit is one read, call or element, so an ordinary condition over one link costs a few. Past that the condition is stopped with `ERR_EVALUATION_LIMIT_EXCEEDED` and the page fails as it does when a condition fails to evaluate: retried under the crawler's `retry`, then dead-lettered; one stopped in `links` is `ERR_CRAWL_LINKS_FAILED`, dead-lettered at once. A preview fails with that code, and answers one of `links` as the page's `error`. A condition of a site declared in a manifest has no such limit.

## Request bodies

A [request with a body](crawler.md#requests-with-a-body) is written as JSON like the rest: `seeds: { requests: [{ url, body, contentType? }] }`, and `links` items with `body`. **A saved site sends none unless its crawler sets `savedRequestBodies: true`**: a saved site can name a stored credential, so a body would let whoever edits sites write to that API.

- While it is off, a body written in `seeds.requests` or in a preview is `CRAWL_REQUEST_BODY_NOT_ALLOWED` at its pointer (`/site/seeds/requests/0/body`). The crawler publishes the setting in its catalog, so a `Crawl.RemoteCrawler` refuses the same.
- While it is on, **a saved site's `links` send a body only to the addresses its own `seeds.requests` name**, compared without the query. Any other address is `ERR_CRAWL_LINKS_FAILED` and is never requested, in a run, a preview or a proposal's verification. A proposal cannot change `seeds`, so the caller decides where a model may post. A site declared in a manifest has no such limit.
- **What remains**: a proposer, or whoever edits a site, can still write a GraphQL mutation to an address that is seeded. Give such a site a read-only credential.
- Upgrade every worker of the crawler before saving such a site.

## Revisions

- **Saving creates or replaces conditionally.** Without `expectedRevision`, `SaveSite` only creates: a name that exists is `ERR_CRAWL_REVISION_CONFLICT` with `data: { name, expected: null, latest }`. With it, the save lands only while the site's latest revision is still that one (0 for a site with none), else the same code with `expected` set; a name that does not exist is `ERR_CRAWL_SITE_NOT_FOUND`. A definition equal to the latest revision's answers `changed: false` and writes nothing. The answer is `{ site, revision, changed }`.
- **A revision is a draft until activated.** `Crawl.ActivateSite` (`{ actor, name, revision }` → `{ site, revision, changed }`) makes any saved revision the one runs use — the newest, or an older one to roll back — and makes an enabled site due at once. A revision the site does not have is `ERR_CRAWL_REVISION_NOT_FOUND`.
- **A run is pinned to the revision active when it started.** Saving a new revision mid-run leaves the run on its own; activating another revision stops it, recorded `abandoned` with `ERR_CRAWL_RUN_ABANDONED` (`reason: replaced`), and the next run uses the new one. `Crawl.Page.site.revision` tells a handler which revision a page was crawled under.
- **A site with no active revision does not run**: `StartRun` and `CrawlSite` fail with `ERR_CRAWL_SITE_NOT_ACTIVE` (`reason: draft`).
- `Crawl.DeleteSite` (`{ name, expectedRevision? }` → `{ site }`) deletes the site with its revisions, run history and files in one step; its pending pages settle `skipped`. With `expectedRevision`, only an unchanged site.

Durations and URLs are stored in their plain encoding (`1h` reads back as `3600s`), and an extraction field's defaults are filled when the site is saved.

## Reading sites

- **`Crawl.GetSite`** (`{ name, revision? }`) answers `site` (the id, `sit_…`), `name`, `enabled`, `declared`, `activeRevision`, `latestRevision`, `revision`, `definition` and `unreadableDefinition` — the asked revision's, else the latest saved; all three null for a site never saved, such as one only declared in a manifest, whose configuration is its manifest — `currentRun` (the run in progress with its counts and failures so far), `lastRun` (the newest finished run), `review` and `issues`.

  A stored revision that cannot be read as `Crawl.SiteDefinition` — saved by another version or application, say with an `extract` of a kind this crawler does not know, or with a member it lacks — answers `definition: null` and `unreadableDefinition`: each top-level member that fits typed as in `definition`, every other one and unknown key exactly as stored. `revision` tells it from a site with none saved. `issues` says why: the judge's own finding where the revision is active or running (`UNDEFINED_KIND` at `/pageTypes/0/extract/kind`), else `SCHEMA_VIOLATION` at each mismatch. Saving what was read is refused until the unfitting member is replaced.
- **`Crawl.ListSites`** (`{ names?, cursor?, limit? }` → `{ sites, total, next? }`) pages the sites by name, each a `Crawl.SiteSummary`: the same without `revision`, `definition` and `issues`, its current run as `{ run, revision, startedAt }` and its last run's failures without examples.
- **`Crawl.ListRevisions`** (`{ name, revisions?, cursor?, limit? }` → `{ revisions, total, next? }`) pages the revisions newest first, each `{ revision, savedAt, savedBy }`; `revisions` (at most 100 numbers) answers only those the site has, `total` counting them.

A cursor binds the listing that answered it; any other is `ERR_CRAWL_CURSOR_INVALID`.

**Review** lists why a site needs an admin, derived on every read:

| Reason | When |
| --- | --- |
| `draft` | A revision newer than the active one waits, or a saved site has none active. |
| `invalid` | A running build of the crawler cannot prepare the active revision or the one the run in progress is pinned to; `issues` names each finding at its pointer into the definition (`/pageTypes/0/handler`). |
| `extractionFailing` | More than `review.maxExtractionFailureRatio` of the last completed run's worked pages failed extraction. |

## Declared and saved sites together

A site's identity is its `name`, never `metadata.name`, so one name is one site whether declared or saved. A replica declaring a name claims its row — a lease of 30 s on the store's clock, renewed by each worker pass and by `CrawlSite` while it drains — and a row is `declared` while that claim is live. Claiming a row with saved revisions clears its active revision: a run in progress finishes on its pinned revision, and the next runs the declaration.

| On a `declared` row | The application declaring the name | Another application |
| --- | --- | --- |
| `SaveSite` | `ERR_CRAWL_SITE_READ_ONLY` | saves a revision |
| `ActivateSite`, `DeleteSite` | `ERR_CRAWL_SITE_READ_ONLY` | `ERR_CRAWL_SITE_READ_ONLY` |
| `StartRun`, `CrawlSite` | run it | `ERR_CRAWL_SITE_NOT_ACTIVE` (`declaredElsewhere`) |

`SetSiteEnabled` works on every row from any application. Once the declaring application stops, its claim lapses within 30 s and every operation works: a row with revisions lists as `draft` and runs only after `ActivateSite`, which abandons a run still pinned to the declaration (`replaced`).

## Rolling deploys

A replica runs a saved revision only after preparing it against its own build's catalog; it keeps the last 256 prepared revisions. A replica that cannot prepare an entry's configuration — a revision naming a handler its build lacks, or a declaration it does not hold — sets the entry aside for 30 s without counting an attempt and stamps the run; a replica that can prepare it clears the stamp, and a run left unprepared for 10 minutes is abandoned (`unprepared`); a `Crawl.CrawlSite` of such a run abandons it at once and fails with `ERR_CRAWL_RUN_ABANDONED` (`reason: unprepared`), the run's history showing it abandoned with that failure. Saves are judged against every live build, so this is a backstop for a deploy that removes a key a saved site already names.

## Codes

Every code an operation raises declares a display message on that operation's kind — what happened and what to change — so a screen or an HTTP problem `detail` shows it in the reader's language through the application's `translations:`.

| Code | Raised by | When |
| --- | --- | --- |
| `ERR_CRAWL_SITE_INVALID` | `SaveSite` | The definition does not prepare; `data.issues`. |
| `ERR_CRAWL_REVISION_CONFLICT` | `SaveSite`, `DeleteSite` | The latest revision is not the expected one; `data: { name, expected, latest }`. |
| `ERR_CRAWL_SITE_NOT_FOUND` | every site operation | No site of that name. |
| `ERR_CRAWL_REVISION_NOT_FOUND` | `ActivateSite`, `GetSite` | No such revision; `data: { name, revision }`. |
| `ERR_CRAWL_SITE_READ_ONLY` | `SaveSite`, `ActivateSite`, `DeleteSite` | The site is declared, as in the table above. |
| `ERR_CRAWL_SITE_NOT_ACTIVE` | `StartRun`, `CrawlSite` | `reason: draft` or `declaredElsewhere`. |
| `ERR_CRAWL_CATALOG_UNAVAILABLE` | `SaveSite`, `GetCatalog`, `GetSite`, `ListSites` | No catalog to judge against; see [Two applications](two-applications.md). |
| `ERR_CRAWL_CURSOR_INVALID` | `ListSites`, `ListRevisions`, `ListRuns`, `ListFiles`, `ListPreviews`, `ListProposals` | A cursor that listing did not answer. |
| `ERR_CRAWL_STORE_UNAVAILABLE` | every site operation | The site store failed (`reason: unreachable`), or its table does not exist yet because the application running the store's `stack` has not booted (`reason: tableMissing`). |

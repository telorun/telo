# Previewing a site

`Crawl.Preview` tries a site definition on real pages and writes nothing: no revision, no run, no page record, no filter decision. It is how an operator checks a selector, a JSON Pointer or a page type's `links` before saving, and how a proposal samples a site and verifies a candidate.

```yaml
- name: preview
  invoke: { kind: Crawl.Preview, crawler: !ref crawler }
  inputs:
    samples: 3
    maxExcerptLength: 4000
    site:
      name: blog
      seeds: { urls: ["https://blog.acme.example/"] }
      client: residential
      pageTypes:
        - name: article
          match: { urls: ["/20[0-9][0-9]/"] }
          extract: { kind: Html.Extraction, fields: { title: { selector: h1, type: text } } }
          handler: article
- name: previewOne
  invoke: { kind: Crawl.Preview, crawler: !ref crawler }
  inputs:
    urls: ["https://blog.acme.example/2026/launch"]
    site: { name: blog, seeds: { urls: ["https://blog.acme.example/"] } }
```

`crawler` takes a `Crawl.Crawler`: a preview fetches through this process's crawler, so a `Crawl.RemoteCrawler` there is `REFERENCE_KIND_MISMATCH`. An application that does not crawl queues one with `Crawl.StartPreview` (below).

## What it takes

| Input | | |
| --- | --- | --- |
| `site` | required | A `Crawl.SiteDefinition`, as `Crawl.SaveSite` takes it. |
| `urls` | | Pages fetched first, in or out of the definition's scope, at most 20. With neither `urls` nor `requests`, the definition's seed pages and requests. |
| `requests` | | [Requests with a body](crawler.md#requests-with-a-body) fetched first, after `urls`, at most 20: `{ url, body, contentType? }`. On a crawler without `savedRequestBodies` each is a finding, `CRAWL_REQUEST_BODY_NOT_ALLOWED` at `/requests/<i>/body`, and nothing is fetched. |
| `samples` | `1` | Pages fetched in all, 1 to 20 — at least every one of `urls` and `requests`; the rest are the links the fetched pages keep: the first link of every page before the second of any, so one long list does not use them up. |
| `maxExcerptLength` | `20000` | The most code points of `excerpt` answered per page. |

A definition with no page types is how pages are sampled: each answers its excerpt and, for HTML, its links. An API is sampled the same way: its excerpt shows the keys a pointer reads before any page type exists.

## What it answers

```yaml
findings: []
handlers:
  article: { record: { type: object, required: [title], properties: { title: { type: string } } } }
  page: { record: null }
samples:
  - url: "https://blog.acme.example/2026/launch"
    status: 200
    request: null
    mediaType: text/html
    pageType: article
    record: { title: Launch day }
    followed: ["https://blog.acme.example/2026/roadmap", "https://blog.acme.example/about"]
    dropped: 3
    excerpt: "<html><body><main><h1 class=\"title\">Launch day</h1><a href=\"/2026/roadmap\">Roadmap</a>…</main></body></html>"
```

- **`findings`** — the definition judged exactly as `Crawl.SaveSite` judges it, each `Crawl.Issue` pointing into the input (`/site/pageTypes/0/handler`, `/requests/0/body`). When this process's own crawler cannot prepare the definition, nothing is fetched and `samples` is empty.
- **`handlers`** — every key of the crawler's `handlers`, each with the JSON Schema of the `record` its input contract takes, or null for a handler that takes none.
- **`samples`** — one `Crawl.PreviewSample` per page fetched, in the order fetched:
  - `request` — the request with a body the sample answers, `{ url, body, contentType }` with `body` as written, else null.
  - `status` — the HTTP status; `0` when no response arrived (robots.txt refused the page, robots.txt or the page could not be fetched).
  - `mediaType` — the type the first bytes prove, else the declared one; null when the page was not read (a redirect, a refusal, a failing status).
  - `pageType` — the first page type the page matched, as a run classifies it: `match.urls`, the media types, `match.selector` and `match.when` (evaluated with the same `page` a run passes); null for none, and for a file.
  - `record` — what the page type's extraction read, lists cut to three items (`… 17 more`) and texts to 500 characters. `error` instead says why the page could not be read as its page type: `ERR_CRAWL_EXTRACTION_FAILED` at the field's pointer (`/site/pageTypes/0/extract/fields/title`), `ERR_CRAWL_PAGE_MALFORMED` at its `extract`, `ERR_CRAWL_LINKS_FAILED` at its `links`, or, with an empty pointer, `ERR_CRAWL_PAGE_DISALLOWED`, `ERR_CRAWL_ROBOTS_UNREACHABLE`, `ERR_CRAWL_FETCH_FAILED`, `ERR_CRAWL_PAGE_TOO_LARGE` or the code of a status outside the crawler's `statuses` (`ERR_CRAWL_PAGE_NOT_FOUND`, …).
  - `followed` / `dropped` — the links the cheap tiers keep, those the page type's `links` builds first, then in page order (`links.selector`, an http(s) address, `scope`, `links.follow`, at most `maxLinksPerPage`, none past `maxDepth`), and how many distinct links found they drop. A redirect answers its target as its one followed link, and that target is fetched next.
  - `excerpt` — what a selector or pointer reads of a text response, whether a page type matched it or not, cut at `maxExcerptLength`; null for a binary one and a body over `maxBodyBytes`. HTML is reduced to its elements and text with the attributes `id`, `class`, `itemtype`, `itemprop`, `role`, `href` and `rel`, without scripts, styles, comments, and elements carrying none of these. JSON is printed again with lists cut to three items and texts to 500 characters, so its keys and nesting stay visible; other text is as sent.

An API's list before any page type is written for it:

```yaml
- url: https://records.acme.example/api/menu/1/articles
  request: null
  status: 200
  mediaType: application/json
  pageType: null
  followed: []
  dropped: 0
  excerpt: '{"limit":20,"offset":0,"total":45,"articles":[{"id":"7"},{"id":"9"},{"id":"12"},"… 17 more"]}'
```

A page's `page.id`, `page.run` and `page.site.id` are empty in a preview, and `page.site.revision` is null: the page belongs to no stored site or run.

## Polite like a run

A preview fetches as a run of the site would: robots.txt read through the shared 24-hour cache and honoured, the host's turn taken under the strictest pacing asked of it — the crawler's floor, robots.txt's Crawl-delay, every site crawling the host and the definition's own `politeness` — and each page sent through the definition's `client` with its `credential`, the crawler's `userAgent` and `fetch` settings — or, for a URL the definition's [`render`](crawler.md#render) matches, loaded by its renderer, so `excerpt` is of the rendered document. A render that ends at another URL is a redirect, its target in `followed` (or `dropped` when out of scope); a failed one asks the client once, as a run does, and otherwise answers the page with `ERR_CRAWL_RENDER_FAILED` as its `error`. At most 20 pages are fetched per preview.

**The link filter is never called**, so a preview spends no model call; `followed` lists what the earlier tiers keep. Handlers are never called either.

## Queued previews

An application that does not crawl — one holding a `Crawl.RemoteCrawler` — or a request that must not wait queues a preview for the crawler's workers:

```yaml
- name: startPreview
  invoke: { kind: Crawl.StartPreview, crawler: !ref crawler }
  inputs: { samples: 3, site: { name: docs, seeds: { urls: ["https://docs.acme.example/"] } } }
- name: readPreview
  invoke: { kind: Crawl.GetPreview, crawler: !ref crawler }
  inputs: { preview: !cel "steps.startPreview.result.preview" }
```

- **`Crawl.StartPreview`** takes what `Crawl.Preview` takes and answers `{ preview }`, an id `prv_` followed by 22 base-62 characters. Its definition is judged first against every live catalog, as `SaveSite` judges one: a refusal is `ERR_CRAWL_SITE_INVALID` with each issue under `/site`, a store no crawler ever published a catalog to is `ERR_CRAWL_CATALOG_UNAVAILABLE`, and nothing is stored.
- **`Crawl.GetPreview`** (`{ preview }`) answers `{ preview, state, createdAt, startedAt, finishedAt, result, failure }`: `state` is `pending`, `running`, `completed` or `failed`; `result` is what `Crawl.Preview` answers, once completed; `failure` is `{ code, displayMessage, data }` once failed. A preview not kept is `ERR_CRAWL_PREVIEW_NOT_FOUND`.
- **`Crawl.ListPreviews`** (`{ name, cursor?, limit? }`) lists one site's previews newest first as `Crawl.PreviewRequest`, without their `result`, answering `{ previews, total, next? }`, `total` counting the site's previews kept; a cursor it did not answer is `ERR_CRAWL_CURSOR_INVALID`.

A `Crawl.Worker` takes a queued preview within one pass (at most 5 s) and runs at most two at once; see [Proposals](proposals.md#requests-run-on-workers) for how requests are claimed, kept and taken over.

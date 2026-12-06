# The crawler

`Crawl.Crawler` is a run: invoked (or started from `targets:`), it enqueues its seeds into its frontier, works the frontier until nothing is pending, scheduled or running on any replica, and returns the run's counts (`run`, `handled`, `unchanged`, `skipped`, `disallowed`, `httpError`, `limited`, `failed`, `redirected`). Its one input is `run` (default `"default"`), the crawl generation every frontier id is scoped by.

## Wiring: frontier and state

| Key | What it takes |
| --- | --- |
| `frontier` | A `Queue.AddressableQueue` whose `messageType` is `Crawl.FrontierEntry`. An entry's id is a digest of the run and the normalized URL, so a URL found again stores nothing while its entry is unsettled or within the queue's `retention`. **The queue's `retention` must outlast the longest run**: once a completed entry has passed it, the same URL found again is crawled again. |
| `state` | A `KvStore.Store` shared by every replica: host slots and reservations, cached robots.txt rules (at most 24 hours), each page's validators and links, the page budget and the run counts, every key under `crawl/<queue name>/` — the frontier queue's durable `name`, so renaming the queue resource keeps the crawl's state (a queue backend with no durable name is keyed by its resource name). |

Each crawler needs a frontier of its own; two crawlers on one queue are refused (`CRAWL_FRONTIER_SHARED`). Two crawlers may share one state store when their frontier queues have different names. Dead entries stay in the frontier: inspect them with `Queue.List` and put them back with `Queue.Requeue`.

## Configuration

| Key | Default | Meaning |
| --- | --- | --- |
| `seeds.urls` | `[]` | Pages enqueued at depth 0 on every run. |
| `seeds.sitemaps` | `[]` | Sitemaps or sitemap indexes read on every run. |
| `seeds.sitemapsFromRobots` | `false` | Also read the sitemaps listed by the robots.txt of each seed URL's site. |
| `scope.hosts` | the seeds' hosts | `host` (any port), `host:port`, or `*.acme.example` (every subdomain, not `acme.example` itself). The default is each seed's host with the port the seed writes. |
| `scope.include` / `scope.exclude` | — | RE2 patterns searched in the URL's text. With `include`, a URL must match one; a URL matching an `exclude` is out. |
| `maxDepth` | no limit | Links followed from a seed. Seeds and sitemap entries are depth 0. |
| `maxPages` | no limit | Page fetches in one run, across every replica. |
| `maxBodyBytes` | 10 MiB | The largest page body read. |
| `maxLinksPerPage` | 1000 | The most links followed from one page, after filtering. |
| `concurrency` | 1 | Pages this process works on at once. |
| `politeness.delay` | 1s | The wait between a response from a host and the next request a slot of that host makes. |
| `politeness.concurrency` | 1 | Requests in flight to one host, each in a slot of its own. |
| `userAgent` | required | The `User-Agent` header. Its first product name (`AcmeBot` in `AcmeBot/1.0 (+https://…)`) is the robots.txt token. |
| `mediaTypes` | `[text/html, application/xhtml+xml]` | The types fetched; also the `Accept` header. |
| `statuses` | `[2xx]` | The statuses handled, codes or classes. |
| `links.selector` | `a[href], area[href]` | The elements whose `href` is a link. |
| `links.follow` | every link | A `!cel` boolean over `link` (the normalized `Telo.Url`) and `page`. |
| `normalize` | `Url.normalize` | A `Url.Normalize` instance deciding when two URLs are one page; omitted, the default instance is used in its place. |
| `conditionalRequests` | `true` | Store validators and use them on later runs. |
| `fetch.client` / `fetch.timeout` / `fetch.retry` | the client's | The HTTP client, the per-request timeout in milliseconds and the retry policy every page, sitemap and robots.txt request uses. |
| `handler` / `inputs` | required / `{}` | What runs per fetched page, with `inputs` evaluated over `page`. |
| `timeout` | required | How long one attempt at an entry may run. |
| `retry` | required | How a failed entry is re-attempted (`attempts` required). |
| `onDead` | — | `{ invoke, inputs }` run before an entry is dead-lettered, `inputs` over `message`, `delivery` and `error`. |

## Normalization and scope

Every URL is normalized before it is enqueued — seeds, links, sitemap entries and redirect targets alike — and its text is the dedupe key. With the default `Url.normalize` the fragment is removed and the query sorted; to make `?utm_source=x` the same page as none, give a `Url.Normalize` whose `query.remove` lists `^utm_`.

The scope is applied to every link, redirect target and sitemap entry — the pages of a urlset and the sitemaps of an index alike — and to every sitemap a robots.txt lists; one out of scope is never enqueued, and is logged. Seeds are enqueued as written, but every entry, seeds included, is held to the scope again before any request is made for it: one out of scope is `skipped` (a sitemap is logged), so with an explicit `scope.hosts` list the hosts of the seed sitemaps too. Only `http` and `https` URLs are ever fetched.

## Politeness and robots.txt

robots.txt is per origin (`scheme://host:port`); pacing is per host name, whatever the scheme or port.

Before a request to a site, its robots.txt is read (cached 24 hours in `state`) and the URL checked against the group naming the user agent's token. A refused URL is `disallowed` and never requested. A missing robots.txt (4xx) allows everything. The robots.txt request uses `fetch.client`, `fetch.timeout` and `fetch.retry` like any other; pages of one site arriving together in one process share a single robots.txt request.

A robots.txt that cannot be read — a 5xx answer, a network failure or a timeout, after `fetch.retry` — means, by RFC 9309, that nothing on the site may be fetched. The crawler never fetches such a page and does not settle it as `disallowed` either: the outcome is not cached, and the page fails with `ERR_CRAWL_ROBOTS_UNREACHABLE`, so it is re-attempted under `retry` (reading robots.txt again) and dead-lettered as `failed` once its attempts are spent.

Each host has `politeness.concurrency` slots in `state`, shared by every replica. A request takes a free slot by compare-and-set and frees it `delay` after its response was read, `delay` being the larger of `politeness.delay` and the site's Crawl-delay. When no slot is free the entry is deferred — no worker waits — to a slot reserved for it: the moment a slot is next expected free, judged from how long the host's requests have been taking, each later arrival a step after the one before. An entry returning at its reserved time takes a free slot ahead of entries arriving for the first time, which take a reservation of their own while any is outstanding; one whose slot frees later than expected is deferred again to that moment and keeps its place. A slot whose request outlives the attempt `timeout` (its worker crashed) is reclaimed. The robots.txt request itself takes no slot.

## Fetching

Pages and sitemaps are requested without following redirects. A 301, 302, 303, 307 or 308 with a `Location` that resolves is `redirected`: the target is normalized, checked against the scope, and enqueued as an entry of the same type and depth with the redirecting URL as its referrer — so it is fetched after its own host's robots.txt check and slot, and a redirect loop ends because a URL is crawled once per run. A redirect out of scope is logged and not followed.

A page's response is then classified, in order: a status outside `statuses` is `httpError`; a media type outside `mediaTypes` is `skipped` and its body abandoned unread; a `Content-Length` over `maxBodyBytes`, or a body that grows past it while read, is `skipped`. Network failures and retryable statuses are retried by the fetch's own `retry`; once exhausted, a status is classified as above and a network failure or timeout is `ERR_CRAWL_FETCH_FAILED`.

## Pages, links and the handler

A handled page is given to `handler` with `inputs` evaluated over `page` (`Crawl.Page`). `page.document` is the parsed page (`Html.Parsed`) when the media type is HTML and null otherwise. `telo check` types it by the crawler's own `mediaTypes`: with the default, or any list of only `text/html` and `application/xhtml+xml`, it is never null in `inputs`; listing any other type, or computing `mediaTypes`, makes it nullable there, so read it guarded (`page.document != null ? … : …`). In `links.follow` it is always an HTML page's document, since links are taken from HTML pages only. `page.id` is the entry's id, the same on every delivery of the page in one run: delivery is at least once, so key a write by it.

After the handler returns, the links of an HTML page are read from `links.selector`, resolved against the document's base URL, normalized, and kept when they are `http`/`https`, in scope, pass `links.follow` and stay within `maxDepth`; the first `maxLinksPerPage` are enqueued one level deeper.

## Sitemaps

A sitemap entry is fetched like a page (scope, robots.txt, slot, redirects) and read with the sitemap protocol's 50 MiB bound. An index's entries are enqueued as sitemaps; a urlset's or a text sitemap's entries are enqueued as pages at depth 0, with their `lastmod` — either only when the protocol puts them in the sitemap's scope and the crawl's scope admits them. A damaged entry is logged and skipped; a sitemap that turns out malformed or too large is logged and its entries read up to that point are kept.

## Outcomes and counts

| Outcome | When |
| --- | --- |
| `handled` | Fetched, accepted and given to the handler. |
| `unchanged` | A 304 to the stored validators, or a sitemap `lastmod` not after the last fetch (no request made). The handler is skipped and the page's stored links are enqueued again. |
| `skipped` | Out of scope when its turn came, a refused media type or an oversized body. |
| `disallowed` | robots.txt refuses the URL. |
| `httpError` | A status outside `statuses`. |
| `limited` | `maxPages` already taken in this run. |
| `failed` | Dead-lettered after its failures, an unreachable robots.txt included. |
| `redirected` | Answered with a redirect. |

The counts are of page entries, kept in `state`, so they are the run's across every replica, and running a finished run again returns the same counts. Each entry is counted once, under its latest outcome: an entry delivered again after its outcome was counted counts nothing more, and a dead entry put back with `Queue.Requeue` moves its count from `failed` to how it then ends. Every page is a span of the frontier's delivery carrying its outcome as `telo.crawl.outcome`.

`maxPages` is exact across replicas: each attempt at a page takes one of the run's page fetches by compare-and-set after its robots.txt check and before it waits for the host, keeping it across its deferrals, and a page finding none left is `limited` at once — so a run that reaches its limit ends without waiting out the delays of the pages past it. A re-attempted page takes another.

## Observed state

While a crawler runs, `resources.<crawler>.status` holds the counts of the run in progress — `run`, `handled`, `unchanged`, `skipped`, `disallowed`, `httpError`, `limited`, `failed` and `redirected`, every field each time — and keeps the last value after the run. It is replaced after every counted page, so across replicas it shows what this process last read, and a report whose counts sum below the one before it, in the same run, is dropped. Nothing is published until the run has seeded. When a run starts, its status is the counts it already holds: a run resumed under the same `run` shows its prior counts at once, and a new `run` replaces `run` and the counts with its own. After the run the status equals the counts the invocation returned.

## Recrawl

A new `run` crawls the site again; an earlier run's entries are other ids. Typically a `Scheduler.Cron` invokes the crawler with a run derived from its tick. With `conditionalRequests`, a page's ETag and Last-Modified are stored with its followed links when it is handled, sent as `If-None-Match` / `If-Modified-Since` on later runs, and a 304 is `unchanged`; a sitemap entry whose `lastmod` is not after the last fetch is `unchanged` without a request. The same `run` again resumes: completed entries within the queue's retention are not enqueued again.

## Failures

| Code | When | What happens |
| --- | --- | --- |
| `ERR_CRAWL_FETCH_FAILED` | A request failed with `ERR_NETWORK_UNREACHABLE` or `ERR_NETWORK_TIMEOUT` after the fetch's retries. `data`: `url`, `code`. | Dead-lettered at once, with no second retry layer. |
| `ERR_CRAWL_ROBOTS_UNREACHABLE` | The site's robots.txt answered a 5xx or could not be fetched, after the fetch's retries. `data`: `origin`, `url` (the robots.txt). | Re-attempted under `retry`, then dead-lettered. With `seeds.sitemapsFromRobots`, a seed site's unreachable robots.txt fails the run at seeding. |
| `ERR_CRAWL_STATE_UNAVAILABLE` | The state store failed, or lost 64 conditional writes in a row on one key. | Re-attempted under `retry`. |
| a handler's own failure | The handler failed. | Re-attempted under `retry`, then dead-lettered. |

## Static checks

`telo check` refuses, each also refused when the crawler is created:

| Code | Runtime twin | When |
| --- | --- | --- |
| `REFERENCE_KIND_MISMATCH` | — | `frontier` is not an addressable queue. |
| `CRAWL_FRONTIER_MESSAGE_TYPE_MISMATCH` | `ERR_CRAWL_FRONTIER_MESSAGE_TYPE_MISMATCH` | The frontier's `messageType` is not `Crawl.FrontierEntry`. |
| `CRAWL_FRONTIER_SHARED` | `ERR_CRAWL_FRONTIER_SHARED` | Another crawler uses the same frontier. |
| `CRAWL_USER_AGENT_TOKEN_INVALID` | `ERR_CRAWL_USER_AGENT_TOKEN_INVALID` | The user agent's first product name is not letters, `-` and `_`. |
| `CRAWL_SEEDS_EMPTY` | `ERR_CRAWL_SEEDS_EMPTY` | No seed URL and no seed sitemap. |

The four `CRAWL_*` codes are reported as `RESOURCE_RULE_VIOLATED` naming the rule. `inputs` and `links.follow` are type-checked over `page` and `link` (`CEL_UNKNOWN_FIELD` for `page.titel`), and `inputs` against the handler's input contract, `page.document` as nullable only when `mediaTypes` can admit a non-HTML type, and `normalize` as a `Url.Normalize` (`REFERENCE_KIND_MISMATCH` otherwise).

## Replicas

Run the same application on several machines against shared backends (a PostgreSQL queue and store, say): each replica drains the one frontier, the host slots and `maxPages` are decided in `state` by compare-and-set, and each returns when the frontier is empty everywhere. A page costs, besides its fetch, a read of the cached robots rules, a reservation read, a slot claim and release, a page-budget read and write when `maxPages` is set, an outcome marker and a count write and, with `conditionalRequests`, a validator write. A conditional write that loses a race waits a short, growing, jittered moment before trying again.

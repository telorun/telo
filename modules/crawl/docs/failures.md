# Failures and run history

Every run of a site is kept with its counts and its failures, grouped by cause, each with a message telling an admin what to change. `Crawl.ListRuns` and `Crawl.GetRun` read them; `Crawl.SetSiteEnabled` stops a site.

## Reading runs

**`Crawl.ListRuns`** (`crawler:`; `{ name, cursor?, limit? }` → `{ runs, total, next? }`) lists a site's runs newest first, the run in progress included, `limit` 1–100 (default 25). `next` is an opaque cursor; one this listing did not answer for this site is `ERR_CRAWL_CURSOR_INVALID`. **`Crawl.GetRun`** (`{ name, run }`) reads one run; a run the site does not hold — or one pruned past `runHistoryLimit` — is `ERR_CRAWL_RUN_NOT_FOUND`. Both refuse an unknown site with `ERR_CRAWL_SITE_NOT_FOUND`, and both take any `Crawl.SiteRegistry`, so an application that does not run the crawler reads them too.

A run (`Crawl.Run`) is:

| Member | Meaning |
| --- | --- |
| `run` | `run_…` |
| `revision` | The revision it ran; null for a site declared in a manifest. |
| `outcome` | `completed` or `abandoned`; null while it runs. |
| `startedAt` / `finishedAt` | On the site store's clock; `finishedAt` null while it runs. |
| `counts` | `Crawl.RunCounts`; so far, while it runs. |
| `failures` | Its failure groups (`Crawl.Failure`), in the order they opened, a failure of the run itself last. |

A site keeps the newest `runHistoryLimit` finished runs (default 100); older ones are deleted, with the files last seen only in them, as a run completes.

```yaml
- name: runs
  invoke: { kind: Crawl.ListRuns, crawler: !ref crawler }
  inputs: { name: blog, limit: 10 }
```

```yaml
runs:
  - run: run_7kQ2mVz0aP4sT8wXc1LbNd
    revision: null
    outcome: completed
    startedAt: "2026-12-19T08:00:00Z"
    finishedAt: "2026-12-19T08:07:41Z"
    counts: { run: run_7kQ2mVz0aP4sT8wXc1LbNd, handled: 208, httpError: 1, disallowed: 2, crawled: 213, … }
    failures:
      - code: ERR_CRAWL_PAGE_NOT_FOUND
        pageType: null
        field: null
        handler: null
        status: null
        reason: null
        causeCode: null
        pages: 1
        displayMessage: { text: "{$url} answered {$status}: the page is gone. …", context: null, lang: en, computed: false }
        data: { name: blog, run: run_7kQ2mVz0aP4sT8wXc1LbNd, url: "https://blog.acme.example/2025/old", status: 404 }
        examples:
          - url: "https://blog.acme.example/2025/old"
            referrer: "https://blog.acme.example/archive"
            pageType: null
            linkText: Old post
            displayMessage: { text: "{$url} answered {$status}: the page is gone. …", context: null, lang: en, computed: false }
            data: { name: blog, run: run_7kQ2mVz0aP4sT8wXc1LbNd, url: "https://blog.acme.example/2025/old", status: 404 }
total: 1
```

## Failure groups

A run's failing pages are grouped by code and subject:

| Code | Subject |
| --- | --- |
| `ERR_CRAWL_EXTRACTION_FAILED` | `pageType`, `field` |
| `ERR_CRAWL_PAGE_MALFORMED` | `pageType` |
| `ERR_CRAWL_LINKS_FAILED` | `pageType`, `causeCode` |
| `ERR_CRAWL_HANDLER_FAILED` | `pageType`, `handler`, `causeCode` (the handler's error code) |
| `ERR_CRAWL_LINK_FILTER_FAILED`, `ERR_CRAWL_RENDER_FAILED` | `causeCode` |
| `ERR_CRAWL_PAGE_STATUS_REFUSED` | `status` |
| `ERR_CRAWL_FETCH_FAILED`, `ERR_CRAWL_ROBOTS_UNREACHABLE` | `reason`, and `status` — the proxy's refusal — when `reason` is `proxy` |
| `ERR_CRAWL_RUN_ABANDONED` | `reason` |
| every other code | none |

A subject member a code has none of is null. An example's `url` and `referrer` are recorded without the userinfo the URL was written with. Each group counts its `pages` and keeps its first 10 pages as `examples`, oldest first: the page's `url`, the page or sitemap that linked to it (`referrer`), its `pageType` when it was classified, and the `linkText` it was found by — so a broken link names its text and the page to fix. A run holds at most 50 groups with a subject; a page that would open a 51st joins its code's group with no subject, which does not count toward the 50. A failure of the run itself has `pages: 0` and no examples.

Counts and groups are exact across replicas and redeliveries: each page counts once, as its latest delivery ended. A page whose attempt failed is counted `failed` with its failure until a later attempt ends it otherwise.

## Messages

Each code's message names the cause, the page or site, and what to change. It is answered as a text record (`{ text, context, lang, computed }`) beside `data`, the values it is formatted with, so a screen or an HTTP problem shows it in the reader's language through the application's `translations:`. A group's `data` is its first page's; an example's is its own.

A handler or link filter that fails with a display message of its own has it as its examples' `displayMessage`, formatted in its own language with its data and cut at 500 characters (a `computed` record, which no catalog translates); the group, and an example without one, carry the code's message naming the handler's code. Every page that fails for good also writes one error log record naming the site's id, the run and the URL, with the failure's code and its developer message — that message is never recorded in the run.

| Code | When | The message tells an admin to |
| --- | --- | --- |
| `ERR_CRAWL_PAGE_DISALLOWED` | robots.txt refuses the page | drop the URL from the seeds or scope, or have the owner allow the user agent's token |
| `ERR_CRAWL_ROBOTS_UNREACHABLE` | the host's robots.txt could not be read through the site's client (`reason`) | check the host is up and answers `/robots.txt` |
| `ERR_CRAWL_PAGE_NOT_FOUND` | 404, 410 | fix the link on the referring page, or the seed or sitemap |
| `ERR_CRAWL_PAGE_FORBIDDEN` | 401, 403, 407 | check the site's credential and the crawler's user agent |
| `ERR_CRAWL_PAGE_RATE_LIMITED` | 429 | raise the site's or the crawler's `politeness.delay` |
| `ERR_CRAWL_PAGE_SERVER_ERROR` | 5xx | retry later or contact the site |
| `ERR_CRAWL_PAGE_STATUS_REFUSED` | another status outside `statuses` | add it to `statuses`, or exclude the URL |
| `ERR_CRAWL_FETCH_FAILED` | the request failed (`reason`: `name-resolution`, `connection-refused`, `connection-reset`, `host-unreachable`, `connect-timeout`, `tls`, `timeout`, `proxy`, `egress`, `credential`, `other`) | check the host name or certificate, or raise `fetch.timeout` |
| `ERR_CRAWL_FETCH_FAILED`, `ERR_CRAWL_ROBOTS_UNREACHABLE` with `reason: proxy` | the client's proxy did not answer or refused | 407: check the client's `proxy.username` and `proxy.password`; 403: ask the proxy's administrator, or add the host to `proxy.noProxy`; another status: retry later; no answer: check `proxy.url` and `proxy.tls`; or choose another `client` for the site |
| `ERR_CRAWL_FETCH_FAILED` with `reason: egress` | the client's `egress` list does not admit the page's, sitemap's or robots.txt's destination, or a redirect's; nothing was sent there, and the entry is dead-lettered on its first delivery | add the host to the client's `egress`, or choose another `client` for the site |
| `ERR_CRAWL_FETCH_FAILED` with `reason: credential` | the site has a `credential` and its client names no origin to send it to; nothing was sent, and the entry is dead-lettered on its first delivery | give the client a `baseUrl` or `credentialOrigins` |
| `ERR_CRAWL_RENDER_FAILED` | the site's [renderer](crawler.md#render) failed or did not answer in time, and its client got neither a file nor a redirect (`causeCode`) | act on the renderer's message in the error log; the next run retries, or call `Crawl.StartRun` |
| `ERR_CRAWL_PAGE_TOO_LARGE` | the body is larger than `maxBodyBytes` | raise `maxBodyBytes`, or add the URL to `scope.exclude` |
| `ERR_CRAWL_PAGE_MALFORMED` | the body is no document of the format the page type's extraction reads: cut short, or another format | check with `Crawl.Preview` what the address answers |
| `ERR_CRAWL_EXTRACTION_FAILED` | a required field matched nothing, or nothing of its type | fix the field's selector, JSON Pointer or XPath (check it with `Crawl.Preview`), or make it `nullable` |
| `ERR_CRAWL_LINKS_FAILED` | the page type's `links` failed to evaluate (`causeCode`), held an item that is no request or a body that cannot be sent (`ERR_OUTPUT_INVALID`), built a body over the frontier's `maxMessageBytes` (`ERR_QUEUE_MESSAGE_TOO_LARGE`), or, in a saved site, sent a body to an address no seed request names (`ERR_OUTPUT_INVALID`) | fix the page type's `links`, checking them with `Crawl.Preview` |
| `ERR_CRAWL_HANDLER_FAILED` | the handler failed and its retries ran out; or the attempt ran past the crawler's `timeout`, its worker stopped, the site store was unavailable, or a redirect repeating a request's body made a message over the frontier's `maxMessageBytes` (`data.unfinished` is 1, `causeCode` is `ERR_QUEUE_TIMEOUT`, `ERR_QUEUE_LEASE_EXPIRED`, `ERR_CRAWL_STORE_UNAVAILABLE` or `ERR_QUEUE_MESSAGE_TOO_LARGE`, `pageType` and `handler` empty) | act on the handler's own message or code; for an unfinished attempt raise the crawler's `timeout` or the frontier's `maxMessageBytes`, or check the workers and the store; the next run retries, or call `Crawl.StartRun` |
| `ERR_CRAWL_LINK_FILTER_FAILED` | the link filter failed | act on the filter's message; the next run retries, or call `Crawl.StartRun` |
| `ERR_CRAWL_STATE_UNAVAILABLE` | the state store failed | check the state store's database |
| `ERR_CRAWL_RUN_ABANDONED` | the run was stopped (`reason`: `disabled`, `replaced`, `unprepared`) | enable the site, or deploy a build that can prepare it |
| `ERR_CRAWL_RUN_EMPTY` | the run crawled no page | check `seeds` and the run's other failures |

Both fetch codes carry `client` (the client's name, its key for a saved site, or `default`), `proxy` (the proxy's `host:port`, empty when no proxy failed) and `proxyStatus` (the proxy's refusal, 0 when none answered) in `data`; their message is chosen by `proxyStatus`, so a 407 and a 403 each name their own remedy. See [Routes and proxies](routes.md).

The codes, their `data` and messages are declared on `Crawl.SiteRegistry`'s `throws.codes`. A page whose attempt ran past the crawler's `timeout`, whose worker died or whose site store failed is counted `failed` in the group of `ERR_CRAWL_HANDLER_FAILED` and its `causeCode`; its error log record names it.

**Never recorded:** page bodies, markup, extracted values, link filter prompts and answers, request headers, credentials, proxy passwords, URL userinfo, or a failure's developer message. URLs are cut at 2,048 characters, link texts, handlers' messages and error codes at 500.

## Turning a site off

**`Crawl.SetSiteEnabled`** (`crawler:`; `{ actor, name, enabled }` → `{ site, enabled, changed }`) works on every site — declared in a manifest or saved — from any application sharing the store; `actor` (`Crawl.Actor`: `{ kind: user | system, id }`) is recorded with the change. Disabling is one transaction: the run in progress is recorded `abandoned` with its counts so far and the failure `ERR_CRAWL_RUN_ABANDONED` (`reason: disabled`), and the run and the due instant are cleared. A delivery already past its check that its site still runs its run finishes; every later one settles `skipped`, so no further request is made. A `Crawl.CrawlSite` working the run fails with `ERR_CRAWL_RUN_ABANDONED`, and `Crawl.StartRun` and `Crawl.CrawlSite` on the disabled site fail with `ERR_CRAWL_SITE_DISABLED`. Enabling makes the site due at once. Claiming a declared site never changes `enabled`, so a disabled site stays disabled across deploys and restarts.

```yaml
- name: pause
  invoke: { kind: Crawl.SetSiteEnabled, crawler: !ref crawler }
  inputs: { actor: { kind: user, id: ada }, name: blog, enabled: false }
```

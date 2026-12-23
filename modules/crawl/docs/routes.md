# Routes and proxies

Every request a crawl makes goes out through an `Http.Client`. The client a site picks is its route: it brings the client's `proxy`, `tls`, default `headers` and `credential`.

| A site | Is fetched through |
| --- | --- |
| declared, with `client: !ref euClient` | that client |
| saved, with `client: residential` | the crawler's `clients.residential` |
| naming no client | the crawler's `fetch.client`, else a client with no settings |

Whatever the client, the crawler's `userAgent`, the `Accept` header, `fetch.timeout` and `fetch.retry` still apply, and the crawl follows redirects itself, as frontier entries. A site's `credential` — a declared `Http.Credential`, or a key of the crawler's `credentials` — replaces the client's own: only the site's is applied, and a `401` asks it once more with `forceRefresh: true`, as every send through a client does. A site that names no credential sends with its client's.

```yaml
kind: Http.Client
metadata: { name: residential }
proxy:
  url: !cel "variables.proxyUrl"
  username: acme
  password: !cel "secrets.proxyPassword"
  noProxy: ["*.acme.example"]
---
kind: Http.Client
metadata: { name: direct }
proxy: !cel "null"
---
kind: Crawl.Crawler
metadata: { name: crawler }
name: shop
frontier: !ref CrawlSqlite.frontier
state: !ref CrawlSqlite.state
sites: !ref CrawlSqlite.sites
userAgent: AcmeIndexer/1.0 (+https://indexer.acme.example/bot)
timeout: 1m
retry: { attempts: 3 }
fetch: { client: !ref direct, timeout: 20000 }
clients: { residential: !ref residential }
credentials: { partner: !ref partnerToken }
```

A saved site then picks `client: residential` and `credential: partner`; a site that goes direct picks a client with no proxy. The proxy itself — its `url`, Basic credentials, `noProxy` and TLS — is the client's; see `http-client`'s proxy documentation.

## What goes through the route

- **Pages and files** go through their site's route. A page a site [renders](crawler.md#render) is loaded by the renderer instead, which the site's `client` and `credential` do not reach; the client is asked once when a render fails.
- **Sitemaps** go through their site's route.
- **robots.txt** goes through the route of the site that first needs it. The rules read are shared by every site and client crawling the host. An unreachable robots.txt is remembered for a minute per host and route — `default`, a saved site's client key, or a declared site's own client — so one broken proxy blocks no other route to the same host.
- **Host pacing** stays per host across every client: two sites reaching one host through two proxies share its pace.

Changing a site's `client` refetches nothing: `client` is not part of the result digest a page record is kept under. Changing its `credential` fetches every page in full on the next run.

## When the proxy fails

A proxy that cannot be reached, or that answers with a refusal, is `http-client`'s `ERR_HTTP_PROXY_FAILED`, retried by the client except on 403 and 407. The crawl records it as `ERR_CRAWL_FETCH_FAILED` (a page, file or sitemap) or `ERR_CRAWL_ROBOTS_UNREACHABLE` (its robots.txt), with `reason: proxy`, the proxy's `host:port`, its refusal status and the client's name, grouped by that status:

| The proxy | The message tells the admin to |
| --- | --- |
| answered 407 | check the client's `proxy.username` and `proxy.password` |
| answered 403 | ask the proxy's administrator to allow the host, or add it to `proxy.noProxy` |
| answered another status | retry later |
| did not answer | check `proxy.url` and `proxy.tls` |

Each also says to choose another `client` for the site. No record, error or log of the crawl holds the proxy's password or a credential's value.

A key removed from the crawler's `clients` or `credentials` makes every saved site naming it `invalid`, with `issues` at `/client` or `/credential`.

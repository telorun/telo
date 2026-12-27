# Robots

Read robots.txt the way RFC 9309 defines it, so a crawler stays inside what a site allows. `Robots.Fetch` reads a site's file and applies the standard outcomes for a missing or failing one, `Robots.Parse` turns text into rules, and `Robots.allows` and `Robots.crawlDelay` answer from them inside any CEL expression.

## Why use this

- **The RFC's outcomes, not yours to remember** — a 4xx answer or more than five redirects means the site has no rules and everything is allowed; a 5xx answer or a failed connection, proxy or timeout means nothing is allowed. Another module's controller gets the same rule as `fetchRules` from `@telorun/robots`. `Robots.Fetch` returns that as `availability`, so every caller gets the same behaviour.
- **Matching as the RFC specifies** — the group naming your product token (case-insensitive, every group naming it merged) or `*`, the longest matching path pattern wins, `allow` wins a tie, `*` and `$` work in patterns, and percent-encoded and plain spellings of a path are the same path.
- **Plain, cacheable data** — `Robots.Rules` serializes to JSON; `Robots.allows` takes it back as it comes from a cache.
- **Crawl-delay and Sitemap lines** — read into a `Telo.Duration` and `Telo.Url` values; lines that were not understood are listed with their number and reason, never silently dropped.

## Kinds and instances

| Name | What it is |
| --- | --- |
| `Robots.Fetch` | Fetches the robots.txt of the site a URL belongs to and returns its rules. An optional `client` (an `Http.Client`) carries credentials and headers, sent to its own origins only, and whose `egress` list may refuse the destination (`ERR_HTTP_EGRESS_DENIED`, never read as unreachable); `timeout` and `retry` bound and re-attempt the request before a failing file counts as unreachable. |
| `Robots.Parse` | Parses robots.txt text, or a stream of its bytes, into rules; `maxBytes` bounds how much is read (default 512,000). |
| `Robots.Rules`, `Robots.StoredRules` | The shape of the result, and the same shape as it reads back from JSON. |
| `Robots.allows` | `allows(rules, userAgent, url)`: whether the crawler may fetch the URL. |
| `Robots.crawlDelay` | `crawlDelay(rules, userAgent)`: the wait the rules ask for, or null. |
| `Robots.Allows`, `Robots.CrawlDelay` | The function kinds behind the two instances. |

## Example

Fetch a site's rules once and check each link against them:

```yaml
kind: Telo.Application
metadata: { name: PoliteCheck, version: 1.0.0 }
imports:
  Robots: oci://ghcr.io/telorun/robots@<version>
  Assert: oci://ghcr.io/telorun/assert@<version>
targets:
  - !ref check
---
kind: Telo.Sequence
metadata: { name: check }
steps:
  - name: rules
    invoke: { kind: Robots.Fetch }
    inputs:
      url: https://acme.example/blog/first-post
      userAgent: AcmeBot/1.0
  - name: assertAllowed
    invoke: { kind: Assert.Equals }
    inputs:
      actual: !cel "Robots.allows(steps.rules.result, 'AcmeBot', 'https://acme.example/blog/first-post')"
      expected: true
```

## Documentation

- [Robots rules](./docs/robots-rules.md) — parsing, matching, the fetch outcomes and how rules are cached.

# Crawl AI

Language-model help for [`crawl`](https://hub.telo.run/module/oci/ghcr.io/telorun/crawl/): a proposer that sets a website up from its own pages, and a link filter that judges which links are worth following. Both take any model of any provider — OpenAI, Anthropic, a gateway or a local server — so there is one module, not one per provider.

## Why use this

- **A site set up from its pages** — give the proposer instructions and sample pages and it answers page types, the fields each reads with CSS selectors, JSON Pointers or XPath, the further requests, link rules and scope, so a JSON or XML API is set up from its address alone; `Crawl.ProposeSite` verifies the candidate on real pages and hands the problems back until it passes.
- **Answers checked before they are used** — the model's records are turned into a site definition, and a field with a duplicate name, an unknown parent or a page type the answer never defines is dropped and reported at its place in the definition.
- **A link filter that costs little** — the model sees only the links the cheaper rules kept and is asked once per new link; the crawler remembers each decision.
- **Failures that say what to fix** — a refused key, an exhausted quota, a context that is too long and every other model failure keep their code and carry a message naming the setting to change; a rate limit or an overloaded endpoint is re-attempted first.
- **No secret reaches the model** — a site names its credential by key, and the prompt holds instructions, handlers, sample excerpts and findings only.

## Kinds

| Kind | Role | Purpose |
| --- | --- | --- |
| `CrawlAi.SiteProposer` | operation | Proposes a candidate site definition from instructions, handlers and samples; a crawler's `proposers` entry. |
| `CrawlAi.LinkFilter` | operation | Answers which of a page's links to follow, from the site's instructions; a crawler's `linkFilters` entry. |

```yaml
imports:
  Crawl: oci://ghcr.io/telorun/crawl@<version>
  CrawlAi: oci://ghcr.io/telorun/crawl-ai@<version>
  OpenAI: oci://ghcr.io/telorun/openai@<version>
---
kind: OpenAI.ChatModel
metadata: { name: model }
model: gpt-4o-mini
request: !ref request
---
kind: Crawl.Crawler
metadata: { name: crawler }
# …
proposers:
  ai: { kind: CrawlAi.SiteProposer, model: !ref model }
linkFilters:
  ai: { kind: CrawlAi.LinkFilter, model: !ref model, retry: { attempts: 3 } }
```

See [docs/site-proposer.md](docs/site-proposer.md) and [docs/link-filter.md](docs/link-filter.md).

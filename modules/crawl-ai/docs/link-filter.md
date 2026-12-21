# The link filter

`CrawlAi.LinkFilter` is a link filter for a crawler's `linkFilters`: given `links` and the site's `links.inputs` it asks a model which links are worth following and answers `{ follow }`, the addresses to follow.

```yaml
kind: CrawlAi.LinkFilter
metadata: { name: filter }
model: !ref model
---
kind: Crawl.Crawler
metadata: { name: crawler }
# frontier, state, sites, userAgent …
linkFilters: { ai: !ref filter }
---
kind: Crawl.Site
metadata: { name: news }
crawler: !ref crawler
name: news
seeds: { urls: ["https://news.acme.example/"] }
links:
  filter: !ref filter
  inputs: { instructions: Follow articles and section fronts; drop tag, author and paging pages. }
```

| Key | | |
| --- | --- | --- |
| `model` | required | Any model of any provider that can answer in a declared shape. |
| `retry` | 2 attempts | How a failed call to the model is re-attempted. |

`instructions` is required in `links.inputs`: a site naming this filter without it is refused by `telo check` (`CONTRACT_SLOT_INPUTS_UNSATISFIABLE`). The kind sets no provider options.

## What the model is asked

The prompt holds the instructions and the links numbered from 0, each with its address, text and `rel`. The model answers `{ follow: [integer] }`, the numbers of the links to follow; a number that names no link is ignored. The answer is never sent back for correction: one in the wrong shape is asked for again under `retry`, then fails the call, and the crawler dead-letters the page without retrying it. The crawler remembers each decision per link, so a link is judged once however often its page is crawled (see the crawler's link filter page).

## Failures

Every model failure keeps its code and gains a message saying what to change, as in [the site proposer](site-proposer.md#failures); for `ERR_MODEL_CONTEXT_TOO_LONG` the fix is to lower the crawler's `maxLinksPerPage`. The crawler's run failures name the model's code as the cause.

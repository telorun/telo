# The link filter

A site's `links.filter` is the last tier of the link chain: an operation that judges, link by link, the links the cheaper rules kept. It is where a model decides that `/tag/*` and `/page/17` are not worth following, and it is called as rarely as the crawl can manage.

## Where it sits

For each page the chain runs over the links its page type's [`links`](crawler.md#links-a-page-type-builds) builds, then those `links.selector` finds: `scope` → `scope.include` / `exclude` → `links.follow` → `maxDepth` → the crawler's `maxLinksPerPage` → `links.filter` → enqueue. The filter sees at most `maxLinksPerPage` links of a page, and only those every earlier tier kept.

The filter judges addresses: it answers URLs, so [requests with different bodies](crawler.md#requests-with-a-body) to one address are kept or dropped together.

## Its contract

| Direction | Member | Meaning |
| --- | --- | --- |
| in | `links` | `Crawl.Link[]`: each link's normalized `url`, its `text` (cut at 500 characters), `rel` (lower-cased) and `nofollow`. |
| in | every key of `links.inputs` | The site's other arguments, instructions for a model for instance. |
| out | `follow` | The URLs to follow, as text. |

The answer is intersected with the links offered, so a URL the filter answers that it was not given is never enqueued. The filter is given no `page`: each link is judged on its own, and a rule that depends on the page belongs in `links.follow`. A filter whose contract requires anything else — `page` included — is refused by `telo check` (`CONTRACT_SLOT_INPUTS_UNSATISFIABLE`).

A declared site writes the filter as a reference or an inline operation; a saved site names a key of the crawler's `linkFilters`.

```yaml
kind: Crawl.Site
metadata: { name: news }
crawler: !ref crawler
name: news
seeds: { urls: ["https://news.acme.example/"] }
links:
  follow: !cel "!link.path.startsWith('/search')"
  filter: !ref noiseFilter
  inputs: { instructions: Follow articles and section fronts; drop tag, author and paging pages. }
  maxFilterCalls: 200
```

## Decisions are remembered

Every answer is saved per link in the crawler's `state`, keyed by the site, the filter (its key for a saved site, its kind and name for a declared one), `links.inputs`, and the link's `url`, `text`, `rel` and `nofollow`. The filter is called only with the links that have no saved decision, and not at all when every link has one — so a revisited page costs no filter call, even from a server that sends no validators and whatever else changed on the page.

- A decision lives as long as a page record (at least 30 days, and two of the site's `schedule.every`) and is renewed, once past half its life, while its link keeps being offered.
- Editing `links.inputs` or `links.filter` judges every link again; a link whose text changes is judged again; changing only the model behind a filter, or a site's page types, judges none.
- A saved decision answers that exact link only; nothing generalizes it into a rule.

## The budget

`links.maxFilterCalls` bounds a run's filter calls across every replica. Each call first takes one unit in the site store. Once the budget is spent, a page's undecided links are left unfollowed — its saved decisions still apply — and the page counts `filterLimited`; its page record keeps its links as absent, so the next run fetches it in full. A replica that crashes after taking under-spends the budget; it is never over-spent, however long a run is paused. Two replicas may judge one new link at once.

## Failure

A filter that fails dead-letters its page at once as `ERR_CRAWL_LINK_FILTER_FAILED`, with no retry and no decision saved: the page's handler has already run and its write stays, the page's links are not followed, and the next run works the page again — so key the handler's writes by `page.url` or `page.id`. The run's failure group names the filter's error code (`causeCode`), and its examples carry the filter's own display message when it gave one.

## Counts

| Count | Meaning |
| --- | --- |
| `filterCalls` | Budget units spent: calls made. |
| `filterCacheHits` | Offered links answered from a saved decision. |
| `filterLimited` | Pages whose undecided links a spent budget left unfollowed. |
| `linksFollowed` | Links the whole chain kept, before the frontier's dedupe. |

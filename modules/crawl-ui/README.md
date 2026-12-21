# crawl-ui

Screens and JSON routes managing the websites a `crawl` crawler crawls, from an application that holds none of the crawler's secrets.

- `CrawlUi.Admin` — a composite: every site with whether it is enabled or declared, why it needs review, the run in progress and the last run's pages crawled, links followed, filter calls, cache hits and failed pages, with start, enable, disable and delete; a form adding a site; and for the site chosen — kept in the page's address — its state and failures, an editor of its settings, link rules, page types and extraction fields, its revisions, runs with their failures, files with a type filter, previews and proposals. Sites declared in a manifest are read-only.
- `CrawlUi.SitePatchEntry` — the shape of a site's merge patch, every member of its definition but `name` optional or `null`, for an application sending one.
- `CrawlUi.Api` — the JSON routes the screens read and write, mounted on an `Http.Server` over any crawler: sites paged and read with their latest revision as the ETag, created, merge-patched and deleted under it, activated, enabled, disabled and started; runs, revisions and files per site; previews and proposals queued for the crawler's workers; and the crawler's keys as option lists. Failures are problems whose `detail` is the crawl's message in the request's language.

Imports `crawl`, `ui`, `http-server`, `data-model`, `html` and `i18n`; no core module imports it.

Docs: [the screens](docs/admin.md), [API routes](docs/api.md), [mounting](docs/mounting.md).

# crawl-ui

Screens and JSON routes managing the websites a `crawl` crawler crawls, from an application that holds none of the crawler's secrets.

- `CrawlUi.SiteManager` — every screen as one router to mount: the list at `/`, the form at `/-/new` and a site at `/{site}`, linked to each other wherever it is mounted.
- `CrawlUi.SiteList` — every site with its last run, and buttons to start, enable, disable and delete one; a create button and a press on a site open your pages.
- `CrawlUi.SiteCreate` — the short form adding a site from its name, start addresses and schedule, usually opened in a drawer.
- `CrawlUi.SiteDetail` — one site a tab at a time: state and failures, a form editing its settings, seed addresses and requests, link rules and page types reading HTML, JSON or XML (keeping its `render` as saved), runs, revisions, files, previews and proposals. Sites declared in a manifest are read-only.
- `CrawlUi.SitePatchEntry` — the shape of a site's merge patch, every member of its definition but `name` optional or `null`, for an application sending one.
- `CrawlUi.Api` — the JSON routes the screens read and write, mounted on an `Http.Server` over any crawler: sites paged and read with their latest revision as the ETag, created, merge-patched and deleted under it, activated, enabled, disabled and started; runs, revisions and files per site; previews and proposals queued for the crawler's workers; and the crawler's keys as option lists. Failures are problems whose `detail` is the crawl's message in the request's language.

Imports `crawl`, `ui`, `http-server`, `data-model`, `html`, `json`, `xml` and `i18n`; no core module imports it.

Docs: [the screens](docs/admin.md), [API routes](docs/api.md), [mounting](docs/mounting.md).

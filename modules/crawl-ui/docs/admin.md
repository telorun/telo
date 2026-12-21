# The crawl manager

`CrawlUi.Admin` draws a crawl manager on a page. `api` names the
`CrawlUi.Api` it reads and writes, mounted at `basePath`
([mounting](mounting.md)):

```yaml
kind: CrawlUi.Api
metadata: { name: crawlApi }
crawler: !ref crawler
---
kind: Ui.Page
metadata: { name: sitesPage }
path: /sites
title: Sites
children:
  - type: composite
    ref: { kind: CrawlUi.Admin, api: !ref crawlApi, basePath: /api/crawl }
```

From top to bottom:

- **Sites** — every site with whether it is enabled or declared in a manifest,
  why it needs review, its latest revision, when its current run started, the
  last run's outcome and finish, and that run's pages crawled, links followed,
  filter calls, filter cache hits and failed pages, read again every 30 s.
  Each row offers **Start run**, **Enable**, **Disable** — each pressable only
  where it applies, saying why otherwise — and delete.
- **New site** — a form saving a site as a draft revision: its name, seeds,
  scope, depth and page limits, politeness, link rules (the link selector, the
  follow condition, the link filter chosen from the crawler's keys and the
  filter calls a run may make), credential and client chosen from the
  crawler's keys, schedule, page types and review threshold. Page types are
  rows added, removed and reordered, each with its name, what it matches, its
  extraction and the handler chosen from the crawler's handlers. An
  extraction's fields are named rows too — each with its selector, what it
  reads, the attribute (shown when it reads `attr` or `url`), whether it
  repeats or may be missing — and a field's own nested fields one level
  further; deeper nesting is kept as read. The form starts again empty after
  each save.
- **The chosen site** — a form choosing the site, and of it a revision, a run
  and a proposal, each picked from the site's own. The choice is kept in the
  page's address, so a reload or a shared link shows the same.

Under it, tabs over the chosen site, the chosen tab kept in the address too:

| Tab | Shows |
| --- | --- |
| Overview | whether it is enabled and declared, its active and latest revisions, why it needs review, each problem of its configuration, the current and last run's counts and failures with their examples, and **Activate latest**; read again every 5 s |
| Edit | the site's settings, link rules, page types and extraction fields as the latest revision holds them, saved as a merge patch under the revision read, so a save after another is refused; a declared site is not edited here |
| Revisions | the revisions with who saved them and when, each with **Activate**, and the definition of the revision chosen above (the latest when none is) |
| Runs | the runs, and the counts and failures of the run chosen above, every 5 s |
| Files | the files the site links to, gone ones included, filtered by top-level type, media type and whether they still answer |
| Preview | a form trying the latest revision on a number of pages or the pages given first, and the newest preview's problems and pages, every 5 s |
| Propose | a form asking a proposer for a definition of a site — the proposer, the site's name, seeds, page limit and schedule, instructions and the handlers a page type may use — the site's proposals, and the pages the chosen proposal was verified on, every 5 s |

A failure — a refused save, a disabled site, a site a running application
declares — is shown where the press was made, in the words the API answers.

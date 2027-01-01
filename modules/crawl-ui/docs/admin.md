# The crawl manager screens

## The site manager

`CrawlUi.SiteManager` is every screen as one `Ui.Router`: the list of sites at
`/` (titled Crawled sites, its create button opening `/-/new` in a drawer at the
end side, a press on a site opening `/{site}`), the form at `/-/new` (two
segments, so a site may be named `new`) and one site at `/{site}`. `api` names the `CrawlUi.Api` it reads and writes, mounted at
`basePath` ([mounting](mounting.md)).

```yaml
kind: CrawlUi.SiteManager
metadata: { name: sites }
api: !ref crawlApi
basePath: /api/crawl
---
kind: UiReact.App
metadata: { name: app }
title: Sites
theme: !ref UiReact.defaultTheme
router:
  kind: Ui.PageRouter
  pages:
    - { kind: Ui.Page, path: /, title: Home, children: [] }
  mounts:
    - { path: /sites, router: !ref sites }
```

Mount it under any prefix, or give it as the application's `router`; the pages
link to each other by reference, so every link follows the prefix. Reach it
from your own pages with `{ path: !ref sites }`, which opens its list. It offers
no `navigation`, so a navbar links it with a `link` entry rather than a `menu`.
Two instances in one application each link only to their own pages, and a page
of yours at one of its addresses (`/sites/-/new` above) stops the start with
`ERR_UI_PAGE_PATH_DUPLICATE`.

## The screens on their own

`SiteList`, `SiteCreate` and `SiteDetail` stay exported, one composite each, for
an application laying the pages out itself. Put each on a `Ui.Page` of a router
and say which pages the buttons open; the new-site form opens in a drawer
because the press that opens its page says so.

```yaml
kind: CrawlUi.Api
metadata: { name: crawlApi }
crawler: !ref crawler
---
kind: Ui.Page
metadata: { name: sitesPage }
path: /
title: Sites
children:
  - kind: CrawlUi.SiteList
    api: !ref crawlApi
    basePath: /api/crawl
    create:
      label: New site
      to: { kind: Ui.OpenPage, page: !ref newSitePage, surface: { kind: Ui.Drawer, side: end } }
    press:
      label: Open the site
      to: { kind: Ui.Navigate, href: { path: !ref sitePage, pathParams: { site: !cel "row.name" } } }
---
kind: Ui.Page
metadata: { name: newSitePage }
path: /new-site
title: New site
children:
  - { kind: Ui.Text, text: New site, style: title }
  - { kind: CrawlUi.SiteCreate, api: !ref crawlApi, basePath: /api/crawl }
---
kind: Ui.Page
metadata: { name: sitePage }
path: /sites/{site}
title: Site
children:
  - kind: CrawlUi.SiteDetail
    api: !ref crawlApi
    basePath: /api/crawl
```

Hold all three pages in the application's router. `SiteDetail` reads the
site's name from the `{site}` variable of its page's path, so a page without it
is refused by `telo check`. Never put the new-site page one segment beside `{site}` (`/sites/new`), where it would hide a site of that name; `/new-site` above and `/sites/-/new` are both safe.

Every screen, and every tab of a site, opens with a short note saying what it
shows and what can be done there, so your pages need only add what is particular
to your application — what each of your handlers does with a page, for example.
`SiteList` and `SiteDetail` draw their page's title (a `Ui.Text` of style
`title`), so the pages above holding them write none; `SiteCreate` draws none, so
its page writes one.

## Sites

`CrawlUi.SiteList` draws every site with whether it is enabled or declared in a
manifest, why it needs review, when its current run started, the last run's
outcome and finish, and that run's pages crawled and failed pages, read again
every 30 s. Each row offers **Start run**, **Enable**, **Disable** — each
pressable only where it applies, saying why otherwise — and delete.

| Key | | |
| --- | --- | --- |
| `create` | optional | the button adding a site: a [press](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/), `{ to, label }`; omitted, no button |
| `press` | optional | what pressing a site does: a press over `row.name`; omitted, nothing |

## A new site

`CrawlUi.SiteCreate` is a form asking only what a site cannot do without: its
name, its start addresses and how often to run. Saving stores a draft revision
and closes the drawer it was opened in. Everything else is set on the site's
**Manage** tab.

## One site

`CrawlUi.SiteDetail` shows one site a tab at a time, the chosen tab kept in the
address.

| Tab | Shows |
| --- | --- |
| Overview | whether it is enabled and declared, its active and latest revisions, why it needs review, each problem of its configuration, the current and last run's counts and failures with their examples, and **Activate latest**; read again every 5 s |
| Manage | every setting of the latest revision, to edit ([below](#managing-a-site)); a declared site is not edited here |
| Runs | the runs, and the counts and failures of the run chosen under them, every 5 s |
| Revisions | the revisions with who saved them and when, each with **Activate**, and the definition of the revision chosen under them (the latest when none is) |
| Files | the files the site links to, gone ones included, filtered by top-level type, media type and whether they still answer |
| Preview | a form trying the latest revision on a number of pages, or the addresses and requests given first, and the newest preview's problems and pages, every 5 s: each page with the request it answers, its status, format, page type, record or error, links kept and an excerpt folded under **Show**; a declared site with no saved revision has nothing to try and says so |
| Propose | a form of two boxes — a proposer of the crawler's and, in words, what to collect — proposing for the site being shown, the site's proposals, and the pages the chosen proposal was verified on, every 5 s. The draft keeps the site's start addresses, hosts, page limit, pacing, schedule, sign-in, client, `render`, link filter and review threshold, and may use every handler of the crawler; a site with no saved revision has nothing to propose for and says so |

## Managing a site

A latest revision the crawler cannot read — one saved by another version or
application — opens with its stored values, so what does not fit can be changed
before saving; a page type's extraction of an unknown kind is shown read-only.
The Overview tab lists the problem.

The **Manage** tab holds the site's seeds (start addresses, requests with a
body, sitemaps), scope, depth and page limits,
politeness, link rules (the link selector, the follow condition, the link filter
chosen from the crawler's keys and the filter calls a run may make), credential
and client chosen from the crawler's keys, schedule, page types and review
threshold. A site's `render` has no field and is kept as saved.

A start request is a row of its address, body and content type. The body is
written as JSON: an object or list as it is, plain text in quotes
(`"phrase=budget"`). A crawler whose `savedRequestBodies` is off refuses it, at
the body.

Page types are rows added, removed and reordered, each with its name, what it
matches (address patterns, formats, an element, a condition), **What to read**,
its page links (a CEL list of further requests) and the handler chosen from the
crawler's handlers. **What to read** is chosen as **HTML**, **JSON**, **XML** or
**None**; switching keeps what was typed in each until the form is reset, and
only the chosen one is saved. An extraction's fields are named rows — each with
its CSS selector, JSON Pointer or XPath expression, what it reads, whether it
repeats or may be missing, and for HTML the attribute (shown when it reads
`attr` or `url`); XML also takes its namespace prefixes. An empty JSON Pointer
reads the document, or the item a field is nested under, itself. A field's own nested
fields are drawn one level further; deeper nesting is kept as read.

**Save** sends a merge patch under the revision read, so a save after another is
refused, and posts a notice. It makes a new draft revision; **Activate latest**
on the Overview tab puts it in use.

A failure — a refused save, a disabled site, a site a running application
declares — is shown where the press was made, in the words the API answers.

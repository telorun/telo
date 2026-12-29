# I want to scrape websites on a schedule and manage them from a page

`collect-web-data` crawls three public practice sites and keeps what they list: books from a catalogue, quotes with their authors and tags, and a table of hockey team statistics. The manager pages add and manage sites, start and stop their runs and show what went wrong. Another page searches everything collected.

## What you'll see

**Sites** lists every site with its last run. **New site** opens a short form in a drawer: name, start address and how often to run. Pressing a site opens its own page, a tab at a time (overview, manage, runs, revisions, files, preview, propose), with every setting on **Manage**. On its **Propose** tab, Claude works out a site's page types from a sentence saying what you want. Three sites are there from the first start:

| Site | Where it comes from | What it collects |
| --- | --- | --- |
| `books` | declared in the manifest, so the page cannot edit it | title, price, availability, rating and UPC of each book |
| `quotes` | saved on the first start | each quote with its author and tags |
| `hockey` | saved on the first start | team, year, wins and losses from each table row |

**Records** lists what was collected, one record per book, quote or team, with a search and a filter by site. `/docs` is the API reference.

## Run it

```sh
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/collect-web-data/telo.yaml
```

Nothing else is needed. The app reads `books.toscrape.com`, `quotes.toscrape.com` and `scrapethissite.com`, which are built for practising on, one request a second to each. The first runs take about a minute. The data is kept in SQLite files in the app's durable directory (under `.telo/state` in the workspace). `PORT` changes the port.

Only the **Propose** tab needs a key. Start with it to use that tab:

```sh
ANTHROPIC_API_KEY=sk-ant-... telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/collect-web-data/telo.yaml
```

A proposal sends your sentence and a few of the site's pages to Anthropic. It uses Claude Haiku; `MODEL` names another Claude model.

The app starts its crawler, [`worker.yaml`](worker.yaml), in the background. That is an application of its own, which `telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/collect-web-data/worker.yaml` also runs alone, with no pages.

The manager page asks nobody to sign in and the app listens on every network interface, so anyone who can reach the port can make it fetch an address and ask Claude for a proposal. The crawler connects only to the public internet (`CRAWL_EGRESS` lists where else it may go, `public` by default), so an address on your own network or a metadata endpoint is refused. Starting a proposal costs a model call, so the app starts at most `PROPOSAL_LIMIT` per hour across all visitors (10 by default) and caps each reply at 4096 tokens. **Add authentication before exposing it** beyond a machine you trust.

## Try this

1. Start the app and watch the three sites finish their first run. **Records** fills up. The `hockey` run counts two pages as refused: the site's `robots.txt` disallows its FAQ and lessons. [Test](tests/collects-records.yaml)
2. Press `hockey`, open **Manage**, change **Read as** of the `team` field from text to number and press **Save**. Then press **Activate latest** on **Overview**. The new run fails to read every page of teams and names the field, `rows.team`. The records of the run before are still there. [Test](tests/reports-a-broken-field.yaml)
3. Add a real site: press **New site**, give name `rfc`, start address `https://www.rfc-editor.org/info/rfc9110/` (then Enter), run every `24h`, and press **Save**. Press `rfc`, open **Manage**, set **Only addresses matching** `rfc9110`, **Link depth** 1, **Pages per run** 4, and press **Save**. Press **Activate latest** on **Overview** and open **Files**: the PDF and the text of the RFC are listed. [Test](tests/lists-linked-files.yaml)
4. Disable `hockey` from its row's actions, lower the page limit of `quotes` on its **Manage** tab and activate it, then restart the app. `hockey` stays off, `quotes` keeps your revision, and neither is added a second time. [Test](tests/keeps-your-changes.yaml)
5. With a key set, press `quotes`, open **Propose**, choose `claude`, write `The text of each quote.` and press **Start proposal**. Once it says completed, look at **Manage** and press **Activate latest** on **Overview**. The draft keeps the site's page limit and schedule. [Test](tests/proposes-a-site.yaml)
6. Start more proposals than the hour's allowance: the next one is answered `429` with a `Retry-After` header, whoever asks. The rest of the manager keeps working. [Test](tests/proposes-a-site.yaml)

The tests crawl small copies of these pages that they serve themselves, listing their address in `CRAWL_EGRESS` beside `public`. [One more](tests/live/scrapes-the-real-sites.yaml) runs against the real sites.

## How it works

There are two applications over one set of SQLite files:

| File | What it holds |
| --- | --- |
| `telo.yaml` | the pages and their APIs, and an `App.Instance` starting the worker |
| `worker.yaml` | the crawler, its handlers, the sites and a `Crawl.Worker` |
| `records.yaml` | the table of collected records, which both import |

The worker's `Crawl.Crawler` holds what every site shares: where pages wait, where page state and sites are kept, the user agent and the least delay between two requests to a host. One import, `crawl-sqlite`, provides all the storage. A `Crawl.Worker` starts each site when it is due and works its pages. The pages' application has a `Crawl.RemoteCrawler` of the same name instead: it saves, starts and reads sites through the store, holding none of the handlers.

A site is described by its seeds, its scope, its depth and page limits and its page types. A page type says which pages it matches, what to extract from them, and which handler gets the result. `books` is a `Crawl.Site` written in the manifest, and its handler names the fields it takes, so `telo check` refuses an extraction that does not produce them.

`quotes` and `hockey` are saved at run time with `Crawl.SaveSite`, which judges a definition as `telo check` judges a declared one, then made current with `Crawl.ActivateSite`. A saved site names its handler by key. The crawler offers two: `page` stores one record per page, and `rows` stores one per element of the page's `rows` field. So a new site needs no code: add it, then on **Manage** add a page type and choose the handler. For a list of quotes, set **Page has element** to `.quote`, add a field keyed `rows` with **Selector** `.quote` and **Every match** ticked, nest in it a field keyed `text` with **Selector** `.text` read as text, and choose `rows`.

`CrawlUi.Api` serves the manager's routes over that remote crawler. Each screen over them is its own kind on its own page: `CrawlUi.SiteList`, `SiteCreate` and `SiteDetail`; the new-site form opens in a drawer because the press that opens its page says so. **Records** is a `CrudUi.Admin` over the table the handlers write.

The proposal allowance is one `RateLimit.Guard` under a single key, run by the `/api/crawl` mount's guard before a request's body is read. It counts every `POST` except those that ask no model (saving, activating, enabling, disabling, running and previewing a site, and reading JSON), whose paths it matches whole: a request reaches the guard with its path as the client wrote it, so naming the free routes leaves no spelling of a proposal uncounted. Its counters live in the process, and the guard is not atomic across concurrent requests, so the cap is a bound, not an exact count. The crawler's fetch client lists `egress`, so every connection it opens, redirects included, is judged against the list.

## Change it

- Make `books` take the price as a number: change both the field's `type` and the handler's `record`. The page shows `£51.77`, so every book then fails extraction until the field is text again.
- Change `schedule.every` to crawl more often. A later run asks the server whether each page changed, and skips the handler for one the server says did not.
- Propose with another provider's model: give the `CrawlAi.SiteProposer` under `proposers` in `worker.yaml` an `openai` chat model, or list a second proposer beside `claude`; each appears on the **Propose** tab.
- Let the crawler reach a site on your network: add its host or range to `CRAWL_EGRESS`, such as `[public, intranet.acme.example]`.
- Require a sign-in: give the `/api/crawl` and `/api/items` mounts `authentication:` and `authorization:`.
- Keep a crawler that hangs or crashes from taking the pages with it: give the `App.Instance` `isolation: process`.
- Move to PostgreSQL: import `crawl-postgres` and `postgres` instead of the SQLite modules, and rewrite the two SQLite expressions in the handlers, `strftime` and `json_each`.

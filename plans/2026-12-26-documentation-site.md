---
status: draft
priority: high
depends-on: []
packages: [docs, pages, scripts, apps/hub-web, ide/vscode, .github, telorun/platform, telorun/docs, telorun/website]
refinement: ready
---

# Documentation site, landing page, Ask assistant and documentation MCP server

## Problem

- **The documentation covers more than one product and one repository.** The platform's pages (Studio, self-hosting, machines, Kubernetes, scale to zero; about 2,900 lines) are not published anywhere. The site links to four of them on GitHub at `main`, whatever version the reader runs.
- **One feature is spread over several sections.** The sidebar follows the reader's stage, so releasing is in Learn, in Extend and on the CLI page, needs are in Learn and Extend, and logging is in Learn, Build and Reference. `telo release` works in a project with no Telo in it, and a reader learns that in the second-to-last section of its guide.
- **The site is hard to use.** Every page shows a sidebar of about 80 entries. There is no search. Manifests are coloured but cannot be explored, and a page often opens with rules before an example.
- **Links break silently.** `telo.run/docs/guides/logging`, `/docs/extend/text-records`, `/docs/reference/diagnostics` and `/guides/versioning-and-releases` answer 404, and published module artifacts, which cannot be changed, link to them. GitHub Pages cannot answer a permanent redirect. About 368 links in 49 published pages start with `/`: they lead nowhere on GitHub and no check reads them.
- **The landing page can only change with a telo release**, because one build serves both.

## Constraints

- the docs must be good UX, with manifest formatted/colored like today and even more like search and AI agent to ask about docs, because current site is boring
- both docs and website need to be SEO friendly
- All pages rendered to static html

## Surface

**Added**

Addresses:
- `docs.telo.run` — the documentation; `docs.telo.run/next/` — the documentation of an open release candidate.
- `docs.telo.run/release/…` — the Release tab.
- `docs.telo.run/llms.txt`, `/llms-full.txt`, `/cel.md`, `/examples.md` and a `.md` companion of every page, each also under `/next/`.
- `docs.telo.run/sitemap.xml` and `/robots.txt` — the documentation's own; `telo.run` keeps its two, now for its four pages.
- `ask.telo.run` — the assistant: `POST /answers` with `{ question, history, page, telo }`, answered as an event stream of `text-delta`, `manifest`, `manifest-withheld`, `sources`, `done` and `error`.
- `ERR_QUESTIONS_THROTTLED` (429) and `ERR_ASSISTANT_UNAVAILABLE` (503, or inside `error`) — the assistant's refusals.
- `https://mcp.telo.run` — the documentation's MCP server.

Repositories and files:
- `telorun/docs` — new (MIT): merges the pages of telo and the platform into the documentation, and holds the application behind Ask and the MCP server.
- `telorun/website` — new (MIT): the landing page and its three audience pages.
- `sources.yaml` in the docs repository — the released versions the documentation is built from.
- `navigation.yaml` in the docs repository — each `tab` with its `groups` (`label`, `collapsed`, `pages`), and each page as `{ label, page, address }`.
- `redirects.yaml` in both new repositories — old addresses and where they lead.
- `ghcr.io/telorun/docs-server` and `oci://ghcr.io/telorun/charts/docs-server` — the image and chart of the application that serves `ask.telo.run` and `mcp.telo.run`.

Commands:
- `pnpm run docs` in telo and in platform — opens the documentation with the checkout's own pages.
- `pnpm run generate:docs` in telo — writes the three derived pages; with `--check` it fails when one is stale.
- `pnpm run dev`, `pnpm run build` and `pnpm run check:addresses` in the docs repository; `dev` and `build` take `--source <name>=<directory>`.
- `pnpm run dev`, `pnpm run build` and `pnpm run check:addresses` in the website.
- `ASK_URL` in the docs repository — where `dev` and `build` send Ask's questions. `build` uses `https://ask.telo.run`, and an empty value hides Ask. `dev` hides Ask unless it is set.
- `TELO_RUN_LIVE` — a repository variable of the website. Its deploy runs only once this is `true`, because a deploy takes `telo.run` over at once.

MCP server:
- `search_documentation` with `{ query, telo }` — finds the pages, sections and standard library kinds that answer a question, or the entry of an exact code or command.
- `get_documentation` with `{ url, part }` — returns the page, section or kind at an address as Markdown. `part` reads on in a section too long for one answer.
- `MANIFEST_NOT_CHECKED` — in `manifest-withheld`, when the manifest could not be given to `telo check`, for example because it imports something the documentation does not list.

Settings of `docs-server`:
- `ANTHROPIC_API_KEY` — required.
- `MODEL_ENDPOINT`, `TRUSTED_PROXY_HOPS` and `PORT` — optional.
- `DATA_DIR` — where the index and CLIs are, by default `data`; only tests change it.
- Chart values: `model.apiKey.existingSecret` (`name`, and `key`, by default `ANTHROPIC_API_KEY`) and `trustedProxyHops`, both required; `httpRoute`, `image` and `resources` as in the hub's chart. There is no `ingress`.

**Changed**
- `telo.run` — the landing page, `/for-developers`, `/for-teams` and `/for-ai` only. Every documentation address answers 301 to `docs.telo.run`.
- `telo.run/llms.txt`, `/llms-full.txt`, `/cel.md`, `/examples.md` — 301 to the same file on `docs.telo.run`.
- `telo.run/install.sh`, `/install.ps1` — 301 to `telo.sh/install.sh`, `/install.ps1`.
- The addresses listed under [Navigation and addresses](#navigation-and-addresses).
- `docs/cel-reference.md`, `docs/reference/standard-library.md` and `examples/INDEX.md` — committed instead of written by the site build.
- `check:links` — admits links to the platform's pages at `main`, and refuses a link starting with `/` or to a heading that does not exist.
- `check:docs` — reads every Markdown page outside `modules/`, `plans/` and changelogs, instead of the ones in `pages/sidebars.ts`.
- The hub website's header and footer, and the VS Code and root READMEs, name the new addresses.
- `/build/coding-agents` — names the documentation's MCP server beside the hub's.

**Removed**
- `pages/`, `.github/workflows/pages.yml` and `scripts/release-site.mjs` in telo.
- `site-root.tar.gz` and `site-next.tar.gz` on telo's GitHub Releases.
- The `slug:` line in the pages under `docs/`.

## Vocabulary

None.

## Impact

**Performance:** None.
**Complexity:** two more repositories (the documentation, a static site that draws its own graphs, with its address check and search records; and a landing page of four static pages), one more service to run in the cluster (Ask and the MCP server in one application, one replica, with a model bill capped at the provider), and a set of assistant questions; Docusaurus, its four plugins and the release-coupled site deploy go away.

## Solution

### Architecture

```text
 telorun/telo              telorun/platform
 docs/*.md, READMEs        docs/*.md
       │ release tag             │ release tag
       └───────────┬─────────────┘
                   ▼
 telorun/docs                                      telorun/website
 one build reads the pages at the pinned tags      landing page, 3 audience pages
       │                                                 │
       ├── site: static HTML ──► Cloudflare              └──► Cloudflare
       │                         docs.telo.run  ◄─ links ──   telo.run
       │                                          redirects
       └── search index ──► docs-server image ──► cluster
                                                  ├── ask.telo.run   (panel on docs.telo.run)
                                                  └── mcp.telo.run   (coding agents)
```

Everything that is served:

| Address | What it is | Repository and folder | Runs on | Delivered as | Needs |
|---|---|---|---|---|---|
| `telo.run` | Landing page, `/for-developers`, `/for-teams`, `/for-ai`, redirects from the old documentation addresses | `telorun/website` | Cloudflare | static files | a Cloudflare token |
| `docs.telo.run` | The documentation and its search | `telorun/docs`, `site/` | Cloudflare | static files | a Cloudflare token |
| `ask.telo.run` | The assistant, on Telo's own agent `AI.AgentStream` | `telorun/docs`, `docs-server/` | cluster | image and chart `docs-server` | the Anthropic key |
| `mcp.telo.run` | The documentation's MCP server | `telorun/docs`, `docs-server/`, the same application | cluster | the same image and chart | nothing |
| `hub.telo.run`, `telo.sh/mcp` | The hub and its MCP server for modules | `telorun/telo`, `apps/hub/` | cluster | as today | unchanged by this plan |

The two new repositories:

```text
telorun/docs
  sources.yaml        released versions of telo and the platform to read
  navigation.yaml     the menu and every page's address
  redirects.yaml      addresses that went away on docs.telo.run
  site/               the static site: React Router, design, explorer, search, Ask panel
  docs-server/        the Telo application behind Ask and the MCP server
    telo.yaml
    tests/
    questions/        the fixed questions for the assistant
    chart/

telorun/website
  redirects.yaml      old documentation addresses on telo.run
  site/               the four pages
```

What stays where it is: the Markdown pages in telo and the platform, each with `pnpm run docs` to open them, and the hub with its three guides in `apps/hub/guides/`. No Markdown page lives in `telorun/docs`, apart from its README.

### Who owns what

Pages stay beside the code they describe, so a feature and its documentation remain one pull request.

| Repository | Owns |
|---|---|
| telo | Language, CLI, release, packaging, extending and reference pages |
| platform | Studio, self-hosting, machines, Kubernetes, scale to zero, its environment variables |
| docs (new) | Merging the pages: navigation, addresses, design, docs home, search, its redirects, the pins, the assistant and the MCP server |
| website (new) | The landing page, `/for-developers`, `/for-teams`, `/for-ai`, and the redirects from today's documentation addresses on `telo.run` |

The docs repository depends on telo and platform. Neither depends on it: no check in them reads its navigation, and no release step names it. Only their preview command starts it. The website depends on none of them and only links to `docs.telo.run`, so the two new sites build and deploy apart.

**The navigation decides what is published.** `navigation.yaml` names a page as `<source>:<path>`, and a page is on the site when it is listed there. While a candidate moves a page, its address may be listed twice, with the old and the new path, and each version shows the one it has. The docs build fails on what a reader would hit: a listed page that no pinned version has, a link to nothing, or a lost address. A release that moves or deletes a page therefore fails its pin pull request, which names the page. The maintainer corrects the navigation and adds a redirect there, and the previous documentation keeps serving meanwhile.

Links inside a source are relative Markdown links. A link to the other source is its `github.com/…/blob/main/…` address, which works on GitHub. The docs build turns either into the page's address, or, when the file is not in the navigation, into its address on GitHub at the pinned release. telo commits its three derived pages (examples index, CEL reference, standard library index), written by `generate:docs`. Each is written sorted, one entry a line, so two pull requests that add different entries merge cleanly. The examples index links to an example's tests instead of copying them.

### Navigation and addresses

Six tabs, each with its own sidebar. Every address is written in the navigation, never derived from a label or a file path, so reordering the navigation later changes no address. A page whose tab does not change keeps its address. In this table, an address in the last column replaces the one the page has today.

| Tab | Holds | Addresses that change |
|---|---|---|
| **Learn** | Docs home; quickstart, first HTTP API, examples; how Telo works, `!ref` and `!cel`, catching errors early, libraries, glossary; what you get, compared to low-code, coming from elsewhere, licensing | none; the docs home is `docs.telo.run/`, and `/examples` stays |
| **Build** | Overview. *Capabilities*: HTTP APIs (new), user interfaces, databases, composing behaviour, durable execution, crawling. *Configure*: configuration, choosing by configuration, declaring and providing needs, embedding files. *Test and observe*: testing, tests with real services, logging, tracing, metrics. *Tools*: Studio, VS Code, editing against a telo version, coding agents, style guide | from `/learn/` to `/build/`: `talking-to-a-database`, `composing-behaviour`, `durable-execution`, `crawling-websites`, `configuration`, `choosing-by-configuration`, `declaring-a-need`, `providing-needs`, `embedding-files`, `editor-telo-version`, `style-guide`; `/learn/build-ui` to `/build/user-interfaces`; `/learn/logging-basics` becomes part of `/build/logging` |
| **Release** | Overview, units and ecosystems, describing a change, reading a plan, release candidates, in CI. *Reference*: commands, the ledger, the workspace file. *Telo modules*: releasing modules, runtime requirements | `/learn/versioning-and-releases` to `/release`; `/learn/workspaces` to `/release/workspace-file`; `/extend/releasing-modules` to `/release/modules`, split with `/release/commands` and `/release/ledger`; `/extend/declaring-runtime-requirements` to `/release/runtime-requirements` |
| **Deploy** | Overview, sharing a local run. *Package*: package an application, distribute it, Docker image, AWS Lambda. *Host it yourself*: self-hosting, machines without Docker, Kubernetes, scale to zero, deploy from CI. *Operate*: production, upgrades, security | from `/learn/` to `/deploy/`: `sharing-a-local-run`, `packaging-an-app`, `distributing-an-application` |
| **Extend** | *Start*: overview, authoring a module, designing a library, Node.js SDK, Rust SDK. *Shape a kind*: templated definitions, inheritance, step bodies, CEL functions. *Check it*: resource rules, referrer rules, execution zones, repeat safety. *Compose and ship*: resource inputs, need types, need provisioners, native files, browser entries, migrations. *Advanced*, closed by default: the remaining pages | none |
| **Reference** | Telo CLI, standard library, CEL functions, diagnostics, environment variables (telo's and the platform's, one page each), benchmarks; kernel concepts, specifications, authoring primer | `/learn/telo-cli` to `/reference/cli`; `/build/authoring-primer` to `/reference/authoring-primer` |

The Release overview starts from `@telorun/release` in a project without Telo, and nothing before *Telo modules* assumes the reader knows what a manifest is.

Each guide opens the same way: a one-line summary, a short introduction, then a working example or a diagram. Rules come after it. The pages of Learn, Build and Release are rewritten to this opening, most of them after the switch. The other tabs keep their text.

### What the reader gets

The look is the hub's: its colours, typeface and light and dark themes. The docs repository and the website each own a copy, because a shared package would be a release unit for a few dozen values. Highlighting stays on Shiki with the VS Code Telo grammar.

The visual reference is the [docs prototype](https://claude.ai/artifact/45QpZKGYXPyegjeehMJUoP): the docs home, HTTP APIs, composing behaviour, databases, testing, the Release overview, search and the Ask panel. Where it differs from this plan, the plan wins. It does not show the switch between the two graphs, the `/next/` marker, the version line of a platform page, or the Ask panel when it is unavailable or withholds a manifest. Its switch that shows a mistake in a manifest is not built.

- **Manifests that can be explored.** Every complete manifest on a page, one whose first document is a `Telo.Application` or a `Telo.Library`, is explorable, with nothing written in the Markdown. What the engine cannot resolve, such as an import of a file the page does not show, has no description, and the rest of the manifest still works. Selecting a kind, field, reference or expression shows its description and type. A graph sits beside it, and the two highlight together. The data is made at build time, so the reader downloads no analyzer. It works by keyboard and touch.
- **Two graphs.** *Resources* shows what refers to what. *Steps* shows a step body: the steps in order, branches and loops with their conditions, `try` with its `catch` and `finally`, and what each step calls. A step whose target has steps of its own links to them. Both are views of the module graph telo's engine already gives editors, so any kind that declares a step body is drawn, including one from another module, and the site names no kind. The site owns the drawing and the choice of view. A page opens on the graph that leaves less of its manifest out, and on Resources when they tie: a workflow or a test opens on Steps, an API with a short handler on Resources. One control switches between them, and it is absent when there are no steps.
- **Request and answer.** A `bash` block followed directly by a `json`, `text`, `console` or unlabelled block is drawn as one panel. Several pairs in a row become one panel with a choice of requests. The Release overview's plan is such a pair: the command and the plan it prints, reasons included. Both panels are read from the page, so any guide can have them. Only the benchmark charts belong to one page.
- **Search.** Ctrl K searches pages, standard library kinds, CLI commands and diagnostic codes, using Pagefind and no server. A query that is exactly a code, kind or command is looked up by name first, so its own entry is always the first result.
- **Ask.** A header button and a button on each manifest open the assistant's panel. Nothing floats over the text: on a wide screen the panel stands beside the page, and on a narrow one it is a view of its own. A manifest's button names the manifest in the question and sends the address of its section, and the assistant reads it there.
- **Reference tables.** A two-column table whose first column is all code, such as commands or settings, is drawn as a list: each on its own line with its description below.
- **Versions.** A telo page shows its telo version. `@<version>` in an example is printed as the version that module has in the release the page comes from. A platform page shows one line with the versions of the control plane, Studio and the Studio server, because pages such as self-hosting span all three. `/next/` shows which release it previews and is not indexed by search engines. The footer of a platform page states the platform's licence.

### Landing page

The visual reference is the [landing page prototype](https://claude.ai/artifact/Sx9rt1ycSUsh4GqeChsYBG), with the same rule. Its expenses app passes `telo check` with one `DURABLE_CONTRACT_REQUIRED` warning, which is resolved before the manifest is used. It also shows `/for-developers`, `/for-teams` and `/for-ai`, each built around real output of that app: what `telo describe` prints, a two-line change request, and an assistant correcting a mistake `telo check` reports. In the prototype they are views of one page; on the site each is a page at its own address.

`telo.run` has its own header (How it works, Docs, Modules, Studio, Get started) and no sidebar. Its centrepiece is a manifest that grows as the reader scrolls: first an API, then a table screen, then a workflow that continues after a crash. What each part does appears beside it. The three steps are readable as plain sections without scripts and with reduced motion. The manifests are complete ones and name exact module versions, so what a reader copies keeps working whatever is released later. They change only when the page is edited.

The first screen says, and a band of its own after the manifest shows, that **an app does not need a platform to run**: `telo package` makes it one file that starts with no Telo, no Node.js and no network. The band prints that run of the same app, with the file's real size and the start command it needs. The page never says there is no platform to install, because the control plane is one. It offers the control plane as the choice for deploying and managing many apps on servers of one's own, and Studio as an editor that opens in the browser.

The content of today's landing page and of `/for-developers`, `/for-teams` and `/for-ai` carries over, and every card on `/for-developers` keeps its entry in the benefits ledger.

### Search engines

Every page of both sites is rendered to static HTML when the site is built, and that HTML holds everything there is to read: the text, whole manifests, answers, closed questions and the sidebar's links. Scripts only add behaviour to it. Navigation is ordinary links, and an address that does not exist answers with status 404.

- **Title and description.** Each page has one `h1` and its own title and description. The description is the page's `description:`, or its first paragraph when it has none, as in a README, so a page never fails the build for it.
- **One address per text.** Each page names itself as canonical. A page under `/next/` is `noindex`. The `.md` companions and the agent files answer with `X-Robots-Tag: noindex`, set in Cloudflare's headers file, so they stay readable to assistants and never compete with the page.
- **Sitemaps.** Both sites must have one, at `/sitemap.xml`, named in that host's `robots.txt` and submitted to the search engines at the switch. Every build generates it from the pages it renders, so a new page is in it without anyone adding it. It gives each page's canonical address and the date the page last changed in its repository, and leaves out redirects and `noindex` pages.
- **Sharing and breadcrumbs.** Every page has Open Graph tags with an image, and a documentation page has breadcrumb data, as today.
- **Speed.** Fonts are served from the same host, images and graphs reserve their space, and the scripts of the explorer, search and Ask load after the text.

The prototypes draw parts of their pages with scripts. The sites do not.

### Previewing before a merge

`pnpm run docs` in telo, or in the platform, opens the real documentation with that checkout's pages, uncommitted changes included. An edit to a page shows on save. The command starts the docs repository from the checkout beside the one being edited, and says how to get it when there is none.

It is a short way to `pnpm run dev` in the docs repository, which takes telo and platform from the checkouts beside it and a source with no checkout from its pin. `--source <name>=<directory>` points at another directory, and `pnpm run docs` passes its own, so it also works in a worktree. The explorer uses the checkout's own engine, which `dev` builds when it starts, so a field added in the same branch is understood.

The preview never stops on a problem. It also opens a changed page the navigation does not list yet, at an address the terminal prints, so a new page can be read before it has a place. A link to nothing is a banner on the page concerned and a line in the terminal. `pnpm run build` with the same `--source` options fails exactly where CI would. Search works in the preview too, some seconds after a save. Ask is hidden in `dev` unless `ASK_URL` names a running `docs-server`, to which the preview forwards the questions.

### How a release reaches the site

The site reads published releases and builds nothing from telo or the platform. `sources.yaml` holds versions. For each telo version the site takes the pages from the release's tag, and hover text and graphs from that version's published engine, `@telorun/language-server`. That is the engine VS Code and Studio already load per version, over the same protocol, so an ordinary change to the graph needs no change in the site, and `/` and `/next/` are each read by their own version.

`current` is telo's newest published final release. `next` follows candidates too, and `/next/` is built only while it is a candidate of a version later than `current`. The platform is pinned by its Studio server alone. Its payload holds the version files of the control plane, the agent and Studio, so `telo release` releases it whenever one of them is released, also for a change to only a chart, the Compose file or an install script. Its newest tag is therefore the newest state of the platform, and the other programs' versions are read from the release ledger at that tag. A page is what a release says, so a docs-only fix waits for the next release, in telo and in the platform. One that cannot wait ships in telo's next patch release, or in the platform with a release fragment on the Studio server.

Renovate, which both repositories already run, checks hourly and opens a pull request that changes only `sources.yaml`. The docs repository has its own configuration for this file: no waiting age, no weekly schedule, 0.x minors allowed, and candidates for `next` only. The full build is its required check, and a green one merges itself. When it fails, Renovate assigns the maintainer and the previous documentation keeps serving. Every merge to the docs repository's `main` builds and deploys the documentation. The website reads no release: a merge to its own `main` deploys the landing page.

### Serving

Both sites are static files on Cloudflare Workers static assets, as two deployments with no Worker code, each with a table of permanent redirects. This needs the custom domains `docs.telo.run` and `telo.run`, and in each repository one Cloudflare token limited to its own deployment, in an environment that admits `main` alone. Only `docs-server` runs in the cluster.

### Redirects

Each repository holds the redirects of its own host.

- **`telo.run`, in the website.** Today's documentation addresses are on this host, and no new one will ever be, so the list is written once, at the switch: the 121 addresses of today's sitemap, their `.md` companions, the four agent files, and every `telo.run` link found in a published module version. Each leads to that page on `docs.telo.run`. Addresses that are already dead and that published modules use are repaired this way: `telo.run/docs/guides/logging` leads to the logging page, and `/reference/std/<module>` to the module on the hub. Every line is requested once at the switch.
- **`docs.telo.run`, in the docs repository.** The host is new, so its list starts empty and gains a line whenever an address goes. `check:addresses` compares the navigation and `redirects.yaml` with the merge base and refuses an address that no longer answers. It then serves the built site with Cloudflare's local runtime and requests each address: it must answer 200, or one 301 that leads straight to a 200.
- **A page that moves after the switch** takes two redirects from an old `telo.run` address, one on each host.
- **Split pages.** A server never sees the heading in an address. A line in `redirects.yaml` may name a heading, and the page that stays at the old address forwards it.
- **`telo.run/next/…`** answers 301 to `docs.telo.run/next/…`. With no candidate open, that answers 302 to the current page, because the next candidate brings the address back.
- **`/schemas/…` and `/sbom`** stay 404. They are identifiers, not pages. There is no catch-all redirect, because it would hide a missing one.

### The assistant

`docs-server`, a Telo application in `telorun/docs`, built from published modules and called by the docs' own panel. The answers come from the standard library's agent, `AI.AgentStream`: the application has no agent loop and no model client of its own. The same application serves the MCP server, and both use the same two operations to search and read the documentation. The agent is given the page and version the reader is on, so the model does not choose the version.

- **Finding answers.** The site build writes one list of records: page sections, standard library kinds, commands and diagnostic codes. Each record has an address of its own; a kind's is its entry on the standard library page. Pagefind's index and the SQLite full-text table of `docs-server` are both built from this list, so they cannot disagree. The table ships in the image, one per telo version in `sources.yaml`, so an answer describes the version being read.
- **Sources.** The links under an answer are the sections the model names, by the addresses its searches and reads returned, in one tool call before it writes the answer. The assistant looks up each title itself and drops an address that was not returned, so the model can never invent a link. When the docs do not cover the question, the answer says so and has no links.
- **Manifests.** The model can show a manifest only through one tool, which runs `telo check` and puts the manifest into the answer at that point when it passes. The panel draws only `bash`, `console` and `json` blocks from the model's prose, and says that an unchecked example was left out in place of any other. The check runs on a scratch directory with a time limit and an explicitly empty environment, so it never sees the provider key. The image holds the CLI and the standard library of every telo version in `sources.yaml`. The model finds each module's complete import line, integrity pin included, in the records, and any other import is refused before the check. Nothing is fetched, and the reader gets a pinned manifest. A failure goes back to the model, which may try again within its six steps. If the last try fails, the answer carries the diagnostic codes, or `MANIFEST_NOT_CHECKED` when the check gave no verdict, and no manifest. One check runs at a time, and a manifest that arrives during another is not checked.
- **Privacy.** Conversations are not stored. The history stays in the browser tab and travels with each question. Logs hold counts, codes and section addresses, never the text of a question.
- **Limits.** 2,000 characters a question, 10 messages of history, a 32 KiB body, 6 model steps, the last of which always answers, 50 questions in any 24 hours per address, 500 in any 24 hours for everyone, and a spend cap on the provider key. The assistant is one replica and counts in memory. A restart clears the counts, and the provider's cap still holds. `TRUSTED_PROXY_HOPS` says how many proxies stand in front, so the count follows the reader's own address. The chart requires the number, because a wrong default would silently make all readers share one count. The answers route accepts a browser request only from `https://docs.telo.run`, so no other site can embed Ask and use up its questions; any other `Origin` is refused as an invalid request.
- **Failures.** An address over its limit gets `ERR_QUESTIONS_THROTTLED`. Everything else that fails before the answer starts is `ERR_ASSISTANT_UNAVAILABLE`, and after it starts the stream ends with one `error` event. Every stream the assistant finishes ends with `done` or `error`. The panel treats a connection that closes without either, as when a new version replaces the pod, as `error`. A question for a telo version the image does not hold is answered from `current`, and the answer says which version it used.
- **Deployment.** One merge builds the image, deploys the site, then publishes the chart, whose version only rises. The cluster's own repository names an open chart range once, with the settings and the key, as it does for the hub, and Flux installs each new chart. The assistant is therefore at most some minutes behind the site and never ahead of it, and nothing is loaded at run time. The new pod is ready before the old one stops, so a release does not interrupt Ask. The chart has no replica count.
- **When it is unavailable** the panel says so, keeps what it already shows and offers search.

A fixed set of real questions, some of which the docs do not answer, runs against the assistant before launch and before a change of model or prompt ships. Each names the section that must be linked, or that none may be. The model and the prompt are written in the assistant's manifest, so changing either is a pull request that runs them, and no setting changes the model.

### Documentation for agents

The documentation has its own MCP server at `https://mcp.telo.run`. `docs-server` serves it from the same index as Ask, so it needs no key, and it keeps working when the site or the model provider does not. The hub's MCP server is a separate one and does not change. The documentation's server names neither the hub nor its tools: for modules published by others it points to `/build/coding-agents`, which lists the servers to connect.

It has two tools, which reach every page, the platform's included:

- **`search_documentation`** returns up to five pages with up to three sections each: title, address and a short excerpt, and the standard library kinds that match. A query that is exactly a code or a command returns that entry first, as on the site. `telo` picks the version, and a version the image does not hold is answered from the current one, which the answer says.
- **`get_documentation`** returns the page at an address, written as a search result or a link gives it. With a `#heading` it returns that section. For a kind it returns the import line with its integrity pin, the description and the fields. An address that has moved is followed. A page over 32 KiB stops after the last whole section that fits and lists the others with their addresses. A single section over that size is read in parts, with `part`. An address that holds nothing is answered with an error the model can act on.

**How an agent starts.** The description of `get_documentation` names the pages to read before each kind of work, because a tool's description reaches the model in every client. The server's instructions open with "Before writing the first file, call `get_documentation` for every page its description names for the work. New to Telo: start with `/learn/first-http-api`."

| Before | Read |
|---|---|
| the first Telo application | `/learn/first-http-api`, `/learn/how-telo-works`; without the `telo` command, `/learn/getting-started` first |
| any screen | `/build/user-interfaces` |
| storing data | `/build/talking-to-a-database` |
| several steps, or work that must survive a crash | `/build/composing-behaviour`, `/build/durable-execution` |
| tests, and tests with a real service | `/build/testing`, `/build/integration-tests` |
| a library | `/extend/design-library` |
| packaging or deploying | `/deploy` |

**Where the text comes from.** The image holds the index, one per telo version in `sources.yaml`, with the redirects of `docs.telo.run`. Nothing is loaded at run time. The three guides the hub serves stay in `apps/hub/guides/`, and the navigation lists them from there, as today's site does.

### Cutover

1. **telo prepares its pages**, while `pages/` still works: `generate:docs`, relative links, the HTTP APIs page, the split of Release, the merged logging page, and printed answers moved from `bash` comments into their own blocks. The version markers move out of `pages/`. Until `pages/` goes, the current site serves the new and split pages. telo releases normally. The platform's pages are ready as they are.
2. **The documentation and the landing page are built**, each in its own repository. The landing page needs nothing from the first step. The documentation is built from that telo release, and work on it can start earlier, against checkouts. `docs.telo.run` serves it unindexed, and every address is requested.
3. **`docs-server` is deployed**, with a DNS record and a certificate for each of its two hosts. If it is late, the Ask panel stays hidden, and the switch does not wait for it.
4. **The switch**, in one sitting: `docs.telo.run` becomes indexed, `TELO_RUN_LIVE` is set so that `telo.run` moves from GitHub Pages to Cloudflare, and both sitemaps are submitted. Pointing `telo.run` back at GitHub Pages undoes it.
5. **Links follow**: root and VS Code READMEs, the hub website's header and footer, module docs, the authoring primer and the issue template. The coding agents page names `https://mcp.telo.run` once it serves.
6. **telo deletes** `pages/`, its workflow, script, tests and publish job, the site parts of `RELEASING.md` and the `slug:` lines, on `main` only. The live release branch keeps its copy until the next cut, and then GitHub Pages is disabled.
7. **The remaining pages of Learn, Build and Release are rewritten** to the common opening, as ordinary telo pull requests. The plan is done when they are written and `docs-server` serves.

The guides that name `pages/` are updated in the same changes: telo's root, examples, CLI and CI guides, and the platform's. `pnpm run docs` is added to both repositories once the docs repository builds.

## Decisions

- **Pages stay in their repositories.** All 160 commits that touched `docs/` in the last three months also changed something outside the docs. Moving the pages to the docs repository would split each into two pull requests that can merge apart, so that repository only merges them.
- **A custom site from ready-made parts** (React Router, Tailwind, Radix, Shiki, Pagefind). Docusaurus is already overridden for code, addresses and file loading. Starlight cannot easily share the hub's React components. Fumadocs is the closest alternative, but its interface would be replaced. A hosted service cannot explore manifests.
- **`docs.telo.run`, not a path on `telo.run`.** It matches `hub.telo.run` and `studio.telo.run`, and lets the landing page change without a release.
- **Two repositories, `docs` and `website`.** The landing page and the documentation have different content and change for different reasons. In one repository, a broken page in a telo release would hold back a landing page change.
- **The site follows releases; a release does not push to the site.** A dispatch can be lost, and a broken site could fail a release. Renovate does the following, because a poller of our own would be a second dependency bot.
- **The site is an editor host.** It reads a version through its published engine instead of building telo. A documentation bundle per release would be a second format for data the protocol already specifies, and the npm libraries make no compatibility promise. Two separate builds would need every navigation fix made twice while a candidate is open.
- **The navigation is the only list of pages.** A second list in telo and the platform would show a new page before anyone placed it and redirect a moved one by itself, at the price of a file and a check in both. A new page waits for one line in the navigation, as it does today.
- **Cloudflare, not the cluster, for the static sites.** They stay up when the cluster does not, and add no gateway listener, certificate or pods. GitHub Pages cannot answer a 301.
- **Static HTML, not pages drawn in the browser.** Many crawlers and most assistants run no scripts, and the ones that do see such pages later. Rendering on a server for each request would give the same HTML and add a server to keep running.
- **No version switcher.** Telo publishes a minor version often and supports the newest, and one switcher cannot describe products released separately.
- **Examples and printed answers are not tested.** Documentation is previewed and read. No telo command reads Markdown, and pages carry no markup for a check.
- **Panels and explorable manifests are recognised from the page's own blocks.** A panel written for one page breaks when another repository edits that page.
- **Which graph opens first is computed.** Following the boot target would open a workflow started by a route on its server, and a word on the fence would be maintained by hand in two repositories.
- **The preview starts from the repository being edited.** Running it from the docs repository would send an author to another repository to see their own page. It is the only place telo or the platform names the docs repository. It does not stop on problems, because a new page always starts without a navigation entry.
- **A link the other repository breaks is found when its release is pinned.** Checking the other repository in every pull request would make one repository's change fail the other's, and the previous documentation keeps serving meanwhile.
- **The check is the only way to show a manifest.** A check the model may choose to run is skipped the one time it matters, and withholding fences from streamed prose would need a parser in the stream. Showing a failed manifest with a warning does not stop a reader from copying it.
- **Full-text search for the assistant, not embeddings or the hub's search.** About 125 pages do not justify an embedding service on every question, and asking the hub would make every answer wait on a second service.
- **The documentation has its own MCP server, and it works without the hub's.** It returns the standard library's kinds itself and names no hub tool, so the hub's server can go one day without a change here.
- **Ask and the MCP server are one application.** They read the same index and change with the same merge. Two would be a second image and chart for the same files. The provider key and the question limits belong to Ask alone, so the MCP tools answer when Ask cannot.
- **Telo's own agent runs the assistant.** `AI.AgentStream` already has the step limit, the tools and the stream. Something it turns out to lack is added to the module, not worked around here.
- **Two tools for every guide, not a tool for each.** Each tool costs context in every connected agent, and the list would grow with every page.
- **Tools, not MCP resources or prompts.** Prompts are offered to the person, and clients show resources to the model unevenly.
- **Two existing pages are the starting guide.** A page written for agents would be a third text about the same basics.
- **`mcp.telo.run`, with no path.** The host already says what it is. The application serves MCP at the root itself, so no gateway rewrite is needed.
- **`docs-server` is delivered as a chart.** Loading its index and CLIs at start would be a second deployment system in the pod, and a rollout triggered from CI would put a cluster credential in a public repository.
- **One replica, counted by question.** Shared counters would add a store, and a new way to be down, for a second replica nobody needs. Cloudflare's rate limits cannot express a day. Only the provider's cap would let one script use up everyone's answers.
- **The assistant does not wait for the cited-answers and embedded-chat plans.** The model says which of the found sections it used and the assistant supplies every address, so it needs neither provider citations nor passage embeddings. A cut-off on search scores cannot replace that: full-text scores are not comparable between questions. It stores no conversation and is framed on no other site. When cited answers ship, the search can mark its sections as sources and the panel does not change, because `sources` already has that plan's shape.
- **The four agent files move with the documentation.** Deployed hubs name them at `telo.run`, and an agent that stops at a redirect to another host has to be given the new address. Serving copies on both hosts would make the website depend on the documentation's build.
- **The rewrite does not hold the switch.** It changes no address and no check, and waiting would keep the dead links and the missing search for readers of every page.

## Verification

- Every address answers 200 or redirects to a 200 on the deployed sites; with no candidate open, `docs.telo.run/next/` answers 302 to the current page. `telo.run/docs/guides/logging` opens the logging page.
- A telo release that moves a listed page fails its pin and names the page. With the navigation corrected and a redirect added in that pull request, it passes.
- Deleting a navigation address without a redirect fails `check:addresses`.
- A pin that brings a page the navigation does not list merges by itself, and a link to that page leads to GitHub at that release.
- The landing page changes and deploys while the documentation's build is broken, and the reverse.
- A platform release that changes only a chart or an install file of the control plane opens one pin pull request, and so does a Studio release. A release that moves both opens one.
- Adding a request with its answer to any guide draws the panel with no change in the docs repository.
- An invented kind that declares a step body is drawn as steps with no change in the docs repository, and the site's graph code holds no kind name.
- The durable execution guide opens on Steps, and the HTTP APIs page on Resources.
- A telo release that adds a member to the graph merges its pin with no change in the docs repository.
- `pnpm run docs` in telo shows an uncommitted edit to a page without a restart, and so does the same command in the platform. With no platform checkout, the platform's pages come from the pin. A page with a broken manifest still opens, and so does a new page the navigation does not list.
- Neither telo nor platform names the docs repository in a check or a release step, and no telo command reads Markdown.
- A telo release completes while the documentation's build is broken, the previous documentation keeps serving, and the failed pin names an assignee.
- A telo candidate appears at `docs.telo.run/next/` with no step in telo, and disappears with the final.
- Every code in the diagnostics reference, typed exactly, is its own first result, in search and in the assistant.
- Rendering the `docs-server` chart without `trustedProxyHops` or the Secret's name fails and names the setting. During an upgrade every question gets an answer.
- In a client with no other context, "build me an expenses app" leads to `get_documentation` for `/learn/first-http-api` and `/build/user-interfaces` before a file is written. With only this server connected, the manifest's imports carry versions and pins the two tools returned, and it passes `telo check`.
- Every page in the navigation, the platform's included, is returned by `get_documentation`. An address with a line in `redirects.yaml` returns the page it leads to.
- `search_documentation` for `CEL_UNKNOWN_FIELD` returns its own entry first. A question about a kind added in the candidate finds it with that `telo` and not without.
- With the site stopped, or with the model provider unreachable, both tools still answer and state their version.
- `https://mcp.telo.run` answers MCP directly, with no rewrite at the gateway, and lists exactly `search_documentation` and `get_documentation`. Its instructions and descriptions name no hub tool and no `telo.sh` address, and each stays within 4,096 characters.
- The hub's MCP server lists the same tools and gives the same instructions as before.
- The same query returns the same results through the MCP tool and in the assistant.
- `POST /answers` with another site's `Origin` is refused, and an MCP request from any origin is answered.
- The `telo check` the assistant starts cannot read `ANTHROPIC_API_KEY`.
- With the cluster unreachable, both sites, search and every redirect answer.
- With `docs-server` stopped, every page and search works, and the panel says it is unavailable.
- The 51st question within 24 hours from one address is refused, a forged forwarding header does not reset it, and another address still gets an answer.
- Stopping the provider before or during an answer gives one `error` event, no `done` and none of the provider's text. Replacing the pod during an answer leaves the panel saying the assistant is unavailable, not waiting.
- A question about a kind added in the candidate is answered from `/next/` and not from `/`.
- A merge that changes only `sources.yaml` makes the assistant answer from the new version within about ten minutes, with no commit in the cluster's repository. With outgoing traffic limited to the model provider, an answer still carries a checked manifest.
- Every link under an answer is a section its searches returned and the model named, and the fixed questions pass. With a scripted model that names one of five returned sections, only that one is linked; an invented address, or no call, gives no links.
- With a scripted model that writes YAML in its prose, the panel shows no manifest. With one whose every manifest fails, the prose stays, the codes are shown, and no manifest text reaches the wire.
- With scripts turned off, every page of both sites shows its full text, manifests and answers, and every sidebar link works.
- Every page that can be indexed is in its host's sitemap, and a page added to the navigation is in it with no other edit.
- Every address in both sitemaps answers 200, is its own canonical address and has a title and description no other page has. No `/next/`, `.md` or redirected address is in them.
- An address that does not exist answers 404, not 200.
- The landing page, the docs home and the HTTP APIs page each score at least 95 for performance and 100 for SEO in Lighthouse on a simulated phone.
- Every page passes an automated accessibility check in both themes, works by keyboard, and does not scroll sideways at 400 pixels.

## Examples

Version numbers are examples.

### A guide's source

`docs/guides/http-apis.md`. The first block is explorable, and the two requests with their answers become one panel with a choice. Nothing in the Markdown asks for either.

````markdown
```yaml
kind: Telo.Application
metadata: { name: GreetingApi, version: 1.0.0 }
imports: { Http: oci://ghcr.io/telorun/http-server@<version> }
targets: [!ref server]
ports:
  http: { env: PORT, protocol: http, default: 8080 }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - { path: /v1, mount: !ref api }
---
kind: Http.Api
metadata: { name: api }
routes:
  - request:
      path: /greet
      method: GET
      schema:
        query: { type: object, properties: { name: { type: string } }, required: [name] }
    handler:
      kind: Telo.Value
      inputType:
        kind: Telo.JsonSchema
        schema: { type: object, properties: { name: { type: string } }, required: [name] }
      outputType:
        kind: Telo.JsonSchema
        schema: { type: object, properties: { message: { type: string } }, required: [message] }
      value: { message: !cel "'Hello, ' + inputs.name + '!'" }
    inputs: { name: !cel "request.query.name" }
    returns:
      - status: 200
        content:
          application/json:
            body: { message: !cel "result.message" }
```

```bash
curl 'http://localhost:8080/v1/greet?name=World'
```

```json
{"message":"Hello, World!"}
```

```bash
curl 'http://localhost:8080/v1/greet?name=Telo'
```

```json
{"message":"Hello, Telo!"}
```

See [Testing your manifests](../build/testing.md). Your own kinds work the same way:

```yaml
kind: Telo.Application
metadata: { name: Greeter, version: 1.0.0 }
imports: { Greeting: oci://ghcr.io/acme/greeting@1.0.0 }
targets:
  - invoke: { kind: Greeting.Send }
    inputs: { name: World }
```
````

### The docs repository's files

`sources.yaml`:

```yaml
telo: { current: 0.149.0, next: 0.150.0-rc.2 }
platform: { studio-server: 0.6.0 }
```

`navigation.yaml`, with two of its tabs:

```yaml
- tab: Deploy
  groups:
    - pages:
        - { label: Overview, page: "telo:docs/deploy/overview.md", address: /deploy }
        - { label: Sharing a local run, page: "telo:docs/guides/sharing-a-local-run.md", address: /deploy/sharing-a-local-run }
    - label: Host it yourself
      pages:
        - { label: Self-hosting, page: "platform:docs/self-hosting.md", address: /deploy/self-hosting }
        - { label: Kubernetes, page: "platform:docs/kubernetes.md", address: /deploy/kubernetes }
- tab: Extend
  groups:
    - label: Start
      pages:
        - { label: Overview, page: "telo:sdk/README.md", address: /extend/sdk }
    - label: Advanced
      collapsed: true
      pages:
        - { label: Path templates, page: "telo:docs/extend/path-templates.md", address: /extend/path-templates }
```

`redirects.yaml`, after a page was renamed and a part of another moved to a page of its own:

```yaml
/build/crawling-websites: /build/crawling
/release/modules#signing: /release/signing
```

An address dropped from the navigation:

```console
$ pnpm run check:addresses
/deploy/kubernetes answered on main and has no page or redirect now. Restore it in navigation.yaml or add it to redirects.yaml
```

### The website's redirects

`redirects.yaml`, four of its lines:

```yaml
/learn/telo-cli: https://docs.telo.run/reference/cli
/docs/guides/logging: https://docs.telo.run/build/logging
/guides/versioning-and-releases: https://docs.telo.run/release
/llms.txt: https://docs.telo.run/llms.txt
```

### Previewing

In a telo checkout, with the docs repository beside it and no platform checkout:

```console
$ pnpm run docs
telo      .                     feat/tls  3 uncommitted changes
platform  studio-server 0.6.0   released
http://localhost:4000

new      docs/guides/tls.md is not in navigation.yaml yet; open it at http://localhost:4000/preview/telo/docs/guides/tls
```

Without the docs repository:

```console
$ pnpm run docs
The documentation site is not at ../docs. Get it with: git clone https://github.com/telorun/docs ../docs
```

The build's failures, in the docs repository's own files and in a page's link:

```console
$ pnpm run build
error    navigation.yaml:31  telo:docs/guides/tls.md is in no release this site is built from
error    platform:docs/self-hosting.md:212  https://github.com/telorun/telo/blob/main/docs/guides/log.md does not exist in telo 0.149.0
```

### What a search engine reads

The head of `docs.telo.run/build/http-apis`, whose whole text follows in the same file:

```html
<title>HTTP APIs | Telo docs</title>
<meta name="description" content="Serve validated requests and typed responses, with documentation generated from the same declarations.">
<link rel="canonical" href="https://docs.telo.run/build/http-apis">
<meta property="og:type" content="article">
<meta property="og:title" content="HTTP APIs">
<meta property="og:description" content="Serve validated requests and typed responses, with documentation generated from the same declarations.">
<meta property="og:url" content="https://docs.telo.run/build/http-apis">
<meta property="og:image" content="https://docs.telo.run/share.png">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"BreadcrumbList","itemListElement":[{"@type":"ListItem","position":1,"name":"Build","item":"https://docs.telo.run/build"},{"@type":"ListItem","position":2,"name":"HTTP APIs"}]}</script>
```

The same page under `/next/` carries `<meta name="robots" content="noindex">`. Its Markdown companion says so in a header:

```console
$ curl -sI https://docs.telo.run/build/http-apis.md
HTTP/2 200
content-type: text/markdown; charset=utf-8
x-robots-tag: noindex
```

`docs.telo.run/robots.txt`:

```text
User-agent: *
Allow: /

Sitemap: https://docs.telo.run/sitemap.xml
```

`telo.run/sitemap.xml`, all of it. The documentation's has the same form, with one entry a page:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://telo.run/</loc><lastmod>2027-01-18</lastmod></url>
  <url><loc>https://telo.run/for-ai</loc><lastmod>2027-01-11</lastmod></url>
  <url><loc>https://telo.run/for-developers</loc><lastmod>2027-01-11</lastmod></url>
  <url><loc>https://telo.run/for-teams</loc><lastmod>2027-01-14</lastmod></url>
</urlset>
```

### An agent building an app

Connecting Claude Code:

```console
$ claude mcp add --transport http telo-docs https://mcp.telo.run
```

Asked for "an expenses app with a screen", the agent reads two guides first. Page texts are shortened here:

```text
get_documentation { "url": "/learn/first-http-api" }
  Documentation of telo 0.149.0. https://docs.telo.run/learn/first-http-api
  # Your first HTTP API

get_documentation { "url": "/build/user-interfaces" }
  Documentation of telo 0.149.0. https://docs.telo.run/build/user-interfaces
  # Building a user interface
```

It finds the standard library kinds with `search_documentation` and reads them with `get_documentation`, writes the manifest, and looks up what `telo check` reports:

```text
search_documentation { "query": "CEL_UNKNOWN_FIELD", "telo": "0.149.0" }
  {"telo":"0.149.0","pages":[{"title":"Diagnostics","url":"https://docs.telo.run/reference/diagnostics","sections":[{"title":"CEL_UNKNOWN_FIELD","url":"https://docs.telo.run/reference/diagnostics#cel","excerpt":"A property does not exist on the value's schema at that path."}]}]}
```

A page over the limit ends with what it left out:

```text
get_documentation { "url": "/reference/diagnostics" }
  Not included:
  https://docs.telo.run/reference/diagnostics#dispatch  Dispatch (6 KB)
```

An address that holds nothing:

```text
get_documentation { "url": "/build/screens" }
  isError: true
  Nothing in the documentation at /build/screens. Find it with search_documentation.
```

### Asking

```http
POST /answers HTTP/1.1
Host: ask.telo.run
Origin: https://docs.telo.run
Content-Type: application/json

{"question":"And how do I print a line?","history":[{"role":"user","content":"What is an application?"},{"role":"assistant","content":"The module a runtime starts."}],"page":"/learn/getting-started","telo":"0.149.0"}
```

```http
HTTP/1.1 200 OK
Content-Type: text/event-stream

event: text-delta
data: {"text":"Import the console module and invoke its writeLine instance:"}

event: manifest
data: {"manifest":"kind: Telo.Application\nmetadata: { name: Hello, version: 1.0.0 }\nimports: { Console: oci://ghcr.io/telorun/console@0.21.0#sha256-uR_St_fH2duPKBPoOrscAUjci6r_lNKA1WsKaN15ATw }\ntargets:\n  - invoke: !ref Console.writeLine\n    inputs: { output: Hello }\n","telo":"0.149.0"}

event: sources
data: {"sources":[{"title":"Getting Started: Your first manifest","url":"https://docs.telo.run/learn/getting-started#your-first-manifest"}]}

event: done
data: {}
```

When the last try at a manifest fails, the answer carries its codes instead:

```http
event: text-delta
data: {"text":"An HTTP server mounts a router, and the router holds the routes."}

event: manifest-withheld
data: {"codes":["CEL_UNKNOWN_FIELD"]}

event: sources
data: {"sources":[{"title":"HTTP APIs: How it fits together","url":"https://docs.telo.run/build/http-apis#how-it-fits-together"}]}

event: done
data: {}
```

A question the docs do not answer has no sources:

```http
event: text-delta
data: {"text":"The docs do not cover running Telo on Android."}

event: sources
data: {"sources":[]}

event: done
data: {}
```

The provider fails halfway:

```http
event: error
data: {"code":"ERR_ASSISTANT_UNAVAILABLE","detail":"The assistant is unavailable. Search still works."}
```

The 51st question within 24 hours from one address answers 429. Any question after 500 in 24 hours answers 503:

```http
HTTP/1.1 429 Too Many Requests
Content-Type: application/problem+json
Retry-After: 30600

{"type":"about:blank","title":"Too Many Requests","status":429,"detail":"You have asked 50 questions in the last 24 hours. Search still works.","code":"ERR_QUESTIONS_THROTTLED"}
```

```http
HTTP/1.1 503 Service Unavailable
Content-Type: application/problem+json
Retry-After: 30600

{"type":"about:blank","title":"Service Unavailable","status":503,"detail":"The assistant is unavailable. Search still works.","code":"ERR_ASSISTANT_UNAVAILABLE"}
```

The settings of `docs-server`:

```sh
ANTHROPIC_API_KEY=sk-ant-example       # required
MODEL_ENDPOINT=https://api.anthropic.com/v1  # the default; tests name a scripted model here
TRUSTED_PROXY_HOPS=2                   # default 0
PORT=8080                              # the default
```

In the cluster's own repository, written once. A release changes nothing here:

```yaml
apiVersion: helm.toolkit.fluxcd.io/v2
kind: HelmRelease
metadata: { name: docs-server, namespace: telo-docs }
spec:
  interval: 5m
  chart:
    spec:
      chart: docs-server
      version: ">=0.1.0"
      sourceRef: { kind: HelmRepository, name: telorun-charts }
  values:
    model:
      apiKey: { existingSecret: { name: docs-server } }
    trustedProxyHops: 2
    httpRoute:
      enabled: true
      hostnames: [ask.telo.run, mcp.telo.run]
      parentRefs:
        - { name: gateway, namespace: istio-ingress, sectionName: https-ask-telo-run }
        - { name: gateway, namespace: istio-ingress, sectionName: https-mcp-telo-run }
```

Without the proxy count:

```console
$ helm template docs-server oci://ghcr.io/telorun/charts/docs-server --set model.apiKey.existingSecret.name=docs-server
Error: execution error at (docs-server/templates/deployment.yaml): trustedProxyHops is required: how many proxies stand in front of the assistant (0 when none does)
```

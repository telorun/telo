---
status: draft
priority: high
depends-on: []
packages: [docs, pages, scripts, cli, analyzer, apps/hub, apps/hub-web, ide/vscode, .github, telorun/platform, telorun/website]
refinement: ready
---

# Documentation site, landing page and Ask assistant

## Problem

- **The documentation covers more than one product and one repository.** The platform's pages (Studio, self-hosting, machines, Kubernetes, scale to zero; about 2,900 lines) are not published anywhere. The site links to four of them on GitHub at `main`, whatever version the reader runs.
- **One feature is spread over several sections.** The sidebar follows the reader's stage, so releasing is in Learn, in Extend and on the CLI page, needs are in Learn and Extend, and logging is in Learn, Build and Reference. `telo release` works in a project with no Telo in it, and a reader learns that in the second-to-last section of its guide.
- **The site is hard to use.** Every page shows a sidebar of about 80 entries. There is no search. Manifests are coloured but cannot be explored, and a page often opens with rules before an example.
- **Nothing checks the examples.** A manifest in a page can stop passing `telo check`, or answer something else than the page prints, without anyone noticing.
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
- `docs.telo.run/<source>/<path>` — a page's permanent source address, such as `docs.telo.run/telo/docs/guides/logging`.
- `docs.telo.run/llms.txt`, `/llms-full.txt`, `/cel.md`, `/examples.md` and a `.md` companion of every page, each also under `/next/`.
- `docs.telo.run/sitemap.xml` and `/robots.txt` — the documentation's own; `telo.run` keeps its two, now for its four pages.
- `ask.telo.run` — the assistant: `POST /answers` with `{ question, history, page, telo }`, answered as an event stream of `text-delta`, `manifest`, `manifest-withheld`, `sources`, `done` and `error`.
- `ERR_QUESTIONS_THROTTLED` (429) and `ERR_ASSISTANT_UNAVAILABLE` (503, or inside `error`) — the assistant's refusals.
- `docs.telo.run/search-index.json`, also under `/next/` — every page section, kind, command and diagnostic code of one telo version, for programs that search the documentation.
- `https://mcp.telo.run/mcp` — the address of Telo's MCP server.
- **More** — the sidebar group holding published pages the navigation does not place yet.

Repositories and files:
- `telorun/website` — the new repository (MIT).
- `sources.yaml` in the website — the released versions the site is built from.
- `navigation.yaml` in the website — each `tab` with its `groups` (`label`, `collapsed`, `pages`), and each page as `{ label, page, address }`.
- `redirects.yaml` in the website — redirects no source knows about.
- `docs/published-pages.yaml` in telo and in platform — `pages:` lists what the repository publishes, `moved:` records where an old page or heading went.
- `docs/test-suite.yaml`, `docs/tests/`, `docs/tests/integration/` and the generated, uncommitted `docs/tests/__generated__/` in telo.
- `ghcr.io/telorun/ask` and `oci://ghcr.io/telorun/charts/ask` — the assistant's image and chart.

Commands:
- `telo check <file>.md` — checks the complete manifests in a Markdown file.
- Words after the language on a fence line, read by `telo check`: `path=<file>` and `ignore=<reason>` on any language, `fails=<CODE>` on a complete manifest.
- `@<version>` in a Markdown manifest's import, read by `telo check` — the copy of the module in the same workspace.
- `MARKDOWN_FENCE_INVALID` — a fence word is malformed or contradicts another.
- `EXPECTED_DIAGNOSTIC_MISSING` — a block did not report the error its `fails=` names.
- `pnpm run check:published-pages` in telo and in platform; `pnpm run generate:docs` and `pnpm run test:docs` in telo.
- `pnpm run dev`, `pnpm run build` and `pnpm run check:addresses` in the website; `dev` and `build` take `--source <name>=<directory>`.

MCP server (the hub):
- `search_documentation` with `{ query, telo }` — finds the pages and sections that answer a question, or the entry of an exact code or command.
- `get_documentation` with `{ url }` — returns one page or one section as Markdown.
- `ERR_UNKNOWN_DOCUMENTATION_PAGE` (`-32602`) — no page has that address.
- `ERR_DOCUMENTATION_UNAVAILABLE` (`-32603`) — this hub has never been able to load the documentation.
- `DOCUMENTATION_BASE_URL`, in the hub's chart `documentation.baseUrl` — optional; where the hub reads the documentation, by default `https://docs.telo.run`.

Assistant settings:
- `ANTHROPIC_API_KEY` — required.
- `MODEL_ENDPOINT`, `TRUSTED_PROXY_HOPS`, `ALLOWED_ORIGINS` and `PORT` — optional.
- Chart values: `model.apiKey.existingSecret` (`name`, and `key`, by default `ANTHROPIC_API_KEY`) and `trustedProxyHops`, both required; `httpRoute`, `ingress`, `image` and `resources` as in the hub's chart.

**Changed**
- `telo.run` — the landing page, `/for-developers`, `/for-teams` and `/for-ai` only. Every documentation address answers 301 to `docs.telo.run`.
- `telo.run/llms.txt`, `/llms-full.txt`, `/cel.md`, `/examples.md` — still served, with the same bytes as on `docs.telo.run`.
- `telo.run/install.sh`, `/install.ps1` — 301 to `telo.sh/install.sh`, `/install.ps1`.
- The addresses listed under [Navigation and addresses](#navigation-and-addresses).
- `docs/cel-reference.md`, `docs/reference/standard-library.md` and `examples/INDEX.md` — committed instead of written by the site build.
- `check:links` — admits links to the platform's pages at `main`.
- `check:docs` — reads `docs/published-pages.yaml` instead of `pages/sidebars.ts`.
- `https://telo.sh/mcp` — still answers with the same tools, without a redirect, and is no longer documented.
- `docs/guides/build-ui.md`, `docs/build/integration-tests.md` and `docs/extend/design-library.md` — the three guides, moved from `apps/hub/guides/`.
- The hub's MCP instructions, its header and footer, and the VS Code and root READMEs name the new addresses.

**Removed**
- `pages/`, `.github/workflows/pages.yml` and `scripts/release-site.mjs` in telo.
- `site-root.tar.gz` and `site-next.tar.gz` on telo's GitHub Releases.
- The `slug:` line in the pages under `docs/`.
- `guide_build_ui`, `guide_write_integration_tests` and `guide_design_library` — replaced by `get_documentation`.

## Vocabulary

None.

## Impact

**Performance:** none on any runtime path; the published pages add one `telo check` pass and one small test suite to telo's CI.
**Complexity:** one more repository (a static site that draws its own graphs, with its address check, search records and landing page tests), one more service to run in the cluster (the assistant, one replica, with a model bill capped at the provider), a page list per source repository, a small test for every page that prints an answer, a set of assistant questions, a Markdown reader in both analyzers, and one published index that the hub reads every hour; Docusaurus, its four plugins and the release-coupled site deploy go away.

## Solution

### Who owns what

Pages stay beside the code they describe, so a feature and its documentation remain one pull request.

| Repository | Owns |
|---|---|
| telo | Language, CLI, release, packaging, extending and reference pages |
| platform | Studio, self-hosting, machines, Kubernetes, scale to zero, its environment variables |
| website | Navigation, addresses, theme, landing pages, docs home, search, redirects, the pins, the assistant |

The website depends on telo and platform. Neither depends on the website: no check in them reads its navigation, and no release step names it. The hub, as a running service, reads the site's published search index, and its tests use a stand-in for it.

`docs/published-pages.yaml` is the contract between them. `pages:` lists each published page by its path, generated ones included. `moved:` maps an old path, or an old path and heading, to the page that answers for it now. Entries are never removed. `check:published-pages` compares with the merge base and fails when a listed page is missing, when a page disappears from the list without a `moved:` line, or when a published page holds a link starting with `/` or a link to a heading that does not exist.

The website's navigation names a page as `<source>:<path>` and follows `moved:` by itself, so moving a page never breaks the site. A page the navigation does not place yet is still built and searchable. It appears under **More**, at the end of the Reference sidebar, at its source address, and the build prints a warning. Once placed, that address redirects to the new one. The site build fails only on what a reader would hit: a navigation entry for a page that no pinned version has, a link to nothing, an unexpected error in a complete manifest, or a lost address.

Links inside a source are relative Markdown links. A link to the other source is its `github.com/…/blob/main/…` address, which works on GitHub, and the site build turns it into the page's address or fails. telo commits its three derived pages (examples index, CEL reference, standard library index). `generate:docs` writes them and `check:published-pages` fails when they are stale. Each is written sorted, one entry a line, so two pull requests that add different entries merge cleanly. The examples index links to an example's tests instead of copying them.

telo owns the code of these checks. The platform runs the same script from its `telo/` submodule, and headings are matched the way GitHub names them.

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

The look is the hub's: its colours, typeface and light and dark themes. The website owns its copy, because a shared package would be a release unit for a few dozen values. Highlighting stays on Shiki with the VS Code Telo grammar.

The visual reference is the [docs prototype](https://claude.ai/artifact/45QpZKGYXPyegjeehMJUoP): the docs home, HTTP APIs, composing behaviour, databases, testing, the Release overview, search and the Ask panel. Where it differs from this plan, the plan wins. It does not show the switch between the two graphs, the **More** group, the `/next/` marker, the version line of a platform page, or the Ask panel when it is unavailable or withholds a manifest.

- **Manifests that can be explored.** Every complete manifest on a page is explorable, with nothing written in the Markdown. Selecting a kind, field, reference or expression shows its description and type. A graph sits beside it, and the two highlight together. The data is made at build time, so the reader downloads no analyzer. It works by keyboard and touch.
- **Two graphs.** *Resources* shows what refers to what. *Steps* shows a step body: the steps in order, branches and loops with their conditions, `try` with its `catch` and `finally`, and what each step calls. A step whose target has steps of its own links to them. Both are views of the module graph telo's engine already gives editors, so any kind that declares a step body is drawn, including one from another module, and the site names no kind. The site owns the drawing and the choice of view. A page opens on the graph that leaves less of its manifest out, and on Resources when they tie: a workflow or a test opens on Steps, an API with a short handler on Resources. One control switches between them, and it is absent when there are no steps.
- **A mistake switch.** When a page repeats a manifest as a second block with the same `path=` and a `fails=<CODE>`, the site draws the two as one manifest with a switch. Turned on, it shows the changed line and its diagnostic.
- **Request and answer.** A `bash` block followed directly by an answer block with `path=` is drawn as one panel. Several pairs in a row become one panel with a choice of requests. The Release overview's plan is such a pair: the command and the plan it prints, reasons included. Both panels are read from the page, so any guide can have them. Only the benchmark charts belong to one page.
- **Search.** Ctrl K searches pages, standard library kinds, CLI commands and diagnostic codes, using Pagefind and no server. A query that is exactly a code, kind or command is looked up by name first, so its own entry is always the first result.
- **Ask.** A header button and a button on each manifest open the assistant's panel. Nothing floats over the text.
- **Versions.** A telo page shows its telo version. A platform page shows one line with the versions of the control plane, Studio and the Studio server, because pages such as self-hosting span all three. `/next/` shows which release it previews and is not indexed by search engines. The footer of a platform page states the platform's licence.

### Landing page

The visual reference is the [landing page prototype](https://claude.ai/artifact/Sx9rt1ycSUsh4GqeChsYBG), with the same rule. Its expenses app passes `telo check` with one `DURABLE_CONTRACT_REQUIRED` warning, which is resolved before the manifest is used. It also shows `/for-developers`, `/for-teams` and `/for-ai`, each built around real output of that app: what `telo describe` prints, a two-line change request, and an assistant correcting a mistake `telo check` reports. In the prototype they are views of one page; on the site each is a page at its own address.

`telo.run` has its own header (How it works, Docs, Modules, Studio, Get started) and no sidebar. Its centrepiece is a manifest that grows as the reader scrolls: first an API, then a table screen, then a workflow that continues after a crash. What each part does appears beside it. The three steps are readable as plain sections without scripts and with reduced motion. The manifests are complete ones and write `@<version>`, which the build fills from the `current` telo release. A job in the website's CI then checks and runs them as built, with the published CLI of that version. It is a required check, on pin pull requests too, so a release that breaks a landing manifest does not merge itself: its documentation waits until the maintainer fixes the manifest in that pull request.

The first screen says, and a band of its own after the manifest shows, that **an app does not need a platform to run**: `telo package` makes it one file that starts with no Telo, no Node.js and no network. The band prints that run of the same app, with the file's real size and the start command it needs. The page never says there is no platform to install, because the control plane is one. It offers the control plane as the choice for deploying and managing many apps on servers of one's own, and Studio as an editor that opens in the browser.

The content of today's landing page and of `/for-developers`, `/for-teams` and `/for-ai` carries over, and every card on `/for-developers` keeps its entry in the benefits ledger.

### Search engines

Every page of both sites is rendered to static HTML when the site is built, and that HTML holds everything there is to read: the text, whole manifests, answers, the diagnostic behind a mistake switch, closed questions and the sidebar's links. Scripts only add behaviour to it. Navigation is ordinary links, and an address that does not exist answers with status 404.

- **Title and description.** Each page has one `h1` and its own title and description. The description is the page's `description:`, or its first paragraph when it has none, as in a README, so a page never fails the build for it.
- **One address per text.** Each page names itself as canonical. A page under `/next/` is `noindex`. The `.md` companions and the agent files answer with `X-Robots-Tag: noindex`, set in Cloudflare's headers file, so they stay readable to assistants and never compete with the page.
- **Sitemaps.** Both sites must have one, at `/sitemap.xml`, named in that host's `robots.txt` and submitted to the search engines at the switch. Every build generates it from the pages it renders, so a new page is in it without anyone adding it, a page under **More** included. It gives each page's canonical address and the date the page last changed in its repository, and leaves out redirects and `noindex` pages.
- **Sharing and breadcrumbs.** Every page has Open Graph tags with an image, and a documentation page has breadcrumb data, as today.
- **Speed.** Fonts are served from the same host, images and graphs reserve their space, and the scripts of the explorer, search and Ask load after the text.

The prototypes draw parts of their pages with scripts. The sites do not.

### Checked examples

`telo check` accepts a Markdown file. A fenced `yaml` block whose first document is a `Telo.Application` or a `Telo.Library` is complete and must pass. Every other block is a fragment and is not checked.

Three words on the fence line change that, and GitHub does not show them:
- `path=<file>` makes the block that file, beside the page's other `path=` blocks, so relative imports and embedded files resolve. It is allowed after any language.
- `fails=<CODE>` requires that error. With the `path=` of an earlier block it is a broken variant of that file, judged in its place, and the page's other blocks keep reading the correct one.
- `ignore=<reason>` skips the block and needs its reason, in quotes when it holds spaces.

`MARKDOWN_FENCE_INVALID` refuses a word without a value, `ignore=` beside `fails=`, `fails=` on a block that is not a complete manifest, a `path=` that leaves the page's directory, and a repeated `path=` without `fails=`. `EXPECTED_DIAGNOSTIC_MISSING` refuses a block that did not report the error it names, and lists what it did report.

The marker `@<version>` in an import stands for the copy of the module in the source tree the page is published from: the workspace for `telo check`, `test:docs` and the preview, and the release's tag for the site, which prints that copy's version. A module the tree does not hold is refused with `IMPORT_UNRESOLVED`, so another project's README writes the version it was tested with. The registry's newest version is never read. The Markdown reader replaces the marker before a manifest is read, so it is part of a page and never of a manifest file.

One reader in the analyzer turns a page into its files, its broken variants and its fragments, for `telo check`, the page scripts and the website, so none of them interprets the words itself. The Rust analyzer has the same reader, and both run one set of vectors. telo's CI checks its published pages this way, so an author sees the failure in the pull request.

### Tested output

`telo check` proves that a manifest is valid, not that it answers what the page says. A page that prints an answer therefore has a test in telo, and the page is the only copy of both the manifest and the answer. The platform's pages hold no Telo manifest, so it has no such tests.

`pnpm run test:docs` writes the `path=` blocks of every published page to `docs/tests/__generated__/`, which is made on each run and never committed, and then runs the tests in `docs/tests/`. `@<version>` becomes the workspace's module, as for `telo check`. The repository's other test suites, and any check that reads every manifest, leave `docs/` out, because the extracted files exist only during this command. A test is an ordinary Telo test that compares what really happens with the extracted answer block, and never repeats the expected value. It has one of three shapes, all from existing modules:
- An HTTP answer: the application is started on a free port with `App.Instance` and called with `HttpClient.Request`.
- Console output: the application is started the same way and read with `App.ReadUntil`.
- A command's output, such as `telo check` or the plan on the Release overview: the command is run with `Shell.Command`.

A generated id or a time is copied from the actual answer into the expected one with `merge`, so the page keeps a real value and the rest is still compared. A failure names the test, whose name is the page's. Pages that need a container have their tests in `docs/tests/integration/`, run by the job that has one.

A command and its answer are a `bash` block and the `json`, `text`, `console` or unlabelled block directly after it. On a page with a complete manifest, `check:published-pages` holds three rules for such pairs:
- The answer carries `path=` or `ignore=<reason>`.
- An answer with `path=` is read by a test, or by a manifest on the same page.
- The path and query of every local address in the command appear in the test that reads the answer, so a renamed route cannot leave a dead `curl` on the page.

Three things are left to review, because no check can recognise them: output described in prose, written as a `bash` comment or separated from its command; a request's method, headers and body; and whether a test that reads an answer also compares it. Pages that print an answer today as a `bash` comment move it into its own block.

### Previewing before a merge

`pnpm run dev` in the website serves the real site from the telo and platform checkouts beside it, uncommitted changes included. A source with no checkout comes from its pin. `--source <name>=<directory>` points at another directory, such as a worktree. An edit to a page, the page list or the navigation shows on save. The explorer uses the checkout's own engine, which `dev` builds when it starts, so a field added in the same branch is understood. A fence word added in the same branch is not.

`dev` runs the same page checks as the build, but shows the problems instead of stopping: a banner on the page concerned, with file and line, and the list in the terminal. `pnpm run build` with the same `--source` options fails exactly where CI would. Search works only in a build, and Ask is hidden in `dev`, because both describe an index the build makes.

### How a release reaches the site

The site reads published releases and builds nothing from telo or the platform. `sources.yaml` holds versions. For each telo version the site takes the pages from the release's tag, and hover text, diagnostics and graphs from that version's published engine, `@telorun/language-server`. That is the engine VS Code and Studio already load per version, over the same protocol, so an ordinary change to the graph needs no change in the site, and `/` and `/next/` are each judged by their own version. Only the Markdown reader comes from a normal dependency, `@telorun/analyzer`, which Renovate updates like any other and which reads the pages of every pinned version. A release that adds a fence word therefore waits until that update is merged.

`current` is telo's newest published final release. `next` follows candidates too, and `/next/` is built only while it is a candidate of a version later than `current`. The platform is pinned by its Studio server alone. Its payload holds the version files of the control plane, the agent and Studio, so `telo release` releases it whenever one of them is released, also for a change to only a chart, the Compose file or an install script. Its newest tag is therefore the newest state of the platform, and the other programs' versions are read from the release ledger at that tag. A page is what a release says, so a docs-only fix waits for the next release, in telo and in the platform. One that cannot wait ships in telo's next patch release, or in the platform with a release fragment on the Studio server.

Renovate, which both repositories already run, checks hourly and opens a pull request that changes only `sources.yaml`. The website has its own configuration for this file: no waiting age, no weekly schedule, 0.x minors allowed, and candidates for `next` only. The full build is its required check, and a green one merges itself. When it fails, Renovate assigns the maintainer and the previous documentation keeps serving. Every merge to the website's `main` builds and deploys everything, so a landing page change goes live without a release.

### Serving

Both sites are static files on Cloudflare Workers static assets, as two deployments with no Worker code. Each has a generated table of permanent redirects. This needs the custom domains `docs.telo.run` and `telo.run`, and one Cloudflare token limited to these two deployments in an environment that admits `main` alone. Only the assistant runs in the cluster.

### Redirects

The table is generated from the navigation, both sources' `moved:` lists and `redirects.yaml`. Every address is written in one of those files, so git remembers them all. `check:addresses` compares them with the merge base, refuses an address that no longer answers, then serves the built sites with Cloudflare's local runtime and requests each one: it must answer 200, or one 301 that leads straight to a 200. The only 302 is `/next/…` with no candidate open, below. At the switch the same request is made once for the 121 addresses of today's sitemap, their `.md` companions, and every `telo.run` link found in a published module version. Those that need a redirect become lines in `redirects.yaml`. Each host needs about 600 rules: today's addresses, the source addresses, both with their `.md` companions, and the links in published modules. An address that is new needs none on `telo.run`, and `/next/…` is one pattern. Cloudflare allows 2,000.

- **Addresses that are already dead** and that published modules use are repaired: `telo.run/<path>` leads straight to that page, also without the leading `docs/`, and `/reference/std/<module>` leads to the module on the hub.
- **Split pages.** A server never sees the heading in an address. The page that stays at the old address forwards a heading it no longer has, using `moved:`.
- **`telo.run/next/…`** answers 301 to `docs.telo.run/next/…`. With no candidate open, both answer 302 to the current page, because the next candidate brings the address back.
- **`/schemas/…` and `/sbom`** stay 404. They are identifiers, not pages. There is no catch-all redirect, because it would hide a missing one.

### The assistant

A Telo application in `telorun/website`, built from published modules, called by the docs' own panel. It is given the page and version the reader is on.

- **Finding answers.** The site build writes one list of records: page sections, standard library kinds, commands and diagnostic codes. Pagefind's index and the assistant's SQLite full-text table are both built from it, so they cannot disagree. The table ships in the assistant's image, one per telo version in `sources.yaml`, so an answer describes the version being read.
- **Sources.** The links under an answer are the sections the model names, by the ids its searches returned, in one tool call before it writes the answer. The assistant looks up each title and address itself and drops an id no search returned, so the model can never invent a link. When the docs do not cover the question, the answer says so and has no links.
- **Manifests.** The model can show a manifest only through one tool, which runs `telo check` and puts the manifest into the answer at that point when it passes. The panel draws only `bash`, `console` and `json` blocks from the model's prose, and says that an unchecked example was left out in place of any other. The check runs on a scratch directory with an empty environment and a time limit. The image holds the CLI and the standard library of every telo version in `sources.yaml`. The model finds each module's complete import line, integrity pin included, in the records, and any other import is refused before the check. Nothing is fetched, and the reader gets a pinned manifest. A failure goes back to the model, which may try again within its six steps. If the last try fails, the answer carries the diagnostic codes and no manifest.
- **Privacy.** Conversations are not stored. The history stays in the browser tab and travels with each question. Logs hold counts, codes and section addresses, never the text of a question.
- **Limits.** 2,000 characters a question, 10 messages of history, a 32 KiB body, 6 model steps, 50 questions a day per address, 500 a day for everyone, and a spend cap on the provider key. The assistant is one replica and counts in memory. A restart clears the counts, and the provider's cap still holds. `TRUSTED_PROXY_HOPS` says how many proxies stand in front, so the count follows the reader's own address. The chart requires the number, because a wrong default would silently make all readers share one count.
- **Failures.** An address over its limit gets `ERR_QUESTIONS_THROTTLED`. Everything else that fails before the answer starts is `ERR_ASSISTANT_UNAVAILABLE`, and after it starts the stream ends with one `error` event. Every stream the assistant finishes ends with `done` or `error`. The panel treats a connection that closes without either, as when a new version replaces the pod, as `error`. A question for a telo version the image does not hold is answered from `current`, and the answer says which version it used.
- **Deployment.** One merge builds the image, deploys the site, then publishes the chart, whose version only rises. The cluster's own repository names an open chart range once, with the settings and the key, as it does for the hub, and Flux installs each new chart. The assistant is therefore at most some minutes behind the site and never ahead of it, and nothing is loaded at run time. The new pod is ready before the old one stops, so a release does not interrupt Ask. The chart has no replica count.
- **When it is unavailable** the panel says so, keeps what it already shows and offers search.

A fixed set of real questions, some of which the docs do not answer, runs against the assistant before launch and before a change of model or prompt ships. Each names the section that must be linked, or that none may be. The model and the prompt are written in the assistant's manifest, so changing either is a pull request that runs them, and no setting changes the model.

### Documentation for agents

Telo's MCP server is the hub's, and it answers for modules and for documentation, so an agent connects once. Its address becomes `https://mcp.telo.run/mcp`. `https://telo.sh/mcp` is written into editors and released programs, so it keeps serving the same tools for good, and directly, because not every client follows a redirect.

Every guide is reachable through two tools, the platform's pages included:

- **`search_documentation`** returns up to five pages with up to three sections each: title, address and a short excerpt. A query that is exactly a code or a command returns that entry first, as on the site. `telo` picks the version, and a version the hub does not hold is answered from the current one, which the answer says.
- **`get_documentation`** returns the page at an address, written as a search result or a link gives it. With a `#heading` it returns that section. An address that has moved is followed. A page over 32 KiB stops after the last whole section that fits and lists the others with their addresses.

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

**Where the text comes from.** The site build publishes the record list it already makes for search and for Ask as `search-index.json`, with the telo version it describes and the redirects. A page's sections joined in order are its `.md` companion. The hub reads the file at start and in its hourly pass into its own database, and both tools answer from that copy, so they keep working when the site does not. A file that cannot be read whole leaves the previous copy in place. Kinds are left to `search_resources` and `get_kinds`, so that two tools never describe one kind differently.

The three `guide_*` tools go away in order: the hub gains the two tools and the address, the platform's authoring agent moves to them, and then the hub removes the old ones. The guide files move to `docs/`, because the hub no longer ships them, and each is trimmed once to arrive in one call.

### Cutover

1. **telo adds the tools**: the Markdown reader, `telo check` for Markdown, and `generate:docs`, `check:published-pages` and `test:docs`. This is released first.
2. **telo and the platform prepare their pages**, while `pages/` still works: the page lists, relative links, the HTTP APIs page, the split of Release, the merged logging page, and a test for every page that prints an answer. The version markers move out of `pages/`. Until `pages/` goes, the current site serves the new and split pages. The platform needs only the page list and its check. Both release normally.
3. **The website is built** from those releases. `docs.telo.run` serves it unindexed, and every address is requested.
4. **The assistant is deployed.** If it is late its panel stays hidden, and the switch does not wait for it.
5. **The switch**, in one sitting: `docs.telo.run` becomes indexed, `telo.run` moves from GitHub Pages to Cloudflare, and both sitemaps are submitted. Pointing `telo.run` back at GitHub Pages undoes it.
6. **Links follow**: root and VS Code READMEs, the hub's header, footer and MCP instructions (within their 4,096 characters), module docs, the authoring primer and the issue template.
7. **telo deletes** `pages/`, its workflow, script, tests and publish job, the site parts of `RELEASING.md` and the `slug:` lines, on `main` only. The live release branch keeps its copy until the next cut, and then GitHub Pages is disabled.
8. **The MCP server changes**, after the switch: a DNS record, a certificate and a host name on the hub's route for `mcp.telo.run`, then the two tools, the authoring agent, and the removal of the `guide_*` tools, in that order. The coding agents guide, the authoring primer, the `chat` example and the hub's README and guide name the new address and tools.
9. **The remaining pages of Learn, Build and Release are rewritten** to the common opening, as ordinary telo pull requests. The plan is done when they are written, the assistant serves and the `guide_*` tools are gone.

The guides that name `pages/` are updated in the same changes: telo's root, examples, CLI and CI guides, and the platform's. `telo check` for Markdown ships a release fragment for `cli` and `analyzer`, its section in the CLI page, both codes in the diagnostics reference, an entry in the benefits ledger, a line in the authoring primer, and the same behaviour in the Rust CLI.

## Decisions

- **Pages stay in their repositories.** All 160 commits that touched `docs/` in the last three months also changed something outside the docs. A docs repository would split each into two pull requests that can merge apart.
- **A custom site from ready-made parts** (React Router, Tailwind, Radix, Shiki, Pagefind). Docusaurus is already overridden for code, addresses and file loading. Starlight cannot easily share the hub's React components. Fumadocs is the closest alternative, but its interface would be replaced. A hosted service cannot explore manifests.
- **`docs.telo.run`, not a path on `telo.run`.** It matches `hub.telo.run` and `studio.telo.run`, and lets the landing page change without a release.
- **`telorun/website`, not `docs`.** The docs do not live there, and the landing page and the assistant do.
- **The site follows releases; a release does not push to the site.** A dispatch can be lost, and a broken site could fail a release. Renovate does the following, because a poller of our own would be a second dependency bot.
- **The site is an editor host.** It reads a version through its published engine instead of building telo. A documentation bundle per release would be a second format for data the protocol already specifies, and the npm libraries make no compatibility promise. Asking the engine for a page's blocks as well would add a request to the editor protocol for a grammar that rarely changes. Two separate builds would need every navigation fix made twice while a candidate is open.
- **Each source declares its pages; it does not read the site's navigation.** Otherwise a change to the site would fail unrelated telo pull requests. For the same reason a page nobody has placed yet is shown under **More**: failing on it would hold back a whole release's documentation. Naming the tab in the source would spread the site's structure over three repositories.
- **Cloudflare, not the cluster, for the static sites.** They stay up when the cluster does not, and add no gateway listener, certificate or pods. GitHub Pages cannot answer a 301.
- **Static HTML, not pages drawn in the browser.** Many crawlers and most assistants run no scripts, and the ones that do see such pages later. Rendering on a server for each request would give the same HTML and add a server to keep running.
- **No version switcher.** Telo publishes a minor version often and supports the newest, and one switcher cannot describe products released separately.
- **`@<version>` never reads the registry.** The same page would pass one day and fail the next because someone published a module.
- **Completeness is read from the manifest itself.** A list of exceptions in the site would break whenever another repository edits a page, and marking only what should be checked leaves the rest silently unchecked.
- **The printed answer is the test's expected value.** A manifest committed beside the page would be a second copy that cannot even match, because the page writes `@<version>`. Executing the `bash` blocks would be a second test language with fixed ports. Embedding the examples would leave an unreleased feature untestable in its own pull request.
- **The site shows answers from the page, not from its own recording.** Two records of one answer can disagree with nothing to notice. Panels are read from the page's blocks for the same reason: a panel written for one page breaks when another repository edits that page.
- **The Markdown reader lives in the analyzer.** The CLI would make the website load a program to parse text, and a package of its own would be a release unit for one function.
- **Which graph opens first is computed.** Following the boot target would open a workflow started by a route on its server, and a word on the fence would be maintained by hand in two repositories.
- **The preview is a command of the website.** One in telo or platform would make them depend on the site. It does not stop on problems, because a new page always starts without a navigation entry.
- **A link the other repository breaks is found when its release is pinned.** Checking the other repository in every pull request would make one repository's change fail the other's, `moved:` already keeps the link working, and the previous documentation keeps serving meanwhile.
- **The check is the only way to show a manifest.** A check the model may choose to run is skipped the one time it matters, and withholding fences from streamed prose would need a parser in the stream. Showing a failed manifest with a warning does not stop a reader from copying it.
- **Full-text search for the assistant, not embeddings or the hub's search.** About 125 pages do not justify an embedding service on every question, and asking the hub would make every answer wait on a second service.
- **One MCP server, not one for the documentation.** A real task needs both the guide and the fields of a kind, and people would connect only one of two servers.
- **Two tools for every guide, not a tool for each.** Each tool costs context in every connected agent, and the list would grow with every page. The three existing guide tools would serve text that can differ from the same page on the site.
- **Tools, not MCP resources or prompts.** Prompts are offered to the person, and clients show resources to the model unevenly.
- **The hub keeps a copy of the index.** Fetching a page on demand would make each answer wait on the site and could not find a code inside a page. Shipping the text in the hub's image would tie documentation to hub releases and leave out the platform's pages. A push from the site could be lost.
- **Two existing pages are the starting guide.** A page written for agents would be a third text about the same basics.
- **`mcp.telo.run/mcp`, with the path.** The hub already serves it there, as most public servers do. The bare host would need a rewrite rule and give two spellings to explain.
- **The assistant is delivered as a chart.** Loading its index and CLIs at start would be a second deployment system in the pod, and a rollout triggered from CI would put a cluster credential in a public repository.
- **One replica, counted by question.** Shared counters would add a store, and a new way to be down, for a second replica nobody needs. Cloudflare's rate limits cannot express a day. Only the provider's cap would let one script use up everyone's answers.
- **The assistant does not wait for the cited-answers and embedded-chat plans.** The model says which of the found sections it used and the assistant supplies every address, so it needs neither provider citations nor passage embeddings. A cut-off on search scores cannot replace that: full-text scores are not comparable between questions. It stores no conversation and is framed on no other site. When cited answers ship, the search can mark its sections as sources and the panel does not change, because `sources` already has that plan's shape.
- **The four agent files are served on both hosts.** Deployed hubs name them at `telo.run`, and some agents stop at a redirect to another host.
- **The rewrite does not hold the switch.** It changes no address and no check, and waiting would keep the dead links and the missing search for readers of every page.

## Verification

- Every address answers 200, or one 301 to a 200, on the deployed sites; with no candidate open, `/next/` answers 302 to the current page. `telo.run/docs/guides/logging` opens the logging page.
- Deleting a published page without a `moved:` line fails that repository's CI. With the line, the next pin builds with no edit in the website.
- Deleting a navigation address without a redirect fails `check:addresses`.
- A pin that brings a new page merges by itself, and the page is under **More**. Once placed, its source address answers one 301.
- A misspelled field in a documented application fails telo's CI, naming the page and the line. One in a landing manifest fails the website's CI.
- A pin that changes only `sources.yaml` changes the module versions shown on `telo.run`.
- Changing `Hello` to `Hallo` in a page's manifest alone, or in its answer block alone, fails `test:docs`, with no website checkout on the machine.
- An answer directly after a command with neither `path=` nor `ignore=`, an answer no test reads, and `?name=Bob` printed over a test that sends `?name=World` each fail `check:published-pages`, naming the page and the line. A directory tree that follows prose needs nothing.
- `telo check README.md` answers the same before and after a module is published, and `@<version>` on a module outside the workspace is `IMPORT_UNRESOLVED` at that line.
- A platform release that changes only a chart or an install file of the control plane opens one pin pull request, and so does a Studio release. A release that moves both opens one.
- Renaming a diagnostic code that a `fails=` block names fails telo's CI at that block.
- Node and Rust read the same blocks from every Markdown vector.
- Adding a mistake block, or a request with its answer, to any guide draws the panel with no change in the website.
- An invented kind that declares a step body is drawn as steps with no change in the website, and the site's graph code holds no kind name.
- The durable execution guide opens on Steps, and the HTTP APIs page on Resources.
- A telo release that adds a member to the graph merges its pin with no change in the website.
- With the three repositories side by side, `pnpm run dev` with no arguments shows an uncommitted edit without a restart. With telo alone, the platform's pages come from the pin.
- Neither telo nor platform names the website in a script or a check.
- A telo release completes while the website's build is broken, the previous documentation keeps serving, and the failed pin names an assignee.
- A telo candidate appears at `docs.telo.run/next/` with no step in telo, and disappears with the final.
- Every code in the diagnostics reference, typed exactly, is its own first result, in search and in the assistant.
- Rendering the assistant's chart without `trustedProxyHops` or the Secret's name fails and names the setting. During an upgrade every question gets an answer.
- In a client with no other context, "build me an expenses app" leads to `get_documentation` for `/learn/first-http-api` and `/build/user-interfaces` before a file is written.
- Every page in the navigation, the platform's included, is returned by `get_documentation`, and `/learn/build-ui` returns the page now at `/build/user-interfaces`.
- `search_documentation` for `CEL_UNKNOWN_FIELD` returns its own entry first. A question about a kind added in the candidate finds it with that `telo` and not without.
- With the site stopped, both tools still answer and state their version. With a new index, the next pass answers from it.
- `mcp.telo.run/mcp` and `telo.sh/mcp` list the same tools, neither redirects, and in the end neither lists a `guide_` tool. The instructions and each description stay within 4,096 characters.
- With the cluster unreachable, both sites, search and every redirect answer.
- With the assistant stopped, every page and search works, and the panel says it is unavailable.
- The 51st question of a day from one address is refused, a forged forwarding header does not reset it, and another address still gets an answer.
- Stopping the provider before or during an answer gives one `error` event, no `done` and none of the provider's text. Replacing the pod during an answer leaves the panel saying the assistant is unavailable, not waiting.
- A question about a kind added in the candidate is answered from `/next/` and not from `/`.
- A merge that changes only `sources.yaml` makes the assistant answer from the new version within about ten minutes, with no commit in the cluster's repository. With outgoing traffic limited to the model provider, an answer still carries a checked manifest.
- Every link under an answer is a section its searches returned and the model named, and the fixed questions pass. With a scripted model that names one of five returned sections, only that one is linked; an invented id, or no call, gives no links.
- With a scripted model that writes YAML in its prose, the panel shows no manifest. With one whose every manifest fails, the prose stays, the codes are shown, and no manifest text reaches the wire.
- With scripts turned off, every page of both sites shows its full text, manifests, answers and diagnostics, and every sidebar link works.
- Every page that can be indexed is in its host's sitemap, and adding a page to a source adds it with no edit in the website.
- Every address in both sitemaps answers 200, is its own canonical address and has a title and description no other page has. No `/next/`, `.md` or redirected address is in them.
- An address that does not exist answers 404, not 200.
- The landing page, the docs home and the HTTP APIs page each score at least 95 for performance and 100 for SEO in Lighthouse on a simulated phone.
- Every page passes an automated accessibility check in both themes, works by keyboard, and does not scroll sideways at 400 pixels.

## Examples

Version numbers are examples.

### A guide's source

**Before.** The answer is a comment nothing checks, and the manifest is never checked either. The link leads nowhere on GitHub.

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
# {"message":"Hello, World!"}
```

See [Testing your manifests](/build/testing).
````

**After.** `docs/guides/http-apis.md`. The first block is explorable, the second becomes its mistake switch, and the two requests with their answers become one panel with a choice. The final block names an invented module, so it says why it is skipped.

````markdown
```yaml path=telo.yaml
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

Misspell a field and `telo check` names it:

```yaml path=telo.yaml fails=CEL_UNKNOWN_FIELD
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
    inputs: { name: !cel "request.query.nmae" }
    returns:
      - status: 200
        content:
          application/json:
            body: { message: !cel "result.message" }
```

```bash
curl 'http://localhost:8080/v1/greet?name=World'
```

```json path=greet.json
{"message":"Hello, World!"}
```

```bash
curl 'http://localhost:8080/v1/greet?name=Telo'
```

```json path=greet-telo.json
{"message":"Hello, Telo!"}
```

See [Testing your manifests](../build/testing.md). Your own kinds work the same way:

```yaml ignore="acme/greeting is an invented module"
kind: Telo.Application
metadata: { name: Greeter, version: 1.0.0 }
imports: { Greeting: oci://ghcr.io/acme/greeting@1.0.0 }
targets:
  - invoke: { kind: Greeting.Send }
    inputs: { name: World }
```
````

### Checking it

```console
$ telo check docs/guides/http-apis.md
✓  No issues found
```

The refusals, in a page whose fences are wrong:

```console
$ telo check docs/guides/broken.md
docs/guides/broken.md:12:1  error  ignore= needs a reason: ignore="why this block is not checked"  MARKDOWN_FENCE_INVALID
docs/guides/broken.md:31:1  error  path=telo.yaml is already the block at line 5. Give this one another path, or fails=<CODE> if it is a broken variant of it  MARKDOWN_FENCE_INVALID
docs/guides/broken.md:44:1  error  path=../shared/telo.yaml leaves the page's directory  MARKDOWN_FENCE_INVALID
docs/guides/broken.md:58:1  error  this block should fail with CEL_UNKNOWN_FIELD, but reported nothing  EXPECTED_DIAGNOSTIC_MISSING
docs/guides/broken.md:97:1  error  fails= needs a complete manifest: a block that starts with a Telo.Application or a Telo.Library  MARKDOWN_FENCE_INVALID

5 errors
```

A page whose import names a module the workspace does not hold:

```console
$ telo check docs/guides/greeting.md
docs/guides/greeting.md:8:14  error  oci://ghcr.io/acme/greeting@<version>: this workspace holds no such module, so <version> has nothing to stand for. Write the version  IMPORT_UNRESOLVED

1 error
```

### Testing what it prints

`docs/tests/http-apis.yaml`. The expected answer is the page's own block.

```yaml
kind: Telo.Application
metadata: { name: HttpApisGuideTest, version: 1.0.0 }
imports:
  App: ../../modules/app
  HttpClient: ../../modules/http-client
  Assert: ../../modules/assert
targets: [!ref test]
---
kind: Telo.Sequence
metadata: { name: test }
with:
  - kind: App.Instance
    metadata: { name: guideApp }
    source: ./__generated__/docs/guides/http-apis/telo.yaml
    ports: { http: 0 }
targets: [!ref guideApp]
steps:
  - name: printed
    value: !include-text ./__generated__/docs/guides/http-apis/greet.json
  - name: greet
    invoke: { kind: HttpClient.Request, method: GET }
    inputs:
      url: !interpolate "http://127.0.0.1:${{ resources.guideApp.status.ports.http }}/v1/greet?name=World"
  - name: verify
    invoke: { kind: Assert.Equals }
    inputs:
      actual: !cel "steps.greet.result.body"
      expected: !cel "parseJson(steps.printed.result)"
  - name: printedTelo
    value: !include-text ./__generated__/docs/guides/http-apis/greet-telo.json
  - name: greetTelo
    invoke: { kind: HttpClient.Request, method: GET }
    inputs:
      url: !interpolate "http://127.0.0.1:${{ resources.guideApp.status.ports.http }}/v1/greet?name=Telo"
  - name: verifyTelo
    invoke: { kind: Assert.Equals }
    inputs:
      actual: !cel "steps.greetTelo.result.body"
      expected: !cel "parseJson(steps.printedTelo.result)"
```

An answer holding an id made on each run compares everything else: `expected: !cel "merge(parseJson(steps.printed.result), {'id': steps.create.result.body.id})"`.

`docs/tests/getting-started.yaml`, for a page that prints console output:

```yaml
kind: Telo.Application
metadata: { name: GettingStartedGuideTest, version: 1.0.0 }
imports: { App: ../../modules/app, Assert: ../../modules/assert }
targets: [!ref guideApp, !ref test]
---
kind: App.Instance
metadata: { name: guideApp }
source: ./__generated__/docs/guides/getting-started/telo.yaml
---
kind: Telo.Sequence
metadata: { name: test }
steps:
  - name: printed
    invoke: { kind: App.ReadUntil, channel: !ref guideApp, timeout: 30s }
    inputs: { until: !include-text ./__generated__/docs/guides/getting-started/output.txt }
  - name: verify
    invoke: { kind: Assert.Equals }
    inputs:
      actual: !cel "steps.printed.result.text"
      expected: !include-text ./__generated__/docs/guides/getting-started/output.txt
```

`docs/test-suite.yaml`, which `test:docs` runs. The container job runs the same file with `--include 'tests/integration/*.yaml'`.

```yaml
kind: Telo.Application
metadata: { name: DocsTestSuite, version: 1.0.0 }
variables:
  include:
    type: array
    items: { type: string }
    arg: include
    description: Glob pattern selecting the tests to run, relative to this file.
    default: ["tests/*.yaml"]
imports: { Test: ../modules/test }
targets: [!ref runAll]
---
kind: Test.Suite
metadata: { name: runAll }
include: !cel "variables.include"
```

Someone changes the greeting in the manifest and forgets the answer:

```console
$ pnpm run test:docs --include tests/http-apis.yaml
FAIL tests/http-apis.yaml [ERR_ASSERTION_FAILED] Assert.Equals "SequenceTestSteps2Verify": message: expected "Hello, World!", got "Hallo, World!"

Test Suite Results
  Passed: 0  Failed: 1  Total: 1
```

### Declaring pages

`docs/published-pages.yaml` of a repository that publishes five pages, after two were merged and split:

```yaml
pages:
  - docs/guides/http-apis.md
  - docs/guides/logging.md
  - docs/release/commands.md
  - docs/release/ledger.md
  - docs/release/modules.md
moved:
  docs/guides/logging-basics.md: docs/guides/logging.md
  docs/extend/releasing-modules.md: docs/release/modules.md
  docs/extend/releasing-modules.md#the-ledger: docs/release/ledger.md
  docs/extend/releasing-modules.md#the-commands: docs/release/commands.md
```

A page deleted without a record, and an answer without a test:

```console
$ pnpm run check:published-pages
docs/guides/crawling-websites.md was published and is gone. List where it went under moved: in docs/published-pages.yaml
docs/guides/http-apis.md:61 this block answers the command above it: give it path=<file> and a test that reads it, or ignore=<reason>
docs/guides/talking-to-a-database.md:154 /v1/notes is not requested by docs/tests/talking-to-a-database.yaml, which reads the answer below it
```

### The website's files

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

`redirects.yaml`, for addresses no source knows. Each line holds on both hosts, so `telo.run/learn/telo-cli` leads straight to `docs.telo.run/reference/cli`. `telo.run/docs/guides/logging` needs no line, because it is a source path.

```yaml
/learn/sharing-a-local-run: /deploy/sharing-a-local-run
/learn/telo-cli: /reference/cli
/guides/versioning-and-releases: /release
```

An address dropped from the navigation:

```console
$ pnpm run check:addresses
/deploy/kubernetes answered on main and has no page or redirect now. Restore it in navigation.yaml or add it to redirects.yaml
```

### Previewing

```console
$ pnpm run dev --source telo=../telo-worktree
telo      ../telo-worktree  feat/tls  3 uncommitted changes
platform  ../platform       main
http://localhost:4000

warning  telo:docs/guides/tls.md is not in navigation.yaml; shown under More
error    telo:docs/guides/http-apis.md:49  'request.query.nmae' is not defined (available: name)  CEL_UNKNOWN_FIELD
```

`pnpm run build --source telo=../telo-worktree` prints the same two lines and exits with 1 for the error.

The two other failures, in the website's own files and in a page's link:

```console
$ pnpm run build
error    navigation.yaml:31  telo:docs/guides/tls.md is in no release this site is built from
error    platform:docs/self-hosting.md:212  https://github.com/telorun/telo/blob/main/docs/guides/log.md is no published page of telo 0.149.0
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
$ claude mcp add --transport http telo https://mcp.telo.run/mcp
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

It finds the kinds with `search_resources` and `get_kinds` as today, writes the manifest, and looks up what `telo check` reports:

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

The two refusals:

```text
get_documentation { "url": "/build/screens" }
  error -32602  No documentation page at /build/screens. Find it with search_documentation.
  data: { "code": "ERR_UNKNOWN_DOCUMENTATION_PAGE" }

search_documentation { "query": "forms" }
  error -32603  This hub has not loaded the documentation yet. Read https://docs.telo.run/llms.txt instead.
  data: { "code": "ERR_DOCUMENTATION_UNAVAILABLE" }
```

`search-index.json`, holding two records:

```json
{"telo":"0.149.0","records":[{"type":"section","title":"Your first manifest","page":"/learn/getting-started","url":"https://docs.telo.run/learn/getting-started#your-first-manifest","description":"Install Telo and run a first manifest.","text":"## Your first manifest\n\nSave this as `hello.yaml`."},{"type":"code","title":"CEL_UNKNOWN_FIELD","page":"/reference/diagnostics","url":"https://docs.telo.run/reference/diagnostics#cel","description":"A property does not exist on the value's schema at that path.","text":"A property does not exist on the value's schema at that path."}],"redirects":{"/learn/build-ui":"/build/user-interfaces"}}
```

A hub of one's own reading another copy of the documentation:

```sh
DOCUMENTATION_BASE_URL=https://docs.example.com  # the default is https://docs.telo.run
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

The 51st question of a day from one address answers 429. Any question after the day's 500 are used answers 503:

```http
HTTP/1.1 429 Too Many Requests
Content-Type: application/problem+json
Retry-After: 30600

{"type":"about:blank","title":"Too Many Requests","status":429,"detail":"You have asked 50 questions today. Search still works.","code":"ERR_QUESTIONS_THROTTLED"}
```

```http
HTTP/1.1 503 Service Unavailable
Content-Type: application/problem+json
Retry-After: 30600

{"type":"about:blank","title":"Service Unavailable","status":503,"detail":"The assistant is unavailable. Search still works.","code":"ERR_ASSISTANT_UNAVAILABLE"}
```

The assistant's settings:

```sh
ANTHROPIC_API_KEY=sk-ant-example       # required
MODEL_ENDPOINT=https://api.anthropic.com/v1  # the default; tests name a scripted model here
TRUSTED_PROXY_HOPS=2                   # default 0
ALLOWED_ORIGINS=https://docs.telo.run  # the default
PORT=8080                              # the default
```

In the cluster's own repository, written once. A release changes nothing here:

```yaml
apiVersion: helm.toolkit.fluxcd.io/v2
kind: HelmRelease
metadata: { name: ask, namespace: telo-ask }
spec:
  interval: 5m
  chart:
    spec:
      chart: ask
      version: ">=0.1.0"
      sourceRef: { kind: HelmRepository, name: telorun-charts }
  values:
    model:
      apiKey: { existingSecret: { name: ask } }
    trustedProxyHops: 2
    httpRoute:
      enabled: true
      hostnames: [ask.telo.run]
      parentRefs:
        - { name: gateway, namespace: istio-ingress, sectionName: https-ask-telo-run }
```

Without the proxy count:

```console
$ helm template ask oci://ghcr.io/telorun/charts/ask --set model.apiKey.existingSecret.name=ask
Error: execution error at (ask/templates/deployment.yaml): trustedProxyHops is required: how many proxies stand in front of the assistant (0 when none does)
```

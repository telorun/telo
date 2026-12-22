---
description: "How Telo compares to n8n, Dify, Windmill, Node-RED, Zapier, Retool and OutSystems — what each one builds, who owns the artifact, and when another platform is the better choice."
---

# Compared to low-code platforms

Telo is low-code, and this page is a comparison from inside the category, not a
rejection of it. A manifest is a declarative artifact, the editor is a canvas
with schema-driven forms, and most of what an application does is composed
rather than written. That is the same bargain every platform below offers.

Where they part company is **who the tool is for and who owns what it makes**.
Most low-code platforms build an application for someone who is not a
programmer, and keep the artifact in their own store. Telo builds business
applications — screens, APIs and processes — for a team of developers, and the
artifact is a file in your repository. Those two choices explain almost every
row that follows.

This page compares seven platforms across the axes that actually differ. It
deliberately avoids connector counts and pricing, both of which change monthly.

## The platforms

| | What you build | Where it runs | Source of truth | Extending it | License |
| --- | --- | --- | --- | --- | --- |
| **Telo** | A business application — data screens, HTTP APIs, processes, jobs, agents | Your own container, one process | YAML in your repo | A `Telo.Definition` + controller, in TypeScript (Rust for some native modules) | MIT runtime, SDK and standard library; fair-code deploy stack and Studio (Sustainable Use), see [Licensing](/learn/licensing) |
| **n8n** | An automation between SaaS apps | n8n Cloud, or a self-hosted server | The n8n database; JSON export | A custom node in n8n's SDK | Fair-code (Sustainable Use) |
| **Windmill** | Scripts and flows, developer-first | Windmill Cloud, or a self-hosted server + workers | Scripts in git, synced to the workspace | Ordinary code in TS/Python/Go | AGPL-3.0 (+ enterprise edition) |
| **Node-RED** | A message flow, often at the edge | A Node-RED server you host | `flows.json` | A custom node package on npm | Apache-2.0 |
| **Zapier / Make** | An automation between SaaS apps | The vendor's cloud only | The vendor's account | A published app in the vendor's platform | Proprietary SaaS |
| **Dify** | An LLM app — chatbot, agent or RAG pipeline — with a hosted chat UI and an API | Dify Cloud, or self-hosted with Docker | Dify's database; a YAML DSL export | A plugin or tool in Python, or any OpenAPI endpoint | Apache-2.0 with added conditions |
| **Retool** | An internal web UI, backend included | Retool Cloud, or self-hosted on enterprise plans | Retool's own store; git sync on higher tiers | JavaScript in the app, custom components | Proprietary |
| **OutSystems / Mendix** | A full-stack application, UI included | The vendor's platform | The vendor's model repository | Extensions in the vendor's IDE | Proprietary |

Others in the same space: **Appsmith** (Apache-2.0) and **Budibase**
(GPL-3.0) sit beside Retool as internal-tool builders; **Flowise** and
**LangFlow** sit beside Dify as visual LLM-app builders; **Power Automate** and
**Power Apps** are the Microsoft counterpart to Zapier and Retool.

## What gets built

This is the distinction that decides whether the rest of the page is relevant
to you.

- **Telo** produces a whole application: the data, the API, the screens over it
  and the work behind it. Pages, tables, boards, forms and filters are declared
  in the same manifest as the API they sit on, checked by `telo check`, and
  drawn by a prebuilt renderer (the `ui` and `ui-react` modules). They are
  written as YAML, not dragged onto a canvas — there is no page-and-button
  builder. An application may also have no screen at all and be called by a
  mobile app, another service or an agent.
- **OutSystems, Mendix** produce a whole application too. The difference is the
  artifact: a model in the vendor's platform, edited in the vendor's tools.
- **Retool, Budibase, Appsmith** produce an internal screen, assembled in a
  browser over data and services that usually already exist.
- **n8n, Zapier, Make, Node-RED** produce neither — they produce a running
  automation with no interface at all.
- **Dify** produces both: a hosted chat interface for end users and an API for
  your own. It overlaps with Telo on AI — Telo's `ai`, `ai-chat`, `embedding`,
  `vector-store` and `mcp-server` modules build the same class of thing, with a
  chat page among the screens. The split is what surrounds the model: Dify gives
  you a prompt-tuning surface and a RAG pipeline out of the box, and an LLM app
  is what it builds; in Telo an AI model is one resource kind among many, wired
  to HTTP, SQL, queues and schedulers by the same rules as everything else.

Telo has a visual editor for the structure of an application, and screens are
declared in YAML. There is no drag-and-drop screen builder. That is a scope
statement, not a ranking. A searchable, filterable admin table with create and
edit forms is a short manifest in Telo, so the choice is about what comes next:
if the screen is all you need and whoever owns it will not write YAML, an
internal-tool builder fits better; if the screen is the front of an application
with rules, processes and other systems behind it, Telo keeps them in one place.

## Who the visual editor is for

Every tool here has a canvas. What differs is which direction it is
authoritative in.

| | Canvas edits | Text is |
| --- | --- | --- |
| **Telo** | the YAML file the CLI runs | the source of truth, both directions |
| **n8n**, **Node-RED**, **Retool**, **Dify** | the platform's own store | an export — a byproduct |
| **Windmill** | scripts synced from git | the source of truth; the GUI is secondary |
| **OutSystems / Mendix** | a proprietary model | not available |

Telo is the only one where the canvas and the file are the same artifact in
both directions. You can draw a topology in [studio](https://github.com/telorun/platform/blob/main/docs/studio.md), commit
the YAML, have a colleague review the diff in a pull request, edit it by hand in
Vim, and reopen it on the canvas unchanged. That round-trip is a hard design
constraint — see [How Telo works](/learn/how-telo-works) — not a feature that
happens to work today.

The consequence for your team: the same manifest is legible to a developer in a
diff and to a reviewer on a canvas. GUI-authoritative platforms make you choose,
and the choice is usually made for you by whoever built the flow first.

## Correctness before it runs

The sharpest difference, and the one that is hardest to see in a demo.

| | Telo | The others here |
| --- | --- | --- |
| Wiring errors | `telo check` resolves every reference and rejects a wrong one statically | The node runs and fails, usually in production |
| Expressions | CEL, type-checked against real JSON Schemas — a typo in a field name is an error | Untyped `{{ }}` templates, evaluated at run time |
| Connections | A `!ref` slot declares the kind it accepts; an incompatible wire will not load | Any node output connects to any node input |
| Contracts | Inputs and outputs are declared schemas, validated at dispatch | Whatever shape the previous node happened to emit |
| Error paths | A `catches:` entry is checked against the errors that step can actually raise, and `error.code` is type-checked inside the branch | An error branch you wire up; what arrives in it is discovered at run time |
| Testing | Manifest tests live beside the code and run in CI | Re-run the flow and look at it |

A flow-based tool tells you what happened after it happened. Telo's analyzer
answers the same questions without executing anything: does this reference
resolve, does this expression type-check against the schema of the thing it
reads, can this resource ever be reached. That is what makes a manifest safe to
refactor, and it is why the analyzer is a first-class package rather than a lint
script. See [Catching errors early](/learn/static-analysis).

## Extending and sharing

On most of these platforms the ceiling is the connector catalogue. Telo makes
the opposite trade: a small standard library of composable primitives, plus a
first-class path to your own.

- **A new capability is a module** — a `Telo.Definition` describing the kind and
  a controller implementing it. It is not a plugin in a vendor SDK; it is the
  same mechanism every built-in kind uses.
- **A kind is declared in the language it is used from.** Its fields, how they
  are type-checked and — for a [templated kind](/extend/templated-definitions) —
  its behaviour are manifest documents, so an extension is visible to the
  editor and the checker rather than code beside the canvas.
- **Controllers are language-neutral by design.** Today you extend Telo in
  TypeScript (Rust for some native modules); the runtime is designed so other
  languages can be added. Which language a controller is written in is
  invisible to the manifest that uses it. The Node.js runtime ships today; a
  narrower Rust runtime is in progress.
- **Modules publish as OCI artifacts** with semver, imports pinned by digest,
  and discovery through the [hub](https://hub.telo.run). Reuse is a versioned
  dependency, not a copied template.
- **Composition is the point.** `Telo.Sequence`, `Run.Choice`, `Run.Projection`
  and `!cel` compose the primitives you have, so the catalogue does not need an
  entry for every combination.

The honest cost: Zapier reaches thousands of SaaS apps and n8n reaches hundreds.
Telo's standard library covers HTTP, SQL, caching, queues, AI models, MCP,
scheduling and the rest of the infrastructure surface — but if your problem is
"post this to Notion when a HubSpot deal closes", the connector already exists
over there and does not here.

## Operating it

| | Telo | The others here |
| --- | --- | --- |
| Deploy | `telo run ./manifest.yaml` on your laptop, `telo deploy` to your own machines or cluster, or a container image you run anywhere — Docker, Lambda, your cluster | The vendor's cloud, or a stateful self-hosted install |
| Scale | Stateless replicas, like any other service | A queue plus a worker pool the platform manages |
| Performance | A step is an in-process call — no queue hop, no per-step persistence; expressions and schemas compile once at load | Per-step orchestration overhead, plus a network round trip per connector call on the hosted platforms |
| Load testing | `Benchmark.Suite` — a resource in the same manifest, with p99 thresholds that fail CI | An external tool, if the platform can be driven by one |
| Observability | Structured logging, OTLP tracing, `--inspect` for a live topology | A per-execution log viewer |
| Durable state | Durable runs record each step, so a crash and restart continue where the work stopped; see [Durable execution](/learn/durable-execution) | Built in on the workflow platforms |

The performance difference is architectural rather than a matter of tuning. An
automation platform schedules an execution, then moves it between nodes through
a queue, usually persisting the payload at each hop — that is what buys the
durability in the row below, and it costs milliseconds per step before any of
your work happens. A Telo application is one process: a step is a function call,
CEL is compiled at load rather than interpreted per invocation, and schemas
compile to validators once and are cached. Serving an HTTP request never leaves
the process.

Be honest about where that shows up. It matters on the request path — an API
under real traffic, a high-volume ingest, anything measured in requests per
second per replica. It disappears when a single slow dependency dominates: a
model call, a third-party API, an unindexed query. Telo does not make your
database faster, and on an LLM workflow the orchestration overhead is noise
either way. Where it does matter, `Benchmark.Suite` measures it from inside the
same manifest, with `p99` thresholds that exit non-zero in CI.

An ordinary Telo sequence runs inside one process and does not persist state
across a crash. Work that must survive one — a payment, an order across several
systems, a wait of days for an approval — is declared as a durable run, which
records each step as it completes and continues after a restart. Durable
execution ships today; the [guide](/learn/durable-execution) says what is
recorded and where it applies, and the automation platforms still have the
larger catalogue of ready-made connectors to wait on.

## Where Telo is weaker

- **No enterprise identity or tenancy yet.** The standard library checks access
  tokens from an identity provider, and has sessions, API keys and authorization
  rules on routes. It has no user directory kept in a database, no ready-made
  single sign-on through OpenID Connect or SAML, no SCIM, no organizations or
  tenant isolation, and screens do not yet change with who is signed in.
- **No record history or spreadsheet import.** A log of who changed which record,
  and importing Excel files, are yours to build.
- **No end-user UI builder.** An admin screen over your API is a few
  declarations, and a custom React component covers what the vocabulary does
  not — but a non-developer cannot assemble a screen by clicking, and a
  consumer-facing frontend is still yours to write.
- **No hosted offering yet.** You host it yourself: on your computer with one command, or on
  machines and clusters of your own with a control plane and its agent
  ([Deploy](/deploy)).
- **A small connector catalogue** next to any established automation platform.
- **Not aimed at non-programmers.** The editor lowers the cost of authoring for
  a developer; it does not make a manifest something an operations analyst will
  own.
- **Pre-1.0.** Breaking changes ship as minor releases, deliberately, while the
  surface settles.

## When another platform is the right choice

- A one-off internal screen over a database that an operations team will own.
- An application that must have single sign-on, SCIM or tenant administration
  from its first release.
- An automation that a non-developer must own and change without you.
- A workflow whose value is entirely in the connectors — a chain of SaaS calls
  with no logic worth type-checking.
- A RAG chatbot that needs hosting on day one, and a prompt surface a
  non-engineer will iterate on without touching a repository.
- A team with no appetite for running a container.

Telo earns its place when the thing you are building is a business application
that will be maintained: reviewed in pull requests, tested in CI, refactored a year from now,
and extended with capabilities nobody sells as a connector.

## Next

- [How Telo works](/learn/how-telo-works) — the model underneath all of this.
- [Coming from somewhere else](/learn/coming-from) — the same exercise for web
  frameworks, Kubernetes and Terraform.
- [Your first HTTP API](/learn/first-http-api) — build one and judge for
  yourself.

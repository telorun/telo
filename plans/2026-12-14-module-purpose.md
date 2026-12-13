---
status: draft
priority: high
depends-on: []
packages: [sdk, analyzer, cli, apps/hub, apps/studio, apps/authoring-agent, examples, starters, blueprints, scripts, docs]
refinement: not-started
---

# Module purpose: a module says what it is for, and the hub filters by it

## Problem

The Telo hub cannot tell a user or an AI agent what a published application is for. Its `entry` filter says what a hit is — a kind to declare, an instance to reference, an application to run — and `metadata.categories` are domain labels (`AI`, `Storage`). An example, a starter, a ready-made product and a product's helper app are all applications, so `entry: [application]` returns them together and nothing narrows the search to one of them.

- Someone looking for a ready-made solution to deploy gets every runnable app: teaching examples, starter apps and the seeders and companions of other products.
- Someone, or Studio's gallery, looking for starters or examples cannot ask the hub for them; they are curated only in this repository's `starters.json` and `examples.json`.
- The kinds of starter libraries appear in kind search, though nobody imports a starter.

## Constraints

None.

## Surface

**Added**

- `metadata.purpose` — an optional, open string on a module's root document, like `categories`; Telo names three values, `solution`, `example` and `starter`, and any other string is accepted.
- Analyzer code `METADATA_UNKNOWN_VALUE` at `metadata.purpose` — a warning for a near-miss of a named value (`starters`, `Starter`, `exmaple`); never blocks run or publish.
- `purpose` member of `telo module manifest --json` — the module's purpose as declared, or null.
- Hub filter `purpose` on `search_resources`, `list_categories`, the `/search/*`, `/refs` and `/categories` routes and the web UI: a list of purpose strings.
- Hub error `ERR_UNKNOWN_PURPOSE` — a `purpose` filter value no indexed module declares and that is neither `example` nor `starter`; HTTP `400`, naming the declared purposes.
- `purpose` echo on `/search/modules` and `/search/resources` — the list applied, or `null` when the default applied.
- `hidden.purpose` on `/search/modules` — how many matching modules the default left out.

**Changed**

- Hub search with no `purpose` — returns no module whose purpose is `example` or `starter`.
- `pnpm run check:examples` — refuses a module listed in `examples/examples.json` or `starters/starters.json` without the matching purpose, and a `starters.json` `category` that disagrees with its module's root kind.
- Studio's "Start from a starter" — the copied root document has no `metadata.purpose`.
- `examples/*`, `blueprints/*/example/` and `starters/{apps,libs}/*` — declare their purpose.

**Removed**

None.

## Vocabulary

**+1** (`metadata.purpose`). Its floor is measured by `telo release floor` in every module that writes it; older analyzers accept unknown metadata, so it is expected to measure none.

**`metadata.purpose`** — what a module is for: a `solution` deployed as it is, an `example` read to learn, a `starter` copied to grow, or any value a publisher coins.

- **Need:** no example, starter or ready-made product can say what it is for, so the hub cannot narrow a search to solutions, and cannot keep examples and starters out of a search for something to compose with.
- Existing vocabulary loses: `categories` are domain labels a kind document may replace for itself, while purpose belongs to the whole module; `entry` says what a hit is rather than what it is for; the OCI `artifactType` names the artifact's format.
- A module loses: the hub must read it on every module without naming one.
- Widening loses: no existing key holds a module's intent; reserving purpose values among `categories` would let a kind relabel itself out of its module's purpose.
- Replacing loses: nothing names it today.
- **Future uses:** Studio or the control plane listing the hub's solutions to deploy by reference (`purpose: [solution]`); Studio's gallery listing third-party starters (`purpose: [starter]`); the authoring agent looking up patterns (`purpose: [example]`); a host's provisioners, derived by the need-provisioners plan (`purpose: [provisioner]`).
- **Editor:** VS Code offers the three named values as "known value" completions from the key's schema `examples`, through `packages/ide-support`'s generic value completion; hover shows the key's description; studio's module form edits it as a text field through its generic string control. No new work.

## Impact

**Performance:** None; the hub filters on one more indexed column.
**Complexity:** one near-miss rule in the analyzer's metadata pass (and its Rust twin where that pass is twinned), one column, filter, default and refusal in the hub, and two rules in `check:examples`.

## Solution

### The key

`metadata.purpose` is one optional string in the `metadata:` block every module already has. The `ModuleMetadata` built-in fragment declares it as a `string` with `examples: [solution, example, starter]` — the values Telo names and acts on — and no enum: like every metadata key, the vocabulary is open, so a publisher may write any value and the hub indexes and filters it. Absent means the module is used as its root kind says: an application is run, a library is imported. The kernel does not read it; it is discovery data, like `categories` and `deprecated`.

| Value | An author's test |
|---|---|
| `solution` | An application someone deploys as it is to get a complete product, configured only through its inputs. Its companions and seeders do not qualify. |
| `example` | Built to teach one thing: you run it and read it. Not deployed as a product, not copied as a base. |
| `starter` | Built to be copied once into your own workspace and grown as your own code. |

A module has one purpose: each test is about the reader's relationship to the module, so something meant to be copied is a `starter` even though it also teaches. A product's helper apps — a per-machine companion, a demo-data seeder — declare nothing; they are still found as applications, and the hub already relates them to their product through imports (`find_dependents`), their publisher and their repository, while the product's README names them. A purpose that structure proves is derived, never declared; the need-provisioners plan derives `provisioner` from its key.

### Static analysis

The metadata pass knows `purpose` as a `string` key, so a non-string is `METADATA_INVALID_TYPE` and a misspelled key (`purpos`) `METADATA_UNKNOWN_FIELD`, as for every known key. Because the hub branches on the value, a misspelled value is checked too: a value that is a near-miss of a named one — by the same rule `METADATA_UNKNOWN_FIELD` applies to keys, case-insensitive — is `METADATA_UNKNOWN_VALUE` at `metadata.purpose`, naming the value it is near. A value that is no near-miss (`provisioner`, `demo`) gets no finding. The named values are read from the fragment's `examples`, so the analyzer holds no list of its own. The warning blocks neither run nor publish. `telo module manifest --json` reports the purpose as declared; the hub stores it and never computes it.

### Hub

- **Default.** With no `purpose`, `search_resources`, `/search/modules`, `/search/resources`, `/refs`, `/categories` and `list_categories` leave out every row of a module whose purpose is `example` or `starter`. A module with no purpose, `solution` or any other value is included. The exclusion is applied in the query, before topK and `LIMIT`, as `entry`'s default is, and the two values are stated once, in the hub's query.
- **Explicit filter.** `purpose: [..]` replaces the default and selects exactly the modules whose purpose is one of the listed values. It combines with `entry`, `category`, `publisher` and `runtime` as those combine: every row of a module carries the module's purpose, so `entry: [kind], purpose: [starter]` returns the kinds of starter libraries.
- **Unknown value.** A value no indexed module declares, other than `example` and `starter`, is refused with `ERR_UNKNOWN_PURPOSE`, naming the declared purposes — as `ERR_UNKNOWN_CATEGORY` refuses a category. `example` and `starter` are always accepted, so a hub holding no starter answers `purpose: [starter]` with an empty list.
- **Echo.** Both search routes carry `purpose`: the list applied, or `null` when the default applied; a hub without this feature sends no key. `/search/modules` adds `purpose` to `hidden`, beside `deprecated` and `contractOnly`.
- `entry` keeps exactly `kind`, `instance` and `application`.
- Ingest stores the purpose from each version's `telo module manifest --json` report as declared.
- The hub's MCP instructions name the filter and say examples and starters are opt-in, within their 4096-character limit.

### Studio and the authoring agent

Studio's "Start from a starter" and its other copy paths remove `metadata.purpose` from the copied root document, because the copy is the user's own module. The authoring agent's primer looks up patterns with `purpose: [example]` and starters with `purpose: [starter]`, and declares a purpose only on a module the user publishes as a solution, example or starter.

### Migration

- `purpose: example` — every root manifest listed in `examples/examples.json`, and every `blueprints/*/example/telo.yaml`.
- `purpose: starter` — every `starters/apps/*` and `starters/libs/*` root manifest.
- Nothing — `blueprints/*/telo.yaml` (libraries imported as kinds), every module under `modules/`, the services under `apps/`, and test manifests and fixtures.
- `examples.json` keeps its tracks and reading order, and `starters.json` stays the gallery's index: they are curation, the key is classification, and `check:examples` holds each to the other.

### Documentation and release

- The root `CLAUDE.md` module-metadata line, `examples/CLAUDE.md`, `starters/README.md`, `apps/hub/CLAUDE.md` and `apps/hub/README.md` (default, echo, refusal, `hidden.purpose`), and the analyzer guide's metadata section (the one key whose value is checked, and why).
- `apps/authoring-agent/chat/primer.md`, as above.
- `docs/extend/` page on publishing a module: when to declare a purpose and what each named value means.
- `telo release floor` for every module writing `purpose`, and a fragment via `telo release add` for every released unit touched.

### Verify

- `telo check` warns `METADATA_UNKNOWN_VALUE` at `metadata.purpose` for `starters` and `Starter`, says nothing for `provisioner`; `telo publish` and `telo run` succeed in all three cases.
- Over a fixture of a starter library, an example app and an ordinary library, a default search returns only the ordinary library's kinds, and `/search/modules` answers `purpose: null` with `hidden.purpose: 2`.
- `purpose: [starter]` returns all 19 starters; `purpose: [example]` returns every module in `examples.json` and every blueprint example.
- Over a fixture of a product declaring `solution`, its companion app and its seeder app declaring nothing, `entry: [application], purpose: [solution]` returns only the product, and `entry: [application]` returns all three.
- A module declaring `purpose: provisioner` appears in a default search and under `purpose: [provisioner]`; `purpose: [blueprint]` on a hub where nothing declares it is `ERR_UNKNOWN_PURPOSE` naming the declared purposes; `purpose: [starter]` on an empty hub is an empty list.
- `check:examples` fails when a listed example drops its purpose, and when a `starters.json` `category` disagrees with its root kind.
- A starter copied through Studio has no `metadata.purpose`.

## Decisions

- **Purpose is its own axis, beside `entry`.** `entry` says what a hit is and what you do with it — declare, reference, run; an example, a starter and a solution are all applications you run. Widening `entry` with them would break that promise.
- **Not `categories`.** A kind document's `metadata.categories` replaces its module's, so categories are per kind while purpose is per module; reserving purposes among them would let a kind relabel itself out of its module's purpose and mix two axes in one list.
- **The key is `purpose`.** `type`, the converged key elsewhere (NuGet `packageType`, Helm `type`, Backstage `spec.type`), loses: in every Telo manifest position `type:` is a value's JSON Schema type, and a reviewer reads it as a discriminator.
- **`solution`, as the enterprise marketplaces call a ready-to-deploy product** (AWS Solutions Library, Google Cloud Marketplace, Azure solution templates). Self-hosted catalogs' "app" loses: every runnable root module is already an application in Telo. `template` loses for starters: a template in Telo is the body a kind expands and stays linked to, the opposite of a one-time copy.
- **The vocabulary is open, with named values** — the registered/extension split of IANA link relations and Backstage's `spec.type`: Telo names the values its consumers act on, publishers may coin others, and nothing refuses one. Only a near-miss of a named value is warned, because the hub branches on those values and a misspelled `starters` would otherwise silently put a starter's kinds into every composer's results.
- **Examples and starters are opt-in in search**, as applications already are under `entry`: search serves someone composing a manifest, and an include filter over an open vocabulary cannot say "everything but starters". Ranking them lower loses: a down-ranked starter still fills topK when few modules match.
- **Only intent structure cannot prove is declared.** A declared value restating structure could disagree with it; a purpose structure proves is derived.
- **One value per module**, because each test is about the reader's relationship to the module; a list would make one module two hub rows with conflicting uses.
- **Helper apps declare nothing, and a solution's parts are not grouped.** Their relations are derived (imports, publisher, repository) and the product's README names them; a declared "part of" relation has no trust rule on an open registry.
- **The JSON catalogs stay as curation**, checked against the key, because tracks and reading order are not classification.
- **Copies drop the key**, because a copied starter is the user's own module, not a starter.

## Examples

A starter, an example and a solution declare their purpose in the metadata they already carry:

```yaml
kind: Telo.Application
metadata:
  name: TodoApp
  version: 1.4.0
  purpose: starter
  description: >-
    A task list with a database, an API and its screens, ready to copy into a workspace
    and grow into an application of your own.
```

```yaml
kind: Telo.Application
metadata:
  name: HelloApi
  version: 2.1.0
  purpose: example
  description: >-
    The smallest HTTP API: one route answering a greeting, written to be read line by line.
```

```yaml
kind: Telo.Application
metadata:
  name: KubeConsoleApp
  version: 0.9.0
  purpose: solution
  description: >-
    A web console showing the state of a Kubernetes cluster and acting on it, deployed as it is.
```

A misspelled value:

```console
$ telo check ./starters/apps/todo-app
warning METADATA_UNKNOWN_VALUE telo.yaml:5:12 metadata.purpose: "starters" is not a purpose Telo names — did you mean "starter"? The hub hides examples and starters from default search only by their exact names.
```

An AI agent looking for a ready-made product through the hub's MCP tools:

```json
{ "tool": "search_resources", "arguments": { "query": "kubernetes cluster console", "entry": ["application"], "purpose": ["solution"] } }
```

and for a starter to begin from:

```json
{ "tool": "search_resources", "arguments": { "query": "task list with a database", "entry": ["application"], "purpose": ["starter"] } }
```

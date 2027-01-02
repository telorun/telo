---
slug: /learn/workspaces
description: "telo-workspace.yaml declares what a project releases and where each unit publishes, which paths are not release-relevant, and, in a Telo project, how runs resolve .env files."
---

# Workspaces

A `telo-workspace.yaml` at the root of a project declares it a **workspace**.
`release:` says what the project releases and where each thing publishes. Every
path the release system names (a unit key, a ledger entry, a changelog fragment,
a unit's version) is relative to the directory holding the file.

Most workspaces need very little. A single-destination project of packages is
this:

```yaml
release:
  ecosystems:
    docker: { registry: ghcr.io/acme }
  units:
    - { path: packages/*, ecosystem: npm }
    - { path: apps/api, ecosystem: [npm, docker] }
```

and a project of Telo modules is two keys:

```yaml
release:
  ecosystems:
    telo: { registry: oci://ghcr.io/acme }
  units:
    - { path: modules/*, ecosystem: telo }
```

The file is **optional**, and so is every block in it. A marker whose whole
content is comments is a valid one.

## Every field lives in a block scoped to what it governs

`release:` is read by `telo release` (and `telo-release`): what the workspace
releases, where each thing publishes, which paths are not release-relevant.
`env:` is read by `telo run` when it resolves a manifest's environment. Nothing
reads across: a run never consults `release.units`, which is why a manifest under
`examples/`, in no release subtree at all, still gets the full env walk.

Here is every key, with the default each omission falls back to. For how the
`release:` block is used end to end, see
[Versioning and releases](./overview.md).

```yaml
# telo-workspace.yaml — the anchor. Its LOCATION is what unit keys, ledger
# entries and fragment paths are measured from, and where the `.telo/cache` cache
# lives. Every FIELD lives in a block scoped to what it governs. Every block,
# and every key in it, is optional.

# ── how `telo release` behaves ───────────────────────────────────────────────
release:
  # The highest bump a release may make: patch, minor or major (the default).
  # A plan that needs more is refused (`MAX_BUMP_EXCEEDED`). A unit entry may
  # set its own.
  maxBump: minor

  # How a released version is tagged: text with the placeholders {key} (the
  # unit's path), {name} (its short label) and {version}. Default
  # `{key}@{version}`, and `v{version}` for a unit at the workspace root. A unit
  # entry may set its own.
  tagFormat: "{name}/{version}"

  # Paths under a unit whose changes are not release-relevant, so no changelog
  # fragment is asked for. Unit-relative, gitignore-style. Declaring it
  # REPLACES the built-in default (shown here verbatim); `[]` ignores nothing.
  ignore:
    - "**/tests/**"
    - "**/docs/**"
    - "**/plans/**"
    - "**/README.md"
    - "**/CHANGELOG.md"

  # Per-ecosystem defaults: any key an ecosystem reads at an anchor may be set
  # here instead, and an anchor's own settings override it.
  ecosystems:
    # `hubs`: where a module is registered; `[]` for nowhere.
    # `registerOnPublish`: whether `telo publish` registers what it pushed.
    telo: { registry: oci://ghcr.io/acme, hubs: [https://telo.sh], registerOnPublish: false }
    docker: { registry: ghcr.io/acme }
    helm: { registry: oci://ghcr.io/acme/charts }
    pypi: { registry: https://pypi.org/simple }

  # The release units. A unit is a directory with one version, one changelog
  # (`<unit>/CHANGELOG.md`) and one fragment target; its key is its
  # workspace-relative path. Bare string or object, LAST match wins, a `!`
  # entry excludes. A directory is at most one unit.
  units:
    # A Telo module: `ecosystem` names the ecosystem, anchor `.`.
    - { path: modules/*, ecosystem: telo }
    - "!modules/scratch"

    # Object form. This subtree overrides the destination at its `telo` anchor.
    - path: vendor/aws/*
      ecosystem: { telo: { ".": { registry: oci://ghcr.io/acme/aws } } }

    # One unit, several ecosystems: an npm package and its Rust twin share ONE
    # version and one changelog. Anchors are literal directories inside the
    # unit. `version` says which file holds the version, because two anchors
    # keep one.
    - path: engine
      ecosystem: { npm: nodejs, cargo: [rust, rust/macros] }
      version: nodejs/package.json

    # A package with an image and a chart beside it. `context` is the
    # workspace-relative build context; `name` the image repository name.
    - path: apps/api
      ecosystem:
        npm: .
        docker: { ".": { context: ., name: api } }
        helm: chart
      version: package.json

    # No ecosystem: the unit declares its version and what it ships.
    - path: extension
      version: package.json
      payload: { command: pnpm exec vsce ls --no-dependencies }

    # No ecosystem, a plain-text version file: a file holding only the version
    # line, and a pointer into a TOML file the unit does not read as a package.
    - { path: apps/proxy, version: VERSION, payload: ["**"] }
    - path: apps/legacy
      version: { file: pyproject.toml, pointer: /tool/poetry/version }
      payload: ["**"]

    # A Python project. Its `name` labels it in a tag format.
    - { path: apps/worker, ecosystem: pypi, name: jobs }

    # A bundled package: a bundler metafile whose inputs from other units are
    # inline edges.
    - { path: packages/bundle, ecosystem: npm, metafile: dist/meta.json }

    # A change only to this subtree's docs DOES ask for a fragment here.
    - path: vendor/acme/*
      ecosystem: telo
      ignore: ["**/tests/**"]

  # Units sharing one version: every member releases at the highest level any
  # member needs.
  groups:
    core: [packages/core, packages/client]

# ── how `telo run` resolves a manifest's environment ─────────────────────────
env:
  # How far up the `.env` walk may climb. Workspace-relative, gitignore-style,
  # matched against each ancestor DIRECTORY; the nearest match stops the walk.
  # Omitted: the walk stops at this file.
  roots:
    - vendor/*

  # Which files are collected in each directory, later winning within one
  # directory. Each is a filename, or `{ name, sensitive }` for a file holding
  # values that must not be committed or synced. Declaring it REPLACES the
  # default (`[.env, { name: .env.local, sensitive: true }]`); `[]` collects
  # none. Filenames only — a `/` or a glob is an error.
  files:
    - .env
    - .env.production
    - name: .env.local
      sensitive: true
```

### What a unit entry holds

- **`path`** — the directory, or a pattern of them. A directory is at most one unit.
- **`ecosystem`** — what the unit ships through, each served by an adapter the host
  registered: `telo` (modules), `npm`, `cargo`, `docker`, `helm`, `pypi`. A name (`npm`),
  an order-free set (`[npm, docker]`) or a map of ecosystem to anchor, anchor list,
  or anchor to settings (`{ npm: nodejs, cargo: [rust, rust/value] }`). An
  **anchor** is a literal directory inside the unit holding exactly one package of
  that ecosystem, recognised by its adapter (`npm`: a `package.json` with a
  version; `cargo`: a `Cargo.toml`; `docker`: a Dockerfile; `helm`: a `Chart.yaml`;
  `pypi`: a `pyproject.toml` whose `[project]` table has a `name`;
  `telo`: a module doc with a version); the name and set forms mean anchor `.`.
  An anchor is one package and covers nothing beneath it. Absent: the unit
  declares `version:` and `payload:` itself. A module lists no anchors for its own
  npm and Cargo packages; they are read from the module doc.
- **`version`** — where the version lives: a file a handler reads, or
  `{ file, pointer }` into JSON, YAML or TOML. `package.json`, `Cargo.toml`,
  `Chart.yaml`, `telo.yaml` and `pyproject.toml` (`version: pyproject.toml` reads
  `[project].version`, also on a unit with no ecosystem) are read as what they are;
  any other file name is a **plain version file** holding only the version line
  (`version: VERSION`). A pointer into TOML (`/tool/poetry/version`) reads a
  `[table]` header and a `key = "value"` line; dotted keys and inline tables are
  refused. Required unless exactly one anchor's
  ecosystem defaults a location (`docker` defaults none). Every anchor's location
  and every `versionFiles` entry is written with it, and `telo release check`
  refuses a unit whose locations disagree.
- **`payload`** — a declared file set, patterns or `{ command }` printing
  unit-relative paths, one more layer beside the ecosystems' own. Required when no
  anchor contributes a layer (a private npm package supplies its version, not a
  layer).
- **`metafile`** — a bundler metafile whose entries are inline edges.
- **`versionFiles`** — patterns or `{ path, pointer }` of further files carrying the
  unit's version; a `Cargo.toml` also moves its `Cargo.lock` entry.
- **`name`** — a short label for the unit, read by `{name}` in a tag format and
  shown as its name in the plan. Default: the last segment of its key; the unit at
  the workspace root has none, so a `{name}` tag format needs one there.
- **`tagFormat`** — the tag format for this entry, winning over the block's. See
  [Tags](./commands.md#tags).
- **`ignore`**, **`maxBump`** — as the block's, for this entry.

An ecosystem's own keys sit at an anchor or in `release.ecosystems.<ecosystem>`,
never flat on the entry: `registry` for `telo`, `docker` and `helm` (the base
a package publishes under — `<registry>/<unit directory name>`, `<registry>/<name>`
and `<registry>/<Chart.yaml name>`; `npm` and `cargo` read none, since the package
says where it goes), docker `name` (default the anchor directory's name),
docker `context` (default the anchor directory; the ignore file is
`<Dockerfile>.dockerignore` beside the Dockerfile, else `<context>/.dockerignore`,
its patterns anchored at the context) and `pypi`'s optional `registry` (a simple-API
index base URL with no default, published to as `<registry>/<normalized name>` and
read back from; with none the anchor has no destination, and its layer cannot be
verified and keeps its recorded digest). A key none of the entry's ecosystems reads
is `WORKSPACE_UNKNOWN_KEY`, naming the ecosystem.

`telo` reads two more, about [hubs](#which-hubs-a-module-goes-to): `hubs` and
`registerOnPublish`.

## Two rules to keep in mind

**A declared list replaces its default; it never extends it.** Adding
`.env.production` means writing all three entries, `.env.local` with its
`sensitive: true`, and adding one `ignore`
pattern means writing the whole set. The set in force is then always exactly one
authored list, readable in one place, rather than something you have to assemble
from a built-in you cannot see.

**`release:`'s own `ignore:` and `maxBump:` are defaults its entries override,
key-wise, and an ecosystem key an anchor does not set falls back to
`release.ecosystems.<ecosystem>`.** Below that, the adapter's own rungs apply —
for `telo` only: `--registry`, `TELO_OCI_REGISTRY`, then the base the module's own
ledger entry recorded.

## Which hubs a module goes to

A hub is where a published module is found through search. Two keys of the `telo`
ecosystem say which hubs a module belongs on, under `release.ecosystems.telo` or
at a unit's `telo` anchor:

- **`hubs`** — a list of hub addresses, each `https`, or `http` on this machine,
  with no credentials; anything else is `WORKSPACE_INVALID_VALUE` at that entry.
  A list at the anchor replaces the outer one, and `[]` means the module goes to
  no hub. Omitted: `TELO_HUB_URL`, else `https://telo.sh`.
- **`registerOnPublish`** — whether `telo publish` registers the module after
  pushing it; `false` by default. Only the push decides publish's exit status: a
  registration that still fails after its retries is a warning. The whole step
  takes at most 60 seconds, so a pipeline publishing many modules leaves the key
  off and runs `telo module register --workspace` once at the end.

```yaml
release:
  ecosystems:
    telo:
      registry: oci://ghcr.io/acme
      hubs: [https://hub.acme.dev, https://telo.sh]
      registerOnPublish: true
  units:
    - { path: modules/*, ecosystem: telo }
    - path: modules/billing
      ecosystem: { telo: { ".": { hubs: [] } } }
```

[`telo module register`](../../cli/README.md#registering-with-a-hub) reads `hubs`
too, and says what `hubs: []` means for each way of running it.

The keys say where modules go, not where authors look: `telo search` and
`telo hub` never read them. A private fork that keeps a public `hubs` with
`registerOnPublish: true` announces its refs there, so change `hubs` together
with `registry`. An older telo refuses both keys, so upgrade telo before writing
them.

## Where units publish

A module's ref is its registry base plus its **own directory name** — so
`vendor/aws/s3` under `oci://ghcr.io/acme/aws` publishes to
`oci://ghcr.io/acme/aws/s3`; an image is `<registry>/<name>`, a chart
`<registry>/<Chart.yaml name>`, a Python project `<registry>/<normalized name>`.
A `telo`, `docker` or `helm` anchor whose cascade ends with no `registry` is
`NO_DESTINATION_KNOWN` (a `pypi` anchor without one simply has no destination), reported by `check`, `order` and
`verify`. Two rules follow, and `telo release` checks both before it builds
anything:

- **Two units must not resolve to one ref** — the check covers every `order` row. `vendor/aws/storage` and
  `vendor/google/storage` inheriting a single base would overwrite one artifact
  (`DESTINATION_COLLISION`). Rename a directory, or give one subtree its own
  `registry:` at its anchor.
- **A relative import leaving a module must name a module the workspace
  releases.** Publishing writes `imports: ../../modules/sql` as the ref the
  workspace assigns `modules/sql`, whatever base and depth the importer sits at,
  so a target the workspace does not release — a library inside another
  module's directory, say — has no ref to write (`IMPORT_TARGET_NOT_RELEASED`).

## Telo projects

The rest of this page is what the marker means to Telo itself.

**Its location is what matters most.** The kernel walks up from an entry manifest
looking for it and anchors the module cache (`.telo/cache`) at the directory that
holds it, so every app in the workspace resolves a shared dependency once into one
cache instead of once per app. The same location bounds the walk that collects
`.env` files. A marker whose whole content is comments still anchors the cache and
bounds the env walk, which is all a session workspace ever needs.

**For a deployment**, the marker decides where `telo install` writes the cache and
where `telo run` looks for it: an image that copies only the app directory ships
no cache at all, and one that copies the marker must copy the `.telo/cache` tree
beside it. `TELO_CACHE_DIR` overrides both: see
[where the cache lands](../deploy/docker.md#where-the-cache-lands).

## Bounding what a run can read

By default `telo run` walks from the manifest up to the marker, collecting the
env files it finds, with a nearer file winning over a farther one and the real
process environment winning over all of them.

`env.roots` draws a tighter line. It is what keeps a vendor subtree's apps from
picking up a repo-root `.env` in a monorepo that holds several teams' work:

```yaml
env:
  roots:
    - vendor/*
```

A run under `vendor/aws/s3` now stops at `vendor/aws/`, and one under `modules/`
— matched by no pattern — still walks to the marker.

## Sensitive env files

A sensitive env file holds values that must not be committed or synced. With no
`files:` declared, `.env.local` is the sensitive one and `.env` is not — nothing
changes for a workspace that declares nothing. With `files:` declared, a file is
sensitive only when its entry says so, and no filename is special:

```yaml
env:
  files:
    - .env
    - name: .secrets
      sensitive: true
```

`sensitive` takes `true` or `false`. An unknown key in an entry
(`sensitve: true`) is `WORKSPACE_UNKNOWN_KEY` and a wrong type is
`WORKSPACE_INVALID_VALUE`, both inside `env:`, so `telo run` refuses on them.

These read the mark:

- **`telo env template`** writes every secret and every need field marked
  sensitive to the LAST sensitive entry of `env.files`, and everything else to
  the last entry that is not. When the workspace declares no entry of the kind a
  value needs, it refuses and names what to add. It warns when a sensitive file
  it wrote is not ignored by git.
- **`telo run`** warns when a `secrets:` entry, or a need field marked
  sensitive, takes its value from a file that is not:
  `[env] secret DB_PASSWORD is set in ./.env, which env.files does not mark
  sensitive — move it to a sensitive file`. The run proceeds.
- **Studio's Variables tab** writes a new secret to the LAST sensitive entry
  beside the manifest, refuses naming `env.files` when there is none, and shows
  `telo run`'s warning on a secret's row.
- **Telo Cloud working copies, Copy to Telo Cloud project and agent sync** leave
  every sensitive file out — judged by the nearest `telo-workspace.yaml` at or
  above the file, `.env.local` where none governs — so it is never committed,
  copied into a project or synced into an agent's session.

The mark has nothing to do with log redaction, which follows what a manifest
declares as secret wherever the value came from.

**telo 0.120.0 is the first release that reads the object form.** An older
`telo run` refuses a marker using it (`WORKSPACE_INVALID_VALUE` inside `env:`),
and a marker has no `requires:` to say why — so upgrade every machine and image
that runs the workspace before writing an entry as `{ name, sensitive }`.

## Accepting advisories for `telo audit`

`audit:` is read by [`telo audit`](../../cli/README.md#telo-audit-manifest) alone; no other
command reads its content. Each `ignore:` entry accepts one advisory until a date:

```yaml
audit:
  ignore:
    - id: CVE-2026-15074
      reason: Brochure serves its own static site; no route guard sits in front of Http.Static.
      expires: 2026-12-31
```

`id`, `reason` and `expires` (`YYYY-MM-DD`) are all required. An entry matches an advisory
whose id or any alias equals its `id`, so the CVE and the GHSA of one advisory are
accepted by either. A matched advisory is listed as ignored with its reason and
expiry; after `expires` the entry no longer applies and the advisory is an error
again, naming the entry. A mistake inside `audit:` refuses `telo audit`. An application
outside a workspace adds a marker holding only `audit:`; a marker with no `release:` block
is valid, and it also anchors the cache and bounds the env walk like any other. An older
telo warns about the unknown block.

## Deploying: `telo:` and `deploy:`

Two blocks say how the workspace's applications are deployed. Only deploying reads
them: `telo run`, `telo check` and the editors keep using the telo they run, and a
mistake in either block is reported by whatever reads that block, never by a run.

```yaml
# telo-workspace.yaml
telo:
  version: 0.150.0                       # every application
  overrides:                             # except these
    apps/worker: 0.149.2
    "oci://ghcr.io/acme/status": 0.149.2

deploy:
  controlPlane: https://deploy.acme.example
  project: prj_7Qk2Ab3x
  stages:                                # only where a stage differs
    production:
      controlPlane: https://console.telo.cloud/acme
      project: prj_9aB4cD5e
```

`telo: 0.150.0` is the short form of `telo: { version: 0.150.0 }`. A version is an
exact published one — a full `major.minor.patch`, a candidate as `0.150.0-rc.1` —
and ranges are refused, because one commit must give one runtime. `overrides` is
keyed by an application's workspace-relative path or an `oci://` repository
(`oci://ghcr.io/acme/status`, no tag or digest); the same path written two ways
(`apps/worker`, `./apps/worker/`) is one key and may appear once, and a path must
name a `Telo.Application`.

`deploy.controlPlane` is the address of the control plane: an https URL, which may
carry a path; `http` is accepted only where the host is the machine itself
(`localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`). Credentials, a query, a
fragment, a host ending in a dot, an empty path segment and `%2f` or `%5c` in the
path are refused, and one trailing slash is not part of the address. A stage's
`controlPlane` is held to the same rule.
`project` is the project's id as the control plane printed it, never its name, and
is absent until the first deploy has chosen or created one. A `project` without a
`controlPlane` is refused, since an id means nothing without the control plane
that holds it.

A `stages` entry only says how that stage differs; the stages themselves are kept
at the control plane, and a stage name is a slug (lowercase letters, digits and
`-`, starting with a letter). `project` alone in a stage is another project on the
block's control plane. `controlPlane` alone in a stage never inherits the block's
project, so a deploy there asks which project at a terminal and needs `--project`
in a pipeline. An entry with neither is refused.

**You rarely write either block.** The first `telo deploy` writes `deploy:` with the
control plane and the project it created or chose, and `telo:` with the telo it
deployed on, into the workspace's marker — or a new `telo-workspace.yaml` at the
repository's root — behind the same confirmation that creates them; `telo
deploy projects link` writes `deploy:` for an existing project. The stages, their
default, the apps, targets, domains and values are not in the marker: they are kept
at the control plane, so a pull request can change which project or telo a command
uses, never what a credential may reach there.

**Which telo a deployment runs on** is the first of: `--telo`; the application's line
in `overrides`, else `version`; the telo of the environment's latest deployment, else
the app's; the running telo, when it is a release. That
release checks, builds and prepares the application, so one commit gives one runtime
whoever deploys it, and a redeploy or a rollback repeats the telo of the deployment it
names. Changing the line changes nothing that runs: each stage takes it at its next
deploy, and `telo deploy status` lists the stages still behind.

**Where a command looks.** Walking up from the working directory, the nearest
directory holding either a marker with a `deploy:` block or a `.telo/deploy.json`
wins — the file `telo deploy projects link` writes outside a workspace, `{ version: 1,
controlPlane, project }`. With neither, a command uses the only control plane signed
in to and its only project, or is refused naming them. See
[Self-hosting](https://github.com/telorun/platform/blob/main/docs/self-hosting.md).

## What happens when the file is wrong

`telo release` refuses on any error in it. `telo run` is scoped to `env:`: a
problem anywhere else is printed and the run proceeds, because aborting every app
in a workspace over a release typo is not a trade worth making. A problem *inside*
`env:` does stop the run — falling back to the marker-wide bound would widen the
walk, which is the opposite of what the block was written to do.

An unrecognized top-level block is a warning, so a marker written for a newer
telo still runs on an older one; a near-miss of a known block (`relase:`) is an
error, because its settings would otherwise go silently unapplied.

Three checks need to see the repository rather than just the file, and `telo release`
runs them alongside the editor: a `release.units` entry that discovers no
unit (`WORKSPACE_ENTRY_MATCHES_NOTHING`), one every later entry re-claims or
every later `!` removes (`WORKSPACE_ENTRY_SHADOWED`), and a marker nested under
another (`WORKSPACE_MARKER_SHADOWED`). They are warnings — an inert entry is not
a reason to fail a release — but they are never only a squiggle.

If you are moving from a marker that carried `release.modules` and `release.registry`
(or a top-level `modules:` list), write the same subtrees as `release.units` entries
with `ecosystem: telo` and the base under `release.ecosystems.telo`. `telo release`
names the move (`WORKSPACE_MODULES_MOVED`) rather than reporting an unknown field, and
refuses a flat `registry:` on a unit entry the same way.

---
slug: /release/units-and-ecosystems
description: "A release unit is a directory with one version and one changelog. What npm, cargo, docker, helm, pypi and Telo anchors read and publish, and where the edges between units come from."
---

# Units and ecosystems

A **unit** is what gets released: a directory with one version, one changelog
(`<unit>/CHANGELOG.md`) and one place to describe changes, however many packages
it ships. Its key is its workspace-relative path (`modules/sql`), never a bare
name, because two directories in different subtrees can share a name and a path
cannot.

The units of a project are listed in its `telo-workspace.yaml`. One unit can
hold several packages:

```yaml
release:
  maxBump: minor
  ecosystems:
    telo: { registry: oci://ghcr.io/acme }
    docker: { registry: ghcr.io/acme }
    helm: { registry: oci://ghcr.io/acme/charts }
  units:
    # An npm package and its Rust twin: one version, one changelog.
    - { path: core, ecosystem: { npm: nodejs, cargo: rust }, version: nodejs/package.json }

    # A package, the image built from it and its chart.
    - path: apps/api
      ecosystem: { npm: ., docker: { ".": { context: . } }, helm: chart }
      version: package.json

    # A Telo module that also ships its image.
    - { path: apps/worker, ecosystem: [telo, docker] }

    # Every directory under modules/ is a Telo module.
    - { path: modules/*, ecosystem: telo }
```

So `core` is one component with one version across `nodejs/package.json` and its
crate, and `apps/api` releases with one changelog entry whether the change was in
TypeScript, the Dockerfile or the chart.

`release.units` is written because what a project releases cannot be derived: a
scan of the whole tree would read every example and every cached copy as
something to publish. [The workspace file](./workspace-file.md) documents every
key of an entry.

## One unit, several ecosystems

A unit ships through **anchors**: an ecosystem plus a literal directory inside
the unit, holding exactly one package of that ecosystem.

| Ecosystem | An anchor is | The version lives in | A change is seen in | Published to |
| --- | --- | --- | --- | --- |
| `npm` | a directory with a `package.json` | `version` | what the package manager would pack | the package registry, as the package says |
| `cargo` | a directory with a `Cargo.toml` | `package.version`, and its `Cargo.lock` entry | what `cargo package --list` selects; for a binary or linked library, also every external package it links | the crate's own registry |
| `docker` | a directory with a `Dockerfile` | nowhere by default: the unit's other anchor, or a `version:` the unit declares | the build context minus its ignore file, plus the Dockerfile | `<registry>/<name>`, tagged with the unit's version |
| `helm` | a directory with a `Chart.yaml` | `version` and `appVersion` | what `helm package` includes | `<registry>/<chart name>` |
| `pypi` | a directory with a `pyproject.toml` whose `[project]` table has a `name` | `project.version` | the sdist its `[build-system]` backend builds | `<registry>/<normalized name>`, when a `registry` is set |
| `telo` | a directory with a module `telo.yaml` | `metadata.version` | the manifest and every controller, library and asset layer | `<registry>/<directory name>` |

A crate that builds a binary or a linked library (a `bin`, `cdylib`, `staticlib`
or `dylib` target) also holds, in place of the `Cargo.lock` cargo generates, the
name, version and source of every external package it links: normal and build
dependencies, across every feature and platform. So a lockfile-only bump of one
releases the crate, while a bump of a dev dependency moves nothing, and a
library-only crate's content never moves with its dependencies. Reading that
needs every platform's crates on disk: run `cargo fetch --locked` first.

A component with only a Dockerfile is a `docker` anchor, or a unit declaring
`version:` and `payload:` itself.

## Python projects

`ecosystem: pypi` ships a Python project through an index. An anchor is a
directory holding a `pyproject.toml` whose `[project]` table has a `name`; a
Poetry 1 file with only `[tool.poetry]` is not one, so that unit declares
`version: { file: pyproject.toml, pointer: /tool/poetry/version }` and a `payload:`.

- **Version.** `project.version`; `apply` rewrites it as a one-line splice. When
  `project.dynamic` lists `version`, the anchor keeps no static version and the
  unit declares `version:` itself, a plain version file the build backend reads
  (a version derived from git cannot be planned).
- **Payload.** The files of the sdist the project's `[build-system]` backend
  builds through PEP 517 in a fresh virtual environment, so the backend's own
  include and exclude rules decide what ships; the planner keeps no ignore list.
  Building needs Python 3 with `venv`, and the build requirements come from the
  index pip is configured with. A `pyproject.toml` with no `[build-system]` ships
  nothing: declare `payload:` on the same entry beside `ecosystem: pypi`.
- **Registry.** With `registry` set (a simple-API index base URL, at the anchor
  or under `release.ecosystems.pypi`), `verify` and `baseline` fetch the published
  sdist at the version's normalized spelling (`1.0.0-rc.1` is served as `1.0.0rc1`)
  and digest it by the same rule; a version the index does not serve reads as
  unpublished. With none the content cannot be verified and keeps its recorded
  digest.
- **Edges.** From runtime requirements (`project.dependencies`,
  `project.optional-dependencies`) whose source is a sibling project's directory:
  `[tool.uv.sources]` with `path = "<dir>"` or `workspace = true`,
  `[tool.poetry.dependencies]` with `path`, or a PEP 508 `file:` reference rooted at
  `${PROJECT_ROOT}` (PDM) or `{root:uri}` (Hatch). Requirements from an index, git
  or a URL are pins, and dependency groups and dev tables are never edges; any
  other `file:` reference, or a path leaving the workspace, fails the plan naming
  the requirement.
- **On apply.** A linked requirement with a single `==`, `>=` or `~=` specifier is
  rewritten to the sibling's new version, and the `uv.lock`, `poetry.lock` and
  `pdm.lock` entries that record a moved version are moved with it.

## Linking units without an adapter

No unit-entry key declares an edge: `dependsOn` is an unknown key. An edge is read
from files so that it can be true: a hand-written one that went stale would
release identical bytes, and nothing could check it. Any other version range a dependent
states at runtime is a pin: the dependent is unaffected until its author edits the
range, which moves its own digest. Which mechanism covers a case:

1. **The dependent really consumes the other's files.** An image whose docker
   `context` spans both units, or a declared payload that holds the other unit's
   version file (a `{ command }` payload reaches a sibling's file), adds the edge
   by itself:

   ```yaml
   units:
     - { path: apps/proxy, version: VERSION, payload: ["**"] }
     - path: apps/gateway
       ecosystem: { docker: { ".": { context: apps, name: gateway } } }
       version: VERSION
   ```

   `apps/gateway`'s build context holds `apps/proxy/VERSION`, so it bumps when
   `apps/proxy` does.
2. **A package file declares the dependency.** The ecosystems read `workspace:` ranges
   (npm; in a project whose package manager has no workspace protocol, a plain range on a sibling package), path dependencies (cargo), `file://` chart dependencies (Helm), Python
   path dependencies (above) and a Telo module's relative imports.
3. **The two must ship together**, with nothing in the files to say so: put them
   in a group.

   ```yaml
   groups:
     core: [apps/api, apps/worker]
   ```

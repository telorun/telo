---
slug: /release/reading-a-plan
description: "telo release status prints, per unit, the current version, the planned one, the level and why. What decides a bump: the digest of what ships, the dependency edges and the change notes."
---

# Reading a plan

`status` prints, for every unit that releases, the current version, the planned
one, the level and **why**. Nothing is written: it is the answer to "what would
happen if I released now?".

A workspace of two packages in a group, an application that ships an npm package
and an image, and a worker:

```yaml
release:
  maxBump: minor
  ecosystems:
    docker: { registry: ghcr.io/acme }
  units:
    - { path: packages/*, ecosystem: npm }
    - path: apps/api
      ecosystem: { npm: ., docker: { ".": { context: . } } }
      version: package.json
    - { path: apps/worker, ecosystem: npm }
  groups:
    platform: [packages/core, packages/client]
```

`packages/core` got an `Added` fragment, `apps/worker` was edited with none, and
the image's build context is the whole workspace, so it holds the `package.json` of every other unit:

```bash
npx telo-release status
```

```console
apps/worker      0.9.1 → 0.9.2  patch — payload changed, unattributed
packages/client  1.4.3 → 1.5.0  minor — group platform  [platform]
packages/core    1.4.3 → 1.5.0  minor — declared  [platform]
apps/api         2.0.4 → 2.1.0  minor — imports packages/core; holds the version of packages/core; holds the version of packages/client; holds the version of apps/worker
CHANGELOG_ENTRY_REQUESTED  1 unit(s) have their own changes but no fragment describes them, so their changelogs will not mention this release: apps/worker. One `release add` can name them all.
```

- **declared**: a fragment names the unit.
- **imports X**: a dependency of the unit is bumping, so it bumps at the same level.
  `imports` covers an npm `workspace:` range, or a plain range on a sibling where npm itself manages the workspace, a crate's path dependency, a chart's
  `file://` dependency, a Python path dependency and a Telo module's relative
  import alike.
- **holds the version of X**: the unit ships another unit's version file. An
  image whose build context contains `core`'s `package.json` changes when `core`
  does.
- **group platform** and `[platform]`: the unit shares a version with its group.
  Nothing fragment-worthy happened in `client`; it moves because `core` did.
- **payload changed, unattributed**: the digest of what the unit ships moved and
  nothing explains it, so it ships as a patch and nobody has to invent prose. The
  `CHANGELOG_ENTRY_REQUESTED` warning names it; one `add` removes the warning.

A change to one anchor moves every anchor of its unit to the same number: a
Dockerfile-only fix in `apps/api` bumps its npm package and its image tag together, and in a unit holding an npm package and its Rust twin, a crate-only fix bumps `package.json` and `Cargo.toml`.

## What decides a bump

Three separate questions, three separate mechanisms:

| Question | Mechanism |
| --- | --- |
| *Whether* a unit bumps | the **digest of what it ships**, compared with the digest recorded when it was last published |
| *At what level* | the **edge graph**: declared fragments, then propagation |
| *Whether a changelog line is requested* | the unit's changed files |

The digest is what sees a change no path rule can. A Dockerfile edit, a crate
fix, a chart value, an inlined sibling's source and a lockfile bump that reaches a
linked binary each move a digest, whichever paths a pull request touched.

Edges are read from the files, never declared by hand. A dependent bumps at its
dependency's level: a package whose `package.json` says `workspace:*`, a crate
with a path dependency, a chart with a `file://` dependency on a sibling chart, a
Python project whose requirement is sourced from a sibling's directory, a module
importing a sibling by relative path, an image whose build context holds another
unit's version file. [Linking units without an adapter](./units-and-ecosystems.md#linking-units-without-an-adapter)
covers the cases no file states.

Units that must move together are a **group** (`release.groups`): every member
releases at the highest level any of them needs. A workspace that keeps a core
package and its client on one version lists them as one group, and a fix in either
gives both the same new version.

A payload that moved with nothing to attribute it to, such as a third-party
dependency or a toolchain bump, takes a **patch** and is reported as
*unattributed*. It is never silent, and it never asks anyone to write prose.

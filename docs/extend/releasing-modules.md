---
sidebar_label: Releasing Modules
slug: /extend/releasing-modules
description: "Version and publish the modules of a workspace with telo release: the workspace marker, change fragments, the ledger, and why a dependent's version moves when a sibling's bytes do."
---

# Releasing modules

`telo release` versions the **release units** of a workspace — Telo modules, and
beside them the npm packages, crates, Python projects, images and charts the
same repository ships. It exists because a Telo module's artifact *embeds its dependencies*:
esbuild inlines a sibling library's source into the controller bundle, and
publishing pins each relative import to a hash of that sibling's manifest. npm
has no such property — a dependent's tarball does not contain its dependency — so
where npm treats "bump the dependents" as a courtesy, here it is a correctness
requirement.

[Versioning and releases](../guides/versioning-and-releases.md) is the tour across
every ecosystem; this page is the reference.

The planner is [`@telorun/release`](../../release/nodejs/README.md),
an MIT package a plain Node project can use alone as `telo-release`; `telo release`
is the same command tree plus the `telo` ecosystem (modules) and the commands only
Telo has (`floor`, `stage`, `imports`, the `requires:` checks).

## The workspace

A workspace declares itself with a `telo-workspace.yaml` at its root. **Its
location is the anchor**: every unit key, ledger entry and fragment path is
relative to that directory.

```yaml
# telo-workspace.yaml
release:
  maxBump: minor
  ecosystems:
    telo: { registry: oci://ghcr.io/acme }
  units:
    - { path: modules/*, ecosystem: telo }
    - { path: apps/*, ecosystem: telo }
```

`release.units` lists what the workspace releases. That is not derivable — a
whole-tree scan would read every example, starter and cached `.telo/cache/manifests/**`
copy as a released module. A unit is a directory with **one version, one
changelog (`<unit>/CHANGELOG.md`) and one fragment target**, and its key is its
workspace-relative path (`modules/sql`), never a bare name — two directories in
different subtrees can share a name, and a path cannot. For a module, the version
is the `metadata.version` of the `telo.yaml` module doc in that directory.

**The file is optional, and so is every block in it.** `check`, `publish`,
`install`, `upgrade`, `migrate` and `module` behave identically without one, and
the kernel only ever reads its location. `telo run` reads the location too, plus
an `env:` block if one is declared — see [Workspaces](../guides/workspaces.md)
for every key the `release:` block carries, including per-ecosystem destinations.

### One unit, several ecosystems

A unit ships through **anchors**: an ecosystem plus a directory inside the unit.
`ecosystem: telo` is a module; `ecosystem: [telo, docker]` a module that also
ships the image its `Dockerfile` builds; `{ npm: nodejs, cargo: rust }` a Node
package and its Rust twin, which then carry **one version** and one changelog.
`{ npm: ., docker: ., helm: chart }` is one unit with an npm package, an image
and a chart, so a Dockerfile-only or chart-only change releases it with a single
changelog entry.
A Dockerfile beside a module makes it an image only when the entry lists
`docker`; nothing infers it. A module lists no anchors for its own npm and Cargo
packages — they are found from its controller locators' `local_path` and its
`sources:` `build.cargo` crates — so moving a controller needs no marker change.

## The three questions

| Question | Mechanism |
| --- | --- |
| *Whether* a unit bumps | the **payload digest** of each layer, exact, from the bytes |
| *At what level* | the **edge graph** — declared fragments, then propagation |
| *Whether a changelog line is requested* | the unit's changed files |

The digest is what sees a change no path rule can: an inlined sibling's edit, a
fix in a shared TypeScript library, a transitive bump the lockfile alone moved.
The graph is what says a `Fixed` on `modules/sql` makes `modules/sqlite` a
`Fixed` too. And the changed-files rule only asks for prose, so a false positive
costs one sentence rather than a spurious republish.

Edges come from three places, and are never declared by hand:

- **Inlined files**, read from the controller build's own **metafile** (a
  unit's `metafile:` for a bundled package). A declared-dependency graph cannot
  see `--external`, so `@telorun/sdk` (declared by 54 modules, inlined by none)
  would otherwise bump the whole standard library on every SDK change. An inline
  edge only explains drift the digest already saw.
- **Imports**: in-repo relative `imports:` for modules, `workspace:` ranges for
  npm, path dependencies for cargo and for Python, `file://` dependencies for Helm — and any version file of
  another unit that sits inside a unit's payload, such as an image whose build
  context holds a sibling package's `package.json`. A pinned remote ref is
  deliberately *not* an edge: pinning is the statement "I am not affected until I
  choose to be", and moving it is `telo upgrade`'s job.
- **Groups**: `release.groups` lists units that share one version; a group
  releases every member at the highest level any of them needs.

A payload that moved with nothing to attribute it to — a third-party dependency,
a toolchain bump — takes a **patch** and is reported as *unattributed*. It is
never silent, and it never asks anyone to write prose.

### Linking units without an adapter

No unit-entry key declares an edge: `dependsOn` is an unknown key. An edge is read
from files so that it can be true — a hand-written one that went stale would
release identical bytes, and nothing could check it. A version range a dependent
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
2. **A manifest declares the dependency.** The adapters read `workspace:` ranges
   (npm), path dependencies (cargo), `file://` chart dependencies (Helm), Python path dependencies (see below) and a
   module's relative imports.
3. **The two must ship together**, with nothing in the files to say so: put them
   in a group.

   ```yaml
   groups:
     core: [apps/api, apps/worker]
   ```

## The ledger

`.changes/ledger.yaml` records, per unit, its version and the digest of each
layer **as published**, nested by ecosystem and anchor, plus the registry base
those digests were taken against.

```yaml
units:
  modules/sql:
    version: 0.21.0
    registry: oci://ghcr.io/telorun
    layers:
      telo:
        .:
          manifest: sha256-4f1c…
          controller/js: sha256-9ab7…
  kernel:
    version: 0.136.0
    layers:
      npm: { nodejs: sha256-jVkE… }
      cargo: { rust: sha256-diFL… }
```

A unit declaring a `payload:` records it under the reserved key `payload`, and a
candidate keeps a `candidate: { version, layers }` record beside the final entry.
Every entry records its own base, because a workspace may publish its subtrees to
different ones.

That is what lets the PR gate and the publish gate compute **the same number**.
The gate reads the ledger, so it needs no merge base, no shallow-clone
workaround and no credentials — a fork's PR runs the identical computation the
release job runs.

**The ledger is a cache; the registry is the authority.** A committed digest can
disagree with what is published (a hand edit, an `apply` whose publish then
failed, a push made outside the pipeline), so `telo publish` still reads the
registry and `telo release verify` reconciles the two on demand, per layer
through each ecosystem's read-back. A layer with no read-back (`docker`, a
declared `payload`) keeps its digest and is reported unverifiable. A *missing*
entry is not drift — it means nothing is published, which is the right reading
for a new unit.

`verify` compares **the ledger against the registry**, not your working copy
against it. Those are different questions: the working copy differs from what is
published on any commit after a release, which is normal and is what `check`
plans a bump for.

One key is deliberately outside that reconciliation. A module's `manifest` digest
has no entry in the published `layers:` index — that index lives inside
`telo.yaml`, so it cannot carry that file's own digest — and the index is what
`verify` reads. It stays in the ledger regardless: it is the only thing that sees
a **manifest-only change** (a schema edit, a new kind, a dependency's version
moving into a pin), none of which touch a controller byte. So `verify` compares
and rewrites the layers the registry can answer for and preserves that one;
`apply` is what writes it.

The base is recorded because canonicalization writes the destination into every
relative import, so digests taken against another base are digests of different
bytes.

### Seeding it

An empty ledger is a valid state: every unit reads as never-published, so
nothing drifts and only declared fragments and their propagation appear in a
plan. That is correct but blind — the digest half of the system is switched off
until the ledger knows what is out there, and a unit that no fragment ever named
is never planned from its edits. Adopt a repository that already has published
things in two steps. First, against the registries:

```console
$ telo release verify --write --registry oci://ghcr.io/telorun
```

That records everything a registry can answer for (it is also the repair for a
ledger that has drifted out of step with what is published). A module's `manifest`
digest is filled in by the first `apply`, and until then `check` reads its absence
as drift and plans a patch — the safe direction, since a bump that was not needed
costs a version while a missed one ships to nobody. Then:

```console
$ telo release baseline
```

`baseline` records, at its current version, every unit that still has no ledger
entry — the ones with no registry read-back (an image, a declared payload, a
`pypi` unit with no `registry`) take the digest of the working copy, the same one
`apply` would record — and changes nothing else: no version, changelog, fragment
or tag. A unit that already has an entry is skipped, since an entry records a
publish and overwriting it would hide unreleased drift; naming one with
`--unit <key>` is an error pointing to `verify --write`. A version a registry says
is not published, and a unit at a candidate version, are reported and left without
an entry. `--unit` (repeatable) narrows it and `--dry-run` lists what it would
record. A second run records nothing and exits 0, and `verify --write` keeps what
`baseline` recorded for layers with no read-back.

## Writing a fragment

```yaml
# .changes/pending/fixed-parameters-are-bound-positionally.yaml
units:
  modules/sql: Fixed
body: Parameters are bound positionally on every dialect.
```

One file, several units, one body — so a cross-cutting change is one fragment
rather than one per unit repeating a sentence. The `kind:` drives both the
level and the changelog section:

| Kind | Level |
| --- | --- |
| `Added`, `Deprecated` | minor |
| `Fixed`, `Security` | patch |
| `Changed`, `Removed` | major |

A workspace sets the highest bump it allows with `release.maxBump`. A
pre-1.0 project sets `minor`, because it intends to stay pre-1.0 and ships a breaking
change as a minor (`Added`, with the break described in the body): a plan that
needs a major is refused (`MAX_BUMP_EXCEEDED`), naming the units and the cause.
A project at 2.x leaves `maxBump` unset.

Write one with:

```console
$ telo release add --unit modules/sql --kind Fixed \
    --body "Parameters are bound positionally on every dialect."
```

A polyglot component is addressed by its parent directory (`--unit kernel`, not
`kernel/nodejs`). Never write the file by hand — the command serializes the body
safely. A fragment file written before this form existed and naming `modules:`
is still read.

## The commands

```console
$ telo release status     # what would bump, and why
$ telo release check      # the same computation, with an exit code
$ telo release order      # one row per unit and anchor, in publish order
$ telo release apply      # write versions, changelogs and the ledger
$ telo release apply --candidate   # version each planned unit <final>-rc.<k>
$ telo release tag        # tag each unit apply moved, by its tag format
$ telo release verify     # reconcile the ledger against the registry
$ telo release baseline   # record units with no ledger entry, bumping nothing
$ telo release status -o markdown   # the plan as a document, for a PR or notes
$ telo release adopt changesets    # one-time import of a changesets setup
$ telo release stage      # fetch and verify the files `sources:` declares
$ telo release floor      # measure and write each module's requires.telo
```

`status` prints the plan with its attribution:

```
modules/sql             0.21.0 → 0.21.1  patch — declared
modules/kv-store-sql    0.7.0  → 0.7.1   patch — inlines modules/sql/nodejs/src/query.ts
modules/sql-repository  0.4.0  → 0.4.1   patch — imports modules/sql
modules/test            0.9.3  → 0.9.4   patch — payload changed, unattributed
```

`order -o json` emits `{ key, ecosystem?, path, version, destination?, group?, tag }`
per unit and anchor, a dependency before its dependents; `path` is the directory
to publish from. A publish script walks it and dispatches each row on its
`ecosystem`.

**`check` does not fail because a payload moved.** Under a toolchain bump every
unit's digest moves; demanding sixty hand-written fragments for that would be
a tax on nobody's behalf. It fails when no consistent plan can be formed:

- a fragment naming a unit that does not exist (`FRAGMENT_UNKNOWN_UNIT`),
- a bump above `maxBump` (`MAX_BUMP_EXCEEDED`),
- a unit whose version locations — the `package.json`, `Cargo.toml`,
  `pyproject.toml`, `Chart.yaml` or `telo.yaml` of each anchor — disagree
  (`UNIT_VERSION_MISMATCH`),
- a version that disagrees with its ledger entry,
- digests taken against a different registry base,
- a destination collision or an anchor with none (`DESTINATION_COLLISION`,
  `NO_DESTINATION_KNOWN`),
- a source built from a crate (`build: { cargo: <dir> }`) whose recorded
  `build.inputs` no longer match the crate's tracked files, the files of the path
  crates it reaches, the lock packages they reach and the cargo configuration that
  applies to the build — or that records none. Rebuild the files and run
  `telo release stage --pin`. See
  [Native Files](./native-files.md#prebuilds-of-your-own-crates).

It *warns* — `CHANGELOG_ENTRY_REQUESTED` — when any unit's own files changed and
no fragment names it; the unit still releases as an unattributed patch.

`check` also verifies every module's `requires.telo`: `REQUIRES_FLOOR_TOO_LOW` when the
floor is below what published telo releases need to read the module, and
`REQUIRES_FLOOR_TOO_HIGH` when it is above (a `>=unreleased` that a published
release now accepts, a number raised by hand, or a `>=unreleased` in a plan that
moves no telo version). Each names the measured value.

`floor` measures the lowest published telo that reads each module (or `--module <dir>`)
with the published CLI, siblings first (a dependent is never below what the siblings it imports by
relative path impose: their `requires.telo`, or a higher bound a `restrictions:` entry of theirs
states for their own version), and writes it into `requires.telo`: a version,
`>=unreleased` when no published telo reads the syntax yet, or no `requires:` when the oldest
telo that reads `requires:` accepts it. It writes nothing if the registry cannot be reached.
Nobody types `requires.telo` in a workspace; what measurement cannot see is a
[`restrictions:` entry](./declaring-runtime-requirements.md#restrictions). `apply`
rewrites every `>=unreleased` in the manifests, entries included, to the surface of
the telo release it plans, and an entry's `telo: "<unreleased"` (earlier versions stop
reading on this release) to `<` that surface; `telo publish` refuses either still present.
A `<unreleased` in a plan that moves no telo version fails `check` as
`RESTRICTION_CEILING_STRANDED`.

`apply` writes the new version into every anchor of each planned unit (a module's
`telo.yaml`, `nodejs/package.json` and `rust/Cargo.toml`; a chart's `version` and
`appVersion`; a Python project's `project.version`, see
[Python projects](#python-projects)), prepends an entry to the unit's `CHANGELOG.md`, re-records the
ledger with the digests of what will actually be published, and deletes the
fragments it consumed. Version rewriting is a byte-splice over the author's own
text, so a bump lands as a one-line diff rather than a re-serialized file.

A crate also has its entry moved in the `Cargo.lock` that records it — its own,
else the nearest one above it. A lockfile left behind still names the version the
crate had, so every `cargo --locked` invocation has to re-resolve, which means
reaching the network, which `--locked` forbids: the build fails on whichever
machine runs a locked cargo command before an unlocked one has silently repaired
the file.

**Candidates.** `apply --candidate[=<id>]` versions each planned unit
`<final>-<id>.<k>` (default id `rc`) and consumes no fragment, so a plain `apply`
later plans the final from the final entries plus every pending fragment and
removes the candidate records. `k` is per unit, shared within a group, and rises
only when a layer differs from the unit's `candidate:` record, so planning twice
from one ledger gives the same version and the next candidate republishes only
what moved. Candidacy is a flag the caller passes, never repo state.

`stage` fetches the prebuilt files a module's `sources:` block declares from
their pinned upstream archives and verifies each against its `sha256` and
executable bit; a file already on disk and matching its pin is not fetched.
`stage --pin` fetches every file entry and writes those pins into `telo.yaml`
first, as a byte splice, together with the build-input digest of each source
built from a crate, and writes nothing unless the edited manifest reads back with
exactly those pins. `--module <path>` narrows either to named modules. A kernel
running from a source checkout stages the one file it needs on first use, so
running a manifest needs no `stage`; publish, which reads every tuple, does. See
[Native Files](./native-files.md#where-the-files-come-from-sources).

**Markdown.** `-o markdown` on `status`, `check` and `apply` prints the plan as a
CommonMark document on stdout, so a pipeline can use it as a release PR body or as
release notes with no renderer of its own; it is written only when the command
succeeds, and any other command refuses the format. Units with changelog entries
come first, each under a level-2 heading with its key and `<from> → <to>`, the
level and reasons, the release group and its tag, and its entries under level-3
kind headings exactly as `CHANGELOG.md` shows them; the units with no entry follow
in one closing section. Nothing is cut unless you pass `--max-length <n>`, the
most Unicode code points the document may hold. The first of these stages that
fits is printed: the full document; the no-entry section as one paragraph; that
plus every entry cut to a computed length; every unit as one paragraph with no
entries; one sentence with the counts. A plan that fits in none exits 1, naming
the shortest length its document can take. `--max-length` without `-o markdown`
is a usage error.

## Tags

`telo release tag` tags the commit it runs at, for each unit the last `apply`
moved (candidates included), with the unit's **tag format** rendered at its new
version. Run it on the release commit and push the tags before anything
publishes. The format is text with the placeholders `{key}` (the unit's path),
`{name}` (its short label) and `{version}`; it must contain `{version}`.

```yaml
release:
  tagFormat: "{name}/{version}"
  units:
    - path: apps/web
    - { path: apps/api, tagFormat: "api-v{version}" }
```

- The default is `{key}@{version}` (`kernel@0.136.0`), and `v{version}` for the
  unit at the workspace root, since `.@1.0.0` is not a legal git ref.
- `release.tagFormat` sets the workspace's format, and a unit entry's own
  `tagFormat` wins over it.
- `name` on a unit entry is a label only `{name}` reads, defaulting to the last
  segment of the unit's key; the root unit has none, so a `{name}` format there
  needs one. Nothing addresses a unit by `name`.
- A format with no `{version}`, an unknown placeholder or a stray brace is refused
  when the marker is read (`WORKSPACE_TAG_INVALID`); `{name}` on a unit with no name, or a tag git refuses,
  when the units are resolved (`WORKSPACE_TAG_INVALID`); and two units whose formats could render the same
  tag (`{name}{version}` over units named `a` and `a1`) are refused before any tag
  exists (`WORKSPACE_TAG_COLLISION`).
- The ledger, never a tag, is what the planner reads, so changing a format replans
  nothing and only shapes future tags.
- Read a tag from the `tag` field of the `status`, `check`, `apply` or `order`
  JSON instead of formatting it yourself; a package's links name that tag
  (`blob/<tag>/…`).

## When units publish

`telo release` plans and versions; the pipeline that publishes is yours. Telo's own
releases run in this shape, and a workspace can follow it: units publish from a
release branch (`release/<major>.<minor>`), never from `main`:

- **A release opens one PR on its branch**, `chore(release): version` from `release-version/release/<x.y>`, whenever `telo release status` plans a unit. Candidates, the final and every patch run the same plan; in candidates the PR runs `apply --candidate`. A branch is in candidates while `v<x.y>.0` is absent and its open release PR's head carries no final versions — derived by Telo's scripts, never stored.
- **Candidates publish modules too**, at their `-rc.<k>` versions, so a candidate tag can be installed and run as its final will be; a candidate version never moves a module's OCI `latest`. Every `requires: telo:` floor names a published telo, and a module adopting grammar of the release holds `>=unreleased` until `apply` writes the number.
- **Merging the release PR** publishes npm, then the modules, then the charts and images, in one run. Each run that publishes module versions its commit moved is tagged `modules-<major>.<minor>-<n>` (`-rc.<n>` for a candidate) on the release's publication commit, and every final, patch, module or packages release is recorded on `main` by a generated pull request (`chore(release): record <tag> on main`), which copies the published versions, changelogs and ledger entries and deletes the fragments the release consumed, so the ledger on `main` holds every published version and the next cut never plans one twice. A candidate is never recorded.
- **A fragment a release branch already carries plans nothing on main.** `telo release status`, `check` and `apply` take `--carried-by <ref>`: a pending fragment of the same path and content at that ref's merge base with `HEAD`, or written on it since, is dropped from the plan. CI passes the live `release/*` branch when the tree checked is main's, so a fix picked onto the branch with its fragment does not plan a second release of it on main.
- **Prereleases are inert to consumers.** `telo upgrade` and the editor read a prerelease's `restrictions:` only with `--include-prerelease`, and the hub indexes final versions only.
- **Images** are built in the same Publish run from the `docker` rows of the units the release moved: `<destination>:<version>`, with `:latest` moving only forward and only for a final; a push to `main` publishes no image.
- **A module's docs link only to site pages or another module's hub page** (`https://hub.telo.run/module/oci/ghcr.io/telorun/<name>/`), never to a path in your source tree, so a module's bytes do not depend on which release publishes it.

## Restricting a published version

A published `telo.yaml` is fixed: consumer pins hash it and publish refuses different bytes at the
same version. So a ceiling found after publishing (a telo release or a Node major that breaks the
module) is stated by publishing a later version whose `restrictions:` entries cover the broken ones:

```yaml
version: 1.2.1
restrictions:
  - versions: ">=1.2.0"
    requires: { telo: "<0.122.0" }
    reason: Lookup never returns on telo 0.122.0 and later; a fix ships in 1.3.0.
```

- A restriction only changes selection. A pin on the covered version keeps loading, because the
  gate reads that version's own bytes; `telo upgrade` and the editor skip it and name the reason.
- The fixed later version is selected as usual: a release whose own range accepts the runtime and
  which no newer entry covers.
- A range with no upper bound runs through the declaring version: `">=1.2.0"` written at 1.2.0
  covers 1.2.0 and 1.2.1 once `telo release apply` moves the document to 1.2.1, and no further.
- An entry a later version omits still holds. Lifting is restating the key from a later version
  with an entry covering the same versions (`">=1.2.0 <=1.2.1"` with `telo: ">=0.121.0"`); a key
  not restated keeps its older statement.

See [Declaring runtime requirements](./declaring-runtime-requirements.md#restrictions).

## Consumers in the same repository

An example, a starter, an application or a blueprint that lives beside the
modules it uses imports each of them in one of two forms: by relative path, which
loads the working copy, or by the published reference with its integrity pin,
which loads what the registry serves. `telo release imports <manifests..>
--as=published|relative` writes every import of a workspace module in the
manifests you name in one form or the other:

- `--as=relative` writes the path from the manifest's directory to the module's
  directory (`../../modules/sql`, no `telo.yaml`) for every import whose
  repository is a workspace module's publish destination, whatever version it
  names.
- `--as=published` writes `<destination>@<version>#<pin>` for the module's
  version in the tree, the pin read from the registry. It asks the release plan
  first: a module the plan bumps has a published artifact that is not the working
  copy, so its import is written relative and the plan's reason is printed
  (`kept relative — modules/sql has an unreleased change (0.27.0 → 0.27.1: declared)`);
  so is a version the registry does not have yet. Either makes the command exit 1,
  with every other import still written.

A dependent held back by a sibling says so: `imports modules/sql` in the reason
names the module that has to ship first. An import of the module a manifest sits
inside — the module's own test or fixture, a blueprint's `example/` — is always
written relative. Imports of modules outside the workspace, image modules and a
library nested below the importer are left alone, and so are the manifests the
named ones reach: a released module's own relative imports are what its release
is planned along. `--check` writes nothing and exits 1 listing every import not in
the requested form; `--dry-run` shows the rewrites. The edit splices only each
`source:` value, so the two directions give each other's bytes back.

A workspace can keep every branch on the relative form and have its checks refuse
a pinned import of one of its modules. The published form then exists only in a
release's tags: after its modules publish, the release run commits
`--as=published` over the consumer roots on a commit no branch holds and tags it.

`telo upgrade --pin-local` is a deprecated alias of `--as=published`, kept for
one release.

## Reading your own version

A manifest can read the module doc's metadata instead of restating it:

```yaml
serverInfo:
  name: telo-hub
  version: !cel "module.version"
```

`module.<field>` is typed per field and closed, so `module.verison` is a
diagnostic rather than an empty string at runtime. An imported library reads its
**own** metadata, not its importer's. The loader's derived stamps (`source`,
`sourceLine`, and the analyzer's indices) are not exposed.

The field must be a CEL slot (`x-telo-eval`) like any other expression.

## What publishing assumes

Two of the release system's invariants are enforced at publish:

- **Every remote import carries an author-written pin.** `telo install` and
  `telo upgrade` write it. Publishing an unpinned remote import is refused
  rather than resolved over the network — that is what makes the published bytes
  a pure function of the commit, and it retires a best-effort branch that
  shipped a silently unpinned artifact whenever a fetch failed. Existing pins
  are *verified* against the registry, and a mismatch is fatal.
- **The controller is built from source, by the kernel.** The `path=` file in a
  working copy is a gitignored build artifact; reading it would digest and ship
  bytes other than the source the manifest names. On this path a host without
  esbuild is a hard failure, not a fallthrough.
- **The built code carries no comment and is ASCII.** Every comment is cut, its
  line ends kept so a stack trace names the same lines, and every other character
  is written as an escape. The text of a tagged template is left as written, since
  its tag reads it raw. License notices — `/*! */`, `@license` and `@preserve`
  comments of your code and of every package it inlines — ship as
  `<path>.LEGAL.txt` beside the bundle, when there are any. The name is reserved: a
  module that puts its own file there is refused.
- **A workspace module's imports name where their targets publish.** A relative
  import of another workspace module is written as that module's assigned
  destination — `oci://ghcr.io/telorun/sql@<version>#<pin>` from
  `blueprints/agent-app`'s `../../modules/sql`, though the blueprint publishes
  under `oci://ghcr.io/telorun/blueprints` and one level deeper — using the
  registry cascade `telo release` uses. So modules at any depth and under any
  base import each other relatively. `telo publish` refuses a destination
  other than the one the workspace assigns the module (`destination_mismatch`),
  and before a real push refuses a sibling that is not published
  (`sibling_not_published`) or that the registry serves with other bytes than
  the pin derived from the working copy (`import_pin_mismatch` — the sibling
  needs a new version). A manifest outside any release workspace keeps deriving
  a sibling's ref from its own destination and the import's path.

## Libraries inside a module's directory

A library whose manifest lies inside the directory of the module being published
(`./chat` holding a `telo.yaml`, or `./ordering.yaml` beside it) ships **inside that
module's artifact**, not as an artifact of its own. "Inside" is decided at publish
from paths on disk, against the module named on the `telo publish` command line —
so a nested library importing another library elsewhere under the same directory
embeds it too — and no new manifest key marks it.

- The published import stays relative and pinned: `source: ./chat#sha256-<hash>`,
  the hash of the nested library's own published `telo.yaml`. Its manifest rides in
  the module's manifest layer at its path (`chat/telo.yaml`, `ordering.yaml`).
- The nested library keeps its own `layers:` index: its controllers, library entry
  points, assets and `LICENSE` are layers of its own, pushed into the module's
  repository and listed in the module's OCI manifest.
- A nested directory belongs to its library: the module's `files:` / `assets:`
  patterns do not select files under it.
- A nested library needs no `metadata.version`.
- An import leaving the module's directory names a separate artifact: the
  target's assigned destination inside a release workspace, the module's own
  destination with the import's path applied outside one.

Three refusals follow. `telo publish` refuses (`import_nested`) a module importing a
library that lies inside *another* module's directory — it has no artifact of its
own; move the library out of that directory to share it. `telo release` refuses
the same import at plan time, and any relative import leaving the module for a
manifest the workspace does not release (`IMPORT_TARGET_NOT_RELEASED`). And it
refuses a workspace module whose directory lies inside another workspace module
that imports it, naming the workspace entry to drop. Changes to a nested library
move the enclosing module's digest and version.

## Staged files

A file a `sources:` entry stages is digested from its **pin**, not from disk, by
every command that computes a payload digest — `status`, `check`, `apply`,
`order`. A layer's `integrity` is one line per entry, and a pinned file
contributes exactly the line its bytes would, so a tree where nothing is staged —
a fork's PR checkout, a fresh clone — computes the same `integrity` publish
derives from the staged bytes and the registry serves.

A layer's `blob` addresses framed bytes and cannot be computed from a pin, so a
layer holding a staged file takes a stand-in: `sha256:` plus the hex form of its
integrity digest, deterministic on every tree. Only the `manifest` ledger digest —
the one entry `verify` never reconciles — sees it.

`telo publish` does not fetch. It reads every staged file off disk, verifies it
against its pin, and frames the real bytes, so every `blob` and every sibling pin
it ships names bytes the registry holds. The module publish job runs
`telo release stage` over the modules it pushes and every in-repo module they
import — a dependent's pin is derived from its sibling's published bytes —
before pushing anything. Publish refuses:

- a staged file that is missing or whose bytes or executable bit do not match its
  pin (run `telo release stage`), or that carries no pin (run `--pin`);
- a `native:` path, or a platform-qualified controller candidate's `path=`, that
  no source stages and git does not track — a binary nobody committed and nothing
  fetches is one the next checkout cannot reproduce;
- a `sources:` block that does not read, including a source naming no notices,
  and a source entry nothing in the manifest names.

The published `telo.yaml` carries no `sources:` block. It is removed, as
`include:` is, before any dependent derives its pin from the text, so editing only
a source's `url` — a moved mirror, the same bytes — moves no digest and bumps
nothing. Each source's notice files ship in the `common` layer, and a staged
file an `assets:` pattern selects in the `assets` layer, with no `files:` entry.

A `LICENSE` file at the module root ships in the `common` layer the same way, so
the artifact carries the text `metadata.license` names. Keep it beside
`telo.yaml`: a license file in a parent directory is outside the module and is
not published. `telo package` carries it into a packaged application too.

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
  unpublished. With none the layer cannot be verified and keeps its recorded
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

## npm packages, crates, images and charts

Packages beside the modules are units of the same workspace, versioned by the same
commands: `{ path: packages/glob, ecosystem: npm }`, or `{ npm: nodejs, cargo: rust }`
for a Node package with a Rust twin; a component with only a Dockerfile is a unit
declaring `version:` and `payload:` (or a `docker` anchor). An `npm` anchor's layer is what the package
manager packs, a `cargo` anchor's what `cargo package --list` selects, a `docker`
anchor's the build context minus its ignore file plus the Dockerfile, a `helm`
anchor's what `helm package` includes. A crate that builds a binary or a linked
library (a `bin`, `cdylib`, `staticlib` or `dylib` target) also holds, in place of
the `Cargo.lock` cargo generates, the name, version and source of every external
package it links — normal and build dependencies, across every feature and
platform — so a lockfile-only bump of one releases the crate, while a bump of a
dev dependency moves nothing and a library-only crate's layer never moves with
its dependencies. Reading that
needs every platform's crates on disk: run `cargo fetch --locked` first. Their
publish rows come from `telo release order`. See [`@telorun/release`](../../release/nodejs/README.md)
for a project with no modules and [Workspaces](../guides/workspaces.md) for every
key.

Every package under `modules/*/nodejs/` belongs to its module: the module unit's
`telo` anchor finds it from the controller locators, and its version is the
module's, written by `telo release apply`. Most of those packages are private: the
controller is bundled into the module artifact, so nothing is fetched at load and
there is no tarball to push. A module delivered from npm instead — a third-party
one — names `pkg:npm/<name>@<version>` in
`controllers:`, and that tarball has to exist for any consumer outside this
checkout.

**`telo publish` pushes it**, before the manifest that names it, and skips it
when npm already has that exact version. It is the same step `--skip-controllers`
turns off. The pin, the package and the module all carry one version: `telo
release apply` rewrites the module's own `pkg:npm` pin along with
`metadata.version`, and publish refuses when the three disagree rather than
shipping a manifest that names a tarball nobody has.

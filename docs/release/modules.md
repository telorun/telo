---
sidebar_label: Releasing Modules
slug: /extend/releasing-modules
description: "Version and publish Telo modules with telo release: why a dependent's version moves when a sibling's bytes do, what publishing checks, and how consumers import what is released."
---

# Releasing modules

`telo release` versions Telo modules as [release units](./units-and-ecosystems.md),
beside the npm packages, crates, Python projects, images and charts a project
ships. Modules need it more than most: a module's artifact *embeds its
dependencies*. esbuild inlines a sibling library's source into the controller
bundle, and publishing pins each relative import to a hash of that sibling's
manifest. npm has no such property (a dependent's tarball does not contain its
dependency), so where npm treats "bump the dependents" as a courtesy, here it is
a correctness requirement.

```console
$ telo release status
modules/sql             0.21.0 → 0.21.1  patch — declared
modules/kv-store-sql    0.7.0 → 0.7.1    patch — inlines modules/sql/nodejs/src/query.ts
modules/sql-repository  0.4.0 → 0.4.1    patch — imports modules/sql
modules/test            0.9.3 → 0.9.4    patch — payload changed, unattributed
```

The planner is [`@telorun/release`](../../release/nodejs/README.md); `telo release`
is its command tree plus the `telo` ecosystem (modules) and the commands only Telo
has.

## The workspace

A workspace declares itself with a
[`telo-workspace.yaml`](./workspace-file.md) at its root.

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

For a module, the version is the `metadata.version` of the `telo.yaml` module doc
in the unit's directory.

**The file is optional.** `telo check`, `publish`, `install`, `upgrade`,
`migrate` and `module` behave identically without one, and the kernel only ever
reads its location. `telo run` reads the location too, plus an `env:` block if one
is declared.

A Dockerfile beside a module makes it an image only when the entry lists `docker`;
nothing infers it. A module lists no anchors for its own npm and Cargo packages:
they are found from its controller locators' `local_path` and its `sources:`
`build.cargo` crates, so moving a controller needs no marker change.

Two more keys of the `telo` ecosystem say which hubs a module is registered
with, `hubs`, and whether publishing does it, `registerOnPublish`; see
[Which hubs a module goes to](./workspace-file.md#which-hubs-a-module-goes-to).
Neither changes what a module ships, so neither moves a version. A pipeline that
publishes many modules leaves `registerOnPublish` off and runs
`telo module register --workspace` once at the end, so a hub that is down costs it
one wait rather than one per module. A private fork that keeps a public `hubs`
with `registerOnPublish: true` announces its refs there: change `hubs` together
with `registry`.

## What moves a module

The [three questions](./reading-a-plan.md#what-decides-a-bump) apply to modules as
to any unit. Edges come from:

- **Inlined files**, read from the controller build's own **metafile**. A
  declared-dependency graph cannot see `--external`, so `@telorun/sdk`, which
  modules declare and none inlines, would otherwise bump every module on each SDK
  change. An inline edge only explains drift the digest already saw.
- **Imports**: a relative `imports:` entry naming another module of the
  workspace. A pinned remote ref is deliberately *not* an edge: pinning is the
  statement "I am not affected until I choose to be", and moving it is
  `telo upgrade`'s job.

### A module's manifest digest

A module's `manifest` digest has no entry in the published `layers:` index: that
index lives inside `telo.yaml`, so it cannot carry that file's own digest, and the
index is what `verify` reads. It stays in the [ledger](./ledger.md) regardless: it
is the only thing that sees a **manifest-only change** (a schema edit, a new kind,
a dependency's version moving into a pin), none of which touch a controller byte.
So `verify` compares and rewrites the layers the registry can answer for and
preserves that one; `apply` is what writes it. When a project adopts the ledger,
a `manifest` digest is filled in by the first `apply`, and until then `check` reads
its absence as drift and plans a patch: the safe direction, since a bump that was
not needed costs a version while a missed one ships to nobody.

The registry base is recorded because publishing writes the destination into every
relative import, so digests taken against another base are digests of different
bytes.

## Commands for modules

```console
$ telo release stage      # fetch and verify the files `sources:` declares
$ telo release floor      # measure and write each module's requires.telo
$ telo release imports <manifests..> --as=published|relative
```

`floor` measures the lowest published telo that reads each module (or `--module <dir>`)
with the published CLI, siblings first (a dependent is never below what the siblings it imports by
relative path impose: their `requires.telo`, or a higher bound a `restrictions:` entry of theirs
states for their own version), and writes it into `requires.telo`: a version,
`>=unreleased` when no published telo reads the syntax yet, or no `requires:` when the oldest
telo that reads `requires:` accepts it. It writes nothing if the registry cannot be reached.
Nobody types `requires.telo` in a workspace; what measurement cannot see is a
[`restrictions:` entry](./runtime-requirements.md#restrictions). `apply`
rewrites every `>=unreleased` in the manifests, entries included, to the surface of
the telo release it plans, and an entry's `telo: "<unreleased"` (earlier versions stop
reading on this release) to `<` that surface; `telo publish` refuses either still present.
A `<unreleased` in a plan that moves no telo version fails `check` as
`RESTRICTION_CEILING_STRANDED`.

`stage` fetches the prebuilt files a module's `sources:` block declares from
their pinned upstream archives and verifies each against its `sha256` and
executable bit; a file already on disk and matching its pin is not fetched.
`stage --pin` fetches every file entry and writes those pins into `telo.yaml`
first, as a byte splice, together with the build-input digest of each source
built from a crate, and writes nothing unless the edited manifest reads back with
exactly those pins. `--module <path>` narrows either to named modules. A kernel
running from a source checkout stages the one file it needs on first use, so
running a manifest needs no `stage`; publish, which reads every tuple, does. See
[Native Files](../extend/native-files.md#where-the-files-come-from-sources).

`imports` is covered under [consumers](#consumers-in-the-same-repository).

## What check adds for modules

Beside [what every `check` refuses](./commands.md#check):

- a source built from a crate (`build: { cargo: <dir> }`) whose recorded
  `build.inputs` no longer match the crate's tracked files, the files of the path
  crates it reaches, the lock packages they reach and the cargo configuration that
  applies to the build, or that records none. Rebuild the files and run
  `telo release stage --pin`. See
  [Native Files](../extend/native-files.md#prebuilds-of-your-own-crates).
- every module's `requires.telo`: `REQUIRES_FLOOR_TOO_LOW` when the floor is below
  what published telo releases need to read the module, and
  `REQUIRES_FLOOR_TOO_HIGH` when it is above (a `>=unreleased` that a published
  release no newer than the telo running the check accepts, a number raised by
  hand, or a `>=unreleased` in a plan that moves no telo version). Each names the measured value.

## A module's own npm package

A Node package under a module's `nodejs/` belongs to its module: the module unit's
`telo` anchor finds it from the controller locators, and its version is the
module's, written by `telo release apply`. A private one is bundled into the
module artifact, so nothing is fetched at load and there is no tarball to push. A
module delivered from npm instead names `pkg:npm/<name>@<version>` in
`controllers:`, and that tarball has to exist for any consumer outside the
working copy.

**`telo publish` pushes it**, before the manifest that names it, and skips it
when npm already has that exact version. It is the same step `--skip-controllers`
turns off. The pin, the package and the module all carry one version: `telo
release apply` rewrites the module's own `pkg:npm` pin along with
`metadata.version`, and publish refuses when the three disagree rather than
shipping a manifest that names a tarball nobody has.

## Publishing

Modules publish with [`telo publish`](../../cli/README.md#telo-publish-paths), one
[`order`](./commands.md#order) row at a time. A release candidate publishes at its
`-rc.<k>` version and never moves a module's OCI `latest`; the hub indexes final
versions only. Every `requires: telo:` floor names a published telo, and a module
adopting syntax of an unreleased telo holds `>=unreleased` until `apply` writes the
number. A published module's docs link to another module by its hub page
(`https://hub.telo.run/module/oci/<host>/<path>/`), never to a path in a source
tree, so a module's bytes do not depend on which release publishes it.

A published `telo.yaml` is fixed. A problem found afterwards is stated by
[restricting the published version](./runtime-requirements.md#restricting-a-published-version)
from a later one.

## Consumers in the same repository

An example, an application or any other manifest that lives beside the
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
inside — the module's own test or fixture, a library's `example/` — is always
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

Four of the release system's invariants are enforced at publish:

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
  destination — `oci://ghcr.io/acme/sql@<version>#<pin>` from
  `apps/agent`'s `../../modules/sql`, though the application publishes
  under `oci://ghcr.io/acme/apps` and one level deeper — using the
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
it ships names bytes the registry holds. So a publish pipeline runs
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

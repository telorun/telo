---
status: draft
priority: medium
depends-on: []
packages: [apps/agent, apps/authoring-agent, apps/control-plane, apps/router, apps/studio, apps/studio-server, packages/agent-protocol, packages/process-containment, packages/sessions, packages/release-signature, benchmarks, docs, pages, scripts, release, .github]
refinement: not-ready
---

# Move the Sustainable Use packages to a `platform` repository

## Problem

Everything the hosted platform is made of lives in the same repository as the MIT runtime, and the two have different needs.

- **A Telo release takes about three days** of fixes and waiting on CI. Recent releases failed on the platform's side, not the runtime's: the control plane, the router and agent build, the Pages artifact, and image advisories in the platform's images. A release about the runtime is held by jobs about the platform.
- **A feature takes very long to merge**, because every pull request waits on the whole of CI, including Studio, the authoring agent's end-to-end run, the platform's Rust crates and the image scans.
- **The platform's dependencies weigh on everyone.** Most of the installed `node_modules` and a large part of the Rust build output are Studio's and the platform's. Their advisories and Renovate updates share a lockfile and a scanner configuration with the core.
- **The licence boundary is a list inside one repository.** The root `LICENSE` names which directory is under which licence and `pnpm run check:licenses` enforces it. Deployment files, release workflows and their secrets sit in the repository that takes outside pull requests.

The platform already depends on the MIT side and never the reverse (no MIT package depends on a Sustainable Use one), so no dependency has to be inverted. It does read the MIT side as source — unpublished crates, conformance vectors, fixtures, Studio's source aliases — so it needs `telo`'s tree, not only its packages. The CLI's contract with the control plane is already held without the real servers: its tests run against local stub servers, and `deploy-protocol` and `runner-protocol` carry shared vectors that each side is held to in Node and Rust.

## Constraints

None.

## Surface

**Added**

- Repository `telorun/platform`, holding the Sustainable Use half.
- `telo/` in `platform`: a git submodule of `telorun/telo`; its commit is the telo pin.
- `platform`'s root files: `LICENSE`, `CLAUDE.md`, `RELEASING.md`, `package.json`, `pnpm-workspace.yaml`, `Cargo.toml` and lockfiles, `telo-workspace.yaml`, CI workflows, scanner and Renovate configuration.
- `telo-main.yml` in `platform`: a nightly, non-required run against `telo`'s `main`.
- `docs/self-hosting.md`, `docs/studio.md`, `docs/kubernetes.md`, `docs/machines.md` and `docs/environment-variables.md` in `platform`: the platform programs' documentation, moved from `telo`.
- `docs/authoring-primer.md` in `telo`: the half of the authoring agent's primer that describes Telo.

**Changed**

- `release-keys.dsse.json`: a second open release key, for `platform`'s releases.
- `apps/authoring-agent/chat/primer.md`: only the agent's own half.
- GitHub releases of `apps/control-plane`, `apps/studio-server` and `apps/studio`: published in `telorun/platform` as `<unit>@<version>`, so download URLs move. The `telo.sh` addresses stay.
- Studio's desktop installers and `studio-web.tar.gz`: on the `apps/studio@<version>` release, no longer on `studio-v<version>` and `v<x.y.z>`.
- The control plane and studio server bundles: they carry the pinned telo release, not the newest final one.
- `telo`'s root `LICENSE` and `pnpm run check:licenses`: MIT directories only.
- `telo`'s root `Cargo.toml`, `pnpm-workspace.yaml`, `telo-workspace.yaml`, `renovate.json`, scanner configuration, `docker-compose.yml`, `Caddyfile` and `RELEASING.md`: nothing about the moved directories.
- `telo`'s `CLAUDE.md`: the Monorepo Structure, Licensing and Package guides entries, and the primer rule.
- `docs/reference/environment-variables.md`: the control plane's and the agent's sections are gone, linked in `platform`.
- `telo`'s documentation: the sidebar entries for the moved pages link to `platform`; `docs/guides/licensing.md`, `docs/extend/releasing-modules.md` and `docs/coding-agents.md`.

**Removed**

- From `telo`: `apps/agent`, `apps/authoring-agent`, `apps/control-plane`, `apps/router`, `apps/studio`, `apps/studio-server`, `packages/agent-protocol`, `packages/process-containment`, `packages/sessions`.
- From `telo`: `studio-release.yml`, `studio-pages.yml`, `studio-server-release.yml`, `control-plane-release.yml`, `authoring-agent-test.yml`, `authoring-agent-e2e.yml`, `docker-compose.deploy.yml`, `docs/deploy/self-hosting.md`, `docs/build/studio.md`, `docs/deploy/kubernetes.md`, `docs/deploy/machines.md`.
- Release candidates of the control plane, Studio and the studio server.

## Vocabulary

None.

## Impact

**Performance:** None.

**Complexity:** A second, smaller release pipeline (copies of the publishing parts `platform` runs), a submodule pin moved by hand, a nightly run against `telo`'s `main`, a second release key and a primer in two halves; a change spanning both repositories is two pull requests ordered by a telo release. In exchange `telo` loses nine directories, their workflows and their dependencies.

## Solution

The order is **move first, delete last**. Until the cutover `telo` only gains things, so the work can stop at any point without harm to either repository.

### Decisions

- **`platform` reads `telo` as source, one way everywhere.** `telo` is the submodule `telo/`, installed as itself with its own lockfile, `catalog` and overrides; `platform`'s `pnpm install` installs and builds it. `platform`'s workspaces never list anything under `telo/` as a member: packages are reached by `link:` and crates by path. Development, CI, releases and Docker builds (one context, `platform`'s root) read the same tree. Rejected: installing telo from the registry — the crates are unpublished and the vectors, fixtures and sources are in no package; two modes — one manifest and lockfile cannot express both; a sibling checkout with a pin file — the file and the checkout drift, and a Docker build cannot see a sibling.
- **The pin is a telo release commit**, the one a final version's unit tag names: `cli@<version>`, or another unit's tag for a release of packages or modules only, never a candidate's. It is never a `v*`, `packages-*` or `modules-*` tag: those name the publication commit, whose samples import published refs, and Studio's tests read the samples as source. The pin is moved by hand, in one pull request that also upgrades the authoring agent's imports. A platform change needing unreleased `telo` behaviour waits for a telo release. Release images build from the published `telorun/node` image of the pinned version.
- **The authoring agent imports modules by published registry refs**, rewritten once at the split. `platform` releases no module of `telo`'s, so a relative import into `telo/` could not be published.
- **A nightly run finds runtime breaks before telo releases them.** `telo-main.yml` moves `telo/` to `telo`'s `main` for that run only, re-resolves both lockfiles and runs the platform's end-to-end suite. A failure opens one issue naming the `telo` commits since the pin; a passing run closes it. It covers the CLI, kernel, packages and crates, not modules: the authoring agent imports published ones, so a module break is found by the agent's tests in the pin-bump pull request, and the agent keeps the working versions until it is fixed.
- **`platform` releases from `main`, with `telo release`.** Pending fragments open a release pull request (`publish.yml`, head `release-version/main`); merging it tags each moved unit `<unit>@<version>`, publishes it and creates that tag's GitHub release. Its units are Studio, the control plane with the agent (the group they already share), the studio server, the authoring agent and `agent-protocol`; the router keeps its fixed version and ships with the agent. Every release is final: no release branches, candidates, publication commit or cherry-picks. Only the merge of the release pull request releases; any other push only opens or updates it, because an import carries versions that `platform` never published. The release pull request's checks build, scan and run the chart end to end without pushing anything. A failed publish is healed by re-running its run, which skips what is already published; one that needs a code change is never published, and the next release takes the next version. Rejected: release branches — `platform` has no version line to name or patch them by.
- **`platform` owns its release pipeline.** It copies only the publishing parts of `telo`'s scripts and workflows that this model needs, rooted at itself; `telo`'s copies lose everything about the control plane and Studio. Only `telo release` and `@telorun/release-signature`, used from `telo/`, are shared. Rejected: running `telo`'s scripts from the submodule — they read and write `telo`'s own tree; reusable workflows — their ref is a second pin; turning the scripts into `telo release` subcommands — publishes glue that differs per repository.
- **A second open release key signs `platform`'s releases.** The offline root adds it to `release-keys.dsse.json`, which stays in `telo` and is read from `telo/`. The private half is `TELO_RELEASE_SIGNING_KEY` in `platform`'s own `release-signing` environment, which admits `main` alone. `platform` keeps no record of what it signed: rotating its key gathers the releases whose signature verifies under the old one, and after a compromise only those GitHub dates before it.
- **The primer is split by owner.** `docs/authoring-primer.md` (MIT) describes Telo and keeps the rule that an architecture change updates it in the same change. `apps/authoring-agent/chat/primer.md` describes the agent's own tools and messages. The agent's system prompt is the first, staged from `telo/` at install and never committed, followed by the second; its prompt id is the hash of both. The authoring benchmark reads the Telo half. Hub guides stay in `telo`.
- **A page lives with the program it documents.** Self-hosting, Studio, the Kubernetes and machines pages and the control plane's and agent's environment variables move to `platform`'s `docs/`, read where GitHub renders them on `main`; there is no platform site, and `telo`'s sidebar links to them. What documents the CLI or the kernel stays in `telo`, including the deploy overview and deploying from CI. Rejected: keeping these pages in `telo` — a platform change would stay undocumented until the next telo release.
- **The protocols stay in `telo`.** `deploy-protocol`, `runner-protocol`, `share-tunnel` and the other MIT packages remain; the platform's servers are held to their vectors from `platform`'s CI.
- **Shared root settings are copied, not referenced**: pinned versions, the TypeScript base configuration, `cargo-deny`, OSV and Renovate configuration. The two repositories release independently.
- **No history is imported.** The nine directories are copied as they are at one `telo` commit, which the import names; blame and log for older code are read in `telo`. Rejected: importing the filtered history — it keeps blame working, and is not needed to run the platform.
- **The early import is disposable.** The same import step — directories, moved pages and sections, unit versions, ledger entries, changelogs, pending fragments naming platform units, and every repointing edit — runs again at cutover. Only the scripts, workflows, compose stack and `Caddyfile` that `platform` adapted are ported by hand.
- **Release lines cut before the split stop releasing platform units.** The cutover commit is cherry-picked onto every live `release/<x.y>`; a platform fix ships from `platform` as that unit's next release.

### Working in `platform`

A first checkout:

```console
$ git clone --recurse-submodules https://github.com/telorun/platform
$ cd platform
$ pnpm install
$ cargo build
$ pnpm --filter @telorun/studio dev
```

Moving the pin:

```console
$ git -C telo fetch --tags
$ git -C telo checkout cli@0.148.0
$ pnpm install
$ cargo build
$ pnpm run upgrade:imports apps/authoring-agent
$ git add telo apps/authoring-agent pnpm-lock.yaml Cargo.lock
$ git commit -m "chore: pin telo 0.148.0"
```

`.gitmodules`:

```ini
[submodule "telo"]
	path = telo
	url = https://github.com/telorun/telo.git
```

`package.json`, which installs and builds `telo/` first; `upgrade:imports` is `platform`'s copy of `telo`'s script:

```json
{
  "name": "@telorun/platform",
  "private": true,
  "packageManager": "pnpm@10.28.2",
  "scripts": {
    "preinstall": "pnpm --dir telo install --frozen-lockfile && pnpm --dir telo --filter \"@telorun/cli...\" --filter \"./packages/**\" run build",
    "upgrade:imports": "node scripts/upgrade-imports.mjs"
  }
}
```

`telo-workspace.yaml`:

```yaml
release:
  maxBump: minor
  ecosystems:
    telo: { registry: oci://ghcr.io/telorun }
    docker: { registry: docker.io/telorun }
    helm: { registry: oci://ghcr.io/telorun/charts }
  units:
    - { path: apps/authoring-agent, ecosystem: [telo, docker] }
    - { path: packages/agent-protocol, ecosystem: cargo }
    - path: apps/studio
      ecosystem: { npm: ., docker: { ".": { context: ., registry: ghcr.io/telorun, name: studio-web } }, helm: chart }
      version: package.json
    - path: apps/control-plane
      ecosystem: { cargo: ., docker: { ".": { context: . } }, helm: chart }
      version: Cargo.toml
      payload: { command: git ls-files --cached --others --exclude-standard -- install ../agent/chart }
    - path: apps/agent
      ecosystem: { cargo: ., docker: { ".": { context: ., name: telo-agent } }, helm: chart }
      version: Cargo.toml
      payload: { command: git ls-files --cached --others --exclude-standard -- install upstream-licenses ../router/Cargo.toml ../router/src ../router/scripts ../../packages/sessions/Cargo.toml ../../packages/sessions/src ../../packages/process-containment/Cargo.toml ../../packages/process-containment/src }
    - path: apps/studio-server
      ecosystem: { cargo: . }
      version: Cargo.toml
      payload: { command: git ls-files --cached --others --exclude-standard -- . ../studio/package.json ../control-plane/Cargo.toml ../control-plane/build.rs ../control-plane/src ../agent/Cargo.toml ../agent/build.rs ../agent/src ../agent/upstream-licenses/deploy-proxy.txt ../router/Cargo.toml ../router/src ../router/scripts ../../packages/sessions/Cargo.toml ../../packages/sessions/src ../../packages/process-containment/Cargo.toml ../../packages/process-containment/src }
  groups:
    control-plane: [apps/control-plane, apps/agent]
```

`pnpm-workspace.yaml`:

```yaml
packages:
  - apps/studio

overrides:
  esbuild: ^0.25.12
  dompurify: ^3.5.0
  "@types/node@>=26": ^24.12.0
  "yaml@^2.8.3": 2.8.3
  lucide-react: 1.8.0
  radix-ui: 1.4.3

onlyBuiltDependencies: [esbuild]
minimumReleaseAge: 4320
minimumReleaseAgeExclude: ["@telorun/*"]
```

`Cargo.toml`:

```toml
[workspace]
resolver = "2"
members = [
    "apps/agent",
    "apps/control-plane",
    "apps/router",
    "apps/studio-server",
    "packages/agent-protocol",
    "packages/process-containment",
    "packages/sessions",
]
exclude = ["telo"]

[profile.release-program]
inherits = "release"
lto = "fat"
codegen-units = 1
strip = "symbols"
panic = "unwind"
```

A dependency on the MIT side, before and after — in Studio's `package.json`:

```json
{ "dependencies": { "@telorun/analyzer": "workspace:*" } }
```

```json
{ "dependencies": { "@telorun/analyzer": "link:../../telo/analyzer/nodejs" } }
```

and in the agent's `Cargo.toml`:

```toml
[dependencies]
telorun-deploy-protocol = { path = "../../packages/deploy-protocol/rust" }
```

```toml
[dependencies]
telorun-deploy-protocol = { path = "../../telo/packages/deploy-protocol/rust" }
```

What an operator types to install does not change; a versioned download does, before and after:

```console
$ curl -fsSL https://telo.sh/control-plane.sh | sudo sh -s -- apps.example.com
$ curl -fsSLO https://github.com/telorun/telo/releases/download/apps/control-plane@0.6.0/compose.yaml
$ curl -fsSLO https://github.com/telorun/telo/releases/download/v0.147.0/studio-web.tar.gz
```

```console
$ curl -fsSL https://telo.sh/control-plane.sh | sudo sh -s -- apps.example.com
$ curl -fsSLO https://github.com/telorun/platform/releases/download/apps/control-plane@0.7.0/compose.yaml
$ curl -fsSLO https://github.com/telorun/platform/releases/download/apps/studio@0.49.0/studio-web.tar.gz
```

### Phases

1. **Prepare `telo`.** Add `platform`'s key to `release-keys.dsse.json` with the offline root. Split the primer, stage its Telo half into the agent (still in `telo` at this point), point the benchmark at it and update the `CLAUDE.md` rule. Then release `telo`: that release is the first pin.
   **Verify:** the release contains the new keys file and `docs/authoring-primer.md`; the authoring benchmark's image holds no instruction about the agent's own tools.
2. **Import.** Write the import step and run it: the nine directories, each with its `LICENSE`, their units' versions, ledger entries, changelogs and pending fragments, then the repointing of dependencies, Studio's source aliases and test paths into `telo/` and the rewrite of the authoring agent's imports to registry refs. Add the `telo/` submodule and the root files (the Sustainable Use `LICENSE`; `CLAUDE.md` with the rules that apply to the platform, including the agent primer's).
   **Verify:** the first checkout session above works on a fresh machine and starts Studio; no platform manifest imports a path under `telo/`.
3. **Stand alone.** Add `platform`'s CI, security, Renovate, CodeQL and `publish.yml` workflows, its copies of the publishing and signing scripts, its `RELEASING.md`, its half of the development compose stack and `Caddyfile` and `telo-main.yml`. Its redirect step finds each `telo.sh` rule by the path it serves. It gets no publishing credential and no signing secret yet.
   **Verify:** CI is green on the pinned release, including the image builds, scans and chart end-to-end run a release pull request will require, with no release script or workflow of `telo`'s; `telo-main.yml` passes.
4. **Cut over**, in this order:
   1. Pick a telo release, ideally the one just recorded on `main`; its `cli@<version>` is the new pin.
   2. Open `telo`'s removal pull request on `main`'s tip: everything under Removed and Changed, the documentation rewritten in terms of the product and not the repository, with the fragments for the units whose content changes. A test that starts a real control plane or agent has moved to `platform`, with a stub-based test left in `telo`.
   3. Run the import step from that tip into a `platform` pull request that also moves the pin, and port what `telo` changed in the originals of the adapted files. `platform`'s CI must be green; if the imported code needs `telo` changes newer than the pin, close both pull requests and start again after the next telo release.
   4. Merge `telo`'s removal only if its parent still holds what the import copied; otherwise repeat the import from the new tip.
   5. Merge `platform`'s import.
   6. Grant `platform` its credentials — Docker Hub, GHCR (images, charts, the control plane's release artifact), the Studio Pages repository, the `telo.sh` redirect rules, the release bot token and `TELO_RELEASE_SIGNING_KEY` — and re-run `publish.yml`, which opens the first release pull request.
   7. Cherry-pick the removal onto each live release line, delete the import step and archive the `telo` issues that belong to the platform.

   **Verify:** `telo`'s CI is green; `pnpm run check:licenses`, `pnpm run check:module-mentions` and `pnpm run check:docs` pass; no link or path in `telo` points at a moved file; the import's own push publishes nothing; `platform`'s first release pull request moves every unit it names above its last version published from `telo`; its release verifies with `platform`'s key and moves `telo.sh/control-plane.sh`, `/compose.yaml`, `/studio.sh` and `/studio.ps1`; a patch released from an older telo line publishes no platform unit.

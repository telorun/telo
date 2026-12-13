---
status: draft
priority: medium
depends-on: []
packages: [apps/agent, apps/authoring-agent, apps/control-plane, apps/router, apps/studio, apps/studio-server, packages/agent-protocol, packages/process-containment, packages/sessions, release, .github]
refinement: not-started
---

# Move the Sustainable Use packages to a `platform` repository

## Problem

Everything the hosted platform is made of lives in the same repository as the MIT runtime, and the two have different needs.

- **A Telo release takes about three days** of fixes and waiting on CI. Recent releases failed on the platform's side, not the runtime's: the control plane, the router and agent build, the Pages artifact, and image advisories in the platform's images. A release about the runtime is held by jobs about the platform.
- **A feature takes very long to merge**, because every pull request waits on the whole of CI, including Studio, the authoring agent's end-to-end run, the platform's Rust crates and the image scans.
- **The platform's dependencies weigh on everyone.** Most of the installed `node_modules` and a large part of the Rust build output are Studio's and the platform's. Their advisories and Renovate updates share a lockfile and a scanner configuration with the core.
- **The licence boundary is a list inside one repository.** The root `LICENSE` names which directory is under which licence and `pnpm run check:licenses` enforces it. Deployment files, release workflows and their secrets sit in the repository that takes outside pull requests.

The platform already depends on the MIT side and never the reverse (no MIT package depends on a Sustainable Use one), so the code can be cut along that line without a source change in either half. The CLI's contract with the control plane is already held without the real servers: its tests run against local stub servers, and `deploy-protocol` and `runner-protocol` carry shared vectors that each side is held to in Node and Rust.

## Constraints

None.

## Surface

**Added**

- Repository `telorun/platform`, a sibling checkout of `telo` (`../telo` from it), holding the Sustainable Use half.
- `platform`'s root: its own `LICENSE`, `CLAUDE.md`, `pnpm-workspace.yaml`, Cargo workspace and lockfiles, `telo-workspace.yaml`, CI workflows and scanner configuration.
- One pin file at `platform`'s root naming the telo release it is built, tested and released against.

**Changed**

- `telo` root `LICENSE`: it lists only MIT directories; the Sustainable Use list moves to `platform`'s `LICENSE`.
- `pnpm run check:licenses`: it checks only the directories `telo` holds.
- `telo` root `Cargo.toml` members and `pnpm-workspace.yaml`: they no longer name the moved directories.
- `telo-workspace.yaml` in `telo`: the units, update groups and Renovate entries for the moved directories are gone; `release.groups` and the "telo version line" are unchanged.
- `telo`'s `CLAUDE.md` Monorepo Structure, Licensing and Package guides tables: they point at `platform` for the moved directories.

**Removed**

- From `telo`: `apps/agent`, `apps/authoring-agent`, `apps/control-plane`, `apps/router`, `apps/studio`, `apps/studio-server`, `packages/agent-protocol`, `packages/process-containment`, `packages/sessions`.
- From `telo`: the workflows, scanner and Renovate configuration, compose files, `Caddyfile` and docs pages that exist only for the moved directories (`studio-release.yml`, `studio-pages.yml`, `control-plane-release.yml`, `authoring-agent-test.yml`, `authoring-agent-e2e.yml`, `docker-compose.deploy.yml`, and their equivalents).

## Vocabulary

None.

## Impact

**Performance:** None.

**Complexity:** One more repository and one pin file to keep; in exchange `telo` loses nine directories, their workflows, two lockfile families' worth of dependencies, and the cross-repository licence list. A change that spans both halves becomes two pull requests, ordered by a `telo` release.

## Solution

The order is **move first, delete last**. `telo` is untouched until `platform` builds and passes alone, so the work can stop at any point without harm to either repository.

### Decisions

- **No history is kept.** `platform` starts from a snapshot of the nine directories at one `telo` commit. Its first commit's message names that commit; older history stays in `telo`, so no commit hashes, forks or links to existing pull requests change.
- **`platform` consumes `telo` two ways.** In development, side by side: workspace links and Cargo path dependencies reach `../telo`. In CI and in releases, the telo release named by the pin file, installed from the registry like any other consumer. A platform change that needs an unreleased `telo` behaviour waits for a `telo` release.
- **Shared root settings are copied, not referenced.** The pinned `esbuild`, `radix-ui`, `lucide-react` and other versions, the TypeScript base configuration, the `cargo-deny` and OSV configuration and the Renovate configuration each get a copy in `platform`, because the two repositories release independently and one must not break the other by editing a shared file.
- **`platform` releases with `telo release`**, installed from the pinned telo. It lists its own units: Studio, the control plane with the agent (the group they already share), the studio server and the authoring agent. The router keeps its fixed version and ships with the agent as it does today.
- **The authoring agent's primer moves with `apps/authoring-agent`.** Hub guides in `apps/hub/guides` are MIT and stay in `telo`. A change to the UI, container-testing or library-design surface still updates the matching guide, in `telo`, as its own pull request.
- **The protocols stay in `telo`.** `deploy-protocol`, `runner-protocol`, `share-tunnel` and the other MIT packages remain; the platform's servers are held to their vectors from `platform`'s CI.

### Phases

1. **Import.** Create the nine directories in `platform` from a snapshot, with each directory's own `LICENSE`. Add the root: `LICENSE` (Sustainable Use, with the list of its directories), workspace and Cargo configuration, `telo-workspace.yaml`, `CLAUDE.md` carrying the rules that apply to the platform, and the pin file.
   **Verify:** `pnpm install` and a Cargo build succeed in `platform` with `telo` checked out beside it.
2. **Stand alone.** Move the workflows, scanner and Renovate configuration, compose files and `Caddyfile` for the nine directories into `platform` and adapt them to the pin. Run the platform's own tests, image builds and end-to-end runs against the pinned release, not the sibling.
   **Verify:** CI on `platform` is green on the pinned telo release, and the router and agent images build and pass their advisory scan.
3. **Release dry run.** Produce a candidate release of the platform's units through `telo release` in `platform`.
   **Verify:** a candidate publishes (or reaches the same stage a candidate does today) without any file from `telo`'s workflows.
4. **Cut over in `telo`.** In one commit, remove the nine directories and everything listed under Removed, fix the entries listed under Changed, remove references from the documentation (`pages/static/deploy/self-hosting.md`, `pages/static/learn/licensing.md`, `llms-full.txt`) in terms of the product and not the repository, and add the fragments `telo release add` requires for the units whose content changes.
   **Verify:** `telo`'s CI is green without the moved directories; `pnpm run check:licenses` passes with only MIT directories; `pnpm run check:module-mentions` and `pnpm run check:docs` pass; no file in `telo` names a moved path except the pointer to `platform`.
5. **Housekeeping.** Update the CLAUDE.md files on both sides, and archive the `telo`-side issues that belong to the platform.
   **Verify:** a fresh clone of each repository, set up side by side as described in `platform`'s guide, builds and starts Studio.

### Residual risks to check during phase 2

- A CLI-to-control-plane break must show in `telo`'s own tests; if any test starts the real control plane or agent from this repository, it moves to `platform`, with a stub-based test left in `telo`.
- A Docker build of the agent or control plane needs both trees in its build context; the build must read the pin file rather than a sibling checkout.

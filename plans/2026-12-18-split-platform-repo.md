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

- `docs/authoring-primer.md` in `telo`: the half of the authoring agent's primer that describes Telo.

**Changed**

- `release-keys.dsse.json`: a second open release key, for `platform`'s releases.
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

**Complexity:** A second open release key and a primer in two halves; a change spanning both repositories is two pull requests ordered by a telo release. In exchange `telo` loses nine directories, their workflows and their dependencies.

## Solution

The platform half — the import, `platform`'s own CI and release pipeline, the pin, and the cutover's order — is `plans/2026-12-18-split-platform-repo.md` in telorun/platform.

The order is **move first, delete last**. Until the cutover `telo` only gains things, so the work can stop at any point without harm to either repository.

### Decisions

- **`platform` owns its release pipeline.** It copies only the publishing parts of `telo`'s scripts and workflows that this model needs, rooted at itself; `telo`'s copies lose everything about the control plane and Studio. Only `telo release` and `@telorun/release-signature`, used from `telo/`, are shared. Rejected: running `telo`'s scripts from the submodule — they read and write `telo`'s own tree; reusable workflows — their ref is a second pin; turning the scripts into `telo release` subcommands — publishes glue that differs per repository.
- **A second open release key signs `platform`'s releases.** The offline root adds it to `release-keys.dsse.json`, which stays in `telo` and is read from `telo/`. The private half is `TELO_RELEASE_SIGNING_KEY` in `platform`'s own `release-signing` environment, which admits `main` alone. `platform` keeps no record of what it signed: rotating its key gathers the releases whose signature verifies under the old one, and after a compromise only those GitHub dates before it.
- **The primer is split by owner.** `docs/authoring-primer.md` (MIT) describes Telo and keeps the rule that an architecture change updates it in the same change. `apps/authoring-agent/chat/primer.md` describes the agent's own tools and messages. The agent's system prompt is the first, staged from `telo/` at install and never committed, followed by the second; its prompt id is the hash of both. The authoring benchmark reads the Telo half. Hub guides stay in `telo`.
- **A page lives with the program it documents.** Self-hosting, Studio, the Kubernetes and machines pages and the control plane's and agent's environment variables move to `platform`'s `docs/`, read where GitHub renders them on `main`; there is no platform site, and `telo`'s sidebar links to them. What documents the CLI or the kernel stays in `telo`, including the deploy overview and deploying from CI. Rejected: keeping these pages in `telo` — a platform change would stay undocumented until the next telo release.
- **The protocols stay in `telo`.** `deploy-protocol`, `runner-protocol`, `share-tunnel` and the other MIT packages remain; the platform's servers are held to their vectors from `platform`'s CI.
- **Release lines cut before the split stop releasing platform units.** The cutover commit is cherry-picked onto every live `release/<x.y>`; a platform fix ships from `platform` as that unit's next release.

### Phases

1. **Prepare `telo`.** Add `platform`'s key to `release-keys.dsse.json` with the offline root. Split the primer, stage its Telo half into the agent (still in `telo` at this point), point the benchmark at it and update the `CLAUDE.md` rule. Then release `telo`: that release is the first pin.
   **Verify:** the release contains the new keys file and `docs/authoring-primer.md`; the authoring benchmark's image holds no instruction about the agent's own tools.
2. **Cut over**, at the steps the platform half's cutover order gives them:
   1. Open `telo`'s removal pull request on `main`'s tip: everything under Removed and Changed, the documentation rewritten in terms of the product and not the repository, with the fragments for the units whose content changes. A test that starts a real control plane or agent has moved to `platform`, with a stub-based test left in `telo`.
   2. Merge `telo`'s removal only once `platform`'s import pull request is green, and only if its parent still holds what the import copied; otherwise the import is repeated from the new tip.
   3. Cherry-pick the removal onto each live release line.

   **Verify:** `telo`'s CI is green; `pnpm run check:licenses`, `pnpm run check:module-mentions` and `pnpm run check:docs` pass; no link or path in `telo` points at a moved file; a patch released from an older telo line publishes no platform unit.

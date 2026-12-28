---
slug: /learn/versioning-and-releases
description: "One release flow for npm packages, Rust crates, Python projects, Docker images, Helm charts and Telo modules: one version and one changelog per unit, and bumps decided from what actually ships."
---

# Versioning and releases

A project rarely ships one kind of thing. A typical one ships npm packages, Rust
crates, Python projects, Docker images, Helm charts and Telo modules, and one
planner versions all of them with the same four moves: **describe** a change,
**plan** what bumps, **apply** the versions, **publish** in dependency order.

The planner is a standalone package, `@telorun/release` (MIT, bin `telo-release`).
It works in a project that has no Telo in it. `telo release` is the same command
tree with Telo modules added.

## Without Telo

A project with two npm packages, `acme`'s `core` and a `client` that depends on it,
installs the planner:

```sh
npm install --save-dev @telorun/release
```

It names its release units in a `telo-workspace.yaml` at its root:

```yaml
release:
  units:
    - { path: packages/*, ecosystem: npm }
```

Each change then ships with a note that says what a user of the unit sees:

```console
$ npx telo-release add --unit packages/core --kind Added \
    --body "A queue can be drained before it stops."
```

and the plan says what releases, and why:

```bash
npx telo-release status
```

```console
packages/core    1.4.3 → 1.5.0   minor — declared
packages/client  0.9.1 → 0.10.0  minor — imports packages/core
```

`client` declares no change of its own. It releases because the package it
depends on does. `npx telo-release apply` writes both versions and `core`'s changelog entry,
and `npx telo-release order` lists what to publish, in order.

The same `add`, `status`, `check`, `apply`, `tag`, `order`, `verify` and
`baseline` commands cover `npm`, `cargo`, `docker`, `helm` and `pypi`. A project
coming from changesets converts its setup once with
`npx telo-release adopt changesets`.

## Where next

- [Units and ecosystems](./units-and-ecosystems.md): what counts as one thing,
  what each ecosystem reads and publishes, and how units depend on each other.
- [Describing a change](./describing-a-change.md): change notes and their kinds.
- [Reading a plan](./reading-a-plan.md): what decides a bump and at what level.
- [Release candidates](./candidates.md) and [In CI](./in-ci.md).
- Reference: [commands](./commands.md), [the ledger](./ledger.md) and
  [the workspace file](./workspace-file.md).
- Telo modules: [releasing modules](./modules.md) and
  [runtime requirements](./runtime-requirements.md).

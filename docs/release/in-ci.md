---
slug: /release/in-ci
description: "Run telo release in CI: check on every pull request, apply in a release pull request, then tag and publish each row of the publish order."
---

# In CI

A pipeline runs three moments: a gate on every pull request, a release pull
request when something is planned, and publishing after it merges.

```console
$ npx telo-release check          # on a pull request
$ npx telo-release apply          # when status plans a unit; commit and open a release pull request
$ npx telo-release tag            # after it merges; push the tags
$ npx telo-release order -o json  # publish each row from its path
```

[`check`](./commands.md#check) reads the committed [ledger](./ledger.md), so the
gate needs no secrets and runs on a pull request from a fork.

## Applying and publishing

`apply` writes the plan into the tree. Commit the result and open the release pull
request. After it merges, `tag` tags the commit for each unit the plan moved, and
`order` (`telo release order` in a workspace with Telo modules) says what to publish, one row per unit and anchor, a dependency before its
dependents:

```bash
telo release order
```

```console
core	cargo	core/rust	1.5.0
core	npm	core/nodejs	1.5.0
apps/api	docker	apps/api	2.1.0	ghcr.io/acme/api
apps/api	helm	apps/api/chart	2.1.0	oci://ghcr.io/acme/charts/api
apps/api	npm	apps/api	2.1.0
client	npm	client	1.5.0
modules/sql	telo	modules/sql	0.31.4	oci://ghcr.io/acme/sql
```

A publish script walks the rows and dispatches each on its ecosystem: npm
packages through the package manager, crates through `cargo publish`, Python
projects through their index's upload tool, modules through `telo publish`, images
with their unit's version as the tag (`docker push`), charts with their
`Chart.yaml` version (`helm push`). Publishing a row twice is safe: a registry that
already holds the version skips it, so a failed run can be re-run.

Where the release branch lives, who triggers it and how a failed run is recovered
are choices of the project; the planner only decides what bumps and in which order
to publish.

## When units publish

`telo release` plans and versions; the pipeline that publishes is yours. One shape
a project can follow publishes from release branches (`release/<major>.<minor>`)
and never from `main`:

- **A release opens one pull request on its branch**, whenever `status` plans a
  unit. [Candidates](./candidates.md), the final and every patch run the same plan;
  during candidates the pull request runs `apply --candidate`.
- **Candidates publish too**, at their `-rc.<k>` versions, so a candidate tag can
  be installed and run as its final will be.
- **Merging the release pull request publishes** in dependency order, after `tag`.
- **The published versions, changelogs and ledger entries are copied to `main`**,
  and the consumed fragments deleted there, so the ledger on `main` holds every
  published version and nothing is planned twice. A candidate is never recorded.

A fragment a release branch already carries plans nothing on `main`: `status`,
`check` and `apply` take `--carried-by <ref>`, which drops a pending fragment of
the same path and content at that ref's merge base with `HEAD`, or written on it
since. Pass the live release branch when the tree being checked is `main`'s, so a
fix cherry-picked onto the branch with its fragment does not plan a second release
of it on `main`.

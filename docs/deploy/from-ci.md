---
sidebar_label: Deploy from CI
slug: /deploy/from-ci
description: Run telo deploy in a pipeline — one deploy token in TELO_DEPLOY_TOKEN, or no secret at all with a GitHub Actions or OpenID Connect trust — with machine-readable output and exit codes a pipeline can act on.
---

# Deploy from CI

`telo deploy` runs the same in a pipeline as at a terminal, minus the questions: what it
would ask a person it refuses instead, naming the flag or value that answers it. The
control plane and the project come from the `deploy:` block of `telo-workspace.yaml`
that the first deploy wrote, so a pipeline needs a credential and nothing else.

```sh
telo deploy ./apps/shop -s production
```

## A credential

**A deploy token**, in one variable. Make it on your computer, or on the control plane's
machine with `sudo telo-control-plane tokens create`:

```sh
telo deploy tokens create ci --role deployer --allow-stage staging
```

It is printed once. Put it in the pipeline's secret store as `TELO_DEPLOY_TOKEN`. A
token carries its control plane's address and the fingerprint of the authority that
address is verified by, and is sent there and nowhere else — so a pull request that
edits the marker to name another host cannot collect it. A token is limited to the
command's project unless `--all-projects`, and to the stages `--allow-stage` names;
naming a protected stage admits it. A token limited to stages is a viewer in every other
stage and a `deployer` at most in the project as a whole: it deploys in the stages it
names, creates and changes apps and uploads what they run, and it creates or changes no
stage and no project setting. It stops working at `--expires` (an RFC 3339 date
or instant, or `30d`), after 90 days unused, or when `telo deploy tokens revoke <id>`
revokes it. `TELO_DEPLOY_TOKEN` may hold several tokens separated by whitespace, each
for another control plane, as a promotion between two of them needs.

**No secret at all**, where the pipeline's platform issues identity tokens. A trust
tells the control plane which tokens may deploy, and with what role:

```sh
telo deploy trusts add github acme/shop --environment production --allow-stage production
telo deploy trusts add oidc --issuer https://gitlab.example.com --claim project_path=acme/shop \
  --claim ref_protected=true --role deployer
```

`trusts add github` defaults to the `deployer` role and narrows with `--ref
refs/heads/main` and `--environment <name>`; without `owner/name` at a terminal it offers
the checkout's GitHub `origin` and asks first. The name is compared without regard to
case, and the first job that deploys binds the trust to its repository and that
repository's owner by their GitHub ids, which `trusts list` then shows: a repository
deleted and made again under the same name, or handed to another owner, is refused.
`trusts add oidc` takes any issuer: every
`--claim` must be present and equal (a name repeated accepts either value), and `--jwks
<file>` gives the issuer's keys where the control plane cannot reach it, an air-gapped
issuer included. The audience of an identity token is the control plane's address: the
job asks its issuer for a token with that audience and puts it in `TELO_DEPLOY_ID_TOKEN`,
and `telo deploy` exchanges it for a deploy token good for an hour. It is sent only to the
address its audience names, so a marker edited in a pull request to name another host is
never handed it, and a control plane that moves to another address accepts tokens for the
new one with no trust changed.

`telo deploy trusts list` and `telo deploy trusts remove <id>` manage them; removing one
ends every token obtained through it.

### A control plane under its own authority

Where no public certificate authority vouches for the control plane's address — an
install by IP address, or one behind a proxy with a private certificate — a deploy
token already carries the authority's fingerprint. An identity token carries none, so
set `TELO_DEPLOY_CA_SHA256` to the 64 lowercase hex digits `sudo telo-control-plane ca
show` prints. It is read from the process environment only, never from an env file, so
a committed `.env` cannot point a pipeline at another host. A value that is not 64
lowercase hex digits is refused before anything is sent, and a token that pins another
authority than it names is refused too.

## GitHub Actions, with no secret

```yaml
# .github/workflows/deploy.yml
name: deploy
on:
  push: { branches: [main] }
permissions: { contents: read, id-token: write }

jobs:
  deploy:
    runs-on: ubuntu-latest
    environment: production
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npm install -g @telorun/cli
      - name: Deploy
        env:
          AUDIENCE: https://telo.apps.example.com   # the control plane's address
        run: |
          export TELO_DEPLOY_ID_TOKEN="$(curl -fsS \
            -H "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \
            "$ACTIONS_ID_TOKEN_REQUEST_URL&audience=$AUDIENCE" | jq -r .value)"
          telo deploy ./apps/shop -s production
```

It deploys with the trust from above (`trusts add github acme/shop --environment
production --allow-stage production`). The same job deploying to another stage is
refused (`insufficient_role`).

## Which project a deploy goes to

A pipeline uses the project the marker links or `--project` names, else the only one its
credential sees. It never chooses among several, and it never invents a project's name:
where several are seen, or none exists and none is named, `telo deploy` exits 1 with
`ERR_DEPLOY_PROJECT_REQUIRED` and creates nothing, `--create` or not. A marker that
sends the stage to a control plane of its own and names no project there needs
`--project` too.

To have a pipeline create the project, name it:

```sh
telo deploy ./apps/shop --create --project acme
```

The project is created with that name and slug. At a terminal the same command without
these flags asks instead: which project, where there is a choice, and what to name a new
one.

## Flags a pipeline uses

- `--create` creates the project, stage and app that are missing without asking; a
  terminal would ask once. A project is created only under the name `--project` gives.
  It never creates an app whose source the control plane recorded for another.
- `--accept-source` creates a new app where the control plane recorded the
  application's path or name for another one — a directory moved or an Application
  renamed. A terminal asks "same app, moved" or "a new app"; a pipeline is refused
  without the flag (`app_source_mismatch`).
- `--no-wait` returns once the deployment is queued. Without it the command follows the
  deployment to its end and fails with it.
- `--allow-dirty` deploys files the commit does not fix, recorded on the deployment as
  dirty. Without it a modified, untracked or uncommitted file in the application is
  refused by name.
- `-o json` writes one document on stdout: `{ ok, controlPlane, project, stage, app,
  created, telo, deployment: { id, status, version, provenance, error } }`, or `{ ok:
  false, problem: { code, message } }`. Prose stays on stderr.
- `telo deploy status --all-stages --exit-code` exits 1 when a stage is behind the
  checkout — in code, in telo, or in values saved and not deployed.

A required input the environment does not set is not asked for: the deployment is
refused, naming the missing values (`inputs_missing`). Save them once with `telo deploy
variables set <app> NAME=value` (or `--from-file <path|->` for a bare `NAME`), which
deploys nothing by itself.

## Exit codes

| Status | Meaning |
| --- | --- |
| `0` | The deployment finished healthy, or with `--no-wait` it was queued. A management command did its work. |
| `1` | The work failed: a rollout that failed or timed out, a refusal by the control plane, an application `telo check` refuses (nothing is uploaded), a credential that is missing or not accepted, or `status --exit-code` with a stage behind. The reason is on stderr as `error  <message>  <code>`, and in `problem` under `-o json`. |
| `2` | The invocation was refused before anything was sent: an unknown command or flag, a value only a person could have typed (a bare `NAME` with nobody at a terminal, `apps delete` without `--yes`), a `--from-file` that is not UTF-8 or over 32 KiB. |

The `ERR_DEPLOY_*` codes are listed in [Diagnostics](../reference/diagnostics.md#deploying);
the control plane's own refusal and outcome codes are in the
[deploy protocol's specification](../../packages/deploy-protocol/README.md).

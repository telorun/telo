---
status: draft
priority: high
depends-on: []
packages: [apps/server, apps/deploy-agent, packages/deploy-protocol, packages/deploy-agent-protocol, packages/secret-seed, analyzer, kernel, cli, packages/ide-support, docs, pages, scripts, .github]
refinement: not-started
---

# Deploying to an environment you host

## Problem

On your own machine, deploying a Telo application means a Dockerfile, a warmed cache, needs, a reverse proxy and certificates by hand, again for every release. Nothing there can be told "run this version, and keep it running", and a CI pipeline cannot deploy at all. n8n and Dify give that person one server to install.

A published application also cannot start offline: `telo install` reads `oci://…` as a local path.

## Constraints

None.

## Surface

**Added**

Workspace and CLI:

- `deploy:` in `telo-workspace.yaml`: `{ workspace, environments: { <name>: { server, target? } } }`.
- `telo deploy [path] <environment>` with `--from <environment>`, `--telo <version>`, `--accept-source`, `--no-wait`.
- `telo deploy status|logs|rollback|remove [path] <environment>`; `logs` takes `--follow`, `--since`, `--tail`; `rollback` takes `--to <deployment>`; `remove` takes `--yes`.
- `telo deploy variables list|set|unset [path] <environment>`, with `--secret` on `set`.
- `telo deploy targets list|enroll <name>|remove <name>`, with `--server <url>`.
- `--app <name>` in place of `[path]` on the subcommands; `-o json` on all.
- `telo auth login|logout|status --server <url>`, with `--ca-sha256` on `login`; `deploy-credentials.json`.
- `TELO_DEPLOY_TOKEN`, `TELO_DEPLOY_SERVER`.
- `ERR_DEPLOY_` + `NOT_CONFIGURED`, `ENVIRONMENT_UNKNOWN`, `NOT_COMMITTED`, `NOT_SIGNED_IN`, `SERVER_MISMATCH`, `SERVER_UNRECOGNIZED`, `PROTOCOL_UNSUPPORTED`, `TOO_LARGE`.
- `telo install oci://<host>/<repository>@<version or digest>#<pin>`; `TELO_OCI_MIRRORS`; `ERR_OCI_MIRRORS_INVALID`.

Server:

- Unit `apps/server` (Sustainable Use), image `telorun/server`; `apps/server/compose.yaml` at `https://telo.sh/compose.yaml`, services `server` and `deploy-agent`.
- `telo-server run`; `token create --name <n> --access <word> [--environment <workspace>/<environment>]…`, `token list`, `token revoke <name>`; `backup --output <file> [--include-secret-seed]`; `restore --input <file>`.
- `TELO_SERVER_` + `PUBLIC_URL`, `BASE_DOMAIN`, `TLS`, `ACME_EMAIL`, `STATE_DIR`, `SECRET_SEED`, `SECRET_SEED_FILE`, `CACHE_MAX_BYTES`, `VERSION`.
- `/var/lib/telo-server`; `/mirror/<host>`; `/agent/v1/*`; `/api/*` answers `404` JSON.
- Token access words `read`, `deploy`, `admin`.

Deploy protocol:

- `@telorun/deploy-protocol` (MIT, published), `deploy-protocol-schema.json`.
- `GET /deploy/capabilities`: `{ protocol: "telo-deploy", generations, name, version, minimumTeloVersion, limits }`.
- Below `/deploy/v1`: `access`; `archives/{digest}`; `environments`; `environments/{workspace}/{environment}`, and below its `apps/{app}`: `deployments`, `deployments/{id}`, `deployments/{id}/events`, `variables`, `logs`, `DELETE`; `targets`, `targets/{name}`, `targets/{name}/enrollment`.
- A deployment's `version`: exactly one of `{ archive, commit?, path }`, `{ module }`, `{ from }`, `{ rollbackTo }`.

Agent:

- `@telorun/deploy-agent-protocol` (Sustainable Use, private): enroll, sync, log-batches; `features`, `facts.driver`; commands `prepare`, `apply`, `route`, `destroy`, `check`, `logs`, `teardown`.
- Unit `apps/deploy-agent` (Sustainable Use); images `telorun/deploy-agent`, `telorun/deploy-proxy`; driver `docker`, shown as **Docker**.
- `telo-deploy-agent run`, `status [--json]`, `teardown [--yes]`.
- `TELO_DEPLOY_AGENT_` + `SERVER`, `TOKEN`, `TOKEN_FILE`, `CA_SHA256`, `STATE_DIR`, `SITES`, `PROXY_NETWORKS`, `TLS`, `HTTP_PORT`, `HTTPS_PORT`, `PORT_RANGE`, `ACME_EMAIL`, `ACME_DIRECTORY`, `ACME_DNS_FILE`, `CERTIFICATES_DIR`, `TRUSTED_PROXIES`, `APP_MEMORY_MIB`, `APP_CPU_MILLICORES`.
- `/var/lib/telo-deploy-agent`, labels `run.telo.deploy/*`, `/.well-known/telo-ca.pem`, refusal `machine_in_use`.

Codes:

- Refusals: `app_source_mismatch`, `target_required`, `target_unknown`, `environment_target_fixed`, `nothing_deployed`, `variable_reserved`, `address_in_use`, `archive_digest_mismatch`, `archive_too_large`, `archive_expired`, `telo_version_unsupported`, `forbidden`, `state_in_use`.
- Outcomes: `superseded`, `inputs_missing`, `preparation_failed`, `target_unreachable`, `agent_unsupported`, `apply_failed`, `storage_unavailable`, `capacity_exceeded`, `rollout_failed`, `instance_start_failed`, `base_domain_missing`, `public_url_unreachable`, `import_unreachable`, `telo_release_unavailable`.

Docs: `docs/deploy/self-hosting.md`, `docs/deploy/from-ci.md`.

**Changed**

- Reading `oci://` asks a named mirror first; `telo run oci://…` by digest from a warmed cache reads no registry.
- `telo install` also warms child applications and stages the `sources:` of local modules.
- `docs/guides/workspaces.md`, `docs/deploy/docker.md`, `docs/deploy/overview.md`, `docs/reference/environment-variables.md`.

**Removed**

- None.

## Solution

### The workspace is the project

The git repository a person works in is the project. It lists its environments; the server only runs them. Telo Cloud is not involved and does not change.

```yaml
# telo-workspace.yaml
deploy:
  workspace: shop
  environments:
    staging: { server: https://telo.example.com }
    production: { server: https://telo.example.com, target: eu-1 }
```

```
telo deploy ./apps/shop staging
telo deploy variables set ./apps/shop staging STRIPE_KEY --secret
telo deploy ./apps/shop production --from staging
telo deploy rollback ./apps/shop production
```

`--from` deploys exactly what staging runs, with production's own variables. That is promotion.

### Identity

An application on a server is workspace + environment + `metadata.name`. Environments are per workspace, and the first deploy or `variables set` creates one. With no `target` it runs on the server's only target, else `target_required`.

**The source guard.** The server records where an application came from: the git remote (or the first commit without one) and the module path, or the OCI repository. A deploy from elsewhere, or a new name from a source already in use, is `app_source_mismatch`, naming both. `--accept-source` accepts it. It stops a second repository from mounting the first one's data.

Renaming a workspace, environment or application makes a new one and never moves a volume; the old one runs until `telo deploy remove`.

### What is deployed

Nothing is published. The CLI sends a **source archive**: the directories of the application and of every module it reaches by a relative import, with the workspace marker. Left out are `.git`, `.telo`, `node_modules`, untracked files and every env file. The directories must be committed and clean, and `HEAD` is recorded. Its digest is over paths and contents, so the same commit gives the same digest anywhere. Limits: 100 MiB compressed, 512 MiB unpacked, 20 000 files.

The target's agent prepares it once, in an isolated container with no secret: `telo install`, then its needs and inputs are reported. The result is an immutable closure every restart and rollback uses. **The server runs no tenant code.**

A published `oci://` application is deployed by digest and pin, the same way. A version is the digest plus the telo version (`--telo`, else the CLI's own; a development build is refused).

One deployment runs per application at a time; a newer one replaces a queued one. Archives of the last 20 deployments are kept, and five closures. A retry yields one deployment.

### Variables, secrets and data

- Values belong to one application in one environment, under the names it reads, all encrypted at rest. A secret is read from a hidden prompt or stdin, and never listed.
- Setting one redeploys the running version. **Rollback restores the variables too**, and prints which changed.
- Each application in each environment gets its own random secret seed and one volume, both destroyed by `remove`.
- Addresses are `<app>-<environment>-<workspace>.<base domain>`. A custom domain is the need's own variable: `TELO_NEED_WEB__URL=https://shop.example.com`.

### Credentials

Tokens are made on the host (`docker compose exec server telo-server token create`), and `read` and `deploy` ones may be limited to named environments. There are no users or roles. `remove` and targets need `admin`.

A token goes only to the origin it was stored for. `TELO_DEPLOY_TOKEN` works only with `TELO_DEPLOY_SERVER`; a marker naming another server is `ERR_DEPLOY_SERVER_MISMATCH`, so an edited marker in a pull request cannot collect CI's token.

### Server

One TypeScript process over SQLite and a directory of archives, with no Docker socket. Deployments are resumable rows. `/mirror/<host>` caches OCI hosts, so whatever was fetched once works offline; the rest is `import_unreachable` or `telo_release_unavailable`. `backup` runs while serving and leaves out application volumes and, unless asked, the seed.

### Agent and proxy

The agent connects outward only; inputs are sealed to it, and commands may safely run twice. It keeps what runs true every 30 s from its own ledger (`0600`), with or without the server, and does not update itself.

- **Rollout**: start, ready on the lowest tcp port (10 s alive with none), switch in one load, drain 10 s, SIGTERM, SIGKILL at 60 s. Three exits is `rollout_failed`; the deadline is 300 s. An application with a single-writer directory or a child application stops briefly instead, its requests held up to 30 s.
- **Docker**: a network per application, uid 1000, no capabilities, read-only root, 512 tasks, 100 MiB of logs, 512 MiB and one CPU by default. Memory is not overcommitted. Engine API 1.45+ on Linux; Podman, Swarm, rootless engines, crate-built controllers and more than 100 hosts are refused.
- **The proxy** is a pinned Caddy build, alone on 80 and 443, starting from one file. Exact hosts use HTTP-01, wildcards DNS-01 or a provided certificate; `TLS` is `acme`, `internal` or `external`. Without a base domain each `Telo.PublicUrl` gets a port under the machine's own CA. It fronts the server too.

### Offline applications

`telo install oci://…` by digest and pin runs afterwards from a read-only cache with no network or credential. `TELO_OCI_MIRRORS` is read from the real environment only, by both kernels, for pulls only; pins are verified as ever, and only a `404` falls back to the host.

### Installing

```
curl -fsSLO https://telo.sh/compose.yaml
TELO_SERVER_PUBLIC_URL=https://telo.example.com docker compose up -d
docker compose exec server telo-server token create --name me --access admin
```

The machine enrolls itself. `docker compose down` leaves applications serving. Upgrading is `docker compose pull && docker compose up -d`.

### Versioning

Contracts change additively within a generation. The deploy protocol is published because the npm CLI depends on it; a skew is `ERR_DEPLOY_PROTOCOL_UNSUPPORTED`, naming the side to upgrade. The agent contract is private; an agent of an unserved generation keeps its applications running and takes no deployment.

### Bookkeeping

`packages/deploy-protocol` joins the MIT list. Fragments, docker anchors, release scan, nested guides, primer, CLI reference. The ledger gains **Your own deployment server** (with its `/for-developers` card) and **Deploy from CI**, and extends "Offline boot". `cli/rust` owes the commands.

## Decisions

- **No publishing.** `telo publish` refuses relative imports leaving the application, applications a release workspace sends elsewhere, and a redeploy without a new version.
- **An authored workspace name** (Fly, Kamal, Pulumi). A git remote has several spellings and none in a browser; a generated id is lost in a fresh checkout.
- **Tokens made on the host.** No first-come setup page, and no issuer to hand over one string.
- **A random seed per application.** A derived one would revive deleted secrets when a name is reused.
- **One process on SQLite.** Telo Cloud is the product that scales out.
- **Not the runner's backend.** A workspace session breaks every promise of a release.

## Verify

On a fresh VM with only Docker, from a terminal:

- Install, deploy an application that imports a module outside its directory, set a secret, deploy to production with `--from`, read logs, roll back, add a custom domain, remove.
- Reboot with no network: it serves, and rollback works. Every Compose service stopped under load: no failed request.
- Add a second machine by the printed command and deploy to it. Back up, destroy, restore: nothing restarts. Upgrade from the previous release: no failed request.
- CI with only the two variables deploys; a failed rollout exits `1`.

And:

- The same content deploys twice without `metadata.version`; one commit gives one digest on Linux and macOS; no env file is ever in an archive.
- Two repositories claiming `shop` and `Shop`: the second is refused. Clones over SSH and HTTPS deploy the same application.
- A `shop/staging` token is `forbidden` on `shop/production`. A hostile marker receives no credential.
- Server and agent killed at every step of a deployment: one effect.
- A hostile module being prepared finds no secret and no agent credential. Application A cannot reach B.
- A prepared closure, TypeScript controllers included, runs offline from a read-only cache, and altered mirror bytes are refused.
- Certificates from a test ACME server; a LAN machine without DNS serves two applications. `teardown` leaves nothing labelled.

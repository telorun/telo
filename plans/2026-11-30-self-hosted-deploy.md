---
status: done
tracking: feat/self-hosted-deploy
priority: high
depends-on: []
packages: [apps/control-plane, apps/deploy-agent, packages/deploy-protocol, packages/deploy-agent-protocol, packages/http-transport, packages/application-archive, packages/release-signature, packages/oci-client, packages/runner-core, packages/secret-seed, analyzer, kernel, cli, packages/ide-support, docs, pages, scripts, .github]
refinement: not-started
---

# Deploying to an environment you host

## Problem

On your own machine, deploying a Telo application means a Dockerfile, a warmed cache, needs, a reverse proxy and certificates by hand, again for every release. Nothing there can be told "run this version, and keep it running", and a CI pipeline cannot deploy at all. n8n and Dify give that person one thing to install.

A published application also cannot start offline: `telo install` reads `oci://…` as a local path. And nothing outside an application knows when it has finished starting, unless it declares a health route of its own.

## Constraints

None.

## Surface

**Added**

Workspace:

- `telo:` at the root of `telo-workspace.yaml`, the telo version its applications are deployed on: an exact published version, or `{ version?, overrides? }` with at least one of them. `overrides` is keyed by an app's workspace-relative path or an `oci://` repository; a path naming no Application is refused.
- `deploy:` in `telo-workspace.yaml`: `{ controlPlane, project, stages? }`; `stages` is `{ <stage>: { controlPlane?, project? } }`.

CLI. One top-level word; every command takes `--project`, `--control-plane` and `-o json`:

- `telo deploy <path | oci://…>` with `-s, --stage`, `--telo`, `--target`, `--name`, `--create`, `--allow-dirty`, `--accept-source`, `--no-wait`. A bare first word is always a command of the group:
- `status [<app>] [--all-stages] [--exit-code]`, a stage being `up to date`, `behind`, `ahead`, `different` or `unknown`, its `-o json` code carrying `basis` (`commit` | `digest`) and `reason` (`commitMissing` | `dirty`); `logs [<app>]` with `--follow`, `--since`, `--until`, `--tail`, `--instance`, `--min-severity`, `--search`; `restart|suspend|resume [<app>]`; `scale [<app>] --replicas <n>`.
- `promote <app> <stage> [--from <stage>] [--telo <version>] [--create]`; `rollback [<app>] [--to <deployment>]`; `redeploy [<app>] [--deployment <id>]`.
- `deployments list [<app>] | show <app> <id> | cancel <app> <id>`.
- `variables list [<app>] | set <app> <NAME[=value]>… [--secret] [--from-file <path|->] | unset <app> <NAME>… [--erase-recorded]`, both writes with `--redeploy`.
- `needs list [<app>] | set <app> <need> <field[=value]>… | unset <app> <need>`, both writes with `--redeploy`.
- `addresses list [<app>] | set <app> <need> <host>`; `domains list [<app>] | add <app> <host> [--need <need>] [--extra] | verify <app> <host> | remove <app> <host>`.
- `volumes list [<app>] | set <app> <need> [--size <n>Gi|<n>Ti] [--offering <id>] | move <app> <volume> <need> | delete <app> <volume>`.
- `apps list | update <app> [--name] [--slug] [--source <path | oci://…>] | delete <app> [--all-stages] [--purge] [--yes] | restore <app>`; `stages list | create <name> | default <stage> | update <stage> | delete <stage> | reorder <stage>…` (`create`/`update`: `--slug`, `--target`, `--namespace`, `--protected`/`--no-protected`, `--name` on update); `projects list | create <name> [--slug] [--stage <name>] [--target] | link [<project>]`; `targets list | show | enroll <name> [--base-domain <d>]… [--grant <grant>]… | revoke | update <target> [--name] [--set <path>=<value>]… [--unset <path>]… [--base-domain <d>]… [--default-base-domain <d>] [--update automatic|manual] [--grant <g>]… [--remove-grant <g>]… | test | drain <target> [--to <target>] [--no-wait] | undrain <target> | delete <target> [--yes] [--no-wait]` (`list` shows `deleting`, `draining`, else the status); `tokens list | create <name> --role <role> [--expires <date|instant|<n>d>] | revoke <id>`; `trusts list | add github [<owner/name>] [--role] [--ref] [--environment] [--issuer] [--name] | add oidc --issuer <url> --claim <name>=<value>… [--jwks <file>] [--ca <file>] --role <role> [--name] | remove`; `tokens create` and `trusts add` take `--all-projects` and repeatable `--allow-stage <stage>`.
- `-s, --stage` on every command acting on an app in a stage, `promote`, `apps list` and `apps update` excepted.
- `telo auth login [<sign-in code or address>]`, `telo auth logout [<address>]`, `telo auth status` listing control planes; `deploy-credentials.json` (version 1, beside `credentials.json`, which stays at version 1); `.telo/deploy.json`, what `projects link` writes outside a workspace.
- `TELO_DEPLOY_TOKEN`, `TELO_DEPLOY_ID_TOKEN` (its audience is the control plane's address, compared normalized; sent only to the address its `aud` names), `TELO_DEPLOY_CA_SHA256` (the authority pinned for the addressed control plane when the credential carries none; process environment only).
- `ERR_DEPLOY_` + `NOT_CONFIGURED`, `APP_REQUIRED`, `PROJECT_REQUIRED`, `SOURCE_NOT_COMMITTED`, `SOURCE_TOO_LARGE`, `IMPORT_UNPINNED`, `CONTROLLER_NOT_PORTABLE`, `TELO_UNRELEASED`, `TELO_NOT_ADMITTED`, `NOT_SIGNED_IN`, `SIGN_IN_CODE_INVALID`, `TOKEN_INVALID`, `CONTROL_PLANE_MISMATCH`, `CONTROL_PLANE_UNREACHABLE`, `CONTROL_PLANE_UNRECOGNIZED`, `PROTOCOL_UNSUPPORTED`, `FEATURE_UNSUPPORTED`, `PROMOTION_SOURCE_UNAVAILABLE`, `CA_SHA256_INVALID`.

Runtime:

- `telo install oci://<host>/<repository>@<version or digest>[#<pin>]`; a per-user cache for every remote entry, `$XDG_CACHE_HOME/telo/remote`.
- `TELO_OCI_MIRRORS`, `ERR_OCI_MIRRORS_INVALID`; `TELO_SOURCE_MIRROR`, the base URL `sources:` downloads are asked of; `ERR_SOURCE_MIRROR_INVALID`.
- `@telorun/application-archive`, `@telorun/release-signature`, `@telorun/oci-client` and its crate `telorun-oci-client` (MIT, published).
- Crates `telorun-application-archive`, `telorun-release-signature`, `telorun-secret-seed`, `telorun-deploy-protocol`, `telorun-http-transport` (MIT).
- Hidden machine commands `telo deploy build` and `telo deploy prepare`, `--contract 1`.
- `release.dsse.json` and `release-keys.dsse.json` on every release (a key that stops signing stays listed with the digests of exactly the releases it signed), `release-keys.dsse.json` beside `credentials.json`, `ghcr.io/telorun/releases/telo` and `/control-plane`, `telo-<version>-linux-arm64-musl-node.tar.gz`, `telo-<version>-bundle-linux-<arch>.tar`; the repository secret `TELO_RELEASE_SIGNING_KEY`.
- `TELO_HOST_HEALTH_LISTEN`, `GET /readyz`, `ERR_HEALTH_LISTEN_INVALID`, `ERR_HEALTH_LISTEN_UNAVAILABLE`.
- `applications: [{ path, needs }]` in `telo needs report`.

Control plane:

- Unit `apps/control-plane` (Sustainable Use), image `telorun/control-plane`.
- Release group `control-plane`: `apps/control-plane` and `apps/deploy-agent`.
- `https://telo.sh/control-plane.sh <domain | IP address>` (an IP address means no domain) with `--bundle`, `--behind-proxy[=<address:port>|off]`, `--trusted-proxies <CIDR,…>` and `--ca <file>`, `https://telo.sh/compose.yaml`, the air-gapped `telo-control-plane-<version>-linux-<arch>.tar`; `/opt/telo-control-plane` (`.env`, `releases/<version>/`, `current`), `/var/lib/telo-control-plane`. A release's files are `control-plane.sh`, `compose.yaml`, `deploy-agent.sh` and the host command `telo-control-plane`, which `/usr/local/bin/telo-control-plane` links to through `current`.
- On the machine, `telo-control-plane sign-in | upgrade [--bundle <file>] | backup --output <file> | restore --input <file> | tokens create|list|revoke | ca set --input <file>|show|unset | uninstall [--purge] [--yes]` (`uninstall` removes every application, on the other machines enrolled here first, then this one's; with `--purge` also every machine's volumes and identity), and the hidden `targets create-local`, `targets teardown [--purge | --list]` (every other machine asked to tear down and waited for; `--list` names them), `release fetch|activate`, `uninstall --into <dir> [--purge]` its one-shot container runs, and `release import --bundle <file|->`.
- Bounds `DRAIN_MOVES` (4 environments a drain moves at once) and `BASE_DOMAINS` (16 a target holds).
- Bounds `TEARDOWN_WAIT` (10 min) and `TEARDOWN_SILENCE` (60 s): how long `uninstall` and `telo deploy targets delete` follow machines that answer, and how long one that does not may stay silent.
- `TELO_CONTROL_PLANE_` + `PUBLIC_URL`, `STATE_DIR`, `DATABASE_URL`, `BLOB_URL`, `BACKUP_URL`, `ENCRYPTION_KEY`, `ENCRYPTION_KEY_FILE`, `CACHE_MAX_BYTES`, `TRUSTED_PROXIES`, all optional.
- `/v2/…` (the read half of the registry API), `/agent/v1/*`, `/healthz`.
- Start refusals `state_in_use`, `store_moved`, `schema_newer`, `encryption_key_required`, `encryption_key_mismatch`.

Deploy protocol:

- `@telorun/deploy-protocol` (MIT, published): README specification, `deploy-protocol-schema.json`, vectors, a conformance runner (`telo-deploy-conformance <address>`, `@telorun/deploy-protocol/conformance`), a ten-request fixture host (`@telorun/deploy-protocol/fixture-host`).
- `GET /.well-known/telo-deploy[/<path>]`: `protocol: "telo-deploy"`, `address`, `generations`, `name`, `version`, `features`, `versionTypes`, `authorization`.
- Required: `access`; `lookup`; `projects`; `projects/{p}/stages`; `projects/{p}/apps`; `environments/{e}`; `environments/{e}/deployments` GET and POST; `deployments/{d}`.
- Advertised features: `projects.create`, `stages.create`, `stages.order`, `stages.protected`, `apps.create`, `archives`, `teloVersions`, `variables`, `variables.erase`, `needs`, `events`, `logs`, `cancel`, `promote`, `rollback`, `redeploy`, `restart`, `suspend`, `scale`, `resources`, `restore`, `purge`, `volumes`, `volumes.move`, `addresses`, `domains`, `baseDomains`, `targets`, `tokens`, `trusts`, `defaultPlacement`, `placements.subscription`, `deploymentState`, `audit`.
- Roles `viewer`, `deployer`, `admin`; token prefixes `tdt_` (deploy), `tet_` (enrollment), `tsc_` (sign-in code).
- On an environment, `configurationChanged` with the changed names; on a deployment, `provenance: { repository?, commit?, path?, dirty?, gitIgnoredFiles? }`.
- Version: `{ type: archive, digest }` or `{ type: oci, version, ref?, integrity? }`. Runtime: `{ telo, kernel?, artifacts }`.
- `AddressError` `{ code, message, detail }`: `error` on an address, on each of its domains and on its wanted rollout.
- Feature `targets.drain`: `PUT targets/{target}/drain` (`drainTarget`, body `SetDrain { toTargetId? }`, 200 `Target`, refuses `placement_required`), `DELETE targets/{target}/drain` (`undrainTarget`, 200 `Target`), `GET targets/{target}/environments` (`listTargetEnvironments`: `cursor`, `limit`, `deleted`; `TargetEnvironmentPage` of `TargetEnvironment { environment, project, app, stage, move }`, `TargetMove { status: waiting|moving|moved|blocked, deployment, error }`); `Target.drain` (`TargetDrain { toTargetId, startedAt, startedBy, remaining, moving, blocked }` or null); `Deployment.placement`; trigger `drain`.
- Under `targets.drain`: `GET targets/{target}/forwards` (`listForwards`: `cursor`, `limit`; `ForwardPage` of `Forward { environmentId, project, app, stage, address, record, resolvesHere, checkedAt, error }`, `error` an `AddressError` or null) and `Target.forwarding` (addresses it still forwards — what `listForwards` lists — each until it has led elsewhere for longer than its longest TTL plus 30 s). `telo deploy targets list` shows `forwarding`; `targets drain` and `targets show` name each record to change with the addresses it leads; `targets delete` names each address `listForwards` lists before it asks.
- `Target.deletedAt`; refusal `target_hosts_control_plane` (409). `deleteTarget` answers 202 `Target` with `deletedAt` set and the target goes when its machine says it removed everything; one with no agent goes at once; a deleted target is reached only by `getTarget`, `listTargets`, `deleteTarget` and `revokeAgent`, which removes it at once.
- A `github` trust's `claims` gain `repository_id` and `repository_owner_id`, and `repository` as GitHub spells it, at its first use: its repository is named without regard to case and bound to those ids from then on.

Agent:

- `telo-deploy-agent-protocol` (a Sustainable Use crate, private): `enroll`, `desired`, `observed`, `log-batches`, `archives/{digest}`, `closures/{key}`, `deploy-agent.sh`, `images/deploy-agent`; the `prepare` grant.
- `GET /agent/v1/deploy-agent.sh` (no credential): the `deploy-agent.sh` of the control plane's own release, verified against its signature. `GET /agent/v1/images/deploy-agent?platform=linux/<arch>` (the enrollment token or the agent's credential): that release's agent image for the platform, as an archive `docker load` reads; one the control plane neither holds nor can fetch is 404 `not_found` naming `sudo telo-control-plane upgrade --bundle telo-control-plane-<version>-linux-<arch>.tar`. The enrollment's command: `curl -fsSL[k] https://<address>/agent/v1/deploy-agent.sh -o deploy-agent.sh && echo '<sha256>  deploy-agent.sh' | sha256sum -c - && sudo sh deploy-agent.sh`, `-k` only where a private authority vouches for the address.
- Unit `apps/deploy-agent` (Sustainable Use); image `telorun/deploy-agent`; the release roles `deploy-proxy` (the official Caddy image) and `acme-client` (the official lego image), pinned by digest; driver `docker`, shown as **Docker**; `deploy-agent.sh`, served by the control plane at `/agent/v1/deploy-agent.sh`, with `--behind-proxy` and `--trusted-proxies`, taking the agent's image from the control plane by the authority the enrollment token pins.
- `telo-deploy-agent run`, `status [--json]`, `teardown [--purge] [--yes]` (where an agent runs it is handed to it over `/var/lib/telo-deploy-agent/teardown.sock`, and the agent then ends and removes its own container; where no `identity.json` is left it locks and makes nothing, removes with `--purge` a lock or socket left behind, prints ``Nothing of the agent's is in `/var/lib/telo-deploy-agent`: there is nothing to remove.`` and exits 0), and the hidden `relay` and `teardown --after <container> --directory <path>` (what finishes a purge outside the agent's container).
- Container `telo-deploy-agent-teardown`: started by an agent tearing down with purge, from its own image, to remove the agent's container, then `/var/lib/telo-deploy-agent` once empty, then itself; it stays, naming what is left, where the directory holds what is not the agent's.
- Agent wire members `Desired.teardown` (`{ purge }` or null, on every answer: remove everything the control plane put on the machine, the agent included) and `Observed.teardown` (`{ purge }` on the report saying it is done, else null).
- `TELO_DEPLOY_AGENT_TOKEN`, `TELO_DEPLOY_AGENT_TOKEN_FILE`, `TELO_DEPLOY_AGENT_CONFIG`; optional `/etc/telo-deploy-agent/config.yaml` with its JSON Schema: `proxy: { behind: { listen, trustedProxies }, memoryMiB, acme: { directory, email, caFile }, certificates }`, `network: { pool }`, `limits: { memoryMiB, instance, preparation, grants }`, `update`.
- `/var/lib/telo-deploy-agent`, labels `deploy.telo.run/*`, `/.well-known/telo-ca.pem`, refusal `machine_in_use`.
- Agent wire members `Deployment.version` (what the closure is prepared from), `ClosureReference.missing` (the control plane holds no bytes for it), `controlPlaneSealingKey` on the desired state, and `HeldDeployment.contract` (the closure's `closure.json` contract, beside the deployment as received and its inputs sealed to the control plane).
- Agent wire members `Deployment.provenance` and `Deployment.origin` (the deploy protocol's `Provenance` and `Origin` the control plane recorded, null where none; carried and echoed in what an agent holds, never read by it).
- `GET /agent/v1/desired?after=<cursor>`: the desired state as a paged change log — the items changed after the cursor, in the order they changed, or a listing from the start. Answer members `Desired.cursor` (what the next `after` names; a revision when nothing more follows), `Desired.more`, `Desired.listing` (`{ complete }` for an answer of a listing), `Desired.removed` (`{ kind, id }`, kind `environment | volume | preparation | logTail | check`); every answer carries the head. Bounds `DESIRED_ITEMS` (1000 items and removals an answer), `DESIRED_ITEM_BYTES` (5 MiB an item), `DEPLOYMENT_BYTES` (3 MiB a deployment, sealed values included), `DESIRED_BYTES` (6 MiB an answer). A control plane holds a deployment, as it is sent with its values sealed, to `DEPLOYMENT_BYTES` and the agent's own reader before it publishes it — past a bound it fails `capacity_exceeded`, otherwise `apply_failed` — and every item it keeps to the agent's reader and `DESIRED_ITEM_BYTES`.
- Agent wire desired item kind `forward` (`Desired.forwards`, `removed.kind` `forward`): `{ state: present, environmentId, generation, edge: { url, ca }, routes: [ForwardRoute { at, to, certificate }] }` or `{ state: absent, environmentId, generation }`; observed `forwards: [{ environmentId, generation, relation, state: forwarding | refused, from, message }]`; `Route.forwardedFrom` (IP addresses, at most 16, empty normally) and `Route.certificateAttempt` (0 normally, only rises: try the certificate again now); `Facts.edge` (`{ url, ca }` or null); `AbsentEnvironment.movedToTargetId`, echoed as `ObservedEnvironment.movedToTargetId`; the edge's `GET /.well-known/telo-peer-address` (the address a request came from, to whoever names the edge's own address as the host). Bounds `OBSERVED_BYTES` 13 MiB, `DESIRED_BYTES` 6 MiB, `DESIRED_ITEM_BYTES` 5 MiB; agent bound `FORWARD_PROBE_SECONDS` (30 s).
- Target check `moved_environment`: an environment the store restored binds to the target, whose agent says it runs on another target that has not reported it since.
- Agent wire volume copies: `PresentVolume.copy` (`{ id, role: send | receive, round, final }` or null; `role` and `final` strict); `ObservedVolume.copy` (`{ id, round, sentChunk, appliedChunk, complete }` or null) and `usedMiB` measured by a copy; `PUT` and `GET /agent/v1/volume-copies/{copy}/chunks/{n}` (`Content-Digest: sha-256=:…:`; 412 `version_mismatch` with `currentVersion`, 503 `overloaded` past the window, 204 after a 25 s hold); media type `application/vnd.telo.volume-copy.v1.tar+gzip` (one gzip member of one ustar archive with PAX headers; entries `volume/<path>` and `copy/end`; PAX `TELO.offset`, `TELO.size`, `TELO.removed`); bounds `VOLUME_COPY_CHUNK_BYTES` (64 MiB), `VOLUME_COPY_CHUNK_UNPACKED_BYTES` (1 GiB), `VOLUME_COPY_BLOCK_BYTES` (64 KiB), `VOLUME_COPY_WINDOW` (4), `VOLUME_COPY_DISK_SPARE_PERCENT` (10); control plane bounds `VOLUME_COPY_CONVERGED_SECONDS` (10) and `VOLUME_COPY_ROUNDS` (8).
- Agent wire trigger `drain` (a deployment's `trigger` is the deploy protocol's word, provenance only); a held deployment's `trigger` in a report is any word of `a-z`, `0-9` and `_`, `a-z` first, 1 to 64 long, the one word a report carries open.
- `POST /agent/v1/observed`: a delta of what changed since the last answered report, at most `OBSERVED_ITEMS` (1000) items and `OBSERVED_BYTES` (13 MiB), with marked full passes: `Observed.completeSince`, `ObservedResponse.resendAll`; `ObservedEnvironment.names` on every entry, `held` on an `ahead` or `unlisted` one; `PREPARATION_DIAGNOSTICS_BYTES` (1 MiB of a preparation's diagnostics and refusals together).

Codes (an open set):

- Refusals: `stage_required`, `insufficient_role`, `slug_taken`, `app_source_mismatch`, `placement_required`, `environment_suspended`, `environment_exists`, `target_hosts_control_plane`, `current_deployment_missing`, `rollback_candidate_missing`, `promotion_source_invalid`, `source_deployment_changed`, `deployment_not_cancelable`, `recorded_value_erased`, `variable_reserved`, `variable_name_invalid`, `address_in_use`, `base_domain_in_use`, `domain_not_assignable`, `volume_attached`, `archive_missing`, `archive_digest_mismatch`, `archive_too_large`, `version_unavailable`, `version_type_unsupported`, `telo_version_required`, `telo_version_unsupported`, `feature_unsupported`, `version_mismatch`, `idempotency_key_required`, `idempotency_key_reused`, `storage_full`, `release_signature_invalid`, `release_older`, `validation_failed`, `unauthorized`, `not_found`, `precondition_required`, `rate_limited`, `overloaded`, `internal_error`.
- Outcomes: `inputs_missing`, `inputs_invalid`, `preparer_missing`, `preparation_failed`, `target_unreachable`, `agent_unsupported`, `apply_failed`, `storage_unavailable`, `storage_single_writer`, `volume_need_renamed`, `capacity_exceeded`, `rollout_failed`, `rollout_timeout`, `instance_start_failed`, `routing_unavailable`, `public_url_unreachable`, `import_unreachable`, `telo_release_unavailable`.

Docs: `docs/deploy/self-hosting.md`, `docs/deploy/from-ci.md`.

**Changed**

- Reading `oci://` asks a named mirror first; `telo run oci://…` from a warmed cache reads no registry.
- `telo install` also warms child applications and stages the `sources:` of local modules.
- `PUT /agent/v1/closures/{key}`: the fencing token is required only for a preparation's key; without one an agent stores a closure its deployments or retained versions name and the control plane marks missing.
- `telo needs --help` points at `telo deploy needs`.
- `telo deploy targets update --default-base-domain` (`UpdateTarget.defaultBaseDomain`): the base domain environments without one are given; an environment keeps its own while a target has it, so no address moves. A target holds at most 16 base domains.
- `createDomain` checks the domain before it answers (its `lastCheck` may already be `verified`, `record_missing` or `dns_unavailable`; one proven already is answered verified and assigned). `connectDomain` and `Address.dnsRecord` answer one record set: `CNAME <label>.<base domain>` where the environment has a base domain and the domain is no zone's apex; A / AAAA at an apex (noted with the ALIAS / ANAME that follows the app) or with no base domain; both, each with its note, until a check tells whether it is an apex.
- `listPlacements`, `listProjectPlacements`, `DefaultPlacement.usable`: a drained target is not offered.
- `docs/guides/workspaces.md`, `docs/guides/providing-needs.md`, `docs/deploy/docker.md`, `docs/deploy/overview.md`, `docs/deploy/production.md`, `docs/reference/environment-variables.md`.

**Removed**

- `TELO_NPM_CACHE_DIR`: the per-user remote cache holds what it named.
- `https://telo.sh/deploy-agent.sh`: the control plane serves the agent's install itself.

## Solution

### What a person types

On a machine with Docker, then on a laptop:

```
curl -fsSL https://telo.sh/control-plane.sh | sudo sh -s -- apps.example.com
telo auth login tsc_9k2…                 # the single-use line the install printed
telo deploy ./apps/shop                  # offers to create what is missing, asks for required inputs
```

Three commands, no file edited, nothing committed, no id copied. Behind a proxy of your own: the same, with `--behind-proxy`, and one rule in that proxy. The app runs in the stage `production`, the project's only one, and no command needs to name it:

```
telo deploy logs shop --follow
telo deploy variables set shop STRIPE_KEY            # hidden prompt, then "Redeploy production now?"
telo deploy rollback shop
telo deploy domains add shop shop.example.com
```

Adding a staging stage later, and making it the default, after which only production is named:

```
telo deploy stages create staging
telo deploy stages default staging
telo deploy ./apps/shop                              # staging
telo deploy logs shop                                # staging
telo deploy logs shop -s production
telo deploy promote shop production                  # what staging runs, with production's values
telo deploy rollback shop -s production
```

A second machine, and an upgrade of everything:

```
telo deploy targets enroll eu-1 --base-domain eu.example.com
sudo telo-control-plane upgrade                      # on the control plane's machine
```

### The app and the stage

What `telo deploy` deploys is told apart by shape: `.`, `..` or anything holding `/` is a path, `oci://…` a published application. **A bare first word is always a command**, so no app name is reserved and a command added later changes nothing that worked. `telo deploy` alone prints its help; inside an app it is `telo deploy .`. A word that is neither is refused, sends nothing and names the path to deploy or `redeploy`. After a command, the **app** is a name or a path; left out where it is the only operand, it is the Application around the working directory, else the project's only app.

**Which stage.** Without `-s` a command acts on the **default stage**, whether it reads or changes, and prints `shop · staging` first.

- The default is a mark on the project, kept by the control plane, the same for everyone. The first stage ever created gets it, and only `telo deploy stages default <stage>` changes it: creating a stage never does.
- A protected stage cannot be the default, and deleting or protecting the default leaves none. With none, a command without `-s` is `stage_required`, listing the stages, so deleting staging never points a pipeline at production.
- A stage the marker maps to another control plane or project is never the default and is always named.
- `promote` names its destination. Its source is `--from`, else the stage before the destination in its project, else the default.
- A deployment, domain or volume named by id carries its own stage.

**Which control plane and project.** They come from the directory: the marker in a checkout, or what `telo deploy projects link` wrote in any directory. Otherwise they are the only sign-in's only project, or the command is refused listing them.

### The model

Project > **stage** > **app** > environment (one app in one stage; on the wire only). A stage names its placement, such as a **target**: an enrolled machine. These are Telo Cloud's words and one vocabulary everywhere; Cloud's config is **variables**.

The smallest marker, as the first deploy writes it:

```yaml
# telo-workspace.yaml
telo: 0.150.0

deploy:
  controlPlane: https://telo.apps.example.com   # any host of the deploy protocol
  project: prj_7Qk2
```

A full one: an app held back on an older telo, production on Telo Cloud.

```yaml
# telo-workspace.yaml

# The telo version this workspace's applications are deployed on.
telo:                                           # the long form of `telo: 0.150.0`
  version: 0.150.0                              # every app
  overrides:                                    # except these
    apps/worker: 0.149.2
    "oci://ghcr.io/acme/status": 0.149.2

# What `telo run` reads: which files supply values.
env:
  files:
    - .env
    - { name: .env.local, sensitive: true }

# What `telo release` reads. Not needed to deploy.
release:
  ecosystems:
    telo: { registry: oci://ghcr.io/acme }
  units:
    - { path: modules/*, ecosystem: telo }

# What `telo deploy` and Studio read.
deploy:
  controlPlane: https://telo.apps.example.com
  project: prj_7Qk2

  stages:                                       # only where a stage differs
    production:
      controlPlane: https://console.telo.cloud/acme
      project: prj_9aB4
```

Here `apps/worker` and the published status app run 0.149.2 on every stage, and every other app 0.150.0.

Most workspaces need only the smallest one. The apps, the stages and their default, targets, domains, replicas and variables are not in it: they are kept at the control plane. A pull request can change which project or telo a command uses, never what a credential may reach there.

- A `stages` entry only says how that stage differs; the stages themselves are kept at the control plane.
- `project` alone in a stage is another project on the block's control plane. `controlPlane` alone never inherits the block's `project`: a deploy there offers to create it and writes the id, and any other command is `ERR_DEPLOY_PROJECT_REQUIRED`.
- A stage in the marker with its own project hides a stage of that name in the block's project; `stages list` and `status --all-stages` mark it, and `--project` reaches it.

The first `telo deploy` creates the project, the stage (`production`, or the one `-s` names), the app and these marker lines behind one confirmation; CI passes `--create`. The confirmation defaults to yes only when the project itself is new.

**Renames.** The control plane records each app's source path and `metadata.name`. Creating is `app_source_mismatch` when a recorded path is missing from the checkout or the name is another app's; a known path whose name changed is refused too. A terminal offers "same app, moved" or "a new app"; CI needs `--accept-source`, and `--create` never bypasses it. An app deleted and created again is a new one: no inherited data, secret or address.

### What is deployed

Nothing is published. The client builds an **application archive**: the platform-neutral half of what `telo package` carries. It holds the manifests of the application, its child applications and every module reached by a relative import, every file they claim, and their built controllers and browser entries. TypeScript sources, `node_modules`, env files, `.git`, `.telo` and the marker are left out, and files a pinned `sources:` entry fetches are staged by the preparer. A kind only a package manager or crate build can deliver is refused, naming it. Its digest is over paths and contents: one commit, one digest. Limits: 100 MiB compressed, 512 MiB unpacked, 20 000 files.

Files entering the archive must be fixed by the commit, or `--allow-dirty` is recorded on the deployment: tracked and clean, or an installed package fixed by a committed lockfile. Files the repository's own `.gitignore` declares produced are admitted and counted (`gitIgnoredFiles`, printed as `4f2c9a1 + 214 git-ignored files`). Anything else is refused by name and reason: `modified`, `untracked`, `outside_repository`, `submodule_moved`, `lockfile_not_committed`, `lockfile_missing`. A folder without git deploys by content.

**Runtime.** A deployment's telo is the first of:

1. `--telo`
2. the marker: the app's line in `overrides`, else the version
3. the environment's latest deployment, else the app's latest
4. this CLI's version, where `requires.telo` admits it

One commit gives one runtime, whoever deploys it, and that release builds the archive and prepares it. A redeploy or rollback repeats the telo of the deployment it names. The telo is printed: `worker · staging · telo 0.149.2 (telo.overrides)`. To try another telo on one stage, change the line on a branch and deploy that branch there, or pass `--telo`; the other stages keep what they run until deployed or promoted to. Only deploying reads `telo:` in this plan: `telo run`, `telo check` and the editors keep using the telo they run. The Application document declares no version, because a child application runs on its parent's telo and a published one must not fix the runtime of people who did not write it; its floor stays `requires: telo:`.

**Check.** That release runs its full `telo check` before anything is uploaded; an error refuses the deploy with its diagnostics, a warning is printed, and there is no way to skip it. Preparing runs it again, for promoted and published applications too, so no host relies on a client's check, and errors there are `preparation_failed` with the diagnostics and what serves untouched. A release that cannot be obtained is `telo_release_unavailable`, naming where it was looked for.

**Closure.** One per version, runtime and platform, prepared once by an agent holding the `prepare` grant (the installed one; another gets it from an admin), in an isolated container with no secret whose only route is the control plane's mirror. It is stored and pulled by every target, so promoting runs what was tested. Runtime images are pulled by digest through the control plane's registry API, so a second machine needs no internet. **The control plane runs no tenant code.**

### Operations and values

| Operation | Version and runtime | Values |
| --- | --- | --- |
| deploy | named | now |
| promote | the source stage's, as the caller saw it | now, of this stage |
| redeploy | a deployment's, default the current | now |
| rollback | a deployment's, default the previous healthy | as recorded there |
| restart | the current | as recorded there |

- Writing a variable, a need value, a size or a domain never deploys by itself, except that a domain which becomes a need's address is a rollout (trigger `addresses`). `--redeploy`, or the prompt, applies the rest. All values of one command are one atomic change with a revision.
- A value is secret when its author said so or the contract declares it, and is never listed. A leaked one is erased from every recorded deployment with `--erase-recorded`; a rollback needing it is `recorded_value_erased`, naming the redeploy that works.
- Every request creating a deployment carries an `Idempotency-Key`, so a retry yields one. One deployment runs per environment; a newer one replaces a queued one.
- Address needs, directories and generated keys are supplied by the host. Other need values are a resource of their own; a variable never supplies a need (`variable_reserved`).
- Each durable-directory need is a volume that can be listed, moved to a renamed need (`volume_need_renamed` until it is) and deleted. More than one replica beside a `single-writer` directory is `storage_single_writer`.
- `replicas` belongs to the environment and changes in place.
- Deleting stops the app and releases its addresses. Its data, values and history can be restored for 30 days; `--purge` destroys them now.
- Each environment has its own random secret seed. Values are sealed with keys wrapped by the control plane's encryption key, which can be rotated without changing any application's secrets.
- Never collected: what serves, what an unfinished deployment needs, and each environment's previous healthy version. Beyond that, the 20 newest healthy versions within a storage budget.

### Promoting

A promotion runs exactly what the source stage runs, telo included, and prints it. A version bump merged since does not reach production this way, and `--telo` overrides it: the archive is then prepared and checked again for that version.

**Between control planes.** The client copies the archive, by digest and streamed, and the destination makes an ordinary deployment with an unverified `origin`. Values, variables and credentials never cross, the closure is prepared anew, and an `oci://` version is only named. Reading an archive needs `deployer` at the source. An app missing there is created behind the same confirmation as a first deploy. `TELO_DEPLOY_TOKEN` may hold several tokens, each sent only to its own address.

### Status

Changing the marker or the code changes nothing that runs; a stage takes it at its next deploy. `telo deploy status` says which stages are behind, in code, in telo and in values saved but not deployed:

```
$ telo deploy status shop --all-stages
shop · workspace: commit 4f2c9a1, telo 0.151.0

STAGE                  RUNS                       STATE
staging (default)      4f2c9a1, telo 0.151.0      up to date
production             b81d033, telo 0.150.0      behind
                         code   3 commits
                         telo   0.150.0 -> 0.151.0
                         values STRIPE_KEY saved, not deployed

production: telo deploy promote shop production
            telo deploy redeploy shop -s production    applies the saved value
```

- It compares with the checkout: the commit recorded on the deployment and the telo the marker gives, which is what `telo deploy` would change. `ahead` is a deployed commit newer than the checkout, `different` one that neither contains the other.
- A commit that is missing, or that a shallow clone does not have, compares archive digests and says only the same or different content, naming the commit the clone lacks; with no digest to compare it is `unknown`. So does a deployment recorded dirty, which is never behind or ahead.
- An `oci://` app compares its reference and digest. With no checkout each stage is compared with the one before it.
- `--exit-code` exits `1` when a stage is behind. `-o json` carries the same facts. The comparison is the client's; the control plane only reports what it recorded.

### Addresses

Each environment has a label, `<app>-<stage>-<6 random>`, at most 24 characters, fixed for its life and never reused. Its main public need is `https://<label>.<base domain>`, every other `https://<label>--<need>.<base domain>`.

- **No domain:** a port per public need under the machine's own CA; the guide says apps there share cookies.
- **One domain:** the install's argument and one wildcard DNS record. The control plane answers at `telo.<domain>`. Base domains belong to targets; another machine names its own at `enroll`.
- **Custom domain:** `telo deploy domains add` checks the domain as it is added, shows the one record set that leads to it — a CNAME to the app's own host, A / AAAA at a zone's apex, both while the DNS cannot tell — verifies it, assigns it and rolls out, also after the CLI has gone. `--extra` attaches a further domain to a need declaring `customDomains`, without a restart. Wildcards need DNS-01 or a provided certificate. Every other host gets its own certificate, which Let's Encrypt limits to 50 new ones a week per registered domain; a wildcard certificate for the base domain removes the limit.
- **Behind your own proxy:** one rule, `*.<domain>` to the machine's plain-HTTP address with `Host` kept; certificates are your proxy's. Nothing changes there for a deploy, an app or a need; a custom domain is added there too. Needs a domain.
- An address that is not routed, or is routed without a valid certificate, carries `error: { code, message, detail }` (`routing_unavailable`, `public_url_unreachable`) on the address, its domains and its wanted rollout. `public_url_unreachable` never ends a deployment: the app serves and DNS may come later. Behind your own proxy nobody looks from outside, so it is never said.

### Credentials

- A token is made by an admin or on the host, has a role (`viewer`, `deployer`, `admin`) and may be limited to projects and stages. A protected stage needs `admin` or a token naming it. It is stored hashed and dies after 90 days unused, or at `--expires`.
- It carries its own address and CA fingerprint and is sent only there: `TELO_DEPLOY_TOKEN` is the one variable CI needs, and an edited marker in a pull request cannot collect it.
- A GitHub Actions job needs no secret (`telo deploy trusts add github`); any OIDC issuer works the same way, air-gapped ones included. The identity token's audience is the control plane's address, so a control plane moved to another address accepts tokens for the new one with no trust changed.
- A sign-in code is made on the host, works once, for 15 minutes.
- An enrollment token is single-use and lasts 15 minutes. The install script reads it from the terminal, hidden, so no process list shows it.

### Control plane

One Rust process kept small in memory, or several replicas that share everything through a store seam: SQLite and a directory by default, PostgreSQL by `DATABASE_URL`. S3 is optional. An empty PostgreSQL is filled from the live SQLite store. Nothing is agreed in process memory; work is claimed by leases with a fencing token. Behind the machine's proxy it listens on a Unix socket and publishes no port.

It serves the registry read API as a mirror (never anonymous), so what was fetched once works offline; the rest is `import_unreachable` or `telo_release_unavailable`. It backs its store up daily and before each schema change. `backup` runs while serving and leaves out application volumes, whose directories `telo deploy volumes list` prints. A restored control plane adopts what the agents run and rolls nothing back: each agent reports the deployment it holds as it received it, its values sealed to the control plane's own key and the contract of its closure, and the store records it with those values and sends it on as any deployment, in place. The environment's values become those of what runs, except a name set or unset since the restore; an adopted deployment whose stored closure declares otherwise is shown as orphaned. The agent sends back each closure the store lacks, so a rollback, or a redeploy on the same runtime and platform, needs only the stored closure; what must be prepared needs its archive.

### Agent and proxy

The agent connects outward only and reads desired state: it runs what the control plane says should run, reports what does, and keeps it true from its own ledger (`0600`) every 30 s, with or without the control plane. Absence never removes anything. Inputs are sealed to it. Two ports, Driver and Ledger, keep the contract free of containers. It is one Rust executable holding every driver, kept small in memory, and starts nothing per application.

- **Settings** are the target's, set with `targets update`, validated against what the driver reports. The optional `config.yaml` holds `limits` the control plane cannot exceed, each at the path of the setting it caps, and machine secrets. Nothing is required.
- **Draining.** `telo deploy targets drain eu-1 --to eu-2` lands nothing new on eu-1 — every stage and the default placement naming it name eu-2 — and moves each application there, at most four at once, by a deployment of what it runs with its recorded values (trigger `drain`), eu-2's instances healthy before eu-1 runs it no more; one running nothing moves at once, or once its volumes are copied; applications without volumes move first. A failed move leaves it serving on eu-1, blocked until the drain is run again. An application keeps the base domain it was first given wherever it runs, and eu-1's base domains become eu-2's once nothing is left, so no address changes; a custom domain's record is a CNAME to the application's host, A / AAAA only at a zone's apex. `undrain` stops it, keeping what moved: every move not yet cut over — eu-1 not yet told to stop it for its volumes' final round, nor its forward given the routes — is canceled and the app serves on eu-1; one past that finishes. **An application with addresses is moved make-before-break**: eu-1 is asked first only whether it reaches eu-2's edge (`https://<eu-2's address>` under eu-2's own authority, or eu-2's listener behind a proxy) and says the address eu-2 saw it come from, which eu-2 then believes `X-Forwarded-For` from for those addresses; once eu-2's instances are healthy eu-1's forward is given the routes, a forward answering at the application's own address on eu-1 every request but one from a peer the application's own route there believes (`forwardedFrom`), which eu-1 answers itself — so an application moved back to a machine still forwarding it is never handed back and forth — and the move ends — eu-1 sent the app absent — only when eu-1 says it forwards them all. eu-2 with no edge or one on loopback blocks the move `routing_unavailable` naming the listener and `--behind-proxy=<address:port>`; eu-1 that cannot reach it fails the move the same way, the app serving on eu-1 throughout. A forward leads to wherever the app runs now; the control plane asks its own DNS where each forwarded name leads every 30 s, tries the certificate on eu-2 again at once the first time a name leads there, and lets go of a name once it has led away from eu-1 for its longest time to live plus 30 s; a port of the machine is forwarded until eu-1 is deleted. `targets drain` names each record to change with the addresses it leads, `targets list` shows `forwarding`, which counts every address `listForwards` lists, one already leading elsewhere until it is let go. A store restored from a backup older than a move adopts the app on the machine whose agent holds it, its placement following, where the machine it moved from does not hold it; the machine it moved from saying it runs elsewhere (`movedToTargetId`) deletes nothing — the app keeps its addresses, check `moved_environment` names where — until that machine reports it, it is deployed again or it is deleted, and what is sent after is above every generation an agent reported. **An application's volumes move with it** (pre-copy live migration): (1) at the move's record eu-1 is sent each volume with `copy { send, round 1 }`; once every sender measured its volume (`usedMiB`), eu-2's room is checked — each copy toward eu-2, this move's own included, needs what its sender measured less what its receiver holds (`usedMiB`, none before it reports); eu-2's free disk less what the other copies need and 10 % of its disk (`VOLUME_COPY_DISK_SPARE_PERCENT`) must hold what this move's copies need, else the move is blocked `storage_unavailable` naming every number — and eu-2 is sent `copy { receive, round 1 }`; (2) round 1 verified and eu-1's forward reaching eu-2's edge, the move is put in place: eu-2 holds the app, its routes leading to its service address with `holdSeconds` from the first load, waiting for its volumes and reporting `progressing`; rounds go on, each a delta against the round the receiver verified, until one takes at most `VOLUME_COPY_CONVERGED_SECONDS` (10 s), one is no shorter than the one before, or `VOLUME_COPY_ROUNDS` (8) were asked (counted by `rounds_asked`, never by the round's number; a forced cut-over, recorded as an event of the move); (3) every copy converged and eu-2 holding the app with every route in force, one transaction writes the forward's routes and a final round on both sides (`final: true`), the room checked again by the same rule, so only what eu-2 does not hold yet counts; (4) eu-1 forwarding, it is sent the app absent (`movedToTargetId` eu-2), and sends the final round once nothing mounting the volume runs; (5) eu-2 starts the app as soon as that round is verified, its requests held from when the final round was read until its address has led to an instance that listens for the edge's retry window (Caddy's retry pause and dial timeout, 1.1 s), `startSeconds` counting from the instance's start; (6) healthy, one transaction binds the app and its volumes to eu-2, eu-2's copies end and eu-1's volumes are sent absent. A move that fails before (4) leaves eu-1 serving on its own data, eu-2's copies sent absent; after (4), eu-2's final round not verified, eu-1 serves again on its data as it stopped; verified, what eu-2 wrote is copied back (the same copy, the other way, a delta against the final round) while eu-1 holds the app present and waiting — one transaction sends eu-1 the app with the deployment it served before the move, its volume naming the copy back's final receive round, and its forward absent, so its addresses answer and requests are held up to `holdSeconds` — and eu-1 starts it once it verified the round, the copy back's last transaction clearing eu-1's copy and sending eu-2's volumes absent; eu-2 silent for `TARGET_GONE_SECONDS` has eu-1's copy cleared alone, eu-1 starting on its data as it stopped, the move's event saying what was not brought back. An application running nothing moves its volumes the same way, its one round final, and its binding — with every volume of it, one no agent ever heard of included — once they are verified. Undrain or a superseding deployment discards copies not past (4). Deleting a volume, or purging its application, ends every copy of it on its way and sends every machine holding it absent; a move whose volumes all went carries on as one without. The move's events tell the first round's progress (`Copying volume data, 1.2 of 8.0 GiB.`), a receiver counting what its volume holds as each entry changes it and refusing for good, before it writes it, a file that would make the volume hold more than its disk (`storage_unavailable`, naming the path and both numbers); no file's offset or size in a chunk reaches 2^63. An agent's walk of a volume holds at most 1 MiB of the entries it read, sorting a larger directory on disk. **A restore older than a move with volumes** judges each environment with the volumes it mounts, by what machines report now: eu-2 holding the app started there with every mounted volume adopts it there with them, each bound to eu-2 above the generation it holds; eu-2 holding a mounted volume still being received with nothing of the app started leaves the app on eu-1, sent present above what eu-1 said, and eu-2 is sent the app and those volumes absent; eu-2's app started and failed — instances reported, or a failed deployment with every mounted volume's round received whole, since a failed rollout ends what it started — has its volumes copied back first; eu-2's deployment on its way is waited for; a volume eu-1 says it deleted is never sent present there again, nor anywhere else: it is kept `failing`, mounted by nothing — every deployment and resume of the app is refused `storage_unavailable`, a drain's move blocked, the refusal naming both machines and `telo deploy volumes delete` — until eu-2 reports the app held with it (adopted there under the same id), eu-1 runs a deployment not mounting it (it goes), the app is deleted, or it is deleted by hand, attached or not, its need then starting empty; until judged, eu-2's volumes are recorded with the copy they hold and not shown as `orphaned_volume`. An application the restored store holds deleted is bound where its volumes are: a volume eu-1 reports absent ahead is bound to the one machine reporting it held with no copy on its way (its record kept until one does), the application following once none of its volumes is left on eu-1; eu-1 holding it, another machine's copy is an orphan. **A restore taken during a copy** moves every live copy's round and chunk numbering 1 000 000 ahead (fencing tokens) and sends both sides their items again; a side reporting its volume ahead or unlisted, whichever side, is sent it above that; a sender whose `PUT` is refused 412 after a chunk of the same attempt was stored begins the round again from its first chunk above the highest stored, and moves its base only when asked the round after one it sent whole, so no number is reused and no partly applied round is taken for whole; a copy taken back after a restore asks the round above both the store's and the reported one moved as far.
- **Teardown.** Deleting a target, or uninstalling the control plane, asks each machine's agent to remove everything the control plane put there; it keeps that in its ledger before anything else, finishes it after a kill, reports it once, then forgets — with purge its identity and volumes too; without it keeping exactly `identity.json`, `ca/`, `release-keys.dsse.json` and `volumes/` — and removes its own container, except on the control plane's machine, which `uninstall` removes last. `telo-deploy-agent teardown` on a machine does the same without the control plane, handed to the agent that runs, and is safe to run again: with no identity left it takes no lock, makes nothing and exits 0. A target is deleted only with nothing on it, never the control plane's own, and goes when its agent says it is done, when it is revoked, or 180 days on.
- **Upgrade.** The agent moves itself only to the control plane's release, after verifying Telo's release signature, never backwards, and restores its build if it cannot sync. `update: manual` opts out. Agents one generation behind are served for 180 days.
- **Rollout.** Healthy is `/readyz` answering 200, the main port accepting connections, and both holding for 10 s. One instance at a time, plus one. Timeouts (start 300 s, drain 10 s, stop 60 s) are settings of the environment. An exit before healthy is `rollout_failed`, whose sentence says when the application finished by itself. A `single-writer` directory means a brief stop, its requests held up to 30 s. A new version of an app whose addresses are routed already changes nothing of the proxy: the agent moves where the environment's one address leads, for new connections only. So a rollout, a restart or a scaling cuts no request, connection, stream or WebSocket of another application, and opens none to an instance that is leaving. Adding or removing an address, suspending, resuming, or another certificate file loads the proxy's configuration — Caddy's in-place graceful load, the only reconfiguration, which starts new servers on new listeners and shuts the old ones down — waiting up to 30 s for requests another app holds. Every request the proxy has begun reading, every stream and every WebSocket goes on, and HTTP/2 clients are told to open a new connection for what they had not sent; idle HTTP/1.1 connections are closed, and a connection opened at that instant may be closed or reset before its request was read — a request no instance received, which a client may send again whatever its method; no setting of Caddy's changes this, so routine changes stay out of the configuration. A request still held after the wait is answered 502. A WebSocket is closed at the earliest 24 h after a later load. Running nothing is `suspended`, and only that: `replicas` is at least 1.
- **Docker.** A network per application, with addresses that stay the same across restarts, uid 1000, no capabilities, read-only root, `/tmp` as the only other writable place, 100 MiB of logs, 512 MiB and one CPU by default. Memory is admitted, not overcommitted, with room for one rollout. Link-local and the control plane's networks are closed to applications. Engine API 1.45+ on Linux; what `check` finds missing is refused by name, not by product.
- **The proxy** is the official Caddy image, unmodified and pinned by digest in the signed release, with 256 MiB of memory at most. It is alone on 80 and 443, or with `--behind-proxy` on one plain-HTTP address behind yours, and runs only where something is routed. The agent configures it over a Unix socket; it resumes its last configuration by itself. Another Caddy starts beside it and takes the ports; the earlier one then listens on nothing, and is stopped 60 s later with what is still open on it. It obtains a certificate per host (HTTP-01, TLS-ALPN-01, or the machine's own CA); wildcards come from a provided file or by DNS-01, for which the agent runs the official lego image. It also serves the control plane's own address. Every request it sends an instance carries one `X-Forwarded-For` entry, the client's address it determined — directly, through a forward or behind the operator's proxy — so an application trusts one hop.

### Readiness

The host sets `TELO_HOST_HEALTH_LISTEN=<host>:<port>`, hidden from controllers like every host value. The root kernel listens there before load and answers `GET /readyz`: `503` while starting or stopping, `200` once its boot targets have run, so an application with no port is truthfully ready. The Rust kernel implements it or refuses the value.

### Offline applications

`TELO_OCI_MIRRORS` is a list of `<registry>=<mirror>,<mirror>[,direct]`, where `*` matches any registry. The next entry is tried on `404` and `410` only, and without `direct` nothing but the mirrors is asked, so an air gap never reaches out. Read from the real environment only, by both kernels, for pulls only. Stock registries work as mirrors. Pins are verified as ever, and the pin is the identity; a mirror appears only in failure text.

### Telo Cloud

One published protocol, implemented by the control plane now and by Telo Cloud later. Every deploy feature of Cloud's current API has a place in its first generation, and no protocol change is needed when Cloud moves. Optional parts are advertised features, so a minimal host implements ten requests. Cloud's account level is the tenant path of its address. Hosting tiers, repositories, publications, members and billing stay outside. An unadvertised feature is refused before anything is sent.

### Versioning

Responses and events are open: clients ignore what they do not know. Requests are closed. A new request member is sent only when a feature advertises it, and a break is a new generation, served beside the previous one for 180 days. Both protocols follow this rule.

### Bookkeeping

`packages/deploy-protocol` and `packages/http-transport` join the MIT list. Releases gain signing, and `THIRD_PARTY_NOTICES` for the pinned images. Fragments, docker anchors, release scan, nested guides, primer, CLI reference. The ledger gains **Self-hosted deployments** (with its `/for-developers` card), **Deploy from CI** and readiness without a health route, and extends "Offline boot". `cli/rust` owes the commands.

## Decisions

- **"Control plane".** The role a URL plays, true of Telo Cloud too, and still true when it serves Studio and a runner.
- **Everything under `telo deploy`, deployed by path.** Telo's CLI is a runtime's, so a bare `promote` hangs in the air and `telo app` does not say deployed. A bare name as the operand would collide with commands.
- **No separate deploy CLI.** Deploying needs the analyzer to check and the kernel to build, which is `telo` itself; `telo-release` needs neither.
- **A default stage, not a selected one.** A selection makes one line mean different things in two terminals, for a colleague, in CI and in Studio. A required stage argument taxes everyone with one stage.
- **One contract on Cloud's model.** Cloud's API as it stands cannot name an unpublished version, and a second protocol means two vocabularies in one Studio.
- **A client-built archive.** A source archive drops the `node_modules` a controller inlines, so the target cannot build it. Publishing first is refused by `telo publish` for relative imports leaving the application.
- **Prepared once, promoted as is.** Preparing per target resolves packages again on production.
- **SQLite by default.** A database service would be run, backed up and upgraded by every one-machine user for a replica they never asked for.
- **Recorded rollback, current redeploy.** A rollback keeping today's values does not undo a bad variable.
- **Sign-in codes and tokens made on the host.** No first-come setup page.
- **Agents update themselves.** Otherwise every release is a command on every machine.
- **Rust, for memory.** Control plane and agent share the machine with the applications; what they take, applications lose.
- **Stock Caddy.** A proxy of ours is work and security fixes forever. Stock Caddy holds requests, given addresses that do not change; a load of it touches everyone's connections, so a rollout makes none.
- **On by default, and able to sit behind yours.** Every deploy tool for a bare machine ships one; without any, an operator writes a rule per app and loses the switch.
- **Not the runner's backend.** A workspace session breaks every promise of a release.

## Verify

On a fresh VM with only Docker, from a terminal:

- Nothing to a running app in three commands, with no file edited; none of the commands of the one-stage list names a stage. Set a secret, promote, read logs, roll back, add a custom domain, scale, delete, restore.
- Reboot with no network: it serves, and rollback works. Every Compose service stopped under load: no failed request.
- Add a second machine by the printed command and promote to it. Back up, destroy, restore: nothing restarts and nothing is rolled back. With a backup older than a deployment that set a value: status shows that deployment with its commit, `--exit-code` answers as it did before the backup was restored, and `variables list` shows the value; a machine set up again runs it with the value; a rollback to it records no preparation; the next deploy carries the value; no report, log or stored row holds a value in the clear. A value unset after the restore, before the agent reported, stays unset and the next deploy lacks it; one set back to the backup's value keeps it. One target holding 10 000 environments and 50 000 volumes, one environment at 2000 instances and 512 routes, and one deployment at 3 MiB: every report is accepted, every row is written within about 60 reports, an idle report carries no item, and after a restore the first answer asks for a pass, after which the orphans are exactly what the machine holds and what was adopted restarts nothing. The agent is first sent everything within about 62 answers, each one at a time on both sides, and then one change is one answer with one item; an agent kept away through 10 001 removals is sent a listing; a deployment one byte over 3 MiB fails `capacity_exceeded` and publishes nothing. A deployment whose sealed values exceed `/inputs/ciphertext`'s bound (1 500 000 characters) while the whole is under `DEPLOYMENT_BYTES` fails `capacity_exceeded` naming `/inputs/ciphertext`; the version before serves and the target's agent keeps reading its desired state. Upgrade from the previous release with the same Caddy: no failed request outside an upload in progress, which the client sends again, and the agents follow. With another Caddy: every connection through the earlier proxy — a request, an upload, a stream, a WebSocket — goes on until it ends or until 60 s after the new proxy took the ports, whichever comes first, and only one still open then is closed; nothing new fails, and at most connections being opened at that instant are reset.
- A machine whose firewall admits only the control plane installs the agent by the printed line, with a domain and with an IP address, reaching no registry and leaving `/etc/docker/daemon.json`, `certs.d` and Docker's logins untouched; a changed script fails its hash; an authority put in place of the token's is refused before the image is read; an arm64 machine joining an air-gapped amd64 control plane is told the bundle command.
- CI with one variable deploys; a GitHub job with no secret deploys its stage and is `insufficient_role` elsewhere; a failed rollout exits `1`.

And:

- An application importing a module with npm dependencies outside its directory deploys. One commit gives one archive digest on Linux and macOS; no source or env file is ever in it.
- Promotion with every registry unreachable succeeds, and the closure digest on both stages of one runtime is equal.
- The marker above: `worker` and the status app run 0.149.2 on both stages, every other app 0.150.0. Promoting to production on Telo Cloud gives the same archive digest, an `origin`, and no source credential in any request to it; killed at every step, one deployment and no partial archive.
- A bump merged after staging's deploy: promoting runs staging's recorded telo, same closure. `--telo` on promote prepares and checks again.
- Merge a telo bump and a code change: `status` shows production behind in both, and setting a variable adds it; after promoting it is up to date. A shallow clone, a dirty deployment and an `oci://` app report as stated; `--exit-code` exits `1` exactly when a stage is behind.
- An error only the pinned telo reports refuses the deploy with no upload; one only another telo reports does not. A promoted archive failing the destination's check leaves production serving.
- `controlPlane` without `project`: nothing is sent to the block's project id on another host.
- Apps named `logs`, `apps` and `promote` are deployed by path, and read, rolled back and deleted by name. `telo deploy` and `telo deploy shop` send nothing. `telo --help` lists exactly one command more than before, `deploy`.
- With staging as the default, no command without `-s` or `promote` touches production. Delete staging's apps, then staging: `telo deploy ./apps/shop` is `stage_required`.
- Rename the directory, the name, then both: refused in CI with and without `--create`, repaired at a terminal with the volume kept.
- A token for one stage is `insufficient_role` on another. A hostile marker receives no credential.
- Control plane and agent killed at every step of a deployment: one effect. Two replicas on PostgreSQL pass the same suite; a second process on one SQLite directory is `state_in_use`.
- Rotate a secret, erase it, roll back: refused. Rotating the encryption key changes no application's value.
- A hostile module being prepared finds no secret and no agent credential. Application A cannot reach B, nor the machine's metadata address.
- A server bound to loopback fails its rollout; a portless worker is ready only when its boot targets have run.
- The conformance runner passes on the control plane, and on a ten-request fixture host that deploys a published app through the released CLI. Every deploy route of Cloud's API has a row in the specification and a vector.
- `TELO_OCI_MIRRORS` with zot, Harbor and `distribution`; altered bytes are refused; one vector set runs on both kernels.
- Memory of the control plane and the agent is measured, idle and under load, on the release images, and reported: targets 16 and 12 MiB idle. Nothing fails on it.
- App A's WebSocket and an endless response survive 50 deploys of app B and the next 30 minutes — the WebSocket by a server of the test's own deployed by the agent behind the real proxy, the endless response by a Telo application streaming SSE deployed with `telo deploy`. While B is deployed 50 times, scaled, and one of its two instances killed: Caddy's configuration is loaded zero times, and no connection or request of A fails — new connections over HTTP/1.1 with TLS, HTTP/2, kept-alive HTTP/1.1. Nor does one of B, except a request in progress past its drain or sent to the instance that was killed. Adding and removing an address under that load, and while a `single-writer` app is replaced: no request that reached an instance fails, no request held less than 30 s fails, and connections closed while being opened are reported. Beside an app that keeps crashing, a new address answers within 30 s of being ready. Removing the agent's table under load: new connections are served again within 2 s. A desired state with `replicas: 0` is refused at its pointer; a suspended app answers 503 within 1 s. A `single-writer` app deployed under load: no failed GET, and no failed request that had not reached the old instance.
- Caddy killed: it comes back with its last configuration, and every app serves, with the agent running or stopped. The agent stopped: every app goes on serving. The machine rebooted with no network: the proxy answers from boot, holding requests for apps up to 30 s, and every app serves once the agent has started, with no network; with the agent kept stopped, a held request is answered 502. The admin socket is unreachable from any application, and nothing listens on port 2019.
- `*.apps.example.com` by DNS-01 and by file: 60 new environments issue no certificate; replacing the file needs no command.
- With nginx, Caddy, Traefik and HAProxy in front, each by its one documented rule, ten deploys and a new app leave that proxy's file unchanged; a forged `X-Forwarded-For` is ignored. An occupied port 443 changes nothing and prints the working command.
- An unsigned or older agent release is refused. `teardown` leaves nothing labelled `deploy.telo.run/machine`.
- `uninstall --purge` with three machines, one off: the two on leave nothing labelled `deploy.telo.run/machine`, no `telo-deploy-agent` or `telo-deploy-agent-teardown` container and no `/var/lib/telo-deploy-agent`; `uninstall` finishes within a minute of the last answer and names the one that is off with its command; powered on and the command run, it is left the same. `uninstall` without `--purge`: every machine runs nothing, and `/var/lib/telo-deploy-agent` holds exactly `identity.json`, `ca/`, `release-keys.dsse.json` and `volumes/`; `uninstall --purge` run twice exits 0 both times and leaves no directory; installed again for the same domain, and the install line run again on each machine with no token, every app serves again with its data.
- `telo deploy targets delete eu-1`: before its environments are moved it is refused `environment_exists`, naming `telo deploy targets drain eu-1`; after, the machine is cleaned and the target is 404; the control plane's own target is refused `target_hosts_control_plane`; a machine that is off is listed with `deletedAt` and cleaned when it next connects; a revoke removes it at once.
- An app moved back to a machine that still forwards it answers every request across the move. A move failing after the destination's instance wrote: the source's addresses complete every TLS handshake throughout the copy-back, and requests are held up to 30 s.
- Across its move, every request of the stateless app that an instance received is answered, and a connection either edge closes unanswered at one of the move's configuration loads carried a request no instance received, which sent again on a new connection is answered; eu-1's hosts never answer 404; with eu-2's edge unreachable from eu-1 the move fails `routing_unavailable` naming its URL and the app serves on eu-1 throughout; with eu-1 powered off `targets drain eu-1` completes, and powered on eu-1 forwards first, then stops its instances; kills at every step leave one environment serving.
- Behind a proxy on `127.0.0.1:8080` eu-2 reports `http://127.0.0.1:8080`, a move to it is blocked naming it and `--behind-proxy=<address:port>`, and the apps keep serving on eu-1; `--behind-proxy=0.0.0.0:8080` reports the address of the machine's default route; a public machine reports `https://<routing address>`, IPv6 in brackets.
- In IP mode eu-1's `https://<eu-1 ip>:<A>` answers through eu-1 from the app on eu-2 serving `https://<eu-2 ip>:<B>`; with eu-2 holding a base domain eu-1's old IP:port answers from the app at its new host; a need with no address on the destination blocks the move naming the need.
- Behind a proxy on the source, and with a floating routing address, a request through eu-1 reaches the app on eu-2 with the client's own address; a forged client `X-Forwarded-For` is not believed; a peer outside a route's `forwardedFrom` sending one to that route is seen as itself.
- After `*.eu.example.com` and the apex point at eu-2 every address answers from eu-2 with a valid certificate within a minute of the control plane seeing it, and `Target.forwarding` reaches 0 — not before the longest observed TTL plus 30 s; a CNAME custom domain needed no change; a restore older than a move leaves eu-1 forwarding exactly what the restored store wants; a behind-proxy source lists `resolvesHere` null until deleted; every desired forward passes the agent's own reader.
- 8 GiB SQLite app under writes moves: its rounds shrink to 10 s or less before the cut-over, no request waits more than 30 s and none that reached an instance fails, another app's rollout on eu-2 during the final round ends no held request — an app on a shared volume too, the other app's load waiting at least 1.1 s after eu-2's address first leads to its instance, 20 times of 20 — and its data on eu-2 equals eu-1's at the stop byte for byte. A request held for an app of several instances all killed is answered by it though another app's load waits through its first instance becoming ready. A volume written faster than it is copied moves after 8 rounds with the event saying so. A move failing after eu-2's instance wrote copies back about what it wrote, and eu-1 serves those writes. Killed at every step of a copy (either agent, the control plane): one environment serving, one copy of its data in use. Four 30 GiB moves toward a machine with 100 GiB free of 100 GiB: three proceed, the fourth is blocked naming the numbers, and moves once one finished; no walk on a machine with no copy. Copying a 100 GiB volume: an agent's memory stays within idle plus one I/O buffer, the control plane holds at most 4 chunks of it. A tampered chunk (`..`, a link leading out, a gzip bomb, a size of 2^63 or one past the destination's disk) is refused and nothing is written outside the volume, nor a file grown. Copying a volume with one directory of two million files: the agent's memory stays within what it held before plus 4 MiB.
- Restore a backup older than a drain of a single-writer app with a volume. If the move had finished, the app serves on the destination with its data byte for byte, and the source keeps no copy. If the copy had not completed, the app serves again on the source with its data as at the stop, and the destination keeps no copy. If it had started on the destination and failed, what it wrote there is copied back and the source serves it; while the destination still rolls it out nothing is decided and neither target shows an orphan. An app deleted within its 30 days whose drain moved it with its volume is bound to the destination with its data, whichever machine reports first, and restores there. Never do both copies serve or both get deleted.
- Restore a backup older than a finished drain of a live single-writer app with a volume, the source reporting and acknowledging first: the volume is `failing`, never made again on the source; the destination reports and the app serves there byte for byte under the same volume id. With the destination off, every deploy is refused `storage_unavailable` naming both machines until the volume is deleted by hand, and the next deploy starts the need empty. A backup taken during a copy, restored after its sender sent a round whole and its receiver applied part of it: the round starts again under a number above every one given before, and the move ends healthy with the trees byte-equal.
- Restore a backup older than a drain. Whichever of the source or destination reports first, the moved app ends on the destination, running the move deployment with trigger `drain`. Its addresses, machine ports, custom domains and `Telo.PublicUrl` values are unchanged, the source no longer holds it, and neither target shows a check. With the destination switched off, the app keeps its addresses, and the source shows `moved_environment` naming the destination until the destination comes back or the app is deployed.
- Drain eu-1 to eu-2 with a deployed app and one never deployed: both move, the deployed one's new instances healthy before eu-1 runs it no more, its URL unchanged; eu-1's base domains become eu-2's; a new stage naming eu-1 is `placement_required`; a deploy after it lands on eu-2. A move eu-2 refuses leaves the app serving on eu-1, `blocked` with the code, and the next `targets drain eu-1` moves it. `undrain` while a move waits for eu-2, or while its volumes' rounds converge, cancels it and the app serves on eu-1, and the stage stays on eu-2. With a backup made while a move is put in place, restored after it: eu-2's report carrying the held move deployment (trigger `drain`) is accepted and the move reaches healthy, the app bound to eu-2; after a restore older than the drain, eu-2's agent reports the app held and eu-1 does not: it is adopted on eu-2, its placement eu-2, the adopted deployment's trigger `drain`.
- An agent killed during a teardown finishes it at its next start and reports it once; an answer lost, then a 401, is taken as done. `sudo docker exec telo-deploy-agent /telo-deploy-agent teardown --yes` beside a running agent does the same with no control plane, and prints before the container goes. With `--purge` on a machine that is not the control plane's: no `telo-deploy-agent` or `telo-deploy-agent-teardown` container and no `/var/lib/telo-deploy-agent`; a file in it that is not the agent's leaves the directory and `telo-deploy-agent-teardown`, whose output names the file. `uninstall --purge` removes `/var/lib/telo-deploy-agent`, and exits 1 naming it and what is in it where it cannot.
- A custom domain is checked before `createDomain` answers: `www.example.com` (in the zone `example.com`) is told TXT and a CNAME alone; `example.com` TXT and A / AAAA noting the ALIAS that would follow the app; a zone of its own (`shop.example.com`) A / AAAA. With no DNS server answering, it is added within one lookup's patience, `dns_unavailable`, both sets told with their notes; once one answers, the next check leaves one set. One whose TXT is published already is answered verified and assigned. The same `Idempotency-Key` makes no second domain.

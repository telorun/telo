---
status: draft
priority: high
depends-on: []
packages: [packages/provisioner-protocol, packages/deploy-protocol, kernel, analyzer, templating, sdk, cli, modules/kubernetes, modules/process, modules/readiness, modules/container, docs]
refinement: not-started
---

# Need offerings: hosts supply module-declared needs through provisioner applications

## Problem

A deployed app declaring the postgres module's `DatabaseAccess` gets its `url` only from a person. Someone creates a database and a role by hand, builds the URL and runs `telo deploy needs set` for every environment. Until they do, the deployment fails `inputs_missing`. The control plane supplies only the kernel's own need types (`Telo.PublicUrl`, `Telo.DurableDirectory`, generated keys); every module-declared type is left to people.

Any module may declare a need type, so Telo cannot ship a supplier for each one. Whoever knows a product must be able to publish a provisioner for a need type — an application that makes a server, and a database on it per claimant — and a host's admin must be able to register it as a named offering, without an agent or control-plane release. Telo's own provisioners take the same path.

This is the telo half: the provisioner protocol, the deploy protocol's offerings, claims and grants, the CLI, the modules the provisioners are written with and the native directories they ship. The control plane's and agent's behaviour, Studio, the seeded offerings and Telo's two provisioner applications are `plans/2026-12-14-need-provisioners.md` in telorun/platform.

## Constraints

None.

## Surface

**Added**

- `packages/provisioner-protocol` (MIT) — the provisioner protocol: normative README, `provisioner-protocol-schema.json` and `conformance/` vectors; Rust crate `telorun-provisioner-protocol` with the shapes, their readers and the runner `telo-provisioner-conformance <url>`, which checks a running provisioner against the vectors.
- Port protocol `telo.run/provisioner` — the protocol of the one port, `transport: tcp`, `exposure: network`, a provisioner serves the protocol on.
- Provisioner protocol, HTTP/1.1 with JSON:
  - `GET /v1/offering` → 200 `Offering { type: { module, name }, version, features, external }`;
  - `PUT /v1/claims/{claimId}` with `ClaimRequest { claim: { id, name }, need: { path, version, features, parameters }, addresses: { <port>: { host, port } } }` → 200 `ClaimValues { internal: { <field>: string }, external: { <field>: string } | null }` or 202 `Pending { message }`, `Retry-After` optional;
  - `DELETE /v1/claims/{claimId}` → 204, or 202 `Pending`;
  - errors as `application/problem+json` with `code` `validation_failed` (400) or `need_unsupported` (422).
- Deploy protocol, offerings: shape `NeedOffering` (`id` with prefix `nof_`, `name`, `environmentId`, `targetId`, `allowedProjectIds`, and observed `type`, `version`, `features`, `external`, `available`, `message`); `POST need-offerings` `createNeedOffering` (`CreateNeedOffering { name, environmentId, allowedProjectIds? }`), `GET need-offerings` `listNeedOfferings`, `GET need-offerings/{offering}` `getNeedOffering`, `DELETE need-offerings/{offering}` `deleteNeedOffering`, each admin of the host; feature `needOfferings`; audit actions `need_offering.created`, `need_offering.deleted`.
- Deploy protocol, claims: shape `NeedClaim` (`id` with prefix `clm_`, `environmentId`, `appId`, `need`, `detachedAt`, `detachedFrom`, `offeringId`, `state` — `pending` | `ready` | `failing` | `deleting` —, `message`, `deletesAt`); `GET environments/{environment}/need-claims` `listNeedClaims`, `DELETE environments/{environment}/need-claims/{claim}` `deleteNeedClaim` (admin), `GET projects/{project}/need-claims` `listProjectNeedClaims`; feature `needClaims`; audit action `need_claim.deleted`, and `offeringId` in `need.set`'s metadata.
- Deploy protocol, grants: `GET environments/{environment}/needs/{need}/grant` `getNeedGrant`, `PUT` the same `grantNeed` (`GrantNeed { parameters }`), `DELETE` the same `revokeNeedGrant`, each admin of the host; shape `NeedGrant` (`need`, `parameters`, `grantedAt`, `grantedBy`); audit actions `need.granted`, `need.revoked`.
- `SetNeedValues.offering` — the name of the offering a need is supplied by.
- Refusals: `need_offering_port_invalid` (422 at `/body/environmentId`: the environment's current version declares no, or more than one, `telo.run/provisioner` port), `need_offering_port_routed` (422 at `/body/environmentId`: an address need of it names that port), `need_offering_name_taken` (409), `need_offering_exists` (409 on `deleteEnvironment`, `deleteApp` and `drainTarget`, extension `needOfferingIds`), `need_claim_exists` (409 on `deleteNeedOffering`, extension `needClaimIds`), `need_claim_attached` (409 on `deleteNeedClaim`), `need_offering_unreachable` (409 on `drainTarget` at `/body/toTargetId`).
- Deployment outcomes: `need_offering_ambiguous`, `need_offering_incompatible`, `need_offering_unreachable`, `need_claim_unavailable`, `need_grant_missing` (rules the version asks beyond the grant), `need_offering_port_routed` (a deployment of an offering's environment whose version routes or drops its provisioner port).
- Module `kubernetes` (`oci://ghcr.io/telorun/kubernetes`): need type `NamespaceAccess` (`unique`; fields `server`, `namespace`, `caCertificate`, `tokenPath`; parameter `rules`); provider `Cluster` (`access`); invocables `Apply` (`{ object }` → `{ object }`), `Get` (`{ apiVersion, kind, name }` → `{ object }`), `Delete` (`{ apiVersion, kind, name }` → `{ deleted }`); throw codes `ERR_KUBERNETES_KIND_NOT_SERVED`, `ERR_KUBERNETES_FORBIDDEN`, `ERR_KUBERNETES_UNAVAILABLE`.
- Module `process` (`oci://ghcr.io/telorun/process`): service `Instance` — `program`, `args`, `env`, `workingDirectory`, `files` (`{ <name>: { content, mode? } }`, each path bound as `files.<name>`), `preStart` (`[{ name, program, args?, env?, workingDirectory?, creates? }]`), `ports`, `readiness`, `restart { policy, backoff }`, `stop { signal, grace }`; status `{ pid, state, restarts, ports }`; throw code `ERR_PROCESS_PRESTART_FAILED`.
- Module `readiness` (`oci://ghcr.io/telorun/readiness`): abstract `Probe`, kinds `LogMatch` and `TcpConnect`.
- CLI: `telo deploy offerings create <name> --app <app> --env <env> [--allow-project <project>…]`, `telo deploy offerings list`, `telo deploy offerings delete <name>`; `telo deploy needs grant <app> <need> --env <env> [--yes]`, `telo deploy needs revoke-grant <app> <need> --env <env>`; `telo deploy needs set <app> <need> --offering <name>`; `telo deploy claims list <app>`, `telo deploy claims delete <app> <claim>`.

**Changed**

- `native:` entries — `entry: directory` names a directory tree.
- `!module-path` — also `{ native, path? }`: the absolute `Telo.HostPath` of a `native:` entry materialized for the running platform, or of a path inside it.
- `Container.Readiness` / `Container.LogReady` — now `Readiness.Probe` / `Readiness.LogMatch`, rewritten by a `container` library migration.
- `setNeed` — `SetNeedValues` is `values` or `offering`, never both (422 `validation_failed` at `/body`).
- `deleteEnvironment` / `deleteApp` with `purge` — also delete the environment's claims and their databases now.

**Removed**

None.

## Vocabulary

**+0**, and two widened shapes. Each widened shape gets its measured floor from `telo release floor` in every module that writes it.

- **`native:` `entry: directory`.** Need: `postgres-provisioner` ships a PostgreSQL build, a tree (`bin`, `lib`, `share`), not one file. Future uses: a module shipping a toolchain with its data (Tesseract, ImageMagick, a JRE). Editor: completion from the built-in document's schema; no new work.
- **`!module-path { native, path? }`.** Need: `postgres-provisioner`'s `Process.Instance` `program` and its `psql` calls must name files inside the native directory materialized for the running platform. Future uses: `Shell.Command` running a binary its module ships. Editor: completing the `native` names in ide-support is new work in this plan.

## Impact

**Performance:** None.
**Complexity:** one Rust-only protocol package with vectors and a conformance runner; offerings, claims and grants in the deploy protocol with their vectors; three modules; two widened shapes across analyzer, kernel and templating.

## Solution

### Provisioners and offerings

A **provisioner** is an ordinary `Telo.Application` that serves the provisioner protocol on one port declared `protocol: telo.run/provisioner`. It is deployed like any application, into an environment of any project, and runs whatever makes what it supplies: its own server as a workload, or the objects of an operator it drives. An **offering** is a host's registration of such an environment under a name — the entry a claim picks, as a volume picks a `StorageOffering`. A host admin creates it, as a Cloud Foundry admin registers a service broker. Nothing in Telo's built-in vocabulary marks a provisioner: what it supplies is what its `GET /v1/offering` answers.

A **claim** (`NeedClaim`) is one supplied need of one environment: a database and its role, made by one `PUT` and removed by one `DELETE`. It twins a volume: detached as a volume is, deleted 30 days later or at once on `purge`.

### The provisioner protocol

`packages/provisioner-protocol` is the normative spec, MIT because authors implement it, with a schema and conformance vectors. Its Rust crate carries the shapes, the readers the host uses and the runner `telo-provisioner-conformance <url>`, which an author points at a running provisioner. There is no Node twin: no Node code consumes it, as with `http-transport`.

- **Caller:** the agent of the target hosting the offering's environment, on that target's own network; nothing else reaches the port, which is the protocol's authentication (the platform half admits it by network on every driver). It is never routed publicly: `createNeedOffering` refuses an environment whose address needs name the port (`need_offering_port_routed`), and so does a later deployment of it.
- **`GET /v1/offering`** answers what the provisioner supplies: the need type as `{ module, name }`, the version of what it runs, the need features it carries and whether claims get an `external` value set.
- **`PUT /v1/claims/{claimId}`** ensures the claim. `claim.name` is the id with `clm_` replaced by `c` (`c8f3k2`): at once a Kubernetes name, an unquoted PostgreSQL identifier and a URL user. `need` is what the claimant declares, `parameters` included. `addresses` gives, for each other `exposure: network` port of the provisioner's environment, where claimants on the hosting target reach it. It is an upsert: a changed need or address binds again. It answers 200 with the value sets, by field, or 202 while the work runs.
- **`DELETE /v1/claims/{claimId}`** removes it: 204 when gone or never there, 202 while it is going.
- **Idempotency:** PUT and DELETE are idempotent by claim id, a key the control plane generates. At most one call per claim is in flight, and at most 4 per offering.
- **Retry, by answer:** 202, 408, 429, 5xx, a refused or reset connection and a timeout leave the claim `pending` and are tried again with backoff from 5 seconds doubling to 60, honouring `Retry-After` within that range. Any other 4xx leaves it `failing`, its problem `detail` as the claim's message, tried again at the next claim generation or deployment of the offering's environment, else every 10 minutes. Each call is bounded at 30 seconds; a timeout is an unknown outcome and the same request is sent again.
- **Bounds:** a response body is at most 64 KiB, a field value at most 32 KiB.
- **Versioning:** within `/v1` members are only added. A provisioner ignores request members it does not know, and the host reads responses open. A `/v2` is a new path.

### Offerings, claims and grants (deploy protocol)

The README states each rule below; the control plane in the platform half implements them.

**Offerings.** `createNeedOffering` names an environment; the control plane finds its protocol port in the current version's declared ports and refuses `need_offering_port_invalid` when there is none or more than one. `name` is unique per host, a lowercase DNS label of at most 24 characters (`need_offering_name_taken`). `allowedProjectIds` limits which projects may claim from it, as on a `Target`. `type`, `version`, `features` and `external` are what the provisioner last answered to `GET /v1/offering`, read after each deployment of its environment; null until the first answer. The type is fixed at the first answer: a later deployment answering another makes the offering unavailable, `offering <name> supplies <type>; its environment now answers <other>`. `available` says whether it takes new claims — its type known and its environment neither deleted nor suspended — and no health moves it; `message` says why not, or what the last read failed with. An environment holding an offering is not deleted (`need_offering_exists`, purge included), and an offering holding claims is not deleted (`need_claim_exists`).

**Which offering a need gets.** A need with an attached claim keeps it. Every deployment checks that the claim's offering still covers the need's version and features (`need_offering_incompatible`) and still reaches the environment (`need_offering_unreachable`), and never re-resolves it. Resolution reads which offerings exist, are available, allow the project, are of the type and reach the environment — never their health — so a briefly failing offering on the environment's own target makes the claim wait on it, never fall through to another.

- An offering reaches environments on its own target through `internal`, and those on other targets through `external` when it has one.
- A need of a module-declared type with no values and no claim gets one at the deployment that first needs it: from the offering `setNeed` named, else from the single offering reaching the environment, those on its own target preferred.
- Two candidates in the preferred group fail the deployment `need_offering_ambiguous`, naming them. A version or feature not covered fails it `need_offering_incompatible`. A named offering that is unknown, unavailable or cannot reach the environment fails it `need_offering_unreachable`, its `message` in `detail`. With no offering at all, the need is left as today.
- An own-target offering whose type is not yet known is never fallen past: the deployment waits within its claim wait while that offering's first read runs, and otherwise fails `need_offering_unreachable` with `offering <name> has never answered: <message>`.
- Values set by `setNeed` always win. Naming another offering for a need with a claim detaches that claim and makes a new one.

**Values.** A claim's value sets reach the claimant as need values, so the instance reads `TELO_NEED_<PATH>__URL` as from `setNeed`. The answered fields are checked against the claimant need type's fields as `setNeed`'s are — every required field present, none undeclared — or the claim is `failing` naming the field; types beyond text are the claimant kernel's check at load (`inputs_invalid`). A deployment waits for its claim up to 15 minutes before its rollout deadline starts, then fails `need_claim_unavailable` with the claim's message in `detail`; the claim keeps reconciling so that a redeploy takes it. A changed value set is a rollout of its claimants.

**Detach and delete.** A version no longer declaring the need, values set over it, another offering named or a deleted environment detaches the claim, with `deletesAt` 30 days later; a deployment declaring the need again, or `unsetNeed`, before then takes it back. At `deletesAt` the claim is deleted through the protocol's `DELETE`. `deleteNeedClaim` deletes a detached claim now; an attached one is refused `need_claim_attached`. A `purge` of the environment or its app deletes its claims at once. A claim whose offering's target has no agent (never enrolled, or revoked by `revokeAgent`) is deleted from the control plane at once wherever it would wait for a `DELETE`.

**Drains.** A drain moves the claimant environment only; the destination gets the value set it reaches, or is refused `need_offering_unreachable` where there is none. `drainTarget` is refused `need_offering_exists` while the target holds an offering's environment, naming the offerings: Telo never moves a database between servers, and retiring one is the operator's documented dump and restore into a new offering's claim.

**Grants.** A host-supplied need whose parameters grant rights is supplied only with what a host admin granted for that environment and need: `grantNeed` records the parameters, `revokeNeedGrant` removes them, and the next deployment applies the change. A version asking beyond the grant fails `need_grant_missing`, its `detail` naming what is not covered. The protocol names no need type; the host's driver judges coverage (for `Kubernetes.NamespaceAccess`, each asked rule's groups, resources and verbs within one granted rule).

### Kubernetes module (`kubernetes`)

- `Kubernetes.NamespaceAccess`: a need type, `unique`, whose `parameters.rules` list `{ apiGroups, resources, verbs }` over namespaced resources, and whose fields give a run `server`, `namespace`, `caCertificate` and `tokenPath` (re-read, so a rotated token keeps working). A host supplies it in the environment's own namespace, with a grant.
- `Kubernetes.Cluster`: a provider over that access (`access: !ref <need>`), as `Postgres.Connection` takes its need.
- `Kubernetes.Apply` applies server-side as field manager `telo`, forced, and answers the object read back. `Kubernetes.Get` answers the object, or null. `Kubernetes.Delete` waits until the object is gone.
- An `object` requires `apiVersion`, `kind` and `metadata.name`; its body is the API server's to validate.
- A kind the cluster does not serve is `ERR_KUBERNETES_KIND_NOT_SERVED`, read from API discovery; this is how a missing or too old operator is reported. Also `ERR_KUBERNETES_FORBIDDEN`, and `ERR_KUBERNETES_UNAVAILABLE` (retryable).
- Readiness is the caller's CEL over what `Apply` and `Get` answer. There is no waiting kind.

### Process and readiness modules

`Process.Instance` is a `Telo.Service` supervising one local program, so it starts only when targeted. Its `init()` allocates nothing visible. Its `run()` writes the files, runs `preStart`, starts the program, holds the kernel while it supervises, and returns what stops it, once readiness holds.

- `program` — a `Telo.HostPath` file: `!module-path { native, path }`, a module file or a host path. Then `args`, `env` (sensitive values redacted), `workingDirectory`.
- `files` — `{ <name>: { content, mode? } }`, written at every start, before `preStart`, into a private directory readable only by the process's user (`0600` by default; on Windows the directory's access rules stand in for modes). The directory is removed once the program and its `preStart` entries have ended, and at teardown. `content` is sensitive. Each file's path is the binding `files.<name>` in `args`, `env` and `preStart`, evaluated per start. This is systemd's `LoadCredential=`.
- `preStart` — one-shot programs run in order, each to exit 0, before `program` at every start, supervised restarts included. One whose `creates` path exists is skipped. A failing one throws `ERR_PROCESS_PRESTART_FAILED`, naming it with its last line of standard error. This is systemd's `ExecStartPre=` and Kubernetes' init containers.
- `ports` — `{ <name>: <port> }`, pushed in its status as `ports.<name>: { host, port }`.
- `readiness` — a list of `Readiness.Probe`; none means a `Readiness.TcpConnect` on every declared port.
- `restart: { policy: never | on-failure | always, backoff }`, `backoff` being `telo://manifest#/$defs/RetryPolicy`; `stop: { signal: TERM | INT | QUIT | KILL, grace }`. On Windows the signal is the console's break, then termination after `grace`.
- Containment is always on: the whole tree ends with its owner. Each output line is logged with `stream: stdout | stderr`, a `preStart` entry's under `preStart: <name>`. Its status, `{ pid, state: starting | ready | exited, restarts, ports }`, is pushed and read by later steps.

`readiness` holds the abstract `Readiness.Probe` with `Readiness.LogMatch` and `Readiness.TcpConnect`. `container`'s `Readiness` and `LogReady` move there through a library migration, so the concept has one home.

### Native directories

`native:` `entry: directory`: an OCI layer is already a tar archive, so a directory entry is materialized by the existing native-layer path — read-only, cached by digest and shared by every module on the machine. `telo publish` refuses a missing directory or a selector gap as it refuses a missing file. The analyzer checks that a `!module-path { native }` name exists in the declaring module. Preparation checks an entry against the artifact's `layers:` index without fetching it; only a run fetches the layer.

### CLI

- `telo deploy offerings create postgres --app postgres-provisioner --env production` registers the environment; `--allow-project` (repeatable) limits the projects. `offerings list` prints each offering with its environment, target, type, version, features and availability; `offerings delete` removes one.
- `telo deploy needs grant <app> <need> --env <env>` prints the parameters the environment's latest deployment asks for that need and, confirmed (`--yes` skips the question), grants exactly them; `needs revoke-grant` removes the grant.
- `telo deploy needs set … --offering <name>`, `telo deploy claims list|delete`.

### Documentation and release

- `docs/guides/providing-needs.md`: a host's offerings, the CLI, grants, moving a database to another offering.
- A new `docs/extend/need-provisioners.md` for authors: writing a provisioner as an application with an `Http.Api` serving the three routes, `addresses`, 202 and retries, idempotency by claim id, a workload through `targets:`, checking it with `telo-provisioner-conformance`, publishing it.
- The analyzer and templating guides, and `kernel/specs/module-artifact.md`: `native:` directories and `!module-path { native }`.
- Module docs and README for `kubernetes`, `process` and `readiness`; `container`'s docs follow the move of its readiness kinds, and so does the hub's container-testing guide in `apps/hub/guides/`.
- The deploy-protocol README (describing `NeedOffering` beside `StorageOffering`), `cloud-parity.md` / `.json` and the `conformance/requests.json` / `refusals.json` vectors; the provisioner-protocol README and vectors; the CLI's `CLAUDE.md`.
- The root `LICENSE` list and a `LICENSE` for `packages/provisioner-protocol`; `packages/provisioner-protocol` joins `release.units`.
- `docs/authoring-primer.md`: a need a host can supply through an offering.
- Benefits ledger, in `docs/guides/what-you-get.md`: under **Telo itself**, **A database per environment** — declare the postgres need, and a host with an offering creates, wires and removes the database; under **For module authors**, **Supply your own need type** — serve the provisioner protocol from an application, and any host can register it as an offering.
- `telo release floor` for every module writing a widened shape; a fragment via `telo release add` for every released unit touched.

### Verify

- **Protocol:** the vectors pass against an invented provisioner supplying `Acme.QueueAccess` written as a Telo application with an `Http.Api`, run under `telo run`, and `telo-provisioner-conformance` reports a route answering a wrong shape, a non-idempotent PUT and a DELETE of an unknown claim answering other than 204.
- **Deploy protocol:** the request and refusal vectors cover `createNeedOffering` refusing each of `need_offering_port_invalid`, `need_offering_port_routed` and `need_offering_name_taken`; `deleteEnvironment` refused `need_offering_exists`; `deleteNeedOffering` refused `need_claim_exists`; `setNeed` with both `values` and `offering`; `grantNeed` and `revokeNeedGrant`; each outcome code's shape.
- **CLI:** `offerings create|list|delete`, `needs grant|revoke-grant`, `needs set --offering`, `claims list|delete` print and refuse as in the examples against a stub host; `needs grant` grants exactly the printed parameters.
- **Process:** a boot of an application supervising `postgres` from a native directory on an empty data directory runs its `initdb` `preStart` once; a second boot and a supervised restart skip it, and no `preStart: initialize` line is logged; no file holding a `files` content exists under the private directory once the program has ended, and no log line holds it.
- **Kubernetes module (fake cluster):** `Apply` of a kind the cluster does not serve is `ERR_KUBERNETES_KIND_NOT_SERVED`; a forbidden verb is `ERR_KUBERNETES_FORBIDDEN`; `Delete` returns once the object is gone; a rotated token file is read again.
- **Native directories:** a module declaring an `entry: directory` for each platform materializes the one for the running platform, read-only; `!module-path { native: postgresql, path: bin/psql }` resolves inside it; an unknown native name is refused by `telo check`; `telo publish` refuses a missing directory.
- **Migration:** a manifest using `Container.LogReady` is rewritten to `Readiness.LogMatch` by `telo migrate`, and both forms load.
- **Editor:** `!module-path { native }` completes native names.

## Decisions

- **A provisioner is an ordinary application behind a protocol, not a built-in key.** This is the service-broker pattern (Open Service Broker in Cloud Foundry): the platform calls PUT and DELETE on instances, idempotent by id, and a 202 means the work is still running. A `provisioner` key on `Telo.Application` with operations run through a deploy-contract command loses: built-in vocabulary every agent must carry, a second entry point per application, and a run per operation on every driver for what one HTTP call answers. The cost is that an idle provisioner is a process; scale to zero removes it.
- **A provisioner and an offering are two things with two words**, as Kubernetes separates a `StorageClass` from its provisioner. The application is a provisioner; the host's named registration a claim picks is an offering, the word Telo already gives that relation in `StorageOffering`. "Broker" names the role in OSB but reads as message brokers in Telo's domains; "provider" reads as the `Telo.Provider` role.
- **An offering is a host resource an admin creates**, since claims span projects: a project's deployer making it an offering would decide for every project. Configuring offerings in the agent loses: code installed outside the application model, and an agent restart per change.
- **The agent of the hosting target calls, and network admission is the authentication**, as CSI and CNI trust the node-local caller. The control plane calling loses: agents connect out, and a target may be unreachable from it. A bearer token loses: a setting with no delivery channel short of new vocabulary.
- **The protocol package is Rust only**, as `http-transport` is: the host's caller and the conformance runner are Rust, and no Node code consumes it. It is MIT and stays in telo with the other protocols, since provisioner authors implement it.
- **Polling is a repeated PUT**, not a `GET` on claims: the request is idempotent, so the retry is the poll.
- **Setup and teardown are the provisioner's own lifecycle**, not protocol calls: what a provisioner makes once it makes at its own boot, and its environment's deletion removes it. Rights confined to the environment's own namespace leave nothing outside it to remove.
- **Rights are granted per environment and need by a host admin**, as a generic `grantNeed`, so any application needing a host-supplied right uses it. Consent by naming a pinned source loses: provisioners are deployed by project deployers, and a deployer must not grant themselves cluster rights.
- **Field set checked at the claim, types at load:** need values travel as text, so the claimant's kernel is the one reader of their types.
- **Claims are `NeedClaim`**, the converged term (persistent volume claims, Crossplane claims), with reclaim semantics, and states and detachment spelled as a volume's.
- **An attached claim sticks, and placement never reads health**, as a bound claim keeps its volume and a sick provisioner leaves a PVC Pending: a claim is data placed for good, so a moment's failure must not place it elsewhere. Adding an offering changes no running app.
- **Draining a target holding an offering is refused**, since Telo never moves a database between servers; moving one is a dump and restore the operator chooses.
- **Native builds ship as `native:` directories.** An archive plus an unpack kind would repeat per module, into a mutable directory, what the layer format already does once, held to its digest.
- **Supervision is in its own module, `process`, not in `shell`.** `Shell.Host` composes commands on local, SSH or pod targets, and half of those cannot honour a restart policy or containment. **`Process.Instance` is a `Telo.Service`**, so loading the application starts nothing until targeted.
- **Readiness probes get their own module,** shared by `process` and `container`, so the concept has one home.
- **`preStart` orders one-shot programs before the supervised one**, at every start; a separate one-shot kind would run once per boot, never at a restart.
- **`files` are written by the kind to a private directory per start**, as systemd's `LoadCredential=` does; an author-named path under durable storage would leave secrets there for backups and copies.
- **Kubernetes rights are a need, `Kubernetes.NamespaceAccess`, one per application**, supplied only in the environment's own namespace with a grant. Readiness is the caller's CEL, not a waiting kind.

## Examples

### An app that needs a database

Before and after, the app is the same; only who supplies `db` changes.

```yaml
kind: Telo.Application
metadata: { name: Shop, version: 1.0.0 }
imports:
  Http: oci://ghcr.io/telorun/http-server@0.49.0
  Postgres: oci://ghcr.io/telorun/postgres@0.15.0
needs:
  db: { kind: Postgres.DatabaseAccess, version: ">=16.0.0", features: [pgvector] }
targets:
  - !ref migrate
  - !ref server
ports:
  http: { env: PORT, protocol: http, default: 8080 }
---
kind: Postgres.Connection
metadata: { name: database }
access: !ref db
---
kind: Postgres.Schema
metadata: { name: migrate }
connection: !ref database
tables:
  - kind: Postgres.Table
    table: orders
    columns:
      id: { type: integer, primaryKey: true, identity: always }
      total: { type: integer, nullable: false }
---
kind: Http.Server
metadata: { name: server }
listen:
  port: !cel "ports.http"
mounts:
  - path: /v1
    mount: !ref ordersApi
---
kind: Http.Api
metadata: { name: ordersApi }
routes:
  - request: { path: /orders, method: GET }
    handler: { kind: Postgres.Query, connection: !ref database }
    inputs:
      sql: "SELECT id, total FROM orders ORDER BY id"
    returns:
      - status: 200
        content:
          application/json:
            body: !cel "result.rows"
```

Before, on any host:

```console
$ telo deploy shop --env production
error: inputs_missing — db (Postgres.DatabaseAccess) has no value: telo deploy needs set shop db url --env production
```

After, on a host with one reachable offering:

```console
$ telo deploy shop --env production
production: deployed 1.0.0 (db supplied by offering postgres)
```

### Registering an offering and granting rights

A host admin deploys a provisioner like any app, grants the rights it asks for, and registers its environment:

```console
$ telo deploy cnpg-provisioner --env production
error: need_grant_missing — access (kubernetes/NamespaceAccess) asks rights no grant covers: postgresql.cnpg.io clusters, databases, databaseroles get, create, patch, delete; secrets, services get, create, patch, delete; networking.k8s.io networkpolicies get, create, patch, delete

$ telo deploy needs grant cnpg-provisioner access --env production
access in production asks:
  postgresql.cnpg.io  clusters, databases, databaseroles  get, create, patch, delete
  (core)              secrets, services                   get, create, patch, delete
  networking.k8s.io   networkpolicies                     get, create, patch, delete
Grant these in production's own namespace? [y/N] y
access in production: granted. Deploy to apply.

$ telo deploy cnpg-provisioner --env production
production: deployed 0.1.0

$ telo deploy offerings create postgres --app cnpg-provisioner --env production
postgres: offering of cnpg-provisioner in production (shop-k8s)

$ telo deploy offerings create analytics --app shop --env production
error: need_offering_port_invalid — /body/environmentId: shop 1.0.0 declares no telo.run/provisioner port
```

### Choosing, listing and deleting

```console
$ telo deploy needs set shop db --offering postgres --env production
db in production: supplied by offering postgres. Saved; deploy to apply.

$ telo deploy needs set shop db url --offering postgres --env production
error: validation_failed — /body: a need is given values or an offering, not both

$ telo deploy shop --env staging
error: need_offering_ambiguous — db: postgres, analytics; choose one with telo deploy needs set --offering

$ telo deploy shop --env preview-7
error: need_offering_incompatible — db asks for feature postgis; offering postgres carries pgvector

$ telo deploy offerings list
OFFERING   ENVIRONMENT                    TARGET    TYPE                     VERSION  FEATURES  AVAILABLE
postgres   cnpg-provisioner/production    shop-k8s  postgres/DatabaseAccess  17.2.0   pgvector  yes
analytics  cnpg-provisioner/analytics     shop-k8s  -                        -        -         no: GET /v1/offering: connection refused

$ telo deploy claims list shop
ENVIRONMENT  NEED  OFFERING  STATE    MESSAGE                              DELETES AT
production   db    postgres  ready    -                                    -
staging      db    postgres  failing  extension "vector" is not available  -
preview-42   -     postgres  ready    -                                    2027-01-13

$ telo deploy claims delete shop clm_8f3k2 --env production
error: need_claim_attached — the claim is attached to need db; detach it first by setting the need's values or deploying a version without it.

$ telo deploy offerings delete postgres
error: need_claim_exists — The offering holds need claims; delete them first. (clm_8f3k2, clm_9a1c7)
```

```http
POST /deploy/v1/need-offerings
Content-Type: application/json

{ "name": "postgres", "environmentId": "env_cnpg_prod", "allowedProjectIds": null }
```

```http
HTTP/1.1 201 Created
Content-Type: application/json

{ "id": "nof_7c2m1", "name": "postgres", "environmentId": "env_cnpg_prod", "targetId": "tgt_k8s", "allowedProjectIds": null,
  "type": null, "version": null, "features": null, "external": null, "available": false, "message": null }
```

```http
PUT /deploy/v1/environments/env_cnpg_prod/needs/access/grant
Content-Type: application/json

{ "parameters": { "rules": [
  { "apiGroups": ["postgresql.cnpg.io"], "resources": ["clusters", "databases", "databaseroles"], "verbs": ["get", "create", "patch", "delete"] },
  { "apiGroups": [""], "resources": ["secrets", "services"], "verbs": ["get", "create", "patch", "delete"] },
  { "apiGroups": ["networking.k8s.io"], "resources": ["networkpolicies"], "verbs": ["get", "create", "patch", "delete"] } ] } }
```

```http
GET /deploy/v1/projects/prj_shop/need-claims
```

```http
HTTP/1.1 200 OK
Content-Type: application/json

{ "items": [
  { "id": "clm_8f3k2", "environmentId": "env_prod", "appId": "app_shop", "need": "db", "detachedAt": null, "detachedFrom": null, "offeringId": "nof_7c2m1", "state": "ready", "message": null, "deletesAt": null },
  { "id": "clm_9a1c7", "environmentId": "env_pr42", "appId": "app_shop", "need": null, "detachedAt": "2026-12-14T09:12:00Z", "detachedFrom": "db", "offeringId": "nof_7c2m1", "state": "ready", "message": null, "deletesAt": "2027-01-13T09:12:00Z" }
], "nextCursor": null }
```

### One claim, between the agent and a provisioner

```http
PUT /v1/claims/clm_8f3k2
Content-Type: application/json

{ "claim": { "id": "clm_8f3k2", "name": "c8f3k2" },
  "need": { "path": "db", "version": ">=16.0.0", "features": ["pgvector"], "parameters": {} },
  "addresses": { "postgres": { "host": "10.88.4.2", "port": 5432 } } }
```

While the server is still starting:

```http
HTTP/1.1 202 Accepted
Content-Type: application/json
Retry-After: 5

{ "message": "the database system is starting up" }
```

Once made:

```http
HTTP/1.1 200 OK
Content-Type: application/json

{ "internal": { "url": "postgresql://c8f3k2:…@10.88.4.2:5432/c8f3k2" }, "external": null }
```

A need the provisioner cannot supply:

```http
HTTP/1.1 422 Unprocessable Content
Content-Type: application/problem+json

{ "type": "about:blank", "title": "Need unsupported", "status": 422, "code": "need_unsupported", "detail": "feature postgis is not available on this server" }
```

### Deployment outcomes

```json
{ "code": "need_offering_unreachable", "message": "No offering this environment reaches can supply a need of this app.", "detail": "db names offering postgress, which does not exist" }
```

```json
{ "code": "need_claim_unavailable", "message": "A database this app needs could not be made.", "detail": "postgres: Setting up primary" }
```

```json
{ "code": "need_grant_missing", "message": "A need asks for rights no grant covers.", "detail": "access: networking.k8s.io networkpolicies delete" }
```

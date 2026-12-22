---
status: draft
priority: high
depends-on: [2026-12-14-module-purpose.md]
packages: [apps/hub, packages/deploy-protocol, kernel, analyzer, templating, sdk, cli, modules/kubernetes, modules/process, modules/readiness, modules/container, modules/postgres-provisioner, modules/cnpg-provisioner, docs]
refinement: not-started
---

# Need offerings: hosts supply module-declared needs through published provisioners

## Problem

A deployed app declaring the postgres module's `DatabaseAccess` gets its `url` only from a person. Someone creates a database and a role by hand, builds the URL and runs `telo deploy needs set` for every environment. Until they do, the deployment fails `inputs_missing`. The control plane supplies only the kernel's own need types (`Telo.PublicUrl`, `Telo.DurableDirectory`, generated keys); every module-declared type is left to people.

Any module may declare a need type, so Telo cannot ship a supplier for each one. Whoever knows a product must be able to publish a provisioner for a need type — what makes a server, and a database on it per app — and an operator must be able to install it into a host, as a named offering, without an agent release. Telo's own provisioners take the same path.

The setups to support with Telo's own provisioners:

- **Kubernetes:** one cluster runs several control planes (several agent installs, kept apart by `deploy.telo.run/install`); each control plane has its own CloudNativePG `Cluster` providing a database for every app it runs.
- **Local Docker Compose:** the local control plane (`apps/control-plane/install/compose.yaml`, agent driver `docker`) gives its apps a Postgres database the same way, with nothing set up by hand.
- **This computer:** `telo-studio-server` (the control plane and the agent's host driver in one process, Linux, macOS and Windows, no containers) gives its apps a Postgres database the same way.

## Constraints

None.

## Surface

**Added**

- `provisioner` — key on `Telo.Application`: `supplies { kind, version, features, external }`; operations `bind` and `unbind` (required), `provision` and `deprovision` (optional); their inputs `addresses`, `claim`, `need`; `bind`'s outputs `internal`, `external`; `provision`'s output `version`; throw code `ERR_PROVISIONER_NOT_READY`.
- Deploy contract command `telo deploy provisioner <provision | bind | unbind | deprovision> --contract <1 | 2> --entry <path | oci://…#pin> --input <file>`, and its document `{ contract, telo, ok, diagnostics, refusals, state, message, outputs }`.
- Deploy contract member `provisioner` — `{ supplies, workload }` in the build document, in `closure.json` and in `telo module manifest --json` of an application; null for an application with no `provisioner`.
- Deploy protocol: shape `NeedOffering` (`name`, `targetId`, `type`, `version`, `features`, `external`, `available`, `message`, `grants`); `Target.needOfferings` (hosted) and a placement's `needOfferings` (reached); shape `NeedClaim` (`id`, `environmentId`, `appId`, `need`, `detachedAt`, `detachedFrom`, `offering`, `targetId`, `state` — `pending` | `ready` | `failing` | `deleting` — `message`, `deletesAt`); `GET environments/{environment}/need-claims` `listNeedClaims`, `DELETE environments/{environment}/need-claims/{claim}` `deleteNeedClaim`, `GET projects/{project}/need-claims` `listProjectNeedClaims`; `SetNeedValues.offering`; feature `needClaims`; audit action `need_claim.deleted`, and `offering` in `need.set`'s metadata.
- Outcome codes `need_offering_ambiguous`, `need_offering_incompatible` (app), `need_offering_unreachable`, `need_claim_unavailable` (placement).
- Refusal codes `need_claim_attached` (409, `deleteNeedClaim`), `need_claim_exists` (409, `deleteTarget`, extension `needClaimIds`), `need_offering_unreachable` (409, `drainTarget` at `/body/toTargetId`).
- Module purpose `provisioner`, derived from the `provisioner` key: a value of the hub's `purpose` filter and of the `purpose` member of `telo module manifest --json`; analyzer code `METADATA_PURPOSE_CONFLICT` at `metadata.purpose` (`solution` beside a `provisioner` key).
- Module `kubernetes` (`oci://ghcr.io/telorun/kubernetes`): need type `NamespaceAccess` (fields `server`, `namespace`, `caCertificate`, `tokenPath`; parameter `rules`); provider `Cluster` (`access`); invocables `Apply` (`{ object }` → `{ object }`), `Get` (`{ apiVersion, kind, name }` → `{ object }`), `Delete` (`{ apiVersion, kind, name }` → `{ deleted }`); throw codes `ERR_KUBERNETES_KIND_NOT_SERVED`, `ERR_KUBERNETES_FORBIDDEN`, `ERR_KUBERNETES_UNAVAILABLE`.
- Module `process` (`oci://ghcr.io/telorun/process`): service `Instance` — `program`, `args`, `env`, `workingDirectory`, `files` (`{ <name>: { content, mode? } }`, each path bound as `files.<name>`), `preStart` (`[{ name, program, args?, env?, workingDirectory?, creates? }]`), `ports`, `readiness`, `restart { policy, backoff }`, `stop { signal, grace }`; status `{ pid, state, restarts, ports }`; throw code `ERR_PROCESS_PRESTART_FAILED`.
- Module `readiness` (`oci://ghcr.io/telorun/readiness`): abstract `Probe`, kinds `LogMatch` and `TcpConnect`.
- Application `postgres-provisioner` (`oci://ghcr.io/telorun/postgres-provisioner`), variable `listenAddresses` (default `*`).
- Application `cnpg-provisioner` (`oci://ghcr.io/telorun/cnpg-provisioner`), variables `image`, `instances`, `storageSize`, `storageClass`, `features`, `externalSourceRanges`, `operatorNamespace`.
- Hub MCP tool `find_provisioners` (a need type's `module` and `name` → the applications whose purpose is `provisioner` and that supply it, with version, features and `external`); a need type's hub page lists its provisioners.
- CLI: `telo deploy needs set <app> <need> --offering <name>`; `telo deploy claims list <app>`, `telo deploy claims delete <app> <claim>`; `telo deploy offerings list [--target <target>]`.

**Changed**

- `native:` entries — `entry: directory` names a directory tree.
- `!module-path` — also `{ native, path? }`: the absolute `Telo.HostPath` of a `native:` entry materialized for the running platform, or of a path inside it.
- `METADATA_INVALID_VALUE` on `metadata.purpose: provisioner` — its message says the `provisioner` key already declares it.
- `Container.Readiness` / `Container.LogReady` — now `Readiness.Probe` / `Readiness.LogMatch`, rewritten by a `container` library migration.
- `setNeed` — `SetNeedValues` is `values` or `offering`, never both (422 `validation_failed` at `/body`).
- `deleteEnvironment` / `deleteApp` with `purge` — also delete the environment's claims and their databases now.

**Removed**

None.

## Vocabulary

**+1** (`provisioner` on `Telo.Application`), and two widened shapes. The new key and each widened shape get their measured floor from `telo release floor` in every module that writes them.

**`provisioner`** — a key on `Telo.Application` declaring that the application is a provisioner, what it supplies and how: `supplies { kind, version, features, external }` and the operations `provision`, `bind`, `unbind`, `deprovision`, each a slot holding any invocable.

- **Need:** neither `postgres-provisioner` nor `cnpg-provisioner` — nor any third party's provisioner — can state which need type it supplies, how a claim's database is made and removed, and what values it answers, so no host could install it.
- Existing vocabulary loses: `needs:` declares what an application asks for, not what it supplies, and `targets:` declares what runs.
- A module loses: the deploy contract's generic command must find the declaration without naming a module, so a module kind would need that edge or an annotation read only by the deploy contract — a built-in in disguise.
- Widening loses: no key of `Telo.Application` holds a supply declaration to widen.
- Replacing loses: no existing term names a supply.
- The host-side entry keeps the word "offering", which Telo already gives the identical relation in `StorageOffering` (a named kind of storage a volume is made of); the key names the code, not the entry.
- **Future uses:** a third party's provisioner supplying `Acme.QueueAccess` from a RabbitMQ it runs; a module author publishing the provisioner for their own need type beside the module.
- **Editor:** studio's Application form shows the key from the built-in schema, and the operations through the generic slot reader that already edits inline invocables. Completion of `supplies.kind` reuses the completer serving `needs.<name>.kind`; connecting it is new work in this plan.

**Widened shapes:**

- **`native:` `entry: directory`.** Need: a PostgreSQL build is a tree (`bin`, `lib`, `share`), not one file. Future uses: a module shipping a toolchain with its data (Tesseract, ImageMagick, a JRE). Editor: completion from the built-in document's schema; no new work.
- **`!module-path { native, path? }`.** Need: `Process.Instance`'s `program` and an operation's `psql` must name files inside the native directory materialized for the running platform. Future uses: `Shell.Command` running a binary its module ships. Editor: completing the `native` names in ide-support is new work in this plan.

## Impact

**Performance:** None on any hot path; each operation is one telo process start.
**Complexity:** one deploy-contract command; three new modules and two provisioner applications in the standard library; one built-in key read by the need table and two widened shapes across analyzer, kernel and templating.

## Solution

The platform half — the agent's `needOfferings`, operation runs on each driver, the agent protocol, claims in the control plane, the studio and the studio server — is `plans/2026-12-14-need-provisioners.md` in telorun/platform.

### Provisioners and offerings

A **provisioner** is a published `Telo.Application` with a `provisioner` key: it states which need type it supplies and holds the operations that make and remove what supplies it. It is published, signed and found like any module. An **offering** is a host's named, configured installation of a provisioner — the entry a claim picks, as a volume picks a `StorageOffering`. One provisioner can back several offerings.

### The `provisioner` key

`provisioner` is a key of `Telo.Application`, refused on a `Telo.Library`. The need table reads it in both analyzer halves, and the kernel's guard at the command mirrors that reading.

- **`supplies`** is compile-evaluated with `variables` as its only CEL root.
  - `kind` is resolved through the application's aliases and export gates, as `needs.<name>.kind` is; a kind that is not a need type is refused with the code such a `needs:` entry gets.
  - `version` is stated, so that a server not yet started has one to check.
  - `features` are taken from the need type's own.
  - `external` says whether claims get an `external` value set.
- **Operations:** `bind` and `unbind` are required, `provision` and `deprovision` optional. Each is a slot holding any `Telo.Invocable`, usually an inline `Telo.Sequence`, and each is an idempotent ensure.
- **Inputs:**
  - Every operation receives `addresses`, `{ <port>: { host, port } }` for each of the application's `exposure: network` ports: where other workloads of the hosting target reach the workload. It is `{}` with no workload. It is typed by the reader that types the `ports` root, so reading an undeclared port is `CEL_UNKNOWN_FIELD`.
  - `bind` also receives `claim { name, id }` and `need { path, version, features, parameters }`, its `parameters` typed from the need type's `parameters`.
  - `unbind` receives `claim`.
  - `claim.name` is the claim's id with `clm_` replaced by `c` (`c8f3k2`): at once a Kubernetes name, an unquoted PostgreSQL identifier and a URL user.
- **Outputs:**
  - `bind` returns `internal` and `external` (nullable), each typed from the need type's `fields`, so `telo check` refuses a `bind` omitting a required field.
  - `bind` is an upsert: a changed need, such as a feature added in a later app version, binds again.
  - `provision` may return `version`, the observed version; one differing from `supplies.version` makes the offering unavailable (`the server reports version <v>, the offering states <w>`).
- An operation throws `ERR_PROVISIONER_NOT_READY` with a `displayMessage` while something it waits for is not there yet; any other declared throw is a failure.
- **Purpose:** a module with a `provisioner` key and no declared `metadata.purpose` has the purpose `provisioner`. `purpose: provisioner` written in metadata is `METADATA_INVALID_VALUE`, its message saying the key declares it; `purpose: solution` beside the key is `METADATA_PURPOSE_CONFLICT`, since deploying a provisioner as an app runs its workload and never its operations. Both are warnings that block `telo publish`. An `example` or `starter` may carry the key, so an example teaching how to write a provisioner is never offered to an operator.

### Operations (deploy contract)

`telo deploy provisioner <operation> --contract <1 | 2> --entry <path | oci://…#pin> --input <file>` joins `build` and `prepare` in the versioned deploy contract (`kernel/specs/deploy-contract.md`), with a vector file that the CLI's tests and the agent's reader both run; `cli/rust` owes it as it owes the other two. It reads the operation's inputs from one JSON file — a file, not standard input, since a Kubernetes Job has none. It loads and initializes the application, never runs its `targets:`, invokes the operation once and tears the application down. It writes one JSON document, `{ contract, telo, ok, diagnostics, refusals, state, message, outputs }`, and exits 0, 1 or 2 as the contract's other commands do. A release without the command exits 2 and writes nothing.

- **State:**
  - The operation returns → `ready`.
  - `ERR_PROVISIONER_NOT_READY` → `pending`, its `displayMessage` as the message.
  - Any other declared throw → `failing`, with its `displayMessage`.
  - `ok: false` (a load refusal, an undeclared throw) → `failing`, with the first diagnostic.

### Kubernetes module (`kubernetes`)

- `Kubernetes.NamespaceAccess`: a need type whose `parameters.rules` list `{ apiGroups, resources, verbs }` over namespaced resources, and whose fields give a run `server`, `namespace`, `caCertificate` and `tokenPath` (re-read, so a rotated token keeps working).
- `Kubernetes.Cluster`: a provider over that access (`access: !ref <need>`), as `Postgres.Connection` takes its need.
- `Kubernetes.Apply` applies server-side as field manager `telo`, forced, and answers the object read back. `Kubernetes.Get` answers the object, or null. `Kubernetes.Delete` waits until the object is gone.
- An `object` requires `apiVersion`, `kind` and `metadata.name`; its body is the API server's to validate.
- A kind the cluster does not serve is `ERR_KUBERNETES_KIND_NOT_SERVED`, read from API discovery; this is how a missing or too old operator is reported. Also `ERR_KUBERNETES_FORBIDDEN`, and `ERR_KUBERNETES_UNAVAILABLE` (retryable).
- Readiness is the caller's CEL over what `Apply` and `Get` answer. There is no waiting kind.

### Process and readiness modules

`Process.Instance` is a `Telo.Service` supervising one local program, so it starts only when targeted: an operation run loading the same application starts no program. Its `init()` allocates nothing visible. Its `run()` writes the files, runs `preStart`, starts the program, holds the kernel while it supervises, and returns what stops it, once readiness holds.

- `program` — a `Telo.HostPath` file: `!module-path { native, path }`, a module file or a host path. Then `args`, `env` (sensitive values redacted), `workingDirectory`.
- `files` — `{ <name>: { content, mode? } }`, written at every start, before `preStart`, into a private directory readable only by the process's user (`0600` by default; on Windows the directory's access rules stand in for modes). The directory is removed once the program and its `preStart` entries have ended, and at teardown. `content` is sensitive. Each file's path is the binding `files.<name>` in `args`, `env` and `preStart`, evaluated per start. This is systemd's `LoadCredential=`.
- `preStart` — one-shot programs run in order, each to exit 0, before `program` at every start, supervised restarts included. One whose `creates` path exists is skipped. A failing one throws `ERR_PROCESS_PRESTART_FAILED`, naming it with its last line of standard error. This is systemd's `ExecStartPre=` and Kubernetes' init containers.
- `ports` — `{ <name>: <port> }`, pushed in its status as `ports.<name>: { host, port }`.
- `readiness` — a list of `Readiness.Probe`; none means a `Readiness.TcpConnect` on every declared port.
- `restart: { policy: never | on-failure | always, backoff }`, `backoff` being `telo://manifest#/$defs/RetryPolicy`; `stop: { signal: TERM | INT | QUIT | KILL, grace }`. On Windows the signal is the console's break, then termination after `grace`.
- Containment is always on: `packages/process-containment` ends the whole tree with its owner. Each output line is logged with `stream: stdout | stderr`, a `preStart` entry's under `preStart: <name>`. Its status, `{ pid, state: starting | ready | exited, restarts, ports }`, is pushed and read by later steps.

`readiness` holds the abstract `Readiness.Probe` with `Readiness.LogMatch` and `Readiness.TcpConnect`. `container`'s `Readiness` and `LogReady` move there through a library migration, so the concept has one home.

### Native directories

`native:` `entry: directory`: an OCI layer is already a tar archive, so a directory entry is materialized by the existing native-layer path — read-only, cached by digest and shared by every module on the machine. `telo publish` refuses a missing directory or a selector gap as it refuses a missing file. The analyzer checks that a `!module-path { native }` name exists in the declaring module. Preparation checks an entry against the artifact's `layers:` index without fetching it; only a run fetches the layer.

### The two provisioners

Both are `Telo.Application`s in the standard library, `modules/postgres-provisioner` and `modules/cnpg-provisioner`, released units with their own tests, docs and changelogs, shown in full under **Examples**.

**`postgres-provisioner` (Docker, systemd and this computer).** One application whose workload is the PostgreSQL server and whose operations make and drop a claim's role and database. It ships a portable PostgreSQL build per platform as `native:` directories (linux amd64 and arm64 for gnu and musl, darwin amd64 and arm64, windows amd64), each pinned by the module's `sources:` with its licence among the module's notices.

- `targets:` names `server`, a `Process.Instance` supervising `postgres`.
  - `initdb` is a `preStart` entry, skipped once `PG_VERSION` exists, with the superuser password from its `Telo.GeneratedPassword` need written through `files`.
  - `pg_hba.conf` ships as a module file and is written through `files` at every start, outside the data directory. It admits the superuser with its password, every other role only to the database named like it (`sameuser`) with a password, and rejects the rest.
  - The server listens on `listenAddresses`, `*` by default: on Docker, systemd and Kubernetes the workload has a network of its own. The studio server's entry sets `localhost`, since the host driver shares the machine's network.
- `bind` and `unbind` run `psql` from the same build, with their script on standard input, through `Shell.Command`, reaching the server at `inputs.addresses.postgres` as the superuser.
  - `bind` creates the claim's role and the database it owns, idempotently, sets the role's password and revokes `CONNECT` from `PUBLIC`. `unbind` drops both.
  - A claim's password is the HKDF of the provisioner's `Telo.GeneratedSecretKey` over the claim id, so `bind` repeats with no stored state.
- `internal` is `postgresql://<role>:<password>@<host>:<port>/<database>`, from `inputs.addresses.postgres`. It has no `external` set: its build carries no certificate, and credentials would cross machines in plaintext.
- A release of the provisioner pins one PostgreSQL major. Data made by another major stops the server with PostgreSQL's own refusal, which becomes the offering's message; moving a major is the operator's dump and restore followed by a new entry, documented. Minors move when the operator moves `source`, and every claimant reconnects then.

**`cnpg-provisioner` (Kubernetes).** It names no `ports:` and no `targets:`, so nothing of it runs between operations; CNPG runs the database.

- Its variables are `image` (required; a CNPG PostgreSQL image tagged by version), `instances` (default 1), `storageSize` (default `10Gi`), `storageClass`, `features` (the need features its image carries: `pgvector`, `postgis`), `externalSourceRanges` (empty: no `external` set) and `operatorNamespace` (default `cnpg-system`).
- It asks, through `Kubernetes.NamespaceAccess`, for `postgresql.cnpg.io` `clusters`, `databases` and `databaseroles`, core `secrets` and `services`, and `networking.k8s.io` `networkpolicies`.
- `provision` applies a `Cluster` named `postgres` with `pg_hba` `hostssl sameuser all all scram-sha-256` then `host all all all reject`, so a role reaches only its own database whatever line CNPG appends. With `externalSourceRanges` it adds a managed LoadBalancer service admitting only those ranges. It applies its own NetworkPolicy admitting `operatorNamespace` and the source ranges. It is ready once the Cluster's `Ready` condition holds, reporting `status.phase` until then.
- `bind` applies a Secret with the claim's password, a `DatabaseRole` and a `Database` (reclaim `delete`) named `claim.name`, with the extensions the need's features map to (`pgvector` is `vector`, `postgis` is `postgis`). It is ready once both report `status.applied`, reporting their `status.message` until then, and, with an `external` set, once the load balancer has an address.
- `unbind` deletes the `Database`, then the `DatabaseRole` (CNPG keeps a role that owns a database terminating), then the Secret. `deprovision` deletes the NetworkPolicy and the Cluster.
- `supplies.version` is the tag of `image`'s last path segment up to its first `-`, so a registry port or a digest does not count (`17.2-standard-trixie` is 17.2.0). CNPG upgrades the major.
- `internal` is `postgresql://<role>:<password>@postgres-rw.<namespace>.svc:5432/<database>?sslmode=require`; `external` names the load balancer's `ip`, or its `hostname` where the provider gives one (AWS).
- `DatabaseRole` needs CNPG 1.30 or later; an older operator leaves the offering unavailable with `postgresql.cnpg.io/DatabaseRole is not served by this cluster`.

### Isolation

- **Per claim:** one role and one database, named from the claim's random id and never reused; `pg_hba` admits a role only to its own database.

### CLI and hub

- **CLI:** `telo deploy needs set … --offering`, `telo deploy claims list|delete` and `telo deploy offerings list`.
- **Hub:**
  - The `purpose` filter and the `purpose` member of `telo module manifest --json` gain the derived value `provisioner`: a module's declared purpose first, else `provisioner` when it carries the key, else none.
  - `find_provisioners` returns the modules whose purpose is `provisioner` and whose `supplies.kind` is the need type asked for, read from each one's `telo module manifest --json` report.
  - A need type's hub page lists its provisioners, and the hub's MCP instructions name the tool beside `find_implementations`.

### Documentation and release

**Pages and specs:**
- `docs/deploy/docker.md`: the `postgres-provisioner` default, `listenAddresses`, moving a major.
- `docs/guides/providing-needs.md`: a host's offerings, the CLI, moving a database to another target.
- A new `docs/extend/need-provisioners.md` for authors: the `provisioner` key, the operations and their inputs (`addresses` included), not-ready and retry, a workload through `targets:`, the derived purpose, publishing, `find_provisioners`.
- The analyzer and templating guides, and `kernel/specs/module-artifact.md`: the need table's reading of `provisioner`, `native:` directories and `!module-path { native }`.
- `kernel/specs/deploy-contract.md`: the `provisioner` command and member.

**Module docs:** `kubernetes`, `process`, `readiness`, `postgres-provisioner` and `cnpg-provisioner` get their `docs/` and README; `container`'s docs follow the move of its readiness kinds. The hub's container-testing guide in `apps/hub/guides/` follows the same move.

**Protocol docs and agent guides:**
- The deploy protocol README, with `cloud-parity.md` / `.json` and the `conformance/requests.json` / `refusals.json` vectors; the deploy-protocol README describes `NeedOffering` beside `StorageOffering`.
- The CLI's, analyzer's and hub's `CLAUDE.md`.

**Benefits ledger:** two entries in `docs/guides/what-you-get.md`.
- Under **Telo itself**: **A database per environment** — declare the postgres need, and a host with an offering creates, wires and removes the database.
- Under **For module authors**: **Supply your own need type** — publish an application with a `provisioner` key, and any host can install it by reference.

**Release:**
- `telo release floor` for every module writing `provisioner` or a widened shape.
- A fragment via `telo release add` for every released unit touched.

### Verify

- **A third-party provisioner:** an invented provisioner supplying `Acme.QueueAccess`, published to a test registry: `find_provisioners` returns it for `Acme.QueueAccess`.
- **Static checks:** `telo check` refuses
  - a `bind` omitting a required field of `supplies.kind`;
  - a `supplies.kind` that is not a need type, or not exported;
  - `provisioner` on a `Telo.Library` (`SCHEMA_VIOLATION`);
  - a `supplies` reading `resources` (`CEL_UNKNOWN_IDENTIFIER`);
  - `inputs.addresses.<port>` for a port the application does not declare with `exposure: network`;
  reports `METADATA_PURPOSE_CONFLICT` for `purpose: solution` beside the key and `METADATA_INVALID_VALUE` for `purpose: provisioner`, both refused by `telo publish`; and reports no `DEPENDENCY_CYCLE` on either provisioner.
- **Hub:** `purpose: [provisioner]` and `find_provisioners` both return `postgres-provisioner`; neither returns an example that carries a `provisioner` key.
- **Operations:**
  - `telo deploy provisioner bind` on `postgres-provisioner` starts no `postgres` process.
  - A release without the command exits 2 and writes no document.
- **Process:**
  - A boot of `postgres-provisioner` on an empty data directory runs `initdb` once with the generated password.
  - A second boot and a supervised restart skip it, and no `preStart: initialize` line is logged.
  - No file holding the password exists under the durable directory or the private directory once the server runs, and no log line holds it.
- **Kubernetes (fake cluster):**
  - Raising `instances` reaches the Cluster.
  - A claim stays `pending` with the `Database`'s `status.message` until it reports `applied`. Deleting a claim deletes its `Database` before its `DatabaseRole`.
  - A later app version asking for `pgvector` adds `vector` to the existing claim's `Database`.
  - A load balancer reporting only a `hostname` gives an `external` URL with it. An `image` behind a registry port with a digest states the tag's version.
- **Live** (`tests/live/`, a real CNPG operator at the supported versions): two claims' roles cannot connect to each other's databases, and a role without TLS is refused.
- **CLI:** `needs set --offering`, `claims list`, `claims delete` and `offerings list` print and refuse as in the examples. `provisioner.supplies.kind` completes need types, and `!module-path { native }` completes native names.
- **Migration:** a manifest using `Container.LogReady` is rewritten to `Readiness.LogMatch` by `telo migrate`, and both forms load.
- **Naming:** every "offering" in the surface names something a host lists or a claim picks; every "provisioner" names the published application, its key, its command, its hub entry or its run-time identity.

## Decisions

- **A provisioner and an offering are two things with two words**, as Kubernetes separates a `StorageClass` from its provisioner. The published code with the operations is a provisioner, the word Kubernetes and Score give the component that turns a claim into a resource and its values. The host's named, configured choice a claim picks is an offering, the word Telo already gives that relation in `StorageOffering`.
  - "Offering" everywhere loses: on the application it names a listing, not the thing, and on a hub every entry is offered.
  - "Provisioner" everywhere loses: it renames the host-side choice away from `StorageOffering`'s word and hides that one provisioner backs several offerings.
  - "Need provisioner" as the spelled name loses: the key already names its need type under `supplies`; the qualifier stays in prose and the doc path.
  - "Broker" describes a standing service this plan does not run; "provider" reads as the `Telo.Provider` capability; "driver" collides with the agent's drivers.
- **Product knowledge lives in published provisioners that the agent runs, one run per operation.** This is the exec-per-operation pattern of CNI plugins, credential helpers and Ansible modules: a provisioner acts only when a claim changes, so it has nothing to serve between operations.
  - A preset language in the agent loses: published or not, it is a second language beside Telo with its own checker, or it puts product knowledge in the agent.
  - Rust provisioners in the agent lose: third parties could never supply a need type.
  - A broker service (Open Service Broker, Crossplane functions) loses: an idle process per offering, a second wire protocol in two languages and a bearer secret, to answer calls a process start answers.
- **Operations run through a deploy-contract command,** `telo deploy provisioner`, because the contract exists exactly so that one telo release can run another across versions. Jobs owned by each driver without a command lose: four drivers would each define how inputs and results travel, and an agent update could silently mis-speak to a provisioner pinned to another release.
- **The declaration is a built-in key, `provisioner`, read by the need table,** which already resolves need types and types their fields. A module kind loses: the generic command would have to name the module, or read an annotation nothing else reads.
- **A provisioner's purpose is derived from its key, never declared.** Declaring it as well would make every provisioner author state one fact twice and learn a refusal that keeps the copies in agreement, and an example teaching how to write a provisioner could not be told from one to install.
- **A provisioner's long-running part is its own `targets:`.** Telo already separates loading an application from running its `targets:`, so one application serves both the workload and the operations with no mode key.
  - A second application in the artifact loses: a generated secret shared between the two would need a running parent or derivation in the agent, and the build would be declared twice.
  - `provision` asking the agent to run a server loses: it is an untyped request made at run time that `telo check` cannot see.
- **The address claimants reach is the typed input `addresses`.** Only the operations need it, and each runs once with input the host already knows. A kernel need type (`Telo.InternalAddress`) loses: a host-wide need type on every kernel and driver for one consumer that is a one-shot run.
- **`Process.Instance` is a `Telo.Service`.** A provider starts in `init()`, so every operation run loading the provisioner would start a second server.
- **Operations are idempotent ensures, and a repeated run is the retry.** Not ready is `pending` and runs again with backoff; a killed run is the same step again. OSB's `last_operation` polling loses: there is no service to poll.
- **Claims are `NeedClaim`**, the converged term (persistent volume claims, Crossplane claims), with reclaim semantics, and states and detachment spelled as a volume's.
- **Native builds ship as `native:` directories.** An archive plus an unpack kind would repeat per provisioner, into a mutable directory, what the layer format already does once, held to its digest.
- **Supervision is in its own module, `process`, not in `shell`.** `Shell.Host` composes commands on local, SSH or pod targets, and half of those cannot honour a restart policy or containment.
- **Readiness probes get their own module,** shared by `process` and `container`, so the concept has one home.
- **`preStart` orders one-shot programs before the supervised one**, at every start. A separate one-shot kind would run once per boot, never at a restart.
- **`files` are written by the kind to a private directory per start**, as systemd's `LoadCredential=` does. An author-named path under durable storage would leave secrets there for backups and copies.
- **Kubernetes rights are a need (`Kubernetes.NamespaceAccess`)**, granted only in the offering's own namespace. Readiness is the operation's CEL throwing `ERR_PROVISIONER_NOT_READY`, not a waiting kind.
- **`find_provisioners` is its own hub tool.** `find_implementations` answers abstracts and their kinds; stretching it to applications breaks its promise, and a need-type parameter on search would apply only to one purpose.
- **`listenAddresses` defaults to `*`, and the studio server sets `localhost`.** Docker, systemd and Kubernetes give a workload its own network; the host driver shares the machine's.
- **Isolation is by construction:** one role and database per claim, named from its random id; `pg_hba` written by the provisioner (`sameuser`, and on CNPG a closing `reject`, since CNPG appends a catch-all after custom lines); network admission per offering; the agent's own objects out of a provisioner's reach.
- **Version is stated, then observed; features are declared.** `supplies.version` gives a server not yet started a version to check, and `provision` may confirm it. The extensions an image carries cannot be observed, so the provisioner declares them.
- **Claim passwords are derived, not stored.** HKDF of the provisioner's generated key over the claim id keeps `bind` repeatable with no state, and on CNPG it requires `DatabaseRole`, so the floor is 1.30.
- **`postgres-provisioner` has no `external`:** its build carries no certificate, and a need value is only a URL, so credentials would cross machines in plaintext.
- **An offering keeps its PostgreSQL major.** A provisioner release pins one major; PostgreSQL refuses data from another major itself, and moving a major is a documented dump and restore.
- **No per-role connection limit:** a default cap breaks any app running two replicas of the module's pool of 20, and a cap reserves nothing of the server's `max_connections`.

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
production: deployed 1.0.0 (db supplied by offering postgres on shop-k8s)
```

### Choosing, listing and deleting

```console
$ telo deploy needs set shop db --offering postgres --env production
db in production: supplied by offering postgres. Saved; deploy to apply.

$ telo deploy needs set shop db url --offering postgres --env production
error: validation_failed — /body: a need is given values or an offering, not both

$ telo deploy needs set shop db --offering postgress --env production
db in production: supplied by offering postgress. Saved; deploy to apply.
$ telo deploy shop --env production
error: need_offering_unreachable — db names offering postgress, which no target reachable from production offers

$ telo deploy shop --env staging
error: need_offering_ambiguous — db: postgres, analytics; choose one with telo deploy needs set --offering

$ telo deploy shop --env preview-7
error: need_offering_incompatible — db asks for feature postgis; offering postgres carries pgvector

$ telo deploy offerings list
TARGET    OFFERING   PROVISIONER                                   TYPE                     VERSION  FEATURES  AVAILABLE
shop-k8s  postgres   oci://ghcr.io/telorun/cnpg-provisioner@1.0.0  postgres/DatabaseAccess  17.2.0   pgvector  yes
shop-k8s  analytics  oci://ghcr.io/telorun/cnpg-provisioner@1.0.0  postgres/DatabaseAccess  16.0.0   -         no: postgresql.cnpg.io/DatabaseRole is not served by this cluster
  grants: access (kubernetes/NamespaceAccess) postgresql.cnpg.io clusters, databases, databaseroles; secrets, services; networking.k8s.io networkpolicies

$ telo deploy claims list shop
ENVIRONMENT  NEED  OFFERING  TARGET    STATE    MESSAGE                              DELETES AT
production   db    postgres  shop-k8s  ready    -                                    -
staging      db    postgres  shop-k8s  failing  extension "vector" is not available  -
preview-42   -     postgres  shop-k8s  ready    -                                    2027-01-13

$ telo deploy claims delete shop clm_8f3k2 --env production
error: need_claim_attached — the claim is attached to need db; detach it first by setting the need's values or deploying a version without it.

$ telo deploy environments delete shop preview-42 --purge
preview-42: deleted with its data, volumes and the database of need claim clm_9a1c7.
```

```http
PUT /deploy/v1/environments/env_prod/needs/db
Content-Type: application/json

{ "offering": "postgres" }
```

```http
HTTP/1.1 200 OK
Content-Type: application/json

{ "need": "db", "offering": "postgres", "fields": [], "revision": "r_41" }
```

```http
GET /deploy/v1/targets/tgt_k8s
```

```http
HTTP/1.1 200 OK
Content-Type: application/json

{ "id": "tgt_k8s", "name": "shop-k8s", "needOfferings": [
  { "name": "postgres", "targetId": "tgt_k8s", "type": { "module": "oci://ghcr.io/telorun/postgres", "name": "DatabaseAccess" }, "version": "17.2.0", "features": ["pgvector"], "external": false, "available": true, "message": null,
    "grants": [ { "need": "access", "type": { "module": "oci://ghcr.io/telorun/kubernetes", "name": "NamespaceAccess" }, "parameters": { "rules": [
      { "apiGroups": ["postgresql.cnpg.io"], "resources": ["clusters", "databases", "databaseroles"], "verbs": ["get", "create", "patch", "delete"] },
      { "apiGroups": [""], "resources": ["secrets", "services"], "verbs": ["get", "create", "patch", "delete"] },
      { "apiGroups": ["networking.k8s.io"], "resources": ["networkpolicies"], "verbs": ["get", "create", "patch", "delete"] } ] } } ] },
  { "name": "analytics", "targetId": "tgt_k8s", "type": { "module": "oci://ghcr.io/telorun/postgres", "name": "DatabaseAccess" }, "version": "16.0.0", "features": [], "external": false, "available": false, "message": "postgresql.cnpg.io/DatabaseRole is not served by this cluster", "grants": [] }
] }
```

A placement lists what it reaches, here a machine target with no offering of its own reaching a cluster offering that has an `external` set:

```http
GET /deploy/v1/projects/prj_shop/placements
```

```http
HTTP/1.1 200 OK
Content-Type: application/json

{ "items": [ { "kind": "target", "targetId": "tgt_edge", "name": "edge-1", "needOfferings": [ { "name": "shared", "targetId": "tgt_k8s", "type": { "module": "oci://ghcr.io/telorun/postgres", "name": "DatabaseAccess" }, "version": "17.2.0", "features": [], "external": true, "available": true, "message": null, "grants": [] } ] } ], "nextCursor": null }
```

```http
GET /deploy/v1/projects/prj_shop/need-claims
```

```http
HTTP/1.1 200 OK
Content-Type: application/json

{ "items": [
  { "id": "clm_8f3k2", "environmentId": "env_prod", "appId": "app_shop", "need": "db", "detachedAt": null, "detachedFrom": null, "offering": "postgres", "targetId": "tgt_k8s", "state": "ready", "message": null, "deletesAt": null },
  { "id": "clm_9a1c7", "environmentId": "env_pr42", "appId": "app_shop", "need": null, "detachedAt": "2026-12-14T09:12:00Z", "detachedFrom": "db", "offering": "postgres", "targetId": "tgt_k8s", "state": "ready", "message": null, "deletesAt": "2027-01-13T09:12:00Z" }
], "nextCursor": null }
```

```http
DELETE /deploy/v1/environments/env_prod/need-claims/clm_8f3k2
```

```http
HTTP/1.1 409 Conflict
Content-Type: application/problem+json

{ "type": "about:blank", "title": "Need claim attached", "status": 409, "code": "need_claim_attached", "detail": "The claim is attached to need db." }
```

### Deployment outcomes

```json
{ "code": "need_offering_ambiguous", "message": "More than one offering can supply a need of this app.", "detail": "db: postgres, analytics; choose one with telo deploy needs set --offering" }
```

```json
{ "code": "need_offering_incompatible", "message": "The offering cannot supply what a need of this app asks for.", "detail": "db asks for feature postgis; offering postgres carries pgvector" }
```

```json
{ "code": "need_offering_unreachable", "message": "No offering this environment reaches can supply a need of this app.", "detail": "db names offering postgress, which no target reachable from production offers" }
```

```json
{ "code": "need_claim_unavailable", "message": "A database this app needs could not be made.", "detail": "postgres: Setting up primary" }
```

### Refusals

```http
HTTP/1.1 409 Conflict
Content-Type: application/problem+json

{ "type": "about:blank", "title": "Need claims exist", "status": 409, "code": "need_claim_exists", "detail": "The target hosts databases of need claims; delete them first.", "needClaimIds": ["clm_9a1c7"] }
```

```http
HTTP/1.1 409 Conflict
Content-Type: application/problem+json

{ "type": "about:blank", "title": "Offering unreachable", "status": 409, "code": "need_offering_unreachable", "errors": [ { "pointer": "/body/toTargetId", "code": "need_offering_unreachable", "message": "Offering postgres has no external value set, so this target cannot reach claim clm_8f3k2." } ] }
```

### One operation run

The agent runs `bind` of the `postgres` offering's provisioner on Docker:

```console
$ telo deploy provisioner bind --contract 2 --entry oci://ghcr.io/telorun/postgres-provisioner@1.0.0#sha256:4be1… --input /run/provisioner/input.json
```

```json
{ "addresses": { "postgres": { "host": "10.88.4.2", "port": 5432 } }, "claim": { "name": "c8f3k2", "id": "clm_8f3k2" }, "need": { "path": "db", "version": ">=16.0.0", "features": [], "parameters": {} } }
```

```json
{ "contract": 2, "telo": "0.150.0", "ok": true, "diagnostics": [], "refusals": [], "state": "ready", "message": null, "outputs": { "internal": { "url": "postgresql://c8f3k2:…@10.88.4.2:5432/c8f3k2" }, "external": null } }
```

While the server is still starting:

```json
{ "contract": 2, "telo": "0.150.0", "ok": true, "diagnostics": [], "refusals": [], "state": "pending", "message": "psql: error: connection to server at \"10.88.4.2\", port 5432 failed: FATAL: the database system is starting up", "outputs": null }
```

### `postgres-provisioner`

`pg_hba.conf`, `sql/create-claim.sql` and `sql/drop-claim.sql` ship beside the manifest. The create script reads the role and password with `\getenv`, creates the role `WHERE NOT EXISTS`, sets its password, creates its database `WHERE NOT EXISTS` and revokes `CONNECT` from `PUBLIC`, each through `format('%I' / '%L')` and `\gexec`. The drop script drops the database `WITH (FORCE)` and then the role, both `IF EXISTS`.

```yaml
kind: Telo.Application
metadata:
  name: PostgresProvisioner
  version: 1.0.0
  description: >-
    Gives a host's applications their own PostgreSQL databases on a server the host runs
    itself, with nothing set up by hand: one database and one login role per claim,
    reachable only from the claim's environment and dropped when the claim is removed.
imports:
  Process: oci://ghcr.io/telorun/process@1.0.0
  Shell: oci://ghcr.io/telorun/shell@0.13.4
  Crypto: oci://ghcr.io/telorun/crypto@0.2.3
  Postgres: oci://ghcr.io/telorun/postgres@0.15.0
variables:
  listenAddresses: { env: POSTGRES_LISTEN_ADDRESSES, type: string, default: "*" }
needs:
  data: { kind: Telo.DurableDirectory, parameters: { size: 10Gi } }
  superuser:
    kind: Telo.GeneratedPassword
    parameters:
      length: 32
      characterSets: [{ characters: ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 }]
  claimSecret: { kind: Telo.GeneratedSecretKey, parameters: { bytes: 32, encoding: base64url } }
ports:
  postgres: { env: PGPORT, protocol: postgresql, exposure: network }
native:
  - { name: postgresql, entry: directory, format: program, os: linux, arch: amd64, libc: gnu, path: ./native/linux-amd64-gnu }
  - { name: postgresql, entry: directory, format: program, os: linux, arch: amd64, libc: musl, path: ./native/linux-amd64-musl }
  - { name: postgresql, entry: directory, format: program, os: linux, arch: arm64, libc: gnu, path: ./native/linux-arm64-gnu }
  - { name: postgresql, entry: directory, format: program, os: linux, arch: arm64, libc: musl, path: ./native/linux-arm64-musl }
  - { name: postgresql, entry: directory, format: program, os: darwin, arch: amd64, path: ./native/darwin-amd64 }
  - { name: postgresql, entry: directory, format: program, os: darwin, arch: arm64, path: ./native/darwin-arm64 }
  - { name: postgresql, entry: directory, format: program, os: windows, arch: amd64, path: ./native/windows-amd64 }
targets:
  - !ref server
provisioner:
  supplies: { kind: Postgres.DatabaseAccess, version: 17.2.0, features: [], external: false }
  bind:
    kind: Telo.Sequence
    steps:
      - name: password
        invoke: { kind: Crypto.DeriveKey }
        inputs:
          secret: !cel "resources.claimSecret.key"
          info: !cel "inputs.claim.id"
          length: 24
          encoding: base64url
      - name: create
        invoke: { kind: Shell.Command, host: !ref local }
        inputs:
          command: !module-path { native: postgresql, path: bin/psql }
          args: [--set=ON_ERROR_STOP=1, --no-align, --tuples-only, --file=-]
          env:
            PGHOST: !cel "inputs.addresses.postgres.host"
            PGPORT: !cel "string(inputs.addresses.postgres.port)"
            PGUSER: postgres
            PGPASSWORD: !cel "resources.superuser.password"
            CLAIM_ROLE: !cel "inputs.claim.name"
            CLAIM_PASSWORD: !cel "steps.password.result.key"
          stdin: !include-text sql/create-claim.sql
      - name: failed
        if: !cel "steps.create.result.exitCode != 0"
        then:
          - { name: retry, throw: { code: ERR_PROVISIONER_NOT_READY, displayMessage: !cel "steps.create.result.stderr" } }
    outputs:
      internal:
        url: !interpolate "postgresql://${{ inputs.claim.name }}:${{ steps.password.result.key }}@${{ inputs.addresses.postgres.host }}:${{ inputs.addresses.postgres.port }}/${{ inputs.claim.name }}"
  unbind:
    kind: Telo.Sequence
    steps:
      - name: drop
        invoke: { kind: Shell.Command, host: !ref local }
        inputs:
          command: !module-path { native: postgresql, path: bin/psql }
          args: [--set=ON_ERROR_STOP=1, --no-align, --tuples-only, --file=-]
          env:
            PGHOST: !cel "inputs.addresses.postgres.host"
            PGPORT: !cel "string(inputs.addresses.postgres.port)"
            PGUSER: postgres
            PGPASSWORD: !cel "resources.superuser.password"
            CLAIM_ROLE: !cel "inputs.claim.name"
          stdin: !include-text sql/drop-claim.sql
      - name: failed
        if: !cel "steps.drop.result.exitCode != 0"
        then:
          - { name: retry, throw: { code: ERR_PROVISIONER_NOT_READY, displayMessage: !cel "steps.drop.result.stderr" } }
---
kind: Process.Instance
metadata: { name: server }
program: !module-path { native: postgresql, path: bin/postgres }
env:
  PGDATA: !cel "string(resources.data.path.joinPath('pgdata'))"
files:
  password: { content: !cel "resources.superuser.password" }
  hba: { content: !include-text pg_hba.conf }
preStart:
  - name: initialize
    program: !module-path { native: postgresql, path: bin/initdb }
    args:
      - --username=postgres
      - --auth=scram-sha-256
      - !interpolate "--pwfile=${{ files.password }}"
    creates: !cel "resources.data.path.joinPath('pgdata/PG_VERSION')"
args:
  - -c
  - !interpolate "listen_addresses=${{ variables.listenAddresses }}"
  - -c
  - !interpolate "port=${{ ports.postgres }}"
  - -c
  - !interpolate "hba_file=${{ files.hba }}"
ports:
  postgres: !cel "ports.postgres"
restart: { policy: always }
stop: { signal: INT, grace: 30s }
---
kind: Shell.LocalHost
metadata: { name: local }
```

### `cnpg-provisioner`

```yaml
kind: Telo.Application
metadata:
  name: CnpgProvisioner
  version: 1.0.0
  description: >-
    Gives the applications of a Kubernetes host their own PostgreSQL databases on a
    CloudNativePG cluster it makes and keeps: one database and one login role per claim,
    TLS required, reachable from claim environments and optionally from listed addresses.
imports:
  Kubernetes: oci://ghcr.io/telorun/kubernetes@1.0.0
  Crypto: oci://ghcr.io/telorun/crypto@0.2.3
  Postgres: oci://ghcr.io/telorun/postgres@0.15.0
variables:
  image:
    env: CNPG_IMAGE
    type: string
    pattern: "^([^/@]+/)*[^/:@]+:[0-9]+(\\.[0-9]+)*(-[A-Za-z0-9._-]+)?(@sha256:[0-9a-f]{64})?$"
  instances: { env: CNPG_INSTANCES, type: integer, minimum: 1, default: 1 }
  storageSize: { env: CNPG_STORAGE_SIZE, type: string, default: 10Gi }
  storageClass: { env: CNPG_STORAGE_CLASS, type: string, default: "" }
  features: { env: CNPG_FEATURES, type: array, items: { enum: [pgvector, postgis] }, default: [] }
  externalSourceRanges: { env: CNPG_EXTERNAL_SOURCE_RANGES, type: array, items: { type: string }, default: [] }
  operatorNamespace: { env: CNPG_OPERATOR_NAMESPACE, type: string, default: cnpg-system }
needs:
  access:
    kind: Kubernetes.NamespaceAccess
    parameters:
      rules:
        - { apiGroups: [postgresql.cnpg.io], resources: [clusters, databases, databaseroles], verbs: [get, create, patch, delete] }
        - { apiGroups: [""], resources: [secrets, services], verbs: [get, create, patch, delete] }
        - { apiGroups: [networking.k8s.io], resources: [networkpolicies], verbs: [get, create, patch, delete] }
  claimSecret: { kind: Telo.GeneratedSecretKey, parameters: { bytes: 32, encoding: base64url } }
provisioner:
  supplies:
    kind: Postgres.DatabaseAccess
    version: !cel >-
      cel.bind(segments, variables.image.split('@')[0].split('/'),
        segments[size(segments) - 1].split(':')[1].split('-')[0])
    features: !cel "variables.features"
    external: !cel "size(variables.externalSourceRanges) > 0"
  provision:
    kind: Telo.Sequence
    steps:
      - name: cluster
        invoke: { kind: Kubernetes.Apply, cluster: !ref kube }
        inputs:
          object:
            apiVersion: postgresql.cnpg.io/v1
            kind: Cluster
            metadata: { name: postgres }
            spec:
              instances: !cel "variables.instances"
              imageName: !cel "variables.image"
              storage: !cel >-
                {'size': variables.storageSize, ?'storageClass': variables.storageClass == '' ? optional.none() : optional.of(variables.storageClass)}
              postgresql:
                pg_hba: [hostssl sameuser all all scram-sha-256, host all all all reject]
              managed: !cel >-
                size(variables.externalSourceRanges) == 0 ? {} : {'services': {'additional': [{
                  'selectorType': 'rw',
                  'serviceTemplate': {
                    'metadata': {'name': 'postgres-external'},
                    'spec': {'type': 'LoadBalancer', 'loadBalancerSourceRanges': variables.externalSourceRanges}}}]}}
      - name: admission
        invoke: { kind: Kubernetes.Apply, cluster: !ref kube }
        inputs:
          object:
            apiVersion: networking.k8s.io/v1
            kind: NetworkPolicy
            metadata: { name: cnpg }
            spec:
              podSelector: { matchLabels: { cnpg.io/cluster: postgres } }
              policyTypes: [Ingress]
              ingress: !cel >-
                [{'from': [{'namespaceSelector': {'matchLabels': {'kubernetes.io/metadata.name': variables.operatorNamespace}}}]}]
                + (size(variables.externalSourceRanges) == 0 ? [] : [{
                    'from': variables.externalSourceRanges.map(r, {'ipBlock': {'cidr': r}}),
                    'ports': [{'port': 5432}]}])
      - name: starting
        if: !cel >-
          !steps.cluster.result.object.?status.?conditions.orValue([])
            .exists(c, c.type == 'Ready' && c.status == 'True')
        then:
          - name: wait
            throw:
              code: ERR_PROVISIONER_NOT_READY
              displayMessage: !cel "steps.cluster.result.object.?status.?phase.orValue('the cluster is starting')"
  deprovision:
    kind: Telo.Sequence
    steps:
      - name: admission
        invoke: { kind: Kubernetes.Delete, cluster: !ref kube }
        inputs: { apiVersion: networking.k8s.io/v1, kind: NetworkPolicy, name: cnpg }
      - name: cluster
        invoke: { kind: Kubernetes.Delete, cluster: !ref kube }
        inputs: { apiVersion: postgresql.cnpg.io/v1, kind: Cluster, name: postgres }
  bind:
    kind: Telo.Sequence
    steps:
      - name: password
        invoke: { kind: Crypto.DeriveKey }
        inputs:
          secret: !cel "resources.claimSecret.key"
          info: !cel "inputs.claim.id"
          length: 24
          encoding: base64url
      - name: credentials
        invoke: { kind: Kubernetes.Apply, cluster: !ref kube }
        inputs:
          object:
            apiVersion: v1
            kind: Secret
            metadata: { name: !interpolate "${{ inputs.claim.name }}-credentials" }
            type: kubernetes.io/basic-auth
            stringData:
              username: !cel "inputs.claim.name"
              password: !cel "steps.password.result.key"
      - name: role
        invoke: { kind: Kubernetes.Apply, cluster: !ref kube }
        inputs:
          object:
            apiVersion: postgresql.cnpg.io/v1
            kind: DatabaseRole
            metadata: { name: !cel "inputs.claim.name" }
            spec:
              cluster: { name: postgres }
              name: !cel "inputs.claim.name"
              login: true
              passwordSecret: { name: !interpolate "${{ inputs.claim.name }}-credentials" }
              databaseRoleReclaimPolicy: delete
      - name: database
        invoke: { kind: Kubernetes.Apply, cluster: !ref kube }
        inputs:
          object:
            apiVersion: postgresql.cnpg.io/v1
            kind: Database
            metadata: { name: !cel "inputs.claim.name" }
            spec:
              cluster: { name: postgres }
              name: !cel "inputs.claim.name"
              owner: !cel "inputs.claim.name"
              databaseReclaimPolicy: delete
              extensions: !cel "inputs.need.features.map(f, {'name': f == 'pgvector' ? 'vector' : f, 'ensure': 'present'})"
      - name: externalService
        invoke: { kind: Kubernetes.Get, cluster: !ref kube }
        inputs: { apiVersion: v1, kind: Service, name: postgres-external }
      - name: pending
        if: !cel >-
          !(steps.role.result.object.?status.?applied.orValue(false)
            && steps.database.result.object.?status.?applied.orValue(false))
          || (size(variables.externalSourceRanges) > 0
            && !steps.externalService.result.object.?status.?loadBalancer.?ingress[?0].hasValue())
        then:
          - name: wait
            throw:
              code: ERR_PROVISIONER_NOT_READY
              displayMessage: !cel >-
                steps.database.result.object.?status.?message.orValue(
                  steps.role.result.object.?status.?message.orValue('the database is being made'))
    outputs:
      internal:
        url: !interpolate "postgresql://${{ inputs.claim.name }}:${{ steps.password.result.key }}@postgres-rw.${{ resources.access.namespace }}.svc:5432/${{ inputs.claim.name }}?sslmode=require"
      external: !cel >-
        size(variables.externalSourceRanges) == 0 ? null : cel.bind(i,
          steps.externalService.result.object.?status.?loadBalancer.?ingress[?0].orValue({}),
          {'url': 'postgresql://' + inputs.claim.name + ':' + steps.password.result.key + '@'
            + (has(i.ip) ? i.ip : i.hostname) + ':5432/' + inputs.claim.name + '?sslmode=require'})
  unbind:
    kind: Telo.Sequence
    steps:
      - name: database
        invoke: { kind: Kubernetes.Delete, cluster: !ref kube }
        inputs: { apiVersion: postgresql.cnpg.io/v1, kind: Database, name: !cel "inputs.claim.name" }
      - name: role
        invoke: { kind: Kubernetes.Delete, cluster: !ref kube }
        inputs: { apiVersion: postgresql.cnpg.io/v1, kind: DatabaseRole, name: !cel "inputs.claim.name" }
      - name: credentials
        invoke: { kind: Kubernetes.Delete, cluster: !ref kube }
        inputs: { apiVersion: v1, kind: Secret, name: !interpolate "${{ inputs.claim.name }}-credentials" }
---
kind: Kubernetes.Cluster
metadata: { name: kube }
access: !ref access
```

### A third-party provisioner

The author of a module declaring `Acme.QueueAccess` writes an application whose `provisioner` key says `supplies: { kind: Acme.QueueAccess, … }`, with its own `bind` and `unbind` (and a workload in `targets:` when the queue server is its own to run), checks it and publishes it like any module:

```console
$ telo check ./rabbitmq-provisioner
$ telo publish ./rabbitmq-provisioner --to oci://registry.acme.dev/rabbitmq-provisioner
published oci://registry.acme.dev/rabbitmq-provisioner@1.0.0
```

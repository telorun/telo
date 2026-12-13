---
status: draft
priority: high
depends-on: [2026-12-14-module-purpose.md]
packages: [apps/agent, apps/control-plane, apps/studio-server, apps/studio, apps/hub, apps/authoring-agent, packages/agent-protocol, packages/deploy-protocol, kernel, analyzer, templating, sdk, cli, modules/kubernetes, modules/process, modules/readiness, modules/container, modules/postgres-provisioner, modules/cnpg-provisioner, docs]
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

- `needOfferings` — agent configuration key (`config.yaml`, `TELO_AGENT_CONFIG`, `config-schema.json`) and `telo-agent` chart value: a list of `{ name, source, variables?, secrets?, needs? }`; `name` unique per control plane, a lowercase DNS label of at most 24 characters; `source` names a provisioner, and `source`, `variables`, `secrets` and `needs` mean what they mean on an import's object form.
- Agent start refusal naming `needOfferings.<i>.variables.<key>`, `.secrets.<key>` or `.needs.<path>` when the provisioner refuses the value.
- Agent state `<state>/need-offerings/<name>/` — the offering's secret seed, the telo release its provisioner runs with, its workload record and its operation-run records; on the machine's teardown list.
- Kubernetes namespace `<prefix>-offering-<name>`, holding the ServiceAccount, Role and RoleBinding `provisioner`, the operation Jobs, and, when the provisioner has a workload, the Service and NetworkPolicy `workload`.
- `provisioner` — key on `Telo.Application`: `supplies { kind, version, features, external }`; operations `bind` and `unbind` (required), `provision` and `deprovision` (optional); their inputs `addresses`, `claim`, `need`; `bind`'s outputs `internal`, `external`; `provision`'s output `version`; throw code `ERR_PROVISIONER_NOT_READY`.
- Deploy contract command `telo deploy provisioner <provision | bind | unbind | deprovision> --contract <1 | 2> --entry <path | oci://…#pin> --input <file>`, and its document `{ contract, telo, ok, diagnostics, refusals, state, message, outputs }`.
- Deploy contract member `provisioner` — `{ supplies, workload }` in the build document, in `closure.json` and in `telo module manifest --json` of an application; null for an application with no `provisioner`.
- Agent protocol: facts `needOfferings` (`name`, `type`, `version`, `features`, `external`, `available`, `message`, `grants` — each `{ need, type, parameters }`); desired item kind `needClaim`; observed `needClaims` (`state`, `message`, sealed value sets `internal` / `external`); feature `needClaims`.
- Deploy protocol: shape `NeedOffering` (`name`, `targetId`, `type`, `version`, `features`, `external`, `available`, `message`, `grants`); `Target.needOfferings` (hosted) and a placement's `needOfferings` (reached); shape `NeedClaim` (`id`, `environmentId`, `appId`, `need`, `detachedAt`, `detachedFrom`, `offering`, `targetId`, `state` — `pending` | `ready` | `failing` | `deleting` — `message`, `deletesAt`); `GET environments/{environment}/need-claims` `listNeedClaims`, `DELETE environments/{environment}/need-claims/{claim}` `deleteNeedClaim`, `GET projects/{project}/need-claims` `listProjectNeedClaims`; `SetNeedValues.offering`; feature `needClaims`; audit action `need_claim.deleted`, and `offering` in `need.set`'s metadata.
- Outcome codes `need_offering_ambiguous`, `need_offering_incompatible` (app), `need_offering_unreachable`, `need_claim_unavailable` (placement).
- Refusal codes `need_claim_attached` (409, `deleteNeedClaim`), `need_claim_exists` (409, `deleteTarget`, extension `needClaimIds`), `need_offering_unreachable` (409, `drainTarget` at `/body/toTargetId`).
- Offering messages: `offering <name> is offered by target <target> already`; `offering <name> is not configured`; `offering <name> needs <path> (<type>), which this host does not supply`; `offering <name> asks for cluster-scoped <group>/<resource>`; `the server reports version <v>, the offering states <w>`; `the operation ended without an answer`; otherwise an operation's own `displayMessage`.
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
- Compose install — the agent configuration it writes gains `needOfferings: [{ name: postgres, source: oci://ghcr.io/telorun/postgres-provisioner@<v> }]`.
- `telo-studio-server` — its agent's default configuration gains `needOfferings: [{ name: postgres, source: oci://ghcr.io/telorun/postgres-provisioner@<v>, variables: { listenAddresses: localhost } }]`, and its release carries that provisioner's prepared closure without its native layers.
- Chart role `<release>-namespace` — gains `escalate` and `bind` on `roles`; `<release>-confinement` admits a Role or RoleBinding only in an offering namespace and refuses the ServiceAccount `provisioner` any create, update or delete of an object labelled `deploy.telo.run/machine`; `cluster_rights` checks both.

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

**Performance:** None on any hot path; each operation is one telo process start (a Job start on Kubernetes), claims reconcile at the cadence volumes do, and a deployment waits for its claim only on first use.
**Complexity:** one deploy-contract command with an operation-run path per driver beside preparations, a provisioner workload path, and a claim lifecycle in the control plane twinning volumes; three new modules and two provisioner applications in the standard library; one built-in key read by the need table and two widened shapes across analyzer, kernel and templating.

## Solution

### Provisioners and offerings

A **provisioner** is a published `Telo.Application` with a `provisioner` key: it states which need type it supplies and holds the operations that make and remove what supplies it. It is published, signed and found like any module. An **offering** is a host's named, configured installation of a provisioner — the entry a claim picks, as a volume picks a `StorageOffering`. One provisioner can back several offerings.

An agent's configuration lists `needOfferings`. An entry names a provisioner by `source`, a pinned OCI reference, with the `variables`, `secrets` and `needs` it takes. Naming its pinned `source` is the operator's consent to what the provisioner declares, its Kubernetes rights included, so new rights arrive only when the operator moves the version.

At its start and at every change of an entry, the agent fetches the `source` through the control plane's mirror (manifest and controller layers only) and prepares it with the entry's values, as it prepares an application. An entry whose values the provisioner refuses refuses the agent's start, naming the key. Nothing runs yet.

- **Facts** come from the preparation, with nothing running. The `provisioner` member carries `supplies`, compile-evaluated over the variables, and `workload`, whether the application names `targets:`. Grants come from its needs report, and availability from what the host supplies. A version is read with missing parts zero (`17` is 17.0.0).
- **The telo release** an offering's provisioner runs with is the one the control plane offers by default at its first preparation, among those its `requires.telo` admits. It is recorded per offering and moves only when `source` moves, so an agent update moves no offering and restarts no server.
- **Every run of an offering gets the same supplies,** its workload and every operation alike:
  - `TELO_HOST_SECRET_SEED`, from one seed per offering kept in `<state>/need-offerings/<name>/`, so its `Telo.GeneratedPassword` and `Telo.GeneratedSecretKey` needs derive identical values in every run;
  - `Telo.DurableDirectory`, from the offering's one volume;
  - `Kubernetes.NamespaceAccess`, on Kubernetes;
  - the entry's `variables`, `secrets` and `needs` (field by field or by name, as at an import).
  An unsupplied required need leaves the offering unavailable (`offering <name> needs <path> (<type>), which this host does not supply`).
- **The workload.** A provisioner naming `targets:` has a workload: the agent runs the same closure as an ordinary workload outside any project, from the offering's first claim until the entry is gone and no claim on it is left, restarted if it ends. Its native layer is fetched at its first start. A provisioner naming no `targets:` runs nothing between operations.
- **The operations.** Each operation is one run of `telo deploy provisioner`, which exits when the operation is done. The agent runs it on its driver: as a Job in `<prefix>-offering-<name>` under the ServiceAccount `provisioner`, its document returned through the relay's `PUT /result` as a preparation's is; as a container on the offering's own network on Docker; as a transient unit on systemd, as a preparation is; as a contained child on the host driver. A run sees the provisioner's closure read-only and nothing of the agent's.
- **Lifecycle:** `provision`, when declared, runs once the workload, when there is one, reports ready. `bind` runs for each claim once `provision` is ready. `unbind` runs when a claim is deleted. Once the entry is gone and every `unbind` is ready, `deprovision` runs; then the workload stops and the offering's volume or namespace is deleted.
- An entry removed from the configuration while claims exist is reported `offering <name> is not configured`; its claims are `failing`, and running instances keep their values. A rename is a removal plus a new offering.
- An offering whose name another target already offers is unavailable on the later target.
- Every driver runs provisioners: Docker, systemd, the host driver and Kubernetes. Off Kubernetes, a provisioner needing `Kubernetes.NamespaceAccess` leaves its offering unavailable through the unsupplied-need message.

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
  - A run that ends with no document (killed, out of memory, its node lost) or outlives its bound → `pending`, with `the operation ended without an answer`.
- **Retry:**
  - A `pending` operation runs again with exponential backoff from 5 seconds, capped at 60 seconds.
  - A `failing` one runs again at the next change of the claim's generation or of the offering's `source` or values, and otherwise every 10 minutes.
  - A run is bounded at 10 minutes. Operations return `ERR_PROVISIONER_NOT_READY` rather than wait.
- **Concurrency and order:**
  - At most one run per offering and claim at a time, so `bind` and `unbind` of one claim are serialized; at most 4 runs per offering at once.
  - A run is recorded before it starts. A Kubernetes Job is named from the claim, the operation and the generation, so a restarted agent adopts a running Job rather than starting a second.
  - On Kubernetes, a Job mounting a `ReadWriteOnce` offering volume runs on the workload's node, as volume copies do.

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
- **Kubernetes:** an offering runs in `<prefix>-offering-<name>`, a namespace labelled with the install. It outlives `helm uninstall`, is kept by a teardown without `purge` and while any claim on it exists, and goes with `purge`.
  - The ServiceAccount `provisioner`, which every operation Job and the workload run under, is bound by the Role and RoleBinding `provisioner` to exactly the rules of the provisioner's `Kubernetes.NamespaceAccess` need, in that namespace only. A rule naming a cluster-scoped resource leaves the offering unavailable (`offering <name> asks for cluster-scoped <group>/<resource>`).
  - With a workload, the Service `workload` selects its pod for each of its `exposure: network` ports, and the NetworkPolicy `workload` admits to them this install's app namespaces holding a claim on the offering and the offering's own operation Jobs. Session namespaces are never admitted: editor sessions receive no need values.
  - Policies only add, so a provisioner's own NetworkPolicies widen and never narrow. `<release>-confinement` refuses the ServiceAccount `provisioner` any create, update or delete of an object labelled `deploy.telo.run/machine`, so a provisioner cannot touch the agent's Service, NetworkPolicy, Role or RoleBinding.
  - The chart's `<release>-namespace` gains `escalate` and `bind` on `roles`; `<release>-confinement` admits a Role or RoleBinding only in an offering namespace; `cluster_rights` checks both and checks that another control plane's agent can touch none of them.
- **Docker and systemd:** the offering's workload and operation runs share a network, range and service address of the offering's own; the packet filter admits to the workload's ports the environments holding a claim on it and the offering's operation runs.
- **The host driver:** the workload and every operation run are contained children; the studio server's offering listens on loopback only.

### Claims (control plane)

A `NeedClaim` is one database: environment, need path, offering, hosting target, state, `deletesAt`. It twins a volume, and is shown detached as a volume is (`need` null, `detachedAt`, `detachedFrom`).

- **Which offering:** a need with an attached claim keeps it. Every deployment checks that the claim's offering still covers the need's version and features (`need_offering_incompatible`) and still reaches the environment (`need_offering_unreachable`), and never re-resolves it.
  - A need of a module-declared type with no values and no claim gets one at the deployment that first needs it. It comes from the offering `setNeed` named, else from the single offering reaching the environment: on its own target through `internal`, or another target's through `external`, the own target's preferred.
  - Two offerings in the preferred group fail the deployment `need_offering_ambiguous`. A version or feature not covered fails it `need_offering_incompatible`. A named offering that is unknown or cannot reach the environment fails it `need_offering_unreachable`. With no offering at all, the need is left as today.
  - Values set by `setNeed` always win. Naming another offering for a need with a claim detaches that claim and makes a new, empty one.
- **Values:** the hosting agent reports each value set sealed to the control plane's key. The control plane seals it again for the environment and records it with the deployment as need values, so the instance reads `TELO_NEED_<PATH>__URL` as it would from `setNeed`.
  - A deployment waits for its claim up to 15 minutes before its rollout deadline starts. Past that, it fails `need_claim_unavailable` with the claim's message in `detail`, and the claim keeps reconciling so that a redeploy takes it.
  - A changed value fingerprint is a rollout. Restores and adoption take claims as they take volumes.
- **Detach and delete:** a version no longer declaring the need, values set over it, another offering named, or a deleted environment detaches the claim, with `deletesAt` 30 days later. A deployment declaring the need again, or `unsetNeed`, before then takes it back.
  - At `deletesAt` the agent runs `unbind`.
  - `deleteNeedClaim` (admin, audited `need_claim.deleted`) deletes a detached claim now; an attached one is refused `need_claim_attached`.
  - A `purge` of the environment or its app deletes its claims at once.
- **Drains and targets:** a drain moves only the environment. Its claims stay on their hosting target, and the destination gets the value set it reaches, or is refused `need_offering_unreachable` where there is none. `deleteTarget` is refused `need_claim_exists` while the target hosts any claim, naming them. Telo never moves a database between offerings: retiring a target that hosts claims is the operator's documented dump from the old server and restore into the new claim.

### Studio, CLI and hub

- **Studio:**
  - The need editor offers **Values** or **Offering**: the offerings the environment's placement reaches, with version and features, and "Default" where one is preferred.
  - The environment gets a **Claims** panel beside Volumes: offering, hosting target, state, message, `deletesAt`, and Delete for admins.
  - A target's page lists its offerings with their provisioner, version, features, any unavailable message and the grants.
  - The project's deletion view lists `listProjectNeedClaims`.
  - The Application form edits `provisioner`, completing `supplies.kind` with need types.
- **CLI:** `telo deploy needs set … --offering`, `telo deploy claims list|delete` and `telo deploy offerings list`.
- **Hub:**
  - The `purpose` filter and the `purpose` member of `telo module manifest --json` gain the derived value `provisioner`: a module's declared purpose first, else `provisioner` when it carries the key, else none.
  - `find_provisioners` returns the modules whose purpose is `provisioner` and whose `supplies.kind` is the need type asked for, read from each one's `telo module manifest --json` report.
  - A need type's hub page lists its provisioners, and the hub's MCP instructions name the tool beside `find_implementations`.

### Documentation and release

**Pages and specs:**
- `docs/deploy/kubernetes.md`: offerings and provisioners, the namespace, Jobs, policy and rights, consent by version, the CNPG floor, renaming and removing an offering.
- `docs/deploy/docker.md`, `docs/deploy/machines.md` (offerings on systemd), and the control plane's and the studio server's READMEs: the `postgres-provisioner` default, `listenAddresses`, moving a major.
- `docs/guides/providing-needs.md`: a host's offerings, the CLI, moving a database to another target.
- A new `docs/extend/need-provisioners.md` for authors: the `provisioner` key, the operations and their inputs (`addresses` included), not-ready and retry, a workload through `targets:`, the derived purpose, publishing, `find_provisioners`.
- The analyzer and templating guides, and `kernel/specs/module-artifact.md`: the need table's reading of `provisioner`, `native:` directories and `!module-path { native }`.
- `kernel/specs/deploy-contract.md`: the `provisioner` command and member.

**Module docs:** `kubernetes`, `process`, `readiness`, `postgres-provisioner` and `cnpg-provisioner` get their `docs/` and README; `container`'s docs follow the move of its readiness kinds. The hub's container-testing guide in `apps/hub/guides/` follows the same move.

**Protocol docs and agent guides:**
- Both deploy and agent protocol READMEs, with `cloud-parity.md` / `.json` and the `conformance/requests.json` / `refusals.json` vectors; the deploy-protocol README describes `NeedOffering` beside `StorageOffering`.
- The agent's, control plane's, CLI's, analyzer's and hub's `CLAUDE.md`.
- `apps/authoring-agent/chat/primer.md`: an app needing Postgres declares the need and leaves its value to the host's offering; a provisioner is an application with a `provisioner` key, which a host installs, by `source`, as a named offering.

**Benefits ledger:** two entries in `docs/guides/what-you-get.md`.
- Under **Telo itself**: **A database per environment** — declare the postgres need, and a host with an offering creates, wires and removes the database.
- Under **For module authors**: **Supply your own need type** — publish an application with a `provisioner` key, and any host can install it by reference.

**Release:**
- `telo release floor` for every module writing `provisioner` or a widened shape.
- A fragment via `telo release add` for every released unit touched.

### Verify

- **Product neutrality:** the agent's and control plane's code and data name no product and no module, except the Kubernetes driver supplying `Kubernetes.NamespaceAccess`.
- **A third-party provisioner:** an invented provisioner supplying `Acme.QueueAccess`, published to a test registry and installed as an offering by `source`, is provisioned, bound, unbound and deprovisioned on Docker, systemd, the host driver and the fake cluster with no agent change. `find_provisioners` returns it for `Acme.QueueAccess`.
- **Static checks:** `telo check` refuses
  - a `bind` omitting a required field of `supplies.kind`;
  - a `supplies.kind` that is not a need type, or not exported;
  - `provisioner` on a `Telo.Library` (`SCHEMA_VIOLATION`);
  - a `supplies` reading `resources` (`CEL_UNKNOWN_IDENTIFIER`);
  - `inputs.addresses.<port>` for a port the application does not declare with `exposure: network`;
  reports `METADATA_PURPOSE_CONFLICT` for `purpose: solution` beside the key and `METADATA_INVALID_VALUE` for `purpose: provisioner`, both refused by `telo publish`; and reports no `DEPENDENCY_CYCLE` on either provisioner.
- **Hub:** `purpose: [provisioner]` and `find_provisioners` both return `postgres-provisioner`; neither returns an example that carries a `provisioner` key.
- **Agent start:** an entry whose variables fail the provisioner's schema refuses the agent's start, naming `needOfferings.<i>.variables.<key>`.
- **Nothing runs at rest:**
  - A studio server with no claims has fetched no native layer and run nothing.
  - After a claim is `ready` on the fake cluster, `<prefix>-offering-<name>` holds no running pod.
  - On Docker, the only offering container left running is the `postgres-provisioner` workload.
  - An agent update moves no offering's `source`, and its server does not restart.
- **Operations:**
  - `telo deploy provisioner bind` on `postgres-provisioner` starts no `postgres` process.
  - A release without the command exits 2 and writes no document.
  - Killing the agent in the middle of a `bind` leaves one database.
  - Two runs for one claim never overlap.
  - A run held past 10 minutes is reported `pending` and runs again.
  - A provisioner whose `provision` reports another version leaves its offering unavailable with that message.
- **Process:**
  - A boot of `postgres-provisioner` on an empty data directory runs `initdb` once with the generated password.
  - A second boot and a supervised restart skip it, and no `preStart: initialize` line is logged.
  - No file holding the password exists under the durable directory or the private directory once the server runs, and no log line holds it.
  - The workload's superuser password is the one `bind` connects with: an end-to-end claim succeeds on Docker, systemd and the host driver.
- **Kubernetes (fake cluster):**
  - Two installs each get their own `Cluster` in `<prefix>-offering-<name>`; install A is refused every read and write in B's.
  - The NetworkPolicy `workload` admits only A's claim-holding app namespaces and the offering's own Jobs.
  - The ServiceAccount `provisioner` is refused writes to objects labelled `deploy.telo.run/machine`, and a rule naming a cluster-scoped resource leaves the offering unavailable.
  - A cluster without CNPG reports the offering unavailable. Raising `instances` reaches the Cluster.
  - A claim stays `pending` with the `Database`'s `status.message` until it reports `applied`. Deleting a claim deletes its `Database` before its `DatabaseRole`.
  - A later app version asking for `pgvector` adds `vector` to the existing claim's `Database`.
  - A load balancer reporting only a `hostname` gives an `external` URL with it. An `image` behind a registry port with a digest states the tag's version.
  - A restarted agent adopts a running operation Job rather than starting a second.
- **Live** (`tests/live/`, a real CNPG operator at the supported versions): two claims' roles cannot connect to each other's databases, and a role without TLS is refused.
- **End to end:**
  - An app declaring `DatabaseAccess` with no values deploys on the Compose install, on `telo-studio-server` and on a systemd machine, and connects.
  - On each driver, a `bind` URL's host and port connect from a claimant environment.
  - Two environments cannot connect to each other's databases.
  - On the host driver, the studio server's offering is unreachable on a non-loopback address.
  - A first claim on a fresh Compose install succeeds.
- **Lifecycle:**
  - Adding a second offering of the same type leaves every claimed environment redeploying unchanged.
  - Deleting an environment keeps its database until `deletesAt`, then it is dropped; `unsetNeed` before then reattaches the same data; a `purge` leaves no database.
  - Removing an entry with no claims left runs `deprovision`, stops the workload, and deletes the offering's namespace or volume.
- **Codes:** each code in Surface is produced by its scenario: two offerings in the preferred group, a need asking `postgis` of an offering without it, an unknown `--offering` name, a drain to a target with no reachable set, a claim that cannot be made within 15 minutes, `deleteNeedClaim` of an attached claim, `deleteTarget` hosting a detached claim, `setNeed` with both `values` and `offering`, an offering with an unsupplied need, a run killed before it answers.
- **CLI and Studio:** `needs set --offering`, `claims list`, `claims delete` and `offerings list` print and refuse as in the examples. Studio's need editor chooses an offering, its Claims panel lists and deletes a detached claim, and a target's page shows grants. `provisioner.supplies.kind` completes need types, and `!module-path { native }` completes native names.
- **Restore:** a control plane restored from a backup older than a claim adopts it with its values, and no rollout follows.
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
- **One secret seed per offering is passed to every run,** so the workload and each operation derive identical generated values with nothing stored.
- **`Process.Instance` is a `Telo.Service`.** A provider starts in `init()`, so every operation run loading the provisioner would start a second server.
- **Operations are idempotent ensures, and a repeated run is the retry.** Not ready is `pending` and runs again with backoff; a killed run is the same step again. OSB's `last_operation` polling loses: there is no service to poll.
- **The settings are the application's own `variables`, `secrets` and `needs`,** typed and checked before anything runs, with the meaning they have on an import.
- **Naming a pinned `source` is consent**, as installing a chart is. New rights arrive only with a version the operator chooses, and restating the rules in the entry would add a step without adding consent.
- **The control plane is product-neutral:** it matches need types by identity and moves sealed values.
- **Claims are `NeedClaim`**, the converged term (persistent volume claims, Crossplane claims), with reclaim semantics, and states and detachment spelled as a volume's.
- **Values always travel sealed through the control plane**, even on the hosting target: one path for rollouts, restores, adoption and drains.
- **An attached claim sticks**, as a bound claim keeps its volume. Resolution runs only for a need without one, so adding an offering changes no running app.
- **An offering reaches other targets only through `external`.** The own target's offering is preferred, and names are unique per control plane, so `--offering <name>` is one offering.
- **A workload starts at the first claim**, and operations run per change: nothing is set up by hand, nothing sits idle before use, and a studio server whose apps need no database fetches no native layer.
- **An offering's version moves only with its `source`**, never with an agent update, so a server holding data never restarts because the agent changed.
- **Native builds ship as `native:` directories.** An archive plus an unpack kind would repeat per provisioner, into a mutable directory, what the layer format already does once, held to its digest.
- **Supervision is in its own module, `process`, not in `shell`.** `Shell.Host` composes commands on local, SSH or pod targets, and half of those cannot honour a restart policy or containment.
- **Readiness probes get their own module,** shared by `process` and `container`, so the concept has one home.
- **`preStart` orders one-shot programs before the supervised one**, at every start. A separate one-shot kind would run once per boot, never at a restart.
- **`files` are written by the kind to a private directory per start**, as systemd's `LoadCredential=` does. An author-named path under durable storage would leave secrets there for backups and copies.
- **Kubernetes rights are a need (`Kubernetes.NamespaceAccess`)**, granted only in the offering's own namespace. Readiness is the operation's CEL throwing `ERR_PROVISIONER_NOT_READY`, not a waiting kind.
- **`find_provisioners` is its own hub tool.** `find_implementations` answers abstracts and their kinds; stretching it to applications breaks its promise, and a need-type parameter on search would apply only to one purpose.
- **Every driver runs provisioners, systemd included:** a provisioner is an app with operations, and every driver runs both.
- **`listenAddresses` defaults to `*`, and the studio server sets `localhost`.** Docker, systemd and Kubernetes give a workload its own network; the host driver shares the machine's.
- **Isolation is by construction:** one role and database per claim, named from its random id; `pg_hba` written by the provisioner (`sameuser`, and on CNPG a closing `reject`, since CNPG appends a catch-all after custom lines); network admission per offering; the agent's own objects out of a provisioner's reach.
- **Version is stated, then observed; features are declared.** `supplies.version` gives a server not yet started a version to check, and `provision` may confirm it. The extensions an image carries cannot be observed, so the provisioner declares them.
- **Claim passwords are derived, not stored.** HKDF of the provisioner's generated key over the claim id keeps `bind` repeatable with no state, and on CNPG it requires `DatabaseRole`, so the floor is 1.30.
- **`postgres-provisioner` has no `external`:** its build carries no certificate, and a need value is only a URL, so credentials would cross machines in plaintext.
- **An offering keeps its PostgreSQL major.** A provisioner release pins one major; PostgreSQL refuses data from another major itself, and moving a major is a documented dump and restore.
- **No per-role connection limit:** a default cap breaks any app running two replicas of the module's pool of 20, and a cap reserves nothing of the server's `max_connections`.
- **Telo never moves a database between offerings.** Retiring a target that hosts claims, or moving a major, is a documented dump and restore.
- **A claim gets 15 minutes before its deployment's rollout deadline starts**, because a first claim fetches a build or an image and makes a server, which takes longer than an instance's start.
- **`need_claim_exists` on `deleteTarget`:** a detached claim keeps its 30-day window after its environment is gone.
- **Delete at `deletesAt`, and at once on `purge`.** The 30 days are the safety window, as for volumes; a purge destroys data now, as it does everything else.
- **Only an explicit deletion is audited** (`need_claim.deleted`), as for volumes: making and detaching a claim follow from a deployment, a `need.set` or an environment's deletion, which are audited already.
- **Only app namespaces are admitted**, not session namespaces: editor sessions receive no need values.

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

### Kubernetes: the `telo-agent` chart values of one control plane

```yaml
kubernetes: { install: shop-cp }
namespacePrefix: shop
needOfferings:
  - name: postgres
    source: oci://ghcr.io/telorun/cnpg-provisioner@1.0.0
    variables:
      image: ghcr.io/cloudnative-pg/postgresql:17.2-standard-trixie
      instances: 3
      storageSize: 50Gi
      storageClass: fast-ssd
      features: [pgvector]
```

A second control plane in the same cluster installs the chart again with `kubernetes: { install: blog-cp }`, `namespacePrefix: blog` and its own entry; its offering's Jobs run in `blog-offering-postgres`. An entry the provisioner refuses stops the agent at start:

```console
telo-agent: refusing to start — needOfferings.0.variables.image: "postgresql:latest" does not match the pattern oci://ghcr.io/telorun/cnpg-provisioner@1.0.0 declares
```

### Local Compose install and the studio server

Before, the Compose install writes `TELO_AGENT_CONFIG='{controlPlane: {upstream: /var/lib/telo-control-plane/run/control-plane.sock}, update: manual}'`. After:

```sh
TELO_AGENT_CONFIG='{controlPlane: {upstream: /var/lib/telo-control-plane/run/control-plane.sock}, update: manual, needOfferings: [{name: postgres, source: "oci://ghcr.io/telorun/postgres-provisioner@1.0.0"}]}'
```

`telo-studio-server` holds the entry with `variables: { listenAddresses: localhost }` in its own agent configuration and ships the prepared provisioner; nothing is written by the user. Its first claim fetches the PostgreSQL build for the machine's platform:

```console
$ telo deploy shop --env local
local: claim for db on offering postgres is pending (fetching postgres-provisioner for linux-amd64-gnu)
local: deployed 1.0.0 (db supplied by offering postgres on this computer)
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

### Between control plane and agent

The agent's facts, the desired item and the agent's report for one claim:

```json
{ "needOfferings": [ { "name": "postgres", "type": { "module": "oci://ghcr.io/telorun/postgres", "name": "DatabaseAccess" }, "version": "17.2.0", "features": [], "external": false, "available": true, "message": null, "grants": [] } ] }
```

```json
{ "state": "present", "needClaimId": "clm_8f3k2", "generation": 3, "offering": "postgres", "need": { "path": "db", "version": ">=16.0.0", "features": ["pgvector"], "parameters": {} } }
```

```json
{ "needClaimId": "clm_8f3k2", "generation": 3, "state": "ready", "message": null, "internal": "AQx3m0Zk1Rr8vYb2qLc9TfWnGs4hEoPd7uJa6KiXy5NtB", "external": null }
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

An operator finds it through the hub's `find_provisioners` (need type `oci://registry.acme.dev/queue` / `QueueAccess`) and installs it as an offering with one entry; no agent release is involved:

```yaml
needOfferings:
  - name: queues
    source: oci://registry.acme.dev/rabbitmq-provisioner@1.0.0
    variables: { vhostLimit: 100 }
```

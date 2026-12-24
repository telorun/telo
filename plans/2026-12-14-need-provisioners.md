---
status: done
priority: high
depends-on: []
packages: [packages/provisioner-protocol, packages/deploy-protocol, packages/ide-support, kernel, analyzer, templating, sdk, cli, release, modules/kubernetes, modules/process, docs]
refinement: not-ready
---

# Need offerings: hosts supply module-declared needs through provisioner applications

## Problem

A deployed app declaring the postgres module's `DatabaseAccess` gets its `url` only from a person. Someone creates a database and a role by hand, builds the URL and runs `telo deploy needs set` for every environment. Until they do, the deployment fails `inputs_missing`. The control plane supplies only the kernel's own need types (`Telo.PublicUrl`, `Telo.DurableDirectory`, generated keys); every module-declared type is left to people.

Any module may declare a need type, so Telo cannot ship a supplier for each one. Whoever knows a product must be able to publish a provisioner for a need type — an application that makes a server, and a database on it per claimant — and a host's admin must be able to register it as a named offering, without an agent or control-plane release. Telo's own provisioners take the same path.

This is the telo half: the provisioner protocol, the deploy protocol's offerings and claims, the CLI, the modules the provisioners are written with and the native directories they ship. The control plane's and agent's behaviour, Studio, the seeded offerings and Telo's two provisioner applications are `plans/2026-12-14-need-provisioners.md` in telorun/platform.

## Constraints

None.

## Surface

**Added**

- `packages/provisioner-protocol` (MIT) — the provisioner protocol: normative README, `provisioner-protocol-schema.json` and `conformance/` vectors; Rust crate `telorun-provisioner-protocol` with the shapes and their readers.
- Port protocol `telo.run/provisioner+http` — the protocol of the one port, `transport: tcp`, `exposure: network`, a provisioner serves the protocol on; no host ever routes such a port.
- Provisioner protocol, HTTP/1.1 with JSON:
  - `GET /v1/offering` → 200 `Offering { type: { module, name }, version, features, external }`;
  - `PUT /v1/claims/{claimId}` with `ClaimRequest { need: { path, version, features, parameters }, addresses: { <port>: { host, port } } }` → 200 `ClaimValues { internal: { <field>: string }, external: { <field>: string } | null }` or 202 `Pending { message }`, `Retry-After` optional;
  - `DELETE /v1/claims/{claimId}` → 204, or 202 `Pending`;
  - refusals as `application/problem+json`, `detail` shown as the claim's message; 422 for a need it cannot supply.
- Deploy protocol, offerings: shape `NeedOffering` (`id` with prefix `nof_`, `name`, `environmentId`, `targetId`, `allowedProjectIds`, and observed `type`, `version`, `features`, `external`, `available`, `message`); `POST need-offerings` `createNeedOffering` (`CreateNeedOffering { name, environmentId, allowedProjectIds? }`), `GET need-offerings` `listNeedOfferings`, `GET need-offerings/{offering}` `getNeedOffering`, `PATCH need-offerings/{offering}` `updateNeedOffering` (`UpdateNeedOffering { allowedProjectIds }`), `DELETE need-offerings/{offering}` `deleteNeedOffering`, each admin of the host; feature `needOfferings`, which also covers `/body/offering` of `setNeed`; audit actions `need_offering.created`, `need_offering.updated`, `need_offering.deleted`.
- `Environment.needOfferings` — `{ name, type, version, features }` of each offering a new claim of the environment could be made from, oldest first; `[]` on a host without the feature.
- Deploy protocol, claims: shape `NeedClaim` (`id` with prefix `clm_`, `environmentId`, `appId`, `need`, `detachedAt`, `detachedFrom`, `offering`, `state` — `pending` | `ready` | `failing` | `deleting` —, `message`, `deletesAt`); `GET environments/{environment}/need-claims` `listNeedClaims`, `DELETE environments/{environment}/need-claims/{claim}` `deleteNeedClaim` (admin), `GET projects/{project}/need-claims` `listProjectNeedClaims`; feature `needClaims`; audit action `need_claim.deleted`.
- `SetNeedValues.offering`, `NeedValues.offering` — the name of the offering a need is supplied by, written and read back; also in `need.set`'s audit metadata.
- Deployment trigger `claims` — a deployment made because a claim's values changed.
- Refusals, all 409: `need_offering_exists` (on `createNeedOffering`, `deleteEnvironment`, `deleteApp` and `drainTarget`; extension `needOfferingIds`), `need_claim_exists` (on `deleteNeedOffering`; extension `needClaimIds`), `need_claim_attached` (on `deleteNeedClaim`).
- Deployment outcomes, both of side `app`: `need_claim_unavailable`, `claim_need_renamed` (also a 409 where the host knows it at the request).
- Module `kubernetes` (`oci://ghcr.io/telorun/kubernetes`): need type `NamespaceAccess` (`unique`; fields `server`, `namespace`, `caCertificate`, `tokenFile`; parameter `rules`); provider `Connection` (`access`); operations `Apply` (`{ object }` → `{ object }`), `Get` (`{ apiVersion, kind, name }` → `{ object }`), `Delete` (`{ apiVersion, kind, name }` → `{ deleted }`), each with a `connection`; throw codes `ERR_KUBERNETES_KIND_NOT_SERVED`, `ERR_KUBERNETES_FORBIDDEN`, `ERR_KUBERNETES_REJECTED`, `ERR_KUBERNETES_UNAVAILABLE`.
- Module `process` (`oci://ghcr.io/telorun/process`): service `Instance` — `program`, `args`, `env`, `cwd`, `ports`, `restart { initialDelay, maxDelay }`, `stop { signal, grace }`; status `{ pid, state, restarts }`; log field `stream`; error code `ERR_PROCESS_START_FAILED`; a `restart.initialDelay` longer than `maxDelay` is refused, `PROCESS_RESTART_DELAY_INVALID` at check and `ERR_PROCESS_RESTART_DELAY_INVALID` at run.
- CLI: `telo deploy offerings create <name> <app> [-s <stage>] [--allow-project <project>…]`, `telo deploy offerings list`, `telo deploy offerings update <name>` with one of `--allow-project <project>…`, `--all-projects` or `--closed`, `telo deploy offerings delete <name>`; `telo deploy needs set <app> <need> --offering <name>`; `telo deploy claims list [app]`, `telo deploy claims delete <app> <claim>`, both with `-s <stage>`.
- `!native-path <name>[/<path>]` — the absolute `Telo.HostPath` of a `native:` entry materialized for the running platform, or of a path inside a directory entry.
- Diagnostics `NATIVE_NAME_UNDECLARED`, `NATIVE_PATH_INVALID`.

**Changed**

- `native:` entries — `entry: directory` names a directory tree.
- `ports.<name>.protocol`, and the `protocol` / `tlsProtocol` arguments of the port and listen-address value types — a domain-prefixed name may end in `+<carrier>`, the IANA name of the protocol it runs over; such a port fits an endpoint naming the whole protocol or its carrier.
- CEL in a kind's `examples:` — checked for syntax only, in its own module.
- `sources:` entries — one whose path is a `native:` directory stages that whole directory, pinned by `sha256` alone.
- Layer `integrity` — one more line form, `<path>\0d\0<digest>`, for a native directory.
- `setNeed` — `SetNeedValues` is `values` or `offering`, never both (422 `validation_failed` at `/body`); an unknown offering, or one closed to the project, is 422 `validation_failed` at `/body/offering`, listing the open ones.
- `telo deploy needs set` — `<fields..>` may be left out exactly when `--offering` is given; `needs list` prints a need's offering.
- A `ports:` entry supplied `0` that no listen endpoint (a field typed `Telo.ListenAddress`) reads — a free number the kernel does not hold, bound by whoever reads it; it was refused at load.
- `ERR_PORT_LISTENER_UNDECLARED` — only for a socket the host or a parent application holds.
- `PORT_LISTENER_UNDECLARED` — only at the port a `Telo.DesktopHost` need names.
- `deleteEnvironment` / `deleteApp` with `purge` — also delete the environment's claims, and what they hold, now.

**Removed**

None.

## Vocabulary

**+1**, and three widened shapes. Each gets its measured floor from `telo release floor` in every module that writes it.

- **`native:` `entry: directory`.**
  - Need: the `postgres-provisioner` manifest below ships a PostgreSQL build, a tree (`bin`, `lib`, `share`), not one file.
  - Cheaper options: one `native:` entry per file is over a thousand entries per platform; a `!module-path` directory ships in the `assets` layer, so it brings every platform's build to every machine; an archive unpacked by a module is a mutable copy made at every cold start and repeated by each module; no existing key says that an entry is a tree.
  - Future uses: Tesseract with its language data — `native: [{ name: tesseract, entry: directory, format: program, os: linux, arch: amd64, libc: gnu, path: ./native/linux-amd64-gnu }]`; a Java runtime — `native: [{ name: jre, entry: directory, format: program, os: darwin, arch: arm64, path: ./native/darwin-arm64 }]`.
  - Editor: completion, hover and the form's select come from the built-in document's schema, as for the entry's other keys; no new work.
- **`sources:` entry staging a directory.**
  - Need: the same manifest cannot be published otherwise: publish ships an unpinned file only when git tracks it.
  - Cheaper options: a pin per file is 7,000 to 14,000 lines in the manifest; committing seven PostgreSQL builds to git; a module-level form cannot exist, since publish reads the block before any module runs.
  - Future uses: `./native/linux-amd64-gnu: { upstream: linux-x64, member: tesseract }` and `./native/darwin-arm64: { upstream: mac-aarch64, member: Contents/Home }`, for the two trees above.
  - Editor: the same schema as a file entry, which already allows an unwritten `sha256`; no new work.
- **`protocol:` with a carrier suffix.**
  - Need: both provisioner manifests below are refused at `listen.port` without it, since the server's endpoint serves `http` and the port names another protocol.
  - Cheaper options: no existing spelling says that a named protocol runs over HTTP; `protocol: http` hides the port from the host and gets it routed; a module cannot widen a built-in key; accepting any custom name at any endpoint ends the check that catches TLS on a clear port.
  - Future uses: a webhook receiver a host finds by name — `protocol: acme.example/webhook-relay+http`; an agent protocol served under TLS — `protocol: acme.example/agent+https`.
  - Editor: the port field is a text field checked by the schema's pattern in VS Code and in the form, with hover from its description; no new work.
- **`!native-path`** (new tag).
  - Need: `Process.Instance.program` and the `psql` calls below must name files inside the native directory of the running platform, which no author-written path can.
  - Cheaper options: `!module-path ./native/linux-amd64-gnu/bin/postgres` names one platform; widening `!module-path` gives one tag two meanings, since it promises a module-relative path that is the same on every platform and ships in the assets layer; a controller can ask for a native file by name but a manifest cannot, so no module can add it; there is no term to replace.
  - Future uses: `Shell.Command` running a shipped tool — `args: [!native-path tesseract/bin/tesseract, scan.png, stdout]`; a supervised Java program — `program: !native-path jre/bin/java`.
  - Editor: ide-support offers the tag wherever a `Telo.HostPath` fits, from its produced type, and completes the module's native names (new work in this plan). Studio's form takes the tag from the same shared offer and edits its text as it does `!module-path`'s; offering the names as a list there is platform work.

## Impact

**Performance:** none on any hot path; a native directory is materialized once per machine, on its first use or by a cache warm.
**Complexity:** one Rust-only protocol package with vectors; offerings and claims in the deploy protocol with their vectors; two modules; one tag engine in each language; a narrower rule for ports supplied `0` in kernel and analyzer; three widened shapes across analyzer, kernel and release, with a layer-digest form in both the Node and the Rust readers.

## Solution

### Provisioners and offerings

A **provisioner** is an ordinary `Telo.Application` that serves the provisioner protocol on one port declared `protocol: telo.run/provisioner+http`. It is deployed like any application, into an environment of any project, and runs whatever makes what it supplies: its own server as a workload, or the objects of an operator it drives. An **offering** is a host's registration of such an environment under a name — the entry a claim picks, as a volume picks a `StorageOffering`. A host admin creates it, as a Cloud Foundry admin registers a service broker. Nothing in Telo's built-in vocabulary marks a provisioner: what it supplies is what its `GET /v1/offering` answers.

A **claim** (`NeedClaim`) is one supplied need of one environment: a database and its role, made by one `PUT` and removed by one `DELETE`. It belongs to its environment as a volume does: detached as a volume is, deleted 30 days later or at once on `purge`.

### The provisioner protocol

`packages/provisioner-protocol` is the normative spec, MIT because authors implement it, with a schema and conformance vectors. Its Rust crate carries the shapes and the readers the host uses, held to the vectors. There is no Node twin: no Node code consumes it, as with `http-transport`. An author checks a provisioner with a test manifest, which the docs give complete.

- **Caller:** the agent of the target hosting the offering's environment, on that target's own network; nothing else reaches the port, which is the protocol's authentication (the platform half admits it by network on every driver). **No host routes a port of protocol `telo.run/provisioner+http`, in any environment**, registered as an offering or not: a public address need naming one fails with the existing `routing_unavailable`.
- **`GET /v1/offering`** answers what the provisioner supplies: the need type as `{ module, name }` — `module` its location as `telo needs report` prints it, a ref with no version and no pin —, the version of what it runs, the need features it carries and whether claims get an `external` value set.
- **`PUT /v1/claims/{claimId}`** ensures the claim. `claimId` matches `^[a-z][a-z0-9]{7,31}$`: at once a Kubernetes object name with room for a suffix, an unquoted SQL identifier and a URL user. The host mints it, never reuses it, and it is opaque. `need` is what the claimant declares, `parameters` included. `addresses` gives, for each other `exposure: network` port of the provisioner's environment, where claimants on the hosting target reach it. It is an upsert: a changed need or address binds again. It answers 200 with the value sets, by field, or 202 while the work runs.
- **`external`** is the value set for claimants on other targets. Its address is the provisioner's own to make and know, such as a load balancer it creates; one that makes none answers `external: false` on its offering and `null` on its claims.
- **`DELETE /v1/claims/{claimId}`** removes it: 204 when gone or never there, 202 while it is going.
- **Idempotency:** PUT and DELETE are idempotent by claim id. At most one call per claim is in flight, and at most 4 per offering.
- **When a claim is called:** the host sends `PUT` again when the request it would send, `need` or `addresses`, differs from the one last answered 200, and once after each deployment of the offering's environment; otherwise a ready claim is not called.
- **Retry, by answer:** 202, 408, 429, 5xx, a refused or reset connection and a timeout leave the claim `pending` and are tried again with backoff from 5 seconds doubling to 60, honouring `Retry-After` within that range. Any other 4xx is a refusal, with status 422 for a need the provisioner cannot supply: it leaves a claim being made `failing`, with the `detail` of an `application/problem+json` body as its message, or one naming the status without such a body, and is tried again at a changed request or the next deployment of the offering's environment, else every 10 minutes. A claim being deleted stays `deleting` whatever is answered, the answer its message, and is tried again the same way. Each call is bounded at 30 seconds; a timeout is an unknown outcome and the same request is sent again.
- **Bounds:** a response body is at most 64 KiB, a field value at most 32 KiB.
- **Versioning:** within `/v1` members are only added. A provisioner ignores request members it does not know, and the host reads responses open. A `/v2` is a new path.

### Offerings and claims (deploy protocol)

The README states each rule below; the control plane in the platform half implements them.

**Offerings.** `createNeedOffering` names an environment whose current, healthy version declares exactly one `telo.run/provisioner+http` port; any other is 422 `validation_failed` at `/body/environmentId`, and one already holding an offering is 409 `need_offering_exists`. `name` is unique per host, a lowercase DNS label of at most 24 characters (409 `slug_taken`). `allowedProjectIds` limits which projects may make new claims from it: null for every project, `[]` for none, which is how an offering that still holds claims is retired. `updateNeedOffering` replaces it, last write wins; attached claims stay, and a detached one can still be taken back. `type`, `version`, `features` and `external` are what the provisioner last answered to `GET /v1/offering`, read when the offering is created, retried as a claim is, and after each deployment of its environment; null until the first answer. The type is fixed at the first answer: a later deployment answering another makes the offering unavailable, `offering <name> supplies <type>; its environment now answers <other>`, and so does one dropping the port. `available` says whether it takes new claims — its type known, its port there, and its environment neither deleted nor suspended — and no health moves it; `message` says why not, or what the last read failed with. An environment holding an offering is not deleted (`need_offering_exists`, purge included), and an offering holding claims, detached ones included, is not deleted (`need_claim_exists`, its `detail` giving each claim still being deleted with its message).

**Claim ids.** The control plane makes a claim's id as `clm_` and 26 lowercase characters: `c` and 25 random base-36 ones (at least 128 bits). The provisioner protocol's `claimId` is the part after `clm_`.

**Which offering a need gets.** A need with an attached claim keeps it: a deployment checks that its offering still covers the need and still reaches the environment, and never re-resolves it. A **candidate** for a need without one is an offering that exists, is available, is open to the project, is of the need's type, reaches the environment and covers the need's version range and every feature, by its last answer — never by its health, so a briefly failing offering makes the claim wait on it, never fall through to another.

- An offering reaches environments on its own target through `internal`, and those on other targets through `external` when it has one.
- **By itself**, a deployment makes a claim only for a need whose absence would fail it `inputs_missing`. Any other need, optional or not required by the running configuration, is claimed only from an offering `setNeed` names, so adding an offering changes no running app.
- Among several candidates the oldest offering on the environment's own target is taken, else the oldest elsewhere. Adding an offering therefore changes nothing for new environments either; `needs set --offering` chooses otherwise.
- **Types are equal** when module and name are, compared as text. A need type read from the filesystem (`./…`) has no published identity, so no offering is taken for it by itself; it can be claimed from an offering `setNeed` names when the type names are equal.
- With no offering named and no candidate, the need is `inputs_missing` as today. Its `detail` adds one clause per offering open to the project that supplies the type, or a type of the same name from another module, or has not answered, saying why it is none: `offering postgres carries no feature pgvector`, `offering postgres has not answered yet: connection refused`, `offering queue supplies oci://ghcr.io/acme/queue QueueAccess; this app takes QueueAccess from ./../modules/queue`.
- **`need_claim_unavailable`** is every way a named offering or an attached claim cannot be had as the need asks: the offering is gone, not available, out of reach, lacks the version or a feature, refused the need, did not make it in time or, for a named one with no claim yet, is closed to the project. `detail` says which.
- Values set by `setNeed` always win.
- Any viewer reads the offerings a new claim could be made from at `Environment.needOfferings`, as storage offerings are read at `Environment.storage.offerings`: no environment, target, project or message in it.

**A renamed need** never silently starts empty. A version that no longer declares a need with an attached claim, and declares another need of the same type with no values, no named offering and no claim, attached or detached from it, fails `claim_need_renamed`. Only a claim a healthy deployment has used counts, as for volumes. `detail` names both ways out: keep the need's old name and its data, or name an offering for the new need and start empty.

**Values.** Need claims, like addresses and volumes, are the environment's own, as they are when a deployment is applied; a claim's values are never recorded with a deployment. The instance reads them as need values, `TELO_NEED_<PATH>__URL`, as from `setNeed`.

- A deployment whose values are "as recorded there" (rollback, restart, changed address, drain, resume) uses a recorded need value where it holds one and the attached claim's current values for every other need, taking back the claim detached from that need or, with none, resolving it as a first need. It never detaches a claim and never applies a saved `offering`; only deployments that take values as they are now do.
- A changed value set makes a deployment of the current version, values as recorded, with trigger `claims`, as a changed address does with `addresses`.
- The answered fields are checked against the claimant need type's fields as `setNeed`'s are — every required field present, none undeclared — or the claim is `failing` naming the field; types beyond text are the claimant kernel's check at load (`inputs_invalid`).
- A deployment calls a claim that is not `ready` at once, and fails `need_claim_unavailable`, the claim's message in `detail`, at the first answer that leaves it `failing`. It waits for a `pending` one up to 15 minutes before its rollout deadline starts, then fails the same way; the claim keeps reconciling so that a redeploy takes it.

**Detach and delete.** A claim detaches when a deployment that does not use it becomes healthy — its version no longer declares the need, values are set over it, or another offering is named — or when its environment is deleted, with `deletesAt` 30 days later. Saving a value and a failed or canceled deployment detach nothing. A claim replacing another is made detached from the same need, and the two swap when the deployment is healthy; if it fails, the next attempt takes the replacement back. A deployment declaring the need again, or `unsetNeed` and a deployment, before `deletesAt` takes a detached claim back. At `deletesAt` the claim is deleted through the protocol's `DELETE`; a closed or unavailable offering is still called, a suspended environment once it is resumed. A provisioner that cannot delete is repaired or redeployed, on empty data if need be, since a claim it does not know is 204. `deleteNeedClaim` deletes a detached claim now; an attached one is refused `need_claim_attached`. A `purge` of the environment or its app deletes its claims at once. A claim whose offering's target has no agent (never enrolled, or revoked by `revokeAgent`) is deleted from the control plane at once wherever it would wait for a `DELETE`.

**No data moves between offerings.** An app that names another offering starts with an empty database; the one it had is kept 30 days, and naming the old offering again before then takes it back. `drainTarget` is refused `need_offering_exists` while the target holds an offering's environment. A drain moves the claimant environment only: the destination gets the value set it reaches, and an environment that would lose reach fails its own move `need_claim_unavailable`, keeps serving where it is and counts as `blocked`.

### Kubernetes module (`kubernetes`)

- `Kubernetes.NamespaceAccess`: a need type, `unique`, whose `parameters.rules` list `{ apiGroups, resources, verbs }` over namespaced resources, and whose fields give a run `server`, `namespace`, `caCertificate` and `tokenFile` (re-read, so a rotated token keeps working). A host supplies it only where its admin allows it for the project, only in a namespace the environment has to itself, and gives exactly the rules asked. Anywhere else — Docker, systemd, a shared namespace, a project not allowed — it is unsupplied: `inputs_missing`, the host's reason in `detail`. The setting is the Kubernetes driver's, on the target, and the platform half's to define.
- `Kubernetes.Connection`: a provider over that access (`access: !ref <need>`), as `Postgres.Connection` takes its need.
- `Kubernetes.Apply` applies server-side as field manager `telo`, forced, and answers the object read back. `Kubernetes.Get` answers the object, or null.
- `Kubernetes.Delete` sends the deletion and answers at once: `deleted` is true when the object no longer exists, never having existed included, and false while it is still going (finalizers). The caller answers 202 and is called again. A kind its group serves in no version has no objects, so it is `deleted: true`.
- An `object` requires `apiVersion`, `kind` and `metadata.name`; its body is the API server's to validate.
- A kind the cluster does not serve is `ERR_KUBERNETES_KIND_NOT_SERVED`, read from API discovery; this is how a missing or too old operator is reported. A 401 or 403 is `ERR_KUBERNETES_FORBIDDEN`; a 429, a 5xx or no answer `ERR_KUBERNETES_UNAVAILABLE` (temporary; the operations are safe to repeat, so a plain `retry:` repeats it, and the code carries no `retryable` mark); any other 4xx `ERR_KUBERNETES_REJECTED`, the object itself refused. Each message is the server's own.
- Readiness is the caller's CEL over what `Apply` and `Get` answer. There is no waiting kind.

### Process module (`process`)

`Process.Instance` is a `Telo.Service` supervising one local program, so it starts only when targeted. Its `init()` allocates nothing visible. Its `run()` starts the program, holds the kernel while it supervises, and returns what stops it.

- `program` — a `Telo.HostPath` file: `!native-path`, a module file or a host path. Then `args`, `env` (sensitive values redacted), `cwd`.
- `ports` — `{ <name>: <port> }`, and the readiness rule: starting returns once every declared port accepts a TCP connection on loopback (IPv4 or IPv6) while the program still runs; with no `ports`, once it has started. A port already accepting before the program starts, a program that cannot be started and one that exits before it was first ready each fail `ERR_PROCESS_START_FAILED`, naming the port, or the program with its exit code or signal and its last line of standard error. The host's start timeout bounds it.
- `restart: { initialDelay, maxDelay }`, `1s` and `30s` by default. Once ready, a program is restarted at every exit, status 0 included, for as long as the instance runs: the delay doubles from `initialDelay` to `maxDelay` and returns to `initialDelay` once the program has stayed ready for `maxDelay`. Each exit is logged as a warning with its code or signal, `state` is `exited` during the delay, and the hold is kept. A program meant to finish is a `Shell.Command`.
- `stop: { signal: TERM | INT | QUIT | KILL, grace }`. On Windows the signal is the console's break, then termination after `grace`.
- Containment is always on: the whole tree ends with its owner. Each output line is logged with `stream: stdout | stderr`. Its status, `{ pid, state: starting | ready | exited, restarts }`, is pushed.
- First-time setup of a program's data is a `Telo.Sequence` in `targets:` before the instance, written with the `fs` and `shell` kinds that exist.

### Ports a program binds itself

A `ports:` entry supplied `0` is held as a socket by the kernel, which only a kind with a listen endpoint can serve, so an external program reading that port is refused today. An entry no listen endpoint reads is instead given a free number from the operating system, with the socket closed at once, and the program binds it. An entry a listen endpoint reads is held as today. A parent that forwards its own `0` port to such a child is still refused `ERR_PORT_LISTENER_UNDECLARED`, the message saying to supply `0` to the child itself and read `status.ports`. `telo check` warns `PORT_LISTENER_UNDECLARED` only where a held socket is certain: the port a `Telo.DesktopHost` need names.

### Native directories

- `native:` `entry: directory`: an OCI layer is already a tar archive, so a directory entry is materialized by the existing native-layer path. A run fetches only its own platform's layer; a cache warm (`telo install`, `telo package`) materializes every native layer matching its target, so an image or a packaged app boots without the registry.
- `telo publish` refuses a missing directory or a selector gap as it refuses a missing file. 
- **`!native-path <name>[/<path>]`**: the first segment is the `native:` entry's name, the rest a path inside a directory entry. It yields a `Telo.HostPath` and claims no file, since `native:` already does. `telo check` reports a name the module does not declare as `NATIVE_NAME_UNDECLARED`, listing the names there are, and as `NATIVE_PATH_INVALID` any other form, a path climbing out of the entry, a path after a file entry's name, or a tag where nothing reads it. At run, no entry for the platform or nothing at the path is `ERR_NATIVE_FILE_UNAVAILABLE`, as today. A need's `parameters:` take `!module-path` alone, so the tag there is `NEED_PARAMETERS_INVALID`.
- **Pinning.** A `sources:` entry whose path is a `native:` directory stages the directory its `member` names in the archive. `telo release stage --pin` writes `sha256` for it: SHA-256 over the sorted entry lines the artifact spec already defines (file, executable, link), paths relative to the directory; for an `os: windows` entry every file uses the plain file line, since Windows keeps no execute bit. `executable` stays a file's key; on a directory it is `SOURCE_ENTRY_INVALID`. The layer's `integrity` holds such a directory as the one line `<path>\0d\0<digest>`, so release commands compute it from the pin without fetching.
- A staged directory is built whole and renamed into place. A kernel running a checkout re-derives its digest once per process, as it does a file's, and stages it again on a mismatch; `stage` and publish compare the same way.

### CLI

- `telo deploy offerings create <name> <app>` registers the app's environment in a stage; `--allow-project` (repeatable) limits the projects. `offerings update` replaces that list, opens the offering to every project (`--all-projects`) or closes it to new claims (`--closed`); none or two of these is a usage refusal. `offerings list` prints, oldest first, each offering with its app and stage, target, type, version, features, the projects it is open to (`all projects`, their names or `closed`) and, when unavailable, why; `offerings delete` removes one.
- `telo deploy needs set <app> <need> --offering <name>` saves the choice and prints that naming another offering starts empty. A refused name prints the open ones. Fields beside `--offering`, or neither, is a usage refusal (exit 2). `needs list` prints `db  offering postgres`.
- `telo deploy claims list [app]` and `claims delete <app> <claim>` mirror `volumes`.

### Documentation and release

- `docs/guides/providing-needs.md`: a host's offerings, the CLI, that no data moves between offerings, renaming a need.
- A new `docs/extend/need-provisioners.md` for authors: writing a provisioner as an application with an `Http.Api` serving the three routes, `addresses`, 202 and retries, idempotency by claim id, a workload and its first-time setup through `targets:`, the complete test manifest below that an author copies to check it, answering 202 or 503 (never a 4xx) while starting, publishing it.
- `docs/extend/native-files.md`, the analyzer and templating guides, and `kernel/specs/module-artifact.md`: `native:` directories, their staging, pin and digest line, and `!native-path`; `docs/reference/diagnostics.md`: its codes and the two port codes.
- `kernel/docs/application-ports.md` and `modules/http-server/docs/host-supplied-sockets.md`: ports supplied `0`.
- Module docs and README for `kubernetes` and `process`.
- The deploy-protocol README (describing `NeedOffering` beside `StorageOffering`), `cloud-parity.md` / `.json` and the `conformance/requests.json` / `refusals.json` vectors; the provisioner-protocol README and vectors; the CLI's README and `CLAUDE.md`.
- A `LICENSE` for `packages/provisioner-protocol`, which joins `release.units`.
- `docs/authoring-primer.md`: a need a host can supply through an offering; `!native-path`; ports supplied `0`.
- Benefits ledger, in `docs/guides/what-you-get.md`: under **Telo itself**, **A database per environment** — declare the postgres need, and a host with an offering creates, wires and removes the database; under **For module authors**, **Supply your own need type** — serve the provisioner protocol from an application, and any host can register it as an offering.
- `telo release floor` for every module writing a widened shape; a fragment via `telo release add` for every released unit touched.

### Verify

- **Protocol:** the Rust readers pass the vectors; the test manifest of `docs/extend/need-provisioners.md` passes against an invented provisioner of `Acme.QueueAccess` and against one supervising its server with `Process.Instance`, and fails when its second `PUT` answers another value set.
- **Deploy protocol:** the request and refusal vectors cover:
  - `createNeedOffering` refused `validation_failed` for an environment with no provisioner port, `slug_taken` and `need_offering_exists`; `deleteEnvironment` and `drainTarget` refused `need_offering_exists`; `deleteNeedOffering` refused `need_claim_exists`; `deleteNeedClaim` refused `need_claim_attached`;
  - `setNeed` with both `values` and `offering`, and with an unknown offering; `getNeed` returning the offering;
  - each outcome code's shape, `claim_need_renamed` with both its ways out, and a public address need on a `telo.run/provisioner+http` port failing `routing_unavailable` with no offering registered;
  - a rollback after a claim's values changed taking the current ones; an offering that never answered leaving a need of another type untouched;
  - resolution: a required need takes the oldest fitting offering, and a second offering changes nothing for a new environment; an optional need stays empty until an offering is named; a need asking for `pgvector` takes the offering carrying it and, with none, is `inputs_missing` naming the feature; a need type from `./…` is claimed only once an offering is named;
  - restriction: after `updateNeedOffering` with `[]`, a new environment takes the next offering, an attached claim keeps working and a detached one is taken back; `Environment.needOfferings`, read by a viewer, holds no closed offering;
  - detachment: saving values, and a failed deployment onto another offering, leave the claim attached with `deletesAt` null, and the healthy one detaches it; renaming a need after a failed first deployment is no `claim_need_renamed`;
  - refusal: a provisioner answering 422 ends the deployment at that answer, and a redeploy after it is fixed calls again and succeeds;
  - deletion: a provisioner answering 409 to `DELETE` leaves the claim `deleting` with its message, which the refused `deleteNeedOffering` repeats; after a deployment that answers 204 the claim is gone and the offering can be deleted.
- **CLI:** `offerings create|list|update|delete`, `needs set --offering`, `needs list`, `claims list|delete` print and refuse as in the examples against a stub host.
- **Process:** a supervised program that exits is restarted after its delay, status 0 included; starting returns only once its port accepts; the whole tree ends with its owner, a killed owner included; no log line holds a sensitive `env` value; a missing program, and one exiting before its port accepts, are `ERR_PROCESS_START_FAILED` with the exit code and last error line, with no restart; a port another program already serves fails the start naming it.
- **Ports:** an application whose `0` port is read only by a `Process.Instance` boots, and its program binds it; an `Http.Server` on a `0` port still serves the held socket; a parent forwarding its own `0` port to such a child is refused `ERR_PORT_LISTENER_UNDECLARED`; `telo check` warns at a `Telo.DesktopHost` port no endpoint reads and nowhere else.
- **Kubernetes module (fake cluster):** `Apply` of a kind the cluster does not serve is `ERR_KUBERNETES_KIND_NOT_SERVED`; a forbidden verb is `ERR_KUBERNETES_FORBIDDEN`; an object the server answers 422 for is `ERR_KUBERNETES_REJECTED` with its message; `Delete` answers `deleted: false` for an object held by a finalizer and `true` once it is gone or its kind's definition was removed; a rotated token file is read again.
- **Native directories:** a module declaring an `entry: directory` for each platform materializes the one for the running platform; `telo install` leaves nothing to fetch at boot; `!native-path postgresql/bin/psql` resolves inside it; an unknown name is `NATIVE_NAME_UNDECLARED`; `..`, or a path after a file entry, is `NATIVE_PATH_INVALID`; the tag in a need's parameters is `NEED_PARAMETERS_INVALID`; `telo publish` refuses a missing directory; a layer digest computed from the pin equals the published one, in the Node and the Rust reader; a staged directory with one byte changed is staged again; a `windows` directory verifies on Windows.
- **Editor:** `!native-path` is offered at a `Telo.HostPath` field and completes native names.

## Decisions

- **A provisioner is an ordinary application behind a protocol, not a built-in key.** This is the service-broker pattern (Open Service Broker in Cloud Foundry): the platform calls PUT and DELETE on instances, idempotent by id, and a 202 means the work is still running. A `provisioner` key on `Telo.Application` with operations run through a deploy-contract command loses: built-in vocabulary every agent must carry, a second entry point per application, and a run per operation on every driver for what one HTTP call answers. The cost is that an idle provisioner is a process.
- **A provisioner and an offering are two things with two words**, as Kubernetes separates a `StorageClass` from its provisioner. The application is a provisioner; the host's named registration a claim picks is an offering, the word Telo already gives that relation in `StorageOffering`. "Broker" names the role in OSB but reads as message brokers in Telo's domains; "provider" reads as the `Telo.Provider` role.
- **An offering is a host resource an admin creates**, since claims span projects: a project's deployer making it an offering would decide for every project. Configuring offerings in the agent loses: code installed outside the application model, and an agent restart per change.
- **The agent of the hosting target calls, and network admission is the authentication**, as CSI and CNI trust the node-local caller; never routing the port, whether or not an offering exists, is what holds it. The control plane calling loses: agents connect out, and a target may be unreachable from it. A bearer token loses: a setting with no delivery channel short of new vocabulary.
- **The protocol package is Rust only**, as `http-transport` is: the host's caller is Rust, and no Node code consumes it. It is MIT and stays in telo with the other protocols, since provisioner authors implement it.
- **An author checks a provisioner with a test manifest, not a conformance binary.** A provisioner needs real addresses and parameters, which a manifest holds naturally, and a binary is one more thing to publish for every platform.
- **One claim identifier, minted lowercase.** A second, derived name would have to be sent on `DELETE` too, or computed by every author.
- **Polling is a repeated PUT**, not a `GET` on claims: the request is idempotent, so the retry is the poll.
- **Setup and teardown are the provisioner's own lifecycle**, not protocol calls: what a provisioner makes once it makes at its own boot, and its environment's deletion removes it. Rights confined to the environment's own namespace leave nothing outside it to remove.
- **Cluster rights are allowed per target and project by a host admin**, as a driver setting. A stored grant per environment and need loses: an approval system for one consumer, bounding little, since a deployer of an allowed project already decides what code runs under the rules. Consent by naming a pinned source loses: a deployer must not give themselves cluster rights.
- **Field set checked at the claim, types at load:** need values travel as text, so the claimant's kernel is the one reader of their types.
- **Claims are `NeedClaim`**, the converged term (persistent volume claims, Crossplane claims), with reclaim semantics, and states and detachment spelled as a volume's.
- **A claim's values are the environment's, never recorded**: recording them would store credentials in history and replay dead ones at a rollback.
- **An attached claim sticks, and placement never reads health**, as a bound claim keeps its volume and a sick provisioner leaves a PVC Pending: a claim is data placed for good, so a moment's failure must not place it elsewhere. 
- **An offering that never answered is no candidate**, rather than something to wait for: its type is unknown, so waiting would hold back needs of every type.
- **The oldest fitting offering wins, so adding one changes nothing.** Refusing to choose between two would break every new environment, unattended previews included, until someone names one. A default marker, as `StorageOffering.defaultFor`, brings a key, a flag and a uniqueness rule; it suits alternatives a driver reports at once, while offerings are created one at a time and have an order.
- **`allowedProjectIds` can be changed**, since deletion is refused while claims exist: closing an offering to new claims is the only way to retire it.
- **A renamed need is refused, with no way to move its claim.** A move request twinning `moveVolume` costs a request, a feature and a command for a rename the author can leave unmade.
- **Moving data between offerings is not supported.** A dump and restore has no safe moment: every deployment starts instances, so the app writes to the empty database before a restore. Draining a target holding an offering is therefore refused.
- **Native builds ship as `native:` directories, pinned by one digest.** An archive plus an unpack kind would repeat per module, into a mutable directory, what the layer format already does once, held to its digest.
- **A native file has a tag of its own.** Every tag engine takes one scalar, so a mapping under `!module-path` would be carried by no loader, and `!module-path native:…` would break what that tag promises.
- **Supervision is in its own module, `process`, not in `shell`.** `Shell.Host` composes commands on local, SSH or pod targets, and half of those cannot honour a restart policy or containment. **`Process.Instance` is a `Telo.Service`**, so loading the application starts nothing until targeted.
- **A process is ready when its ports accept**, and `container`'s readiness kinds stay where they are: no consumer here needs another probe, and a shared probe contract would serve containers and processes differently.
- **First-time setup is a sequence before the instance, not a field of it.** A `preStart` list would run at every supervised restart, which nothing needs, and its "skip when this path exists" check takes a setup killed midway for a finished one; a sequence builds the data directory under another name and renames it.
- **A supervised program is always restarted once it was ready, and never before.** A policy value for a program meant to finish would make a task of a service; an exit before readiness is a wrong setting, which a restart only hides. The delays are not `telo://manifest#/$defs/RetryPolicy`, which bounds attempts.
- **A port supplied `0` is held only for a kind that can take the socket.** An external program must bind its number itself, so holding it only made the port unusable.
- **A claim cannot be abandoned.** `DELETE` is idempotent and answers 204 for an unknown claim, so any working provisioner finishes it, while dropping the record would leave a database nobody tracks.
- **Kubernetes rights are a need, `Kubernetes.NamespaceAccess`, one per application**, supplied only in the environment's own namespace. Readiness is the caller's CEL, not a waiting kind.

## Examples

### An app that needs a database

Before and after, the app is the same; only who supplies `db` changes.

```yaml
kind: Telo.Application
metadata: { name: Shop, version: 1.0.0 }
imports:
  Http: oci://ghcr.io/telorun/http-server@0.51.0
  Postgres: oci://ghcr.io/telorun/postgres@0.17.1
needs:
  db: { kind: Postgres.DatabaseAccess, version: ">=16.0.0" }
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
$ telo deploy ./apps/shop -s production
failed  dpl_4Tq8ZsW1nK
  The app needs values its environment does not set.  inputs_missing
  db (Postgres.DatabaseAccess)
```

After, on a host with one reachable offering:

```console
$ telo deploy ./apps/shop -s production
healthy  dpl_9Hc2RfX6mB

$ telo deploy claims list shop -s production
shop · production
clm_c8f3k2m1x7qz4n6t0w5y9r3hb2  db  postgres  ready
```

### A provisioner that runs its own server

One application: a supervised PostgreSQL from its native directory, set up once by a sequence, and the protocol. Beside the manifest ship `pg_hba.conf` and two scripts.

```yaml
kind: Telo.Application
metadata:
  name: PostgresProvisioner
  version: 0.1.0
  description: >-
    Gives a host's applications their own PostgreSQL databases on a server the host runs
    itself: one database and one login role per claim, dropped when the claim is removed.
imports:
  Http: oci://ghcr.io/telorun/http-server@0.51.0
  Process: oci://ghcr.io/telorun/process@0.1.0
  Shell: oci://ghcr.io/telorun/shell@0.15.0
  Fs: oci://ghcr.io/telorun/fs@0.17.0
  Crypto: oci://ghcr.io/telorun/crypto@0.3.0
needs:
  data: { kind: Telo.DurableDirectory, parameters: { size: 10Gi } }
  superuser:
    kind: Telo.GeneratedPassword
    parameters:
      length: 32
      characterSets: [{ characters: ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 }]
  claimSecret: { kind: Telo.GeneratedSecretKey, parameters: { bytes: 32, encoding: base64url } }
ports:
  postgres: { env: PGPORT, protocol: postgresql, transport: tcp, exposure: network, default: 5432 }
  provisioner: { env: PROVISIONER_PORT, protocol: telo.run/provisioner+http, transport: tcp, exposure: network, default: 8099 }
native:
  - { name: postgresql, entry: directory, format: program, os: linux, arch: amd64, libc: gnu, path: ./native/linux-amd64-gnu }
  - { name: postgresql, entry: directory, format: program, os: darwin, arch: arm64, path: ./native/darwin-arm64 }
sources:
  postgresql:
    version: 17.2.0
    purl: pkg:generic/postgresql
    url: https://downloads.acme.example/postgresql/{version}/postgresql-{version}-{upstream}.tar.gz
    archive: tar.gz
    notices: [./notices/postgresql.COPYRIGHT]
    entries:
      ./native/linux-amd64-gnu:
        upstream: linux-amd64-gnu
        member: postgresql
        sha256: 5f0c8a3d9e41b7726c1d0f9b8e2a4d6370c5e1f8a9b2d4c60718293a4b5c6d7e
      ./native/darwin-arm64:
        upstream: darwin-arm64
        member: postgresql
        sha256: a17e3c5b2d904f6881b0c9d7e6f5a4b3829170615f4e3d2c1b0a998877665544
targets:
  - !ref setup
  - !ref server
  - !ref api
---
kind: Telo.Sequence
metadata: { name: setup }
steps:
  - name: listing
    invoke: { kind: Fs.DirectoryListing, cwd: !cel "resources.data.path" }
  - name: initialize
    if: !cel "!steps.listing.result.entries.exists(e, e.name == 'pgdata')"
    then:
      - name: prepare
        invoke: !ref dataFiles
        inputs:
          write: [{ path: superuser.password, content: !cel "resources.superuser.password" }]
          delete: [pgdata.new]
      - name: build
        try:
          - name: initdb
            invoke: { kind: Shell.Command, host: !ref local }
            inputs:
              args:
                - !native-path postgresql/bin/initdb
                - --username=postgres
                - --auth=scram-sha-256
                - !interpolate "--pwfile=${{ string(resources.data.path.joinPath('superuser.password')) }}"
                - !interpolate "--pgdata=${{ string(resources.data.path.joinPath('pgdata.new')) }}"
          - name: initdbFailed
            when: !cel "steps.initdb.result.exitCode != 0"
            throw: { code: ACME_INITDB_FAILED, message: !cel "steps.initdb.result.stderr" }
        finally:
          - name: forgetPassword
            invoke: !ref dataFiles
            inputs: { delete: [superuser.password] }
      - name: keep
        invoke: { kind: Fs.Move, cwd: !cel "resources.data.path" }
        inputs: { path: pgdata.new, destination: pgdata }
  - name: admission
    invoke: !ref dataFiles
    inputs:
      write: [{ path: pgdata/pg_hba.conf, content: !include-text pg_hba.conf }]
---
kind: Fs.TreeSync
metadata: { name: dataFiles }
cwd: !cel "resources.data.path"
---
kind: Process.Instance
metadata: { name: server }
program: !native-path postgresql/bin/postgres
args:
  - -c
  - listen_addresses=*
  - -c
  - !interpolate "port=${{ ports.postgres }}"
env:
  PGDATA: !cel "string(resources.data.path.joinPath('pgdata'))"
cwd: !cel "resources.data.path"
ports:
  postgres: !cel "ports.postgres"
restart: { initialDelay: 1s, maxDelay: 1m }
stop: { signal: INT, grace: 30s }
---
kind: Shell.LocalHost
metadata: { name: local }
env:
  PGHOST: localhost
  PGPORT: !cel "string(ports.postgres)"
  PGUSER: postgres
  PGPASSWORD: !cel "resources.superuser.password"
---
kind: Http.Server
metadata: { name: api }
listen:
  port: !cel "ports.provisioner"
mounts:
  - path: /v1
    mount: !ref protocol
---
kind: Http.Api
metadata: { name: protocol }
routes:
  - request: { path: /offering, method: GET }
    handler:
      kind: Telo.Value
      value:
        type: { module: oci://ghcr.io/telorun/postgres, name: DatabaseAccess }
        version: 17.2.0
        features: []
        external: false
    returns:
      - status: 200
        content: { application/json: { body: !cel "result" } }
  - request:
      path: /claims/{claimId}
      method: PUT
      schema:
        params: { type: object, required: [claimId], properties: { claimId: { type: string } } }
        body:
          type: object
          required: [addresses]
          properties:
            addresses:
              type: object
              required: [postgres]
              properties:
                postgres:
                  type: object
                  required: [host, port]
                  properties: { host: { type: string }, port: { type: integer } }
    handler:
      kind: Telo.Sequence
      inputType:
        kind: Telo.JsonSchema
        schema:
          type: object
          required: [claimId, host, port]
          properties: { claimId: { type: string }, host: { type: string }, port: { type: integer } }
      outputType:
        kind: Telo.JsonSchema
        schema:
          type: object
          required: [made, message, url]
          properties: { made: { type: boolean }, message: { type: string }, url: { type: string, x-telo-sensitive: true } }
      steps:
        - name: password
          invoke: { kind: Crypto.DeriveKey }
          inputs:
            secret: !cel "resources.claimSecret.key"
            info: !cel "inputs.claimId"
            length: 24
        - name: create
          invoke: { kind: Shell.Command, host: !ref local }
          inputs:
            args:
              - !native-path postgresql/bin/psql
              - --set=ON_ERROR_STOP=1
              - --file=-
            env:
              CLAIM: !cel "inputs.claimId"
              CLAIM_PASSWORD: !cel "steps.password.result.key"
            stdin: !include-text sql/create-claim.sql
      outputs:
        made: !cel "steps.create.result.exitCode == 0"
        message: !cel "steps.create.result.stderr"
        url: !interpolate "postgresql://${{ inputs.claimId }}:${{ steps.password.result.key }}@${{ inputs.host }}:${{ inputs.port }}/${{ inputs.claimId }}"
    inputs:
      claimId: !cel "request.params.claimId"
      host: !cel "request.body.addresses.postgres.host"
      port: !cel "request.body.addresses.postgres.port"
    returns:
      - when: !cel "!result.made"
        status: 202
        headers: { Retry-After: "5" }
        content: { application/json: { body: { message: !cel "result.message" } } }
      - status: 200
        content: { application/json: { body: { internal: { url: !cel "result.url" }, external: null } } }
  - request:
      path: /claims/{claimId}
      method: DELETE
      schema:
        params: { type: object, required: [claimId], properties: { claimId: { type: string } } }
    handler: { kind: Shell.Command, host: !ref local }
    inputs:
      args:
        - !native-path postgresql/bin/psql
        - --set=ON_ERROR_STOP=1
        - --file=-
      env:
        CLAIM: !cel "request.params.claimId"
      stdin: !include-text sql/drop-claim.sql
    returns:
      - when: !cel "result.exitCode != 0"
        status: 202
        headers: { Retry-After: "5" }
        content: { application/json: { body: { message: !cel "result.stderr" } } }
      - status: 204
```

`pg_hba.conf`:

```text
host  all       postgres  127.0.0.1/32  scram-sha-256
host  all       postgres  ::1/128       scram-sha-256
host  all       postgres  all           reject
host  sameuser  all       all           scram-sha-256
```

`sql/create-claim.sql` and `sql/drop-claim.sql`:

```sql
\getenv claim CLAIM
\getenv password CLAIM_PASSWORD
SELECT format('CREATE ROLE %I LOGIN', :'claim') WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'claim') \gexec
ALTER ROLE :"claim" PASSWORD :'password';
SELECT format('CREATE DATABASE %I OWNER %I', :'claim', :'claim') WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = :'claim') \gexec
REVOKE CONNECT ON DATABASE :"claim" FROM PUBLIC;
```

```sql
\getenv claim CLAIM
DROP DATABASE IF EXISTS :"claim" WITH (FORCE);
DROP ROLE IF EXISTS :"claim";
```

Pinning its builds, and what `telo check` says when `program` is written `!native-path postgres/bin/postgres`:

```console
$ telo release stage --pin --module apps/postgres-provisioner
$ telo check ./apps/postgres-provisioner
error  !native-path names 'postgres', which this module does not declare under native:. It declares postgresql.  NATIVE_NAME_UNDECLARED
```

And written `!native-path postgresql/../secrets`:

```console
$ telo check ./apps/postgres-provisioner
error  !native-path 'postgresql/../secrets' climbs out of the native entry postgresql.  NATIVE_PATH_INVALID
```

A server that cannot start, its data being of another major version:

```console
$ telo run ./apps/postgres-provisioner
error  bin/postgres exited with status 1 before it was ready: FATAL:  database files are incompatible with server  ERR_PROCESS_START_FAILED
```

### A provisioner that drives an operator

Its objects live in its own environment's namespace, the only place it has rights. The host admits claimants to that namespace; the policy adds the operator, which runs in another.

```yaml
kind: Telo.Application
metadata:
  name: CnpgProvisioner
  version: 0.1.0
  description: >-
    Gives the applications of a Kubernetes host their own PostgreSQL databases on a
    CloudNativePG cluster it makes and keeps: one database and one login role per claim.
imports:
  Http: oci://ghcr.io/telorun/http-server@0.51.0
  Kubernetes: oci://ghcr.io/telorun/kubernetes@0.1.0
  Crypto: oci://ghcr.io/telorun/crypto@0.3.0
variables:
  operatorNamespace: { env: CNPG_OPERATOR_NAMESPACE, type: string, default: cnpg-system }
needs:
  access:
    kind: Kubernetes.NamespaceAccess
    parameters:
      rules:
        - { apiGroups: [postgresql.cnpg.io], resources: [clusters, databases, databaseroles], verbs: [get, create, patch, delete] }
        - { apiGroups: [""], resources: [secrets], verbs: [get, create, patch, delete] }
        - { apiGroups: [networking.k8s.io], resources: [networkpolicies], verbs: [get, create, patch, delete] }
  claimSecret: { kind: Telo.GeneratedSecretKey, parameters: { bytes: 32, encoding: base64url } }
ports:
  provisioner: { env: PROVISIONER_PORT, protocol: telo.run/provisioner+http, transport: tcp, exposure: network, default: 8099 }
targets:
  - name: cluster
    invoke: { kind: Kubernetes.Apply, connection: !ref ownNamespace }
    inputs:
      object:
        apiVersion: postgresql.cnpg.io/v1
        kind: Cluster
        metadata: { name: postgres }
        spec:
          instances: 1
          imageName: "ghcr.io/cloudnative-pg/postgresql:17.2"
          storage: { size: 10Gi }
          postgresql: { pg_hba: [hostssl sameuser all all scram-sha-256, host all all all reject] }
  - name: admission
    invoke: { kind: Kubernetes.Apply, connection: !ref ownNamespace }
    inputs:
      object:
        apiVersion: networking.k8s.io/v1
        kind: NetworkPolicy
        metadata: { name: postgres }
        spec:
          podSelector: { matchLabels: { cnpg.io/cluster: postgres } }
          policyTypes: [Ingress]
          ingress:
            - from:
                - namespaceSelector:
                    matchLabels: { kubernetes.io/metadata.name: !cel "variables.operatorNamespace" }
  - !ref api
---
kind: Kubernetes.Connection
metadata: { name: ownNamespace }
access: !ref access
---
kind: Http.Server
metadata: { name: api }
listen:
  port: !cel "ports.provisioner"
mounts:
  - path: /v1
    mount: !ref protocol
---
kind: Http.Api
metadata: { name: protocol }
routes:
  - request: { path: /offering, method: GET }
    handler:
      kind: Telo.Value
      value:
        type: { module: oci://ghcr.io/telorun/postgres, name: DatabaseAccess }
        version: 17.2.0
        features: []
        external: false
    returns:
      - status: 200
        content: { application/json: { body: !cel "result" } }
  - request:
      path: /claims/{claimId}
      method: PUT
      schema:
        params: { type: object, required: [claimId], properties: { claimId: { type: string } } }
    handler:
      kind: Telo.Sequence
      inputType:
        kind: Telo.JsonSchema
        schema: { type: object, required: [claimId], properties: { claimId: { type: string } } }
      outputType:
        kind: Telo.JsonSchema
        schema:
          type: object
          required: [ready, message, url]
          properties: { ready: { type: boolean }, message: { type: string }, url: { type: string, x-telo-sensitive: true } }
      steps:
        - name: password
          invoke: { kind: Crypto.DeriveKey }
          inputs:
            secret: !cel "resources.claimSecret.key"
            info: !cel "inputs.claimId"
            length: 24
        - name: credentials
          invoke: { kind: Kubernetes.Apply, connection: !ref ownNamespace }
          inputs:
            object:
              apiVersion: v1
              kind: Secret
              metadata: { name: !interpolate "${{ inputs.claimId }}-credentials" }
              type: kubernetes.io/basic-auth
              stringData:
                username: !cel "inputs.claimId"
                password: !cel "steps.password.result.key"
        - name: role
          invoke: { kind: Kubernetes.Apply, connection: !ref ownNamespace }
          inputs:
            object:
              apiVersion: postgresql.cnpg.io/v1
              kind: DatabaseRole
              metadata: { name: !cel "inputs.claimId" }
              spec:
                cluster: { name: postgres }
                name: !cel "inputs.claimId"
                login: true
                passwordSecret: { name: !interpolate "${{ inputs.claimId }}-credentials" }
                databaseRoleReclaimPolicy: delete
        - name: database
          invoke: { kind: Kubernetes.Apply, connection: !ref ownNamespace }
          inputs:
            object:
              apiVersion: postgresql.cnpg.io/v1
              kind: Database
              metadata: { name: !cel "inputs.claimId" }
              spec:
                cluster: { name: postgres }
                name: !cel "inputs.claimId"
                owner: !cel "inputs.claimId"
                databaseReclaimPolicy: delete
        - name: cluster
          invoke: { kind: Kubernetes.Get, connection: !ref ownNamespace }
          inputs: { apiVersion: postgresql.cnpg.io/v1, kind: Cluster, name: postgres }
      outputs:
        ready: !cel >-
          steps.role.result.object.?status.?applied.orValue(false)
          && steps.database.result.object.?status.?applied.orValue(false)
        message: !cel >-
          steps.cluster.result.object == null ? 'the cluster postgres does not exist'
          : steps.cluster.result.object.?status.?phase.orValue('the cluster is being made')
        url: !interpolate "postgresql://${{ inputs.claimId }}:${{ steps.password.result.key }}@postgres-rw.${{ resources.access.namespace }}.svc:5432/${{ inputs.claimId }}?sslmode=require"
    inputs:
      claimId: !cel "request.params.claimId"
    returns:
      - when: !cel "!result.ready"
        status: 202
        headers: { Retry-After: "10" }
        content: { application/json: { body: { message: !cel "result.message" } } }
      - status: 200
        content: { application/json: { body: { internal: { url: !cel "result.url" }, external: null } } }
    catches:
      - status: 503
        headers: { Retry-After: "10" }
        content: { application/problem+json: {} }
  - request:
      path: /claims/{claimId}
      method: DELETE
      schema:
        params: { type: object, required: [claimId], properties: { claimId: { type: string } } }
    handler:
      kind: Telo.Sequence
      inputType:
        kind: Telo.JsonSchema
        schema: { type: object, required: [claimId], properties: { claimId: { type: string } } }
      steps:
        - name: database
          invoke: { kind: Kubernetes.Delete, connection: !ref ownNamespace }
          inputs: { apiVersion: postgresql.cnpg.io/v1, kind: Database, name: !cel "inputs.claimId" }
        - name: role
          when: !cel "steps.database.result.deleted"
          invoke: { kind: Kubernetes.Delete, connection: !ref ownNamespace }
          inputs: { apiVersion: postgresql.cnpg.io/v1, kind: DatabaseRole, name: !cel "inputs.claimId" }
        - name: credentials
          when: !cel "steps.database.result.deleted && steps.role.result.deleted"
          invoke: { kind: Kubernetes.Delete, connection: !ref ownNamespace }
          inputs: { apiVersion: v1, kind: Secret, name: !interpolate "${{ inputs.claimId }}-credentials" }
      outputs:
        gone: !cel "steps.database.result.deleted && steps.role.result.deleted && steps.credentials.result.deleted"
    inputs:
      claimId: !cel "request.params.claimId"
    returns:
      - when: !cel "!result.gone"
        status: 202
        headers: { Retry-After: "10" }
        content: { application/json: { body: { message: the database is being removed } } }
      - status: 204
    catches:
      - status: 503
        headers: { Retry-After: "10" }
        content: { application/problem+json: {} }
```

On a target that does not give it those rights:

```console
$ telo deploy ./apps/cnpg-provisioner -s production
failed  dpl_2Vb7NdQ5tL
  The app needs values its environment does not set.  inputs_missing
  access (Kubernetes.NamespaceAccess): target shop-k8s does not allow namespace access for project acme
```

On a cluster without CloudNativePG, on one whose rights the host narrowed, with a spec the API server refuses, and with the API server away:

```text
ERR_KUBERNETES_KIND_NOT_SERVED  The cluster serves no postgresql.cnpg.io/v1 Cluster. Install the operator that defines it.
ERR_KUBERNETES_FORBIDDEN        clusters.postgresql.cnpg.io is forbidden: User "system:serviceaccount:cnpg-prod:app" cannot patch resource "clusters"
ERR_KUBERNETES_REJECTED         Cluster.postgresql.cnpg.io "postgres" is invalid: spec.instances: Invalid value: 0
ERR_KUBERNETES_UNAVAILABLE      The API server https://10.96.0.1 did not answer: connection refused
```

### Checking a provisioner

The test an author copies and fills with the needs and addresses of their own provisioner, here the first one:

```yaml
kind: Telo.Application
metadata: { name: ProvisionerTest, version: 1.0.0 }
imports:
  App: oci://ghcr.io/telorun/app@0.11.1
  HttpClient: oci://ghcr.io/telorun/http-client@0.28.0
  Timer: oci://ghcr.io/telorun/timer@0.12.0
  Assert: oci://ghcr.io/telorun/assert@0.26.0
variables:
  dataDir: { env: PROVISIONER_TEST_DATA, type: string, x-telo-type: Telo.HostPath, default: .telo/provisioner-test }
targets:
  - !ref test
---
kind: HttpClient.Request
metadata: { name: call }
---
kind: Telo.Sequence
metadata: { name: test }
with:
  - kind: App.Instance
    metadata: { name: provisioner }
    source: ../telo.yaml
    ports: { postgres: 0, provisioner: 0 }
    needs:
      data: { path: !cel "variables.dataDir" }
      superuser: { password: TestSuperuserPassword0123456789A }
      claimSecret: { key: cHJvdmlzaW9uZXItdGVzdC1jbGFpbS1zZWNyZXQtMzI }
targets:
  - !ref provisioner
steps:
  - name: request
    value:
      base: !interpolate "http://127.0.0.1:${{ resources.provisioner.status.ports.provisioner }}/v1"
      body:
        need: { path: db, version: ">=16.0.0", features: [], parameters: {} }
        addresses: { postgres: { host: 127.0.0.1, port: !cel "resources.provisioner.status.ports.postgres" } }
  - name: offering
    invoke: !ref call
    inputs: { url: !interpolate "${{ steps.request.result.base }}/offering", method: GET }
  - name: made
    invoke: !ref call
    inputs: { url: !interpolate "${{ steps.request.result.base }}/claims/ctest0001", method: PUT, body: !cel "steps.request.result.body" }
  - name: untilMade
    while: !cel "steps.made.result.status == 202"
    do:
      - { name: pause, invoke: { kind: Timer.Delay }, inputs: { duration: 1s } }
      - name: made
        invoke: !ref call
        inputs: { url: !interpolate "${{ steps.request.result.base }}/claims/ctest0001", method: PUT, body: !cel "steps.request.result.body" }
  - name: again
    invoke: !ref call
    inputs: { url: !interpolate "${{ steps.request.result.base }}/claims/ctest0001", method: PUT, body: !cel "steps.request.result.body" }
  - name: removed
    invoke: !ref call
    inputs: { url: !interpolate "${{ steps.request.result.base }}/claims/ctest0001", method: DELETE }
  - name: untilRemoved
    while: !cel "steps.removed.result.status == 202"
    do:
      - { name: rest, invoke: { kind: Timer.Delay }, inputs: { duration: 1s } }
      - name: removed
        invoke: !ref call
        inputs: { url: !interpolate "${{ steps.request.result.base }}/claims/ctest0001", method: DELETE }
  - name: neverMade
    invoke: !ref call
    inputs: { url: !interpolate "${{ steps.request.result.base }}/claims/ctest0002", method: DELETE }
  - name: verify
    invoke: { kind: Assert.Equals }
    inputs:
      actual:
        type: !cel "steps.offering.result.body.type"
        made: !cel "steps.made.result.status"
        again: !cel "steps.again.result.body == steps.made.result.body"
        removed: !cel "steps.removed.result.status"
        neverMade: !cel "steps.neverMade.result.status"
      expected:
        type: { module: oci://ghcr.io/telorun/postgres, name: DatabaseAccess }
        made: 200
        again: true
        removed: 204
        neverMade: 204
```

### Registering, choosing, listing and deleting

```console
$ telo deploy offerings create postgres postgres-provisioner -s production --allow-project acme
postgres  postgres-provisioner · production  shop-vm  reading what it supplies

$ telo deploy offerings create analytics shop -s production
error  shop's version 1.0.0 in production declares no telo.run/provisioner+http port. /body/environmentId  validation_failed

$ telo deploy offerings list
postgres   postgres-provisioner · production  shop-vm  postgres/DatabaseAccess  17.2.0  open to acme
reporting  postgres-provisioner · reporting   shop-vm  postgres/DatabaseAccess  17.2.0  open to all projects
queue      queue-provisioner · production     shop-vm  open to all projects  unavailable: GET /v1/offering: connection refused

$ telo deploy needs set shop db --offering postgres -s staging
shop · staging
  saved db: offering postgres
  A need that names another offering starts empty; what it had is kept 30 days.

$ telo deploy needs set shop db --offering postgress -s staging
shop · staging
error  No offering postgress is open to this project; open are postgres, reporting. /body/offering  validation_failed

$ telo deploy needs set shop db url --offering postgres -s staging
error  Give the need's fields or --offering, not both.

$ telo deploy needs list shop -s staging
shop · staging
db  offering postgres  saved, not deployed

$ telo deploy claims list shop -s production
shop · production
clm_c8f3k2m1x7qz4n6t0w5y9r3hb2  db  postgres  ready
clm_c9a1c7p4w2hd5s8j3v6g1k0xe7  detached from reports, deleted 2027-01-13T09:12:00Z  postgres  ready

$ telo deploy claims delete shop clm_c8f3k2m1x7qz4n6t0w5y9r3hb2 -s production
shop · production
error  The claim is attached to the need db.  need_claim_attached

$ telo deploy claims delete shop clm_c9a1c7p4w2hd5s8j3v6g1k0xe7 -s production
shop · production
  deleting clm_c9a1c7p4w2hd5s8j3v6g1k0xe7 and its data

$ telo deploy offerings update postgres --allow-project acme --allow-project globex
postgres  postgres-provisioner · production  shop-vm  open to acme, globex

$ telo deploy offerings update queue --all-projects
queue  queue-provisioner · production  shop-vm  open to all projects

$ telo deploy offerings update postgres --all-projects --closed
error  Give one of --allow-project, --all-projects or --closed.

$ telo deploy offerings update reporting --closed
reporting  postgres-provisioner · reporting  shop-vm  closed to new claims

$ telo deploy offerings delete reporting
  deleted reporting

$ telo deploy offerings delete postgres
error  The offering holds need claims. clm_c8f3k2m1x7qz4n6t0w5y9r3hb2, clm_c9a1c7p4w2hd5s8j3v6g1k0xe7  need_claim_exists

$ telo deploy offerings delete queue
error  The offering holds need claims. clm_c5t0b8n2y6mr1x9d4k7w3qh0zf is being deleted: the server is shutting down  need_claim_exists
```

### Deployment outcomes

A later version asking `features: [pgvector]` of the claim it has, a new environment asking the same of a host where no offering carries it, and a version renaming `db` to `store`:

```console
$ telo deploy ./apps/shop -s production
failed  dpl_7Mf1ZxC4vJ
  A service this app needs could not be supplied.  need_claim_unavailable
  db: offering postgres carries no feature pgvector

$ telo deploy ./apps/shop -s preview
failed  dpl_6Yk3GwP8sD
  The app needs values its environment does not set.  inputs_missing
  db (Postgres.DatabaseAccess): offering postgres carries no feature pgvector

$ telo deploy ./apps/shop -s production
failed  dpl_8Lp5BtR2qH
  The app no longer declares a need whose claim holds data, and declares a new one of the same type.  claim_need_renamed
  db is gone and store is new. Keep the name db to keep its data, or start empty with `telo deploy needs set shop store --offering postgres -s production`
```

### On the wire: deploy protocol

```http
POST /deploy/v1/need-offerings
Content-Type: application/json

{ "name": "postgres", "environmentId": "env_5rT9yUe2Wq", "allowedProjectIds": ["prj_3kLm8NbV0x"] }
```

```http
HTTP/1.1 201 Created
Content-Type: application/json

{ "id": "nof_7c2m1Qx8Zt", "name": "postgres", "environmentId": "env_5rT9yUe2Wq", "targetId": "tgt_1aSd4FgH6j", "allowedProjectIds": ["prj_3kLm8NbV0x"],
  "type": null, "version": null, "features": null, "external": null, "available": false, "message": null }
```

```http
PATCH /deploy/v1/need-offerings/nof_7c2m1Qx8Zt
Content-Type: application/json

{ "allowedProjectIds": [] }
```

```http
HTTP/1.1 200 OK
Content-Type: application/json

{ "id": "nof_7c2m1Qx8Zt", "name": "postgres", "environmentId": "env_5rT9yUe2Wq", "targetId": "tgt_1aSd4FgH6j", "allowedProjectIds": [],
  "type": { "module": "oci://ghcr.io/telorun/postgres", "name": "DatabaseAccess" }, "version": "17.2.0", "features": [], "external": false, "available": true, "message": null }
```

```http
DELETE /deploy/v1/environments/env_5rT9yUe2Wq
```

```http
HTTP/1.1 409 Conflict
Content-Type: application/problem+json

{ "type": "about:blank", "title": "Need offering exists", "status": 409, "code": "need_offering_exists", "detail": "The environment holds the need offering postgres.", "needOfferingIds": ["nof_7c2m1Qx8Zt"] }
```

The deployment made when a claim's values change, as `GET /deploy/v1/deployments/dpl_3Wn6KtF9rS` begins:

```json
{ "id": "dpl_3Wn6KtF9rS", "environmentId": "env_8pLk2JhG4f", "trigger": "claims", "sourceDeploymentId": "dpl_9Hc2RfX6mB", "status": "healthy" }
```

What a viewer reads of the offerings open to an environment, as a member of `GET /deploy/v1/environments/env_8pLk2JhG4f`:

```json
{ "needOfferings": [{ "name": "postgres", "type": { "module": "oci://ghcr.io/telorun/postgres", "name": "DatabaseAccess" }, "version": "17.2.0", "features": [] }] }
```

```http
PUT /deploy/v1/environments/env_8pLk2JhG4f/needs/db
Content-Type: application/json

{ "offering": "postgres" }
```

```http
HTTP/1.1 200 OK
Content-Type: application/json

{ "need": "db", "fields": [], "offering": "postgres",
  "updatedAt": "2026-12-14T09:12:00Z", "updatedBy": { "type": "user", "id": "usr_9qWe4RtY7u", "name": "Ada" } }
```

```http
GET /deploy/v1/projects/prj_3kLm8NbV0x/need-claims
```

```http
HTTP/1.1 200 OK
Content-Type: application/json

{ "items": [
  { "id": "clm_c8f3k2m1x7qz4n6t0w5y9r3hb2", "environmentId": "env_8pLk2JhG4f", "appId": "app_6zXc1VbN3m", "need": "db", "detachedAt": null, "detachedFrom": null, "offering": "postgres", "state": "ready", "message": null, "deletesAt": null },
  { "id": "clm_c9a1c7p4w2hd5s8j3v6g1k0xe7", "environmentId": "env_8pLk2JhG4f", "appId": "app_6zXc1VbN3m", "need": null, "detachedAt": "2026-12-14T09:12:00Z", "detachedFrom": "reports", "offering": "postgres", "state": "ready", "message": null, "deletesAt": "2027-01-13T09:12:00Z" }
], "nextCursor": null }
```

### On the wire: one claim, between the agent and a provisioner

```http
GET /v1/offering
```

```http
HTTP/1.1 200 OK
Content-Type: application/json

{ "type": { "module": "oci://ghcr.io/telorun/postgres", "name": "DatabaseAccess" }, "version": "17.2.0", "features": [], "external": false }
```

```http
PUT /v1/claims/c8f3k2m1x7qz4n6t0w5y9r3hb2
Content-Type: application/json

{ "need": { "path": "db", "version": ">=16.0.0", "features": [], "parameters": {} },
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

{ "internal": { "url": "postgresql://c8f3k2m1x7qz4n6t0w5y9r3hb2:Zk1Rr8vYb2qLc9TfWnGs4hEoPd7uJa6K@10.88.4.2:5432/c8f3k2m1x7qz4n6t0w5y9r3hb2" }, "external": null }
```

From a provisioner answering `external: true`, whose load balancer has an address of its own, the same claim for a claimant on any target:

```http
HTTP/1.1 200 OK
Content-Type: application/json

{ "internal": { "url": "postgresql://c8f3k2m1x7qz4n6t0w5y9r3hb2:Zk1Rr8vYb2qLc9TfWnGs4hEoPd7uJa6K@postgres-rw.cnpg-prod.svc:5432/c8f3k2m1x7qz4n6t0w5y9r3hb2?sslmode=require" },
  "external": { "url": "postgresql://c8f3k2m1x7qz4n6t0w5y9r3hb2:Zk1Rr8vYb2qLc9TfWnGs4hEoPd7uJa6K@203.0.113.7:5432/c8f3k2m1x7qz4n6t0w5y9r3hb2?sslmode=require" } }
```

Removing it, while it is going and once gone:

```http
DELETE /v1/claims/c8f3k2m1x7qz4n6t0w5y9r3hb2
```

```http
HTTP/1.1 202 Accepted
Content-Type: application/json
Retry-After: 10

{ "message": "the database is being removed" }
```

```http
HTTP/1.1 204 No Content
```

A need whose type takes parameters, asked beyond what the provisioner gives:

```http
PUT /v1/claims/c5t0b8n2y6mr1x9d4k7w3qh0zf
Content-Type: application/json

{ "need": { "path": "jobs", "version": null, "features": [], "parameters": { "partitions": 500 } }, "addresses": {} }
```

```http
HTTP/1.1 422 Unprocessable Content
Content-Type: application/problem+json

{ "type": "about:blank", "title": "Unprocessable Content", "status": 422, "detail": "partitions: at most 100 can be given, 500 are asked" }
```

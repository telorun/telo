# Changelog

## 0.30.0 - 2026-12-07
### Added
* A /v1 session port mapping now carries the application protocol as `protocol` (`http`, `https`, `grpc`, `mqtt`, ...) with required `transport` (`tcp` | `udp`) and `exposure` (`network` | `local`); a mapping without them is still read with the old meaning (its `protocol` as the transport, `tcp` meaning `http`, exposure `network`). This changes what `protocol` means for implementers of the contract. A runner never exposes, dials or publishes a local port, and tcp/udp decisions use the transport.

## 0.29.0 - 2026-12-05
### Added
* An app asking to open its own public address is reported as `reach: "public"`, decided by what the backend serves and never by what the app announced, once each port change announced before the request is routed or has failed, or 10 seconds have passed since it was announced, judged then by what is served. Breaking for a backend: `BackendWorkload.portForOrigin(origin)` is required, and `applyDeclaredPorts` returns a promise that always settles, in time bounded by the backend's own request deadlines, once the change is published, has failed or gave way to a newer one; calls may overlap, and ordering them is the backend's job.

## 0.28.1 - 2026-11-29
### Fixed
* A run that goes away with its workload (a suspend, an app-set or agent change, a failure) is reported as ended, with the reason, when its app is next ready, so a client replaying the stream no longer reads it as live.
* The workspace routes answer the retryable 409 session_busy, never a 500, while the session's workload is being removed or replaced: the cause is logged, what the workspace itself answered keeps its own status, and a write that never reached the workload costs no reload budget.

## 0.28.0 - 2026-11-27
### Added
* The session supervisor speaks protocol generation 2, which adds GET /v1/port-forward?port=<n>: a WebSocket under the same bearer token (4401 / 4403) relaying raw bytes both ways to 127.0.0.1:<n> inside the container, closed 4400 for a malformed port and 4502 when nothing accepts the connection, independent of the connection driving the supervisor, and reading nothing more from the port while 1 MiB is unsent rather than closing. SupervisorClient.openPortForward and SupervisedApp.openPortForward open one as a byte stream, and FakeSupervisor answers them. AppAddresses.inspect is now { listen, connect(signal) }: core speaks the debug stream's HTTP over the stream a backend's opener returns instead of dialling a URL, keeping its retry until the run ends, and openInspectSocket is the plain-socket opener; a backend that returned { listen, url } must return an opener instead.

## 0.27.1 - 2026-11-24
### Fixed
* Regular expressions that could take polynomial or exponential time on crafted input now run in linear time with the same results.

## 0.27.0 - 2026-11-22
### Added
* Every Run of a session's application receives its own TELO_HOST_STATE_DIR (apps/<app name>/ of the session's storage, owned by the session user, kept by suspend and removed with the session) and its own TELO_HOST_SECRET_SEED, derived from the runner's root seed, the session id and the application's name, over any value the client sent. The root seed is RUNNER_SECRET_SEED when set, else a secret-seed file the runner keeps in its state directory beside the session store; a value or file that is not 32 bytes of unpadded base64url refuses to boot, naming it. With the PostgreSQL session store and no RUNNER_SECRET_SEED no seed is delivered and the runner logs a startup warning. The local runner strips RUNNER_SECRET_SEED from every process it spawns.
* Shares: with RUNNER_SHARES on over a Postgres store, an identity and a backend that routes shares, the runner serves POST/GET/DELETE /v1/shares (get-or-create by name, newest activity first, 429 too_many_shares at RUNNER_MAX_SHARES_PER_OWNER), advertises features.shares in /v1/capabilities, and deletes an unconnected share RUNNER_SHARE_RETENTION_SECONDS after its last activity. Adds the settings RUNNER_SHARES, RUNNER_ROLE, RUNNER_MAX_CONNECTED_SHARES, RUNNER_MAX_CONNECTED_SHARES_PER_OWNER, RUNNER_MAX_SHARES_PER_OWNER, RUNNER_MAX_SHARE_CONCURRENT_REQUESTS, RUNNER_MAX_SHARE_BYTES_PER_SECOND and RUNNER_SHARE_RETENTION_SECONDS, each refusing to boot over SQLite, without identity or over a backend with no shareRouting. The session store moves to schema version 3: session and share ids are drawn from one never-reused runner_host_ids namespace (existing session ids are carried in), and Postgres gains runner_shares with the fence, lease and connected-limit operations a relay calls. A DPoP proof's htu is now the URL the route supplies to IdentityVerifier.verify, not always the audience plus the path.
* The relay: RUNNER_ROLE=relay is started with buildRelayServer (buildServer now refuses that role) and serves no /v1 route. It holds share tunnels at /v1/shares/{id}/tunnel on the tunnel URL's host (WebSocket subprotocol telo-share-1, the upgrade and every auth verified through the identity verifier against the tunnel URL), writes the fence (epoch, lease, both connected-share limits) to the share store, renews every held lease every 5 s and closes a deleted share 4404 and a taken-over one 4409 after an HTTP/2 GOAWAY. Visitors to [<label>--]<port>-<id>.<baseDomain> are answered from the tunnels it holds alone, never from the store: 503 Retry-After 5 'This share is not connected.', 503 Retry-After 1 'This share is busy.' at RUNNER_MAX_SHARE_CONCURRENT_REQUESTS, 404 for a host that does not parse or a port not announced, 504 when no answer begins within 60 s; each tunnel is shaped to RUNNER_MAX_SHARE_BYTES_PER_SECOND each way. RunnerBackend.shareRouting gains baseDomain, and IdentityVerifier.verify also answers the token's expiresAt.
* The /v1 shapes are now served from @telorun/runner-protocol instead of runner-core's own definitions, and runner-core's tests validate every route's answer and every event against the protocol's schema.
### Security
* Updated fastify to 5.12.5 or later, fixing the authentication bypass (GHSA-p68q-wchp-6fh7) and request validation bypass (GHSA-hwr6-493r-vm6h) advisories.

## 0.26.0 - 2026-11-19
### Added
* Documentation names the host runner, telo-host-runner, as the local-process backend instead of the telo CLI; the session contract and its behaviour are unchanged.

## 0.25.0

### Minor Changes

- 2189641: A session's event stream now carries an `openUrl` event when an app asks for a page to be opened with `Telo.OpenUrl`: `{ app, generation, url, reach, port? }`, derived from the app's `Kernel.OpenUrlRequested` debug frame. Core accepts only an absolute http or https URL without credentials, re-serializes it, and says whether it points at a port the session routes (`port`), a loopback port it does not (`unrouted`) or another address (`external`); each URL is published once per app generation, at most 16 per generation. Clients ignore event types they do not know.

### Patch Changes

- Updated dependencies [2189641]
  - @telorun/debug-wire@0.4.9

## 0.24.2

### Patch Changes

- Updated dependencies [0d833e3]
  - @telorun/debug-wire@0.4.8

## 0.24.2-rc.0

### Patch Changes

- Updated dependencies [0d833e3]
  - @telorun/debug-wire@0.4.8-rc.0

## 0.24.1

### Patch Changes

- e457b1a: A published package's README and markdown links to files in the repository are rewritten to the git tag of the release run that publishes it (`v<version>`, or `packages-<x.y>-<n>`) when it is packed, instead of pointing at whichever ref a reader's browser happens to resolve them against. Source files are left as written.
- Updated dependencies [e457b1a]
  - @telorun/debug-wire@0.4.7

## 0.24.1-rc.0

### Patch Changes

- e457b1a: A published package's README and markdown links to files in the repository are rewritten to the git tag of the release run that publishes it (`v<version>`, or `packages-<x.y>-<n>`) when it is packed, instead of pointing at whichever ref a reader's browser happens to resolve them against. Source files are left as written.
- Updated dependencies [e457b1a]
  - @telorun/debug-wire@0.4.7-rc.0

## 0.24.0

### Minor Changes

- 9c17f98: `@telorun/runner-core/container` reads the container runners' session user: `loadSessionUserFromEnv` (`RUNNER_SESSION_USER`, `<uid>:<gid>`) and `loadSessionUserFromObject` (a configuration file's `{ uid, gid }` map) share one validation and the default `DEFAULT_SESSION_USER` (`1000:1000`) — numeric ids only, uid `0` refused, gid `0` allowed — each refusal naming the variable or the file key.

### Patch Changes

- Updated dependencies [9c17f98]
  - @telorun/debug-wire@0.4.6

## 0.23.0

### Minor Changes

- 3df9817: Add `loadAgentFromObject`, which builds the co-resident agent from a configuration file a runner has already parsed. It takes the same settings as the `AGENT_*` variables (`image` / `moduleRef`, `port`, `pullPolicy`, `tokenEnv`, `title`, `description`, `env`), validates them the same way, and names the file's keys in each refusal. The file is closed — an unknown key is refused — and holds no secret: `secretEnv` lists names, each read from the `AGENT_SECRET_<NAME>` variable, and an unset one is refused. `loadAgentFromEnv` is unchanged and shares the validation. `sessionContainersConfig` completes session-container settings a runner read itself with `RUNNER_INTERNAL_URL`, naming the setting that turned them on when the URL is missing.

## 0.22.0

### Minor Changes

- ad18a4f: Breaking: `RUNNER_APPS` is retired, and a runner that sets it refuses to boot, naming its replacement. The co-resident agent is configured by `AGENT_*` variables instead: `AGENT_IMAGE` (a container image, as before) or `AGENT_MODULE_REF` (an `oci://` reference or an absolute host path, run as `telo run` on the runner's kernel image and fetched at start), with `AGENT_PORT` required, and `AGENT_ENV`, `AGENT_PULL_POLICY`, `AGENT_TOKEN_ENV`, `AGENT_TITLE` and `AGENT_DESCRIPTION`. The catalog of named apps is gone; the one agent is advertised as `authoring-agent`. The k8s chart's `agent.moduleRef` value renders `AGENT_MODULE_REF`; a host path there is refused, since a pod cannot read the operator's machine.

## 0.21.1

### Patch Changes

- 635b289: The Kubernetes runner runs every application of a session in one `apps` container, so adding, removing or re-versioning an app no longer recreates the pod and restarts the workspace and agent. Each app runs on its own telo release binary, downloaded from `RUNNER_TELO_RELEASES_URL` (chart: `session.teloReleasesUrl`) onto the session claim. A session holds at most eight apps (`400 too_many_apps`), the `RUNNER_MAX_*` limits are shared by them, and unreleased builds are refused. `RUNNER_TELO_IMAGE_*` and `RUNNER_TELO_UNRELEASED_IMAGE` no longer apply to k8s. The supervisor gains `--slots <n>` to run several supervisors in one container.

## 0.21.0

### Minor Changes

- 3a59a93: Runners gain a durable session store and renamed session settings. `RUNNER_SESSION_STORE` selects `sqlite` (default, Node's built-in SQLite in `sessions.sqlite` under `RUNNER_STATE_DIR`) or `postgres` (`RUNNER_SESSION_STORE_URL`); it keeps each session's owner, workspace name, agent, app set, config, status and times, never env or tokens, with one session per owner and workspace, plus the DPoP `jti`s seen, under a versioned schema whose migrations carry records forward. The k8s and docker runners open it at boot and refuse to start with SQLite and no `RUNNER_STATE_DIR`. Session settings are renamed: `RUNNER_WATCH_MAX_SESSIONS` → `RUNNER_MAX_SESSIONS` (default 8, running sessions), `RUNNER_WATCH_IDLE_SECONDS` → `RUNNER_SESSION_IDLE_SECONDS`, `RUNNER_WATCH_MAX_TTL_SECONDS` → `RUNNER_SESSION_MAX_RUNNING_SECONDS`, `RUNNER_WATCH_SUSPENDED_TTL_SECONDS` → `RUNNER_SESSION_RETENTION_SECONDS` (default 30 days), `RUNNER_WATCH_RELOAD_LIMIT` → `RUNNER_SESSION_RELOAD_LIMIT`; `RUNNER_WATCH_SESSIONS` (every session is now a workspace session, so there is nothing to switch on), `RUNNER_WORKSPACE_CHECKPOINT_SECONDS`, `RUNNER_EXIT_TTL_MS`, `RUNNER_MAX_TTL_SECONDS` and `RUNNER_APP_MAX_TTL_SECONDS` are removed, and a runner started with any of them set refuses to boot, naming the replacement. The k8s runner reads `RUNNER_SESSION_STORAGE_SIZE` (default `5Gi`) and `RUNNER_SESSION_STORAGE_CLASS`, and its chart's `watch.*` values become `sessions.idleSeconds` / `maxRunningSeconds` / `retentionSeconds` / `reloadLimit`, with `runner.maxSessions` defaulting to 8 and `limits.maxTtlSeconds` gone.
- 3a59a93: A runner session is now a durable workspace, and its contract is rewritten around that (breaking). `POST /v1/sessions` takes `{ workspace, agent?, apps, config? }` — no bundle, no env, no `mode` — creates an empty session whose apps sit idle until `POST /v1/sessions/:id/apps/:app/run` (`{ env, io, cols?, rows? }`, `409 run_active` while one is live) and `…/stop`, and answers `409 session_exists` with the existing id for an owner's second session on one workspace. New routes: `PUT …/agent`, `POST …/suspend`, `POST …/io-tickets`; telo versions are judged on create and `PUT …/apps`. A create with no identity answers a resume secret once and keeps only its SHA-256; every session route takes it as `Authorization: Bearer` (`401 session_auth_required` without it, `404` for a session it does not own), and `/io` takes only a single-use 30 s `?ticket=` (closes `4401` without one, `4403` for a used, expired or foreign one). Every record change goes to the session store first; at boot every stored session is loaded, a running one adopted or suspended, and the orphan sweep spares known sessions; sessions suspend when idle or past `RUNNER_SESSION_MAX_RUNNING_SECONDS`, `failed` ones keep their storage and resume, and retention deletes suspended ones with their storage. Each app reports an `app` event (`ready`, `running` with its `runId`, `ready` with how a run `ended`), `run` triggers are `run` / `watch` / `manual`, reachability is reported only while an app runs, and the agent's token is minted per workload creation. Removed: one-shot `run` sessions, `POST /v1/apps/:name/sessions` and the capabilities `apps` list (with its `RunnerAppDescriptor` type), `features.watch`, the `exited` status, the workspace checkpoint (and the workspace app's `/workspace/snapshot` route), `stopAllSessions` and `watch.enabled`. The `RunnerBackend` seam becomes `create` / `adopt` / `destroy` / `reapOrphans({ known, live })` over a `BackendWorkload` (`runApp`, `stopApp`, per-run stdin and resize, `setApps`, `setAgent`, `suspend`, `detach`), with `buildServer` now taking the session `store`. A runner configured with `RUNNER_IDENTITY_AUDIENCE` (its canonical https base URL) and `RUNNER_IDENTITY_ISSUERS` (comma-separated https issuers) — boot refuses either alone, an http one, and an audience with a query, fragment or trailing slash — also accepts DPoP-bound identities: `Authorization: DPoP <access token>` plus a `DPoP` proof, the token an RFC 9068 JWT from a configured issuer (keys through RFC 8414 / OIDC discovery) for the audience with a `cnf.jkt`, the proof bound to that key, the request method and `<audience><path>`, within 120 s, with `ath` and a `jti` never seen before (kept in the session store across restarts). It advertises RFC 9728 metadata as `identity` on `/v1/capabilities` and at `/.well-known/oauth-protected-resource`, and every 401 carries `WWW-Authenticate: DPoP … resource_metadata="…"`. Refusals are `401 invalid_token` / `invalid_dpop_proof`, and an unreachable issuer `503 identity_provider_unavailable` while resume secrets keep working. An identity's create is owned by `(iss, sub)` with no secret; `GET /v1/sessions` (`?workspace=`) lists an identity's sessions (`403 identity_required` for a resume secret); `POST /v1/sessions/:id/owner` with `{ resumeSecret }` adopts a resume-secret session for the identity (`404` for a wrong secret, `409 session_exists` when the identity already has one for that workspace).

  New: the session supervisor, the main process every app container runs — a static Linux executable built from the package's `supervisor/` crate (`build:supervisor`, `--target x86_64-unknown-linux-musl` / `aarch64-unknown-linux-musl`), not shipped on npm. It listens on `TELO_SUPERVISOR_LISTEN` at `GET /v1/supervisor` for one WebSocket carrying `Authorization: Bearer <TELO_SUPERVISOR_TOKEN>` (`4401` without it, `4403` for another; both variables are removed from its environment before anything runs), and speaks protocol generation 1 (`specs/supervisor-protocol.md`): the runner's `hello { generation, lastSeq }` answered with the supervisor's `hello { generation, instance, state, runId? }` and a replay of its output ring above `lastSeq`; `run` / `stop` / `resize` and stdin frames in; `started` / `exited` / `failed` / `refused` and `[seq][stream][payload]` output frames out, idempotent by `runId`. A run is its own process group on a fresh pty or on pipes, stopped with SIGTERM then SIGKILL after `graceMs`, and a dropped connection stops nothing. `SupervisorClient` is the runner's half: it reconnects and is replayed from its last seq, and reports a generation mismatch, a refused token, a superseded connection and a restarted supervisor as distinct terminations. The codec (`encodeRunnerMessage`, `decodeSupervisorMessage`, `decodeOutputFrame`, `SUPERVISOR_GENERATION`, `SUPERVISOR_CLOSE`) is exported beside it.

  `RunnerBackend.reservedPorts?(apps)` lets a backend name the ports its workload binds beside an app set (`{ app, port, protocol, purpose }`); an app declaring one is refused `400 port_conflict` on `POST /v1/sessions` and `PUT …/apps`, naming what binds it.

  A runner now supervises telo 0.123.0 and later (`MIN_SUPERVISABLE_TELO`, forward-declared until that release is published): it is the release whose `telo run --watch` lets a one-shot application's generation end, so its run is reported `completed` with its exit code; an app pinned to an older release is refused `400 telo_version_unavailable` when the app set is created or replaced. `RUNNER_STATE_DIR` names a runner's whole state directory: `loadCoreConfig`'s `stateDir`, a host's own resolved state root, now wins over it rather than standing in for it, so the store cannot land apart from the host's session directories.

  `SupervisedApp` is the container backends' one adapter over `SupervisorClient`, exported beside it: it reports an app slot in `/v1` terms (`started` as `running`, `exited` / `failed` as `ready` with the run's ending), says on the app's output how many output frames were lost, reports nothing before `report()`, and names what the supervisor runs in by the `label` the backend passes; `isGenerationMismatch` recognises a supervisor of another protocol generation. A new `@telorun/runner-core/test-support` entry exports `FakeSupervisor`, a session supervisor that runs no program, for runners' tests; runner-core runs the protocol vectors against it.

  A session record write that fails is retried (100 ms, 500 ms, 2 s); one that still fails moves the session to `failed` with the store's error as its message — runs ended, workload removed, storage kept, resumable — and the request that caused it is answered `500 session_store_failed` (`buildServer`'s optional `storeRetryDelaysMs` sets the waits). A runner shutting down no longer removes the containers its sessions started through their engine, nor ends a session's engine: the session store (schema version 2, migrated in place with every row carried forward) keeps each session's containers and the SHA-256 of every engine token a live run may hold, so a session the restarted runner adopts keeps its containers and its runs' token, and one it does not adopt is suspended, which removes them. `SessionContainers.releaseAll` is replaced by `shutdown`, and `SessionRecord` gains `containerEngine`.

  A debug frame larger than 1 MiB is relayed to clients as a stand-in naming its event, timestamp and size instead of the frame itself, so an application whose invocations carry large payloads no longer exhausts the runner's memory.

## 0.20.0

### Minor Changes

- adf4eae: `telo run` at a terminal asks for the application inputs nothing supplies instead of failing. When the only reason a root Application cannot load is that `variables:` / `secrets:` / `ports:` entries or the required fields of its needs have no value, the CLI asks for each one on stderr (a secret or sensitive need field without echo), the kernel decodes and validates each answer exactly as it would the same text in the environment, re-asks one it refuses with its own sentence, and the run starts. Answers are the fifth and last source — after a value supplied by name, the command line, `env:` and `default:` — and are never written to the process environment, `ctx.env` or a started child's environment; a need field's answer goes only into that need. Once accepted, the CLI offers to save them (default no): secrets to the sensitive env file, everything else to the other, as `telo env template --write` places them. A watch session keeps its answers across reloads.

  It asks only when stdin and stderr are both terminals and `--no-input` (a new `telo run` option) is not given. Without that, the refusal is unchanged (`ERR_MANIFEST_VALIDATION_FAILED`, `ERR_NEED_UNMET`, `ERR_NEED_PARTIALLY_SUPPLIED`) and adds a hint naming the missing variables; `Kernel.RunFailed` carries them as `unresolved`. The kernel's `load()` takes the asking side as an `inputResolver` option. Every runner backend now starts applications with `--no-input`, and the oldest telo a runner supervises moves to the release carrying it.

### Patch Changes

- Updated dependencies [adf4eae]
  - @telorun/debug-wire@0.4.5

## 0.19.1

### Patch Changes

- cc1a84e: A run started from Studio now ships every file a manifest names with a tag — a `!module-path` file or directory, an `!include-text` / `!include-bytes` file — in the entry module and every local module it imports, as `telo publish` does; before, only `files:` patterns and `include:` partials reached the session, so such an app failed to boot with `MODULE_PATH_NOT_FOUND` / `INCLUDE_FILE_NOT_FOUND`. A file whose bytes are not UTF-8 now travels as base64 (`encoding: base64` on a bundle file and on a watch session's writes) instead of being decoded as text and corrupted; the session route declares the field, and a one-shot run on the docker and k8s runners writes it as its decoded bytes.

## 0.19.0

### Minor Changes

- ae999ff: Runners route an application's public addresses. `PortMapping` gains `publicHosts`, read from the `publicUrls` each `Kernel.PortsResolved` port entry now carries. A routed k8s session sets `TELO_HOST_PUBLIC_URL_TEMPLATE=https://{port}-<session>.<base domain>` on every application container, and on a watch session also `TELO_HOST_PUBLIC_URL_SECONDARY_TEMPLATE=https://{label}--{port}-<session>.<base domain>`; it routes every announced host ending in `-<session>.<base domain>` beside the port's own — in the port's HTTPRoute `hostnames` or as an Ingress rule — and republishes a watch session's routes when a port's hosts change. A one-shot run answers each port's primary address only. The runner-core README states the host contract (report mode and template mode) any host serving an application's addresses meets, and the debug-wire README documents `publicUrls`.

### Patch Changes

- Updated dependencies [ae999ff]
  - @telorun/debug-wire@0.4.4

## 0.18.0

### Minor Changes

- f72827b: Runners serve each session a container engine of its own, so a test that starts the database it needs runs in a session exactly as it runs locally. With `RUNNER_SESSION_CONTAINERS=true` (default off; chart `session.containers.enabled`) every session gets `TELO_HOST_CONTAINER_ENGINE_URL` (`<RUNNER_INTERNAL_URL>/v1/sessions/<id>/engine`) and `TELO_HOST_CONTAINER_ENGINE_TOKEN`, a token minted for that session; `RUNNER_INTERNAL_URL` is required when the setting is on, and a runner whose backend cannot run containers refuses to boot with it. The engine answers the Docker Engine API 1.41 requests `Docker.Engine` sends and refuses every other one: a missing token is 401 and another session's 403; a create may carry only `Image`, `Cmd`, `Entrypoint`, `Env`, `User`, `ExposedPorts`, `Labels` and `HostConfig.PortBindings` as one `127.0.0.1` binding with an empty `HostPort` per exposed port, anything else being a 400 naming the field path; every container is labelled `run.telo.session=<id>`; a session holds at most `RUNNER_SESSION_CONTAINERS_MAX` (default 4) containers, a create beyond it being 429; inspect, logs, delete and list see only the session's own containers. Nothing is published on a host: inspect answers each requested binding with the address the session reaches the container at. A session's containers are removed when it stops, suspends, reaches its deadline, is deleted or changes its app set, and when the runner shuts down. The docker runner runs them as siblings on `RUNNER_CHILD_NETWORK` and removes every container labelled with a session at boot; the k8s runner runs them as pods under the session namespace's `restricted` Pod Security standard (a `User` that is not a numeric non-root `uid[:gid]` is a 400), with resources from `session.containers.resources` (`RUNNER_SESSION_CONTAINERS_RESOURCES`), owned by the session's pod and reachable only from that session through two per-session NetworkPolicies, deleted when the session ends; the chart's Role gains `networkpolicies` when the setting is on. A pod the Pod Security standard refuses is now reported as that refusal rather than as an unexplained 403. A k8s run session's body-fetch init container now declares the session's resources, so the chart's default resource quota no longer refuses every run session pod.

## 0.17.0

### Minor Changes

- 3fe9d3d: **The telo version a module is edited against is the version it runs on.** A session request may name, per application, the telo release it runs on (`telo` on each entry of `apps`, or on the request for a single-app session), and a runner advertising `features.teloVersions` runs exactly that version — never a substitute. What can be known without fetching anything is refused before a session exists: `400 telo_version_unavailable` carries `{ app, version, reason }`; a version sent to a runner that does not advertise the feature is `400 telo_version_unsupported`; text that is not a release version, or a session where only some apps name one, is `400 invalid_telo_version`. Fetching the version — an image pull, a release download — happens inside the session's start, with progress on its stream, and a fetch that fails is that session's failed start carrying the reason.

  - **docker-runner and k8s-runner** run that application's container on `<RUNNER_TELO_IMAGE_REPOSITORY>:<version>-<RUNNER_TELO_IMAGE_VARIANT>` (default `telorun/node:<version>-slim`; chart `session.teloImages`). Which versions may run is the image source's own rule on both; the k8s base-image catalog is the menu `config.image` is picked from and gates nothing else. An unreleased build identity (`X+unreleased`) has no published image: it runs on `RUNNER_TELO_UNRELEASED_IMAGE` where the operator set one and is refused, naming that variable, otherwise. The runner's own `workspace` container never follows an application's version — it stays on the operator's kernel image (`RUNNER_IMAGE`, new on docker-runner). `config.image` and `config.pullPolicy` are **deprecated**: a client naming no version still sends them and gets the old behaviour, the advertised schema marks both `deprecated: true` and requires neither, and a request naming a version beside either is `400 invalid_config`. How a version's image is pulled is the operator's — `RUNNER_PULL_POLICY` (`missing` | `always` | `never`, default `missing`; chart `session.teloImages.pullPolicy`), which also governs the runner's own workspace container. A failed start's status now carries the daemon's own message beside the stage.
  - **`telo runner`** runs its own version as itself and any other as that release's standalone binary for the platform — downloaded while the session starts, verified against the release's `checksums.txt`, cached per version. A cached binary is rehashed against the digest recorded when it was written, which detects a damaged file (the digest sits beside it, so this is not tamper protection). Another build's unreleased identity is refused up front; a failed download names its cause: no release or no binary for the platform, the HTTP status, a missing or non-matching checksum, no writable cache directory.
  - **The runtime says which version it is.** `Kernel.Starting` carries `{ telo }` (`X`, or `X+unreleased` for a build made while `X` is pending; the kernel's own generated `TELO_RUNTIME_VERSION`), and the runner passes it on as `telo` on that generation's `run` `started` event. The runner compares nothing.
  - **Studio** sends the version the language session reports for the module being run (`LanguageRouter.statusOf(uri)`, new in `@telorun/language-host`), shows a runner's refusal in the run dock with the runner's own reason, shows each application's reported version beside its generation, and warns — without stopping the run — when the runtime reports a different version than was asked for, or when the module has moved to another version since the run started. A module with no engine cannot be run until its version is resolved. The runner settings form leaves out every property its schema marks `deprecated`.

  `RunnerBackend` gains the optional `supplyTelo(version, config)`, `BackendAppSpec` carries `telo`, and `ServerDeps.validateConfig` is now a `ConfigGate`, told whether the request names a version.

  **The telo version picker no longer says whether a version's engine is cached** (`describeVersionMark` in `@telorun/language-host`, so in Studio and the VS Code extension alike): it changes nothing a reader would choose by, and "cached" is not a word every reader of that menu knows.

  **An engine built before its release is shown as `X (local)`**, where it read `X (unreleased build)` — in the status label, the version picker and every sentence built from them (`describeEngineVersion`).

  `@telorun/language-host` gains `describeAcceptance(mark)` and an `acceptance: false` option on `describeVersionMark`, for a host that marks acceptance with an icon rather than in the row's text, as Studio's menu now does.

  **Also in this change, and not version alignment:**

  - **A run's files sit in the session where the editor holds them, relative to the workspace root** (Studio's run bundle). An application at `<root>/apps/todo/telo.yaml` is now `apps/todo/telo.yaml` in the session workspace — `entryRelativePath` included — where a single-app run used to be rooted at the application's own directory. The agent's sync writes the editor's whole tree into the same volume relative to that root, and the two layouts disagreeing deleted a running app's files on the first agent turn. A relative path an app takes from an env value now resolves against the workspace root rather than the app's directory; `!module-path` is unaffected.
  - **Deleting an application in Studio stops its running session and drops its runs**, and a save ends the session of an application that has vanished some other way, instead of failing every save with `Entry module not found`.
  - **docker-runner's watch session passes telo's options before the manifest path.** They came after it, where every token is the application's, so an application declaring no arguments refused `--watch`, `--inspect` and `--no-open` at load.
  - **Replacing a docker watch session's app set pulls the new images before removing the running containers**, so a pull that fails leaves the session as it was.
  - **Studio's agent panel opens as a draft when no agent is reachable**, creating the conversation on the agent a send then launches — the first send no longer fails with `ERR_CONVERSATION_NOT_FOUND` — and draws no summary card for a turn that changed no file, ran nothing and was not reverted.
  - **Studio's telo version menu** lists the ten newest minor releases with each one's other versions nested, puts a row's description under its title, marks acceptance with an icon, and its label reads `Telo X` with `(auto)` when Auto chose the version.
  - The capability document gains `config.supersededByTelo` — the config properties a request leaves out once it names a version — and a release older than `MIN_SUPERVISABLE_TELO` (0.95.0, the oldest verified by execution) is refused before a session exists.

### Patch Changes

- Updated dependencies [3fe9d3d]
  - @telorun/debug-wire@0.4.3

## 0.16.0

### Minor Changes

- 4641afc: Added: per-session workload tokens. A `RUNNER_APPS` catalog entry may declare `tokenEnv`, an environment variable name. For every session started from that entry — an app session (`POST /v1/apps/:name/sessions`) or a watch session's co-resident `agent` — the runner mints a random 32-character token, injects it into that workload's env under `tokenEnv` through the operator-env channel (so an agent's token reaches the agent container and no application container), and reports it as the new `RunnerEndpoint.token` on every endpoint of that workload: `status.agent` for an agent, every `status.endpoints[]` entry for an app session. A suspended session resumes with the same token; a runner restart starts new sessions and so new tokens. A `tokenEnv` the entry's own `env` also sets, or one that is not an environment variable name, is a `RunnerConfigError` at catalog load, and a client-supplied env var of that name is dropped. The k8s runner's chart documents the field in `apps.catalog`.

## 0.15.1

### Patch Changes

- Updated dependencies [5c3ec2f]
  - @telorun/debug-wire@0.4.2

## 0.15.0

### Minor Changes

- d6ccba0: Add `telo runner`: the `/v1` runner API served over local processes, so an editor — or any client — can run applications on this machine without Docker.

  Each application in a session is a `telo run --watch --inspect` of the running executable, which is what makes the supervisor and the supervised one version by construction. Three things differ from the container backends and each is advertised rather than hidden: there is no PTY (`features.io` is `["streams"]`, and an explicit `io: "tty"` is refused rather than silently downgraded), there is no isolation (the workload inherits this process's environment and privileges), and ports are bound directly on the host instead of published.

  **It is a code-execution API with no authentication, so it is closed by default in two directions.** It binds `127.0.0.1` and refuses a non-loopback bind without `--allow-remote`. And it allows **no browser origin** unless one is named with `--allow-origin` (or `RUNNER_CORS_ORIGINS`): every page a user visits can reach `127.0.0.1` from their browser, and a runner answering `Access-Control-Allow-Origin: *` would let one of them start a session. Native clients, which send no `Origin`, are unaffected. Session workspaces hold the user's source, so they are created `0700` under a per-process directory that the next runner reclaims if this one is killed.

  The process backend lives in the CLI, beside the substrate it owns, exactly as the docker backend lives in the image that fronts a docker socket. What that required of `@telorun/runner-core` is the contract change below.

  **Breaking, for a client that skipped the editor: `SessionConfig` and `ProbeConfig` no longer declare `image` and `pullPolicy`.** They were container vocabulary in the backend-neutral contract, invisible only while every backend ran containers. The session config is now an opaque bag the runner describes through `config.schema` on `/v1/capabilities` and enforces through `validateConfig` — the mechanisms that already existed and already were the authority the editor renders from. `POST /v1/sessions` no longer requires `config` at all. The two halves of a container backend's answer — the schema it advertises and the parser it reads back — moved to `@telorun/runner-core/container`, so the neutral entry point carries no image vocabulary.

  Nothing changes for a client of docker-runner or k8s-runner: both still require an image and reject a config they cannot use with `400 invalid_config` naming the field (a probe reports it as `needs-setup` instead of rejecting the request, which is what a probe is for). The k8s gate is now unconditional — it used to exist only when a base-image catalog was configured, so a catalog-less deployment accepted a non-string image and an unknown pull policy, and started a pod on its default image without telling anyone.

  Two smaller changes in core: a narrowed origin list is now **enforced by the runner** (`403 origin_not_allowed`) rather than left to the browser's CORS rule, since a client that ignores response headers is not bound by CORS at all; and `buildServer` takes an optional `logStream`, because a runner hosted inside a CLI cannot write its request log to stdout, where that stream is the machine surface.

## 0.14.1

### Patch Changes

- 40a5d50: Adds per-package `CLAUDE.md` guides. No published file changes.

## 0.14.0

### Minor Changes

- 5e89ea5: `telo-workspace.yaml` gains per-subtree release settings and an `env:` block, and every field now lives in a block scoped to what it governs.

  **`modules:` moves under `release:`.** This is a breaking edit to every existing marker: indent the list one level. Top-level `modules:` is a recognized-and-moved key whose message names the move rather than a generic unknown-field rejection, and no second spelling is kept. It is a release inventory, not an inventory of manifests, and leaving it at the top level made it read as a fact about the tree — which is why a runner had to seed `modules: ["*"]` into every session workspace to satisfy a reader that never runs there. A marker whose whole content is comments is now valid, so it seeds one.

  `release:` carries `registry:` (the publish base), `ignore:` (module-relative gitignore-style paths whose changes ask for no changelog fragment — the built-in default is now `**/`-prefixed, so a nested `nodejs/tests/` suite stops being reported as a semantic change) and `modules:`. An entry is a bare pattern or `{path, registry?, ignore?}` overriding the block's keys key-wise, evaluated last-match-wins.

  `env:` carries `roots:` (how far up `telo run` walks collecting env files) and `files:` (which filenames, later winning within one directory). Both default to today's behaviour exactly.

  Also:

  - **Destinations are checked before any payload is built.** `DESTINATION_COLLISION` when two modules resolve to one ref; `IMPORT_DESTINATION_CONFLICT` when a relative import does not agree about where its target publishes.
  - **The registry cascade is entry → block → `--registry` → `TELO_OCI_REGISTRY` → the ledger.** The ledger is last, where it used to win; a disagreement is now a per-module `LEDGER_REGISTRY_MISMATCH` inside a plan that is still produced, rather than an abort.
  - **The ledger records a base per entry**, unconditionally. A top-level `registry:` is read as every entry's and never written again.
  - **`telo release order` emits `{key, destination}`**, so a publisher no longer derives a destination of its own.
  - **`telo run` reads the marker's `env:` block** and nothing else in it: a problem elsewhere is printed and the run proceeds; one inside `env:` fails the run rather than widening the walk.
  - **The marker gets diagnostics and completion**, in the editor and in `telo release` alike, including three checks that need to see the repo — an entry matching nothing, an entry a later one shadows, and a marker nested under another.
  - **`@telorun/glob` gains `lastMatchIndex`**, which reports _which_ pattern decided a path rather than reducing the walk to a boolean. That is what makes a module's settings attributable to the entry that claimed it, and what the shadowed-entry check reads.
  - **`@telorun/runner-core` seeds a marker with no blocks at all.** It used to write `modules: ["*"]` — release scope a session never reads — purely because an empty list was a parse error, so every session workspace carried a release claim the runner did not mean.

## 0.13.0

### Minor Changes

- e16b5ba: Support Gateway API alongside Ingress, and verify that a published route was actually programmed.

  The k8s runner only ever created `networking.k8s.io/v1` Ingress objects. On a cluster that routes with Gateway API those are reconciled by nobody: the session pod is healthy, every declared port is reachable from the runner, and every public URL 404s — with no error, no event and nothing in the session's status to say so.

  `sessionRouting.mode` (`auto` | `ingress` | `gateway` | `none`, `SESSION_ROUTING_MODE`) now selects the layer, and `auto` resolves on what is **configured** before what is **installed**: a named Gateway wins, then an IngressClass, and only then the cluster's own APIs. That order is deliberate — Gateway API CRDs are frequently present without being the intended path, so their presence is not evidence of intent. Where two usable layers exist and nothing was configured, the runner refuses to start rather than guessing, because a wrong guess is silent.

  Gateway mode publishes **one HTTPRoute per port**. Gateway API scopes `hostnames` to the whole route while a rule matches on path and never on host, so a single route carrying every session hostname would send them all to whichever rule matched `/` first.

  Route health is a new axis on the `/v1` stream (`type: "route"`, `pending` / `programmed` / `unprogrammed`), separate from reachability on purpose: reachability dials the workload's own address and proves only that the app is listening. Gateway API answers precisely, from the `Accepted` / `ResolvedRefs` conditions its controller writes — so a route refused because a listener does not admit the session namespace now says `NotAllowedByListeners` instead of timing out with no cause. Ingress has no rejection signal, so there an unclaimed route is caught by the timeout.

  Route health is reported, never fatal, and a route the runner could not READ is distinguished from one no controller claimed — a permission error reported as "no controller claimed the Gateway route" sends an operator to inspect the wrong thing.

  **Breaking (chart + env):** `sessionIngress.*` becomes `sessionRouting.*`, with `className` and `tls` moving under `sessionRouting.ingress` and `controllerNamespace` becoming `sessionRouting.dataPlaneNamespace` — it must name the routing data plane, which is not an ingress controller under Gateway API. `SESSION_INGRESS_BASE_DOMAIN` becomes `SESSION_ROUTING_BASE_DOMAIN`. The chart **refuses** a values file still carrying `sessionIngress.*`: Helm ignores unknown keys, so an un-migrated upgrade would otherwise boot a runner that logs `session routing disabled (logs-only)` and drops every session URL.

  `SESSION_INGRESS_TLS_SECRET` is refused whenever routing **resolves** to Gateway API — not only under an explicit `mode: gateway` — because under `auto` (the default) a named Gateway decides the layer, and the certificate would be silently ignored.

  A **default-marked** IngressClass (`ingressclass.kubernetes.io/is-default-class`) counts as configured intent under `auto`, ranked with a named Gateway and a configured class. Without it, a cluster shipping the Gateway API CRDs beside a default ingress controller — a common shape — would refuse to boot after this upgrade despite having worked before.

## 0.12.0

### Minor Changes

- 4054830: k8s-runner no longer builds a per-app image. A run session runs the plain kernel
  image, takes its body over the existing bundle initContainer, and resolves its
  own module closure into a `/telo-cache` emptyDir at boot — the shape a watch
  session already had. The on-cluster Kaniko path, the `telo-builds` namespace and
  everything that fed them are gone.

  **Breaking, and it needs a `helm upgrade` to clear.** `RUNNER_IMAGE_REPOSITORY`
  is no longer read and is no longer required (the runner used to refuse to start
  without it), along with `RUNNER_BUILD_NAMESPACE`, `RUNNER_BUILDER_IMAGE`,
  `RUNNER_BUILD_TIMEOUT_SECONDS`, `RUNNER_REGISTRY_INSECURE`,
  `RUNNER_REGISTRY_API_URL` and `RUNNER_REGISTRY_PUSH_SECRET`.
  `RUNNER_IMAGE_PULL_SECRET` stays — it is now the kubelet's credential for the
  kernel image and any operator catalog image in a private registry, and the chart
  takes it from `session.imagePullSecret`. The chart drops its whole `build:` and
  `registry:` blocks (including the optional in-cluster `registry:2`), the
  `telo-builds` namespace and its Role/RoleBinding, and the build-egress
  NetworkPolicy; an upgrade removes those objects, and a `telo-builds` deleted by
  hand no longer breaks anything. `pullPolicy` now means the Pod's own
  `imagePullPolicy` rather than base-image-freshness for a rebuild.

  `RunPhase` keeps `build`, though nothing in this repo emits it any more: it is
  the vocabulary a _backend_ reports in, and a client is still talking to whatever
  runner is on the other end of the stream. `extractDependencyKey` /
  `DependencyKey` and `resolveTagDigest` are removed from `@telorun/runner-core` —
  the build was their only consumer.

  **The cost is start latency**: a run session's cache dies with its pod, so it
  re-downloads its closure on every start, where the build used to put it on disk
  ahead of boot. A watch session pays it once per pod and is the shape to reach for
  when that matters.

  **Run-session ceilings move with the work**: 50m / 100Mi / 512Mi described a pod
  that only RAN a prebuilt image, with the closure in image layers, which are not
  charged to ephemeral-storage. The pod now downloads, unpacks and resolves the
  closure into an emptyDir, which is — so those numbers meant an OOMKill on memory
  and an eviction on storage for an ordinary session. `RUNNER_MAX_CPU` /
  `RUNNER_MAX_MEMORY` / `RUNNER_MAX_EPHEMERAL_STORAGE` now default to 500m / 512Mi
  / 1Gi, the tier the watch path already ran this same workload under. **The
  chart's `resourceQuota` moves with them**: its old 4 CPU / 8Gi was exactly 32
  pods at the old ceilings, so leaving it would have capped concurrency at four —
  as a 403 the client sees — while `runner.maxSessions` still said 32. It is now
  32 x the per-pod ceiling, and the arithmetic is written down beside it.

## 0.11.0

### Minor Changes

- 8dc6e35: Remove the Telo HTTP registry. Modules resolve over `oci://` and direct `https://` URLs only; the bare `<namespace>/<name>@<version>` ref form and the `registry.telo.run` origin are gone.

  **Breaking.** A manifest whose `imports:` names a bare ref no longer resolves — rewrite it to the module's `oci://` ref. `--registry-url` (run / check / install / upgrade / migrate / module), `--registry` (publish), `TELO_REGISTRY_URL` and `TELO_REGISTRY_TOKEN` are removed, as is `Kernel`'s `registryUrl` option; `defaultTransports` / `defaultTransportRegistry` / `defaultSources` take no argument. `RegistryTransport` becomes `HttpTransport` — it keeps direct `https://` module URLs and the `.telo/manifests/url/…` cache subtree, and enumerates no versions. `RegistrySource`, `parseModuleRef` and `isRegistryRef` are removed from `@telorun/analyzer`, and `withRefVersion` now accepts only `oci://` refs. The `registry/<host>/…` manifest-cache subtree is no longer written or read. `SessionConfig.registryUrl` leaves the runner `/v1` contract, `sessionConfigSchema` loses its `registryUrl` option, and the k8s chart drops `build.teloRegistryUrl` (which also changes every per-app image tag, since the registry URL was a digest input).

## 0.10.0

### Minor Changes

- f94d89b: A session's co-resident `agent` is now **reachable**, so an editor can talk to
  one instead of launching an agent session of its own.

  The pod half already worked: the agent container mounted the shared volume, took
  the operator env and nothing else, and wrote the tree the app containers watch.
  But no backend published its port and no route reached it, so an agent could be
  asked for and could edit files while nothing outside the pod could ask it to.

  **The port is the operator's to declare.** A `RUNNER_APPS` entry gains `port` —
  the tcp port its image listens on — with deliberately **no default**: the catalog
  is operator configuration and the runner has no built-in knowledge of any
  specific app, so defaulting to 8080 would be exactly that knowledge. Requesting
  an agent whose entry declares none is `400 agent_port_undeclared`, naming the
  setting to add, rather than a container started where nothing can reach it. The
  port is unique across the whole session like an app's (`400 port_conflict`),
  because session hosts carry no container name.

  **`RunStatus.running` gains an `agent` endpoint**, beside `endpoints` rather than
  inside it: `endpoints` are the ports the user's applications declared, and an
  operator-launched container is not one of them. An ENDPOINT rather than a URL
  string, because a runner publishing to the host knows the port and not the
  hostname the client reached it by — the same reason an app's endpoint has an
  empty `host` for the client to fill.

  On kubernetes nothing is arranged beyond declaring it: the pod's containers share
  one network namespace, so the port joins the session's own Service and Ingress
  and answers at `<agentPort>-<sessionId>.<base-domain>`. A reload that declares
  that port for an app is rejected with the agent named as the reason.

  ***

  **A docker watch session's workspace is now `/workspace`**, the path kubernetes
  already uses, instead of `/srv/<sessionId>/workspace`.

  The application containers and the agent mount only that session's own
  `workspace` subdirectory of the shared volume. Three things follow, and the
  third is why the change had to happen:

  - A manifest is `/workspace/telo.yaml` on both backends, and no session id
    reaches any path a workload sees.
  - One session's containers can no longer read another session's files on disk.
    The workspace API is still name-addressable with no auth, so the runner is
    still not the multi-tenant one — but the disk half of that exposure is gone
    for watch sessions.
  - Nothing is mounted over a directory an operator's catalog image may already be
    using. Mounting the volume whole at `/srv` covered up the authoring agent's own
    installation, which is why a **co-resident agent could never start on docker**.

  The runner's own `workspace` container keeps the whole-volume bind, because its
  manifest and its module cache sit beside the workspace it serves — and that same
  siblinghood is what keeps both out of the user's file tree now that the mount is
  scoped.

  **This needs Docker Engine API 1.45 (Docker 26) or newer.** An older daemon
  ignores the subpath and mounts the volume whole at the target — every session's
  files in every container, at a path that looks correct — so the runner probes the
  daemon at boot and advertises `features.watch: false` when it is too old rather
  than degrading into that silently. Run sessions are unaffected and keep their
  whole-volume `/srv` bind.

## 0.9.0

### Minor Changes

- d5b8228: Watch sessions: a session can now be a workspace that runs continuously instead
  of one run. One pod holds a shared `/workspace` volume, a `workspace` container
  serving the editor's file routes, one container per application under `telo run
--watch`, and optionally a co-resident agent from the operator's app catalog — so
  an edit costs a kernel reload rather than a pod. Off unless
  `RUNNER_WATCH_SESSIONS` is set; run sessions are unchanged.

  Session status and run outcome become two nouns on one stream. `status` is the
  session's (`starting`/`running`/`suspended`/`stopped`/`failed`), while a new `run`
  event carries one application's generation — so a one-shot Runnable finishing
  leaves the session alive and the next edit starts the next generation. `run`
  events are projected from the kernel debug stream rather than parsed out of a
  terminal, and the CLI now emits `Kernel.RunFailed` for the one case that stream
  did not carry: a manifest that fails to load at all.

  Breaking, and the ripple is the reason the version moves rather than the size of
  it: `RunnerFeatures.io` becomes a list of attach modes; `progress`, `debug`,
  `reachability` and the byte channel are qualified by application (`/io` takes
  `?app=`, and every binary frame gains a stream tag); and the `stdout` / `stderr`
  `RunEvent` variants are deleted — nothing ever emitted them, so they were a
  contract in shape only. Workload output travels the byte channel, as it always
  did in practice.

  `@telorun/debug-wire` gains no code — its README now writes down the four kernel
  events a HOST derives behaviour from (`Kernel.Starting`, `Kernel.Stopped`,
  `Kernel.RunFailed`, `Kernel.PortsResolved`) and the requirement that a stream
  with a replay buffer carry a monotonic `id:` and honour `Last-Event-ID`. The
  dotted event vocabulary is otherwise open; these four are the exception because a
  kernel that omits them leaves a runner with no run outcomes and no way to
  re-route a port, so a second runtime needs them written down.

  The CLI also honours `CLICOLOR_FORCE` for Node's colour libraries, bridging it
  onto `FORCE_COLOR` when that is not already set — one variable now reaches a
  Rust, Go or Node workload alike, and `FORCE_COLOR=0` beside `CLICOLOR_FORCE=1`
  keeps its meaning.

### Patch Changes

- Updated dependencies [d5b8228]
  - @telorun/debug-wire@0.4.1

## 0.8.2

### Patch Changes

- c7fdbd9: Move to fastify 5.12, where per-request logging is switched off through the `logController` option instead of the deprecated top-level `disableRequestLogging` (FSTDEP023).

## 0.8.1

### Patch Changes

- Updated dependencies [c1fef72]
  - @telorun/debug-wire@0.4.0

## 0.8.0

### Minor Changes

- 73ed5ba: Predefined app sessions get their own creation door: `POST /v1/apps/:name/sessions` (`{ env?, ports?, inspect? }`; `404 unknown_app`; same terms gate) replaces the `app` field on `POST /v1/sessions`, whose body schema is strict again (`bundle` + `config` required). Created sessions live in the shared `/v1/sessions` collection (status / DELETE / events / io unchanged)

## 0.7.0

### Minor Changes

- 721a241: Operator-predefined app catalog: runners advertise launchable applications on `/v1/capabilities` (`apps`) and `POST /v1/sessions` accepts `app: <name>` instead of a bundle — the runner resolves the image and injects the app's operator env server-side, all from the `RUNNER_APPS` JSON config (no app is built in; runners know nothing about any specific application). Replaces the `TELO_SELF_CONTAINED` sentinel; k8s-runner runs app sessions as direct pods (no image build) under separate `RUNNER_APP_MAX_*` ceilings

## 0.6.0

### Minor Changes

- 897c0b9: Surface session port reachability on the endpoint badge instead of the log stream.

  After a session goes running, the runner (`watchReachability` in
  `@telorun/runner-core`, used by the k8s and docker backends) probes each declared
  tcp port and emits a structured `reachability` `RunEvent` per port — `checking`,
  then `reachable`, or `unreachable` after a 30s timeout (flipping back to
  `reachable` if it recovers). The editor renders this on each endpoint link in the
  debug panel: a spinner while checking, a green icon when reachable, a red icon
  when unreachable — turning the loopback-bind / wrong-port failure (previously an
  opaque downstream 502, or a late log line) into live status on the URL itself.

  The badge reflects reachability from the runner to the workload (pod network for
  k8s, published port / container for docker) — a proxy for the common loopback-bind
  failure, not end-to-end health of the public link, and a startup signal rather
  than continuous monitoring (a port that comes up then dies keeps its green icon).

## 0.5.2

### Patch Changes

- Updated dependencies [a125804]
  - @telorun/debug-wire@0.3.0

## 0.5.1

### Patch Changes

- Updated dependencies [a8c99ab]
  - @telorun/debug-wire@0.2.0

## 0.5.0

### Minor Changes

- bc2eeff: Session ids are now short 12-character base32 strings (e.g. `k7m3qx9r2abc`) instead of 36-character UUIDs. The shorter id keeps `<id>.<domain>` session hostnames and `telo-run-<id>` container/pod names compact while staying DNS- and Kubernetes-name-safe. Generated centrally via `generateSessionId`; ids remain opaque to clients.

## 0.4.0

### Minor Changes

- 2558e41: k8s-runner: add a base-image picker resolved from a filtered Docker Hub tag catalog and validated server-side, and make `pullPolicy` a live base-image freshness control — `always` digest-pins the build so a moved moving-tag (e.g. `latest-slim`) rebuilds. Adds a generic `BaseImageCatalog` + `resolveTagDigest` and a `validateConfig` server hook to runner-core.

## 0.3.0

### Minor Changes

- 8133912: Retain exited sessions long enough for the editor to re-attach and replay a run's console + inspection history after a page reload. The exit-eviction TTL default goes from 5 minutes to 4 hours, the max retained sessions default from 8 to 32, and at capacity the registry now evicts the oldest _terminal_ session before rejecting a new run (live sessions are never evicted), so a long TTL never blocks a new run.
- 8133912: Add operator-defined, server-enforced usage terms. A runner advertises `terms` on `/v1/capabilities` (sourced from `RUNNER_TERMS_FILE` or inline `RUNNER_TERMS_BODY`, with the version defaulting to a content hash) and rejects `POST /v1/sessions` with `428 terms_required` unless the client sends the `x-telo-accepted-terms` header matching the current version. runner-core gains `loadTermsFromEnv`, the `RunnerTerms` type, the `ACCEPTED_TERMS_HEADER` constant, and the `terms` capability field. docker-runner reads terms from the environment (off by default); k8s-runner wires them through the Helm chart via a terms ConfigMap.

## 0.2.1

### Patch Changes

- Updated dependencies [d59e847]
  - @telorun/debug-wire@0.1.0

## 0.2.0

### Minor Changes

- e6e8d88: Unify the docker and kubernetes runners behind a `/v1/capabilities` discovery
  endpoint. Runners advertise their own editable config schema; the editor
  collapses the docker-api and k8s adapters into a single capability-driven
  http-runner adapter with managed add/edit/remove/switch runners, and preflights
  required variables/secrets before a run.

## 0.1.0

### Minor Changes

- 3dc20d0: Add a Kubernetes runner. Extract backend-neutral `@telorun/runner-core` from docker-runner (shared `/v1` contract, routes, registry, SSE, ring buffers) behind a `RunnerBackend` seam; docker-runner becomes a thin backend over it with no behaviour change. Add `@telorun/k8s-runner`, a `KubernetesBackend` that runs Telo apps as sandboxed Pods (attach-based PTY, hard-ceiling limit clamping, tokenized bundle delivery, per-session ingress, orphan reaping) plus a Helm chart (RBAC, quota, NetworkPolicy) and a CI image job. Add a k8s editor `RunAdapter` via a shared `createHttpRunnerAdapter` factory. Rename the docker image `telorun/telo-runner` → `telorun/docker-runner`.

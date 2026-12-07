# Changelog

## 0.33.0 - 2026-12-07
### Added
* Exposure switches on the port's application protocol and exposure: http gets an Ingress and URL, https the same with an HTTPS backend (not verifying the pod's certificate), grpc through the gRPC backend annotation, one Ingress per backend; Gateway API mode routes http only. Every other protocol and every local port gets neither, and a local port gets no Service port. Existing mappings without transport or exposure keep their URL.

## 0.32.0 - 2026-12-05
### Added
* An app asking to open one of its routed addresses, main or secondary, is reported as its own page (`openUrl` with `reach: "public"`); a request made right after a port is declared waits until that port is routed, at most 10 seconds.
### Fixed
* A failed change of an app's ports or their public addresses is published again when the app announces it again. A failed change of the addresses alone no longer reports the port `rejected`, which left it `unrouted` for good; the addresses left unrouted are named by `route` events instead. A session's port changes are applied one at a time, so overlapping ones end with the newest set routed and its addresses recognised as the app's own.
* A request to the Kubernetes API that has no answer within 30 seconds fails, saying the API did not answer, instead of holding what waits on it for good.
### Security
* The image no longer ships npm, npx, corepack or yarn. The service runs `node` alone, and the package managers it never ran carried the node-tar advisories in npm's bundled tar, which no npm release fixes yet.

## 0.31.0 - 2026-11-29
### Added
* The image build carries the CEL function catalog's data, which the built-in vocabulary is now rendered from.
### Fixed
* A workspace request that meets the session's pod being replaced is answered with the retryable 409 session_busy instead of a 500.
### Security
* The image installs the Debian security updates published since its base image was built, among them the linux-pam fix for CVE-2025-6020.

## 0.30.0 - 2026-11-27
### Fixed
* The chart installs and upgrades under Flux again with shares.enabled: the relay pod template no longer repeats the app.kubernetes.io/name label, which Flux's post-render refused as a duplicate mapping key, failing the whole upgrade.
### Security
* An application's kernel debug stream, whose event payloads can include secrets, is no longer reachable from the session's network: telo run --inspect binds 127.0.0.1 inside the workload, and the runner reads the stream through the session supervisor's authenticated port forward, so a run no longer opens with the '[inspect] binding 0.0.0.0' warning while its debug events still arrive. A session's containers left by an earlier runner build speak the previous supervisor generation and are recreated when the runner adopts the session.

## 0.29.0 - 2026-11-24
### Security
* The image carries npm 11's latest release, whose bundled undici and brace-expansion are fixed.

## 0.28.0 - 2026-11-22
### Added
* Every Run of a session's application receives its own TELO_HOST_STATE_DIR (apps/<app name> of the session's claim, mounted once into the apps container at /var/lib/telo-apps, so the pod does not depend on the app set) and its own TELO_HOST_SECRET_SEED, derived from the runner's root seed, the session id and the application's name, over any value the client sent. The root seed is RUNNER_SECRET_SEED when set, else a secret-seed file the runner keeps in its state claim beside the session store. The chart takes it from a Secret reference, secretSeed.existingSecret with key secretSeed.existingSecretKey (default seed); with the PostgreSQL store and no Secret no seed is delivered and the runner logs a startup warning.
* Shares: with `shares.enabled` the chart renders a relay Deployment (one replica, `Recreate`) and Service and one wildcard route `*.<sessionRouting.baseDomain>` to it for the ingress or gateway layer, and the backend routes shares (`RUNNER_ROLE=relay` starts the relay). Shares are refused with a SQLite store, without identity, under routing mode `auto` or `none`, and without a base domain.
### Security
* Updated fastify to 5.12.5 or later, fixing the authentication bypass (GHSA-p68q-wchp-6fh7) and request validation bypass (GHSA-hwr6-493r-vm6h) advisories.
* Updated form-data to a release that fixes CRLF injection (GHSA-hmw2-7cc7-3qxx) and ip-address to a release carrying the address-classification fixes (GHSA-mwp4-54f8-5fhr).

## 0.26.0 - 2026-11-15
### Fixed
* The image is built from only the files it uses: a `Dockerfile.dockerignore` beside the Dockerfile admits the workspace packages it installs and the inputs of the root `prepare`, and the install is filtered to this image's packages.

## 0.25.3

### Patch Changes

- Updated dependencies [2189641]
  - @telorun/runner-core@0.25.0

## 0.25.2

### Patch Changes

- @telorun/runner-core@0.24.2

## 0.25.2-rc.0

### Patch Changes

- @telorun/runner-core@0.24.2-rc.0

## 0.25.1

### Patch Changes

- e457b1a: A published package's README and markdown links to files in the repository are rewritten to the git tag of the release run that publishes it (`v<version>`, or `packages-<x.y>-<n>`) when it is packed, instead of pointing at whichever ref a reader's browser happens to resolve them against. Source files are left as written.
- Updated dependencies [e457b1a]
  - @telorun/runner-core@0.24.1

## 0.25.1-rc.0

### Patch Changes

- e457b1a: A published package's README and markdown links to files in the repository are rewritten to the git tag of the release run that publishes it (`v<version>`, or `packages-<x.y>-<n>`) when it is packed, instead of pointing at whichever ref a reader's browser happens to resolve them against. Source files are left as written.
- Updated dependencies [e457b1a]
  - @telorun/runner-core@0.24.1-rc.0

## 0.25.0

### Minor Changes

- 9c17f98: The session user is configurable: the session file's `user: { uid, gid }` (chart: `session.user`, default `1000:1000`) sets every session pod's `runAsUser`, `runAsGroup` and `fsGroup`, `runAsNonRoot` staying on. uid `0`, a non-numeric id, a missing `gid` or an unknown key under `user` refuses to boot, naming the key, and a `RUNNER_SESSION_USER` variable refuses to boot naming `user`. An adopted pod running as another user is removed and its session suspended; `resume` rebuilds it. The agent container now gets `HOME` and `npm_config_cache` as the other containers do, so an agent image runs under any numeric uid.

### Patch Changes

- Updated dependencies [9c17f98]
  - @telorun/runner-core@0.24.0

## 0.24.0

### Minor Changes

- 3df9817: Breaking: the runner's structured settings move from environment variables into two mounted YAML files, and containers no longer get a CPU limit unless one is configured.

  - `SESSION_CONFIG_FILE` (chart: the `telo-k8s-runner-session` ConfigMap) holds `resources` (the session pod's `workspace`, `apps` and `supervisor` containers), `containers` (`enabled`, `max`, `resources`) and `baseImages`. `AGENT_CONFIG_FILE` (chart: `telo-k8s-runner-agent`, rendered only with `agent.image` or `agent.moduleRef`) holds the agent's settings, `env`, the names of its `secretEnv` and its `resources`; each secret's value stays in the `AGENT_SECRET_<NAME>` variable. Both files are closed: an unknown key, a malformed quantity or a request above its limit refuses to boot, naming the file and the key. A change to either rolls the runner.
  - A `resources` map is `limits` (`memory`, `ephemeral-storage`, optional `cpu`) and `requests` (`cpu`, `memory`), configured apart rather than requests equal to limits. Without `limits.cpu` a container has no CPU limit, which is now the default for the session pod, the agent, session containers and the runner itself.
  - `RUNNER_MAX_*`, `RUNNER_APP_MAX_*`, `RUNNER_SESSION_CONTAINERS`, `RUNNER_SESSION_CONTAINERS_MAX`, `RUNNER_SESSION_CONTAINERS_RESOURCES`, every `RUNNER_BASE_IMAGE_*` and `AGENT_IMAGE`, `AGENT_MODULE_REF`, `AGENT_PORT`, `AGENT_PULL_POLICY`, `AGENT_TOKEN_ENV`, `AGENT_TITLE`, `AGENT_DESCRIPTION`, `AGENT_ENV` are no longer read; a runner with any of them set refuses to boot, naming the file key that replaced each.
  - Chart: the top-level `limits:` is gone and refused, naming `session.resources` and `agent.resources`; `resourceQuota.hard` drops `limits.cpu`, which would refuse every pod without a CPU limit. The chart also refuses both `agent.image` and `agent.moduleRef`, a `moduleRef` that is not `oci://`, an `agent.port` outside 1..65535 and a `resources` map with a key other than `limits` / `requests`, a `resourceQuota.hard["limits.cpu"]` while a rendered pod class sets no `limits.cpu`, and a request above its limit. A key may be in an agent's `env` or `secretEnv`, not both: the runner refuses to boot with one in each.

### Patch Changes

- Updated dependencies [3df9817]
  - @telorun/runner-core@0.23.0

## 0.23.0

### Minor Changes

- ad18a4f: Breaking: `RUNNER_APPS` is retired, and a runner that sets it refuses to boot, naming its replacement. The co-resident agent is configured by `AGENT_*` variables instead: `AGENT_IMAGE` (a container image, as before) or `AGENT_MODULE_REF` (an `oci://` reference or an absolute host path, run as `telo run` on the runner's kernel image and fetched at start), with `AGENT_PORT` required, and `AGENT_ENV`, `AGENT_PULL_POLICY`, `AGENT_TOKEN_ENV`, `AGENT_TITLE` and `AGENT_DESCRIPTION`. The catalog of named apps is gone; the one agent is advertised as `authoring-agent`. The k8s chart's `agent.moduleRef` value renders `AGENT_MODULE_REF`; a host path there is refused, since a pod cannot read the operator's machine.

### Patch Changes

- Updated dependencies [ad18a4f]
  - @telorun/runner-core@0.22.0

## 0.22.5

### Patch Changes

- b9293c4: Chart (breaking): the `apps:` values block is replaced by a root-level `agent:` object (`image`, `port`, `env`, `pullPolicy`, `tokenEnv`, `title`, `description`) and `agent.secretEnv` (env read from Secret keys) in place of `apps.catalogSecret`. The chart renders it into the runner's `RUNNER_APPS` as the one `authoring-agent` entry.

## 0.22.4

### Patch Changes

- 635b289: The Kubernetes runner runs every application of a session in one `apps` container, so adding, removing or re-versioning an app no longer recreates the pod and restarts the workspace and agent. Each app runs on its own telo release binary, downloaded from `RUNNER_TELO_RELEASES_URL` (chart: `session.teloReleasesUrl`) onto the session claim. A session holds at most eight apps (`400 too_many_apps`), the `RUNNER_MAX_*` limits are shared by them, and unreleased builds are refused. `RUNNER_TELO_IMAGE_*` and `RUNNER_TELO_UNRELEASED_IMAGE` no longer apply to k8s. The supervisor gains `--slots <n>` to run several supervisors in one container.
- Updated dependencies [635b289]
  - @telorun/runner-core@0.21.1

## 0.22.3

### Patch Changes

- f5fbe11: The session pod's agent container no longer sets `TELO_CACHE_DIR`. It pointed the kernel's cache at an empty scratch directory, away from the cache the agent image bakes at install time, which the image now owns as the runtime user so the kernel can write into it at start.

## 0.22.2

### Patch Changes

- fbf33cb: `RUNNER_KEEP_FAILED_PODS=true` now keeps a failed session pod on every path that deleted it, not only a failed start: a container that ended or a supervisor lost after start, the replacement a later create makes, and the orphan sweep. A kept pod is relabelled `telo.run/kept-session=<id>` in place of its session and managed-by labels, so no lookup, replacement or sweep selects it again; delete it by hand once inspected. A pod that has not failed is deleted as before.

## 0.22.1

### Patch Changes

- 5ff1d21: The session pod's agent container now gets a writable `TELO_CACHE_DIR` under its scratch `/tmp`, so the kernel's parse, CEL and analysis caches no longer fail with `EACCES` inside the image. `RUNNER_KEEP_FAILED_PODS=true` leaves a session pod that failed to start in place, named in the start error, so it can be inspected with `kubectl describe` and `kubectl logs`.

## 0.22.0

### Minor Changes

- 3a59a93: Runners gain a durable session store and renamed session settings. `RUNNER_SESSION_STORE` selects `sqlite` (default, Node's built-in SQLite in `sessions.sqlite` under `RUNNER_STATE_DIR`) or `postgres` (`RUNNER_SESSION_STORE_URL`); it keeps each session's owner, workspace name, agent, app set, config, status and times, never env or tokens, with one session per owner and workspace, plus the DPoP `jti`s seen, under a versioned schema whose migrations carry records forward. The k8s and docker runners open it at boot and refuse to start with SQLite and no `RUNNER_STATE_DIR`. Session settings are renamed: `RUNNER_WATCH_MAX_SESSIONS` → `RUNNER_MAX_SESSIONS` (default 8, running sessions), `RUNNER_WATCH_IDLE_SECONDS` → `RUNNER_SESSION_IDLE_SECONDS`, `RUNNER_WATCH_MAX_TTL_SECONDS` → `RUNNER_SESSION_MAX_RUNNING_SECONDS`, `RUNNER_WATCH_SUSPENDED_TTL_SECONDS` → `RUNNER_SESSION_RETENTION_SECONDS` (default 30 days), `RUNNER_WATCH_RELOAD_LIMIT` → `RUNNER_SESSION_RELOAD_LIMIT`; `RUNNER_WATCH_SESSIONS` (every session is now a workspace session, so there is nothing to switch on), `RUNNER_WORKSPACE_CHECKPOINT_SECONDS`, `RUNNER_EXIT_TTL_MS`, `RUNNER_MAX_TTL_SECONDS` and `RUNNER_APP_MAX_TTL_SECONDS` are removed, and a runner started with any of them set refuses to boot, naming the replacement. The k8s runner reads `RUNNER_SESSION_STORAGE_SIZE` (default `5Gi`) and `RUNNER_SESSION_STORAGE_CLASS`, and its chart's `watch.*` values become `sessions.idleSeconds` / `maxRunningSeconds` / `retentionSeconds` / `reloadLimit`, with `runner.maxSessions` defaulting to 8 and `limits.maxTtlSeconds` gone.
- 3a59a93: The k8s runner serves the durable workspace session (breaking). Each session gets a PersistentVolumeClaim of its own, `telo-session-<id>` (`RUNNER_SESSION_STORAGE_SIZE`, `RUNNER_SESSION_STORAGE_CLASS`; chart `sessionStorage.size` / `.storageClass`), owned by no pod: `workspace/` is mounted at `/workspace` (its `.telo` module cache included) and `agent/` at `/var/lib/telo-agent-state` for the co-resident agent, whose `TELO_HOST_STATE_DIR` points there. Suspend deletes the pod and keeps the claim, resume and app-set or agent changes mount it again, and deleting the session or retention deletes both. Every `app-<name>` container is idle until Run, running the session supervisor at `/opt/telo-runner/supervisor` (copied out of the runner's own image by a `supervisor` init container), with no TTY, no stdin and no session env — only `TELO_SUPERVISOR_LISTEN` (`0.0.0.0:<9330 + position>`) and a per-container `TELO_SUPERVISOR_TOKEN`; each app's supervisor port and debug port (`9230 + position`) are reserved, and an app declaring one is refused `400 port_conflict` (or `rejected` on reload). A container that ends, or a supervisor that restarted, fails the session naming the container. At boot the runner adopts each running session's pod — reading every supervisor token and the agent's token back from the pod spec, reconnecting, and reporting live runs as `running` — suspends a session whose pod is gone, stale or of another supervisor protocol generation (resume rebuilds it), and its orphan sweep spares every known session's claim. New required `RUNNER_SUPERVISOR_IMAGE` (the chart sets it to the runner's image); `RUNNER_SELF_URL`, `RUNNER_INIT_IMAGE` and the chart's `session.initImage` are gone and refused, with one-shot run pods, catalog app pods, the bundle fetch and the `pods/attach` permission. `RUNNER_MAX_CPU` / `_MEMORY` / `_EPHEMERAL_STORAGE` size each app container and the `workspace` container, `RUNNER_APP_MAX_*` the agent's (chart `limits.agent.*`). The chart adds the runner's own claim `telo-k8s-runner-state` at `RUNNER_STATE_DIR` for the SQLite store, `sessionStore.kind` / `.url` / `.existingSecret` for Postgres, `identity.audience` / `.issuers`, and PersistentVolumeClaim RBAC. The image gains a static musl session supervisor, cross-built per architecture.

  App supervisors are driven through runner-core's `SupervisedApp`, and the test cluster's supervisors are runner-core's `FakeSupervisor`.

### Patch Changes

- Updated dependencies [3a59a93]
- Updated dependencies [3a59a93]
  - @telorun/runner-core@0.21.0

## 0.21.0

### Minor Changes

- adf4eae: `telo run` at a terminal asks for the application inputs nothing supplies instead of failing. When the only reason a root Application cannot load is that `variables:` / `secrets:` / `ports:` entries or the required fields of its needs have no value, the CLI asks for each one on stderr (a secret or sensitive need field without echo), the kernel decodes and validates each answer exactly as it would the same text in the environment, re-asks one it refuses with its own sentence, and the run starts. Answers are the fifth and last source — after a value supplied by name, the command line, `env:` and `default:` — and are never written to the process environment, `ctx.env` or a started child's environment; a need field's answer goes only into that need. Once accepted, the CLI offers to save them (default no): secrets to the sensitive env file, everything else to the other, as `telo env template --write` places them. A watch session keeps its answers across reloads.

  It asks only when stdin and stderr are both terminals and `--no-input` (a new `telo run` option) is not given. Without that, the refusal is unchanged (`ERR_MANIFEST_VALIDATION_FAILED`, `ERR_NEED_UNMET`, `ERR_NEED_PARTIALLY_SUPPLIED`) and adds a hint naming the missing variables; `Kernel.RunFailed` carries them as `unresolved`. The kernel's `load()` takes the asking side as an `inputResolver` option. Every runner backend now starts applications with `--no-input`, and the oldest telo a runner supervises moves to the release carrying it.

### Patch Changes

- Updated dependencies [adf4eae]
  - @telorun/runner-core@0.20.0

## 0.20.1

### Patch Changes

- cc1a84e: A run started from Studio now ships every file a manifest names with a tag — a `!module-path` file or directory, an `!include-text` / `!include-bytes` file — in the entry module and every local module it imports, as `telo publish` does; before, only `files:` patterns and `include:` partials reached the session, so such an app failed to boot with `MODULE_PATH_NOT_FOUND` / `INCLUDE_FILE_NOT_FOUND`. A file whose bytes are not UTF-8 now travels as base64 (`encoding: base64` on a bundle file and on a watch session's writes) instead of being decoded as text and corrupted; the session route declares the field, and a one-shot run on the docker and k8s runners writes it as its decoded bytes.
- Updated dependencies [cc1a84e]
  - @telorun/runner-core@0.19.1

## 0.20.0

### Minor Changes

- ae999ff: Runners route an application's public addresses. `PortMapping` gains `publicHosts`, read from the `publicUrls` each `Kernel.PortsResolved` port entry now carries. A routed k8s session sets `TELO_HOST_PUBLIC_URL_TEMPLATE=https://{port}-<session>.<base domain>` on every application container, and on a watch session also `TELO_HOST_PUBLIC_URL_SECONDARY_TEMPLATE=https://{label}--{port}-<session>.<base domain>`; it routes every announced host ending in `-<session>.<base domain>` beside the port's own — in the port's HTTPRoute `hostnames` or as an Ingress rule — and republishes a watch session's routes when a port's hosts change. A one-shot run answers each port's primary address only. The runner-core README states the host contract (report mode and template mode) any host serving an application's addresses meets, and the debug-wire README documents `publicUrls`.

### Patch Changes

- Updated dependencies [ae999ff]
  - @telorun/runner-core@0.19.0

## 0.19.0

### Minor Changes

- f72827b: Runners serve each session a container engine of its own, so a test that starts the database it needs runs in a session exactly as it runs locally. With `RUNNER_SESSION_CONTAINERS=true` (default off; chart `session.containers.enabled`) every session gets `TELO_HOST_CONTAINER_ENGINE_URL` (`<RUNNER_INTERNAL_URL>/v1/sessions/<id>/engine`) and `TELO_HOST_CONTAINER_ENGINE_TOKEN`, a token minted for that session; `RUNNER_INTERNAL_URL` is required when the setting is on, and a runner whose backend cannot run containers refuses to boot with it. The engine answers the Docker Engine API 1.41 requests `Docker.Engine` sends and refuses every other one: a missing token is 401 and another session's 403; a create may carry only `Image`, `Cmd`, `Entrypoint`, `Env`, `User`, `ExposedPorts`, `Labels` and `HostConfig.PortBindings` as one `127.0.0.1` binding with an empty `HostPort` per exposed port, anything else being a 400 naming the field path; every container is labelled `run.telo.session=<id>`; a session holds at most `RUNNER_SESSION_CONTAINERS_MAX` (default 4) containers, a create beyond it being 429; inspect, logs, delete and list see only the session's own containers. Nothing is published on a host: inspect answers each requested binding with the address the session reaches the container at. A session's containers are removed when it stops, suspends, reaches its deadline, is deleted or changes its app set, and when the runner shuts down. The docker runner runs them as siblings on `RUNNER_CHILD_NETWORK` and removes every container labelled with a session at boot; the k8s runner runs them as pods under the session namespace's `restricted` Pod Security standard (a `User` that is not a numeric non-root `uid[:gid]` is a 400), with resources from `session.containers.resources` (`RUNNER_SESSION_CONTAINERS_RESOURCES`), owned by the session's pod and reachable only from that session through two per-session NetworkPolicies, deleted when the session ends; the chart's Role gains `networkpolicies` when the setting is on. A pod the Pod Security standard refuses is now reported as that refusal rather than as an unexplained 403. A k8s run session's body-fetch init container now declares the session's resources, so the chart's default resource quota no longer refuses every run session pod.

### Patch Changes

- Updated dependencies [f72827b]
  - @telorun/runner-core@0.18.0

## 0.18.0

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
  - @telorun/runner-core@0.17.0

## 0.17.0

### Minor Changes

- 4641afc: Added: per-session workload tokens. A `RUNNER_APPS` catalog entry may declare `tokenEnv`, an environment variable name. For every session started from that entry — an app session (`POST /v1/apps/:name/sessions`) or a watch session's co-resident `agent` — the runner mints a random 32-character token, injects it into that workload's env under `tokenEnv` through the operator-env channel (so an agent's token reaches the agent container and no application container), and reports it as the new `RunnerEndpoint.token` on every endpoint of that workload: `status.agent` for an agent, every `status.endpoints[]` entry for an app session. A suspended session resumes with the same token; a runner restart starts new sessions and so new tokens. A `tokenEnv` the entry's own `env` also sets, or one that is not an environment variable name, is a `RunnerConfigError` at catalog load, and a client-supplied env var of that name is dropped. The k8s runner's chart documents the field in `apps.catalog`.

### Patch Changes

- Updated dependencies [4641afc]
  - @telorun/runner-core@0.16.0

## 0.16.3

### Patch Changes

- @telorun/runner-core@0.15.1

## 0.16.2

### Patch Changes

- fd9e61f: Added: a root Application reads its command line through declared bindings. A `variables:` entry may carry `arg:` beside or instead of `env:` — a flag name, `{ flag, short? }`, or `{ position }` — and one bound by `arg:` alone needs a `default:`, since a runner session supplies inputs through the environment; a `ports:` entry may add `arg:` beside the `env:` it still requires. Precedence is a value supplied by name, then the command line, then the environment, then `default:`. A repeated flag fills an array-typed entry, each token read by `items.type`; a boolean is `--x` / `--no-x`; `--` ends options. An argument nothing declares, a missing flag value, a surplus positional or a value failing its type is refused before boot in `ERR_MANIFEST_VALIDATION_FAILED`, naming what the application declares, and `--help` prints the usage the bindings describe instead of running — a synopsis (`[<name>] [--tag|-t <string>]... [--[no-]verbose]`) then one line per argument; the analyzer exports the same rendering (`renderArgumentSynopsis`, `renderApplicationUsage`) for other hosts. `telo check` reports a malformed `arg:` as a schema violation, a conflicting binding as `ARG_BINDING_INVALID`, a secret bound to the command line as `ARG_BINDING_ON_SECRET`, and `arg:` in a library as `LIBRARY_ARG_KEY_REJECTED`.

  Changed: every argument after the manifest path now belongs to the application — `telo run [options] <path> [application arguments]`, as `node [options] app.js [args]` — so `telo run app.yaml --watch` becomes `telo run --watch app.yaml`. Before the path, `--inspect` reads a following `[host:]port`; a bare host is written `--inspect=<host>`. Controllers no longer receive the command line: `ctx.args`, `ParsedArgs` and a controller's `args` export are removed from the SDK (the kernel still hands an already-published controller an empty `args`).

## 0.16.1

### Patch Changes

- 6cb3e9f: Route-health's "a verdict clears a retained read error" test runs on virtual time. It needed two polls inside an 8 ms real-time deadline, so a scheduling stall in the first iteration ended the watch with the read failure still retained and CI failed at random on a message the test exists to rule out. No runtime change.

## 0.16.0

### Minor Changes

- d6ccba0: Add `telo runner`: the `/v1` runner API served over local processes, so an editor — or any client — can run applications on this machine without Docker.

  Each application in a session is a `telo run --watch --inspect` of the running executable, which is what makes the supervisor and the supervised one version by construction. Three things differ from the container backends and each is advertised rather than hidden: there is no PTY (`features.io` is `["streams"]`, and an explicit `io: "tty"` is refused rather than silently downgraded), there is no isolation (the workload inherits this process's environment and privileges), and ports are bound directly on the host instead of published.

  **It is a code-execution API with no authentication, so it is closed by default in two directions.** It binds `127.0.0.1` and refuses a non-loopback bind without `--allow-remote`. And it allows **no browser origin** unless one is named with `--allow-origin` (or `RUNNER_CORS_ORIGINS`): every page a user visits can reach `127.0.0.1` from their browser, and a runner answering `Access-Control-Allow-Origin: *` would let one of them start a session. Native clients, which send no `Origin`, are unaffected. Session workspaces hold the user's source, so they are created `0700` under a per-process directory that the next runner reclaims if this one is killed.

  The process backend lives in the CLI, beside the substrate it owns, exactly as the docker backend lives in the image that fronts a docker socket. What that required of `@telorun/runner-core` is the contract change below.

  **Breaking, for a client that skipped the editor: `SessionConfig` and `ProbeConfig` no longer declare `image` and `pullPolicy`.** They were container vocabulary in the backend-neutral contract, invisible only while every backend ran containers. The session config is now an opaque bag the runner describes through `config.schema` on `/v1/capabilities` and enforces through `validateConfig` — the mechanisms that already existed and already were the authority the editor renders from. `POST /v1/sessions` no longer requires `config` at all. The two halves of a container backend's answer — the schema it advertises and the parser it reads back — moved to `@telorun/runner-core/container`, so the neutral entry point carries no image vocabulary.

  Nothing changes for a client of docker-runner or k8s-runner: both still require an image and reject a config they cannot use with `400 invalid_config` naming the field (a probe reports it as `needs-setup` instead of rejecting the request, which is what a probe is for). The k8s gate is now unconditional — it used to exist only when a base-image catalog was configured, so a catalog-less deployment accepted a non-string image and an unknown pull policy, and started a pod on its default image without telling anyone.

  Two smaller changes in core: a narrowed origin list is now **enforced by the runner** (`403 origin_not_allowed`) rather than left to the browser's CORS rule, since a client that ignores response headers is not bound by CORS at all; and `buildServer` takes an optional `logStream`, because a runner hosted inside a CLI cannot write its request log to stdout, where that stream is the machine surface.

### Patch Changes

- Updated dependencies [d6ccba0]
  - @telorun/runner-core@0.15.0

## 0.15.2

### Patch Changes

- 40a5d50: Adds per-package `CLAUDE.md` guides. No published file changes.
- Updated dependencies [40a5d50]
  - @telorun/runner-core@0.14.1

## 0.15.1

### Patch Changes

- Updated dependencies [5e89ea5]
  - @telorun/runner-core@0.14.0

## 0.15.0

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

### Patch Changes

- Updated dependencies [e16b5ba]
  - @telorun/runner-core@0.13.0

## 0.14.0

### Minor Changes

- 4054830: A Kubernetes API rejection no longer reaches the session's client verbatim. The
  client-node `ApiException`'s message is a full HTTP dump — the raw `Status` body,
  the response headers — and a start failure's message travels unchanged to the
  client as the session's terminal `failed` status, so a missing RBAC grant put the
  runner's ServiceAccount name, the request's audit id and its flowschema UIDs on
  an end user's screen in telo studio.

  The client is now told the operation, the HTTP status and the API's own one-word
  `reason` (`Forbidden`, `NotFound`), plus the one remediation a 401/403 implies —
  enough for an operator to know which permission is at fault. The raw exception
  rides along as the error's `cause`, which the runner's log serializer records, so
  the detail moves to the log rather than disappearing. Same treatment for the pod
  watch, the PTY attach and a watch session's endpoint publish, each of which wrote
  the same dump into a status message or the user's terminal.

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

- 4054830: Publish the Helm chart. It was hosted nowhere — `git clone` + `helm install
./chart` was the only install path — and `Chart.yaml` had never moved off
  `version: 0.1.0` / `appVersion: "0.0.0"`, a placeholder nothing read.

  It now ships as an OCI artifact at `oci://ghcr.io/telorun/charts/k8s-runner`,
  pushed on the release path only, gated on the same "package version moved in this
  commit" test that produces the immutable `telorun/k8s-runner:<version>` image tag
  and ordered after that image job — so a chart can never name an image the run did
  not just build.

  **The chart's version is `@telorun/k8s-runner`'s version**, in both `version` and
  `appVersion`. `scripts/stamp-chart-version.mjs` writes them from `package.json`
  in the changesets Version PR (`pnpm run version-packages`) and `pnpm run
check:charts` fails a PR where the two disagree. A second number would only ever
  be a way for the chart and the image to disagree about which runner is installed,
  and a chart-only edit already forces a package bump anyway — the changeset gate
  attributes any changed file to its nearest package directory. `version` therefore
  jumps 0.1.0 → the runner's current version; nothing was published under the old
  number.

  **Chart renamed `telo-k8s-runner` → `k8s-runner`**, which is the OCI path's last
  segment. It matches the image it installs (`telorun/k8s-runner`) and how this repo
  already names OCI artifacts (`oci://ghcr.io/telorun/console`), and it is what
  every comparable chart does — a chart takes its component's own name and does not
  add a vendor prefix its image lacks. **No rendered object is renamed**: the name
  helper returns a literal, not `.Chart.Name`, and that literal is also the runner's
  default `RUNNER_MANAGED_BY` — the label its orphan reaper and the session
  NetworkPolicy select on, so moving it would strand pods from a previous version.

  **`image.tag` now defaults to empty and resolves to the chart's `appVersion`**,
  with `pullPolicy: IfNotPresent` (was `latest` / `Always`). `--version 0.13.0` has
  to install runner 0.13.0; with a floating tag it installed whatever `latest` had
  moved to, independently of the chart. Set `image.tag` to run a different runner.

### Patch Changes

- Updated dependencies [4054830]
  - @telorun/runner-core@0.12.0

## 0.13.0

### Minor Changes

- 8dc6e35: Remove the Telo HTTP registry. Modules resolve over `oci://` and direct `https://` URLs only; the bare `<namespace>/<name>@<version>` ref form and the `registry.telo.run` origin are gone.

  **Breaking.** A manifest whose `imports:` names a bare ref no longer resolves — rewrite it to the module's `oci://` ref. `--registry-url` (run / check / install / upgrade / migrate / module), `--registry` (publish), `TELO_REGISTRY_URL` and `TELO_REGISTRY_TOKEN` are removed, as is `Kernel`'s `registryUrl` option; `defaultTransports` / `defaultTransportRegistry` / `defaultSources` take no argument. `RegistryTransport` becomes `HttpTransport` — it keeps direct `https://` module URLs and the `.telo/manifests/url/…` cache subtree, and enumerates no versions. `RegistrySource`, `parseModuleRef` and `isRegistryRef` are removed from `@telorun/analyzer`, and `withRefVersion` now accepts only `oci://` refs. The `registry/<host>/…` manifest-cache subtree is no longer written or read. `SessionConfig.registryUrl` leaves the runner `/v1` contract, `sessionConfigSchema` loses its `registryUrl` option, and the k8s chart drops `build.teloRegistryUrl` (which also changes every per-app image tag, since the registry URL was a digest input).

### Patch Changes

- Updated dependencies [8dc6e35]
  - @telorun/runner-core@0.11.0

## 0.12.0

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

### Patch Changes

- Updated dependencies [f94d89b]
  - @telorun/runner-core@0.10.0

## 0.11.0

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
  - @telorun/runner-core@0.9.0

## 0.10.2

### Patch Changes

- b9c0dbe: Doc and comment updates for the Telo Editor -> Telo Studio rename. Prose only —
  no behaviour, no API surface, and no shipped code path changes in any of these
  packages.

## 0.10.1

### Patch Changes

- c7fdbd9: Move to fastify 5.12, where per-request logging is switched off through the `logController` option instead of the deprecated top-level `disableRequestLogging` (FSTDEP023).
- Updated dependencies [c7fdbd9]
  - @telorun/runner-core@0.8.2

## 0.10.0

### Minor Changes

- 6f68041: The session kernel image is baked into the runner image at build time instead of
  defaulting to a mutable `telorun/node:latest-slim`, and the chart's `session.image`
  now defaults to empty so that baked value wins.

  A mutable tag there made a session's kernel whatever was last released,
  independently of the runner that was tested with it — so a runner deployed weeks
  ago could spawn sessions on a kernel two CLI releases newer or older than its own.
  That is how a 0.74.0 kernel ended up running a module published against 0.76.0 and
  failing on manifest syntax it had never heard of.

  `TELO_SESSION_IMAGE` (build arg) sets `RUNNER_IMAGE`. CI passes it **on the release
  path only**, as the CLI version the runner image was built against — so a released
  `k8s-runner:<version>` and its session kernel are the same artifact. A dev build
  passes nothing and keeps the Dockerfile default `telorun/node:latest-slim`, which is
  multi-arch; the per-commit kernel tags are amd64-only, and pinning one behind the
  mutable `k8s-runner:latest` would have left arm64 clusters unable to pull a session
  image. Lockstep is only meaningful for an immutable runner tag anyway.

  Operators who deliberately want sessions on a different kernel than the runner still
  set `session.image` (Helm) or `RUNNER_IMAGE` (env), and the base-image picker is
  unchanged — the default is always offered in it.

## 0.9.1

### Patch Changes

- @telorun/runner-core@0.8.1

## 0.9.0

### Minor Changes

- 73ed5ba: Predefined app sessions get their own creation door: `POST /v1/apps/:name/sessions` (`{ env?, ports?, inspect? }`; `404 unknown_app`; same terms gate) replaces the `app` field on `POST /v1/sessions`, whose body schema is strict again (`bundle` + `config` required). Created sessions live in the shared `/v1/sessions` collection (status / DELETE / events / io unchanged)

### Patch Changes

- Updated dependencies [73ed5ba]
  - @telorun/runner-core@0.8.0

## 0.8.0

### Minor Changes

- 721a241: Advertised runner identity is operator-configurable via `RUNNER_DISPLAY_NAME` / `RUNNER_DESCRIPTION` (chart: `runner.displayName` / `runner.description`), defaulting to "Telo Runner" / "Runs the Telo application in a cloud environment"
- 721a241: Operator-predefined app catalog: runners advertise launchable applications on `/v1/capabilities` (`apps`) and `POST /v1/sessions` accepts `app: <name>` instead of a bundle — the runner resolves the image and injects the app's operator env server-side, all from the `RUNNER_APPS` JSON config (no app is built in; runners know nothing about any specific application). Replaces the `TELO_SELF_CONTAINED` sentinel; k8s-runner runs app sessions as direct pods (no image build) under separate `RUNNER_APP_MAX_*` ceilings

### Patch Changes

- Updated dependencies [721a241]
  - @telorun/runner-core@0.7.0

## 0.7.0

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

### Patch Changes

- Updated dependencies [897c0b9]
  - @telorun/runner-core@0.6.0

## 0.6.0

### Minor Changes

- 62b4ae4: Add per-session ingress origin TLS — the session Ingress can present a predefined
  `kubernetes.io/tls` Secret (e.g. a Cloudflare Origin cert) for Full (Strict)
  upstreams, via `sessionIngress.tls.{secretName,cert,key}`.

  Rename the session-ingress surface to disambiguate from the runner's own endpoint:
  env `RUNNER_INGRESS_*` → `SESSION_INGRESS_*`, Helm `ingress:` → `sessionIngress:`.

## 0.5.2

### Patch Changes

- @telorun/runner-core@0.5.2

## 0.5.1

### Patch Changes

- @telorun/runner-core@0.5.1

## 0.5.0

### Minor Changes

- bc2eeff: k8s-runner: per-session Ingress now exposes every tcp port under its own host `<port>-<sessionId>.<domain>` (one Ingress rule per port), matching the docker runner's proxy scheme — previously only the first port was routed. The port rides as a leading label, so each host stays a single label under the base domain and remains compatible with a single-label wildcard cert. Announced endpoints carry a `url` for each tcp port; udp ports stay host-less.

### Patch Changes

- Updated dependencies [bc2eeff]
  - @telorun/runner-core@0.5.0

## 0.4.0

### Minor Changes

- 2558e41: k8s-runner: add a base-image picker resolved from a filtered Docker Hub tag catalog and validated server-side, and make `pullPolicy` a live base-image freshness control — `always` digest-pins the build so a moved moving-tag (e.g. `latest-slim`) rebuilds. Adds a generic `BaseImageCatalog` + `resolveTagDigest` and a `validateConfig` server hook to runner-core.

### Patch Changes

- Updated dependencies [2558e41]
  - @telorun/runner-core@0.4.0

## 0.3.0

### Minor Changes

- 8133912: Add operator-defined, server-enforced usage terms. A runner advertises `terms` on `/v1/capabilities` (sourced from `RUNNER_TERMS_FILE` or inline `RUNNER_TERMS_BODY`, with the version defaulting to a content hash) and rejects `POST /v1/sessions` with `428 terms_required` unless the client sends the `x-telo-accepted-terms` header matching the current version. runner-core gains `loadTermsFromEnv`, the `RunnerTerms` type, the `ACCEPTED_TERMS_HEADER` constant, and the `terms` capability field. docker-runner reads terms from the environment (off by default); k8s-runner wires them through the Helm chart via a terms ConfigMap.

### Patch Changes

- Updated dependencies [8133912]
- Updated dependencies [8133912]
  - @telorun/runner-core@0.3.0

## 0.2.1

### Patch Changes

- @telorun/runner-core@0.2.1

## 0.2.0

### Minor Changes

- e6e8d88: Unify the docker and kubernetes runners behind a `/v1/capabilities` discovery
  endpoint. Runners advertise their own editable config schema; the editor
  collapses the docker-api and k8s adapters into a single capability-driven
  http-runner adapter with managed add/edit/remove/switch runners, and preflights
  required variables/secrets before a run.

### Patch Changes

- Updated dependencies [e6e8d88]
  - @telorun/runner-core@0.2.0

## 0.1.0

### Minor Changes

- 3dc20d0: Add a Kubernetes runner. Extract backend-neutral `@telorun/runner-core` from docker-runner (shared `/v1` contract, routes, registry, SSE, ring buffers) behind a `RunnerBackend` seam; docker-runner becomes a thin backend over it with no behaviour change. Add `@telorun/k8s-runner`, a `KubernetesBackend` that runs Telo apps as sandboxed Pods (attach-based PTY, hard-ceiling limit clamping, tokenized bundle delivery, per-session ingress, orphan reaping) plus a Helm chart (RBAC, quota, NetworkPolicy) and a CI image job. Add a k8s editor `RunAdapter` via a shared `createHttpRunnerAdapter` factory. Rename the docker image `telorun/telo-runner` → `telorun/docker-runner`.

### Patch Changes

- Updated dependencies [3dc20d0]
  - @telorun/runner-core@0.1.0

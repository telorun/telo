---
status: done
priority: high
depends-on: []
packages: [apps/agent, apps/control-plane, apps/router, apps/studio-server, apps/studio, apps/authoring-agent, apps/hub, apps/deploy-agent, apps/host-runner, apps/docker-runner, apps/k8s-runner, packages/sessions, packages/agent-protocol, packages/process-containment, packages/runner-core, packages/runner-protocol, packages/deploy-protocol, packages/application-archive, packages/http-transport, packages/oci-client, packages/release-signature, packages/share-tunnel, packages/debug-ui, kernel, cli, release, modules, docs, pages, scripts, .github]
refinement: not-ready
---

# One stack runs every Telo workload, self-hosted from one command

## Problem

Telo has two complete hosting stacks that do the same job on the same substrates:

- **Editor sessions**: the runner `/v1` protocol, served by `runner-core` (TypeScript) over three backends — `telo-host-runner` (local processes, Studio desktop's sidecar), `docker-runner` (the dev compose stack) and `k8s-runner` (Telo Cloud) — plus a Rust session supervisor inside app containers.
- **Production deploys**: `telo deploy` → control plane → deploy agent (Rust), Docker only, with a Caddy edge, certificates, rollouts and volume copies.

Each stack has its own Docker and Kubernetes implementation, durable store, adoption after restart, routing, need supply (state directory, public URLs, secret seed) and identity. The two draft plans that would have extended them made it worse: systemd and Kubernetes drivers for the deploy agent beside the runners' own, and a separate `runner` Compose service beside the control plane so a self-hosted install gets an editor.

What a user meets today:

- An org that wants an editor and deploys runs a control plane, a deploy agent and a runner: two holders of the Docker socket, two wildcard domains and certificates, two isolation models. Sessions on that runner trust each other.
- On Windows and macOS nothing of the deploy stack runs. The control plane uses Unix-only APIs. The agent needs nf_tables, `openat2` and Docker. A local user can edit and run, but cannot deploy without a Linux server.
- Studio deploys only to Telo Cloud, and a self-hosted install has no editor at all.
- The deploy docs explain that `apps/k8s-runner` "is something else". A reader has two stacks to understand before choosing.

## Constraints

- self hostable, from studio to the deploy stack
- Studio, debug runs, deploys are setup as one command in local system (n8n style) for all systems (windows, mac, linux), ie. user installs Studio and everything comes with it (control plane, agent, etc.).
- multiple command setup is allowed for production case when control plane is hosted remotely by an organization, under their domain. So they host studio somewhere, host constol plane, users just use studio to test and deploy apps.
- local, single-machine setup can run telo apps without docker
- single-machine setup is not invasive on the host system, easily deletable
- single-machine setup can run desktop apps on the host system
- Sustainable Use License (Fair code) for all components of the stack

## Surface

**Added**

- `telo-studio-server`: one executable per OS (Windows, macOS, Linux; amd64, arm64) running the whole stack on one machine, loopback only. Flags `--port` (default `7600`), `--allow-origin`, `--state-dir`, `--edge-port` (default `7700`), `--no-open`, `--quit-on-stdin-close` (quits as for Ctrl-C, within 10 s, once standard input ends or fails to read), `-o json`; subcommands `telo-studio-server sign-in [--state-dir] [-o json]` and `telo-studio-server version` (the version alone on standard output, exit 0); start refusals `port_in_use` (either port), `origin_invalid`, `bundle_missing` (a build that embeds no telo release, Caddy, router or Studio's web build), `root_in_use` (with `--quit-on-stdin-close`, a root another server holds); under `-o json` a refusal is one line `{"error":{"code","message"}}`. In its root: `server.lock`, `server.json` (the last start's address, edge and version), `server.log`, `programs/<sha256>/` (what it bundles), `control-plane/`, `agent/`, `agent/runtimes/<sha256>/` (a telo release other than the bundled one, fetched once).
- Control plane: Studio desktop's webview origins `tauri://localhost`, `http://tauri.localhost` and `https://tauri.localhost`, admitted by every control plane and every session front with no `origins add`; `origins list` shows them as `(Studio desktop)`, and `origins add` and `telo-studio-server --allow-origin` refuse them as always admitted.
- `telo-router`: the per-target session router behind one `*.<base domain>` edge route — transient systemd units `telo-router-<sha256>.service` (one per router build), docker container `telo-router`, a child process of `telo-studio-server`, Deployment `router` in `<prefix>-edge`; it answers an unknown host `404 host_unrouted`. Its `--listen <ip:port | :port>` and `--control <ip:port | :port>` TCP forms (a host-less `:port` binds every address family the machine has), the latter behind `TELO_ROUTER_CONTROL_TOKEN`.
- `packages/sessions`: the Rust session library (directory, front, substrate).
- `packages/process-containment`: every child of `telo-studio-server`'s host driver and of a session front ends with its owner, however the owner ends.
- The hidden first argument `keep-children` of `telo-studio-server`, of the session supervisor (`supervisor keep-children`) and of `telo-agent`: the owner's executable re-run as the keeper of its contained children on Linux and macOS.
- The source archive (`application/vnd.telo.source-archive.v1.tar+gzip`): the workspace below `src/`, index `telo-source.json` (`{ format, entry }`) first, never `node_modules`, `.telo`, `.git` or a sensitive env file; reader refusals `archive-kind-mismatch`, `path-outside-source`, `path-excluded`.
- Deploy contract generation 2 (`contracts: { deploy: [1, 2] }`): `telo deploy build <manifest> --contract 2 --root <dir>` takes a source tree rooted at `--root` (the manifest inside it, else exit `2`) and fetches the packages its `package-lock.json` / `npm-shrinkwrap.json` / `pnpm-lock.yaml` fixes and nothing installed, by `resolved` and `integrity`, through `TELO_SOURCE_MIRROR` when set.
- Deploy protocol version type `source` (`{ type: "source", digest }`): a deployment of a source archive, built by a release answering generation 2.
- Deploy protocol: a `source` version's response member `archive` (the application archive built from it, null until built); `putArchive` reading a body sent as `application/vnd.telo.source-archive.v1.tar+gzip` as a source archive, and `getArchive` answering one with that type; outcome `telo_version_unsupported` (a source on a release without generation 2, told before anything is built).
- Agent protocol: desired-state member `edgeIntermediate` (`{ certificate, issuer, domains }`), facts member `edgeIntermediateCsr` (a PKCS #10 request, PEM) and the feature word `edgeIntermediate`; files `/var/lib/telo-agent/ca/intermediate.key`, `intermediate.csr` and `intermediate.json`, and `/var/lib/telo-agent/proxy/ask.port` (the loopback port the edge answers the proxy's on-demand certificate check at); control-plane audit actions `edge_intermediate.signed` and `edge_intermediate.withdrawn`.
- Deploy protocol: `Diagnostic` members `file`, `line` and `column` (all three or none; `file` a `/`-separated path never absolute and never holding `..`, relative to `--root` under generation 2 of `telo deploy build`, to the workspace root else the manifest's directory under generation 1, and to `<dir>/app` for `telo deploy prepare`), as `telo check -o json` names them; agent protocol: the same members on a preparation's diagnostics and the feature word `diagnosticLocations`.
- Deploy protocol: a runtime lists the `cli` file of every operating system the signed release carries as a `binary` artifact (`libc` for linux only).
- Deploy protocol: `createTarget` / `updateTarget` (`/body/baseDomains/<i>`, `/body/defaultBaseDomain`) and `drainTarget` (`/body/toTargetId`) refuse `422 validation_failed` a base domain equal to the control plane's own host for any target but its own while its tokens name its own authority; `telo-control-plane ca unset` refuses while one is held.
- Agent protocol: preparation version `{ type: "source", digest }` (a source preparation, built by `telo deploy build --contract 2` into an application archive), `PUT /agent/v1/builds/{key}` with header `Telo-Archive-Digest`, and the agent feature `sources`.
- `TELO_CONTROL_PLANE_PACKAGE_UPSTREAM`: where a package of `https://registry.npmjs.org/` a source build fetches through `/sources?url=` is asked instead, at the same path.
- Agent `config.yaml` member `sessions: { user: { uid, gid }, resources: { memoryMiB, cpuMillicores }, containers: { max }, storageClass, size }` (`max` 0–18; `storageClass` and `size` a session's claim in a cluster).
- Session containers on the docker driver: the socket `/var/lib/telo-agent/sessions/<id>/docker/container-engine/engine.sock` (its directory bound at `/runtime/container-engine` in every app slot container), `TELO_HOST_CONTAINER_ENGINE_URL=unix:///runtime/container-engine/engine.sock` in an app's runs while `max` is above 0, and container label `deploy.telo.run/role: session-container`.
- Token prefixes `tin_` (a set-password invite) and `trt_` (a refresh token).
- `https://telo.sh/studio.sh` (macOS, Linux) and `https://telo.sh/studio.ps1` (Windows): download, verify and start `telo-studio-server` in one command; their only setting is `--state-dir <dir>` (or `--state-dir=<dir>`), read by the script as the install root and passed to the server unchanged. A Linux system gets its libc's build.
- Release assets `telo-studio-server-<version>-linux-{amd64,arm64}-{gnu,musl}`, `-darwin-{amd64,arm64}`, `-windows-{amd64,arm64}.exe` and `checksums.txt` under tag `apps/studio-server@<version>`; each Linux asset bundles the telo release of its libc.
- The install root `telo-studio-server` in the per-user application-data directory: `$XDG_DATA_HOME/telo-studio-server`, `~/Library/Application Support/telo-studio-server`, `%LOCALAPPDATA%\telo-studio-server`.
- Host value `TELO_HOST_DESKTOP_STATE_DIR`: stands for the desktop app's per-user `<identifier>` directory as a whole — the desktop host's lock, port, webview store, window state and seed under `desktop-host/`, and the default kernel state under `state/` unless `TELO_HOST_STATE_DIR` is named.
- Agent drivers `systemd`, `kubernetes` and `host`, shown as **systemd**, **Kubernetes** and **This computer**. `host` exists only inside `telo-studio-server`.
- `telo-agent enroll [--driver <name>] [--token-file <path or ->] [--replace]`.
- `TELO_AGENT_DRIVER` and `/etc/telo-agent/agent.env`.
- Refusals `driver_required`, `driver_unavailable`, `driver_mismatch`, `enrollment_exists`.
- Executables `telo-agent-<version>-linux-{amd64,arm64}` under tag `apps/control-plane@<version>`, the agent's release group. Its `checksums.txt` also lists, unmodified, `caddy_<version>_linux_{amd64,arm64}.tar.gz` and `lego_v<version>_linux_{amd64,arm64}.tar.gz`.
- `install.sh` with `--behind-proxy`, `--trusted-proxies`, `--uninstall` and `--purge`.
- systemd units `telo-agent.service`, `telo-agent-next.service` (a self-update's successor), `telo-edge@.service`, `telo-app-*.service`, `telo-session-*.service`, `telo-prep-*.service` and `telo-prep-relay-*.service` (a preparation and its relay), `telo-acme-*.service`, `telo-net@.service`, `telo-apps.slice`.
- Workload uids 1879048192–1879113727 (65 536, unassigned in systemd's table of uid ranges): each environment, session and preparation runs as one of its own, with the gid of the same number, on the docker and systemd drivers; target check `uid_range`.
- Chains `local`, `forwarded` and `masquerade` in the agent's nf_tables table `telo-agent` (`forwarded` drops between two applications' networks, never within one); on the systemd driver the agent sets `net.ipv4.ip_forward` and puts back the value it found when the table is removed.
- Journal namespaces `telo-app-<environment id>` (and `telo-session-<session id>`), 100 MiB each, settings in `/etc/systemd/journald@<namespace>.conf`.
- Chart `oci://ghcr.io/telorun/charts/telo-agent`. Values:
  - `image.*` (`image.pullSecrets` copied into every namespace running the agent's image), `enrollment.{token,existingSecret}`, `namespacePrefix`;
  - `instances.{architecture,nodeSelector,tolerations,runtimeClassName}`, `runtimeImage.{repository,pullSecrets}`;
  - `routing.{mode,ingressClassName,ingressTlsSecret}`, `gateway.{name,namespace,create,className,dataPlaneNamespaces}`;
  - `certificates.{http01Issuer,dns01Issuer,internalIssuer,external}`, `storage.storageClass`, `closures.{storageClass,size,accessMode}`, `network.egressExcept`;
  - `limits.{memoryMiB,instance,preparation,grants}`, `sessions.{storageClass,size,resources,user,containers}` (the agent's `sessions` member plus storage), `resources`, `nodeSelector`, `tolerations` (the agent's own pod; the old `agent.{resources,nodeSelector,tolerations}` are refused at render);
  - `controlPlane.upstream` (rendered as a template: `http://<service>.<release namespace>.svc:<port>` of a control plane in the cluster, the agent's `controlPlane.upstream`); `enrollment.existingSecret` rendered as a template;
  - `update` (`automatic` | `manual`, the agent's `update`).
- Agent `config.yaml` member `kubernetes.namespaceRole` (`<helm release>-namespace`); `kubernetes.image` holds only `pullSecrets`, the agent's own image being its pod's: `TELO_AGENT_IMAGE`, given from the pod annotation `deploy.telo.run/image` through the downward API. The agent's pod answers readiness at `GET /readyz` on port 8090.
- Kubernetes objects: namespaces `<prefix>-state`, `<prefix>-app-<release>`, `<prefix>-session-<id>`, `<prefix>-closures`, `<prefix>-check-a|b|c`; Lease `agent` in `<prefix>-state`; in `<prefix>-closures` the claim, Deployment and Service `closure-store` (read port 8080, write port 8081), Secret `closure-store-key` and a Job `prepare-<hash>` per preparation with a Secret `prepare-<hash>` it owns (`token`); the init container `closure` of every application pod, and `volumes` of one that mounts a volume; in `<prefix>-app-<release>` a claim `volume-<hash>` per volume (annotation `deploy.telo.run/volume`, its instances mounting its `files/`), the storage offering `claim`, a Job `copy-<hash>` per step of a volume copy with a Secret `copy-<hash>` it owns (`token`), its pod labelled `deploy.telo.run/role: copy` and `deploy.telo.run/copy`, and the NetworkPolicy `copies` (a copy pod reaches the agent's relay alone); in `<prefix>-session-<id>` (label `deploy.telo.run/role: session`) the claim `storage`, the pod `front` (role `session-front`), a pod `app-<name>` per app and `agent` for the session agent (role `session-slot`, label `deploy.telo.run/slot`, init container `supervisor` placing `/runtime/supervisor`) and session containers' pods (role `session-container`); in `<prefix>-edge` Deployment, Service and Secret `router` (pods `deploy.telo.run/role: router`, the Secret's key `token`, the pod-template annotation `deploy.telo.run/router` naming the router build's SHA-256, the NetworkPolicy `router`) and the wildcard route object `router` leading `*.<default base domain>` to Service `router`; the agent's image holds `/telo-router`; Service `<helm release>-relay` in the chart's namespace (config `kubernetes.relayService`), which also serves each session's container engine to its app slot pods (`TELO_HOST_CONTAINER_ENGINE_URL=tcp://<its ClusterIP>:<its port>`); pod label `deploy.telo.run/role: agent` on the agent's pod; ClusterRoles `<helm release>-cluster` (bound by the chart) and `<helm release>-namespace` (bound by the agent alone); RoleBinding `agent` in each namespace the agent makes; a NetworkPolicy on the agent's pod admitting the relay port from preparation pods, from copy pods of environment namespaces and from slot pods (`deploy.telo.run/role: session-slot`) of session namespaces alone; `ValidatingAdmissionPolicy` `<helm release>-confinement`; annotations `deploy.telo.run/applied-hash`, and `deploy.telo.run/image` and `deploy.telo.run/release` on the agent's pod template; target checks `cluster_version`, `cluster_rights`, `cluster_network_policy`, `cluster_closure_storage`.
- Control plane: `/agent/install.sh` and `/agent/download/{file}`, frozen across agent generations; enrollment commands `systemd` and `kubernetes` beside `docker`, printed by `telo deploy targets enroll`.
- Control plane: Studio's web build at `/`, and `/config.json` (`controlPlaneUrl` its own address, `accountsUrl` null); the runner protocol at `/runner/v1/…`.
- Build variable `TELO_CONTROL_PLANE_STUDIO`: the directory of Studio's web build a control-plane build (its image, `telo-studio-server`) embeds; without it `/` answers a 404 page saying so. The image builds it itself, in a stage of its own Dockerfile from the Studio sources its context admits, so its digest covers the Studio it serves; `telo-studio-server`'s release build sets it to the Studio build of its release commit.
- Agent protocol: facts member `publicListener` (`{ scheme: "https" | "http", port }`, read closed) and the feature word `publicListener`; an agent that leaves it out is `https` on 443. Every address of a target — sessions' origins and port URLs, environments' addresses, share URL templates, the forwards listing — is `<scheme>://<host>` plus `:<port>` unless it is the scheme's own.
- Agent `config.yaml` member `proxy.behind.publicListener` (`{ scheme, port }`, `https` on 443 where left out): where the operator's proxy answers the public.
- Control plane: `/.well-known/oauth-authorization-server`, `/oauth/authorize`, `/oauth/token`, `/oauth/revoke` (RFC 7009), `/oauth/device/code` (RFC 8628), `/oauth/jwks`, `/oauth/callback` (the IdP's redirect), `/sign-in` and its `invite`, `code`, `user_code` and `request` parameters.
- Host command `telo-control-plane labels reserve [<label>…] [--input <file|->]` (the host script takes `--input <file>` and pipes it in as `--input -`): holds each label, one per line of the input, as a minted one is, so no environment, session, share or edge host is ever made of it; safe to run again. Audit action `label.reserved`, one entry per write that held a new label, metadata `{ count }`.
- Host commands `telo-control-plane users add <email> --role <role> [--project <id>] [--stage <id>]`, `users list|remove <email>|reset <email>`; `telo-control-plane identity-provider set --issuer <url> --client-id <id> --client-secret-file <path>`, `identity-provider show|unset`; `telo-control-plane origins add|remove <origin>`, `origins list`; `telo-control-plane relay [--address <ip>] [--port <port>] [--target <target>]` (the share relay: listens at `127.0.0.1` port `8095` and serves the machine's own target unless told otherwise; waits for `serve` to bring the store to its schema, refuses a newer one, an unspecified address and a target that does not exist).
- Compose service `relay` in the control plane's install.
- `TELO_CONTROL_PLANE_SESSION_AGENT_FILE` (keys `name`, `title`, `description`, `port`, `portEnv`, `tokenEnv`, `source`, `env`, `secrets`) and `TELO_CONTROL_PLANE_SESSION_AGENT_SECRET_<NAME>`: the co-resident session agent, a module reference.
- `TELO_CONTROL_PLANE_MAX_SESSIONS_PER_OWNER`: an optional cap on one owner's running sessions.
- Deploy protocol: `Target.sessions` (`{ max, running }`) and `UpdateTarget.sessions` (`{ max }`) under feature `sessions`; `Target.isolated`; target capabilities `sessions` (outcome `sessions_unavailable`), `desktopHost` (outcome `desktop_host_unavailable`) and `machinePorts` (whether a need with no base domain is given a port of the machine: unavailable on kubernetes, "A cluster answers hosts only: give the target a base domain.", and behind the operator's own proxy. Where it is unavailable, a need with no base domain is unaddressed with that capability's message, and a deployment that needs it fails `routing_unavailable`, its detail naming both steps — give the target a base domain, then deploy again. Once the target has a base domain, `listAddresses` shows each such need's host at once, as the address the next deployment is given, never as routed; that next deployment runs with it. The control plane never retries a failed deployment); `Discovery.runner` (the runner protocol's address).
- `telo deploy targets update <target> --max-sessions <n>`; `telo deploy trusts add oidc --no-projects` (a grant of no project, `projects: []`).
- Runner protocol: `sessionUrl` and `sessionFeatures` on the `running` status; `GET /v1/sessions/:id/apps/:app/debug` at that origin; refusals `409 session_target_missing` and `409 session_target_unavailable`.
- Studio: **Deploy to…**, the **Deployments** tab (`ViewId` `deployments`), **Remove local data…**, the desktop shell's `control-planes.json` (members `address`, `title`, `ca`), and `/config.json` member `controlPlaneUrl`.
- `docs/deploy/machines.md`, `docs/deploy/kubernetes.md`.
- Agent protocol: a forward's and `facts.edge`'s `https` URL with `ca` null, verified by the public roots (a cluster's routing layer).
- Agent protocol: desired-state member `edgeHost` (`<label>.<default base domain>`, the label minted once per target from `labels`), left out where the target has no default base domain; a cluster's `facts.edge` is `https://<edgeHost>`.
- Kubernetes objects of forwards: namespace `<prefix>-edge`, holding Deployment and Service `proxy` (the pinned Caddy) and the route objects (Ingress or HTTPRoute, named `proxy-…`) leading each forwarded host and `edgeHost` to it.
- Deploy protocol: target capability `shares` (whether a target routes the hosts of shared runs to a share relay), outcome `shares_unavailable`.
- Agent protocol: the desired item `share` (`{ shareId, generation, hosts, upstream }`, removal kind `share`), observed `shares` (each host's router state) and the feature word `shares`.
- `TELO_CONTROL_PLANE_MAX_CONNECTED_SHARES_PER_OWNER` (unset: `maxPerOwner`) and `TELO_CONTROL_PLANE_MAX_SHARE_BYTES_PER_SECOND` (unset: no shaping).
- Runner protocol: refusal `409 share_target_unavailable`.
- Runner protocol: `agentStatus` on the `running` status (`{ state: starting | available | unavailable, restarts, code?, reason?, ended? }`, present exactly when the session names an agent), the schema shape `AgentStatus` and its codes `agent_port_conflict`, `agent_runtime_unavailable`, `agent_start_failed`, `agent_exited`, `agent_unanswered`; `agent` on that status present exactly while `agentStatus.state` is `available`.
- Front protocol generation 2: `desired.agent.port`, and the `agent` event's states `available` and `unavailable { reason }`.
- Agent protocol: `ObservedSession.agent` (`{ code, reason }`, `agent_runtime_unavailable` or `agent_start_failed`).
- Kubernetes: the NetworkPolicy `agent` of a session's namespace, admitting its front to the session agent's port in the agent's slot.
- Share tunnel generation 2, subprotocol `telo-share-2`: `tunnelUrl` `wss://<shareId>.<base domain>/v1/shares/<shareId>/tunnel` (a host naming another share than the path closes `4404`); an upgrade whose DPoP proof carries no nonce that holds is answered `401` with `DPoP error="use_dpop_nonce"` and `DPoP-Nonce` before switching, the client upgrading again once with it; each `ports` entry is `{ name, port, hosts }`, `hosts` the secondary hosts `<label>--<port>-<shareId>.<base domain>` announced for the port, any other host or past 64 hosts per share closing `4400`.
- Chart `oci://ghcr.io/telorun/charts/telo-control-plane` (the `apps/control-plane` unit's `helm` anchor), carrying the `telo-agent` chart of the same release as `agent.*` (condition `agent.enabled`, default `true`; bundle defaults `update: manual`, `enrollment.existingSecret: "{{ .Release.Name }}-enrollment"`, `controlPlane.upstream: "http://{{ .Release.Name }}-control-plane.{{ .Release.Namespace }}.svc:8080"`). Values `baseDomain`, `controlPlane.host`, `studio.{enabled,host}`, `image.{repository,tag,digest,pullPolicy,pullSecrets}`, `replicas`, `database.{existingSecret,existingSecretKey}`, `encryptionKey.{existingSecret,existingSecretKey}`, `blobs.{url,existingSecret}`, `backups.url`, `persistence.{storageClass,size}`, `trustedProxies`, `sessions.maxPerOwner`, `shares.{maxConnectedPerOwner,maxBytesPerSecond}`, `packageUpstream`, `sessionAgent.{definition,existingSecret}`, `resources`, `nodeSelector`, `tolerations`.
- Kubernetes objects of `telo-control-plane`: Deployment, Service (ports 80 and 8080), ServiceAccount, Role and NetworkPolicy `<release>-control-plane`; containers `control-plane`, `relay` and `enrollment`; claim `<release>-control-plane-state` (kept by `helm uninstall`); Secret `<release>-enrollment` (key `token`, annotation `deploy.telo.run/token-written-at`); the agent's route objects `control-plane-…` in the release namespace, one per `controlPlaneHosts` entry, their health in `facts.details.controlPlaneRoutes`.
- `TELO_CONTROL_PLANE_LOCAL_TARGET`, `TELO_CONTROL_PLANE_LOCAL_TARGET_BASE_DOMAIN`, `TELO_CONTROL_PLANE_STUDIO_ENABLED`, `TELO_CONTROL_PLANE_STUDIO_URL`; start refusal `studio_url_unserved`; `origins list` label `(this control plane's Studio)`.
- Agent protocol: desired-state member and feature word `controlPlaneHosts`.
- The hidden agent step `enrollment-secret --file <path> --secret <name>`.
- Studio's workspace menu **Run on** (**This computer**, each control plane by its name, **Edit only**), **Add server…** and the **Agent** toggle; `localStorage` `telo-studio:session:v2:<workspaceKey>` (`{ mode, workspace, controlPlane: { local: true } | { address }, sessionId?, resume? }`); `VITE_TELO_CONTROL_PLANE_URL`.
- The desktop shell's `control-planes.json`, seeded with `{ "address": "https://cp.telo.run", "title": <its name>, "ca": null }` when the shell creates it.
- `TELO_CONTROL_PLANE_NAME` and the chart value `name`: what the control plane is called in discovery's `name` and the runner capabilities' `displayName` (its host where unset).
- `/oauth/authorize` forwards straight to the identity provider while one is set, no account signs in with a password and no sign-in code waits to be redeemed.
- The public control plane `https://cp.telo.run` (try-Telo only, short-lived), its apps at `*.telorun.dev`, and `telorun.dev` in the Public Suffix List.

**Changed**

- Instances run as their workload's own uid instead of uid 1000, on every machine driver. A volume changes owner only while nothing mounts it: the first rollout after the upgrade of an app whose volume is still 1000's is a handover, never an overlap — the old instances drain and end, the volume is given to the environment's uid, and the next version starts, requests waiting at the edge meanwhile. An instance made while another instance of the same version still mounts a volume runs as that volume's owner, and one made where nothing else mounts it gets the volume given to the environment's uid first; recreating an instance of the same version is never a handover.
- Of the machine's own programs only root and the edge's user (65530) reach an application's addresses.
- `telo-deploy-agent` → `telo-agent`; `packages/deploy-agent-protocol` → `packages/agent-protocol`; `apps/deploy-agent` → `apps/agent`. Also `/agent/v1/deploy-agent.sh` → `/agent/docker.sh` (frozen across generations), `/agent/v1/images/deploy-agent` → a file under `/agent/download/{file}`, `TELO_DEPLOY_AGENT_{CONFIG,TOKEN,TOKEN_FILE}` → `TELO_AGENT_{CONFIG,TOKEN,TOKEN_FILE}`, `/etc/telo-deploy-agent/config.yaml` → `/etc/telo-agent/config.yaml`, and the Compose service `deploy-agent` → `agent`.
- A target is one enrolled machine or cluster, and runs both deployed environments and editor sessions.
- An agent with no identity and no driver named is `driver_required`; the Compose file names `docker`.
- The control plane's discovery advertises `oauth` with itself as `issuer`, then `sign-in-code`. `/sign-in` accepts a `tsc_` code.
- `telo deploy trusts add oidc` trusts also provision accounts at sign-in.
- `telo run` and the Rust kernel resolve `localhost` and `*.localhost` to loopback themselves (RFC 6761), never asking the OS resolver.
- The co-resident agent's settings move from the runners' agent file (`AGENT_CONFIG_FILE`) to the control plane: `moduleRef` → `source`, `secretEnv` → `secrets`, and `image`, `pullPolicy` and `resources` are gone.
- Runner protocol:
  - `PUT /v1/sessions/:id/agent` answers `202` while an app declares the agent's port or its telo cannot be had, and the name a session already names starts that agent afresh (a new token, no app run ended); `PUT /v1/sessions/:id/apps` takes an app declaring the agent's port, which wins.
  - `sessionUrl` and an endpoint's `url` may carry a port, and are `http://<id>.localhost:<port>` on a loopback edge; a session origin's token audience and DPoP `htu` carry that port, `http` only for a host of the client's own computer.
  - `debug` events leave the session event stream.
  - `POST /v1/sessions/:id/workspace`, `POST /v1/sessions/:id/io-tickets` and `GET /v1/sessions/:id/io` are served at `sessionUrl`, under an access token whose audience is that origin.
  - A session is owned by an account of the control plane, not by a foreign issuer's `(iss, sub)`.
  - `429 too_many_sessions` counts one owner's running sessions across every target.
  - A port mapping carries a required `env`: the variable its port number is supplied through.
  - `features.io` is `["tty","streams"]` on every control plane and OS.
  - A share's id is 12 of `a-z` and `0-9`; an unknown, deleted or another owner's share is `404 not_found`.
- `packages/runner-core` → `packages/sessions`, a Rust library; the session supervisor is no longer telo-agnostic.
- Agent protocol: a control plane serves one agent generation; an agent answered `404 feature_unsupported` updates itself from `/agent/download/{file}`.
- Studio desktop's sidecar is `telo-studio-server`. The `local-cli` adapter runs it, and the server it talks to is that process.
- `accountsUrl: null` in `/config.json` means no products menu.
- Agent protocol: the observed environment state `finished` (its deployment ended by itself with status 0, and the target starts it again only as another deployment), and the feature word `desktopHost`, which the control plane answers and an agent waits for before sending `finished`.
- Deploy protocol: `Environment.suspendedReason` (`requested`, `restored`, `finished`; null exactly when `suspended` is false), the §8.1 row for resume of an environment its target reports `finished` (trigger `resume`, values as recorded), `recorded_value_erased` among `resume`'s refusals, and the label "closed by the user" in Studio's Deployments tab and `telo deploy status` (`stages[].suspended`).
- `docs/deploy/overview.md` is rewritten around three ways to run. Also updated: `docs/deploy/self-hosting.md`, `docs/deploy/production.md` § Kubernetes, `docs/build/studio.md`, `docs/guides/vs-low-code.md`, `kernel/specs/desktop-host.md`, the teams page.
- Agent `config.yaml` member `controlPlane` → `{ upstream }` (a Unix socket's path or `http://<host>:<port>`); `host` is removed, the hosts coming from `controlPlaneHosts`.
- `scripts/agent-chart-e2e.mjs` → `scripts/chart-e2e.mjs`; the `e2e.yml` job `agent-chart` → `charts`.
- The share default is `https://cp.telo.run`, skipping an account sign-in to a loopback address (`localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`).
- Studio's **Sign In** signs in to the open workspace's control plane; Telo Cloud's sign-in is only at Cloud's entry points. One Sign In button in the top bar.
- "Only on this device" is **Edit only**; the first open takes the build's default without asking.
- **Deploy to…** lists only control planes whose `access` lets the caller deploy.
- `studio.telo.run`'s `/config.json` names `https://cp.telo.run`.
- `docs/deploy/overview.md` names `cp.telo.run` as the place to try things, and Telo Cloud as the place to keep apps up.

**Removed**

- `telo-host-runner` and `@telorun/host-runner`.
- The TypeScript `@telorun/runner-core`, and the workspace Telo app each session ran to serve its files.
- The docker runner's image, and the k8s runner's image with its chart `oci://ghcr.io/telorun/charts/k8s-runner`.
- Every `RUNNER_*`, `AGENT_*` and `SESSION_*` variable those runners read.
- The root `docker-compose.yml` `runner` service.
- Studio's `local-docker` adapter.
- The agent protocol's promise that a control plane serves generation N−1 for 180 days.
- "Telo Cloud is planned", and the deploy docs' "`apps/k8s-runner` is something else" note.
- Runner protocol: refusal `share_not_found`.
- Runner protocol: the refusal `400 agent_port_conflict`, and the create-time `progress` notice of an agent left out beside an app declaring its port.
- `docs/deploy/kubernetes.md`: "Forwards to another target: each is refused".
- Share tunnel generation 1, subprotocol `telo-share-1`.
- The runners' share variables `RUNNER_SHARES`, `RUNNER_ROLE`, `RUNNER_MAX_SHARES_PER_OWNER`, `RUNNER_MAX_CONNECTED_SHARES`, `RUNNER_MAX_CONNECTED_SHARES_PER_OWNER`, `RUNNER_MAX_SHARE_BYTES_PER_SECOND`, `RUNNER_MAX_SHARE_CONCURRENT_REQUESTS` and `RUNNER_SHARE_RETENTION_SECONDS`.
- The hidden `telo-control-plane targets create-local`.
- `runner.telo.run`.
- Studio's Run settings, the saved `runners` and `activeRunnerId`, the seeded `telo-cloud`, `page-control-plane` and `local-cli` runners, `VITE_TELO_RUNNER_URL`, the first-open mode dialog, the top bar's "Control planes" menu, `telo-studio:session:v1:` (migrated), resume secrets (the entry and the OS credential store's), IndexedDB `telo-studio` / `runner-dpop-key`, `POST /api/session/runner-token` and the shell's `runner_token`.
- Runner protocol: the resume-secret credential (`Authorization: Bearer <secret>` for a session), `resumeSecret` in the create answer, `POST /v1/sessions/:id/owner`, `resume_secret_on_create` and `identity_required`.

## Impact

**Performance**: none on kernel, CEL or init paths; resolving `*.localhost` in-process is cheaper than asking the OS. A Run is one store write and one long-poll wake of the target's agent (in-process inside `telo-studio-server`); interactive bytes go edge → session, so neither the control plane nor the agent carries load that grows with terminal output. The Kubernetes driver writes only on drift, and no session event reloads a Caddy edge: session hosts are looked up per request in `telo-router`'s table. A session no longer runs a kernel process to serve its files.

**Complexity**: large. Kept working afterwards: one agent with four drivers (docker, systemd, kubernetes, host) and two workload kinds; the session model in Rust in three places (directory in the control plane; a front in the session supervisor on three OSes that serves the workspace natively, ptys through openpty and ConPTY, and an N/N−1 window to the agent; substrate in the agent); `telo-router` and its table; the host driver's port allocator; an OAuth authorization server with a password store and OIDC federation, and the desktop shell's refresh-token holder; a platform seam so both libraries build on Windows and macOS; OS process containment in one crate (a Job Object per child; a process group per child and a keeper per owner); native Caddy pinned for six platforms; a ~35-value chart installed in CI; Studio's deploy screens; the host driver's desktop-app rules; one RFC 6761 rule in both kernels; front generation 2 (session agent); vector sets for the workspace, the front protocol per generation and the frozen agent routes. Removed: the TypeScript runner-core, the workspace Telo app, three runners and the k8s runner's chart.

## Solution

### Three ways to run a Telo app

1. **Run it yourself.** `telo run`, as the npm CLI, the `telorun/node` image, a `telo package` binary (desktop apps included) or the Lambda bootstrap, under whatever supervisor you already have. Unchanged.
2. **Deploy it.** `telo deploy` to a control plane: local (`telo-studio-server`), an org's, or Telo Cloud.
3. **Studio.** Edit, run and deploy:
   - on your computer with one command;
   - on the web, against an org's control plane.

`App.Instance` and the desktop host stay as they are: one is a resource inside a manifest, the other a packaging target, and neither hosts anything.

Every component of the stack this plan adds or renames — `telo-studio-server`, the control plane, the agent and its chart, the Rust session model and supervisor, Studio and its shell, the install scripts — is under the Sustainable Use licence. What it adds to the MIT protocol packages (deploy protocol, runner protocol) is contract text with no dependency on stack code, and the kernel's `*.localhost` rule is generic runtime behaviour.

### One agent, two workload kinds

The deploy agent becomes **the agent** (`telo-agent`), the only component that starts, isolates, routes and supplies host values to a Telo process. A workload kind is registered into its generic machinery (instances, drivers, edge, volumes, host values, adoption, teardown, self-update). That machinery names no kind. There are two kinds:

- **environment**: a pinned version with rollouts, as today;
- **session**: a mutable workspace whose apps run under `telo run --watch --inspect`. It has a terminal, a debug stream and idle suspension.

| Driver | Where | Environments | Sessions |
| --- | --- | --- | --- |
| `docker` | Linux machine | containers, as today | a workspace container holding the session front, one container per app driven by the session supervisor, and one for the optional session agent (a slot the front supervises); same network isolation and packet filter as environments |
| `systemd` | Linux machine without Docker | transient units with a user and network namespace each, `ProtectSystem=strict`, `NoNewPrivileges`, no capabilities, `@system-service`, nftables admitting only the edge, `CPUQuota` / `MemoryMax` / `TasksMax=512`, a 100 MiB journal namespace | one `telo-session-*` unit per session, isolated the same way, its processes, the session agent included, owned by the session supervisor |
| `kubernetes` | cluster, installed by the `telo-agent` chart | a namespace per application under the `restricted` standard; Deployment with `maxUnavailable: 0`, or a StatefulSet where no overlap is allowed | a namespace per session; one claim, a front pod, a pod per app and one for the optional session agent in their runtimes' images on the claim's node, session containers as pods beside them; the agent is the only holder of cluster rights |
| `host` | inside `telo-studio-server` only | processes running as the current user, on loopback, in the user's graphical session, each on ports the driver allocates, each in a Job Object of its own on Windows and a process group of its own on Linux and macOS, ended by a keeper process (`telo-studio-server keep-children`) when the server ends however it ends | the same, the session agent a process the front supervises; the session supervisor is a child process and owns the session's process groups, ended by its own keeper (its executable re-run with `keep-children`) when it ends however it ends (Job Objects nested in its own on Windows) |

**Host driver ports.** The host driver shares one loopback namespace across sessions, overlapping rollout versions and the user's own processes, so it allocates every loopback port its workloads listen on from one allocator: each declared port, the health listener, each front and each inspect listener. A declared port's number is supplied through its `env:` — from the closure contract for an environment, from the port mapping's `env` for a session app. Allocations are kept in the ledger for the life of the version or session app, checked free before every start, and reallocated when a foreign process holds one. A port added to a manifest during a live run is supplied at the app's next Run. The other drivers keep supplying the declared numbers, since each instance has its own network namespace.

**Session routing.** Every Caddy edge (docker, systemd, host) holds one static `*.<base domain>` route after every environment route, leading to `telo-router`. The agent pushes it a host-to-upstream table — whole on connect and on every change — mapping each `sessionUrl` host to its front and each port host to its app's port. A host with no route is `404 host_unrouted`. `telo-router` terminates no TLS and listens on no public address; it is replaced only when its own build changes (by digest). In a cluster, session and share hosts reach `telo-router` running as Deployment, Service and Secret `router` in `<prefix>-edge` (two replicas, `maxUnavailable: 0`, the agent's image carrying `telo-router`, controlled over TCP behind `TELO_ROUTER_CONTROL_TOKEN`), the agent handing the whole table to every router pod; one routing object for `*.<default base domain>` leads to Service `router` with one TLS entry, and a session writes no route object of its own.

The systemd driver needs systemd 252+, cgroup v2, glibc, amd64 or arm64, `iproute2`, nftables and root. It refuses `pkg:npm` controllers (naming the kind), musl and running in a container. Caddy runs as `telo-edge@.service` where something is routed.

The Kubernetes driver:

- applies objects server-side under field manager `telo-agent`, pruned by label, only when an object's desired hash differs from its `deploy.telo.run/applied-hash` annotation or a watch reports drift or deletion; a watch that starts again lists what it watches and applies what drifted meanwhile;
- keeps its ledger, and later its own state, in `<prefix>-state` (made by the agent, outliving `helm uninstall`): each document is one mutable pointer Secret holding it inline where it fits, otherwise the digests of immutable content Secrets named by digest. A write creates the content first and commits with one pointer update preconditioned on `resourceVersion`, so a stale writer fails there. Content no pointer names is collected after each commit and at start;
- prepares closures in a Job with no agent credential, into a store in `<prefix>-closures` that outlives `helm uninstall`;
- refuses to schedule into a network that does not enforce policies, which `check` proves with real connections (`cluster_network_policy`);
- needs Kubernetes 1.30+ and Linux nodes.

Routing is the k8s runner's seam, carried over:

- `routing.mode` is `auto` (default), `ingress`, `gateway` or `none`.
- `auto` resolves on what is configured (a named Gateway, then an IngressClass) before what is installed. Two usable layers with nothing configured refuses at boot.
- `http` ports are routed by both layers; `https` and `grpc` ports only by Ingress.
- Route health is reported apart from reachability.
- Forwards, as source: the agent runs the pinned Caddy as Deployment and Service `proxy` in `<prefix>-edge`, configured by the same configuration code as a machine's edge, and the routing layer leads each forwarded address there. The proxy verifies the peer edge by its `ca`, answers a believed peer locally (`forwarded_here`), and reads the client address from the routing layer's `X-Forwarded-For`, trusting the routing data plane; `Driver::forward` says `forwarding` or `refused` as on a machine.
- Forwards, as destination: the control plane mints each target a label once from `labels` (kept for good, so no environment, session or share host is ever it) and sends `edgeHost` = `<label>.<default base domain>` to every agent whose target has a default base domain; a new `edgeHost` makes it send each present forward to that target again with the destination's new `facts.edge`. The driver routes `edgeHost` to `proxy` through whichever routing layer is in force, with the certificate rules of environment hosts, and states `facts.edge` = `{ url: "https://<edgeHost>", ca }` (`ca` the `certificates.internalIssuer` authority where it certifies the host, null otherwise) only once that route is in force and `/.well-known/telo-peer-address` answers through it; `routing.mode: none` or no base domain is `facts.edge` null. Forwarded requests reach the environment's own host routes as any client's do, and a move back while the peer still forwards does not loop. The operator sets nothing for forwards.

Session containers (the Docker Engine API subset a session's workload uses through `Docker.Engine`) are served by the agent on the docker and kubernetes drivers, with the same whitelist, ceiling and scoping. The systemd and host drivers do not offer them, and a session there advertises no engine.

`enroll` lists the drivers with what it found, asks for the token last (there is no `--token` flag), and with `--driver` and `--token-file` asks nothing. The token already carries the control plane's address and CA fingerprint.

A machine enrolled with a token carrying `ca` issues its edge certificates for domains no public authority vouches for from an intermediate of its own key that the control plane's own authority signs, name-constrained to the target's base domains (never an address, nor the control plane's host where it lies at or below one), 7 days, signed again 5 days before its end and on a base-domain change; no other target may hold the control plane's host as a base domain. No certificate an edge issues from an authority it holds is a wildcard: each host of a family, a session host among them, gets its own at its first handshake, a session host only while its session is served there. An authority set with `ca set` has no key in the store and signs none, which `ca set` says, and such a target reports `sessions` unavailable.

- Only Docker is usable in a container, and only Kubernetes in a pod.
- One enrollment per machine: another driver is a new target, after `teardown`. `--replace` drops this machine's identity and enrolls as the new token's target.
- An agent enrolled before this change upgrades in place and is a `docker` one.

`install.sh` verifies downloads, runs `enroll`, and writes `telo-agent.service` only after it succeeds. Running it again upgrades. On musl, or without systemd, it prints the `docker.sh` line.

A control plane serves one agent generation. `/agent/install.sh`, `/agent/docker.sh` and `/agent/download/{file}` sit outside every generation and stay readable by every agent: an agent answered `404 feature_unsupported` at its generation's path fetches its successor from `/agent/download/{file}`, verifies it and replaces itself; one set to manual update shows as unsupported until its operator re-runs the install line.

Before, enrolling printed one Docker line and the agent read `TELO_DEPLOY_AGENT_*`:

```sh
$ telo deploy targets enroll eu-1 --base-domain eu.example.com
Run on eu-1 within 15 minutes:
  curl -fsSL https://telo.apps.example.com/agent/v1/deploy-agent.sh -o deploy-agent.sh && echo '67153855902020c14c82432d247cafa0299bb0694ff8cdae4cfd1c31b0c3ce20  deploy-agent.sh' | sha256sum -c - && sudo sh deploy-agent.sh
Enrollment token (shown once): tet_eyJhZGRyZXNzIjoiaHR0cHM6Ly90ZWxvLmFwcHMuZXhhbXBsZS5jb20iLCJzZWNyZXQiOiJQcTNMbThOdjJYcjZUdzFLeTlCYzRIZDdGZzBKczVaYTNVZThJbzJSdCJ9

# the agent's environment
TELO_DEPLOY_AGENT_TOKEN_FILE=/etc/telo-deploy-agent/token
TELO_DEPLOY_AGENT_CONFIG=/etc/telo-deploy-agent/config.yaml
```

After:

```sh
# on your computer, signed in to the org's control plane
$ telo deploy targets enroll eu-1 --base-domain eu.example.com
Target eu-1 awaits its agent. Run one of these on the machine within 15 minutes:

  docker      curl -fsSL https://telo.apps.example.com/agent/docker.sh -o docker.sh && echo '67153855902020c14c82432d247cafa0299bb0694ff8cdae4cfd1c31b0c3ce20  docker.sh' | sha256sum -c - && sudo sh docker.sh
  systemd     curl -fsSL https://telo.apps.example.com/agent/install.sh -o install.sh && echo '2871055264028d1975b10f33ed1366066be27837c5b53e2b87473ed482d31c2f  install.sh' | sha256sum -c - && sudo sh install.sh
  kubernetes  kubectl create namespace telo-agent && kubectl -n telo-agent create secret generic telo-agent-enrollment --from-file=token=/dev/stdin && helm install telo-agent oci://ghcr.io/telorun/charts/telo-agent --version 0.144.0 --namespace telo-agent --set enrollment.existingSecret=telo-agent-enrollment

Enrollment token (shown once): tet_eyJhZGRyZXNzIjoiaHR0cHM6Ly90ZWxvLmFwcHMuZXhhbXBsZS5jb20iLCJzZWNyZXQiOiJQcTNMbThOdjJYcjZUdzFLeTlCYzRIZDdGZzBKczVaYTNVZThJbzJSdCJ9

# on eu-1, a Debian machine without Docker, behind the org's load balancer
$ curl -fsSL https://telo.apps.example.com/agent/install.sh -o install.sh && echo '2871055264028d1975b10f33ed1366066be27837c5b53e2b87473ed482d31c2f  install.sh' | sha256sum -c - && sudo sh install.sh --behind-proxy=127.0.0.1:8080 --trusted-proxies 192.0.2.7/32
install.sh: OK
Verified telo-agent 0.144.0 (linux-amd64), caddy 2.10.0, lego 4.25.2
Drivers on eu-1:
  docker    unavailable  no Docker Engine at /var/run/docker.sock
  systemd   usable       systemd 255, cgroup v2, nftables 1.0.9
Driver [systemd]:
Enrollment token (hidden):
Enrolled as eu-1 at https://telo.apps.example.com with driver systemd.
Started telo-agent.service; the edge listens on 127.0.0.1:8080 for 192.0.2.7/32.

# the same machine, scripted, and the refusals
$ sudo telo-agent enroll --driver docker --token-file /root/eu-1.tet
error driver_unavailable: docker is not usable here: no Docker Engine at /var/run/docker.sock. Usable: systemd.
$ sudo telo-agent enroll --driver systemd --token-file /root/eu-1.tet
error enrollment_exists: this machine is enrolled as eu-1 (systemd). Run `telo-agent teardown` first, or pass --replace to enroll as the new token's target.
$ echo 'TELO_AGENT_DRIVER=docker' | sudo tee -a /etc/telo-agent/agent.env && sudo systemctl restart telo-agent
$ journalctl -u telo-agent -n 1 -o cat
error driver_mismatch: TELO_AGENT_DRIVER names docker, but eu-1 is enrolled with systemd. Another driver is a new target: run `telo-agent teardown`, then enroll again.

# a Compose agent started with no identity and no driver
$ docker compose up agent
agent-1  | error driver_required: no identity and no driver named. Set TELO_AGENT_DRIVER=docker, the only driver usable in a container, or run `telo-agent enroll`.

# removing it
$ sudo sh install.sh --uninstall --purge
Removed telo-agent.service, telo-edge@.service, 3 app units, 1 session unit, 1 router unit, /var/lib/telo-agent and /etc/telo-agent.

# re-enrolling the same machine as another target, same driver
$ sudo telo-agent enroll --driver systemd --token-file /root/eu-2.tet --replace
Left eu-1 (its control plane removes what it put here) and enrolled as eu-2 at https://telo.apps.example.com with driver systemd.
```

`/etc/telo-agent/agent.env` after that enrollment:

```sh
TELO_AGENT_DRIVER=systemd
TELO_AGENT_CONFIG=/etc/telo-agent/config.yaml
TELO_AGENT_TOKEN_FILE=/etc/telo-agent/token
```

Chart values for a cluster with only a Gateway, and for one with only an IngressClass:

```yaml
# values-gateway.yaml
enrollment: { existingSecret: telo-agent-enrollment }
namespacePrefix: telo
instances: { architecture: amd64, nodeSelector: { pool: apps }, tolerations: [{ key: dedicated, value: apps, effect: NoSchedule }], runtimeClassName: gvisor }
routing: { mode: auto }
gateway: { name: public, namespace: gateway-system, dataPlaneNamespaces: [gateway-system] }
certificates: { dns01Issuer: letsencrypt-dns, internalIssuer: telo-internal-ca }
storage: { storageClass: standard-rwo }
closures: { storageClass: standard-rwx, size: 50Gi, accessMode: ReadWriteMany }
network: { egressExcept: [10.0.0.0/8, 169.254.169.254/32] }
limits: { memoryMiB: 65536, instance: { cpuMillicores: 2000 }, preparation: { timeoutSeconds: 900, memoryMiB: 1536, cpuMillicores: 2000 }, grants: [prepare] }
sessions:
  storageClass: standard-rwo
  size: 10Gi
  resources: { memoryMiB: 2048, cpuMillicores: 1000 }
  user: { uid: 1000, gid: 1000 }
  containers: { max: 4 }
```

```yaml
# values-ingress.yaml
enrollment: { existingSecret: telo-agent-enrollment }
namespacePrefix: telo
routing: { mode: auto, ingressClassName: nginx, ingressTlsSecret: telo-wildcard }
certificates: { external: true }
storage: { storageClass: gp3 }
closures: { storageClass: efs, size: 50Gi, accessMode: ReadWriteMany }
```

```sh
# values-ingress.yaml on a cluster that also has Gateway API installed, without ingressClassName
$ kubectl -n telo-agent logs deploy/telo-agent | tail -1
error: routing.mode auto found two usable layers, IngressClass nginx and Gateway API, and neither is configured. Set routing.mode, gateway.name or routing.ingressClassName.

# a cluster whose CNI does not enforce NetworkPolicy
$ telo deploy targets test k8s-1
k8s-1  kubernetes  failing
  cluster_version          ok      v1.31.2
  cluster_rights           ok      confined by telo-agent-confinement
  cluster_network_policy   failed  a pod in telo-check-b reached telo-check-a across a deny-all policy; this cluster's network does not enforce policies. Install a CNI that does (Calico, Cilium) — nothing is scheduled until then.
  cluster_closure_storage  ok      standard-rwx, ReadWriteMany
```

### The control plane serves sessions

The session model moves from TypeScript into a Rust library (`packages/sessions`) in three parts:

- **Directory** — linked by the control plane: session records in the control plane store under its leases, ownership, app sets, suspension and retention, run requests as desired state keyed by `runId`, run outcomes from agent reports, open-URL classification, shares and placement.
- **Front** — a role of the session supervisor, one per session inside its workload: the workspace container (docker), the session pod (kubernetes), the `telo-session-*` unit (systemd) or a child process (host). It verifies access tokens, mints byte-channel tickets, admits origins, serves each app's byte channel (`tty` through openpty or ConPTY, or `streams`, on every OS) and its debug stream, owns the session's processes, and projects runs from the kernel debug stream. It serves the workspace itself — content-hash tree, change-set sync and file reads over the session directory, with no-follow walks — pinned by a vector set in the runner protocol, so a session runs no kernel process to serve its files. It passes the agent only projected events and raw open-URL requests. The supervisor executable now knows `telo run` and the kernel's lifecycle events, but still links no telo runtime and stays static.
- **Substrate** — linked by the agent: creating, routing, suspending and adopting the session's workload, the session-container engine, and relaying events to the control plane.

No agent restart touches a run, and the agent's per-session cost is one small control connection.

**Versions.** The agent speaks the front protocol generation of its own release and the one before. A front lives at most 6 h (the running limit, counted from the workload's creation as recorded in the store), so after any one agent update every live front keeps its runs. A front two generations behind is suspended at adoption: its runs end, its workspace stays, and resume builds a current one. A front announces its generation and features to the agent; the `running` status carries them as `sessionFeatures`, and Studio uses a route at `sessionUrl` only when that list names it. Front routes change only additively within `/v1`.

The control plane serves the `/v1` runner protocol at `/runner/v1/…`, and its discovery names that address in `Discovery.runner`. So Studio needs one address for both deploying and editing.

Interactive traffic passes neither the control plane nor the agent. The `running` status carries `sessionUrl`, an origin on the session's target edge routed to the session's front, which serves:

- the workspace;
- `io-tickets` and the byte channel;
- each app's debug stream, at `GET /v1/sessions/:id/apps/:app/debug`.

Studio reaches that origin with an access token whose audience is that origin, issued only to the session's owner. The front verifies it against the control plane's keys, delivered with the session's desired state and republished on rotation, so the workload needs no route to the control plane. A browser cannot set headers on a WebSocket upgrade, so the byte channel is entered with a single-use 30 s ticket from `io-tickets`, as today; one without a ticket closes `4401`. Admitted origins are the control plane's own, its `origins` list and Studio desktop's fixed webview origins (`tauri://localhost`, `http://tauri.localhost` and `https://tauri.localhost`); any other is `403 origin_not_allowed`, WebSocket close `4403`. The session event stream on the control plane keeps status, app, run, open-URL and route events.

Discovery, before:

```http
GET /.well-known/telo-deploy HTTP/1.1
Host: telo.apps.example.com

HTTP/1.1 200 OK
Content-Type: application/json

{"protocol":"telo-deploy","address":"https://telo.apps.example.com","name":"Acme","version":"0.143.0",
 "generations":[{"generation":1,"url":"https://telo.apps.example.com/v1/"}],
 "features":["targets","stages.create","apps.create","archives"],"versionTypes":["archive","oci"],
 "authorization":[{"type":"sign-in-code","url":"https://telo.apps.example.com/v1/sign-in-code"},{"type":"token"}]}
```

After:

```http
GET /.well-known/telo-deploy HTTP/1.1
Host: telo.apps.example.com

HTTP/1.1 200 OK
Content-Type: application/json

{"protocol":"telo-deploy","address":"https://telo.apps.example.com","name":"Acme","version":"0.144.0",
 "generations":[{"generation":1,"url":"https://telo.apps.example.com/v1/"}],
 "runner":"https://telo.apps.example.com/runner/v1/",
 "features":["sessions","targets","stages.create","apps.create","archives"],"versionTypes":["archive","oci"],
 "authorization":[
  {"type":"oauth","issuer":"https://telo.apps.example.com","clientId":"studio","resource":"https://telo.apps.example.com","scopes":[]},
  {"type":"sign-in-code","url":"https://telo.apps.example.com/v1/sign-in-code"},{"type":"token"}]}
```

The session event stream, before (a runner, debug frames inline):

```http
GET /v1/sessions/k3x9q2/events HTTP/1.1
Host: runner.acme.internal
Authorization: Bearer eyJhbGciOiJFUzI1NiJ9.eyJpc3MiOiJodHRwczovL2FjY291bnRzLmV4YW1wbGUuY29tIiwic3ViIjoiN2YyYSJ9.c2lnMA

HTTP/1.1 200 OK
Content-Type: text/event-stream

id: 41
data: {"type":"status","status":"running","endpoints":[{"app":"shop","port":8080,"url":"https://8080-k3x9q2.runner.acme.internal"}],"agent":null}

id: 42
data: {"type":"debug","app":"shop","frame":{"event":"Kernel.Ready","timestamp":"2026-12-06T10:15:02Z"}}
```

After (the control plane; debug frames are read at `sessionUrl`):

```http
GET /runner/v1/sessions/k3x9q2/events HTTP/1.1
Host: telo.apps.example.com
Authorization: DPoP eyJhbGciOiJFUzI1NiIsInR5cCI6ImF0K2p3dCJ9.eyJhdWQiOiJodHRwczovL3RlbG8uYXBwcy5leGFtcGxlLmNvbSIsInN1YiI6InVfN2YyYSJ9.c2lnMQ
DPoP: eyJ0eXAiOiJkcG9wK2p3dCIsImFsZyI6IkVTMjU2In0.eyJodG0iOiJHRVQiLCJodHUiOiJodHRwczovL3RlbG8uYXBwcy5leGFtcGxlLmNvbS9ydW5uZXIvdjEvc2Vzc2lvbnMvazN4OXEyL2V2ZW50cyJ9.c2lnMg

HTTP/1.1 200 OK
Content-Type: text/event-stream

id: 41
data: {"type":"status","status":"running","sessionUrl":"https://k3x9q2.apps.example.com","sessionFeatures":["workspace","io","debug"],"endpoints":[{"app":"shop","port":8080,"url":"https://8080-k3x9q2.apps.example.com"}],"agent":null}
```

```http
POST /oauth/token HTTP/1.1
Host: telo.apps.example.com
Origin: https://telo.apps.example.com
Content-Type: application/x-www-form-urlencoded
DPoP: eyJ0eXAiOiJkcG9wK2p3dCIsImFsZyI6IkVTMjU2In0.eyJodG0iOiJQT1NUIiwiaHR1IjoiaHR0cHM6Ly90ZWxvLmFwcHMuZXhhbXBsZS5jb20vb2F1dGgvdG9rZW4ifQ.c2lnMw

grant_type=refresh_token&client_id=studio&refresh_token=trt_eyJhZGRyZXNzIjoiaHR0cHM6Ly90ZWxvLmFwcHMuZXhhbXBsZS5jb20iLCJzZWNyZXQiOiJWYjNrUTl4TG0yUHo3VHcxSG41c1I4eUtjMVFkNFhhNkVqOUZoMkdtNUpwIn0&resource=https%3A%2F%2Fk3x9q2.apps.example.com

HTTP/1.1 200 OK
Content-Type: application/json

{"access_token":"eyJhbGciOiJFUzI1NiIsInR5cCI6ImF0K2p3dCJ9.eyJhdWQiOiJodHRwczovL2szeDlxMi5hcHBzLmV4YW1wbGUuY29tIiwic3ViIjoidV83ZjJhIn0.c2lnNA","token_type":"DPoP","expires_in":300}
```

A refresh token is DPoP-bound and never rotated, so concurrent refreshes from several tabs or session origins never race; it expires 14 days after its last use and 90 days after sign-in, and is revoked on sign-out, `users remove`, `origins remove`, and when its trust no longer matches.

```http
POST /v1/sessions/k3x9q2/io-tickets HTTP/1.1
Host: k3x9q2.apps.example.com
Origin: https://telo.apps.example.com
Authorization: DPoP eyJhbGciOiJFUzI1NiIsInR5cCI6ImF0K2p3dCJ9.eyJhdWQiOiJodHRwczovL2szeDlxMi5hcHBzLmV4YW1wbGUuY29tIiwic3ViIjoidV83ZjJhIn0.c2lnNA
DPoP: eyJ0eXAiOiJkcG9wK2p3dCIsImFsZyI6IkVTMjU2In0.eyJodG0iOiJQT1NUIiwiaHR1IjoiaHR0cHM6Ly9rM3g5cTIuYXBwcy5leGFtcGxlLmNvbS92MS9zZXNzaW9ucy9rM3g5cTIvaW8tdGlja2V0cyJ9.c2lnNQ
Content-Type: application/json

{"app":"shop"}

HTTP/1.1 201 Created
Content-Type: application/json

{"ticket":"tkt_Qm4Zr7Xc2Lp9","expiresAt":"2026-12-06T10:15:30Z"}

GET /v1/sessions/k3x9q2/io?app=shop&ticket=tkt_Qm4Zr7Xc2Lp9 HTTP/1.1
Host: k3x9q2.apps.example.com
Origin: https://telo.apps.example.com
Upgrade: websocket

HTTP/1.1 101 Switching Protocols

GET /v1/sessions/k3x9q2/io?app=shop HTTP/1.1
Host: k3x9q2.apps.example.com
Origin: https://telo.apps.example.com
Upgrade: websocket

HTTP/1.1 101 Switching Protocols
(server closes with 4401 "ticket required")
```

```http
GET /v1/sessions/k3x9q2/apps/shop/debug HTTP/1.1
Host: k3x9q2.apps.example.com
Origin: https://studio.attacker.example
Authorization: DPoP eyJhbGciOiJFUzI1NiIsInR5cCI6ImF0K2p3dCJ9.eyJhdWQiOiJodHRwczovL2szeDlxMi5hcHBzLmV4YW1wbGUuY29tIiwic3ViIjoidV83ZjJhIn0.c2lnNA
DPoP: eyJ0eXAiOiJkcG9wK2p3dCIsImFsZyI6IkVTMjU2In0.eyJodG0iOiJHRVQiLCJodHUiOiJodHRwczovL2szeDlxMi5hcHBzLmV4YW1wbGUuY29tL3YxL3Nlc3Npb25zL2szeDlxMi9hcHBzL3Nob3AvZGVidWcifQ.c2lnNg

HTTP/1.1 403 Forbidden
Content-Type: application/problem+json

{"type":"about:blank","title":"Forbidden","status":403,"code":"origin_not_allowed","detail":"https://studio.attacker.example is not an origin this control plane admits."}
```

**Addresses and certificates.** A session's ports and its `sessionUrl` are one label under the target's default base domain: `<port>-<sessionId>.<base domain>` and `<sessionId>.<base domain>`, so the target's one wildcard covers environments and sessions alike. Session ids, share ids and environment labels are minted from one namespace in the control plane store, so no two hosts collide. A target takes sessions only while it reports capability `sessions` as available: the loopback target, a wildcard certificate for its default base domain (DNS-01 or files), certificates held outside Telo (`--behind-proxy`, chart `certificates.external`, `routing.ingressTlsSecret`), or the machine's own authority for a domain no public authority vouches for. With no base domain, or per-host HTTP-01 only, it is `sessions_unavailable`: per-host certificates would spend the domain's weekly budget that production addresses need, and an IP-only machine would send every production app's cookies to every session app.

**Placement.** Each target carries `Target.sessions = { max, running }`. A new session goes to the ready, undrained target with capability `sessions` available, the most free slots and admission room for the session's claim, ties broken by id, and stays there for life, since its storage is there. Sessions are charged to the target's admission as claims of the session resources the driver's settings declare, so `max` bounds the share sessions take from production. Every target starts at `max: 0`, the org install's own included, so no account — a `viewer` included — runs code beside production until an admin turns sessions on per target with `--max-sessions`; only `telo-studio-server`'s `local` starts at `8`. No placeable target is `409 session_target_missing`, naming each skipped target and why.

Machine settings for sessions are the agent `config.yaml` member `sessions: { user, resources: { memoryMiB, cpuMillicores }, containers: { max }, storageClass, size }` (the chart's `sessions.*` renders into it); each driver admits only what it honours — kubernetes all of them (`storageClass` and `size` are a session's claim, the cluster's default class and `10Gi` where left out), docker `user`, `resources` and `containers`, systemd `resources`, the host driver none. `containers.max: 0` means no session containers. The agent reads `config.yaml` again when it changes, as it does certificate files.

**Lifecycle.** One session per owner and workspace (`409 session_exists`), as today.

- A drained target takes no new sessions; running ones keep running and suspended ones still resume there.
- Deleting a target deletes its sessions with it, after the confirmation names each session's owner and workspace (`--yes` skips the question); each ends `stopped`.
- Lowering `max` never evicts. Resume while `running ≥ max > 0` is `503 overloaded` with `Retry-After`. Resume on a target that no longer takes sessions (`max: 0`, or capability `sessions` unavailable) is `409 session_target_unavailable`; Studio offers to start the workspace's session anew, saying its app data and agent conversation are lost (the workspace files are the editor's and survive).
- `TELO_CONTROL_PLANE_MAX_SESSIONS_PER_OWNER`, unset by default, caps one owner's running sessions across all targets (`429 too_many_sessions`). Telo Cloud sets it.
- Sessions suspend after 300 s idle and 6 h running. Both are fixed: the front's 6 h lifetime is what the N/N−1 window rests on.

```sh
$ telo deploy targets show local
local  docker  isolated  ready
  sessions 0 of 0  unavailable: sessions_unavailable — telo.apps.example.com gets certificates per host (HTTP-01). Give *.apps.example.com a wildcard certificate (proxy.certificates in /etc/telo-agent/config.yaml) or run behind a proxy of yours.
  desktopHost  unavailable: desktop_host_unavailable — only This computer runs desktop apps.

$ sudo tee -a /etc/telo-agent/config.yaml <<'EOF'
proxy:
  certificates:
    - hosts: ["*.apps.example.com"]
      dns: { provider: cloudflare, environment: { CF_DNS_API_TOKEN_FILE: /etc/telo-agent/cloudflare } }
sessions:
  user: { uid: 1000, gid: 1000 }
  resources: { memoryMiB: 2048, cpuMillicores: 1000 }
  containers: { max: 4 }
EOF
$ telo deploy targets update local --max-sessions 4
Any account of this control plane, viewers included, may now run code on local, isolated from its environments.
local  docker  isolated  sessions 0 of 4  available: wildcard *.apps.example.com

$ telo deploy targets update eu-1 --max-sessions 4
Any account of this control plane, viewers included, may now run code on eu-1, isolated from its environments.
eu-1  systemd  isolated  sessions 0 of 4  available: behind a proxy of yours

$ telo deploy targets delete eu-1
eu-1 holds 2 sessions, deleted with it:
  ana@example.com  shop     running
  bo@example.com   billing  suspended
Delete eu-1 and these sessions? [y/N] y
eu-1 is being removed; its agent removes everything the control plane put on it.
```

```http
PATCH /v1/targets/eu-1 HTTP/1.1
Host: telo.apps.example.com
Authorization: Bearer tdt_eyJhZGRyZXNzIjoiaHR0cHM6Ly90ZWxvLmFwcHMuZXhhbXBsZS5jb20iLCJzZWNyZXQiOiJBYjFDZDJFZjNHaDRJajVLbDZNbjdPcDhRcjlTdDBVdjF3eDJZejMifQ
If-Match: "7"
Content-Type: application/json

{"sessions":{"max":4}}

HTTP/1.1 200 OK
ETag: "8"
Content-Type: application/json

{"id":"eu-1","name":"eu-1","driver":"systemd","isolated":true,"status":"ready",
 "capabilities":{"logs":{"status":"available","code":null,"message":"journal"},"routing":{"status":"available","code":null,"message":"behind a proxy of yours"},"storage":{"status":"available","code":null,"message":"local volumes"},"sessions":{"status":"available","code":null,"message":"behind a proxy of yours"},"desktopHost":{"status":"unavailable","code":"desktop_host_unavailable","message":"Only This computer runs desktop apps."}},
 "sessions":{"max":4,"running":0},"version":"8"}
```

```http
POST /runner/v1/sessions HTTP/1.1
Host: telo.lab.internal
Authorization: DPoP eyJhbGciOiJFUzI1NiIsInR5cCI6ImF0K2p3dCJ9.eyJhdWQiOiJodHRwczovL3RlbG8ubGFiLmludGVybmFsIiwic3ViIjoidV83ZjJhIn0.c2lnOA
DPoP: eyJ0eXAiOiJkcG9wK2p3dCIsImFsZyI6IkVTMjU2In0.eyJodG0iOiJQT1NUIiwiaHR1IjoiaHR0cHM6Ly90ZWxvLmxhYi5pbnRlcm5hbC9ydW5uZXIvdjEvc2Vzc2lvbnMifQ.c2lnNw
Content-Type: application/json

{"workspace":"shop","apps":[{"name":"shop","entryRelativePath":"telo.yaml","ports":[{"port":8080,"protocol":"http","transport":"tcp","exposure":"network","env":"PORT"}]}]}

HTTP/1.1 409 Conflict
Content-Type: application/problem+json

{"type":"about:blank","title":"Conflict","status":409,"code":"session_target_missing","detail":"No target takes sessions: local (sessions_unavailable: no base domain), lab-2 (max 0). An admin gives a target a wildcard certificate, or runs `telo deploy targets update <target> --max-sessions <n>`."}
```

```http
POST /runner/v1/sessions/k3x9q2/resume HTTP/1.1
Host: telo.apps.example.com
Authorization: DPoP eyJhbGciOiJFUzI1NiIsInR5cCI6ImF0K2p3dCJ9.eyJhdWQiOiJodHRwczovL3RlbG8uYXBwcy5leGFtcGxlLmNvbSIsInN1YiI6InVfN2YyYSJ9.c2lnMQ
DPoP: eyJ0eXAiOiJkcG9wK2p3dCIsImFsZyI6IkVTMjU2In0.eyJodG0iOiJQT1NUIiwiaHR1IjoiaHR0cHM6Ly90ZWxvLmFwcHMuZXhhbXBsZS5jb20vcnVubmVyL3YxL3Nlc3Npb25zL2szeDlxMi9yZXN1bWUifQ.c2lnOQ

HTTP/1.1 503 Service Unavailable
Retry-After: 60
Content-Type: application/problem+json

{"type":"about:blank","title":"Service Unavailable","status":503,"code":"overloaded","detail":"eu-1 runs 4 of 4 sessions. Try again shortly."}

HTTP/1.1 409 Conflict
Content-Type: application/problem+json

{"type":"about:blank","title":"Conflict","status":409,"code":"session_target_unavailable","detail":"eu-1 no longer takes sessions. Start this workspace's session anew; its app data and agent conversation are lost."}

HTTP/1.1 429 Too Many Requests
Content-Type: application/problem+json

{"type":"about:blank","title":"Too Many Requests","status":429,"code":"too_many_sessions","detail":"You have 2 running sessions, the most this control plane allows. Suspend one first."}
```

The three answers above are what the same resume gets with eu-1 full, with eu-1 at `max: 0`, and with the caller at `TELO_CONTROL_PLANE_MAX_SESSIONS_PER_OWNER=2`.

Telo releases for session apps come through the control plane's mirror, like a deployment's runtime, so an air-gapped install edits too.

The co-resident session agent is configured on the control plane by `TELO_CONTROL_PLANE_SESSION_AGENT_FILE`: a closed file with the agent's name, title, description, port, the variable the port is supplied through (`portEnv`), token variable, module source and environment. `port` is the number the router leads the agent's host to; `portEnv` names the variable the agent is given it through, so it listens there. Each secret named under `secrets` is read from `TELO_CONTROL_PLANE_SESSION_AGENT_SECRET_<NAME>`. The agent runs as a Telo app on every driver.

The agent is an optional member of its session: nothing that goes wrong with it fails, suspends or blocks the session or an app. The session keeps the name asked for, and the `running` status says how the agent stands in `agentStatus`, its endpoint present only while it is `available`. Each layer retries what it owns, and none gives up: the control plane asks for a telo it could not have again after 15 s doubling to 300 s, and holds the agent back while an app declares its port; the target's agent tries its slot, runtime and secrets again at every reconcile; the front starts its process again after 1 s doubling to 300 s (up to 20 % jitter, begun again once it was `available` for 60 s) and tries its port every 500 ms, every 5 s after 60 s. A cause of a higher layer wins over a lower one's, and a layer that holds it back never asks a lower one to run it.

Before, on the k8s runner:

```yaml
# AGENT_CONFIG_FILE, rendered from the k8s-runner chart's agent.*
moduleRef: oci://ghcr.io/telorun/authoring-agent:0.11.0
port: 8790
pullPolicy: IfNotPresent
tokenEnv: ASSISTANT_TOKEN
title: Telo assistant
description: Edits this workspace's manifests from a chat.
env: { MODEL: claude-sonnet-5-5 }
secretEnv: [ANTHROPIC_API_KEY]
resources: { limits: { memory: 1Gi } }
```

After, on the control plane:

```yaml
# /etc/telo-control-plane/session-agent.yaml
name: assistant
title: Telo assistant
description: Edits this workspace's manifests from a chat.
port: 8790
portEnv: PORT
tokenEnv: ASSISTANT_TOKEN
source: oci://ghcr.io/telorun/authoring-agent:0.12.0
env: { MODEL: claude-sonnet-5-5 }
secrets: [ANTHROPIC_API_KEY]
```

```sh
TELO_CONTROL_PLANE_SESSION_AGENT_FILE=/etc/telo-control-plane/session-agent.yaml
TELO_CONTROL_PLANE_SESSION_AGENT_SECRET_ANTHROPIC_API_KEY=sk-ant-api03-Zq8rTn2LxV5wKc9Pm4Hd7Jf1Gs6Ba3Ye0Uo
TELO_CONTROL_PLANE_MAX_SESSIONS_PER_OWNER=2
```

The share relay for `telo run --share` is `telo-control-plane relay`, the install's `relay` service. Visitor traffic never passes the process that manages sessions. `telo run --share` signs in as an account through the authorization server.

### `telo-studio-server`: everything on one computer

`telo-studio-server` is one native process holding:

- the control plane library: deployment, the session directory, Studio's web build and the authorization server;
- the agent library: the host driver, the session substrate and a native Caddy child process bound to loopback (127.0.0.1 and ::1) as the edge.

Session fronts are its child processes. It needs no Docker on any OS, and it bundles its own telo release, so the first run works offline, and fetches any other release a workspace or deployment names through its control plane's mirror, held to the signed release, kept under `<root>/agent/runtimes/`. Two ways to start it, both one command:

- **Studio desktop.** Install and launch it. Its one sidecar is `telo-studio-server`, started with `--port`, `--state-dir`, `--no-open`, `--quit-on-stdin-close` and `-o json`, with a standard input the shell holds and closes to quit it.
- **Terminal.** `studio.sh` or `studio.ps1` installs, verifies and starts it, and opens the browser with a single-use sign-in code.

```sh
$ curl -fsSL https://telo.sh/studio.sh | sh
Downloading telo-studio-server 0.144.0 (darwin-arm64)… verified against checksums.txt
Installed in /Users/ana/Library/Application Support/telo-studio-server
Studio   http://127.0.0.1:7600/   (opening your browser, signed in)
Apps     http://<label>.localhost:7700
Deploy from a terminal:
  telo auth login tsc_eyJhZGRyZXNzIjoiaHR0cDovLzEyNy4wLjAuMTo3NjAwIiwic2VjcmV0IjoiVzNwUW0wdlgxeVRxTDhzUjJuQjZkSzRmSDlqQzVhRTd1RzBpTzNlWnhZdyJ9
Start it again with the same command, or offline:
  "/Users/ana/Library/Application Support/telo-studio-server/bin/telo-studio-server"
Quit with Ctrl-C.
```

```powershell
PS> irm https://telo.sh/studio.ps1 | iex
Downloading telo-studio-server 0.144.0 (windows-amd64)... verified against checksums.txt
Installed in C:\Users\ana\AppData\Local\telo-studio-server
Studio   http://127.0.0.1:7600/   (opening your browser, signed in)
Apps     http://<label>.localhost:7700
Deploy from a terminal:
  telo auth login tsc_eyJhZGRyZXNzIjoiaHR0cDovLzEyNy4wLjAuMTo3NjAwIiwic2VjcmV0IjoiVzNwUW0wdlgxeVRxTDhzUjJuQjZkSzRmSDlqQzVhRTd1RzBpTzNlWnhZdyJ9
Start it again with the same command, or offline:
  "C:\Users\ana\AppData\Local\telo-studio-server\bin\telo-studio-server.exe"
Quit with Ctrl-C.
```

The refusals:

```sh
$ curl -fsSL https://telo.sh/studio.sh | sh
studio.sh: no telo-studio-server for freebsd-amd64. Builds exist for linux, darwin and windows on amd64 and arm64.
$ curl -fsSL https://telo.sh/studio.sh | sh
studio.sh: telo-studio-server-0.144.0-linux-amd64-gnu does not match checksums.txt; nothing was installed.
$ telo-studio-server
error port_in_use: 127.0.0.1:7600 is held by another program. Quit it, or start with --port <n>; tokens and saved control planes name this address, so keep the port you choose.
$ telo-studio-server
telo-studio-server is already running from this root.
Studio   http://127.0.0.1:7600/   (opening your browser, signed in)
```

Studio desktop's sidecar, before:

```sh
$ telo-host-runner --port 4600 --state-dir ~/.telo/runner --allow-origin tauri://localhost
telo-host-runner listening on http://127.0.0.1:4600
```

After, the desktop shell starts it and reads one JSON line; a Studio dev server at another origin is admitted with `--allow-origin`; `sign-in` prints another code:

```sh
$ telo-studio-server --port 7600 --state-dir "$HOME/Library/Application Support/Telo Studio/local" --no-open -o json
{"studio":"http://127.0.0.1:7600/","edge":"http://localhost:7700","signIn":"tsc_eyJhZGRyZXNzIjoiaHR0cDovLzEyNy4wLjAuMTo3NjAwIiwic2VjcmV0IjoiVzNwUW0wdlgxeVRxTDhzUjJuQjZkSzRmSDlqQzVhRTd1RzBpTzNlWnhZdyJ9","version":"0.144.0"}

$ telo-studio-server --edge-port 8700 --allow-origin http://localhost:5173
Studio   http://127.0.0.1:7600/   (opening your browser, signed in)
Apps     http://<label>.localhost:8700
Also admitting http://localhost:5173.

$ telo-studio-server sign-in
telo auth login tsc_eyJhZGRyZXNzIjoiaHR0cDovLzEyNy4wLjAuMTo3NjAwIiwic2VjcmV0IjoiTTVrUTJ4VjhuTDNwUjd3Wjl0QjRjSDZqRjFnRDBzQTIifQ
Single use, valid 15 minutes. Or open http://127.0.0.1:7600/sign-in?code=tsc_eyJhZGRyZXNzIjoiaHR0cDovLzEyNy4wLjAuMTo3NjAwIiwic2VjcmV0IjoiTTVrUTJ4VjhuTDNwUjd3Wjl0QjRjSDZqRjFnRDBzQTIifQ
```

On first start it:

- creates its root (below);
- signs in by the printed code as an owner account, created at the first redeemed code (`/sign-in` accepts a `tsc_` code, so the owner never sets a password);
- enrolls the local target `local` on the host driver, with base domain `localhost`, `max: 8` sessions, capability `sessions` available, and capability `desktopHost` available when it runs in a graphical session.

Deployed apps answer at `http://<label>.localhost:<edge port>`, and session ports at `http://<port>-<sessionId>.localhost:<edge port>`, on every OS. Browsers resolve `*.localhost` to loopback themselves, and so does every Telo runtime (the Node and Rust kernels, and the control-plane and agent libraries), as RFC 6761 prescribes, so an app's public URL works server-side without touching the OS resolver. A non-Telo program on Windows reaches a local app through a browser, curl, or `127.0.0.1` with a `Host` header.

It binds loopback only. Sharing a stack with other people is the org install. A loopback control plane cannot enroll other machines, since their agents cannot reach it: deploying elsewhere from the same Studio means adding an org's control plane in Studio.

Quitting stops deployed instances and suspends sessions, and the server exits within 10 s of being asked to quit, whichever way (Ctrl-C, SIGTERM, console close, logoff, shutdown, or the end of stdin under `--quit-on-stdin-close`): the whole quit runs against one deadline the server passes into the agent's quit and the control plane's stop, each instance and session front gets the smaller of its own grace (`stopSeconds`, 60 s for a front) and the time left, and at the deadline whatever still lives is killed through containment. The org install keeps its 60 s, and a rollout, stop or redeploy honours `stopSeconds` in full on every driver. The next start rolls everything back up from the ledger.

The host target advertises `isolated: false`, and Studio shows that sessions and deployments there run with the user's own access. Rollouts there change upstreams with Caddy's graceful reload, since there is no packet filter for service addresses. The cut-free rollout promise belongs to the Linux drivers. The host driver is never offered by `enroll`.

**Desktop apps.** The host driver runs an app declaring `Telo.DesktopHost` as the desktop-host spec defines it:

- Every process inherits the graphical session of `telo-studio-server` (display, Wayland, D-Bus and runtime-directory variables on Linux; the user's session on macOS and Windows), so the app's windows open on the user's desktop — in a session under `telo run --watch` as well as deployed.
- Each such workload, an environment or a session app, gets `TELO_HOST_DESKTOP_STATE_DIR`, a directory of its own inside the root. The desktop host keeps its lock, port, webview store, window state and seed there in place of its per-user `<identifier>` directory, so a session run never meets the lock of the installed app or of a local deployment of the same `identifier`. `telo run` reads it only when supplied, so a packaged app keeps its per-user directory.
- The desktop host's own loopback port (`suppliedBy: host`) is never routed through Caddy and never given an edge address.
- A desktop environment runs one instance, rolled out stop-then-start; `scale` above 1 is refused as for a single-writer volume.
- An instance that ends with status 0 (the user closed its last window) suspends its environment instead of being restarted. **Resume** on the Deployments tab opens it again.
- Only the host driver reports capability `desktopHost`. A deployment of such an app to another target fails before rollout with `desktop_host_unavailable`. A session run of one where no display exists fails with the kernel's `ERR_DESKTOP_HOST_UNAVAILABLE`.

```sh
$ telo deploy ./apps/notes
Deploying notes 0.3.0 to production on local (This computer)…
notes is running as a desktop app on this computer.
$ telo deploy promote notes eu
error desktop_host_unavailable: notes declares Telo.DesktopHost, and target eu-1 (systemd) runs no desktop apps. Only This computer runs desktop apps.
```

A Run of the same app in a session on an org's control plane, in Studio's terminal:

```
$ telo run --watch --inspect telo.yaml
ERR_DESKTOP_HOST_UNAVAILABLE: Telo.DesktopHost needs a display, and this machine has none. Run notes in Studio on your computer, or deploy it to This computer.
```

**The root.** Everything `telo-studio-server` writes lives under one per-user directory: the terminal install's root (Surface), or the desktop app's local data directory. It holds the binary under `bin/`, the extracted telo release and Caddy, the state, and every `TELO_HOST_DESKTOP_STATE_DIR`; `--state-dir` overrides it. Nothing is written outside it: no PATH or shell-rc edits, login items or services, hosts-file or resolver entries, or certificate-store entries, and nothing listens beyond loopback. Re-running `studio.sh` / `studio.ps1` downloads only a newer release, then starts. Removal:

```sh
# terminal install, after quitting
$ rm -rf "$HOME/Library/Application Support/telo-studio-server"     # macOS
$ rm -rf "${XDG_DATA_HOME:-$HOME/.local/share}/telo-studio-server"  # Linux
PS> Remove-Item -Recurse -Force "$env:LOCALAPPDATA\telo-studio-server"
# only if you ran the printed `telo auth login` line: forget that sign-in in the telo CLI
$ telo auth logout http://127.0.0.1:7600
```

The browser keeps the page's DPoP key and refresh token in `http://127.0.0.1:7600`'s site data; clearing that site's data removes them, and a later install with a new key simply signs in again. On the desktop, **Remove local data…** quits the sidecar (its standard input closed, ten seconds to end, terminated only if it still lives) and deletes the root and the shell's credential-store entries under service `com.telo.studio`; then the OS removes the app.

The control plane and agent **libraries** build and pass their tests on Windows, macOS and Linux, and so does the session supervisor. Unix- and Linux-only operations sit behind a platform seam with portable implementations: the state lock, permissions, atomic replace, process control, no-follow tree walks and the packet filter. The **programs** `telo-control-plane` and `telo-agent` and their docker, systemd and kubernetes drivers stay Linux-only.

### An org hosts it

The org installs the control plane under its domain with `control-plane.sh`. The install now also brings the `agent` and `relay` services, and the control plane serves Studio at its own origin. It enrolls further machines with `install.sh` or `docker.sh`, and clusters with the `telo-agent` chart. Users need only a browser.

**Studio hosted elsewhere** (the `studio-web` image or chart) reads `controlPlaneUrl` from `/config.json`. It works against any control plane that lists its origin (`telo-control-plane origins add <origin>`). Features are negotiated, so a separately hosted Studio of another version works.

```json
{ "controlPlaneUrl": "https://telo.apps.example.com", "accountsUrl": null }
```

**Sign-in.** The control plane is an OAuth 2.1 authorization server for its own users: RFC 8414 metadata, PKCE (S256 only), DPoP-bound access and refresh tokens, and audiences only by resource indicator (RFC 8707). Studio is a public client whose redirects are its own origin, the listed `origins` and an RFC 8252 loopback; the CLI uses the loopback, a device code, or a sign-in code. There are no cookies, and no token reaches a page origin that is not listed. Signing keys are sealed in the store and rotate.

- `telo-control-plane users add <email> --role viewer|deployer|admin [--project …] [--stage …]` prints a single-use link, valid 15 minutes, where the user sets a password. `reset` prints another.
- `telo-control-plane identity-provider set --issuer <url> --client-id <id> --client-secret-file <path>` federates sign-in to the org's OIDC provider. An IdP user gets an account bound to their `(iss, sub)` only when a `telo deploy trusts add oidc` trust matches their ID token's claims, with that trust's role and limits, re-evaluated at every sign-in and refresh. An account added with `users add` matches an IdP user by verified email and keeps its own grant.
- Roles and limits are the deploy protocol's (`viewer` < `deployer` < `admin`, limited to projects or stages; `projects: []` means none). Any account may hold sessions; deploy tokens and workload trusts may not.

```sh
# on the machine
$ curl -fsSL https://telo.sh/control-plane.sh | sudo sh -s -- apps.example.com
Installed telo-control-plane 0.144.0: services control-plane, agent and relay are running.
Studio   https://telo.apps.example.com/
telo auth login tsc_eyJhZGRyZXNzIjoiaHR0cHM6Ly90ZWxvLmFwcHMuZXhhbXBsZS5jb20iLCJzZWNyZXQiOiJKZDhzSzJtUTlwWHY0THJUMXdZYzZOYkYzaEc3YVowZVVpTzVrUnRTeUUifQ
Sessions are off. To turn them on: give *.apps.example.com a wildcard certificate, then run telo deploy targets update local --max-sessions <n>.

$ sudo telo-control-plane users add ana@example.com --role deployer --project shop
Set-password link for ana@example.com, single use, valid 15 minutes:
  https://telo.apps.example.com/sign-in?invite=tin_eyJhZGRyZXNzIjoiaHR0cHM6Ly90ZWxvLmFwcHMuZXhhbXBsZS5jb20iLCJzZWNyZXQiOiJSazdXcTJadDlMYzRYbjFCdjhNc1FwM1R5NlVhMEllNU9qMktoN0dmNERkIn0
$ sudo telo-control-plane users list
ana@example.com   deployer  projects: shop   password set
bo@example.com    viewer    all projects     invited, link expired
$ sudo telo-control-plane users reset bo@example.com
Set-password link for bo@example.com, single use, valid 15 minutes:
  https://telo.apps.example.com/sign-in?invite=tin_eyJhZGRyZXNzIjoiaHR0cHM6Ly90ZWxvLmFwcHMuZXhhbXBsZS5jb20iLCJzZWNyZXQiOiJUejNMbThRazVXcDJSYzlOdjRKZEhzNlliMVhhN0ZlMEd1M0tpOE9sMk1uIn0
$ sudo telo-control-plane users remove bo@example.com
Removed bo@example.com; their sessions are deleted and their tokens revoked.

$ sudo telo-control-plane identity-provider set --issuer https://login.example.com --client-id telo --client-secret-file /root/telo-oidc-secret
Sign-in through https://login.example.com is on. Redirect URI to register there: https://telo.apps.example.com/oauth/callback
Nobody from it has an account until a trust matches: telo deploy trusts add oidc --issuer https://login.example.com --claim <name>=<value> --role <role>
$ sudo telo-control-plane identity-provider show
issuer     https://login.example.com
client id  telo
redirect   https://telo.apps.example.com/oauth/callback

$ sudo telo-control-plane origins add https://studio.example.org
https://studio.example.org may now sign in.
$ sudo telo-control-plane origins list
https://telo.apps.example.com   (this control plane)
https://studio.example.org
$ sudo telo-control-plane origins remove https://studio.example.org
https://studio.example.org may no longer sign in; its tokens are revoked.

# on your computer
$ telo deploy trusts add oidc --issuer https://login.example.com --claim groups=telo-editors --role deployer
Trust t_4mQx: tokens from https://login.example.com with groups=telo-editors get deployer.

# later, back on the machine, to go back to password accounts only
$ sudo telo-control-plane identity-provider unset
Sign-in through https://login.example.com is off. Accounts it created stay, and sign in with a set-password link.
```

### Studio

- **Deploy to…** on any workspace with an Application lists the environments of its `telo-workspace.yaml`, or writes the `deploy:` block when there is none, as the CLI's first deploy does. It can deploy from another environment of the same control plane, as `--from` does.
- The **Deployments** tab shows what runs in each environment: addresses, history, logs, variables, rollback, and **Resume** for a suspended one. Targets, tokens and removing an app stay in the CLI and on the host.
- A desktop workspace records its commit from a clean folder and refuses a dirty one, as the CLI does. A browser workspace deploys by its content digest and shows **not from git**.
- **Control planes.** The desktop shell owns `control-planes.json`, signs in through the system browser (RFC 8252 loopback redirect) and keeps each control plane's refresh token in the OS credential store under `com.telo.studio`; for the local one it redeems the sidecar's sign-in code. The webview holds a non-extractable DPoP key per control plane and account, signs every proof itself, keeps access tokens in memory only, and calls the control plane and session fronts itself — directly, or through the shell's byte transport for one pinned to a private CA; when it needs a token it asks the shell, which refreshes with the webview's proof, so tokens stay bound to the webview's key and the refresh token never reaches the webview. The browser build keeps its DPoP-bound refresh token in the page instead; everything else is the same.
  - **Add server…** (under **Run on**) is a shell-owned window for that sign-in.
  - A marker naming an unknown control plane opens it with the address filled in. Nothing is sent before.
  - A private CA's fingerprint is shown there and pinned as `ca`; every request to that control plane and its session fronts, the window's included, is verified against it alone.
- The browser build's control plane is the origin that served it, or `controlPlaneUrl`.
- Telo Cloud's deploy API is unchanged. Studio tells a control plane from Cloud by the shape of `GET /.well-known/telo-deploy`. Studio's default control plane is the public `cp.telo.run` (below), for trying Telo; Cloud is where an app is deployed to stay up.

`control-planes.json` in the desktop app's local data directory:

```json
{
  "controlPlanes": [
    { "address": "http://127.0.0.1:7600", "title": "This computer", "ca": null },
    { "address": "https://telo.apps.example.com", "title": "Acme", "ca": null },
    { "address": "https://telo.lab.internal", "title": "Lab", "ca": "4eb996d72bb880dff819f546302b8596a3eaa73511bb6c8c5a2b750ac6f3008b" }
  ]
}
```

The `deploy:` block **Deploy to…** writes into a workspace that had none, here on the local control plane with a production stage on the org's:

```yaml
# telo-workspace.yaml
deploy:
  controlPlane: http://127.0.0.1:7600
  project: prj_3Hs8Kd2q
  stages:
    production:
      controlPlane: https://telo.apps.example.com
      project: prj_7Qk2Ab3x
```

### The public control plane `cp.telo.run`

`cp.telo.run` is a control plane of its own, apart from Telo Cloud's: people sign in at `accounts.telo.run` to **try** Telo, not to deploy. Its apps are short-lived sessions at `<label>.telorun.dev` (a domain listed in the Public Suffix List's private section, so no app reads another's cookies); deploying and keeping an app up is Telo Cloud's. It replaces `runner.telo.run`, which is dropped. Its control plane is federated to Telo accounts with one trust: empty claims, `viewer`, `projects: []`, so every account can hold sessions and shares and nothing else, and no account can deploy. Each session is suspended after 300 s idle or 6 h running and deleted after 30 days; one account holds at most 2 running sessions and 3 connected shares. A control plane with an identity provider and no password account sends `/oauth/authorize` straight to it, so Studio's **Sign In** is one accounts page, or none while that session is live. The operator names it with `TELO_CONTROL_PLANE_NAME`; Studio and the CLI show that name, never the word "control plane". The ids its runner issued are reserved before the first session, so no session or share origin is ever issued again. Existing runner sessions and shares are recreated, not migrated.

```sh
# on cp.telo.run's control plane, with TELO_CONTROL_PLANE_NAME=Telo,
# TELO_CONTROL_PLANE_MAX_SESSIONS_PER_OWNER=2 and TELO_CONTROL_PLANE_MAX_CONNECTED_SHARES_PER_OWNER=3 set
$ psql "$RUNNER_DATABASE_URL" -Atc 'SELECT id FROM runner_host_ids' > runner-ids.txt
$ sudo telo-control-plane labels reserve --input runner-ids.txt
Reserved 18204 labels; 0 were held already.
$ sudo telo-control-plane identity-provider set --issuer https://accounts.telo.run --client-id cp-telo-run --client-secret-file /run/secrets/accounts-client
$ sudo telo-control-plane origins add https://studio.telo.run
$ telo deploy trusts add oidc --issuer https://accounts.telo.run --role viewer --no-projects --control-plane https://cp.telo.run
Trust t_9cLp: every token from https://accounts.telo.run gets viewer on no project.
$ telo deploy targets enroll cloud-eu --base-domain telorun.dev   # the cluster's target; telorun.dev is in the PSL first
$ telo deploy targets update cloud-eu --max-sessions 400
Any account of this control plane, viewers included, may now run code on cloud-eu, isolated from its environments.
cloud-eu  kubernetes  isolated  sessions 0 of 400  available: certificates held outside Telo
```

`--no-projects` writes `projects: []`; a trust with no `--claim` matches every token of its issuer. `telorun.dev` is listed in the Public Suffix List before `--max-sessions` is set. `studio.telo.run` serves Studio, whose `/config.json` names `https://cp.telo.run`.

### Bookkeeping

- Release units: `apps/docker-runner`, `apps/k8s-runner` and `apps/host-runner` are deleted; `apps/deploy-agent` and `packages/deploy-agent-protocol` are renamed; `apps/studio-server` (`telo-studio-server`) is added, under the Sustainable Use licence.
- The `telo-agent` chart is the Helm anchor of `apps/agent`. Every chart configuration is installed in CI, as the k8s runner's were.
- Native Caddy releases for Windows, macOS and Linux are pinned beside the image pins, with their notices.
- CI builds and tests both libraries and the session supervisor on all three OSes, and `pnpm run check:native-dependencies` covers the new targets.
- Polyglot debt: `cli/rust` owes deploy contract generation 2's fetch of the packages a lockfile fixes, with the rest of `telo deploy`; `telorun-application-archive` reads a source archive and builds none.
- The root `docker-compose.yml` `runner` service is removed; its `control-plane` and `agent` services serve the editor.
- The workspace Telo app is deleted; the runner protocol gains the workspace vector set and states that `node_modules`, `.telo` and `.git` are excluded by contract. The runner-core guide's "telo-agnostic" rule is rewritten as the sessions guide's.
- `install.sh --uninstall` and `teardown` remove the `telo-router-*.service` units and `<state>/router` / the `telo-router` container.
- `kernel/specs/desktop-host.md` and `telo run` read `TELO_HOST_DESKTOP_STATE_DIR`. `kernel/specs` states the `*.localhost` rule, pinned by one conformance vector run by both kernels.
- The agent protocol's §9 is rewritten for one served generation and the frozen routes, pinned by a conformance vector. The supervisor protocol spec gains the front's hello features and the N/N−1 rule, with exchange vectors kept per supported generation.
- Benefits ledger: **Your own deployment server** gains the editor, a machine or a cluster. New entry: **Edit, run and deploy on your computer with one command**.
- Guides updated: the authoring-agent primer, the runner-protocol README (`io-tickets`, the debug route and `sessionFeatures` at `sessionUrl`; `session_target_missing`, `session_target_unavailable`, the per-owner `too_many_sessions`), the runner-protocol port mapping's required `env` and `features.io`, and the root, control-plane, agent, sessions and studio guides. The host-runner and k8s-runner guides are deleted.

## Decisions

- **One substrate layer, not two stacks by design.** Sessions and deployments differ in what runs, not in how a process is started, isolated, routed and given host values. Two stacks cost every operator two socket holders, charts, stores and certificates, forever. Kubelet and the Nomad client run every workload type on one agent.
- **The agent absorbs the runners, not the reverse.** A runner is one central server per substrate. Fleet rollouts, the edge, certificates, volume copies and drains would all have to be rebuilt inside a model whose aggregate is a mutable workspace.
- **A session stays its own aggregate.** It is not a preview deployment: a preview is an immutable build, and a session is edited under `--watch`.
- **The session model is one Rust library.** Keeping it in TypeScript for the local case would mean a second implementation inside the control plane.
- **A session's interactive work runs in its own front, not in the agent.** The agent runs on one thread and restarts at every release: carrying sessions' bytes there would drop every terminal and kill systemd runs on each update, and cap a cluster at one agent's thread. This is Gitpod's and Coder's in-workspace supervisor behind host-routed ingress.
- **A front is never recreated for a version mismatch.** The agent updates itself at arbitrary times, so recreating would kill every live run; the 6 h front lifetime makes an N/N−1 window enough.
- **`telo-studio-server` is the whole stack in one process.** This is the "server and client in one process" pattern (`nomad agent -dev`, k3s), named `<ide>-server` like jupyter-server and code-server. It is the only shape that gives one command on all three OSes with no second implementation of anything. The desktop app's own binary is `telo-studio`, so the sidecar cannot share that name; a `telo studio` CLI subcommand would put Sustainable Use code into the MIT CLI.
- **No Docker Desktop or WSL locally.** It is an extra install and licence on two of three OSes. The packet filter cannot work from the host against a VM's engine.
- **The host driver lives only in `telo-studio-server`, which binds loopback only.** Any machine that can be shared keeps "no unisolated driver"; a remote-bind flag would expose code execution as the user, and a desktop app would open a remote user's windows on someone else's screen.
- **Caddy is the one edge everywhere**, as a native child process locally. An in-process proxy would be a second edge implementation. No edge locally would make every local deploy change the app's address or cut it, and put every local app in one cookie jar on `127.0.0.1`.
- **Telo resolves `*.localhost` itself instead of a per-OS fallback.** A loopback-port fallback shares one cookie jar across every local app; resolver or hosts entries need admin rights and write outside the root; public wildcard DNS to 127.0.0.1 fails offline and behind rebinding protection.
- **Sessions only on targets whose session hosts need no per-host certificate.** A separate `*.s.<base>` zone needs a second wildcard on every target and isolates no cookies; refusing `max` instead would still need the placement check, since certificate settings change after `max` is set.
- **Sessions are off on every target until an admin turns them on, except `telo-studio-server`'s `local`.** A wildcard certificate is configured for production reasons and must not by itself let every account, viewers included, run code beside production. A role gate would add a grant concept Cloud would have to give everyone.
- **Session hosts go through one wildcard route to `telo-router`, not per-session Caddy routes.** Every Caddy route change is a graceful reload that cuts idle and queued connections of every app on the machine; a second Caddy for sessions still reloads O(sessions) config per event; stock Caddy's dynamic upstreams are DNS lookups only. The router is not in the agent, which runs on one thread and restarts every release.
- **The front serves the workspace natively.** Proxying to the workspace Telo app costs a resident kernel process per session and a module fetch before the first file shows.
- **The host driver allocates ports and supplies them through `env:`.** Supplying `0` and routing the resolved port fails for deployed instances (no read-back channel) and for servers reading a plain integer, and churns routes at every `--watch` reload.
- **A real pty on every OS.** `isatty()` changes what an app does, so the local stack must not run apps differently from org sessions.
- **Refresh tokens are not rotated.** They are DPoP-bound, so rotation adds nothing against a thief and turns two tabs into sign-outs; a reuse grace or a cross-tab lock keeps the race.
- **Interactive traffic goes Studio → target edge → session front.** The control plane carries no terminal, file or debug bytes, and a token scoped to the session origin is what the share relay already uses.
- **The control plane is its own authorization server.** A cookie does not reach a control plane on another site, which is exactly the separately hosted Studio. One shared admin password gives no per-user audit or roles. The existing sign-in code yields a 90-day admin token, which must never sit in a page's JavaScript. One token path serves local and org-hosted installs alike.
- **The desktop webview holds its own key and short-lived tokens; the shell holds only the refresh token.** The refresh token never reaches the webview. A control plane pinned to a private CA is reached through a byte transport in the shell, a seam selected by `ca` that carries bytes, not credentials.
- **IdP users are provisioned only by a trust an admin wrote.** An org's directory covers more people than should deploy, so nobody matching no trust gets an account; adding every person by hand would make Cloud's editor impossible.
- **Sessions need an account, not a project role.** A session is host-scoped compute touching no project data, and a project role cannot be checked against it.
- **Sessions are placed by a per-target limit, not one session placement.** A single placement pins every session to one target and leaves them unbounded against production on that machine.
- **A session is never moved: drain leaves it, target deletion deletes it.** Its storage is on the target, so recreating it elsewhere would silently lose app state under the same id, and blocking deletion on sessions would make every admin delete each user's session by hand.
- **The per-owner cap is optional.** One person on one machine needs none; an open-signup host like Cloud does.
- **The session agent runs as a front-supervised process (front generation 2), not a second process owner per driver.** The front already restarts, isolates and logs slot processes on every driver, so a driver-owned agent would need a second owner in each.
- **The session agent is an optional member (systemd's `Wants=`, a sidecar beside the main container).** The apps are what a session is for, and they run without the agent; failing the session for it made one bad agent take every app down, and clearing the name it asked for would turn a passing failure into a change of intent.
- **The session agent is a module reference only.** The host driver runs no images, so an image-only agent would not run in `telo-studio-server`.
- **Desktop apps run only on the host driver.** A desktop app's windows open on the machine that runs it.
- **One root, no `uninstall` subcommand.** A command cannot delete its own running binary on Windows, and deleting one directory is already one step.
- **One served agent generation and frozen update routes, not a support window.** Agents update themselves, so only the update path must outlive generations; a window strands agents offline past it and doubles the control plane's handlers after every bump.
- **Ingress and Gateway API both.** Gateway-only would make a cluster with only an IngressClass install a gateway first. Ingress's missing rejection signal is covered by route health's timeout.
- **`enroll`, not `register`.** The route and the token already say enroll (Elastic Agent, osquery).
- **Server-side apply, not embedded Helm.** Helm would be a second history beside the ledger.
- **A closure store, not a claim per closure.** A claim per closure pins applications to a node.
- **In-cluster only.** An outside executor puts a cluster credential on another host.
- **"Agent", not "deploy agent".** Deploying is one of its two workload kinds, and agent is the term Nomad, Consul and Buildkite converge on. Labels such as `deploy.telo.run/machine` and the ledger keep their names, so an enrolled machine upgrades in place.
- **In a cluster the agent holds namespaced rights only in the namespaces it makes.** The chart ships `<helm release>-namespace` unbound, and the agent binds it to its own ServiceAccount by RoleBinding `agent` in each namespace, in order: the namespace under `restricted`, the binding, then that namespace's watches (`<prefix>-state` before the Lease). Nothing namespaced is watched cluster-wide, and `<helm release>-confinement` refuses the binding anywhere else. A ClusterRole bound cluster-wide would let the agent read every Secret of the cluster.
- **A preparation's archive read and result carry a token of that preparation's own.** The relay admits by pod address, and an address can be reused by another pod. The token is mounted into `stage` and `pack`, never into `prepare`, which runs what the application brought.
- **The kubernetes agent updates itself by moving its own Deployment's image to the release's signed index digest, and nothing else of it.** The rollout (`maxSurge: 1`, `maxUnavailable: 0`) brings the successor up ready while it waits for the Lease, which passes when the old pod drains. A successor not available in time is rolled back by the old agent, naming the kubelet's waiting reason. Leaving updates to `helm upgrade` would strand every cluster agent once its control plane stops serving its generation; a GitOps-managed install sets `update: manual`.

## Verify

- On fresh Windows 11, macOS and Ubuntu with no Docker: `studio.sh` / `studio.ps1`, then edit, Run, deploy, open the app at its `localhost` address and roll back. The same through Studio desktop.
- Quit and relaunch `telo-studio-server`: the deployed app is back, and no process outlived the quit.
- No id in the runner's `runner_host_ids` is minted again on `cp.telo.run`: after `labels reserve --input runner-ids.txt`, no session or share created gets one, and a custom domain naming one is `address_in_use`.
- On all three OSes, a deployed app's `Http.Client` call, a SQL connection and a WebSocket to another local app's `*.localhost:7700` address succeed; two local apps setting a cookie of the same name do not see each other's; no `127.0.0.1:77xx` address is ever printed.
- On all three OSes, install, edit, Run and deploy (a desktop app included), then quit: no file exists outside the root (filesystem snapshot), and after **Remove local data…** no credential entry under `com.telo.studio` remains.
- An agent whose process exits leaves the session `running` and an app's run going; `agentStatus` goes `starting` → `unavailable` `agent_exited` with `ended.code`, and `restarts` climbs with the pause. An agent slot that cannot be made, or whose image is not pulled, is `agent_start_failed` while the apps run, and `available` once fixed with nobody asking. An app declaring the agent's port: the create succeeds, the record keeps the agent, `agent_port_conflict`; `PUT …/apps` without it starts the agent. No release for the agent: the create succeeds with `agent_runtime_unavailable`, and the agent starts once one is known. No `reason` holds what the agent printed, and every `running` status served passes the schema.
- On all three OSes, a session run of a desktop app opens its window while the packaged app of the same `identifier` is running. A deployed desktop app opens its window; a redeploy replaces it without an "already running" exit; closing it leaves the environment suspended; **Resume** reopens it. Promoting it to a systemd or docker target fails `desktop_host_unavailable` before any instance starts.
- No `telo-studio-server` build listens on a non-loopback address.
- A fresh `control-plane.sh` install with a wildcard certificate answers a session create `409 session_target_missing` naming `local (max 0)`; after `--max-sessions 4` two invited users edit, run and deploy in a browser. `telo-studio-server` places a session on first start with no command. `docker compose config` shows the Docker socket on `agent` only.
- 200 sessions with 3 ports each on a target running production apps: creating, resuming, suspending and changing ports posts zero Caddy configurations, and the production edge sees no closed connections under that churn. Session traffic keeps flowing while the agent is killed.
- On the host driver, two sessions whose apps default to port 8080 and a rollout of a deployed 8080 app run side by side; a foreign listener on an allocated port leads to a new number and the route follows.
- Each driver serves `/v1/sessions/:id/workspace` with no kernel process beside the front; Studio's first sync of an untouched workspace shows no changes; a symlink out of the workspace is neither followed nor written through.
- A `tty` Run on local Windows, macOS and Linux sees `process.stdout.isTTY` true and resizes; `streams` keeps stdout and stderr apart.
- Two tabs with five open session origins refreshing concurrently for an hour are never signed out; a refresh token copied without its key is refused, and so is one 14 days unused or after `users remove`.
- `studio-web` on another site signs in against that control plane once its origin is listed. An unlisted origin gets no token. No `tdt_` token ever reaches Studio's JavaScript.
- Desktop Studio against an org control plane with no `origins` entry signs in, runs, opens a terminal and a debug stream; no refresh token is readable from the webview; a token copied out of the webview fails without its key.
- An IdP user matching no trust is refused at `/sign-in`; one matching a trust gets an account whose grant follows the trust, and loses it once the trust is deleted.
- A session's terminal, file and debug bytes pass neither the control plane's process nor the agent's. A token for session A is refused at session B's origin. `/io` without a ticket closes `4401`. Killing a control-plane replica mid-session loses no run state.
- An agent updating one front generation forward during a session leaves every run alive, and terminals resume from `seq` with nothing lost. A Studio built before a front feature shipped, and one built after, both work against fronts with and without it. A front two generations behind is suspended, not hung.
- A session container reaches neither an environment nor the control plane's data on the same machine.
- A target with only per-host HTTP-01 and `max: 4` gets no session, and `session_target_missing` names it with the reason; adding a DNS-01 wildcard makes the next create land there with no further command. An IP-installed control plane never places a session. 200 sessions with 3 ports each on a wildcard target request zero new certificates.
- With a target's sessions at `max`, a production rollout on the same machine still gets its surge capacity. Draining a target leaves its running and suspended sessions usable while new ones land elsewhere; deleting it names and stops them; at `max: 0` resume is `409 session_target_unavailable`; with the per-owner cap at 2 a third running session is `429 too_many_sessions`.
- One driver suite, driven by the same `telo deploy` commands and Studio sessions, passes on docker, systemd and kubernetes. Documented differences are asserted as such.
- A cluster with only an IngressClass, and one with only a Gateway, each route both a session and an environment. An idle cluster with 500 sessions makes no apply calls over 10 minutes; a deleted managed object is re-applied on the next watch event.
- `telo deploy … production --from staging` works from a Docker target to a systemd one and to a cluster.
- An agent enrolled before this change upgrades without enrolling again. An agent built two generations back updates itself from `/agent/download/{file}` without enrolling again.
- The control plane's conformance suite and the agent's rollout tests pass on Windows and macOS against the host driver.
- Kubernetes:
  - the agent's token cannot read `kube-system`, create a privileged pod or bind an existing volume;
  - a partitioned node never yields two writers;
  - `helm uninstall` leaves applications able to restart.
- `teardown` without purge leaves only the kept records (`identity.json`, `ca`, `release-keys.dsse.json`) and the machine's volumes — still labelled `deploy.telo.run/machine` on a cluster, the only entries of the state directory on docker and systemd; with purge (or `install.sh --uninstall --purge`) nothing labelled `deploy.telo.run/machine` and none of the agent's own state entries remains, on any driver.
- No package under `apps/` implements a session backend, and `telo-studio-server` passes the same `/v1` contract suite as the control plane. No session or share id the runner ever issued is minted again.
- `pnpm run check:licenses` passes: no MIT package depends on any package this plan adds or renames.

---
status: draft
priority: high
depends-on: []
packages: [apps/deploy-agent, apps/control-plane, apps/host-runner, apps/docker-runner, apps/k8s-runner, apps/studio, packages/runner-core, packages/runner-protocol, packages/deploy-protocol, packages/deploy-agent-protocol, apps/authoring-agent, docs, pages, scripts, .github]
refinement: not-started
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

I need all this to be self hostable, from studio to the deploy stack, everything is run as one command in local system (windows, mac, linux), multiple commands are allowed when control plane is hosted remotely by an organization, under their domain. So they host studio somewhere, host constol plane, users just use studio to test and deploy apps.

## Surface

**Added**

- `telo-studio`: one executable per OS (Windows, macOS, Linux; amd64, arm64) running the whole stack on one machine. Flags `--port`, `--host`, `--allow-remote`, `--allow-origin`, `--state-dir`, `--edge-port` (default `7700`), `--no-open`, `-o json`; subcommand `telo-studio sign-in`.
- `https://telo.sh/studio.sh` (macOS, Linux) and `https://telo.sh/studio.ps1` (Windows): download, verify and start `telo-studio` in one command.
- Release assets `telo-studio-<version>-{linux,darwin,windows}-{amd64,arm64}[.exe]` and `checksums.txt` under tag `apps/studio-server@<version>`.
- Agent drivers `systemd`, `kubernetes` and `host`, shown as **systemd**, **Kubernetes** and **This computer**. `host` exists only inside `telo-studio`.
- `telo-agent enroll --server <url> [--ca-sha256 <hex>] [--driver <name>] [--token-file <path or ->] [--replace]`.
- `TELO_AGENT_DRIVER`, `TELO_AGENT_KUBERNETES_FILE`, `/etc/telo-agent/agent.env`.
- Refusals `driver_required`, `driver_unusable`, `driver_fixed`, `already_enrolled`.
- Executables `telo-agent-<version>-linux-{amd64,arm64}` under tag `apps/agent@<version>`. Its `checksums.txt` also lists, unmodified, `caddy_<version>_linux_{amd64,arm64}.tar.gz` and `lego_v<version>_linux_{amd64,arm64}.tar.gz`.
- `install.sh` with `--behind-proxy`, `--trusted-proxies`, `--uninstall` and `--purge`.
- systemd units `telo-agent.service`, `telo-proxy@.service`, `telo-app-*.service`, `telo-session-*.service`, `telo-net@.service`, `telo-apps.slice`.
- Chart `oci://ghcr.io/telorun/charts/agent`. Values:
  - `image.*`, `imagePullSecrets`, `server.{url,caSha256}`, `enrollment.{token,existingSecret}`, `namespacePrefix`;
  - `instances.{architecture,nodeSelector,tolerations,runtimeClassName}`, `runtimeImage.{repository,pullSecrets}`;
  - `routing.{mode,ingressClassName,ingressTlsSecret}`, `gateway.{name,namespace,create,className,dataPlaneNamespaces}`;
  - `certificates.{http01Issuer,dns01Issuer,internalIssuer,external}`, `storage.storageClass`, `closures.{storageClass,size,accessMode}`, `network.egressExcept`;
  - `limits.{memoryMiB,cpuMillicores,instance,preparation,grants}`, `sessions.{storageClass,size,resources,user,containers}`, `agent.{resources,nodeSelector,tolerations}`.
- Kubernetes objects: namespaces `<prefix>-app-<release>`, `<prefix>-session-<id>`, `<prefix>-closures`, `<prefix>-check-a|b|c`; `ValidatingAdmissionPolicy` `<helm release>-confinement`; cluster requirements `kubernetes_version`, `rights_confined`, `network_policy_enforced`, `closure_storage`.
- `runtime.artifacts` entries of type `binary`; log line `stream: null`.
- Control plane: `/agent/install.sh`, `/agent/download/{file}`; enrollment commands `machine` and `kubernetes` beside `docker`, printed by `telo deploy targets enroll`.
- Control plane: Studio's web build at `/`; the runner protocol at `/runner/v1/…`.
- Control plane: `/.well-known/oauth-authorization-server`, `/oauth/authorize`, `/oauth/token`, `/oauth/jwks`, `/sign-in`.
- Host commands `telo-control-plane users add|list|remove|reset`, `telo-control-plane identity-provider set|show|unset`, `telo-control-plane origins add|list|remove` and `telo-control-plane relay`.
- `TELO_CONTROL_PLANE_SESSION_AGENT_FILE` and `TELO_CONTROL_PLANE_SESSION_AGENT_SECRET_<NAME>`: the co-resident session agent, a module reference.
- Deploy protocol: `getSessionPlacement`, `setSessionPlacement` and `clearSessionPlacement` at `session-placement`, under feature `sessions`. Also `Discovery.runner` (the runner protocol's address) and `Target.isolated`.
- Runner protocol: `sessionUrl` on the `running` status, and `GET /v1/sessions/:id/apps/:app/debug` at that origin.
- Studio: **Deploy to…**, the **Deployments** tab (`ViewId` `deployments`), the desktop shell's **Add server…** and `servers.json`, and `/config.json` member `controlPlaneUrl`.
- The promise that a control plane serves agent generation N−1 for 180 days.
- `docs/deploy/machines.md`, `docs/deploy/kubernetes.md`.

**Changed**

- `telo-deploy-agent` → `telo-agent`; `packages/deploy-agent-protocol` → `packages/agent-protocol`; `apps/deploy-agent` → `apps/agent`. Also `deploy-agent.sh` → `agent.sh`, `/agent/v1/deploy-agent.sh` → `/agent/v1/agent.sh`, `/agent/v1/images/deploy-agent` → `/agent/v1/images/agent`, `TELO_DEPLOY_AGENT_{CONFIG,TOKEN,TOKEN_FILE}` → `TELO_AGENT_{CONFIG,TOKEN,TOKEN_FILE}`, and the Compose service `deploy-agent` → `agent`.
- A target is one enrolled machine or cluster, and runs both deployed environments and editor sessions.
- An agent with no identity and no driver named is `driver_required`; the Compose file names `docker`.
- The control plane's discovery advertises `oauth` with itself as `issuer`.
- Runner protocol:
  - `debug` events leave the session event stream.
  - `POST /v1/sessions/:id/workspace` and the byte channel are served at `sessionUrl`, under an access token whose audience is that origin.
- Studio desktop's sidecar is `telo-studio`. The `local-cli` adapter runs it, and the server it talks to is that process.
- `accountsUrl: null` in `/config.json` means no products menu.
- `docs/deploy/overview.md` is rewritten around three ways to run. Also updated: `docs/deploy/self-hosting.md`, `docs/deploy/production.md` § Kubernetes, `docs/build/studio.md`, `docs/guides/vs-low-code.md`, the teams page.

**Removed**

- `telo-host-runner` and `@telorun/host-runner`.
- The TypeScript `@telorun/runner-core`.
- The docker runner's image, and the k8s runner's image with its chart `oci://ghcr.io/telorun/charts/k8s-runner`.
- Every `RUNNER_*`, `AGENT_*` and `SESSION_*` variable those runners read.
- Studio's `local-docker` adapter.
- "Telo Cloud is planned", and the deploy docs' "`apps/k8s-runner` is something else" note.

## Impact

**Performance**: none on kernel, CEL or init paths. A Run in a session passes one control-plane long-poll wake, which is in-process inside `telo-studio`.

**Complexity**: one substrate layer (the agent, four drivers, two workload kinds) and one Rust session model replace three TypeScript backends. Added: a platform seam in the control plane and agent libraries, and an authorization server in the control plane.

## Solution

### Three ways to run a Telo app

1. **Run it yourself.** `telo run`, as the npm CLI, the `telorun/node` image, a `telo package` binary (desktop apps included) or the Lambda bootstrap, under whatever supervisor you already have. Unchanged.
2. **Deploy it.** `telo deploy` to a control plane: local (`telo-studio`), an org's, or Telo Cloud.
3. **Studio.** Edit, run and deploy:
   - on your computer with one command;
   - on the web, against an org's control plane.

`App.Instance` and the desktop host stay as they are: one is a resource inside a manifest, the other a packaging target, and neither hosts anything.

### One agent, two workload kinds

The deploy agent becomes **the agent** (`telo-agent`), the only component that starts, isolates, routes and supplies host values to a Telo process. A workload kind is registered into its generic machinery (instances, drivers, edge, volumes, host values, adoption, teardown, self-update). That machinery names no kind. There are two kinds:

- **environment**: a pinned version with rollouts, as today;
- **session**: a mutable workspace whose apps run under `telo run --watch --inspect`. It has a terminal, a debug stream and idle suspension.

| Driver | Where | Environments | Sessions |
| --- | --- | --- | --- |
| `docker` | Linux machine | containers, as today | a workspace container, one container per app driven by the session supervisor, the optional session agent; same network isolation and packet filter as environments |
| `systemd` | Linux machine without Docker | transient units with a user and network namespace each, `ProtectSystem=strict`, `NoNewPrivileges`, no capabilities, `@system-service`, nftables admitting only the proxy, `CPUQuota` / `MemoryMax` / `TasksMax=512`, a 100 MiB journal namespace | one `telo-session-*` unit per session, isolated the same way, its processes managed by the agent directly |
| `kubernetes` | cluster, installed by the `agent` chart | a namespace per application under the `restricted` standard; Deployment with `maxUnavailable: 0`, or a StatefulSet where no overlap is allowed | a namespace per session; one claim and one pod with the supervisor's app slots (at most 8 apps); the agent is the only holder of cluster rights |
| `host` | inside `telo-studio` only | processes running as the current user, on loopback | the same |

The systemd driver needs systemd 252+, cgroup v2, glibc, amd64 or arm64, `iproute2`, nftables and root. It refuses `pkg:npm` controllers (naming the kind), musl and running in a container. Caddy runs as a service where something is routed.

The Kubernetes driver:

- applies objects server-side under field manager `telo-agent`, pruned by label and re-applied every 30 s;
- keeps its ledger as an immutable Secret per deployment and a pointer Secret per application;
- prepares closures in a Job with no agent credential, into a store in `<prefix>-closures` that outlives `helm uninstall`;
- refuses to schedule into a network that does not enforce policies, which `check` proves with real connections;
- needs Kubernetes 1.30+ and Linux nodes.

Routing is the k8s runner's seam, carried over:

- `routing.mode` is `auto` (default), `ingress`, `gateway` or `none`.
- `auto` resolves on what is configured (a named Gateway, then an IngressClass) before what is installed. Two usable layers with nothing configured refuses at boot.
- `http` ports are routed by both layers; `https` and `grpc` ports only by Ingress.
- Route health is reported apart from reachability.

The session supervisor stays: it is how app slots are restartable inside one container or pod. The agent is now its client. On systemd and host the agent manages process groups itself (Job Objects on Windows).

Session containers (the Docker Engine API subset a session's workload uses through `Docker.Engine`) are served by the agent on the docker and kubernetes drivers, with the same whitelist, ceiling and scoping. The systemd and host drivers do not offer them, and a session there advertises no engine.

`enroll` lists the drivers with what it found, asks for the token last (there is no `--token` flag), and with `--driver` and `--token-file` asks nothing.

- Only Docker is usable in a container, and only Kubernetes in a pod.
- One enrollment per machine: another driver is a new target, after `teardown`.
- An agent enrolled before this change upgrades in place and is a `docker` one.

`install.sh` verifies downloads, runs `enroll`, and writes the service only after it succeeds. Running it again upgrades. On musl, or without systemd, it prints the `docker run` command.

### The control plane serves sessions

The session model moves from TypeScript into a Rust library (`packages/runner-core`), in two halves:

- **The directory half** is linked by the control plane. It covers session records in the control plane store under its leases, ownership, app sets, suspension and retention, run requests as desired state keyed by `runId`, run outcomes from agent reports, open-URL classification and shares.
- **The workload half** is linked by the agent. It covers the run projection from the kernel debug stream, the debug relay, the byte channel, the workspace forwarder and session containers.

The control plane serves the `/v1` runner protocol at `/runner/v1/…`, and its discovery names that address in `Discovery.runner`. So Studio needs one address for both deploying and editing.

Interactive traffic never passes the control plane. The `running` status carries `sessionUrl`, an origin on the session's target edge, and the agent serves three things there:

- the workspace;
- the byte channel;
- each app's debug stream, at `GET /v1/sessions/:id/apps/:app/debug`.

Studio reaches that origin with an access token whose audience is that origin. It gets the token from the control plane's authorization server by resource indicator (RFC 8707), and the agent verifies it against the control plane's keys. The session event stream on the control plane keeps status, app, run, open-URL and route events.

A session's ports and its `sessionUrl` are addresses like an environment's: `<port>-<sessionId>.<base domain>` and `<sessionId>.<base domain>`, or machine ports where the target has no domain. They carry the same certificates. Session ids, share ids and environment labels are minted from one namespace in the control plane store, so no two hosts collide.

Sessions land on the **session placement**: a target set by an admin through `session-placement`, defaulting to the control plane's local target.

Telo releases for session apps come through the control plane's mirror, like a deployment's runtime, so an air-gapped install edits too.

The co-resident session agent is configured on the control plane by `TELO_CONTROL_PLANE_SESSION_AGENT_FILE`: a closed file with the agent's name, title, port, token variable, module reference and environment. Each secret is read from `TELO_CONTROL_PLANE_SESSION_AGENT_SECRET_<NAME>`. The agent runs as a Telo app on every driver.

The share relay for `telo run --share` is `telo-control-plane relay`, a second service of the same install. Visitor traffic never passes the process that manages sessions.

### `telo-studio`: everything on one computer

`telo-studio` is one native process holding:

- the control plane library: deployment, the session directory, Studio's web build and the authorization server;
- the agent library: the host driver, the session workload half and a native Caddy child process as the edge.

It needs no Docker on any OS, and it bundles its own telo release, so the first run works offline. Two ways to start it, both one command:

- **Studio desktop.** Install and launch it. Its one sidecar is `telo-studio`, started on loopback with `--port`, `--state-dir`, `--allow-origin` and `--no-open`.
- **Terminal.** `curl -fsSL https://telo.sh/studio.sh | sh` or `irm https://telo.sh/studio.ps1 | iex` installs, verifies and starts it. Afterwards, `telo-studio` serves Studio at `http://127.0.0.1:<port>/` and opens the browser with a single-use sign-in code.

On first start it:

- creates its state root (`--state-dir`, else the platform's per-user application-state directory);
- creates a single owner account;
- enrolls the local target `local` on the host driver, with base domain `localhost`.

Deployed apps answer at `http://<label>.localhost:<edge port>`, and session ports at `http://<port>-<sessionId>.localhost:<edge port>`. Where an OS resolver does not resolve subdomains of `localhost` for a non-browser client, the target uses the control plane's no-domain form: loopback plus one port per address.

It binds loopback; `--host` anything else needs `--allow-remote`. No browser origin but its own is admitted without `--allow-origin`. It prints a `telo auth login tsc_…` line, so `telo deploy` works against it too. `telo-studio sign-in` prints another code.

Quitting stops deployed instances and suspends sessions. The next start rolls everything back up from the ledger. Deploying to remote targets from the same Studio means adding them to this control plane, or adding an org's control plane as a server.

The host target advertises `isolated: false`, and Studio shows that sessions and deployments there run with the user's own access. Rollouts there change upstreams with Caddy's graceful reload, since there is no packet filter for service addresses. The cut-free rollout promise belongs to the Linux drivers. The host driver is never offered by `enroll`.

The control plane and agent **libraries** build and pass their tests on Windows, macOS and Linux. Unix- and Linux-only operations sit behind a platform seam with portable implementations: the state lock, permissions, atomic replace, process control, no-follow tree walks and the packet filter. The **programs** `telo-control-plane` and `telo-agent` and their docker, systemd and kubernetes drivers stay Linux-only.

### An org hosts it

The org installs the control plane under its domain with `control-plane.sh`. The install now also brings the `agent` and `relay` services, and the control plane serves Studio at its own origin. It enrolls further machines with `install.sh`, and clusters with the `agent` chart. Users need only a browser.

**Studio hosted elsewhere** (the `studio-web` image or chart) reads `controlPlaneUrl` from `/config.json`. It works against any control plane that lists its origin (`telo-control-plane origins add <origin>`). Features are negotiated, so a separately hosted Studio of another version works.

**Sign-in.** The control plane is an OAuth authorization server for its own users. Studio signs in with PKCE and DPoP-bound tokens, verified as runner identities are today. There are no cookies, and no token reaches a page origin that is not listed.

- `telo-control-plane users add <email> --role viewer|deployer|admin [--project …] [--stage …]` prints a single-use link, valid 15 minutes, where the user sets a password. `reset` prints another.
- `telo-control-plane identity-provider set --issuer <url> --client-id <id> --client-secret-file <path>` federates sign-in to the org's OIDC provider. An IdP user is matched to an added account by verified email; nobody is provisioned automatically.
- Roles and limits are the deploy protocol's (`viewer` < `deployer` < `admin`, limited to projects or stages). `sessions` takes `deployer`.

### Studio

- **Deploy to…** on any workspace with an Application lists the environments of its `telo-workspace.yaml`, or writes the entry when there is none. It can deploy from another environment of the same control plane, as `--from` does.
- The **Deployments** tab shows what runs in each environment: addresses, history, logs, variables and rollback. Targets, tokens and removing an app stay in the CLI and on the host.
- A desktop workspace records its commit from a clean folder and refuses a dirty one, as the CLI does. A browser workspace deploys by its content digest and shows **not from git**.
- **Servers.** The desktop shell owns servers and their tokens, kept in the OS credential store; the webview reads addresses only.
  - **Add server…** is a shell-owned window that signs in through the system browser (RFC 8252 loopback redirect).
  - A marker naming an unknown server opens it with the address filled in. Nothing is sent before.
  - A private CA's fingerprint is shown there and pinned.
- The browser build's server is the origin that served it, or `controlPlaneUrl`.
- Telo Cloud is untouched. Studio tells a control plane from Cloud by the shape of `GET /.well-known/telo-deploy`.

### Bookkeeping

- Release units: `apps/docker-runner`, `apps/k8s-runner` and `apps/host-runner` are deleted; `apps/deploy-agent` and `packages/deploy-agent-protocol` are renamed; `apps/studio-server` (`telo-studio`) is added.
- The `agent` chart is the Helm anchor of `apps/agent`. Every chart configuration is installed in CI, as the k8s runner's were.
- Native Caddy releases for Windows, macOS and Linux are pinned beside the image pins, with their notices.
- CI builds and tests both libraries on all three OSes, and `pnpm run check:native-dependencies` covers the new targets.
- The root `docker-compose.yml` `runner` service becomes `telo-studio`.
- Benefits ledger: **Your own deployment server** gains the editor, a machine or a cluster. New entry: **Edit, run and deploy on your computer with one command**.
- Guides updated: the authoring-agent primer, and the root, control-plane, agent, runner-core and studio guides. The host-runner and k8s-runner guides are deleted.

## Decisions

- **One substrate layer, not two stacks by design.** Sessions and deployments differ in what runs, not in how a process is started, isolated, routed and given host values. Two stacks cost every operator two socket holders, charts, stores and certificates, forever. Kubelet and the Nomad client run every workload type on one agent.
- **The agent absorbs the runners, not the reverse.** A runner is one central server per substrate. Fleet rollouts, the edge, certificates, volume copies and drains would all have to be rebuilt inside a model whose aggregate is a mutable workspace.
- **A session stays its own aggregate.** It is not a preview deployment: a preview is an immutable build, and a session is edited under `--watch`.
- **The session model is one Rust library.** Keeping it in TypeScript for the local case would mean a second implementation inside the control plane.
- **`telo-studio` is the whole stack in one process.** This is the "server and client in one process" pattern (`nomad agent -dev`, k3s), named after the product like Jupyter and n8n. It is the only shape that gives one command on all three OSes with no second implementation of anything.
- **No Docker Desktop or WSL locally.** It is an extra install and licence on two of three OSes. The packet filter cannot work from the host against a VM's engine.
- **The host driver lives only in `telo-studio`.** Any machine that can be shared keeps "no unisolated driver".
- **Caddy is the one edge everywhere**, as a native child process locally. An in-process proxy would be a second edge implementation.
- **Interactive traffic goes Studio → target edge → session.** The control plane carries no terminal, file or debug bytes, and a token scoped to the session origin is what the share relay already uses.
- **The control plane is its own authorization server.** A cookie does not reach a control plane on another site, which is exactly the separately hosted Studio. One shared admin password gives no per-user audit or roles. One token path serves local and org-hosted installs alike.
- **No automatic provisioning from the IdP.** An org's directory covers more people than should deploy.
- **The session agent is a module reference only.** The host driver runs no images, so an image-only agent would not run in `telo-studio`.
- **Ingress and Gateway API both.** Gateway-only would make a cluster with only an IngressClass install a gateway first. Ingress's missing rejection signal is covered by route health's timeout.
- **`enroll`, not `register`.** The route and the token already say enroll (Elastic Agent, osquery).
- **Server-side apply, not embedded Helm.** Helm would be a second history beside the ledger.
- **A closure store, not a claim per closure.** A claim per closure pins applications to a node.
- **In-cluster only.** An outside executor puts a cluster credential on another host.
- **"Agent", not "deploy agent".** Deploying is one of its two workload kinds, and agent is the term Nomad, Consul and Buildkite converge on. Labels such as `deploy.telo.run/machine` and the ledger keep their names, so an enrolled machine upgrades in place.
- **`runner.telo.run` moves to the control-plane program over the agent's Kubernetes driver before `apps/k8s-runner` is deleted.** That way Telo Cloud's editor never loses its runner.

## Verify

- On fresh Windows 11, macOS and Ubuntu with no Docker: `studio.sh` / `studio.ps1`, then edit, Run, deploy, open the app at its `localhost` address and roll back. The same through Studio desktop.
- Quit and relaunch `telo-studio`: the deployed app is back, and no process outlived the quit.
- An app calling another app's public URL server-side succeeds on all three OSes, or the no-domain fallback is in force.
- A fresh `control-plane.sh` install with nothing added lets two invited users edit, run and deploy in a browser. `docker compose config` shows the Docker socket on `agent` only.
- `studio-web` on another site signs in against that control plane once its origin is listed. An unlisted origin gets no token.
- A session's terminal, file and debug bytes never pass the control plane's process. Killing a control-plane replica mid-session loses no run state.
- A session container reaches neither an environment nor the control plane's data on the same machine.
- One driver suite, driven by the same `telo deploy` commands and Studio sessions, passes on docker, systemd and kubernetes. Documented differences are asserted as such.
- A cluster with only an IngressClass, and one with only a Gateway, each route both a session and an environment.
- `telo deploy … production --from staging` works from a Docker target to a systemd one and to a cluster.
- An agent enrolled before this change upgrades without enrolling again.
- The control plane's conformance suite and the agent's rollout tests pass on Windows and macOS against the host driver.
- Kubernetes:
  - the agent's token cannot read `kube-system`, create a privileged pod or bind an existing volume;
  - a partitioned node never yields two writers;
  - `helm uninstall` leaves applications able to restart.
- `teardown` leaves nothing labelled `deploy.telo.run/machine` on any driver.
- No package under `apps/` implements a session backend, and `telo-studio` passes the same `/v1` contract suite as the control plane.

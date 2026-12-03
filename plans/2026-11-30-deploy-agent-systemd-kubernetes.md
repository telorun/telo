---
status: draft
priority: high
depends-on: [2026-11-30-self-hosted-deploy.md]
packages: [apps/deploy-agent, apps/server, packages/deploy-agent-protocol, docs, scripts, .github]
refinement: not-started
---

# The deploy agent on systemd and Kubernetes

## Problem

The deploy agent runs applications on Docker only. A machine whose owner cannot or may not run Docker, and any Kubernetes cluster, cannot be a target.

## Constraints

None.

## Surface

**Added**

- Drivers `systemd` and `kubernetes`, shown as **systemd** and **Kubernetes**.
- `telo-deploy-agent enroll --server <url> [--ca-sha256 <hex>] [--driver <name>] [--token-file <path or ->] [--replace]`.
- `TELO_DEPLOY_AGENT_DRIVER`, `TELO_DEPLOY_AGENT_KUBERNETES_FILE`, `/etc/telo-deploy-agent/agent.env`.
- Refusals `driver_required`, `driver_unusable`, `driver_fixed`, `already_enrolled`; outcome `routing_unavailable`.
- Executables `telo-deploy-agent-<version>-linux-{amd64,arm64}` and, unmodified, `caddy_<version>_linux_{amd64,arm64}.tar.gz` and `lego_v<version>_linux_{amd64,arm64}.tar.gz` in `checksums.txt` of tag `apps/deploy-agent@<version>`; `install.sh` with `--behind-proxy` and `--trusted-proxies`.
- Units `telo-deploy-agent.service`, `telo-deploy-proxy@.service`, `telo-app-*.service`, `telo-deploy-net@.service`, `telo-apps.slice`.
- Chart `oci://ghcr.io/telorun/charts/deploy-agent` and its values; namespaces `<prefix>-app-<release>`, `<prefix>-closures`, `<prefix>-check-a|b|c`; `ValidatingAdmissionPolicy` `<helm release>-confinement`.
- Cluster requirements `kubernetes_version`, `rights_confined`, `network_policy_enforced`, `closure_storage`.
- `runtime.artifacts` entries of type `binary`; log line `stream: null`.
- Server `/agent/install.sh`, `/agent/download/{file}`; enrollment commands `machine` and `kubernetes` beside `docker`, printed by `telo deploy targets enroll`.
- The promise that a server serves agent generation N−1 for 180 days.
- `docs/deploy/machines.md`, `docs/deploy/kubernetes.md`.

**Changed**

- A target is one enrolled machine or cluster.
- An agent with no identity and no driver named is `driver_required`; the Compose file names `docker`.
- `docs/deploy/overview.md`, `docs/deploy/production.md` § Kubernetes, `docs/deploy/self-hosting.md`.

**Removed**

- None.

## Solution

### Choosing the driver

One executable holds every driver. `enroll` lists them with what it found:

```
$ sudo telo-deploy-agent enroll --server https://telo.example.com
Where should applications run?
  > Docker    Docker Engine 28.3
    systemd   needs nftables
Enrollment token: ********
```

- The token is asked last, after the server, its CA and the drivers are checked. There is no `--token` flag, so the secret stays out of the process list.
- `--driver` with `--token-file` asks nothing; with no terminal and no `--driver` it is `driver_required`, listing the usable ones.
- One enrollment per machine. Another driver is a new target, after `teardown`. A new token keeps the driver and the ledger.
- In a container only Docker is usable, in a pod only Kubernetes. An agent already enrolled keeps its identity and is a `docker` one.

A driver declares its name, label, whether it is prompted for, and a `check` of what it needs. The agent has two seams: **Driver** outside, and **Machine** inside it, shared by Docker and systemd (ledger on disk, proxy, rollout, certificates). Kubernetes implements Driver alone.

`install.sh` installs the agent whatever the driver: it verifies downloads, runs `enroll`, and only then writes the service, so a refusal changes nothing. Running it again upgrades; `--uninstall --purge` removes everything. On musl, or without systemd, it prints the finished `docker run` command.

### systemd

Processes in place of containers, running the release binary verified by SHA-256, with every promise of the Docker driver. Preparation runs in a transient unit isolated like an instance.

| | |
| --- | --- |
| Isolation | A user and network namespace per application, `ProtectSystem=strict`, `NoNewPrivileges`, no capabilities, `SystemCallFilter=@system-service` |
| Traffic | None between applications, inbound only from the proxy (`nftables`) |
| Limits | `CPUQuota`, `MemoryMax`, `TasksMax=512` |
| Reboot | Enabled units, the namespace unit first |
| Secrets, volumes, logs | `EnvironmentFile` `0600`; bound directories; a journal namespace of 100 MiB |
| Needs | systemd 252+, cgroup v2, glibc, amd64 or arm64, `iproute2`, `nftables`, root |
| Refuses | `pkg:npm` controllers, naming the kind; musl; running in a container |

Caddy runs as a service where something is routed; the Docker driver keeps it as a container.

### Kubernetes

Installed by Helm, in the cluster only; the server holds no cluster credential.

- **Objects** by server-side apply under field manager `telo-deploy-agent`, pruned by label, re-applied every 30 s. **Ledger**: an immutable Secret per deployment and a pointer Secret per application, in the agent's namespace.
- **Rights**: a namespace per application under the `restricted` standard. Cluster-wide it manages namespaces and binds one role to itself, with no workload or Secret right outside its own. A fail-closed admission policy confines it; `check` proves `kube-system` is refused.
- **Preparation**: the agent verifies the archive and puts it into a store in `<prefix>-closures`; a Job with no agent credential reads it, prepares the closure and stores that. An init container fetches, verifies and unpacks it, mounted read-only. The store outlives `helm uninstall`; a lost one is prepared again while the server keeps the archive.
- **Workload**: one instance; a Deployment with `maxUnavailable: 0`, or a StatefulSet where an overlap is not allowed, so a partitioned node never yields two writers. 600 s to place and fetch, then 300 s to become ready. A failed rollout re-applies the serving specification.
- **Routing**: Gateway API, an `HTTPRoute` per host; `ListenerSet` and cert-manager add custom certificates. No usable gateway is `routing_unavailable`; no base domain, `base_domain_missing`. The gateway is yours; no proxy of ours runs.
- **Volume**: one claim per application. **Logs** come from the pod log API.
- **Network**: only the gateway's namespaces reach an application, and link-local egress is closed. `check` proves enforcement with real connections; a network that does not enforce policies takes no application.
- Documented differences: both versions answer during a rollout, the gateway answers 503 in a brief stop, the process limit is the node's.
- Kubernetes 1.30+, Linux nodes, amd64 or arm64. Crate-built controllers are refused.

Values: `image.*`, `imagePullSecrets`, `server.{url,caSha256}`, `enrollment.{token,existingSecret}`, `namespacePrefix` (`telo`), `instances.{architecture,nodeSelector,tolerations,runtimeClassName}`, `runtimeImage.{repository,pullSecrets}`, `gateway.{name,namespace,create,className,dataPlaneNamespaces}`, `certificates.{http01Issuer,dns01Issuer,internalIssuer,external}`, `storage.storageClass`, `closures.{storageClass,size,accessMode}`, `network.egressExcept`, `limits.{memoryMiB,cpuMillicores,instance,preparation,grants}`, `agent.{resources,nodeSelector,tolerations}`. An unknown key refuses to start.

### Versioning

Agents are now upgraded by hand on machines and clusters, so a server serves agent generation N−1 for at least 180 days. The contract stays private. A new member of a command is gated by a `features` word and never sent to an agent without it.

### Bookkeeping

Helm anchor, chart configurations installed in CI, executables in the release workflow, image scan, fragments, `apps/deploy-agent/CLAUDE.md`. The ledger's **Your own deployment server** entry says a machine or a cluster.

## Decisions

- **`enroll`, not GitLab's `register`.** The route and the token already say enroll (Elastic Agent, osquery).
- **No `shell` driver**: no isolation, limits or restart.
- **Network namespaces.** On the host network every application would be exposed.
- **Server-side apply.** Embedded Helm would be a second history beside the ledger.
- **A closure store.** A claim per closure pins applications to a node; installing in every pod lets an outage stop rescheduling.
- **Gateway API only.** Ingress is frozen and cannot report a refused route.
- **In-cluster only.** GitLab's outside executor puts a cluster credential on another host.

## Verify

- `install.sh` on fresh Debian 12, Ubuntu 24.04 and RHEL 10, once per driver; the chart on a fresh cluster.
- One driver suite, driven by the same `telo deploy` commands, passes on Docker, systemd and Kubernetes, documented differences asserted as such.
- `telo deploy … production --from staging` works from a Docker target to a systemd one and to a cluster.
- An agent enrolled before this plan upgrades without enrolling again.
- The prompt shows unusable drivers with reasons; every local refusal leaves the token unused and the machine unchanged.
- A systemd machine rebooted with no network serves everything.
- Kubernetes: the agent's token cannot read `kube-system`, create a privileged pod or bind an existing volume; a drained node recovers; a partitioned node never yields two writers; with the server down, rescheduling works; `helm uninstall` leaves applications able to restart; two installations coexist.
- `teardown` leaves nothing labelled `deploy.telo.run/machine` on any driver.

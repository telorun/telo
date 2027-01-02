---
sidebar_label: Overview
slug: /deploy
description: How to deploy a Telo manifest — one agent that runs deployments and editor sessions on your computer, machines or clusters, a Docker image, a standalone packaged binary, AWS Lambda for serverless, or the bare telo CLI under a process supervisor.
---

# Deploy

A Telo manifest is a runnable artifact: anything that can execute `telo manifest.yaml` can host your application. Telo ships one stack for running it, and five shapes of hosting cover the common cases.

## One agent runs everything

Everything Telo runs for you on a machine, a deployed application or an editor session, is run by the same program: the **`telo-agent`**. A **control plane** keeps your projects, stages, apps and history and tells each agent what to run; Studio and `telo deploy` talk to it. There are no separate runner services to install, and nothing to run twice: a machine or a cluster is one **target**, and it runs both deployed applications and editor sessions, each session isolated from the others and from your applications.

| Where | How it runs | Read |
| --- | --- | --- |
| **Your computer** | `telo-studio-server` runs the whole stack — Studio, the control plane and an agent on the **This computer** driver — as one executable on Windows, macOS and Linux, on loopback only, with no Docker. One command starts it, and deleting one directory removes it. Desktop apps open their windows on your screen. | [Studio](https://github.com/telorun/platform/blob/main/docs/studio.md) |
| **A Linux machine with Docker or systemd** | Install the control plane once, then enroll each machine: the agent runs applications in containers (Docker driver) or as systemd units (systemd driver), behind a proxy that holds the certificates. | [Self-hosting](https://github.com/telorun/platform/blob/main/docs/self-hosting.md), [Machines without Docker](https://github.com/telorun/platform/blob/main/docs/machines.md) |
| **A Kubernetes cluster** | One `helm install` of the `telo-control-plane` chart runs the whole stack there — the control plane, Studio and the agent that makes the cluster its own target — or the `telo-agent` chart enrolls the cluster as a target of a control plane elsewhere; applications and sessions run in namespaces the agent makes. | [Kubernetes](https://github.com/telorun/platform/blob/main/docs/kubernetes.md) |

**To try Telo, use `https://cp.telo.run`.** It is the public control plane: sign in with your Telo account, run editor sessions and share a local run (`telo run --share`) at once. Apps there get an address under `telorun.dev` and live briefly (a session idle for 5 minutes or running for 6 hours is suspended, and kept for 30 days), and nothing can be deployed to it. To keep an app up, deploy it to Telo Cloud or to a control plane of your own.

A control plane hosted by your organization under its own domain, with Studio served beside it, is how a team shares one stack: people sign in and test and deploy apps from Studio or `telo deploy`. A control plane on a computer's loopback cannot enroll other machines, so deploying elsewhere from your own Studio means adding your organization's control plane to it. Sharing a local run with other people goes through the control plane's share relay (`telo run --share`), see [Sharing a local run](../guides/sharing-a-local-run.md).

**If you used the runners.** The Docker, Kubernetes and host runners no longer exist. A target's agent runs what each of them did: an enrolled machine or cluster runs sessions through the same agent that runs deployments, so one Docker socket holder, one wildcard domain and certificate, and one isolation model replace two. On a computer without a server, `telo-studio-server` replaces the host runner.

## Pick a model

| Model | When it fits | How to package |
| --- | --- | --- |
| **`telo deploy`** | Machines or clusters of your own, from a laptop or a pipeline: rollouts, rollbacks, stages, domains, certificates and values without writing a Dockerfile or a proxy configuration. | Install a control plane once, then `telo deploy ./apps/shop`. See [Self-hosting](https://github.com/telorun/platform/blob/main/docs/self-hosting.md) and [Deploy from CI](./from-ci.md). |
| **Bare CLI** | VMs, bare metal, dev boxes, CI agents. `telo` invoked under systemd / pm2 / Docker Compose / your supervisor. | `npm install -g @telorun/cli`, then run `telo /path/to/manifest.yaml`. |
| **Docker image** | Long-running services (HTTP servers, workers, schedulers). Most workloads. | `FROM telorun/node:<ver>-slim` + your manifest. See [Docker image](./docker.md). |
| **Standalone binary** | A machine with nothing installed, a single file to copy, or an image without Node. | `telo package`; see [Packaging an application](../guides/packaging-an-app.md). |
| **AWS Lambda** | Event-driven serverless (HTTP, SQS, EventBridge). Scale-to-zero, per-invocation billing. | Lambda-specific bootstrap + zip or container image. See [AWS Lambda](./lambda.md). |

On machines you run yourself, **`telo deploy`** does the steps below for you: it checks and packs the application, prepares its cache once, supplies its needs, and rolls it out behind a proxy with certificates. Where a platform of yours already runs containers, the default is **Docker**: hermetic, reproducible, portable across hosts, and the `telorun/node` image already ships the kernel — your Dockerfile only adds the manifest and its pre-installed controller cache.

**Which kernel runs.** The `telorun/node` image, the npm CLI and the standalone binary all run the Node kernel. The Rust kernel (`kernel/rust`, with its own `telo` binary in `cli/rust`) is deliberately narrow — it hosts `Telo.Operation` kinds only, and no need types — and is not a production path today.

**Which Kubernetes path.** To deploy through Telo, enroll the cluster with the [`telo-agent` chart](https://github.com/telorun/platform/blob/main/docs/kubernetes.md) and `telo deploy` as to any target. To run an application as an ordinary workload you write yourself — a `Deployment`, or a `StatefulSet` when it keeps state — around the image from this page, [Running in production](./production.md#kubernetes) has the manifest.

## Shared prep

Every other deployment model shares the same preparation steps:

1. **Author the manifest.** A `Telo.Application` with `targets:` listing what to run, declaring `variables:` / `secrets:` against host env vars — see [Application Environment Variables](../../kernel/docs/application-env-variables.md).
2. **Warm the cache** with `telo install ./manifest.yaml`. Pre-downloads every controller and every imported module into the `.telo/` cache root, so the production host never touches the network at boot. Run this in your build pipeline, not at deploy time.
3. **Ship the manifest and its `.telo/` tree together.** The root is `.telo/` beside the manifest — or, when a `telo-workspace.yaml` sits above it, beside that marker instead, so a monorepo has one cache. Copy whichever directory holds it, or pin the location with `TELO_CACHE_DIR`. See [where the cache lands](./docker.md#where-the-cache-lands).
4. **Provide needs.** Run `telo needs report ./manifest.yaml` — it boots nothing — and give every need it lists to the host: a `Telo.DurableDirectory` a volume (or one `TELO_HOST_STATE_DIR`), a `Telo.PublicUrl` an address (or the two URL templates), every other need its `TELO_NEED_…` variables. An application with a required need nothing supplies fails at load with `ERR_NEED_UNMET`, naming the variables. See [Providing needs](../guides/providing-needs.md).
5. **Configure runtime env** so the manifest's `variables:` and `secrets:` resolve at load, and start with `--no-input` so a missing value is a refusal, not a prompt. Every variable the runtime itself reads is in [Environment variables](../reference/environment-variables.md).

The pages that follow walk through each model. Three of them apply whichever you pick:

- [**Running in production**](./production.md) — how the process starts and stops, what it exits with, how to probe it, run it unprivileged, keep state, and watch it.
- [**Upgrades & version skew**](./upgrades.md) — moving module pins and the kernel image without stranding one behind the other.
- [**Security & supply chain**](./security.md) — what a module can reach on your host, how import pins are verified end to end, and the licence terms for self-hosting.

## Scale to zero

An environment that answers a request a day need not hold its instances the rest of the time. `telo deploy scale shop-admin -s production --scale-to-zero` stops its instances after the host's idle period with no open TCP connection to any port it opens to the network, and the next connection to one starts them; `--no-scale-to-zero` turns it off, and `--replicas` may stand beside either. Nothing changes in the manifest. Where the host does not offer the setting, the command fails before anything is sent.

- **A placement can decide.** A host may make scale to zero the rule for every environment on a placement (`--no-scale-to-zero` is then refused), or not offer it at all (`--scale-to-zero` is refused). An environment already there follows a cap that changes later.
- **Only an app that can be woken.** The app must declare a TCP port open to the network. Where scale to zero is in force, a release without one is refused. An app without one that was already running when its placement became capped is never stopped: it runs always on, can still be deployed to, and `telo deploy status` shows `scale  failing  version_not_wakeable`.
- **What `status` shows.** `state  scaled to zero` while it is stopped, `state  scales to zero when idle` while it runs with the setting on, and, when a start on a connection failed, `scale  failing  <code>` with the host's message and detail beneath it.
- **The connection that wakes it waits.** It is held until an instance is ready and then passed through with everything it sent, or closed if the start fails. A proxy in front of the app may give up sooner than the host does.
- **What stops with the instances.** Timers, schedules and queue consumers, and every value held in memory. UDP traffic neither wakes the app nor keeps it running. Put what must survive in a database or a durable directory.
- **Logs.** Output from before an idle stop is not kept; send what is worth keeping to a log sink. `telo deploy logs` at zero says `shop-admin is scaled to zero in production.` and then prints what the host still has.
- **A release that adds a TCP port** makes an app that always ran start scaling to zero where the setting is on; `telo deploy rollback` returns it to running always on.

The idle period, how many connections are held at once and how long the host's own edge waits are the host's, and each host documents them. Running the Telo control plane yourself is described in [Self-hosting](https://github.com/telorun/platform/blob/main/docs/self-hosting.md).

## Members and invitations

Where a control plane has accounts of its own, each project says who may do what in it. A **member** is an account with a role in one project: `viewer` reads it, `deployer` also deploys, creates and changes apps, and `admin` also manages stages, members, invitations, settings and deletion. Whoever creates a project is its admin.

A limit to stages (`--allow-stage`) makes a member a viewer in every other stage and at most a `deployer` in the project as a whole; naming a protected stage admits them to it. A stage added later is in nobody's limit until an admin puts it there. `telo deploy projects list` prints your role in each project as a whole, and `telo deploy stages list` your role in each stage.

An admin adds a person by sending them an invitation over whatever the team already uses:

```sh
telo deploy invitations create --role deployer --allow-stage staging --project shop
```

It prints a link, or the token alone where the control plane serves no page for it, once. It works once, for 7 days, and `telo deploy invitations list` and `revoke <id>` manage the ones still open. The person signs in with their account and accepts it, pasting the link or the token at the prompt:

```console
$ telo auth login https://telo.acme.example
$ telo deploy invitations accept
Invitation:
Ana invites you to Shop as deployer in Staging. Accept? [y/N] y
shop  prj_4Hn8Qw2Zx6Lc1Vb9Rt3YpK  Shop
```

The invitation names its own control plane, which is the only one it is sent to, wherever the link points. Given on standard input (`telo deploy invitations accept < invitation.txt`) it is accepted without a question. Accepting takes an account sign-in: a deploy token is nobody's account. Where one would still go before the account in later commands, `accept` says so — unset `TELO_DEPLOY_TOKEN`, or replace a kept token with `telo auth login <address>`.

Once somebody has an account, an admin can also add them by its id, which `telo auth status` shows its owner, and change or remove them later:

```sh
telo deploy members list --project shop
telo deploy members add acc_7Gm4Ps2Xd9Kv6Rz1Nb3TcW --role deployer --allow-stage staging --project shop
telo deploy members update acc_7Gm4Ps2Xd9Kv6Rz1Nb3TcW --all-stages --project shop
telo deploy members remove acc_7Gm4Ps2Xd9Kv6Rz1Nb3TcW --project shop
```

Any member may remove themselves. The last admin with no stage limit who is not blocked can be neither removed, demoted nor limited: make somebody else an admin first. Deploy tokens and trusts keep their own role and limits and are no members.

## Licensing for self-hosting

You may self-host Telo to run your own commercial products and services. Offering Telo itself as a managed service needs a commercial licence; the terms are in [Licensing](../guides/licensing.md).

## Maturity

Telo is pre-1.0 and not yet recommended for production use. Breaking changes ship in minor releases, so pin your imports and expect to update manifests on upgrade — see [Upgrades & version skew](./upgrades.md).

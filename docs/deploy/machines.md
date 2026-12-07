---
sidebar_label: Machines without Docker
slug: /deploy/machines
description: Run a Telo deploy target on a Linux machine with systemd and no Docker — requirements, what each application runs as and is confined by, the edge and its certificates, the units it makes, its journal, what is refused, and how to remove it.
---

# Machines without Docker

A Linux machine with systemd and no Docker becomes a deploy target with the **systemd**
driver. Each instance of an application runs as a transient systemd unit, confined the
way a container would confine it, by the native executable of the Telo release the
application was deployed with. The executable comes from your control plane, held to
the hash the signed release names, so the machine reaches no registry.

## Requirements

- Linux with systemd 252 or newer as its init, and cgroup v2.
- glibc, on amd64 or arm64. A musl system (Alpine) uses the Docker driver instead.
- `ip` (iproute2), and a kernel with nf_tables and its NAT.
- Root, on the machine itself: the systemd driver is never usable inside a container.

`telo-agent enroll` lists the drivers with what it found on the machine, and names
what is missing:

```sh
$ sudo telo-agent enroll
Drivers on eu-1:
  docker    unavailable  no Docker Engine at /var/run/docker.sock
  systemd   unavailable  systemd 249 runs here, and 252 is the least that is needed
```

`telo deploy targets test eu-1` checks the same requirements one by one
(`systemd_version`, `systemd_cgroups`, `systemd_libc`, `systemd_architecture`,
`systemd_iproute2`, `systemd_nf_tables`, `systemd_root`, `systemd_place`), and
`uid_range`, which fails when every uid applications take is in use.

## What an application runs as

Each instance is the unit `telo-app-<instance>.service`, in the slice `telo-apps.slice`:

- **its own user**: every application gets one uid, with the gid of the same number, from
  1879048192–1879113727. That range is assigned to nothing in systemd's table of uid ranges.
  The uid stays the application's for as long as anything of it is on the machine. A uid the
  user database (`/etc/passwd`, `/etc/group`) or `/etc/subuid` / `/etc/subgid` names is never
  taken. The application's volumes belong to that uid, and a volume changes owner only
  while nothing mounts it: a rollout that needs one given to the application's uid is a
  handover, where the old instances drain and end before the volume is given and the new
  one starts, with requests waiting at the proxy meanwhile. Each unit also has a user
  namespace of its own (`PrivateUsers=yes`);
- **its own network namespace**, with one address on its application's bridge (a
  `telo-…` interface held by `telo-net@<environment>.service`). The machine forwards for
  it and gives what it sends the machine's address;
- **its own root**: the machine's `/usr` and libraries, read-only, with the application at
  `/telo`, its state directory at `/state`, its volumes below that, and a private `/tmp`;
- `ProtectSystem=strict`, `NoNewPrivileges=yes`, no capabilities,
  `SystemCallFilter=@system-service`, `MemoryMax` and `CPUQuota` from the application's
  resources, no swap, and `TasksMax=512`.

The packet filter (the nf_tables table `telo-agent`) lets nothing reach an application but
the edge and root. Another application's network, link-local addresses and other machines
are refused, and so are the machine's other programs. What passes between two of an
application's own instances, on one network, is never touched. Where the agent turned on
`net.ipv4.ip_forward` itself, the machine forwards nothing else. Removing the agent puts
the setting back as it was.

## The edge

Public addresses are answered by Caddy, the same one the Docker driver runs, with the same
routes, certificates and drained handover when it is replaced. It runs as the unit
`telo-edge@<generation>.service`, an instance of `/etc/systemd/system/telo-edge@.service`
(enabled, `Restart=always`, so it goes on through a reboot and while the agent is down), and
only where something is routed. The generation's own drop-in,
`telo-edge@<generation>.service.d/telo.conf`, holds its program, command, root and binds:

- **user 65530**, with the agent's group, and the one capability `CAP_NET_BIND_SERVICE`
  that lets it listen on 80 and 443; the machine's own network;
- **its own root**, with only what it reads: the machine's certificate stores, `resolv.conf` and
  `hosts`, its configuration, certificates and data, and the agent's socket;
- `ProtectSystem=strict`, `NoNewPrivileges=yes`, `SystemCallFilter=@system-service`, its memory
  limit, no swap.

A new release of Caddy, or a changed setting, starts the next generation beside the one in
force. Both listen at once; once the new one holds the ports, the earlier one is drained
and stopped after the grace, as with Docker. Its output is in the journal:
`sudo journalctl -u 'telo-edge@*'`.

Caddy and lego come from your control plane's download route, each held to the SHA-256 this
agent release pins, and are kept under `/var/lib/telo-agent/proxy/systemd/programs`. The copies
`install.sh` leaves in `/usr/local/lib/telo-agent` are not read: once unpacked they can no
longer be held to a hash.

### Certificates

A host the public DNS names gets its certificate from the ACME authority, and one the machine
vouches for from the machine's own authority, exactly as on Docker. A wildcard certificate
by DNS-01 is obtained by lego, which runs to its end as a transient unit
`telo-acme-<id>.service` with no capability, its provider's credential read-only and its
values in a file only root reads, and is run again as the certificate comes due.

## Its output

What an application's instances write goes to the journal namespace
`telo-app-<environment>`, which keeps at most 100 MiB for all of its instances together
(the Docker driver keeps 100 MiB for each instance). Standard output and standard error stay
apart. `telo deploy logs` reads it like any other target's. On the machine:

```sh
sudo journalctl --namespace=telo-app-env_7Kq2 -f
```

The namespace's journald counts toward the application's memory when the machine admits it.

## What is refused

- A version whose runtime the control plane has no native executable for, on this machine's
  architecture with glibc: `agent_unsupported`.
- A controller delivered by a package manager (`pkg:npm`): `telo deploy` refuses it before it
  is prepared, naming the kind, on every target.

## Editor sessions

A systemd target also runs Studio's editor sessions, once an admin turns them on with
`telo deploy targets update <target> --max-sessions <n>`. Each session is the unit
`telo-session-<session id>.service`, isolated as an application's instance is: a uid of its
own from the same range, its own network namespace on a bridge of its own
(`telo-net@<session id>.service`, kept apart from every application's network by the same
packet filter), its own root and the same sandboxing. Its one process is the session's front,
the session supervisor, which is the agent's own executable (`telo-agent supervisor front`) and
so a signed file of the agent's release. The front owns the session's app processes and runs each
app with the telo release its session names, fetched from your control plane's mirror as a
deployment's runtime is; the session agent, where your control plane offers one, is a process of
the front too, its host routed to its port in the session's network. The session's files are kept under
`/var/lib/telo-agent/sessions/<session id>/storage` and stay while the session is suspended; they
go when the session is deleted. What the front writes goes to the journal namespace
`telo-session-<session id>`:

```sh
sudo journalctl --namespace=telo-session-k3x9q2 -f
```

Terminal, file and debug bytes go from the edge straight to the session's front: neither the
agent nor the control plane carries them. The agent holds one control connection to each front,
connects again after it restarts, and touches no run while doing so. A front lives at most six
hours, counted from when its session was last started, and the session is then suspended. A front
two protocol generations behind the agent's is suspended when the agent finds it.

A target takes sessions only where every session host needs no certificate of its own: behind a
proxy of yours, with a wildcard certificate for its base domain in `proxy.certificates`, or with the
machine's own authority for a domain no public authority vouches for. Otherwise
`telo deploy targets show` names the target's capability `sessions` unavailable and says what to
configure.

Session hosts reach their sessions through the session router, `telo-router`, which the agent
carries inside its own executable. The edge holds one route for every host below the base domain
that no application has, `*.<base domain>`, leading to the router's socket
`/var/lib/telo-agent/router/edge.sock`; the agent tells the router which session host leads where.
So sessions coming, going and changing ports never reload the edge, and no other application's
connection is cut by them. The router is the unit `telo-router-<sha256>.service`, the SHA-256 being
that of the router build, running as the edge's user and started again whenever it ends, so session traffic
goes on while the agent restarts or updates. A host is reported routed once the router has
applied it. An agent carrying another router build starts it beside the one there is, hands it
the listener and stops the old one after its grace, with no connection refused. A host nothing
routes is answered `404` with code `host_unrouted`.

What one session is given is `sessions.resources` in `/etc/telo-agent/config.yaml` (2048 MiB and
1000 millicores when it says nothing), which is also what the control plane charges against the
target for each running session. The agent reads the file again when it changes. The systemd
driver refuses `sessions.user` and `sessions.containers`: a session runs as a uid of its own, and
gets no session containers. Its runs are given no `TELO_HOST_CONTAINER_ENGINE_URL`, so a test
that starts its database through `Docker.Engine` finds no engine there.

On a Docker target a session may start containers of its own, such as the database its tests run
against. `sessions.containers.max` (0 to 18, 0 when left out) is how many one session may hold at
once. Above 0, each app's runs are given `TELO_HOST_CONTAINER_ENGINE_URL`
(`unix:///runtime/container-engine/engine.sock`) and `TELO_HOST_CONTAINER_ENGINE_TOKEN`. The
socket is the session's own, and only the user its apps run as can open it. Behind it is the Docker
Engine API subset `Docker.Engine` uses, nothing else, and it answers only that session's
containers. A container beyond `max` is refused with `429`. Each container runs as its image or its
request says, with no privilege, `no-new-privileges` and no mount. It sits on the session's
network, which the packet filter keeps apart from every application. The session's resources are
then divided this way: its front keeps its small share, and the rest is split alike between each
app slot, the session agent's slot and each of the `max` containers.

```yaml
sessions:
  resources: { memoryMiB: 2048, cpuMillicores: 1000 }
```

## Preparing a version

With the `prepare` grant the release's own `telo deploy prepare` runs as two transient units that share
one private network namespace: `telo-prep-relay-<id>.service`, which listens at the way out's name
(`mirror:5000`, written into a generated `/etc/hosts`) and forwards reads of registries and module
sources over the agent's Unix socket, holding no credential, and `telo-prep-<id>.service`, the
preparation. The machine's own network is not reachable from either. The preparation runs as the
workload uid the agent gives it, in a root of its own (the host's `/usr` and libraries read-only, the
runtime at `/runtime/telo`, the tree it writes at `/telo`), under systemd's sandboxing with no capability,
the memory and processor the target's `prepare` limits give it, and the time they allow, after which its
units are stopped. What it wrote is packed and verified as on Docker, read with nothing followed, and the
units and their files are removed when it ends, however it ends; the agent removes any a kill left as it
starts.

A source version (a workspace uploaded as it is edited) is built in the same two units. The agent unpacks the
source archive below `/telo/source`, and the release runs `telo deploy build` there with the packages its
lockfile fixes read through the relay, so every one is fetched through the control plane and checked against
the lockfile's integrity by the build. The agent copies the archive the build wrote with nothing followed,
computes its digest itself, holds it to the bounds of an application archive and stores it at the control
plane; the control plane prepares it afterwards like any uploaded archive. The release must answer
generation 2 of the deploy contract, else the version is refused before anything is built.

## Its own release

An agent run as `telo-agent.service` moves itself to the control plane's release with no command, after
verifying Telo's signature and never backwards (`update: manual` keeps it from that):

1. It downloads `telo-agent-<version>-linux-<arch>` from the control plane, holding it to the size and
   SHA-256 the signed release lists for it while it is written; one that differs is removed and changes
   nothing.
2. It starts it as the transient unit `telo-agent-next.service`, with the service's environment file,
   running `run --successor-of telo-agent.service`. The service goes on serving.
3. Once the successor reached the control plane it stops the service, holds the ledger, and puts its
   executable at the service's (`/usr/local/bin/telo-agent`) by an atomic rename, keeping the service's
   own as `telo-agent.previous` beside it, then starts the service.
4. When the service's new process holds the ledger the successor ends and the earlier executable is
   removed. If it does not within two minutes the earlier one is put back and started, and the move is
   tried again after an hour.

A successor killed at any instant starts `telo-agent.service` again as its unit ends, so one of the two
goes on. Instances and the edge are separate units and run through all of it.

## This computer

The **This computer** driver of [`telo-studio-server`](/build/studio#this-computer) is not a machine
driver, and differs in one thing you may meet here: a quit is capped. The program that owns the
agent asks it to quit within 10 seconds, so every instance is stopped within the smaller of its
`stopSeconds` and the time left, and what still lives at the end is killed. A rollout, a stop and
a redeploy there still wait for `stopSeconds` in full, as on every driver.

## Removing it

```sh
sudo sh install.sh --uninstall           # the agent's units, its applications' units
sudo sh install.sh --uninstall --purge   # and /var/lib/telo-agent and /etc/telo-agent
```

Either way, `telo-agent teardown` runs first and removes everything the agent made:

- every `telo-app-*`, `telo-session-*` and `telo-net@*` unit, and their network namespaces and
  bridges, and every session's files;
- every `telo-edge@*` unit, its drop-ins and the template, and any `telo-acme-*` unit;
- every `telo-router-*` unit and `/var/lib/telo-agent/router`;
- every `telo-prep-*` unit and its files, and `telo-agent-next.service`;
- the journal namespaces and their settings in `/etc/systemd`;
- the runtimes it fetched;
- its nf_tables table, after putting `net.ipv4.ip_forward` back as it found it.

Without `--purge` the state directory keeps only `identity.json`, `ca`, `release-keys.dsse.json`
and the applications' volumes in `volumes`; with it, none of the agent's own entries remains
(a file of somebody else's in the directory stays, and so does the directory). Enrolled again,
an application that finds its volume there takes back the uid that owns it.

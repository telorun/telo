# Deploy agent

The program that runs, on a machine of yours, what a [control plane](../control-plane/README.md) says should run there. It connects outward only: nothing reaches it from outside, and it keeps what it was told true from its own records, with the control plane or without it. What answers the machine's public addresses is the official [Caddy](https://caddyserver.com) image, unmodified, which the agent runs and configures.

What it speaks with the control plane is the [agent contract](../../packages/deploy-agent-protocol/README.md). It holds no Telo: an application is run by the runtime image of the Telo release it was deployed with.

## Installing it

On the control plane's machine the install runs it (the [control plane's README](../control-plane/README.md#installing-it-on-a-machine)). On another machine with Docker, run the line `telo deploy targets enroll` prints; it fetches the script from the control plane, holds it to the hash the control plane's release signed, and runs it:

```sh
curl -fsSL https://telo.example.com/agent/v1/deploy-agent.sh -o deploy-agent.sh && echo '<sha256>  deploy-agent.sh' | sha256sum -c - && sudo sh deploy-agent.sh
```

Options go after `deploy-agent.sh`: `[--behind-proxy[=<address:port>|off]] [--trusted-proxies <CIDR,…>]`. It asks for the enrollment token at the terminal, hidden, and keeps it in `/var/lib/telo-deploy-agent/enrollment-token` (`0600`), so no process list shows it. The agent's image comes from the control plane the token names (`docker load`), verified by the authority the token pins where no public one vouches for the address; the machine reaches no registry, and Docker's own configuration, `certs.d` and logins are never touched. It needs `curl`, `base64` and `sha256sum` beside Docker. `--behind-proxy` and `--trusted-proxies` mean what they mean for the control plane; where `/etc/telo-deploy-agent/config.yaml` is there it is the configuration instead (write `proxy.behind` there), given to the agent with every file it names. Run again with the same arguments it changes nothing, with another mode it starts the agent's own release again with the new configuration, and a refusal changes nothing.

It runs `telorun/deploy-agent` — one static executable, `/telo-deploy-agent`, running `run` — as the container `telo-deploy-agent`: root, the machine's network, `CAP_NET_ADMIN`, restarted unless stopped, and never removed when it ends (`--rm` would leave nothing to put back after a failed update). It is given the engine's socket and `/var/lib/telo-deploy-agent` at that same path, and finds its own container by its id in `/proc/self/mountinfo`. Applications' addresses by port are 20000–29999 of the machine; where there is no domain the firewall admits them.

## Commands

| | |
| --- | --- |
| `telo-deploy-agent run` | runs what the control plane says |
| `telo-deploy-agent status [--json]` | what runs here, from the agent's records, with nothing asked of anybody |
| `telo-deploy-agent teardown [--purge] [--yes]` | stops and removes everything the agent put on the machine; with `--purge` its volumes and its identity, too. Where an agent runs, it hands the teardown to it, prints how it ended, and the agent then ends and removes its own container. Safe to run again: where nothing of the agent's is left it says so and exits 0 |

`status --json` is `{ version, running, target, environments, volumes }`; it holds no value, key or secret.

**Teardown.** The control plane asks for one when its target is deleted (`telo deploy targets delete`, with `--purge`'s effect) and when it is uninstalled (with `--purge` where the uninstall has it). By hand, `sudo docker exec telo-deploy-agent /telo-deploy-agent teardown --yes [--purge]` hands it to the agent that runs, over a socket in `/var/lib/telo-deploy-agent`, and needs no control plane; where no agent runs the command does it itself. Either way it is kept in the agent's records before anything is removed, so a kill is finished at the next start, and it is never undone. The agent tells the control plane it is done, where it asked, and only then forgets: with `--purge` everything of its own in `/var/lib/telo-deploy-agent`, identity included; without it everything but `identity.json`, `ca/`, `release-keys.dsse.json` and `volumes/`, so the machine keeps who it is, its authority and its volumes, and the install line run again brings it back. Where `/var/lib/telo-deploy-agent` holds no `identity.json` — a teardown done before, or nothing ever installed — the command takes no lock and makes nothing, removes with `--purge` a lock nobody holds or a socket left behind, prints ``Nothing of the agent's is in `/var/lib/telo-deploy-agent`: there is nothing to remove.`` and exits 0, so an uninstall can be run again. Then it removes its own container, which is started again by nothing; on the control plane's machine the agent stays, doing nothing, until `telo-control-plane uninstall` removes it. With `--purge` the directory goes too: the agent cannot remove what is mounted into its own container, so it starts `telo-deploy-agent-teardown`, a container of its own image holding Docker's socket and the directory above `/var/lib/telo-deploy-agent`, which removes the agent's container, then the empty directory, then itself. A file in it that is not the agent's stays, and so does the directory and that container, whose output (`sudo docker logs telo-deploy-agent-teardown`) names what is left; where that container cannot be started, the agent's own stays, stopped, and its output names the directory left.

## What it needs

Linux with cgroup v2 and nf_tables with NAT, Docker Engine with API 1.45 or newer (Docker 26) in its ordinary mode, the engine's socket, root, the machine's own network, and `CAP_NET_ADMIN`. A container of it has `/var/lib/telo-deploy-agent` at that same path, every file `config.yaml` names at the file's own, and, on the control plane's machine, `/var/lib/telo-control-plane/run` and `/var/lib/telo-control-plane/ca` at theirs. Where something is routed and no proxy of yours is in front, ports 80 and 443 are its proxy's. `telo deploy targets test` says by name what is missing.

## What is read

Nothing is required.

| | |
| --- | --- |
| `TELO_DEPLOY_AGENT_TOKEN` | the enrollment token `telo deploy targets enroll` prints. Used once; left in place it changes nothing |
| `TELO_DEPLOY_AGENT_TOKEN_FILE` | a file that holds it, read again while it holds none that is taken |
| `TELO_DEPLOY_AGENT_CONFIG` | the configuration's path, or the configuration itself; `/etc/telo-deploy-agent/config.yaml` without it |
| `SSL_CERT_FILE` | certificates trusted beside the public authorities, where the control plane's token pins none |

`config.yaml` is held to [`config-schema.json`](config-schema.json), every member optional:

```yaml
controlPlane:                    # the one of this machine is reached over its socket
  host: telo.apps.example.com
  upstream: /var/lib/telo-control-plane/run/control-plane.sock
limits:                          # what the target's settings cannot exceed, each at the setting's path
  memoryMiB: 6144                # all applications together
  instance: { cpuMillicores: 2000 }
  preparation: { timeoutSeconds: 900, memoryMiB: 1536, cpuMillicores: 2000 }
  grants: []                     # which grants are honoured here; left out, all of them
network: { pool: 10.214.0.0/16 } # the addresses applications are given
proxy:
  memoryMiB: 256                 # the most the proxy may use
  acme:                          # another authority than Let's Encrypt, or an address it writes to
    directory: https://ca.example.com/acme/directory
    email: ops@example.com
    caFile: /etc/telo-deploy-agent/ca.pem
  certificates:
    - hosts: ["*.apps.example.com"]
      dns: { provider: cloudflare, environment: { CF_DNS_API_TOKEN_FILE: /etc/telo-deploy-agent/cloudflare } }
    - hosts: ["*.corp.example.com"]
      files: { certificate: /etc/ssl/corp.pem, key: /etc/ssl/corp.key }
  behind:                        # behind a proxy of yours, in place of acme and certificates
    listen: 127.0.0.1:8080
    trustedProxies: [192.0.2.7]
update: automatic                # or manual: the agent does not move itself to the control plane's release
```

The target's settings, set at the control plane: `memoryMiB` and `instance.cpuMillicores` (what applications may take), and `preparation.timeoutSeconds` (900), `preparation.memoryMiB` (1536) and `preparation.cpuMillicores` (2000). Of a setting and its limit the lower wins, and the defaults are lowered to the limits too. The limits are reported, so a control plane that knows them refuses a setting above one.

## What it does

- **An application** has a network and a range of addresses of its own, the same for its life, and in it one address it is asked at, which leads to whichever of its instances take requests. The machine's own programs alone reach that address. Its instances run as user 1000 with no capability, a read-only root and no swap; they write to their volumes, their state directory (`/state`, gone with the instance) and `/tmp`. The version is read at `/telo` and cannot be written. 100 MiB of output are kept each. No port of the machine is taken.
- **Closed to applications:** other applications, link-local addresses (where a cloud hands out its credentials; port 53 there stays open, since a cloud's resolver is at one), every network labelled `deploy.telo.run/role=control-plane`, and the port the proxy listens on behind a proxy of yours. This, and where each application's one address leads, is one nf_tables table, `telo-deploy-agent`; no instance is started while it cannot be put in place, and it is put back at once when it is flushed. Flushed with the agent stopped, requests wait for the agent, and no longer than the proxy holds them: connections that are open go on.
- **Memory is admitted**, never promised twice, with room for one more of the largest instance, so any one version can be replaced. An instance asking for more than is left is `capacity_exceeded`.
- **A new version** starts beside the old one, one instance at a time plus one. It is healthy when `/readyz` answers 200 and its main port accepts connections, both for 10 seconds; then new connections go to it, and the old one is drained from that instant and stopped. One that ends before, or is not healthy in time, changes nothing that serves. Beside a directory only one instance may write to, the old one stops first, and the new one has its address.
- **What ends by itself** is started again, after a second at first and a minute at most; where others of its application are left, new connections go to those until it is healthy. A machine that starts with no network runs what it ran: from its start to the agent's the proxy answers, and requests for applications wait, up to 30 seconds. An instance has no restart policy of the engine's: the agent alone starts it, so with the agent stopped what runs goes on running, and after a reboot applications start when the agent does.
- **The proxy** runs whenever the machine has an edge another machine can be sent to, which it reports: `https://<its address>` under its own authority, or the listener behind a proxy of yours. A new version, a restart and a scaling change nothing of it: where an application's one address leads is changed in the kernel, for new connections. A new or removed address, a suspension or another certificate loads its configuration. No request the proxy has begun reading is cut, nor a stream or WebSocket before 24 hours, and HTTP/2 clients are told to open a new connection for what they had not sent. Over HTTP/1.1 it closes idle connections, and may close or reset one opened at that instant without answering it; that request never reached an application, so a client may send it again whatever its method. It waits up to 30 seconds for requests another application holds; one held longer is answered 502. Requests for an application that accepts none wait up to 30 seconds, as while one that writes alone is replaced, and those for the control plane up to 120. Killed or rebooted, it goes on with what it was configured with last, with no agent and no network. Another proxy, of a release that pins another Caddy or of other proxy settings, starts beside it and takes every new connection; the one before goes on with what it holds, and closes what is still open when its grace ends, 60 seconds later.
- **Certificates** are obtained per host from Let's Encrypt, which gives 50 new ones a week for one registered domain. A host covered by an entry of `proxy.certificates` uses that certificate and none of the 50; files may be replaced at any time, with no command, and one that does not hold leaves the one before it. By `dns` the official [lego](https://go-acme.github.io/lego/) image obtains and renews it, with that credential alone. Where no public authority vouches for a host it is the machine's own, whose certificate is served at `/.well-known/telo-ca.pem` of every application host it signs for.
- **Behind a proxy of yours** there is one plain listener, loopback's by default, and no certificate. What a client writes of itself is believed from `trustedProxies` alone, never from an application. A machine another machine is to forward to must listen where that one reaches it (`--behind-proxy=<address:port>`): one on loopback alone is told as such, and an application with an address is not moved to it.
- **Forwards**: while an application moves to another machine, this one keeps answering its addresses by handing each request to that machine's edge — verified by that machine's own authority, with the host and the client's own address — from before the application stops here until DNS leads the addresses there. Where the application has an address of its own here too, a request from a machine forwarding it here is answered here and every other one is forwarded, so nothing goes unanswered in between and an application moved back is never handed back and forth. Asked first only whether it reaches the other edge, it tells the control plane the address that edge saw it come from, which is the one machine there whose `X-Forwarded-For` is believed for those addresses. [Each proxy's one rule](tests/front-proxies/README.md).
- **Volume copies**: an application's volumes move with it, copied through the control plane while it goes on serving. The sending machine walks a volume, holding at most 1 MiB of what it read however large a directory is, and sends what changed since the round the other one verified, in chunks it spools on disk, never in memory; the last round only once nothing that mounts the volume runs here, and a round the control plane lost part of, restored from a backup, again from its start. The receiving one applies each chunk inside the volume alone, following no link, keeps 10 % of its disk free, refuses a file that would make the volume hold more than its disk, and verifies each round against what was walked. What mounts a volume still being received waits, its addresses already leading to it with requests held up to its hold, and starts as soon as the final round is verified; the time it has to become healthy counts from then. A copy back — a move that failed once the other machine started the application — makes this machine the receiver again, its application present and waiting the same way. Killed anywhere, either side goes on from what its ledger says it did.
- **It moves itself** to the control plane's release, after verifying Telo's signature and never backwards: the next release starts beside it, has two minutes to reach the control plane, and takes its place; otherwise this one goes on, and it is tried again after an hour. `update: manual`, here or on the target, keeps it from that, as does a container that is removed when it ends (`--rm`).
- **Preparing** a version takes the `prepare` grant: the release's own `telo deploy prepare` runs in a container whose network holds one other thing, a relay that reads registries and module sources through the control plane and holds no credential. A read waits while the control plane starts again, up to 120 seconds, as the proxy holds a request for it, so an upgrade fails no preparation.
- **Kept without running:** what each environment's earlier version is made of. Everything else is removed once nothing names it.

## Where it keeps things

`/var/lib/telo-deploy-agent`, for root alone: `identity.json` (its key and credential), `ledger/` (what was asked for and what was done, its values sealed), `settings.json`, `closures/`, `images/`, `instances/`, `preparations/`, `relay/`, `proxy/` (what the proxy is given and keeps: its accounts and certificates in `data/`), `ca/` (the machine's own authority, where the control plane does not run here), `release-keys.dsse.json`, `update.json`, `teardown.sock` (where `teardown` reaches the agent that runs) and `volumes/<id>`, which hold your applications' data. One agent runs on a machine (`machine_in_use`).

Everything it makes in the engine carries `deploy.telo.run/machine=<its id>`, its proxy under the name `telo-deploy-proxy`. `deploy.telo.run/role` says what a thing is; on something that carries no `deploy.telo.run/machine` it is a statement of whoever made it, such as the control plane's network, and the agent never removes that.

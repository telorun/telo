---
sidebar_label: Self-hosting
slug: /deploy/self-hosting
description: Install a Telo control plane on a Linux machine with Docker, sign in, and deploy applications to it and to further machines with telo deploy — addresses, certificates, a proxy of your own, upgrades, backups and air-gapped installs.
---

# Deploying to machines you host

One command on a Linux machine with Docker installs a **control plane**: the server
`telo deploy` talks to. It keeps your projects, stages, apps, their values and their
history, and decides what each machine runs. On every machine an **agent** runs
what it is told and keeps it running, with the control plane or without it, and the
official [Caddy](https://caddyserver.com) image answers the machine's public
addresses. The control plane runs no application code itself.

![telo deploy, run on a laptop or in CI, sends the application to the control plane on your own infrastructure; the control plane tells the agent on each machine — prod-1, prod-2, staging — what to run, and users reach the applications over HTTPS](./self-hosting.svg)

```sh
# on the machine
curl -fsSL https://telo.sh/control-plane.sh | sudo sh -s -- apps.example.com

# on your computer, with the line the install printed
telo auth login tsc_9k2…
telo deploy ./apps/shop
```

The first `telo deploy` offers to create the project, the stage `production` and the
app, asks for the required inputs nothing supplies, uploads the application and
follows its rollout. Nothing is published to a registry, and no Dockerfile is written.
The commands after it — logs, variables, rollbacks, domains — are in the
[CLI reference](/learn/telo-cli#telo-deploy-application); deploying from a pipeline is
[Deploy from CI](/deploy/from-ci).

## Installing the control plane

On a Kubernetes cluster the whole stack is one `helm install` of the `telo-control-plane`
chart instead: see [The whole stack in one cluster](/deploy/kubernetes#the-whole-stack-in-one-cluster).
A control plane there with `studio.enabled=false` is the one Studio desktop connects to with
**Add server…** under **Run on**; on a machine, `TELO_CONTROL_PLANE_STUDIO_ENABLED=false` in its
`.env` does the same, and `TELO_CONTROL_PLANE_STUDIO_URL=https://studio.example.com` serves
Studio at a host of its own, which your proxy leads to the same machine.

On a machine it needs Linux with cgroup v2 and nf_tables with NAT, Docker 26 or newer (Engine API
1.45) with its Compose plugin, and root. The one argument is the address the machine is
reached at.

**With a domain.** The control plane answers at `https://telo.<domain>` and
applications at `<label>.<domain>`, so one wildcard DNS record, `*.<domain>`, points at
the machine. Ports 80 and 443 belong to its proxy.

```sh
curl -fsSL https://telo.sh/control-plane.sh | sudo sh -s -- apps.example.com
```

**With an IP address, no domain.** The control plane answers at `https://<IP address>`
and applications at ports 20000–29999 of it, all under a certificate authority of the
machine's own, which a sign-in carries the fingerprint of. Let the firewall admit TCP
443 and 20000–29999. Applications there are told apart by port alone, and a browser
scopes cookies to a host, not a port: **every application on the machine shares its
cookies**, so one can read and overwrite another's. Use a domain for applications that
hold sessions.

```sh
curl -fsSL https://telo.sh/control-plane.sh | sudo sh -s -- 203.0.113.10
```

| Option | |
| --- | --- |
| `--behind-proxy[=<address:port>]` | Behind a proxy of yours: the machine answers on one plain-HTTP listener, `127.0.0.1:8080` by default. Needs a domain. See [Behind your own proxy](#behind-your-own-proxy). |
| `--behind-proxy=off` | Back to answering on 80 and 443. |
| `--trusted-proxies <CIDR,…>` | Your proxy's addresses, whose `X-Forwarded-For` is believed; required where the listener is not loopback's. |
| `--ca <file>` | The PEM certificates of the authority your proxy's certificate is from, where no public authority vouches for the domain; without it such a domain behind a proxy is refused. |
| `--bundle <file>` | Installs from the air-gapped bundle instead of the registry. See [Air-gapped installs](#air-gapped-installs). |

The install ends by printing a `telo auth login tsc_…` line. **Run again**, with the
same arguments it changes nothing. A run without `--behind-proxy` keeps the mode the
machine is in, and `--behind-proxy=off` returns it to 80 and 443 (and unsets what
`--ca` set). A run without `--ca` keeps the authority that is set. A refusal changes
nothing: no Docker, an Engine API below 1.45, port 80 or 443 held by something else (it
prints the command with `--behind-proxy`), an address other than the installed one, or
another release installed — `telo-control-plane upgrade` moves that one.

## Signing in

The `telo auth login tsc_…` line works once, for 15 minutes; `sudo telo-control-plane
sign-in` on the machine prints another. `telo auth login` keeps a deploy token for
that control plane, with the fingerprint of the authority its address is verified by,
and `telo auth status` lists every control plane you are signed in to. A token is sent
to its own address and nowhere else, whatever a workspace marker names.

### Accounts for people

Each person can have an account of their own on the control plane, with a role limited
to projects or stages. Make one on the machine, and send the person the link it prints:

```sh
$ sudo telo-control-plane users add ana@example.com --role deployer --project shop
Set-password link for ana@example.com, single use, valid 15 minutes:
  https://telo.apps.example.com/sign-in?invite=tin_eyJhZGRyZXNzIjoiaHR0cHM6Ly90ZWxvLmFwcHMuZXhhbXBsZS5jb20iLCJzZWNyZXQiOiJSazdXcTJadDlMYzRYbjFCdjhNc1FwM1R5NlVhMEllNU9qMktoN0dmNERkIn0
$ sudo telo-control-plane users list
owner             admin      all projects     sign-in code
ana@example.com   deployer   projects: shop   password set
bo@example.com    viewer     all projects     invited, link expired
$ sudo telo-control-plane users reset bo@example.com
$ sudo telo-control-plane users remove bo@example.com
Removed bo@example.com; their sessions are deleted and their tokens revoked.
```

A person signs in with their email and password at `https://<address>/sign-in`, which is
where `telo auth login https://<address>` sends the browser, or a device code shows the way
on a machine with no browser. A sign-in is bound to a key that never leaves the browser or
the CLI, ends after 14 days unused or 90 days in any case, and ends at once when its
account is removed. After three wrong passwords in a row an account waits a second
before the next try, doubled each time up to 15 minutes. The account a `tsc_` sign-in
code signs in as is the owner, an admin of everything.

### Signing in through your identity provider

To let people sign in with your organization's OpenID Connect provider, register a
client there with the redirect URI the command prints, then:

```sh
$ sudo telo-control-plane identity-provider set --issuer https://login.example.com --client-id telo --client-secret-file /root/telo-oidc-secret
Sign-in through https://login.example.com is on. Redirect URI to register there: https://telo.apps.example.com/oauth/callback
Nobody from it has an account until a trust matches: telo deploy trusts add oidc --issuer https://login.example.com --claim <name>=<value> --role <role>

# on your computer
$ telo deploy trusts add oidc --issuer https://login.example.com --claim groups=telo-editors --role deployer --all-projects
```

Only users whose ID token carries the claims of a trust get an account, with that
trust's role and limits; their claims are matched again at every sign-in and refresh,
so deleting the trust ends their sign-ins. A trust with no `--claim` admits every user
of the provider, and `--no-projects` gives them no project. Someone you added with
`users add` signs in through the provider by the same verified email and keeps the role
you gave them. `identity-provider show` prints the settings; `identity-provider unset`
turns it off, and the accounts it made then sign in with a link from `users reset`.

### Studio hosted elsewhere

A page of another origin may sign in to the control plane and call it only once its
origin is listed; a sign-in that would send a token anywhere else is refused. Studio desktop's webview origins (`tauri://localhost`, `http://tauri.localhost` and `https://tauri.localhost`) are always admitted, so a desktop user needs no `origins add`, and `origins add` refuses them.

```sh
$ sudo telo-control-plane origins add https://studio.example.org
https://studio.example.org may now sign in.
$ sudo telo-control-plane origins list
https://telo.apps.example.com   (this control plane)
tauri://localhost               (Studio desktop)
http://tauri.localhost          (Studio desktop)
https://tauri.localhost         (Studio desktop)
https://studio.example.org
$ sudo telo-control-plane origins remove https://studio.example.org
https://studio.example.org may no longer sign in; its tokens are revoked.
```

The first deploy writes the control plane's address and the project's id into
`telo-workspace.yaml` — the [`deploy:` block](/learn/workspaces#deploying-telo-and-deploy)
— so a colleague's sign-in and a pipeline reach the same project. Outside a workspace,
`telo deploy projects link` writes `.telo/deploy.json` in the current directory instead.

## Behind your own proxy

With `--behind-proxy` the machine answers plain HTTP on one address, and your proxy has
**one rule, once**: `*.<your domain>` goes there, with `Host` kept. Certificates are
your proxy's. Nothing in your proxy changes for a deploy, an application or a need; a
custom domain is added to the same rule, with its certificate.

```sh
curl -fsSL https://telo.sh/control-plane.sh | sudo sh -s -- apps.example.com --behind-proxy
```

The rule says four things besides where requests go:

- **No limit on a request body, and none buffered**: an application archive is up to
  100 MiB, and a prepared version up to 2 GiB.
- **Answers passed on as they come**: logs are followed, and an application's streams
  are; upgrades are passed on, so a WebSocket stays open.
- **A read timeout of at least 130 seconds**: requests are held while an application
  that writes alone is replaced (30 s) and while the control plane starts (120 s).
- **A proxy in a container has a loopback of its own** and cannot reach the machine's:
  give `--behind-proxy` an address of the machine that container reaches, and its
  network as `--trusted-proxies`.

`X-Forwarded-For` holds who asked and nothing that client wrote, and
`X-Forwarded-Proto` the scheme it asked by. What a client writes of itself is believed
from `--trusted-proxies` alone, and applications never reach the listener. An
application sees one address in `X-Forwarded-For`, the client's — whether it was asked
directly, through your proxy or through another machine's — so it trusts one hop. For nginx:

```nginx
server {
    listen 443 ssl;
    http2 on;
    server_name *.apps.example.com;
    ssl_certificate     /etc/ssl/apps.example.com.pem;
    ssl_certificate_key /etc/ssl/apps.example.com.key;
    client_max_body_size 0;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $telo_connection;   # map: upgrade, or close
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_read_timeout 1h;
        proxy_send_timeout 1h;
    }
}
```

The same rule for
[nginx](../../apps/agent/tests/front-proxies/nginx.conf),
[Caddy](../../apps/agent/tests/front-proxies/Caddyfile),
[Traefik](../../apps/agent/tests/front-proxies/traefik.yaml) (with
[its rule](../../apps/agent/tests/front-proxies/traefik-rule.yaml)) and
[HAProxy](../../apps/agent/tests/front-proxies/haproxy.cfg).

Where no public authority vouches for the domain, pass `--ca <file>` with your proxy's
authority, so every token names the certificate clients will see.

## What is on the machine

- `/opt/telo-control-plane/.env` (`0600`): what the install was asked for.
- `/opt/telo-control-plane/releases/<version>/`: `compose.yaml`, `release.dsse.json`,
  `release-keys.dsse.json`, the host command `telo-control-plane` and
  `THIRD_PARTY_NOTICES` (the Caddy and lego images the machine runs, their digests,
  sources and licence texts), written whole after Telo's release signature is
  verified. `current` links to the release in use; the two newest are kept.
- `/usr/local/bin/telo-control-plane`, a link to the current release's host command.
- `/var/lib/telo-control-plane`: the control plane's store, blobs, keys, its own
  certificate authority and backups.
- `/var/lib/telo-agent`: the agent's records and your applications' volumes
  (`volumes/<id>`).

The Compose project `telo-control-plane` has two services, `control-plane` and
`agent`. The proxy and every application are the agent's own containers, so
stopping the project stops no traffic. Stopping the agent leaves every application
running. A machine started with the agent stopped serves no application until the agent
starts; its proxy answers meanwhile and holds requests for up to 30 seconds. The install
also makes the machine's own target, which prepares versions for every other, and its
agent enrolls by itself.

## Commands on the machine

`telo-control-plane` needs `sh` and `docker` alone.

| Command | |
| --- | --- |
| `sudo telo-control-plane sign-in` | Prints a single-use `telo auth login` line, good for 15 minutes. |
| `sudo telo-control-plane tokens create --name <name> --role <viewer\|deployer\|admin> [--project <id>]… [--stage <id>]… [--expires <instant\|30d>]` | Makes a deploy token, shown once; `tokens list` and `tokens revoke <id>` beside it. A token stops working at its end, after 90 days unused, or when revoked. |
| `sudo telo-control-plane users add <email> --role <viewer\|deployer\|admin> [--project <id\|slug>]… [--stage <id\|slug>]…` | Makes an account and prints its set-password link, single use, for 15 minutes; `users list`, `users reset <email>` (another link) and `users remove <email>` beside it. |
| `sudo telo-control-plane identity-provider set --issuer <url> --client-id <id> --client-secret-file <file>` \| `show` \| `unset` | Federates sign-in to an OpenID Connect provider; a trust decides who of it has an account. |
| `sudo telo-control-plane origins add <origin>` \| `remove <origin>` \| `list` | The page origins besides the control plane's own and Studio desktop's that may sign in; removing one ends its sign-ins. |
| `sudo telo-control-plane ca set --input <file>` \| `show` \| `unset` | The authority the control plane's address is verified by, as PEM certificates; `show` prints them and the SHA-256 new tokens name, which a pipeline pins. |
| `sudo telo-control-plane backup --output <file>` | A backup of the store, taken while it serves. |
| `sudo telo-control-plane restore --input <file>` | Brings a backup back; the control plane stops meanwhile. |
| `sudo telo-control-plane upgrade [--bundle <file>]` | Moves to the newest release. |
| `sudo telo-control-plane uninstall [--purge] [--yes]` | Removes every application, on the other machines enrolled here first, then the control plane and this machine's agent. |

**`upgrade`** has the installed control plane fetch the newest release and verify Telo's
signature — never moving to an older one — pulls its images, takes a backup while
serving (`/var/lib/telo-control-plane/backup-before-<version>.sqlite`), makes the new
release current and starts the control plane, then the agent. A release that does not
start is put back, with the backup restored if its store had moved on. Agents on other
machines move themselves to the control plane's release (below).

There is nothing to do for an upgrade of an agent. Applications keep running as they
were. An application that writes a volume the old agent gave to user 1000 gets one
handover at its first rollout after the upgrade: its instances drain and end, the volume
is given to the application's own user, and the new version starts, with requests waiting
at the proxy as when a version that writes alone is replaced, instead of the usual
overlap of old and new.

**`uninstall`** asks first unless `--yes` is given, and refuses without a terminal and
without it; its question names every other machine enrolled here. It first asks each
other machine's agent to remove everything this control plane put there — its
applications, its proxy and the agent itself — and waits: for each until it answers, for
one that does not answer until it has been silent for a minute, and ten minutes at most.
It prints a line per machine, `eu-1: removed everything`, or for one that did not answer
the command to run on it once it is on:

```sh
sudo docker start telo-agent && sudo docker exec telo-agent /telo-agent teardown --yes
```

Then it removes this machine's applications and proxy, both services and their images,
`/opt/telo-control-plane` and the link, and **keeps** `/var/lib/telo-control-plane` and
every machine's volumes and identity, printing both paths: installing again for the same
address brings everything back, and running the install line again on each other machine
brings that machine back, with no token. `--purge` also deletes the volumes and the
identity of every machine (its command gains `--purge`), each machine's
`/var/lib/telo-agent`, and `/var/lib/telo-control-plane` with its backups; a
`/var/lib/telo-agent` holding what is not the agent's stays, and `uninstall` names
it and what is in it and exits 1. A control plane that cannot be asked leaves the other machines as they
are, and `uninstall` says to run that command on each.

## More machines

Enroll a machine from your computer, then run the line it prints on that machine:

```sh
telo deploy targets enroll eu-1 --base-domain eu.example.com
# it prints one line for each way to run the agent; on eu-1, with Docker:
curl -fsSL https://telo.apps.example.com/agent/docker.sh -o docker.sh && echo '<sha256>  docker.sh' | sha256sum -c - && sudo sh docker.sh
# or, on a Linux machine with systemd and no Docker:
curl -fsSL https://telo.apps.example.com/agent/install.sh -o install.sh && echo '<sha256>  install.sh' | sha256sum -c - && sudo sh install.sh
```

The `docker` line runs the agent as a container, the `systemd` line installs it as the
service `telo-agent.service` (fetching `telo-agent`, Caddy and lego from the control plane and
holding each to a checksum, then asking which driver and, last, for the enrollment token), and the `kubernetes` line installs the agent's chart into a
cluster. A machine is enrolled with one driver: another is a new target, after
`telo-agent teardown`, and `telo-agent enroll --replace` enrolls the machine as another target
with the same driver. `sudo sh install.sh --uninstall --purge` removes what `install.sh`
installed, the agent's state and configuration included.

The line fetches the script from the control plane and checks it against the hash the
control plane's release signed before it runs (for `install.sh`, the hash of the bytes this control
plane serves of it, with its own address written in); where the control plane's address is
vouched for by its own authority rather than a public one, it fetches with `curl -k`,
since the hash is what the script is held to. The script asks for the enrollment token
at the terminal, hidden, so no process list or shell history shows it; a token is
single-use and lasts 15 minutes. It then trusts only the authority the token names. It
takes `--behind-proxy[=<address:port>|off]` and `--trusted-proxies <CIDR,…>` after
`docker.sh`, as the control plane's install does. The machine reaches the control
plane outward only; nothing connects to it. It needs no other internet access: the
agent, its images and Telo releases come from the control plane, and Docker's own
configuration and logins are never touched. The control plane's registries are read as
its machine's network reaches them: anything a registry it reaches serves without a
credential can be read into a closure by whoever may deploy, so give the control plane
no network reach its targets lack, or limit its egress. A machine of another architecture than the
control plane's joins an air-gapped control plane once that architecture's bundle is
brought in (below); until then the script says which bundle.

The agent moves itself to each release of the control plane it is enrolled with, fetching the new
agent from the control plane's `/agent/download/…`, which no generation of the agent protocol
changes: an agent too old to speak the control plane's generation still finds its way there,
unless it is set to `update: manual`, in which case it waits and its logs say to run the install
line again. A machine whose agent was installed before it was called the agent (the container
`telo-deploy-agent`, `/var/lib/telo-deploy-agent`) moves in place too and keeps its identity and
everything it runs; running the install line there again changes nothing. The commands below that
name the container `telo-agent` and `/telo-agent` name `telo-deploy-agent` and `/telo-deploy-agent`
on such a machine. A stage runs there once you
place it there:

```sh
telo deploy stages create eu --target eu-1
telo deploy promote shop eu
```

`--grant prepare` at `enroll` lets a machine prepare versions too. `telo deploy targets
test eu-1` names whatever the machine lacks. To move what runs on a machine to another,
see [Draining a machine](#draining-a-machine); to take a machine away, see
[Removing a machine](#removing-a-machine).

### The agent's configuration

`/etc/telo-agent/config.yaml` is optional, and every member of it is. Its
`limits` cap what the control plane may give the target, each at the path of the
setting it caps; a setting written above one is refused there.

```yaml
limits:
  memoryMiB: 6144                # all applications together
  instance: { cpuMillicores: 2000 }
  preparation: { timeoutSeconds: 900, memoryMiB: 1536, cpuMillicores: 2000 }
  grants: []                     # which grants are honoured here; left out, all of them
network: { pool: 10.214.0.0/16 } # the addresses applications are given
proxy:
  memoryMiB: 256                 # the most the proxy may use
  acme:                          # another authority than Let's Encrypt
    directory: https://ca.example.com/acme/directory
    email: ops@example.com
  certificates:
    - hosts: ["*.apps.example.com"]
      dns: { provider: cloudflare, environment: { CF_DNS_API_TOKEN_FILE: /etc/telo-agent/cloudflare } }
update: automatic                # or manual
```

**The agent moves itself** to the control plane's release, after verifying Telo's
signature and never backwards; a release that cannot reach the control plane within
three minutes is put back. `update: manual` here, or `telo deploy targets update <target>
--update manual`, keeps it where it is.

## Draining a machine

```sh
telo deploy targets drain eu-1 --to eu-2
```

From then on nothing new lands on eu-1: every stage, and the default placement, that
named it names eu-2, and a stage, an app or a default placement naming eu-1 is refused.
What already runs there keeps running and can still be deployed. Every application on
eu-1 then moves to eu-2, a few at a time: each move is a deployment of what it runs,
with the values it was deployed with, and eu-2's instances are healthy before eu-1's
stop. An application that runs nothing — never deployed, suspended, or deleted and still
restorable — moves at once, or once its volumes are copied. Applications without volumes
move first. Without `--to`, the destination is the default placement
when that is another machine, else the only other one.

A move that cannot be made — no room on eu-2, an archive that must be prepared again
for eu-2's platform and is no longer kept — leaves that application serving on eu-1. The
command follows the moves until nothing more moves by itself, one line per application:

```text
  shop · production  moved
  blog · production  moving (preparing)
  stats · staging    blocked capacity_exceeded There is no room for this where the environment runs. (2 instances of 512 MiB, where 768 MiB are there in all)
```

and exits 1 while one is blocked. Free what it names and run the same command again:
nothing is tried again by itself. `--no-wait` returns at once, Ctrl-C leaves the drain
running, and `telo deploy targets show eu-1` prints the same lines at any time;
`telo deploy targets list` shows eu-1 `draining`.

**No address changes.** An application keeps the base domain it
was first given (`shop-production-k3x9q2.eu.example.com`) wherever it runs, and once
nothing is left on eu-1 its base domains become eu-2's. While its move is put in place
eu-1 already hands each of its addresses to eu-2's proxy — verified by eu-2's own
authority, with the client's own address — and it stops the application only once that is
in force, so the addresses answer throughout, and go on answering through eu-1 until DNS
leads them to eu-2. An application moved back to a machine that still forwards it to
the other answers there, for the other machine, what it forwards, so no request is sent
back and forth. Each of these steps loads a proxy's configuration, with what that does to
connections (see [What a deploy does to connections](#what-a-deploy-does-to-connections)):
every request a proxy has begun reading is answered. Once nothing is left, the command
names the records to change:

```text
Point these records at eu-2 (198.51.100.7), then delete eu-1:
  *.eu.example.com  (https://shop-production-k3x9q2.eu.example.com, https://blog-production-x8k2m1.eu.example.com)
  example.com  (https://example.com)
  telo deploy targets delete eu-1
```

A custom domain whose record is a CNAME to the application's own host follows the base
domain's record; one at a zone's apex, which holds A / AAAA records to the machine, is
named itself. The control plane asks DNS where each address leads every 30 seconds: once
one leads to eu-2 its certificate there is obtained at once, and once it has led away
from eu-1 for longer than DNS lets an answer be kept, plus 30 seconds, eu-1 stops answering
it: a resolver may still hold the answer that led to eu-1 until then. `telo deploy targets
list` shows eu-1 `forwarding`, and `telo deploy targets show eu-1` lists each address
with whether it still leads there, until the last one is let go. Without a domain, an address is
eu-2's address and port from the move on, and the old one answers through eu-1 until eu-1
is deleted. Behind a proxy of yours, eu-2's proxy must listen where eu-1 reaches it: one
installed with its listener on loopback blocks every move of an application with an
address, naming the listener, until its install is run again with
`--behind-proxy=<address:port>` on an address the other machines reach.

### Applications with volumes

An application's volumes move with it, copied through the control plane while it goes on
serving on eu-1. eu-1 sends a first copy, then rounds of what changed since, each one
shorter than the one before; meanwhile eu-2 has everything else of the application ready,
its addresses already leading there. Once a round takes 10 seconds or less, eu-1 stops the
application and sends the last round, and eu-2 starts it as soon as that round is
verified, byte for byte. **Requests that arrive meanwhile wait at most 30 seconds** —
the hold an application writing alone always has while it is replaced — and none that
reached an instance fails. The move shows how far the first copy got (`Copying volume
data, 1.2 of 8.0 GiB.`) and, once the application is healthy on eu-2, eu-1 deletes its
copy.

A volume written faster than it is copied never gets a short round: after 8 rounds, or a
round no shorter than the one before, the application is stopped anyway for about as long
as the last round took, and the move's events say so:

```text
Volume `data` changes faster than it is copied: the app stops for about 40 seconds while the rest is copied; requests waiting longer than 30 seconds are refused.
```

Move such an application when it is quiet.

Before eu-2 is sent anything, its room is checked: its free disk, less what other copies on
their way to it still need and the 10 % it keeps free, must hold the application's
volumes, or the move is blocked `storage_unavailable` naming every number. The same check
runs again before eu-1 stops the application, counting only what eu-2 does not hold yet. A move that
fails before eu-1 stops the application leaves it serving there on its own data. One that
fails after eu-2 started it — its instances did not become healthy — copies back what
eu-2 wrote: meanwhile eu-1 holds the application again, waiting for that copy, its
addresses answering on eu-1 — every TLS handshake completes — and requests held up to 30
seconds, and it starts as soon as the copy is verified. If eu-2 does not answer for 5
minutes, eu-1 starts on its data as it stopped, and the move says that what was written on
eu-2 was not brought back.

`telo deploy targets undrain eu-1` stops the drain: eu-1 takes new applications again,
every move eu-1 has not yet handed over — it has not begun stopping the application for
the last round of its volumes, nor been given its addresses to forward — is canceled, the
application serving on eu-1 and its copies on eu-2 deleted, the moves past that point
finish, and what moved stays on eu-2, as do the stages pointed at it.

## Removing a machine

```sh
telo deploy targets delete eu-1
```

A target is deleted once no environment is on it, even a deleted one that can
still be restored, no stage names it and no volume is on it — its editor sessions are
[deleted with it](#editor-sessions); otherwise it is refused, naming the
environments and [`telo deploy targets drain eu-1`](#draining-a-machine), which moves
them. Base domains it still has go to the machine running applications under them. The control plane's own machine is never deleted this way: `uninstall`
removes it. A deleted target takes nothing more and is offered as no placement, and
whatever it was preparing goes to another machine. Its agent then removes everything
the control plane put on the machine — applications, volumes, the proxy, its identity,
its records and its own container — and the target is gone when the agent says so.
Before it asks, the command names what the machine runs that the control plane does not
know, which would be lost with it, and each address it still forwards — one DNS already
leads elsewhere among them, since a resolver may still hold the record that led to it —
which stops answering through it with it; with nothing to name it asks nothing, and `--yes`
asks nothing either.

The command follows the machine until the target is gone, up to ten minutes while its
agent is connected, and stops once the agent has not been connected for a minute:

```text
eu-1's machine removed everything.
```

or, for a machine that is off:

```text
eu-1's machine has not answered; it removes everything when it next connects. To do it now, run on it:
  sudo docker start telo-agent && sudo docker exec telo-agent /telo-agent teardown --yes --purge
If the machine is gone for good: telo deploy targets revoke eu-1
```

Meanwhile `telo deploy targets list` shows it `deleting`. `telo deploy targets revoke
eu-1` removes a deleted target at once, and one whose machine never answers is removed
180 days after it was deleted; that machine's agent is then refused by the control plane
and goes on running what it ran until the command above is run on it. `--no-wait`
returns as soon as the target is deleted.

On the machine itself, `sudo docker exec telo-agent /telo-agent teardown
--yes [--purge]` does the same without the control plane: the running agent removes
everything, prints the result, and removes its own container once the command has
ended. Without `--purge` exactly four entries stay in `/var/lib/telo-agent`:
`identity.json` (who the machine is), `ca/` (its own authority), `release-keys.dsse.json`
(the release keys it trusts) and `volumes/` (your applications' data), so the install
line run again brings the machine back as itself. With it the directory
goes too, removed by a short-lived container, `telo-agent-teardown`, once the
agent's own is gone; a file there that is not the agent's is left, with the directory
and that container, whose output (`sudo docker logs telo-agent-teardown`) names
what is left. Either is safe to run again: where nothing of the agent's is left it locks
nothing, makes nothing, removes with `--purge` a lock or socket left behind, prints
``Nothing of the agent's is in `/var/lib/telo-agent`: there is nothing to remove.``
and exits 0.

## Editor sessions

The control plane also serves Studio's editor: its discovery names the runner protocol's
address (`"runner": "https://telo.apps.example.com/runner/v1/"`), so Studio needs one
address for editing and deploying, and every account of the control plane, viewers
included, may hold sessions. A session is one workspace of one account, placed on a
target and kept there for life, since its storage is there. Its apps' ports are
`https://<port>-<session id>.<base domain>` and Studio reaches the session at
`https://<session id>.<base domain>`, both under the target's default base domain, so the
target's one wildcard certificate covers environments and sessions alike. Terminal, file
and debug traffic goes from the browser to the target's edge and on to the session; it
never passes the control plane.

On a Docker or systemd target the edge routes every session host by one route,
`*.<base domain>`, placed after every application's route and leading to the target's
session router: session churn changes nothing at the edge, so it reloads for no session
and cuts no application's connection. The router is the container `telo-router` (Docker,
started again by the engine whenever it ends) or the unit `telo-router-<sha256>.service`
(systemd), outlives the agent, and answers a host it does not route `404 host_unrouted`.

On a Docker target a session is a network of its own, isolated as an application's is, and
containers on it, each as the session's user with no capability and a read-only root:

- `telo-<machine>-session-<session id>`, the workspace container, whose one process is the
  session's front;
- `telo-<machine>-session-<session id>-app-<app>`, one per app, in the image of the telo
  release the app runs on, where its runs run;
- `telo-<machine>-session-<session id>-agent`, the session agent's, where there is one.

They share what `sessions.resources` gives one session: the front takes a quarter of its
memory and processor at most, and no more than 128 MiB and 250 millicores, and the app and
agent containers share the rest alike, resized as apps come and go. They run as
`sessions.user` where `/etc/telo-agent/config.yaml` names one, and otherwise as a uid of the
session's own, the session's files being that user's. A restarted agent finds them by
their labels and touches no run. An app container that ends by itself is made anew, and
the run it held is reported ended.

Every target starts taking no sessions, the control plane's own machine included. An
admin turns them on per target:

```sh
$ telo deploy targets update eu-1 --max-sessions 4
Any account of this control plane, viewers included, may now run code on eu-1, isolated from its environments.
eu-1  systemd  isolated  sessions 0 of 4  available: behind a proxy of yours
$ telo deploy targets show eu-1
eu-1  tgt_…  systemd  ready  agent connected 0.144.0  eu.example.com
  sessions 1 of 4  available: behind a proxy of yours
  desktopHost  unavailable: desktop_host_unavailable — Only This computer runs desktop apps.
```

A target takes sessions only while its capability `sessions` is available: it has a
default base domain, and every host below it is served without a certificate per host —
a wildcard certificate for it (`proxy.certificates` in `/etc/telo-agent/config.yaml`, by
DNS-01 or from files), certificates held by a proxy of yours, or the machine's own
authority — where the control plane's address has an authority of its own, an intermediate
of it the control plane signed for that domain (below). A target with no base domain, or one that gets certificates per host, is
`sessions_unavailable`: a certificate per session would spend the weekly budget your
production addresses need. A new session goes to the ready, undrained target that takes
sessions with the most free slots and room for one more session's resources (what
`sessions.resources` in the agent's configuration gives each), ties broken by id. With
none, creating one is refused naming every target and why:

```text
No target takes sessions: local (sessions_unavailable: no base domain), lab-2 (max 0). An admin gives a target a wildcard certificate, or runs `telo deploy targets update <target> --max-sessions <n>`.
```

- Each account has one session per workspace.
- A session with no editor attached for five minutes is suspended, and so is one that has
  run six hours; resuming rebuilds it where it is, its storage kept. One suspended or
  failed for 30 days is deleted.
- Lowering `--max-sessions` stops nothing. Resuming while the target runs as many as it
  takes is refused `overloaded`, to be tried again shortly; on a target that no longer
  takes sessions it is refused `session_target_unavailable`, and the workspace's session
  is started anew, its app data and agent conversation lost.
- A drained target takes no new session; the ones on it keep running and resume there.
- `TELO_CONTROL_PLANE_MAX_SESSIONS_PER_OWNER` caps the sessions one account runs across
  every target; past it a session is refused `too_many_sessions`. Unset, there is no cap.
- Deleting a target deletes its sessions with it, after `telo deploy targets delete` names
  each one's owner and workspace (`--yes` asks nothing); `users remove` deletes the
  account's sessions.

```sh
$ telo deploy targets delete eu-1
eu-1 holds 2 sessions, deleted with it:
  ana@example.com  shop     running
  bo@example.com   billing  suspended
Delete eu-1 and these sessions? [y/N] y
```

### The session agent

Every session can be offered one co-resident agent, a Telo application run beside its
apps from a module reference, on every kind of machine. Describe it in a file and name the
file in `/opt/telo-control-plane/.env`; each secret it lists is read from its own variable,
so no secret sits in the file:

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
TELO_CONTROL_PLANE_SESSION_AGENT_SECRET_ANTHROPIC_API_KEY=sk-ant-api03-…
```

`port` is the number the router leads the agent's host to, and `portEnv` the variable the
agent is given it through, so it listens where it is routed. `portEnv`, `tokenEnv` and
the names under `env` and `secrets` are all different variables. The control plane
refuses to start on a file with a key it does not know, without `portEnv`, with a
variable named twice or a secret whose variable is unset. Each time a session's workload is made the agent gets a new
token, through `tokenEnv`, which Studio is given with the agent's address. An app that
declares the agent's port runs without the agent, and the session says so on its stream.

## Air-gapped installs

The bundle `telo-control-plane-<version>-linux-<arch>.tar`, published with each control
plane release beside `control-plane.sh`, holds the release, its images, the Caddy and lego images and the telo
release it deploys with:

```sh
# control-plane.sh and the bundle, both from the control plane release, carried to the machine
sudo sh control-plane.sh apps.example.com --bundle telo-control-plane-<version>-linux-amd64.tar
```

Everything it holds is verified against Telo's signature and served from the control
plane's mirror before the agent starts. A later release comes the same way, `sudo
telo-control-plane upgrade --bundle <file>`; a telo release bundle,
`telo-<version>-bundle-linux-<arch>.tar`, is only brought in, so deployments can run on
that telo with no network and nothing restarts. The bundle of another architecture,
`sudo telo-control-plane upgrade --bundle telo-control-plane-<version>-linux-arm64.tar`
for the same version, brings that architecture's images in for the machines that need
them, and restarts nothing. Whatever the mirror fetched once is served again when its
registry cannot be reached. A release it holds and has verified is served by its
version without asking its registry at all, so a release brought in by a bundle is used
even where the registry is reachable and has none, or has something else.

### Packages a source build fetches

A workspace deployed as it is edited (a version of type `source`, what Studio sends) is
built on one of your machines by the deployment's telo, which fetches each package the
workspace's `package-lock.json`, `npm-shrinkwrap.json` or `pnpm-lock.yaml` fixes and
holds its bytes to the lockfile's `integrity`. Those fetches go through the control
plane, which keeps every package it fetched by its URL and serves it again when the
registry cannot be reached: an install that built a workspace once builds it again
offline. A package that does not match its lockfile fails the build, so nothing the
control plane keeps is trusted.

Where your machines reach no public registry, name your own npm mirror; a package of
`https://registry.npmjs.org/` is then asked there at the same path, as npm's
`replace-registry-host` does, over the control plane machine's network:

```sh
# /opt/telo-control-plane/.env
TELO_CONTROL_PLANE_PACKAGE_UPSTREAM=https://npm.acme.example/repository/npm-proxy/
```

A source is built once per project and telo release: deploying the same workspace to
another stage, redeploying or promoting it uses the archive built the first time.

## Addresses and certificates

An environment's main address is `https://<label>.<base domain>`, every other public
need's `https://<label>--<need>.<base domain>`; the label (`<app>-<stage>-<6 random>`)
is fixed for the environment's life, and so is the base domain, its machine's default
when it was first given an address: `telo deploy targets update eu-1
--default-base-domain` changes what new applications get, never an existing address. An application declares the addresses it needs as
[`Telo.PublicUrl` needs](/learn/providing-needs#public-addresses), and the control plane
supplies them; no domain is written in a manifest.

`telo deploy domains add shop shop.example.com` checks the domain, then shows the DNS
records to create — a TXT record at `_telo.shop.example.com` proves it, and one record
set leads to it: a CNAME to the application's own host, or, at a zone's apex, which can
hold no CNAME, A / AAAA records to the machine, with a note that an ALIAS or ANAME to the
application's host follows it instead where your DNS provider offers one. Where the DNS
could not be asked, both are shown, each saying which applies. Once proven it is
assigned and rolled out, also after the command has ended; `--extra` adds a further domain to a need that declares
`customDomains`, with no restart. `telo deploy addresses list` says what is wrong with
an address: `routing_unavailable` where it cannot be routed, `public_url_unreachable`
where it is routed and has no valid certificate — the application serves, and a
deployment never fails on it.

**Certificates** are obtained per host from Let's Encrypt, which issues at most 50 new
ones a week for one registered domain. A wildcard certificate for the base domain
lifts that limit: obtained by DNS-01 (`proxy.certificates` with `dns`, run by the
official lego image with that credential alone) or provided as files (`files: {
certificate, key }`, replaceable at any time with no command). Where no public
authority vouches for a host, it is the machine's own, served at
`/.well-known/telo-ca.pem`.

**Private domains.** Where the control plane's address is verified by its own authority
(a domain such as `deploy.internal`), Studio, `telo` and every agent trust that one
authority alone, so a machine's hosts below its target's base domains are issued from an
intermediate of it rather than from the machine's own authority. The agent makes the
intermediate's key on its machine, where it stays, and the control plane signs it for the
target's base domains alone — never an address, nor the control plane's own name — for 7
days, again 5 days before it ends and whenever the target's base domains change. Each host
gets a certificate of its own at its first visit, never a wildcard, and a session's hosts
only while the session runs there. An address and any other name keep the machine's own
authority. No target but the control plane's own may have the control plane's own name as
a base domain. An authority you named with `ca set` signs none, since the control plane
holds no key of it: such a machine's hosts under a private domain are not verified by
clients, and its target takes no sessions until `ca unset` or a wildcard certificate of
yours for the base domain.

## What a deploy does to connections

A new version starts beside the old one, one instance at a time plus one. It is
healthy when [`GET /readyz`](/deploy/production#readiness-without-a-route) answers 200
and its main port accepts connections, both for 10 seconds; then new connections go to
it and the old one drains. One that ends first, or is not healthy in time, changes
nothing that serves. A server bound to `127.0.0.1` never becomes healthy: leave
`listen.address` unset.

Three bounds, per environment, apply to a rollout: an instance has 300 seconds to become
ready (`startSeconds`), 10 seconds from losing traffic to being stopped
(`drainSeconds`), and 60 seconds from being asked to stop to being killed
(`stopSeconds`). A new environment starts with those; `PATCH` of its `timeouts` changes
them, each up to 3600 seconds.

The proxy is touched as little as possible:

- **A new version, a restart and a scaling change nothing of it**: where an
  application's one address leads is changed in the kernel, for new connections. So
  they cut no request, connection, stream or WebSocket of another application, and
  open none to an instance that is leaving.
- **A new or removed address, a suspension, or another certificate loads its
  configuration.** No request the proxy has begun reading is cut, nor a stream or
  WebSocket before 24 hours, and HTTP/2 clients are told to open a new connection for
  what they had not sent. Over HTTP/1.1 it closes idle connections, and may close one
  opened at that instant without answering it; that request never reached the
  application, so a client may send it again whatever its method. It waits up to 30
  seconds for requests another application holds; one held longer is answered 502.
- **An application that writes alone** (a `single-writer` durable directory) stops
  before its next version starts; requests wait for it, up to 30 seconds.

An application runs at least one instance. Running none is `telo deploy suspend`, and
a suspended application answers 503 at once until `telo deploy resume`.

## Memory

Measured idle, on images built from source: the control plane about 2.5 MiB, an agent about
1.3 MiB, and Caddy about 17.8 MiB unreclaimable. The control plane and the agent run with no memory
limit; the proxy is held to `proxy.memoryMiB`, 256 MiB unless the agent's configuration
says otherwise.

## Backups and restore

The store is backed up once a day, and before a new release changes its schema; the
newest seven of each are kept under `/var/lib/telo-control-plane/backups`
(`TELO_CONTROL_PLANE_BACKUP_URL` moves them, to a directory or a bucket). `sudo
telo-control-plane backup --output <file>` writes one while serving. A backup holds the
encryption key when the control plane generated it, so whoever has the file has every
secret; a key you supply is in none. Archives, prepared versions and application
volumes are in no backup: `telo deploy volumes list` prints where each volume lives.

`sudo telo-control-plane restore --input <file>` brings a backup back. **What the
agents run is adopted, and nothing is rolled back**: a machine ahead of the backup
reports what it was told, values included, and the store takes it over. The
environment's values become those of what runs, except one you set since the restore,
and a machine set up again runs the same. A backup older than a drain leaves each moved
application where the machines say it runs, with its volumes: one whose move had finished
stays on the destination with its data, one whose volumes had not all reached it serves
again where it was, on its data as it stopped there, one that had started on the
destination and failed has what it wrote there copied back first, and never do both
copies serve. A deleted application is bound where its volumes' only complete copies are,
and restores there. A volume a machine deleted after the backup is never made again empty
there: `telo deploy volumes list` shows it `failing`, and every deployment of its
application is refused `storage_unavailable` until the machine the application moved to
takes it there with its data, or you delete the volume (`telo deploy volumes delete shop
<volume>`), which lets its need start empty. A copy the backup caught on its way starts
its round again from the first chunk.

## Configuration

Nothing is required. The control plane reads `TELO_CONTROL_PLANE_*` variables from
`/opt/telo-control-plane/.env` — a PostgreSQL store for several replicas, S3 for blobs
and backups, your own encryption key — listed in
[Environment variables](/reference/environment-variables#a-control-plane).

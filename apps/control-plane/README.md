# telo-control-plane

The server a person installs to deploy Telo applications to machines of their own. It serves the [deploy protocol](../../packages/deploy-protocol/README.md) at one address, keeps everything it knows in one store, and runs no application code. One process or several replicas of it are the same control plane: whatever one decides, the store decides for all.

It decides what each target is to run and its agents make it so: [the agents' contract](../../packages/deploy-agent-protocol/README.md) is served at the same address, below `/agent/v1/`.

## Installing it on a machine

On a Linux machine with Docker 26 or newer (Engine API 1.45) and its Compose plugin, as root:

```sh
curl -fsSL https://telo.sh/control-plane.sh | sudo sh -s -- apps.example.com
```

The one argument is the address the machine is reached at:

- **a domain**: the control plane answers at `https://telo.<domain>` and applications at `<label>.<domain>`, so one wildcard DNS record, `*.<domain>`, points at the machine. Ports 80 and 443 are its proxy's.
- **an IP address**: no domain. The control plane answers at `https://<IP address>` and applications at ports 20000–29999 of it, all under the machine's own certificate authority; the firewall admits TCP 443 and 20000–29999.

| Option | |
| --- | --- |
| `--behind-proxy[=<address:port>]` | Behind a proxy of yours: the machine answers on one plain-HTTP listener, `127.0.0.1:8080` by default, and your proxy routes `*.<domain>` to it with `Host` kept. Needs a domain. |
| `--behind-proxy=off` | Back to answering on 80 and 443. A run without the flag keeps the mode. |
| `--trusted-proxies <CIDR,…>` | Your proxy's addresses, whose `X-Forwarded-For` is believed; required where the listener is not loopback's. |
| `--ca <file>` | The PEM certificates of the authority your proxy's certificate is from (`ca set`), where no public one vouches for the domain; without it such a domain behind a proxy is refused. A run without it keeps what is set; `--behind-proxy=off` without it unsets it. |
| `--bundle <file>` | Installs from the air-gapped bundle `telo-control-plane-<version>-linux-<arch>.tar` instead of the registry, and brings what it holds into the mirror before the machine's agent starts, so the agent's proxy and the telo release it carries are served with no network. |

It ends by printing a `telo auth login tsc_…` line. Run again with the same arguments, it changes nothing; refused — no Docker, an API below 1.45, a port 80 or 443 held by something else (it prints the command with `--behind-proxy`), an address other than the installed one, another release installed — it changes nothing either. It never writes `/etc/telo-deploy-agent`.

What it lays down:

- `/opt/telo-control-plane/.env` (`0600`): what it was asked for, which Compose reads.
- `/opt/telo-control-plane/releases/<version>/`: `compose.yaml`, `release.dsse.json`, `release-keys.dsse.json`, the host command `telo-control-plane` and `THIRD_PARTY_NOTICES` (the Caddy and lego images the machine runs, their digests, sources and licence texts), written whole by the installed image after verifying Telo's signature; `current` links to the one in use, and the two newest are kept.
- `/usr/local/bin/telo-control-plane`, a link to the current release's host command.
- `/var/lib/telo-control-plane` (the control plane's, user 65532 and group 0) and `/var/lib/telo-deploy-agent`.

The Compose project `telo-control-plane` has two services, `control-plane` and `deploy-agent` (the container `telo-deploy-agent`, `update: manual`, since Compose owns it); the machine's proxy and every application are the agent's own containers, so stopping the project stops no traffic. Its network carries `deploy.telo.run/role=control-plane`, which closes it to applications. The install makes the machine's own target (`prepare` granted, the domain as its base domain) and the control plane keeps a token in `/var/lib/telo-control-plane/run/enrollment-token`, `0600`, valid for at least five more minutes while that target has no agent, so its agent enrolls by itself, again after its identity is lost.

### On the machine

```sh
sudo telo-control-plane sign-in
sudo telo-control-plane tokens create|list|revoke …
sudo telo-control-plane ca set --input <file> | show | unset
sudo telo-control-plane backup --output <file>
sudo telo-control-plane restore --input <file>
sudo telo-control-plane upgrade [--bundle <file>]
sudo telo-control-plane uninstall [--purge] [--yes]
```

It needs `sh` and `docker` alone. `sign-in`, `tokens`, `ca` and `backup` run in the running container; `restore` stops the control plane, brings the backup back in a one-shot container and starts it again.

**`upgrade`** has the installed image fetch the newest release (or the bundle's) and verify it — never an older one — then pulls or loads its images, takes a backup while serving (`/var/lib/telo-control-plane/backup-before-<version>.sqlite`), makes it current and starts the control plane, then the agent. A release that does not start is put back, with the backup restored if the store moved on.

With `--bundle`, the running control plane first brings every release of the bundle into its mirror (below). The file is either bundle: `telo-control-plane-<version>-linux-<arch>.tar` then upgrades as above, and `telo-<version>-bundle-linux-<arch>.tar`, a telo release, is only brought in — nothing restarts, and deployments can run on that release offline.

**`uninstall`** asks first, naming every other machine enrolled here, unless `--yes` (and refuses without a terminal and without it). It first asks the agent of every other machine to tear down — remove everything this control plane put there, the agent included — and waits for each until it answers, for one that does not until it has been silent for a minute, and ten minutes at most; it prints `<machine>: removed everything`, or for one that did not answer the line to run on it: `sudo docker start telo-deploy-agent && sudo docker exec telo-deploy-agent /telo-deploy-agent teardown --yes[ --purge]`. A control plane that cannot be asked says to run that line on every machine enrolled here. Then it removes this machine's applications and proxy (`telo-deploy-agent teardown`), both services and their images, `/opt/telo-control-plane` and the link, and keeps `/var/lib/telo-control-plane` and every machine's volumes and identity: installing again for the same address brings them back, and the install line run again on each other machine brings that machine back with no token. `--purge` removes every machine's volumes and identity and `/var/lib/telo-control-plane` with its backups too, and `/var/lib/telo-deploy-agent` on each machine once nothing is left in it; one holding what is not the agent's stays, and `uninstall` names it and what is in it and exits 1.

### The image

`telorun/control-plane` holds the one static executable, `/telo-control-plane`, and runs `serve` as user 65532, group 0. Beside the commands below, the install and the host command run six of its own, absent from its usage: `targets create-local --name <name> [--base-domain <domain>]`, `targets teardown [--purge | --list]` (asks every target but this machine's to tear down, waits as `uninstall` says, prints a line per machine and, without `--purge`, then asks for nothing more, so a control plane installed again over the kept store wants what it wanted before; `--list` only prints each such machine and when its agent was heard from), `release import --bundle <file|->` (brings a bundle into the mirror, `-` reading it from standard input; prints `release <product> <version>` per release), `release fetch [--bundle <file>] [--version <version>] --into <directory>` (prints `version <version>`, then `image <repository>@<digest>` per image; with none newer, the running version and nothing changed), `release activate <version> --into <directory>`, and `uninstall --into <directory> [--purge]`, which empties the install's directory and, with `--purge`, the state directory.

## Running it

```sh
telo-control-plane                        # serves
telo-control-plane serve --port 8081      # on another port
telo-control-plane sign-in                # prints a single-use `telo auth login` line, good for 15 minutes
telo-control-plane tokens create --name ci --role deployer --project <id> --expires 30d
telo-control-plane tokens list
telo-control-plane tokens revoke <id>
telo-control-plane ca set --input ca.pem  # the authority the address is verified by; also `show` and `unset`
telo-control-plane backup --output backup.sqlite
telo-control-plane restore --input backup.sqlite
```

`serve` is the default. Every command but `restore` runs beside the control plane, on the same store and the same environment variables. Nothing is required of the environment:

| Variable | Default | Meaning |
| --- | --- | --- |
| `TELO_CONTROL_PLANE_PUBLIC_URL` | `http://localhost:8080` | The one address clients and agents know it by; its path, if any, is part of it. |
| `TELO_CONTROL_PLANE_STATE_DIR` | `/var/lib/telo-control-plane` | `db/`, `blobs/`, `secrets/`, `ca/`, `run/` and `spool/` are below it. |
| `TELO_CONTROL_PLANE_DATABASE_URL` | none | A PostgreSQL (`postgres://…`), for several replicas. Where the server speaks TLS its certificate is always verified, whatever `sslmode` says. |
| `TELO_CONTROL_PLANE_BLOB_URL` | `file://<state>/blobs` | `file:///…`, or `s3://bucket[/prefix][?endpoint=<url>&region=<region>]` with `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and `AWS_SESSION_TOKEN`. Every replica reads the same one, so several on different machines need a bucket. Without `endpoint` and `region`, `AWS_ENDPOINT_URL_S3` / `AWS_ENDPOINT_URL` and `AWS_REGION` / `AWS_DEFAULT_REGION` are read. |
| `TELO_CONTROL_PLANE_BACKUP_URL` | `file://<state>/backups` | Where the daily backups, and the one before a schema change, go; the same forms. |
| `TELO_CONTROL_PLANE_TRUSTED_PROXIES` | none | Addresses and CIDRs, separated by commas or whitespace, of the proxies whose `X-Forwarded-For` is believed. |
| `TELO_CONTROL_PLANE_ENCRYPTION_KEY`, `…_FILE` | generated, on SQLite | One encryption key or several, newest first, separated by whitespace, each 32 bytes of unpadded base64url. |
| `TELO_CONTROL_PLANE_CACHE_MAX_BYTES` | 20 GiB | What the registry mirror keeps. What a telo release is made of goes last, and only once nothing asked for it in 180 days. |
| `SSL_CERT_FILE` | none | A PEM file of authorities trusted beside the public ones for connections this program makes, read once at start. What clients and agents verify *its* address by is `ca set`. |
| `TELO_CONTROL_PLANE_UNRELEASED_IMAGES` | none | A development build's runtime images (below); a build without the feature `unreleased-runtime` refuses to start with it set. |

It listens in plain HTTP, TLS being whoever is in front of it, in two places:

- **TCP**, every interface, at the port of a `PUBLIC_URL` that is plain HTTP on this machine, else 8080.
- **`<state>/run/control-plane.sock`**, mode `0660`, for the machine's proxy and its agent. Whoever reaches it is trusted as a proxy.

The address of a client, which the audit log records, is whoever connected. Where that is the socket or a trusted proxy, it is the right-most entry of `X-Forwarded-For` that is not a trusted proxy itself: every proxy of the operator's own appends whom it heard from, so whatever a client wrote there is further left. From anyone else the header is ignored.

`GET /healthz` is 200 while the store answers. `SIGTERM` takes no more requests and lets those in flight end, for at most 60 seconds. The log is JSON lines on standard output; no header, query, body, value or credential is in any of them.

## Development builds

A build with the cargo feature `unreleased-runtime` (the image needs both build arguments, `CARGO_FEATURES=unreleased-runtime` and `TELO_REQUIRE_RELEASE_ROOTS=0`) also deploys on a telo that is no release: the identity `X+unreleased` of a build made while `X` is pending, as that build's `telo --version` prints it. `TELO_CONTROL_PLANE_UNRELEASED_IMAGES` names the images it runs, comma-separated, each `<registry>/<repository>:<tag>`, at most one per kernel. Such a deployment is resolved from the image's index and labels, read through the mirror — `run.telo.runtime.kernel` (`node`), `run.telo.runtime.abi` and `run.telo.runtime.libc` of each platform, `run.telo.deploy.contracts` — and runs on the image by its digest; a repeat runs on the digest it was resolved to. Nothing of it is verified, kept as a release or listed among `teloVersions`, and a closure prepared by any other telo than the deployment's fails `preparation_failed`, naming both. Without the feature, or without an image, `X+unreleased` is refused 422 `telo_version_unsupported` with `minimum` null. The feature does not compile with `TELO_REQUIRE_RELEASE_ROOTS=1`, which every published build and image sets, so no release runs code nobody signed.

## What it refuses to start on

| Code | Meaning |
| --- | --- |
| `state_in_use` | another control plane runs on the SQLite state directory; it lets go when that process ends, however it ends |
| `store_moved` | the state directory's store was moved to a PostgreSQL that is not named, or the one named is another control plane's |
| `schema_newer` | the store was written by a newer release |
| `encryption_key_required` | PostgreSQL without a key, or a SQLite store whose generated key is gone |
| `encryption_key_mismatch` | the store is encrypted under a key that was not given |

## The store

SQLite in one file by default. **Naming an empty PostgreSQL moves the SQLite store of the state directory there**, in one transaction, at the next start; the SQLite store is marked and never starts again. Set the encryption key first — the generated one is `secrets/encryption-key` — and start the machine holding the SQLite store before any other replica, since one that starts first makes the PostgreSQL its own.

Every value an application is given — variables, secrets, need values, the seed of its generated secrets — is sealed with AES-256-GCM under a data key of its environment, and each data key is wrapped by the encryption key. Rotating that key is prepending the new one, restarting, and removing the old one; no value is written again and no application notices. With several replicas, first append the new key everywhere, so that each can read what another rewraps.

## What is kept

- What was deleted can be restored for 30 days; then, or when it is purged, its rows, its data key and its content go, and its target is told. A purged environment's volumes are deleted with their data.
- A deleted target is kept, taking nothing, until its agent says it removed everything from its machine, until its agent is revoked, or for 180 days.
- An environment keeps its current deployment's version, the previous healthy one, and the newest of the others: 20 of its healthy versions, and 20 GiB of all environments' together. One that is not kept can be deployed again once its archive is uploaded again, or its reference is read.
- An archive is kept for 24 hours after it was stored, and as long as a version that is kept names it.
- A volume no version mounts any more is kept for 30 days, and taken back by a version that declares its need again.
- A domain nobody proved in 7 days is removed.

## Backups

The store is backed up once a day, and before a new release changes its schema, to `TELO_CONTROL_PLANE_BACKUP_URL`; the newest 7 of each are kept. A backup is one SQLite file, whatever the store is, and holds no key.

`telo-control-plane backup --output <file>` writes one while the control plane serves (`0600`, never over a file that is there). It also holds the encryption key **when this program made it**, and then whoever has the file has every secret; a key the operator supplies is in no backup. Archives, closures and the volumes of applications are in none.

`restore --input <file>` brings a backup back while nothing is served, into the SQLite store — the one that was there is kept beside it — or into an empty PostgreSQL. Content the blob store does not hold any more is uploaded, prepared and fetched again when it is needed; a closure is first asked back from an agent that holds it. **What agents run is adopted, and nothing is rolled back**: an agent whose machine is ahead of the store reports what it was told — its values sealed to the control plane, and what its closure declares — and the store takes it over: a deployment the store never knew is recorded with its values and sent on as any deployment, the environment's values become its own except one written since the restore, and the agent is asked for each closure the store lacks, so a rollback to it needs no archive. An environment or a volume the store cannot place, or a deployment whose stored closure declares otherwise than its agent read, is left alone and shown among its target's checks as `orphaned_environment` or `orphaned_volume` — but a volume a machine holds while the environment it is of is still to be judged where it runs is not. A restore older than a drain decides by what the machines report now: an environment moved with its volumes stays where the move left it, or serves again where it was, its volumes going with it, and a deleted one is bound where its volumes' only complete copies are.

## The address's certificate

TLS is whoever is in front's, and clients and agents verify it. Where public authorities vouch for the address, nothing is to be done and tokens name no authority. Otherwise every token carries the SHA-256 of one certificate (`ca`), whichever replica issued it:

- **By itself** the store holds an authority of the installation's own, whose certificate and key are copied to `<state>/ca/` (`root.crt`, `root.key`) for the machine's proxy to issue from.
- **`ca set --input <file>`** names the operator's authority instead, or several; new tokens name the first. `ca unset` goes back.

`GET /.well-known/telo-ca.pem` answers the certificates in effect, and a client believes none but the one its token names. Agents are told them too, over the connection they already verify, so an authority is replaced with no agent enrolling again: set the new one followed by the old one, give the proxy its new certificate once every agent has been heard from, and set the new one alone. People sign in again, and tokens of a CI are issued again.

## Agents

A target's agent enrolls with a token good for 15 minutes and is then known by a secret of its own; enrolling another replaces it. It asks what its target is to run (`GET /agent/v1/desired`, held for up to 25 seconds) and reports what it sees. Everything secret is sealed to its own key; the control plane is never dialed back, and never dials an agent.

Another machine installs its agent from the control plane alone. `GET /agent/v1/deploy-agent.sh` answers the script of the control plane's own release, verified against its signature, and `GET /agent/v1/images/deploy-agent?platform=linux/<arch>` that release's agent image for the platform as an archive `docker load` reads, by the enrollment token or the agent's credential, from the mirror. The line an enrollment prints fetches the script from the control plane's address and holds it to the hash the release signed — `-k` where a private authority vouches for the address, since the hash decides — and the script trusts only the authority the token pins. The control plane knows its own release from a bundle it imported, or asks for it at start and every five minutes while it holds none; holding none (a build that is not a release), it prints no command. A platform it neither holds nor can fetch is refused naming the bundle that brings it in, `sudo telo-control-plane upgrade --bundle telo-control-plane-<version>-linux-<arch>.tar`.

One target's agent prepares a version — with the grant `prepare`, where its machine honours it, by the platform it is for — and uploads the closure, which every target then downloads. An agent that goes away while it prepares is fenced off, and another is asked.

A machine may limit what its target is given (`limits` in its agent's configuration). A setting written above the limit at its own path, or a grant the machine does not honour, is refused at that member (422 `validation_failed`); an environment there asks for at most what one instance may be given.

## The mirror

Agents read registries (`/v2/…?ns=<registry>`) and the files modules are built from (`/sources?url=…`) through the control plane, which keeps what it fetched and serves it when the place it came from cannot be asked. The version tag of a Telo release it holds and has verified — a bundle's, or one it fetched and verified — is answered from what it holds without asking the registry, since a release is never published again under its version and every reader holds it to its signature; every other tag is asked of its registry first, and what it holds answers only when the registry cannot be reached, never where the registry says it has none. Registries are read as this machine's network reaches them: anything a registry it reaches serves without a credential can be read into a closure by whoever may deploy, so give the control plane no network reach its targets lack, or limit its egress. It asks with no credential of an operator's, follows a source only to `https`, never reaches this machine or a link-local address, and never a private address for a source. Nothing it serves is trusted: whoever reads it holds it to a digest, a pin or a signature.

A request without a credential is answered 401 with exactly one challenge, of its route's own scheme: registry clients read a `Bearer` challenge as the address of a token service, and there is none.

| Route | Challenge | Credentials taken |
| --- | --- | --- |
| `/v2`, `/v2/…`, `/sources` | `Basic realm="telo-deploy"` | all of those below |
| `/agent/v1/enroll` | `Bearer realm="telo-deploy"` | enrollment token |
| `/agent/v1/deploy-agent.sh` | none | none |
| `/agent/v1/images/deploy-agent` | `Basic realm="telo-deploy"` | enrollment token as Bearer, or agent id and secret |
| the rest of `/agent/v1/` | `Basic realm="telo-deploy"` | agent id and secret |
| the deploy protocol | `Bearer realm="telo-deploy"` | deploy token |

| Sent as | Reads |
| --- | --- |
| Basic, `agt_…` and the agent's secret | any registry, any source |
| Basic, any other user name (`token`) and a whole `tet_…` token as the password; or that token as Bearer | what a telo release is made of, on the registry |
| the same with a `tdt_…` token | `ghcr.io/telorun/releases/telo` alone |

A user name that is an agent's id is judged as that agent, and any other by its password. So a stock client stores one credential once — user `token`, the token as the password — as `docker login <address>` does; containerd standing in for `ghcr.io` (a `hosts.toml` naming the address) sends `ns` itself. Neither form is in a log or a refusal.

`teloVersions` lists the releases that are published or held. A release is verified by Telo's signature whenever it is used.

**An air-gapped bundle** is brought in by `release import`, which the install and `upgrade --bundle` run in the running container, streaming the file to it. Every release the bundle holds is verified as the installed build verifies one — under the highest of the keys it attaches, the keys this control plane accepted and the ones its build embeds, a revoked or closed key refused as `release_signature_invalid`, a control plane release older than the running one as `release_older` — and a newer keys set it carries is kept even when it is refused. Then each release's artifact (`ghcr.io/telorun/releases/<product>`, by digest and by its version) and each image the release names (by its index digest, its tag and the platform manifests the bundle holds, with their configuration and layers) are kept under the names their registries serve them by, so `/v2` answers for them byte for byte as if they had been fetched, and a telo release is known to deployments. Each blob is held to its digest as it arrives and is recorded only once the whole bundle verified: a refused bundle records nothing. Bundled content is release content, the last the mirror evicts.

## Addresses

An environment's main address is `<label>.<base domain>`, any other `<label>--<need>.<base domain>`. The base domain is its target's default when it is first given an address, and it keeps it wherever it runs while a target has it: a new default reaches only environments that have none yet. Without a base domain each is a port of the machine, from 20000 up, for the environment's life there. A custom domain is proven by a TXT record at `_telo.<domain>`, looked for when it is asked and then by itself; one that becomes a need's address is a rollout, one routed besides it none. Adding one checks it before it is answered, the proof and whether it is a zone's apex asked at once, so one proven already is answered verified and assigned, and a DNS that cannot be asked refuses nothing. The record that leads to it is one set: a CNAME to the environment's own host where it has a base domain, and A / AAAA to the machine at a zone's apex (noting the ALIAS that would follow the app) or where there is none; until a check could tell whether it is an apex, both, each saying which applies.

## Draining a target

`PUT targets/{target}/drain` moves everything bound to a target to another one, and lands nothing new there: in one transaction it is offered as no placement, and every stage and the default placement naming it name the destination. Each environment then moves by a deployment with trigger `drain` of what it runs, four at a time, its new instances healthy on the destination before the source runs it no more; one running nothing moves at once. A move that fails leaves the environment serving where it was, until the target is drained again. Once nothing is left, its base domains are the destination's, so no address changes. `DELETE targets/{target}/drain` stops it: a move not yet cut over — its source not yet told to stop for the last round of its volumes, nor its forward given the routes — is canceled and the environment serves where it was; what moved stays.

An environment's volumes move with it, those without volumes first. Each is copied through the control plane while the app serves on the source — a first copy, then rounds of what changed — the destination's disk checked for room before the first round and again before the cut-over, each time counting only what the destination does not hold yet; once a round takes at most 10 seconds (or 8 rounds were made), the source stops the app, sends the last round, and the destination starts it once that round is verified, its requests held meanwhile up to 30 seconds. A move that fails after the destination started copies back what it wrote before the source serves again. The control plane keeps at most four chunks of a copy, and reads nothing of them but their digests. A restore moves every copy's round and chunk numbers far ahead, so a round started before it is begun again, never taken for whole; a volume a machine deleted after the backup is kept `failing` and mounted by nothing until the machine the app moved to takes it with its data, or it is deleted.

An environment with addresses moves without a request lost. At the move's start the source is asked to forward to the destination's edge, as its agent reports it (`edge`), and only whether it reaches it: the move is not put in place until it says so, with the address the edge saw, which the destination believes `X-Forwarded-For` from for those addresses. Once the destination's instances are healthy the source's forward is given its routes, and the move ends `healthy` — the environment bound to the destination, the source sent it absent — only when the source says it forwards them all; one it cannot is `routing_unavailable`, and the environment serves on the source throughout. A destination whose edge is none, or a listener on loopback, blocks the move `routing_unavailable` naming the listener. A source that says nothing for 5 minutes while connected fails the move; one that is not heard from does not hold it, and forwards before it stops the environment when it next connects. A forward always leads to where its environment runs now. Every 30 seconds the control plane asks its own DNS where each forwarded name leads; once a name leads to the destination its certificate there is tried again at once, and once it has led away from the source for longer than the longest time to live it was answered with, plus 30 seconds, the forward lets go of it. A port of the machine is forwarded until the source is deleted, as is everything of a source behind a proxy of the operator's, whose records are not known. `GET targets/{target}/forwards` lists each forwarded address, the record to change and whether it still leads there; `Target.forwarding` counts what that lists, so a name already leading elsewhere counts until it is let go.

What is wrong with an address is said of it as an outcome code, made of what its agent reports: `routing_unavailable` where it is refused or held back for a reason, `public_url_unreachable` where it is routed and its certificate failed — which ends no deployment. The agent's own words are the detail. A failed rollout of addresses shows its own code in `wanted`.

## Identity tokens

A trust holds a token to its issuer, to an `aud` naming the control plane's address as it is now (compared as addresses are, so a trailing slash or the case of the host does not matter, and a control plane moved to another address accepts tokens for the new one with no trust changed), to its time, its signature and every claim named, exactly: no pattern, no prefix, and a list is never searched. A GitHub trust's `repository` is the one exception, compared without regard to case, and the trust is bound at its first use to the repository and its owner: the token's `repository_id` and `repository_owner_id`, and its `repository` as GitHub spells it, are written into the trust's claims in the transaction that issues the deploy token, set only where no use bound them first. From then on a token of another id — a repository deleted and made again under the name, or handed to another owner — is refused, and the log names the id that differs. Trusts of one issuer are tried from the strongest role to the weakest, oldest first. What is obtained is a deploy token for an hour.

- **Signatures**: RS, PS and ES (256, 384, 512) and EdDSA (Ed25519). The key is the one of the issuer's set that fits the algorithm, the token's `kid`, and the key's own `alg`, `use` and `key_ops`; a token that names no key is refused where several fit. RSA keys are of 2048 bits at least. A token with a critical header (`crit`) is refused.
- **Claims**: `exp` and a non-empty `sub` are required; `exp`, `nbf` and `iat` allow 60 seconds of skew.
- **Keys** are the trust's own `jwks`, which is never fetched, or the issuer's: RFC 8414 metadata, else the OpenID Connect discovery document, whose `issuer` must be the issuer asked. A set is fetched again once it is 10 minutes old, and when a token names a key it lacks, at most every 30 seconds. After a failed fetch the issuer is left alone for 5 seconds, and a stale set keeps answering. With no set at all the exchange is 503.
- **Connections** are `https` with no redirect followed, answered within 5 seconds and 1 MiB. With a trust's `ca` the server's chain must end in it and in nothing else. An issuer may be in a private network; one on this machine, or at a link-local address, is never asked.

## Tests

`cargo test -p telo-control-plane` runs on SQLite, with a fake agent that speaks the whole wire. `CONTROL_PLANE_TEST_POSTGRES_URL` names a PostgreSQL server whose user may create databases; the same suites then run there too, with two replicas behind a forwarder in the conformance run, which needs `node` and a built `@telorun/deploy-protocol`. `TELO_REQUIRE_DOCKER_TESTS=1` runs `tests/registry_clients.rs`: `docker login`, and `ctr` with a containerd of the test's own, against the mirror (they take `docker` and `containerd`, and touch no image or container of the engine's). What is missing is skipped and named; `TELO_REQUIRE_CONFORMANCE=1` makes it a failure.

---
sidebar_label: Environment variables
slug: /reference/environment-variables
description: Every environment variable a Telo process reads outside the manifest's own bindings — host values, need variables, cache and registry settings, packaged apps, colour — which are hidden from controllers, and how inputs are resolved.
---

# Environment variables

Three kinds of variable reach a Telo process:

- **Names the application binds itself** — `variables:`, `secrets:` and `ports:`
  entries with `env:`. They are the application's contract, not the runtime's:
  see [Configuring an application](/learn/configuration).
- **Names the runtime reads** — the tables below. None of them needs a binding in
  the manifest.
- **Names the agent sets** for the application it starts — listed at the end.

## How an input is resolved

For each `variables:` / `secrets:` / `ports:` entry and each field of a need,
the first source with a value wins:

1. a value supplied by name by whoever started the application (a parent
   `App.Instance`);
2. the command line (`arg:`, `variables:` and `secrets:` only);
3. the environment variable `env:` names — the dotenv files `telo` loads are read
   into it first ([how](/learn/configuration#local-development));
4. `default:`;
5. an answer asked for at a terminal — only for an entry the first four leave
   empty, and never under `--no-input`, in a deployment or Studio session, or without a terminal.

An entry left empty that the running configuration requires is refused at load,
naming every variable it could have been read from. Normative:
`kernel/specs/application-arguments.md`.

## Hidden from controllers

The runtime reads these names itself and then withholds them from the
application:

- Every name an Application binds with `env:` reads back `undefined` from
  `process.env` and `ctx.env`, with a warning; the controller receives the value
  through `variables.*`, `secrets.*` and `ports.*`.
- Every need's variable — derived (`TELO_NEED_…`) or bound with `env:` — is
  hidden by its exact name, from `process.env` and `ctx.env` alike.
- The host values (`TELO_HOST_STATE_DIR`, `TELO_HOST_SECRET_SEED`, `TELO_HOST_PUBLIC_URL_TEMPLATE`,
  `TELO_HOST_PUBLIC_URL_SECONDARY_TEMPLATE`, `TELO_HOST_CLOCK_START`, `TELO_HOST_DESKTOP_HELPER`, `TELO_HOST_DESKTOP_STATE_DIR`, `TELO_HOST_HEALTH_LISTEN`) are hidden the same way, and are
  also stripped from the environment of an application started with
  `App.Instance`, which is a root of its own. The container-engine values are
  not hidden.

This is a guardrail against reading around a declared binding, not isolation:
every other variable passes through untouched.

## Host values

Set by whatever hosts the application, once per application. They answer needs
the manifest declares without naming a place. See
[Providing needs](/learn/providing-needs).

| Variable | Effect |
| --- | --- |
| `TELO_HOST_STATE_DIR` | A directory this one application owns. `telo run` sets `<workspace dir>/.telo/state/<app directory relative to it>/_` when nothing names one. Every `Telo.DurableDirectory` need with no variable of its own becomes `<state dir>/needs/<need path>`, created at load. See [Durable directories](/learn/providing-needs#durable-directories). |
| `TELO_HOST_SECRET_SEED` | 32 bytes, unpadded base64url, this one application's; `telo run` at a terminal offers to generate one and save it to the sensitive env file, and a desktop app keeps its own in `desktop-host/secret-seed` (or `secret-seed` in `TELO_HOST_DESKTOP_STATE_DIR`). Every `Telo.GeneratedSecretKey` / `Telo.GeneratedPassword` need with no variable of its own is derived from it, the same on every restart and never stored. See [Generated keys and passwords](/learn/providing-needs#generated-keys-and-passwords). |
| `TELO_HOST_PUBLIC_URL_TEMPLATE` | An `http` / `https` origin with `{port}` optional. Answers each `Telo.PublicUrl` need that is the primary of its port. See [Deriving addresses](/learn/providing-needs#deriving-addresses-from-the-templates). |
| `TELO_HOST_PUBLIC_URL_SECONDARY_TEMPLATE` | The same with `{label}` required in the host. Answers every other `Telo.PublicUrl` need. |
| `TELO_HOST_HEALTH_LISTEN` | `<host>:<port>` (an IPv6 host bracketed, `[::1]:8080`; port 1 to 65535) or a host-less `:<port>`, which listens on every address family the machine has (IPv6 dual-stack, IPv4 only where IPv6 sockets are refused). The root kernel listens there before it loads anything and answers `GET /readyz`: `503` while it starts, `200` once its boot targets have run, `503` again while it stops. Any other path is `404`, another method on `/readyz` `405`. It declares no route of the application's, so an application with no port is ready too, and it keeps no process alive. A value that is not an address is refused before anything runs (`ERR_HEALTH_LISTEN_INVALID`), and an address that cannot be bound is `ERR_HEALTH_LISTEN_UNAVAILABLE`, both naming the variable and the value. An application started by `App.Instance` never listens. The Rust kernel refuses the value whenever it is set. See [Readiness](/deploy/production#health-checks). |
| `TELO_HOST_CLOCK_START` | An RFC 3339 instant (`2026-03-01T09:00:00Z`). The root kernel's clock starts there when the application loads, then advances at the real rate; `clock.now`, the deprecated clock functions and every controller's current instant follow it, and every application the root starts reads the same clock. Logs and spans keep the host's time. A value that is not an RFC 3339 instant is refused at load; the Rust kernel refuses it whenever it is set. |
| `TELO_HOST_DESKTOP_HELPER` | The absolute path of a `telo-desktop-host` binary `telo run` uses as the desktop host's helper, instead of the packaged, built or downloaded one. A test and development seam. |
| `TELO_HOST_DESKTOP_STATE_DIR` | A directory (a relative one read against the working directory) standing for the application's per-user `<identifier>` directory as a whole: `telo run`, as the desktop host, keeps its single-instance lock, the app origin's `port`, the webview store, `window-state.json` and `secret-seed` in `desktop-host/` beneath it, and the kernel's state in `state/` beneath it unless `TELO_HOST_STATE_DIR` names another — so a run given its own directory never meets the lock, origin, browser storage, seed or state of the installed application. Read only when set; a packaged app keeps its per-user directory. |

The runtime reads all of the above. `TELO_HOST_CONTAINER_ENGINE_URL` and
`TELO_HOST_CONTAINER_ENGINE_TOKEN` are a convention instead: a manifest using
`Docker.Engine` binds them with `env:` (default `unix:///var/run/docker.sock`, no
token), and the agent's docker driver, for a session with containers on, sets both to its own engine
route. They are not hidden from a started application.

A malformed template or seed is refused at load (`ERR_NEED_HOST_VALUE_INVALID`)
naming the variable, never its value.

## Need variables

`TELO_NEED_<PATH SEGMENTS>__<FIELD>`: `TELO_NEED_`, then each segment of the need
path and the field in upper case with `_` at word boundaries, joined by `__`.
`Orders.databaseAccess` field `url` is `TELO_NEED_ORDERS__DATABASE_ACCESS__URL`.
The root Application may bind a field's name instead with `env:`
(`env: { url: DATABASE_URL }`); the bound name replaces the derived one. Run
`telo needs report <manifest>` for the exact names — it boots nothing. The rule
and the table of examples are in
[Providing needs](/learn/providing-needs#one-environment-variable-per-field).

## Cache, registry and egress

| Variable | Read by | Effect |
| --- | --- | --- |
| `TELO_CACHE_DIR` | run, install, check | Relocates the cache root, which names the cache directory itself. Without it the root is `.telo/cache` beside `telo-workspace.yaml` when one sits above the manifest, otherwise beside the manifest, and for a remote entry (`oci://`, `http(s)://`) the per-user `remote` directory (`$XDG_CACHE_HOME/telo/remote`, else `~/.cache/telo/remote`; `~/Library/Caches/telo/remote` on macOS, `%LOCALAPPDATA%\telo\remote` on Windows) — [where the cache lands](/deploy/docker#where-the-cache-lands). Ignored inside a packaged application. |
| `TELO_PKG_MANAGER` | run, install | The package manager used for controllers delivered over npm; default `npm`. |
| `TELO_CONTROLLER_BUNDLE` | controller loading | `0`, `false`, `no` or `off` stops the kernel bundling an installed controller package and loads its files loose. On by default. |
| `TELO_EGRESS` | run, install, check | `public-only` refuses module fetches from private, loopback or link-local hosts. Read from the real environment only: a manifest binding cannot change it. See [Security & supply chain](/deploy/security#egress-control). |
| `TELO_OCI_MIRRORS` | everything that reads an `oci://` module | Where pulls are asked instead of the registry a ref names: `<registry>=<mirror>,<mirror>[,direct]`, several entries separated by whitespace, `*` matching any registry and an exact name beating it. A mirror is `[http://\|https://]host[:port][/prefix]`, HTTPS by default. The next place is asked after a `404` or `410` only, and without `direct` nothing but the mirrors is asked. Credentials are read under the mirror's own host: a Telo control plane as the mirror takes the Docker credential of its address (user `token`, a token as the password), and a deploy token reads Telo's releases there and nothing else. Pins decide what is accepted. Publishing ignores it. Read from the environment the process started with, never from an env file. A value that does not read is refused at load (`ERR_OCI_MIRRORS_INVALID`). See [Air-gapped and private registries](/deploy/docker#air-gapped-and-private-registries). |
| `TELO_SOURCE_MIRROR` | everything that downloads a module's `sources:` files, and the npm packages a deploy build of a source tree fetches by its lockfile | An `http://` or `https://` base URL: each download becomes `GET <base>?url=<percent-encoded upstream URL>`, and the upstream is never asked. Pins (a package's lockfile `integrity`) decide what is accepted. Read from the environment the process started with, never from an env file. A value that does not read is refused at load (`ERR_SOURCE_MIRROR_INVALID`). |
| `TELO_OCI_REGISTRY` | `telo release`, `telo upgrade` | The `oci://host/org` base modules are published to when neither the workspace nor `--registry` names one. It is a publish destination, not a mirror for pulls, which is `TELO_OCI_MIRRORS`. |
| `TELO_SHARE_CONTROL_PLANE` | `telo run --share`, `telo shares` | The control plane a share goes to when `--share-control-plane` / `--control-plane` names none, ahead of the only control plane this machine holds a non-loopback account sign-in to and the default `https://cp.telo.run`. Read by the share commands only. `TELO_RUNNER_URL`, which it replaces, is refused (exit 2) while sharing. See [Sharing a local run](/learn/sharing-a-local-run). |
| `TELO_ACCOUNTS_URL` | `telo auth` | The accounts service `telo auth login` signs in to Telo Cloud with; default `https://accounts.telo.run`. A control plane names its own issuer, so sharing never reads it. |
| `TELO_CLOUD_API_URL` | `telo auth login` | The Telo Cloud API a sign-in covers; default `https://console.telo.cloud/api`. |
| `TELO_HUB_URL` | `telo search` | Hub to search; overridden by `--hub-url`. |
| `DOCKER_CONFIG` | OCI pulls and pushes | Directory holding the `config.json` credentials for registries and mirrors are read from; default `~/.docker`. |
| `TELO_DEBUG_UI_PATH`, `TELO_DEBUG_UI_URL`, `TELO_DEBUG_UI_VERSION` | `--inspect` | A local build of the inspection UI, the CDN base it is fetched from, or the version to fetch. Only an inspected run reads them. |

## Packaged applications

| Variable | Effect |
| --- | --- |
| `TELO_APP_DIR` | Where a packaged binary unpacks (default `~/.cache/telo`, `~/Library/Caches/telo`, `%LOCALAPPDATA%\telo`; then a temporary directory). The one knob a read-only container needs. |
| `TELO_APP_CLI` | `1` makes the binary the telo CLI for one start; empty or unset runs the application; anything else is refused with exit status 2. Removed from the environment before the application sees it. |
| `TELO_REPO` | The GitHub repository `telo package` downloads another platform's carrier from; default `telorun/telo`. |

See [Packaging an application](/learn/packaging-an-app).

## Colour

`NO_COLOR`, `FORCE_COLOR`, `CLICOLOR`, `CLICOLOR_FORCE` and `TERM` decide
whether the console log sink colours its output, in that order; see
[Logging](/build/logging#colour-from-the-environment). Log level is not an
environment variable — bind one in the manifest.

## Set by the agent

The Telo agent starts each application with `--no-input`, so a missing input is a
refusal, and passes `TELO_CACHE_DIR` to it. The agent's own settings configure the
agent process, not the applications it runs; they are described in the
[deployment guides](/deploy/overview).

## Deploying

Read by `telo deploy` and by `telo auth` for a control plane, from the process
environment. See [Deploy from CI](/deploy/from-ci).

| Variable | Effect |
| --- | --- |
| `TELO_DEPLOY_TOKEN` | One deploy token, or several separated by whitespace, each for another control plane. A token carries its control plane's address and is sent there and nowhere else; it is used before any identity token or kept sign-in. Something that is not a deploy token is refused (`ERR_DEPLOY_TOKEN_INVALID`). |
| `TELO_DEPLOY_ID_TOKEN` | An OpenID Connect identity token whose audience is the control plane's address, exchanged there for a deploy token good for an hour when a trust accepts its issuer and claims (`telo deploy trusts add github\|oidc`); never sent to any other address. Used after `TELO_DEPLOY_TOKEN` and before a kept sign-in. |
| `TELO_DEPLOY_CA_SHA256` | The SHA-256 (64 lowercase hex digits) of the certificate authority to verify the addressed control plane by, used only where the credential carries none: an identity token, `telo auth login <address>`, and discovery before a sign-in. Read from the environment the process started with, never from an env file. A malformed value is refused before anything is sent (`ERR_DEPLOY_CA_SHA256_INVALID`), and one that disagrees with the credential's (`ERR_DEPLOY_CONTROL_PLANE_MISMATCH`). |

## A control plane

The server that deploys applications to machines of your own reads these, all optional
and none of them an application's; the install keeps them in
`/opt/telo-control-plane/.env`. See [Self-hosting](/deploy/self-hosting).

| Variable | Default | Effect |
| --- | --- | --- |
| `TELO_CONTROL_PLANE_PUBLIC_URL` | `http://localhost:8080` | The one address clients and agents know it by; its path, if any, is part of it. |
| `TELO_CONTROL_PLANE_STATE_DIR` | `/var/lib/telo-control-plane` | Where its store, blobs, keys, certificate authority and sockets live. |
| `TELO_CONTROL_PLANE_DATABASE_URL` | none | A PostgreSQL (`postgres://…`), for several replicas; an empty one is filled from the state directory's SQLite store at the next start. A server speaking TLS always has its certificate verified. |
| `TELO_CONTROL_PLANE_BLOB_URL` | `file://<state>/blobs` | `file:///…`, or `s3://bucket[/prefix][?endpoint=<url>&region=<region>]` with the usual `AWS_*` credentials. Replicas on several machines need a bucket. |
| `TELO_CONTROL_PLANE_BACKUP_URL` | `file://<state>/backups` | Where the daily backups, and the one before a schema change, go; the same forms. |
| `TELO_CONTROL_PLANE_ENCRYPTION_KEY`, `TELO_CONTROL_PLANE_ENCRYPTION_KEY_FILE` | generated, on SQLite | One key or several, newest first, separated by whitespace, each 32 bytes of unpadded base64url. Required with PostgreSQL. |
| `TELO_CONTROL_PLANE_CACHE_MAX_BYTES` | 20 GiB | What its registry mirror keeps. |
| `TELO_CONTROL_PLANE_TRUSTED_PROXIES` | none | Addresses and CIDRs, separated by commas or whitespace, of the proxies whose `X-Forwarded-For` its audit log believes. |
| `TELO_CONTROL_PLANE_SESSION_AGENT_FILE` | none | A file describing the agent every editor session is offered (`name`, `title`, `description`, `port`, `portEnv`, `tokenEnv`, `source`, `env`, `secrets`); a key it does not know is refused at start. See [The session agent](/deploy/self-hosting#the-session-agent). |
| `TELO_CONTROL_PLANE_SESSION_AGENT_SECRET_<NAME>` | none | The value of each secret the session agent's file lists under `secrets`; one unset is refused at start. |
| `TELO_CONTROL_PLANE_PACKAGE_UPSTREAM` | none | An `http(s)` base URL with no credential, query or fragment: a package of npm's default registry (`https://registry.npmjs.org/…`) that a source deployment's lockfile fixes is fetched from this base at the same path instead, as npm's `replace-registry-host` does; every other URL from its own origin. See [Packages a source build fetches](/deploy/self-hosting#packages-a-source-build-fetches). |
| `TELO_CONTROL_PLANE_MAX_SESSIONS_PER_OWNER` | no cap | The most editor sessions one account runs at once across every target, a whole number above 0; past it a new or resumed session is refused `too_many_sessions`. |
| `SSL_CERT_FILE` | none | Authorities trusted beside the public ones for connections it makes. |

## An agent

The program that runs applications on such a machine reads these, all optional.

| Variable | Effect |
| --- | --- |
| `TELO_AGENT_DRIVER` | The driver the agent runs instances with. Required where the machine has no identity yet (`driver_required`); where it has one, another driver than the one enrolled is `driver_mismatch`. `telo-agent enroll` writes it to `/etc/telo-agent/agent.env`. |
| `TELO_AGENT_TOKEN` | The enrollment token `telo deploy targets enroll` prints. Used once; left in place it changes nothing. |
| `TELO_AGENT_TOKEN_FILE` | A file holding it, read again while it holds none that was taken. |
| `TELO_AGENT_CONFIG` | The configuration's path, or the configuration itself; `/etc/telo-agent/config.yaml` without it. |
| `SSL_CERT_FILE` | Authorities trusted beside the public ones, where the control plane's token pins none. |

An agent installed before it was called the agent keeps running under the names it was installed with: each of these is also read as `TELO_DEPLOY_AGENT_<NAME>` where the new name is not set, and its configuration is read from `/etc/telo-deploy-agent/config.yaml` and its state kept in `/var/lib/telo-deploy-agent` where those are what is there.

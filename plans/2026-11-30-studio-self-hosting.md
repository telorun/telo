---
status: draft
priority: high
depends-on: [2026-11-30-self-hosted-deploy.md]
packages: [apps/studio, apps/server, packages/deploy-protocol, docs, pages]
refinement: not-started
---

# Studio deploys to your own environments

## Problem

Studio deploys only to Telo Cloud. A workspace that names its own environments can be deployed from the CLI and not from the editor, and a self-hosted install has no editor at all, which n8n and Dify users expect first.

Editing needs a runner, and a runner creates a session for anyone who can reach it. Beside production applications that lets a stranger run code.

The teams page and the low-code comparison still say hosted deployment is only planned.

## Constraints

None.

## Surface

**Added**

- Studio: **Deploy to…** and the **Deployments** tab (`ViewId` `deployments`).
- Studio desktop: **Add server…**, and the shell's `servers.json`.
- Server: `/sign-in`, `POST /deploy/session`, `DELETE /deploy/session`, cookie `__Host-telo-deploy`, `telo-server password set`, `/runner`, `TELO_SERVER_RUNNER_URL`, `TELO_SERVER_RUNNER_DOMAIN`; Compose service `runner`.
- `/config.json` member `runnerUrl`.

**Changed**

- The server's `/` is Studio.
- `accountsUrl: null` in `/config.json` means no products menu.
- `docs/build/studio.md`, `docs/deploy/self-hosting.md`, `docs/guides/vs-low-code.md`, the teams page.

**Removed**

- "Telo Cloud is planned".

## Solution

### Deploying from a workspace

Any open workspace with an Application offers **Deploy to…**, listing the environments of its `telo-workspace.yaml`. With none, it writes the entry. It can deploy from another environment of the same server, as `--from` does.

The **Deployments** tab shows what runs in each environment, its addresses and history, logs, variables and rollback. Targets, tokens and removing an application stay in the CLI and on the host.

The commit is recorded from a clean folder on the desktop, where a dirty one is refused as in the CLI. A browser workspace has no commit: it deploys by its content digest and shows **not from git**.

**Telo Cloud is untouched**: its tab, working copies and transport stay as they are. Studio finds a server by the shape of `GET /deploy/capabilities`, and the server answers `404` on `/api/*`, so neither is mistaken for the other.

### Web build

Served by the server image, so Studio and server are one version on one origin. Its files are read from the image per request and never held in memory. It deploys to that origin only; an environment naming another server is shown disabled with its address.

Sign-in is one admin password, set on the host with `telo-server password set`. The session is an HttpOnly, SameSite=Strict cookie, and every unsafe request needs a matching `Origin`. No token reaches JavaScript.

### Desktop build

The shell owns the servers and their tokens, kept in the OS credential store. The webview can read server addresses to match a marker, but cannot add or change one, or be handed a token. A marker naming an unknown server opens a shell-owned **Add server…** window with the address filled in, where the token is pasted. Nothing is sent before that, and then only to that origin. A private CA's fingerprint is shown there and pinned.

### Editing sessions

The Docker runner joins the Compose file in its own network, with no route to the server's or to any application's. It is reachable only through the server, which forwards `/runner`, upgrades included, after checking the cookie and stripping it. The runner itself does not change.

Pages of a session are served below `TELO_SERVER_RUNNER_DOMAIN` (default `runner.<public host>`). Without a wildcard certificate they are unavailable, and runs still work. Behind your own proxy they need a second rule and certificate, `*.<runner domain>`, in that proxy; without it runs still work. The origin check uses the public origin, believed from trusted proxies only. `TELO_SERVER_RUNNER_URL` names a runner on another machine. The guide says that the runner and the deploy agent both hold the Docker socket and that sessions trust each other.

### Bookkeeping

`apps/studio/CLAUDE.md`, `apps/server/CLAUDE.md`, fragments. The comparison states what n8n and Dify document, dated. The ledger's **Your own deployment server** entry gains the editor.

## Decisions

- **Detected by shape, not by a product flag.** Cloud and a server can then change apart.
- **The shell owns servers.** A page-chosen address could be sent a token.
- **The server is the runner's gateway** (JupyterHub, Grafana). A shared runner token would sit in page JavaScript; forward-auth does nothing when TLS ends in the user's own proxy; issuing identities would make the server an OAuth issuer.
- **Studio in the server image.** A separate container could be another version behind the same origin.
- **A runner is included.** Depending on `runner.telo.run` would end the air gap and send source to a hosted service.

## Verify

- On an upgraded install, in a browser, with no Telo account and no network: edit, run, deploy, change a variable, deploy to production from staging, roll back.
- The desktop build deploys one workspace to two servers.
- The same build on Cloud shows no Deployments control, and every existing Cloud test passes unchanged.
- A marker naming a hostile server receives no credential, on web or desktop. A webview script cannot add or repoint a server.
- One commit gives one digest from the CLI and from Studio.
- An anonymous `/runner` request, WebSocket included, creates nothing; a cross-origin one with the cookie neither.
- A session container reaches neither an application nor the server's data.
- `docker compose config` shows the socket on `deploy-agent` and `runner` only.

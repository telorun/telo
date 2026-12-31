---
status: done
priority: medium
depends-on: []
packages: [cli, analyzer, apps/hub, modules/api-key, packages/deploy-protocol, packages/service-address, packages/ide-support, packages/oci-client, release, scripts, .github, docs]
refinement: not-started
---

# Registering modules with a hub from the CLI

## Problem

A published module is found through search only after somebody registers it with a hub. The `telo` CLI cannot do that. Outside authors are told to write the request by hand:

```sh
curl -X POST https://telo.sh/register \
  -H 'content-type: application/json' \
  -d '{"ref": "oci://ghcr.io/acme/hello-app"}'
```

This repository uses `scripts/register-modules.mjs`, which nobody else can use and which falls short here too:

- **It selects by this repository's directories.** It registers `modules/` and `blueprints/` and skips applications because "the hub refuses" them, which is no longer true.
- **It knows one hub and one key.** `TELO_HUB_TOKEN` is sent to whatever address `TELO_HUB` names, so a key for one hub can reach another.
- **Nobody can sign in to a hub.** A key lives only in an environment variable, and nothing says whether it works before it is used.
- **A workspace cannot say what it wants.** Some teams use another hub, some want every publish registered, some must never register. None of the three can be committed.
- **A rate limit looks like a broken module.** Both exit 1.

Two faults in the hub get in the way of any client:

- **One module can become two.** The hub records a ref exactly as sent, so `oci://ghcr.io/acme/sql@1.2.0` and `oci://ghcr.io/acme/sql` are separate modules.
- **A temporary outage reads as a refusal.** `POST /register` answers `400` when the module's registry was only briefly unavailable.

## Constraints

None.

## Surface

**Added**

Commands

- `telo hub login [address]` — asks for a hub's API key, confirms it with the hub and keeps it.
- `telo hub logout [address]` — forgets the key on this machine.
- `telo hub status` — lists every hub this machine has a key for, each confirmed.
- `telo module register <refs or paths..>` — registers published modules with one or more hubs.
- `--workspace` on `telo module register` — every published module of the release workspace.
- `--hub-url <address>` on `telo module register` — the hub to register with; repeatable.
- `--wait`, `--timeout <duration>` on `telo module register` — stay until the hub has indexed the modules; `15m` by default.
- `--dry-run` on `telo module register` — read statuses, register nothing.

Configuration

- `hubs` under `release.ecosystems.telo` and at a unit's `telo` anchor in `telo-workspace.yaml` — the addresses of the hubs a module is registered with; `[]` for none.
- `registerOnPublish`, in the same two places — whether `telo publish` registers what it pushed; `false` by default.
- `TELO_HUB_API_KEY` — one or more `<address>=<key>` pairs separated by whitespace.
- `hub-credentials.json` — the kept keys, in telo's per-user state directory.

Hub

- `GET /access` — who a presented API key belongs to and what it grants.
- `authorization` in `GET /.well-known/telo-hub` — the ways to sign in, today `[{ "type": "api-key" }]`.
- `claims.expiresAt` on the principal `ApiKey.Verifier` answers — when the key ends; null when it does not.

Package

- `@telorun/service-address` (crate `telorun-service-address`) — the one spelling of a hub's or a control plane's address.
- `itemRefusal` on an ecosystem's list key in `@telorun/release` — refuses single entries of the list.

Output

- `registrations` on each entry of `modules` in `telo publish -o json`.
- The `-o json` documents of the four new commands ([below](#machine-output)).
- `ERR_HUB_UNRECOGNIZED` — the address serves no hub discovery document.
- `ERR_HUB_UNREACHABLE` — the hub did not answer.
- `ERR_HUB_SIGN_IN_UNSUPPORTED` — the hub announces no sign-in.
- `ERR_HUB_API_KEY_INVALID` — a malformed `TELO_HUB_API_KEY`.
- `ERR_HUB_API_KEY_REFUSED` — the hub refused the key at `telo hub login` or `telo hub status`.
- `rate_limited`, `hub_unavailable`, `indexing_timeout`, `module_rejected`, `api_key_refused`, `hub_answer_unexpected`, `indexing_failed`, `destination_unknown`, `registry_unavailable` — the codes of a registration that failed.
- `register-modules` — a job of the Publish workflow.

**Changed**

- `POST /register`, `GET /register/status` — an `oci://` ref is read without its version.
- `POST /register` — answers `503`, not `400`, when the module's registry was temporarily unavailable.
- `TELO_HUB_URL` — also read by `telo hub` and `telo module register`.
- `telo auth status` — one more line on stderr, `Hub sign-ins: telo hub status`, when a hub key is kept.
- `telo auth login`, `telo auth logout` and their short forms — given a hub's address, name the `telo hub` command to run.
- `telo module` — its help no longer says only "Inspect".
- `hub` — becomes a command word, so an application in a directory of that name is run as `telo ./hub`.
- `deploy.controlPlane`, `.telo/deploy.json` — stricter addresses: a host ending in a dot, `%2f` or `%5c` in the path and an empty path segment are refused.
- OCI registry client — a token service's `429` or `5xx` is reported with that status, not as the registry's `401`.
- `telo publish` — reports a mistake in `telo-workspace.yaml` as its own failure.

**Removed**

- `scripts/register-modules.mjs`, `pnpm run register-modules`, and with them `TELO_HUB` and `TELO_HUB_TOKEN`.
- `normalizeControlPlane` — the export of `@telorun/analyzer`.

## Vocabulary

None.

## Impact

- **Performance:** None on a hot path. A publish that opted in waits at most 60 seconds when a hub is failing.
- **Complexity:** one hub client shared by four commands, one more credential file beside the two existing ones, two workspace keys, one hub route and one CI job.

## Solution

### Signing in

A hub's sign-in is an API key its operator issues. `telo hub login` reads the hub's discovery document, asks for the key hidden, confirms it with `GET /access` and keeps it. Without an address it signs in to `TELO_HUB_URL`, else `https://telo.sh`, and the prompt names which. The workspace file is never consulted, so a cloned repository cannot steer a sign-in.

- **Several hubs** are signed in to side by side; each address keeps its own key.
- **Without a terminal,** `login` exits 2 and names `TELO_HUB_API_KEY`.
- **An older hub,** which announces no sign-in, is `ERR_HUB_SIGN_IN_UNSUPPORTED`. Registering there still works, anonymously or with `TELO_HUB_API_KEY`.
- **`logout`** needs no network. It prints the key's public `apk_…` id, because the key stays valid until the operator revokes it.
- **`status`** also lists keys from `TELO_HUB_API_KEY`. An expired or revoked key is shown as a problem and never dropped silently.
- **The wrong command names the right one.** `telo login <hub address>` keeps failing with `ERR_DEPLOY_CONTROL_PLANE_UNRECOGNIZED`, now saying the address is a hub and printing the `telo hub login` line. The hub check is made only after control plane discovery failed. `telo hub login <control plane address>` is `ERR_HUB_UNRECOGNIZED` and names `telo auth login`.

`GET /access` takes `Authorization: Bearer` and changes nothing in the index. It answers `200` with `{ principal: { type, id }, keyId, scopes, expiresAt }`, `401` for a missing or refused key and `503` when the key cannot be checked.

`hub-credentials.json` holds `{ version: 1, hubs: { "<address>": { apiKey, keyId, expiresAt, signedInAt } } }`, readable by its owner alone and written under a lock of its own. Members it does not know survive a rewrite.

### Which key goes where

The hub is chosen first; only then is a key looked up, by that exact address: `TELO_HUB_API_KEY`, else the kept sign-in, else none.

- An address is spelled one way everywhere, as a control plane's is: `https`, or `http` on loopback, with no trailing slash. The rule moves out of the deploy protocol into its own package below its users, `@telorun/service-address` (crate `telorun-service-address`), and the deploy protocol re-exports it.
- A bare key with no address, a malformed pair, or plain `http` off loopback is `ERR_HUB_API_KEY_INVALID`.
- A key is sent only to `POST /register` and `GET /access`. Redirects are never followed.
- A refused key is a failure. It is never retried anonymously.
- An anonymous hub on plain `http` works through `--hub-url` or `TELO_HUB_URL` only.
- No key is ever printed, and requests to a hub obey `TELO_EGRESS`.

**Anonymous registration stays.** It needs no setup, within the hub's limit of 5 per 10 minutes. A rate limit names `--wait`, `telo hub login <address>` and `TELO_HUB_API_KEY`; nothing prompts for a key most authors cannot obtain.

### Which modules

- **A ref** is `oci://…` or `https://…`. A version or pin on an `oci://` ref, and a pin on an `https://` one, is dropped with a note, because a hub tracks every version by itself. `http://` is refused with exit 2.
- **A path** is a directory or a `telo.yaml`, resolved to the destination `telo publish` would use. A manifest outside a release workspace does not record where it is published, so it is exit 2 asking for the ref.
- **`--workspace`** takes every module of the workspace at or above the working directory, applications included. It cannot be combined with refs or paths, and one of the two is required.
- **A module named by ref or path is judged by the hub.** Its registry is not asked, and a `400` is `failed` / `module_rejected`, exit 1.
- **Under `--workspace`, unpublished modules are left out, not failed.** For a module the hub does not know, the CLI asks the module's registry. A final version listed is sent. Not found, or no final version, is `unpublished`. That covers `apps/hub`, which ships as an image, and a module with only candidates.
- **A registry that denies access** (a terminal `401` or `403`, read from the reply's status) leaves the module out as `unreadable`, exit 0, with one stderr warning per module: it is either not published or private.
- **A registry that cannot answer** is `registry_unavailable`, never read as "unpublished": temporary for unreachable, a timeout, `429` or `5xx` (a token service's included), not temporary for anything else.
- **`--dry-run`** leaves out the same modules, `--wait` does not wait for them, and publish never yields `unreadable`.

### Which hubs

First match wins: `--hub-url`; the unit's `hubs`; `hubs` under `release.ecosystems.telo`; `TELO_HUB_URL`; `https://telo.sh`. A list replaces the one above it.

A ref equal to a workspace module's destination follows that module's `hubs`. A sign-in never selects a hub. Each hub chosen is printed before anything is sent.

**`hubs: []` means never:**

| | With `hubs: []` |
|---|---|
| Automatic registration | off |
| `--workspace` | leaves the module out as `no-hub`, even with `--hub-url` |
| Naming the module | exit 2 |
| Naming the module and `--hub-url` | registers it: two explicit statements win |

`telo search` and the editor's `telo.hubUrl` do not read `hubs`. The key says where a workspace's modules go, not where its authors look. An address carrying credentials is `WORKSPACE_INVALID_VALUE`. An older telo refuses both keys, so telo is upgraded before they are written.

### Registering

For each module and hub the CLI reads the status first and registers only what the hub does not know. A second run sends nothing and spends none of the rate limit.

- **Hubs run side by side,** each with its own requests (at most 4 at once), rate limit and key. One failing never stops another.
- **Retries:** a lost connection, a timeout or a `5xx` gets at most 4 attempts with jittered backoff, within 2 minutes per request. After a lost answer the status is asked before registering again.
- **A rate limit** ends new registrations at that hub. The rest are `not-attempted`. One waited out is waited on at least 1 second, with a jittered backoff growing over consecutive `429`s.
- **Registrations under way finish** when a hub's work ends. One cut short by Ctrl-C or an exhausted budget is `failed` / `hub_unavailable`, saying its outcome is unknown, never `not-attempted`.
- **An unreachable hub or a refused key** ends that hub's work at once, not once per module.
- **A known module whose indexing failed** is a warning. It is not registered again, since the hub re-reads it by itself.

**`--wait`** stays until every module is registered and `ready` at every hub, waiting out rate limits on the way. An indexing failure then fails the run. A wait longer than the time left ends it at once. It does not promise that a particular version is indexed. It cannot be combined with `--dry-run`.

**Exit status:** 0 done; 1 any failure trying again will not fix; 75 only temporary failures; 2 the invocation was refused.

### Registering on publish

With `registerOnPublish: true`, `telo publish` registers a module after its push, through the same client. **The push alone decides publish's exit status and `ok`.** Registration is retried with backoff, and a failure left after the last attempt is a warning:

```console
warning  published, but not registered with https://hub.acme.dev: no answer after 4 attempts.  hub_unavailable
  run: telo module register oci://ghcr.io/acme/sql --hub-url https://hub.acme.dev
```

| Bound | Value |
|---|---|
| Attempts per request | at most 4, about 1, 2 and 4 seconds apart; a `429` counts as one |
| One status read | 5 seconds |
| One registration | 30 seconds, or what is left |
| The whole step, all hubs together | 60 seconds |

- **Not retried:** a refused key, a rejected ref, a TLS failure, an answer that is not the hub's, and a rate limit lasting longer than the time left.
- **A malformed `TELO_HUB_API_KEY` or an unreadable credential file** is only a warning here.
- **A prerelease** is not registered, because hubs ignore prereleases. A failed push registers nothing.
- **`--dry-run`** reads each status once and registers nothing.
- **A missed registration heals** at the module's next final publish, an identical one included, or with `telo module register --workspace`.
- **A mistake in `telo-workspace.yaml`** still refuses the publish before the push, as today.

One `telo publish` in a release workspace pushes one module, so a loop over many pays the wait for each while a hub is down. The docs tell such a pipeline to leave the key off and run `telo module register --workspace` once at the end.

### Machine output

`telo module register -o json` writes `{ ok, dryRun, hubs, registrations }`.

| Member | Content |
|---|---|
| `hubs[]` | `{ address, credential, retryAfter }`; `credential` is `environment`, `sign-in` or null |
| `registrations[]` | one per module and hub: `{ hub, ref, given, module, ok, outcome, indexing, error }` |
| `given` | the arguments that named the module; `[]` under `--workspace` and in a publish |
| `module` | its workspace path, or null |
| `outcome` | `registered`, `already-registered`, `would-register`, `unpublished`, `unreadable`, `no-hub`, `failed`, `not-attempted` |
| `indexing` | `{ status, latestVersion, error }` as the hub last said, or null |
| `error` | `{ code, message, temporary }`, or null |

| Codes | Trying again |
|---|---|
| `rate_limited`, `hub_unavailable`, `indexing_timeout` | may help |
| `module_rejected`, `api_key_refused`, `hub_answer_unexpected`, `indexing_failed`, `destination_unknown` | will not |
| `registry_unavailable` | as `temporary` says |

`telo publish -o json` carries the same entries under `registrations`, `[]` when nothing applies.

| Command | Document |
|---|---|
| `telo hub login` | `{ ok, address, verified, principal, keyId, scopes, expiresAt }`; on failure `{ ok: false, address, problem: { code, message } }` |
| `telo hub logout` | `{ ok, address, signedIn: false }` |
| `telo hub status` | `{ ok, hubs: [{ address, credential, verified, principal, keyId, scopes, expiresAt, problem? }] }` |

A refused key exits 1 and an unreachable hub 75, for `login` and `status` alike.

### The hub

Both register routes and the boot seed record an `oci://` ref as its repository. At boot, a module already recorded with a version is replaced by its repository's record, so nothing stays listed twice. The discovery document gains `authorization`, with the meaning a control plane's has.

### This repository

The Publish workflow gains a `register-modules` job after `publish-modules`. It runs `telo module register --workspace` with `TELO_HUB_API_KEY` from a repository secret, holding a key for `https://telo.sh`. It logs in to GHCR with `packages: read`. It is skipped for candidates, and no other job waits for it, so a hub outage holds up no other job but leaves the Publish run failed. The secret is created before the workflow change lands: without a key the limit is 5 registrations per 10 minutes.

`telo-workspace.yaml` gains no `hubs` and no `registerOnPublish` here. The compose hub is filled with `pnpm run telo module register --workspace --hub-url http://localhost:8040`.

### Documentation and release

- CLI README: `telo hub`, `telo module register`, the publish step and its 60-second bound, and the meaning of exit 75.
- `docs/release/workspace-file.md` and `docs/release/modules.md`: the two keys, with the advice for loops. They warn that a private fork keeping a public `hubs` and `registerOnPublish: true` announces its refs there, so `hubs` changes together with `registry`.
- `docs/guides/distributing-an-application.md`: the command replaces `curl`, with a note that a new GHCR package is private by default, so the hub refuses it until it is public. `docs/extend/authoring-a-module.md` names it.
- `docs/reference/environment-variables.md`, `docs/reference/diagnostics.md`, the hub README (sign-in, `GET /access`, local use), the `api-key` verifier page.
- Benefits ledger: registering on publish. The authoring primer does not change.
- `cli/nodejs/CLAUDE.md` and `apps/hub/CLAUDE.md`, including that `cli/rust` owes `telo hub` and `telo module register`.
- Fragments for the CLI, the hub, the analyzer, `ide-support`, `release`, `api-key`, `oci-client`, `deploy-protocol` and `service-address`.

## Decisions

- **`telo hub` holds the sign-in, apart from `telo auth`.** A hub key is another credential from another operator. In one command, every login by address would have to guess which service it is, and a bare one could not mean the public hub.
- **`register` stays under `telo module`.** Beside `telo hub login` it would read as creating an account. The thing registered is a module.
- **`telo search` does not move and asks one hub.** Rankings from different hubs cannot be compared.
- **An API key, not a browser sign-in.** The hub has no accounts, so there is nobody to sign in. One that gains them adds an entry to `authorization`, and the command stays.
- **Keys in the environment carry their address.** A bare key could be sent to a hub it was not issued by.
- **No flag for a key.** It would show in process lists, shell history and CI logs.
- **A credential file of its own.** An older telo rewrites `deploy-credentials.json` and would drop what it does not know.
- **`hubs` sits beside `registry`, not in a top-level block.** One says where a module is published, the other where it is announced, and both may differ per module.
- **Two keys, not one mode.** `never` beside a list of addresses could contradict it, and naming a hub must not by itself turn registration on.
- **No `--exclude`.** It would have to be remembered on every run, and publish could not honour it. `hubs: []` is committed.
- **`TELO_HUB_URL` ranks below the workspace.** A shell variable must not send a private workspace's modules elsewhere.
- **A failed registration never fails a publish.** The push cannot be undone, and registering later has the same result. A failure stays visible as a warning and in `registrations`.
- **One budget for all hubs of a publish.** A budget per hub would add up inside one publish.
- **The status is read before registering.** Just registering would spend the rate limit on modules the hub already knows.
- **No alias for the removed script.** It defaulted to a local hub and the command to the public one, so an alias would silently change its target.

## Verify

- An author with no workspace registers a library and an application by ref on a machine never signed in.
- `telo module register --workspace` here reports `apps/hub` as `unreadable` or `unpublished`, by what the registry tells the caller, and exits 0; a second run sends no registration.
- Signed in to two hubs and a control plane, each survives signing out of the others.
- With two pairs in `TELO_HUB_API_KEY`, each hub receives only its own key. A hub named only by a workspace file receives no `Authorization` header.
- A bare `telo hub login` prompts for `https://telo.sh`; a revoked key is refused and not kept.
- `telo auth status -o json` is the same before and after a hub sign-in, and both wrong-command cases name the right one.
- With one of two hubs stopped, modules are registered with the other and the command exits 75.
- Eight new modules without a key: five registered, three `not-attempted`, exit 75; a run after the window completes them. With `--wait`, one run does.
- With `registerOnPublish` and the hub stopped, publish exits 0 with `ok: true`, prints the warning and takes under 30 seconds longer. Publishing again with the hub back registers the module.
- A rate limit of 10 minutes ends the publish step at once.
- A module with `hubs: []` in a workspace with `registerOnPublish: true` is never sent, and naming it without `--hub-url` exits 2.
- `…/sql@1.2.0` and `…/sql` are one module on the hub, and one recorded with a version before the upgrade is listed once after it.
- A registry outage during registration answers `503`, and the CLI retries it.
- The command registers against a hub of the previous release.
- Completion and hover in the workspace file offer `hubs` and `registerOnPublish`.
- A release registers a new module with no manual step, and a stopped hub fails only that job.

## Complete example after the change

A workspace whose modules go to the company's hub and the public one on every publish, except one that is never registered:

```yaml
release:
  ecosystems:
    telo:
      registry: oci://ghcr.io/acme
      hubs: [https://hub.acme.dev, https://telo.sh]
      registerOnPublish: true
  units:
    - { path: modules/*, ecosystem: telo }
    - path: modules/billing
      ecosystem: { telo: { ".": { hubs: [] } } }
```

A workspace using another hub and registering by hand writes `hubs: [https://hub.acme.dev]` alone; one that never registers writes `hubs: []`.

Signing in once, then registering what was published before the workspace opted in:

```console
$ telo hub login https://hub.acme.dev
API key for https://hub.acme.dev (its operator issues one):
Signed in to https://hub.acme.dev as acme-ci (apk_7hD2mQ9x)

$ telo module register --workspace --wait
https://hub.acme.dev (signed in)
https://telo.sh (anonymous)
  registered          oci://ghcr.io/acme/sql     https://hub.acme.dev  ready
  registered          oci://ghcr.io/acme/sql     https://telo.sh       ready
  already registered  oci://ghcr.io/acme/orders  https://hub.acme.dev  ready
  registered          oci://ghcr.io/acme/orders  https://telo.sh       ready
  no hub              oci://ghcr.io/acme/billing
```

In CI, with no sign-in:

```yaml
- run: telo module register --workspace
  env:
    TELO_HUB_API_KEY: |
      https://hub.acme.dev=${{ secrets.ACME_HUB_KEY }}
      https://telo.sh=${{ secrets.TELO_HUB_KEY }}
```

One module, from an author with no workspace:

```console
$ telo module register oci://ghcr.io/jo/weather@1.0.0
oci://ghcr.io/jo/weather: version 1.0.0 dropped; a hub tracks every version
  registered  oci://ghcr.io/jo/weather  https://telo.sh  pending
```

# @telorun/runner-protocol

The client-facing `/v1` contract of a Telo **runner**: the HTTP and SSE routes a
client (telo studio, the CLI, any tool) speaks to a runner, the events its
sessions stream, the byte channel's close codes, the error shape and the share
routes. A runner is the service that hosts a workspace and runs applications in
it; one contract is served by every runner backend.

This README is the specification. [`runner-protocol-schema.json`](./runner-protocol-schema.json)
holds every request, response, event and error shape (and `x-telo-routes`, the
route table naming each route's request and answers), and the TypeScript types in
`src/index.ts` mirror it. The package has no dependencies and no runtime logic.

Out of scope, specified elsewhere:

- the Docker Engine API subset served at `/v1/sessions/:id/engine` to a session's
  workload (the Engine API 1.41 subset `Docker.Engine` sends) — referenced, not
  restated;
- the debug frames a session's front relays — the debug wire format,
  `@telorun/debug-wire`;
- the tunnel a shared run connects to — specified by `@telorun/share-tunnel`
  ([`specs/tunnel-protocol.md`](../share-tunnel/specs/tunnel-protocol.md)).

## Two origins

A runner serves the routes below from its **runner origin**. The control plane serves
the `/v1` contract at `/runner/v1/…` of its own address (its discovery names that in
`Discovery.runner`), and every route in this README is relative to that base.

Interactive traffic passes neither the control plane nor the agent. A session's
`running` status carries `sessionUrl`, an origin routed to the session's **front**,
and the routes marked *session origin* in the tables below — the workspace routes,
`io-tickets`, the byte channel and `GET /v1/sessions/:id/apps/:app/debug` — are
served there, never at the runner origin. A runner that is its own front
answers them at its own origin and its status carries no `sessionUrl`. A runner
reports `running` with a `sessionUrl` only once that origin is routed to the front;
until then the session stays `starting`.

`sessionUrl` is written as the session's edge answers the public: `https://<session
id>.<base domain>`, with `:<port>` where the edge answers on another port than 443, or
`http://<session id>.localhost:<port>` on a loopback edge (a control plane on one
computer). An endpoint's `url` is written the same way. It is a serialized origin, so a
client compares it as text.

`sessionFeatures` lists the route families the front serves: `workspace`, `io`,
`debug`. A client uses a route at `sessionUrl` only when the list names its family
and ignores a name it does not know. A front's routes change only additively within
`/v1`, and a front announces its generation and features to its agent, which is
where `sessionFeatures` comes from.

## Conventions

- JSON bodies, `Content-Type: application/json`. **Every response and event
  shape is closed**: a runner answers no member the schema does not list, so a
  client may reject one. A client must ignore an event `type` it does not know.
- Timestamps are RFC 3339 strings.
- **Errors** are RFC 9457 `application/problem+json`, the deploy protocol's `Problem`:
  `type`, `title`, `status`, `code`, optional `detail` and `errors: [{ pointer, code,
  message }]`, plus the extensions a code names. **Clients read `code`, never `type` or
  `title`**, and the answer's status rather than the member. A `pointer` is a JSON
  Pointer beginning `/body`, `/query/<name>` or `/path/<parameter>`. `409 session_exists`
  carries the existing `sessionId`; `telo_version_unavailable` carries `app`, `version`,
  `reason`; `428 terms_required` carries `terms: { version, title, body }`. The front's
  in-band refusal on the byte channel (`{ "type": "error", "code": "resize_unsupported",
  "io": "streams" }`) carries `code` too. [`vectors/problems.json`](./vectors/problems.json)
  shows each shape.
- A session another caller owns answers the same `404 not_found` as one that does
  not exist.

## Credentials

Every session route takes the caller's credential, which names the **owner**. On a
control plane the owner is an account of that control plane, never a foreign issuer's
`(iss, sub)`:

- **An identity**: `Authorization: DPoP <access token>` plus one `DPoP` proof
  header (RFC 9449), accepted only by a runner that advertises `identity` on
  `/v1/capabilities`. The access token is an RFC 9068 JWT whose `aud` contains
  the origin the request is sent to — the runner's `identity.resource`, or, for a
  route at `sessionUrl`, that origin, requested by resource indicator and issued
  only to the session's owner — its port included where `sessionUrl` writes one, and
  `http` only for a host of the client's own computer (`localhost`, `*.localhost`,
  `127.0.0.0/8`, `[::1]`); the proof has `htm` equal to the method, `htu`
  the URL the request was sent to without query or fragment (its port included), `ath`, a fresh
  `jti` and `iat` within 120 s. A client checks `identity.resource` against the
  URL it connects to and never takes it from the runner.

No credential is `401 session_auth_required`; a refused token or proof is `401
invalid_token` / `invalid_dpop_proof` with `WWW-Authenticate: DPoP …`; an issuer
the runner cannot reach is `503 identity_provider_unavailable`. A bearer secret is no
credential, and no response carries one.

On the control plane's `/runner/v1` deploy tokens cannot hold sessions either, so a `401` carries `WWW-Authenticate: DPoP algs="ES256"` alone;
a failed proof carries `DPoP error="invalid_dpop_proof"`, and a proof lacking the
server's nonce `DPoP error="use_dpop_nonce"` with a `DPoP-Nonce` header to retry with.
A front verifies access tokens against the control plane's keys, delivered with the
session's desired state, and never calls the control plane to do it.
A proof is accepted once per front; outside that window it is refused by its nonce
(`use_dpop_nonce`). A proof a front took before is `401 invalid_dpop_proof`.

## Discovery and health

| Route | Answer |
| --- | --- |
| `GET /v1/health` | `200 { ok: true, version }` — the runner's own version. |
| `GET /v1/capabilities` | `200` `RunnerCapabilities`: `displayName`, `description`, `config.schema` (a JSON Schema of the editable session config, plus `config.supersededByTelo`), `features`, optional `terms` and `identity`. |
| `GET /.well-known/oauth-protected-resource` | `200` the same `identity` document (RFC 9728), on a runner that accepts identity; also at the path-inserted form for an audience with a path. |
| `POST /v1/probe` | `{ config? }` → `200` `AvailabilityReport`: `{ status: "ready" }`, `{ status: "needs-setup", issues }` or `{ status: "unavailable", message, remediation? }`. |

`features` lists what the runner enforces: `io` (byte-channel modes `tty` /
`streams`; a Run asking for another is `400 io_unsupported`, never downgraded; a
control plane lists `["tty","streams"]` on every OS),
`ports`, `agents` (the one co-resident agent it names; another is `400
unknown_agent`), `teloVersions` (an application's `telo` is honoured or refused,
never substituted; absent, a request naming one is `400 telo_version_unsupported`)
and `shares`.

`terms`, when present, must be accepted: `POST /v1/sessions` carries
`x-telo-accepted-terms: <terms.version>`, else `428 terms_required`.

## Sessions

A session is a workspace: one workload with one idle slot per application,
started by Run. Its `status` is `starting`, `running`, `suspended`, `failed` or
`stopped`; `stopped` and `failed` end the event stream, and `suspended` keeps the
record and storage so `resume` rebuilds it under the same id. `running` carries
`sessionUrl` and `sessionFeatures` (see *Two origins*), `endpoints`, `inspectUrl`,
`agentStatus` and the co-resident `agent` endpoint, each optional.

**The agent is an optional member of its session.** Nothing that goes wrong with it
fails, suspends or blocks the session or any app's run: the session runs on without
it, and the server keeps trying to start it, with no step of the client's. The
document's `agent` stays the name asked for, whatever happens to it; what happens is
only `agentStatus` (see *Events*).

| Route | Request → answer |
| --- | --- |
| `POST /v1/sessions` | `CreateSessionRequest { workspace, agent?, apps, config? }` → `201 { sessionId, streamUrl, createdAt }`. One session per owner and workspace: a second is `409 session_exists`. A control plane places the session on a target that takes sessions and keeps it there for life; none is `409 session_target_missing`, whose message names each skipped target and why. |
| `GET /v1/sessions` | Identity only. `?workspace=` optional → `200 { sessions: [{ sessionId, workspace, status, lastActiveAt }] }`, newest activity first. |
| `GET /v1/sessions/:id` | `200` the session document: `sessionId`, `workspace`, `status`, `agent` (name or `null`), `config`, `apps` (each `name`, `entryRelativePath`, `ports`, `telo?`, `state` `pending`/`ready`/`running`, `runId?`, `io?`, `generation`), `createdAt`, `lastActiveAt`, `suspendedAt` (or `null`). |
| `DELETE /v1/sessions/:id` | `204`. Deletes the workload, storage and record. |
| `PUT /v1/sessions/:id/apps` | `{ apps }` → `202 { apps: [<name>] }`. An app may declare the port the agent listens on: it wins, and the agent waits (`agent_port_conflict`) until no app declares it. |
| `PUT /v1/sessions/:id/agent` | `{ name }` (one of `features.agents`) or `{ name: null }` → `202 { agent }`. The name the session already names starts that agent afresh: a new token, every retry and its pause begun again, no app's run ended. `202` also while an app declares the agent's port or its runtime cannot be had: the agent is then `unavailable` with that code and starts by itself once it can. |
| `POST /v1/sessions/:id/apps/:app/run` | `{ env, io, cols?, rows? }` → `202 { runId }`. |
| `POST /v1/sessions/:id/apps/:app/stop` | `202 { runId }`, `{ runId: null }` when nothing was live. |
| `POST /v1/sessions/:id/reload` | `?app=` optional (every app otherwise) → `202 { reloaded: [<name>] }`. |
| `POST /v1/sessions/:id/suspend`, `…/resume` | `202 { sessionId }`. A resume while the target's running sessions are at its maximum is `503 overloaded` with `Retry-After`; on a target that no longer takes sessions it is `409 session_target_unavailable`. |
| `POST /v1/sessions/:id/io-tickets` | *Session origin.* `{ app }` → `201 { ticket, expiresAt }`. |
| `GET /v1/sessions/:id/apps/:app/debug` | *Session origin.* `text/event-stream`; each message's `data` is one frame of the app's kernel debug stream, relayed unjudged (a frame over 1 MiB as a stand-in carrying its name, timestamp and size), its `id` the replay cursor. |

An app is `{ name, entryRelativePath, ports?, telo? }`: `name` a DNS label of at
most 63 characters unique in the session, `ports` `{ port, protocol, transport: tcp|udp,
exposure: network|local, publicHosts? }` unique (by `transport` and `port`) across the
whole session — `protocol` is the application protocol (`http`, `https`, `grpc`,
`mqtt`, …), an open token a runner exposes only when it knows it, and a `local`
port is never exposed. `env` is **required**: the name (`^[A-Za-z_][A-Za-z0-9_]*$`)
of the variable the app's port number is supplied through, which is how a session
app learns the port its address routes to. A mapping lacking `env`, `transport` or
`exposure` is not a mapping of this contract: the request is `400 validation_failed`.
`port_conflict` is two apps' mappings clashing; the agent's port is never one: an app
declaring it is answered as any other, and the agent waits for it (see above).
`telo` is a plain release version (every app names one, or none does).

A request body that does not satisfy its shape in
[`runner-protocol-schema.json`](./runner-protocol-schema.json) — a member missing, of
the wrong type or not in the schema, or a body that is not JSON at all — is `400
validation_failed`, whose `errors` name every failing member by JSON pointer
(`/body/apps/0/ports/0/env`). Shape is judged before meaning: `validation_failed` comes
before any refusal of what a well-shaped request asks (`invalid_app_name`,
`port_conflict`, `invalid_path`, …). `invalid_config` is only a refused session
`config`.

Refusals by status: `400` `validation_failed`, `invalid_app_name`, `reserved_app_name`,
`duplicate_app_name`, `invalid_entry`, `port_conflict`, `invalid_telo_version`,
`telo_version_unsupported`, `telo_version_unavailable`, `invalid_config`,
`unknown_agent`, `io_unsupported`, `invalid_path`; `401` `session_auth_required`,
`invalid_token`, `invalid_dpop_proof`, `use_dpop_nonce`; `403` `origin_not_allowed`; `404` `not_found`,
`unknown_app`, `feature_unsupported`; `409` `session_exists`, `run_active`, `app_not_ready`, `not_running`,
`not_suspended`, `session_busy`, `session_target_missing`, `session_target_unavailable`, `share_target_unavailable`; `413` `payload_too_large`; `426` `upgrade_required`; `428 terms_required`; `429` `too_many_sessions`,
`too_many_shares`, `reload_rate_limited`; `500` `run_failed`, `set_apps_failed`, `set_agent_failed`,
`session_store_failed`, `workspace_failed`, `ticket_failed`; `503` `identity_provider_unavailable`, `overloaded` (with `Retry-After`); `507` `storage_full`.

`429 too_many_sessions` counts one owner's running sessions across every target of the
control plane. `403 origin_not_allowed` is a front's or the control plane's refusal of a
request whose `Origin` is not admitted (see *The byte channel*).

## Events

`GET /v1/sessions/:id/events` is `text/event-stream`. Each message's `id` is the
replay cursor (resume with `Last-Event-ID` or `?lastEventId=`) and its `data` one
`RunEvent`, discriminated by `type`:

- `status { status }` — the session's status; `running` carries `sessionUrl?`,
  `sessionFeatures?`, `endpoints?`, `inspectUrl?`, `agentStatus?` and the co-resident
  `agent?` endpoint. Each change of the agent's state is one `running` status.
  - `agentStatus` is present exactly when the session names an agent: `{ state,
    restarts, code?, reason?, ended? }`, held by `AgentStatus` in the schema;
    [`vectors/agent-status.json`](./vectors/agent-status.json) shows each state. The
    status of `GET /v1/sessions/:id` carries neither it nor `agent`.
    - `state` is `starting` (asked for and not yet answering), `available` (its port
      accepted a connection since its process last started) or `unavailable`.
    - `restarts` counts its process's starts after the first since the agent was last
      started fresh: a create, a resume, a `PUT …/agent`, a new front.
    - `ended` is `{ code }` or `{ signal }`, the last ending of its process, kept across
      a restart.
    - `code` and `reason` are present exactly while `unavailable`. `reason` is the
      server's own fixed sentence for the cause ("Its process ended with status 1.",
      "Its process could not be started.", "Its image could not be pulled."), at most
      1024 bytes, cut with "…" — never the agent's own output nor a system's error text.
      A deliberate restart of the agent is `starting`, never a failure.
  - `agent` (its endpoint and token) is present exactly while `agentStatus.state` is
    `available`.

  `code` is one of a closed set; a client reads one it does not know as
  `agent_start_failed`:

  | `code` | The agent… |
  | --- | --- |
  | `agent_port_conflict` | waits: an app of the session declares the port it listens on, and the app wins. It starts by itself once none does. |
  | `agent_runtime_unavailable` | cannot be run: no telo release it names can be had. It starts by itself once one can. |
  | `agent_start_failed` | could not be started: its place in the session could not be made, its secrets do not open, its process could not be started, or the session's front runs no agent. |
  | `agent_exited` | ended; it is started again after a pause. |
  | `agent_unanswered` | runs, but its port accepted no connection within 60 seconds. |

  The server keeps trying in every case, and gives up never. A restart's pause is 1 s,
  doubling to at most 300 s, with up to 20 % added at random, and begins again from 1 s
  once the agent was `available` for 60 s.
- `progress { app?, phase: build|provision|boot, message, done? }`.
- `app { app, state: ready|running, runId?, ended? }` — one app's slot; `ended`
  is `{ runId, code?, signal?, reason? }`. A run that went away with its workload
  (a suspend, an app-set change, a failure) is reported `ended`, with the
  reason, when the app is next `ready`, followed by the plain `ready` of its new
  slot.
- `run { app, generation, phase: started|completed|failed, … }` — one
  generation of one process: `started` carries `trigger` (`run` / `watch` /
  `manual`) and the runtime's reported `telo?`; `completed` carries `code` and
  `durationMs?`; `failed` carries `reason`.
- `openUrl { app, generation, url, reach: port|public|unrouted|external, port? }` —
  the app asked for a page; the runner never builds an address a client opens.
  `reach` is decided once every port change the session's apps announced before
  the request is routed or has failed, or 10 seconds have passed since it was
  announced, judged then by what is served:
  - `public` — the URL's origin (scheme, host and port, exactly) is one this
    runner serves a `tcp` port of the session's apps on, whichever app asked and
    whichever of the port's addresses it is; `port` is that port. Decided by what
    the runner routed, never by what the app announced. A client opens `url` as
    written, after re-parsing it, and may treat it as the app's own page.
  - `port` / `unrouted` — else, the URL names a port of the app's own machine: its
    host is `localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`, `0.0.0.0` or
    `[::]` (a trailing dot ignored), and `port` is the explicit port or else 443
    for `https` and 80 for `http`. `port` when that is a routed `tcp` port of an
    app, else `unrouted`. `openUrlPort(url)` is the rule for `port` as code.
  - `external` — any other URL, with no `port`: a served host under another
    scheme, port or a trailing dot included.

  A client treats a `reach` it does not know as `external`.
  A client applies `openUrlPort` the same way to URLs printed in a run's
  output: a loopback one is a link only at a port the run has an endpoint for.
- `reachability { app, port, state: checking|reachable|unreachable }`.
- `route { app?, host, port?, state: pending|programmed|unprogrammed, reason? }` — `port`
  (and `app`, where an app declares that port) is present for an app port's host; both are
  absent for the session origin, whose `host` is `sessionUrl`'s. After `running`, a route at
  `sessionUrl` is served while the origin's last `route` state, if one was sent, is
  `programmed`. A route at `sessionUrl` answered `404 unknown_app`, `404 host_unrouted` (nothing
  routes the origin) or `502 upstream_unreachable` (its front does not answer, as while it
  restarts) is not served now: a client asks again later, and it is never an ending.
  No order is promised between an app's events and the session's `running`
  status. [`vectors/route-events.json`](./vectors/route-events.json) shows each shape.
- `endpoints { app, added?, removed?, rejected? }` — an app's declared port set
  changed.

Neither workload output nor debug frames travel this stream: output goes over the
byte channel and debug frames are read at `sessionUrl`. An older runner's `debug`
event is an event type a client ignores.

## Workspace

All three routes are session origin.

| Route | Request → answer |
| --- | --- |
| `GET /v1/sessions/:id/workspace` | `200 { files: [{ path, hash }] }` — `hash` the lowercase hex sha256 of the bytes. |
| `POST /v1/sessions/:id/workspace` | `{ write?: [{ path, content, encoding?: utf8\|base64 }], delete?: [<path>] }` → `200 { written, deleted }`. |
| `GET /v1/sessions/:id/workspace/file` | `?path=&encoding=utf8\|base64` (default `utf8`) → `200 { content, size }`, `size` the byte length. |

Every request body a front takes is bounded at 64 MiB (67 108 864 bytes), past which it
answers `413 payload_too_large`; a write that finds no room is `507 storage_full`, the
deploy protocol's code with the same meaning, whatever the operating system's own error.
A workspace operation that fails for any other reason is `500 workspace_failed`, and a
failed `io-tickets` mint is `500 ticket_failed`. The bound and both refusals are pinned in
`vectors/workspace.json` (`limits`).

All three answer `409 not_running` while the session has no live workload, and
`409 session_busy` while it is being removed or replaced — try again once the
session settles. The front serves them over the session directory itself.

**The contract**, pinned by [`vectors/workspace.json`](./vectors/workspace.json), which
every implementation runs:

- **Paths** are `/`-separated and relative to the workspace root. A path is
  normalized as POSIX (`.` and `..` segments and repeated or trailing `/` collapse,
  leading `/` stripped); one that is then empty, `.`, or contains `..`, a NUL or a
  `\` is `400 invalid_path`.
- **Excluded by contract:** `node_modules`, `.telo` and `.git`, a file or directory
  of those names at any depth, are outside the workspace contract in every
  direction: the tree never lists one, and a read, write or delete whose path holds
  one as any segment is `400 invalid_path`, its message naming the excluded segment
  (a change set holding one is refused whole). What the session's own processes
  write there through the filesystem is untouched. (`dist` is ordinary content.)
- **The tree** lists regular files only, no directory, ordered by the UTF-8 bytes of
  the path; a client diffs it against its own by `hash`.
- **No-follow:** a symlink is never followed and never listed. A path whose existing
  components include a symlink, including the last one for a read or a write, is
  `400 invalid_path`; a delete removes a symlink itself and, as a last component, is
  allowed.
- **A change set** is checked as a whole first: one invalid path refuses it all,
  with nothing applied. Then writes (parents created, existing files replaced) and
  deletes (a path already absent counts as deleted) are applied; `written` and
  `deleted` count the entries requested.
- **A read** of an absent path or a directory is `404 not_found`.

## The byte channel

*Session origin.* `GET /v1/sessions/:id/io?app=<name>&ticket=<ticket>` upgrades to a
WebSocket. A ticket is single use, valid 30 s, minted by `POST …/io-tickets` (which
takes the access token); no credential appears in a URL, because a browser cannot set
a header on an upgrade. An upgrade without a ticket is accepted and closed `4401`.
**Origins:** a front admits the control plane's own origin, the control plane's
`origins` list and Studio desktop's fixed webview origins; any other `Origin` is `403
origin_not_allowed` on a route and a close `4403` on the upgrade. Every server frame is `[seq:4 BE][stream:1][payload]`, with
`stream` `0` (tty), `1` (stdout) or `2` (stderr). Close codes: `4401` no ticket;
`4403` a ticket unknown, used, expired or minted for another session or app, or an
origin the front does not admit; `4404` the session or app is gone; `4410` the
session ended with nothing left to replay.

## Shares

A share is a stable public address for a run on the caller's own machine
(`telo run --share`). It is the caller's until deleted. These routes are offered
only while the runner's `features.shares` is present, `{ maxPerOwner,
maxConnectedPerOwner, retentionSeconds }`, and take an identity.

| Route | Request → answer |
| --- | --- |
| `POST /v1/shares` | `{ name, application }`, get or create by `name` → `201` when new, `200` when it exists: `{ id, name, application, publicUrlTemplate, publicUrlSecondaryTemplate, tunnelUrl }`. The templates are handed to the kernel verbatim; `tunnelUrl` is the `wss://` tunnel endpoint. |
| `GET /v1/shares` | `200 { shares: [{ id, name, application, connected, lastActiveAt }] }`, newest activity first. |
| `DELETE /v1/shares/:id` | `204`. |

A share's id is 12 of `a-z` and `0-9`, never issued twice, and the first label of
every host it has, all under one base domain: `publicUrlTemplate` is
`https://{port}-<id>.<base domain>`, `publicUrlSecondaryTemplate`
`https://{label}--{port}-<id>.<base domain>` and `tunnelUrl`
`wss://<id>.<base domain>/v1/shares/<id>/tunnel`, written as the target's public listener answers (`ws` for `http`, and its port where it is not the scheme's own). A control plane gives a share the
default base domain of the target whose share relay serves it, fixed at its creation
for its life. A share not connected is deleted `retentionSeconds` after
`lastActiveAt`, the latest of its creation, its last connect and the end of its last
connection.

Refusals:

- `400 validation_failed` — the body is not `{ name, application }`, each a string of
  1 to 512 characters, and nothing else; `errors` names each failing member.
- `401` — as for the session routes (*Credentials*).
- `403 origin_not_allowed` — a page whose `Origin` the runner does not admit.
- `404 not_found` — an unknown, deleted or another owner's share; the three answer
  alike.
- `404 feature_unsupported` — shares are not offered now: `detail` says why (no share
  relay runs, or why the relay's target serves none) and what to do.
- `409 share_target_unavailable` — `POST` of an existing share whose target no longer
  serves shares: `detail` names the target and says to delete the share, which gives a
  new one new addresses.
- `429 too_many_shares` — the owner keeps `maxPerOwner` shares already; `detail` says
  to delete one with `telo shares delete <id>`.

`detail` always says what to do next. The tunnel at `tunnelUrl` speaks
generation 2 of the tunnel protocol (`telo-share-2`; generation 1 is retired): a share's
secondary hosts, each `<label>--<port>-<id>.<base domain>`, are those its run announces
in the tunnel's `ports` message, at most 64 hosts per share with its tunnel's and one per
port. The tunnel's close codes and control messages are specified by
`@telorun/share-tunnel` ([`specs/tunnel-protocol.md`](../share-tunnel/specs/tunnel-protocol.md)),
not here.

## Changing the contract

A change to a route, a member, a status or a code is made here — this README, the
schema and the types together — and an implementation's tests hold every answer it
serves to the schema. A member a runner newly answers must be added to the schema first.
The workspace contract changes with `vectors/workspace.json` and the test that runs it
(`tests/workspace-vectors.test.ts`, over a small reference implementation).

Within `/v1` the control plane's and a front's routes change only additively; a client
ignores a member, event type or `sessionFeatures` name it does not know.

# The session supervisor protocols

**Status: normative.** The session supervisor (`supervisor`, the `telo-sessions` crate in `packages/sessions/`) has two roles, each driven over a protocol of its own with its own generation:

- **Part A — the slot protocol, generation 2.** An app slot runs one app process at a time. Every app container runs the supervisor as its main process in this role, driven over a WebSocket — by a session's front (its remote slots, § 15); a front drives its local slots in process with the same messages and frames.
- **Part B — the front protocol, generation 2.** A session's front (`supervisor front`) serves the session origin and owns the session's processes; its agent drives it over one control connection.

Each part is pinned by its vectors (`vectors/slot/`, `vectors/front/<generation>/`); a behaviour the vectors pin and this text contradicts is a defect in this text.

# Part A — the slot protocol, generation 2

A front and a slot agree on the **generation** and nothing else: the supervisor ships inside the build that delivers it and has no version of its own. A change to anything in this part is a new generation.

The slot runs the argv it is handed, and forwards a loopback port it is asked for (§ 8); what a run means is its driver's.

A generation-1 supervisor — one an earlier agent build left — has no port forward: it closes a generation-2 `hello` `4426`, and its front gives the slot up (§ 15).

## 1. Starting the supervisor

The supervisor is one statically linked executable, `supervisor`, depending on nothing in the image it runs in. The slot role serves this protocol on Linux only; the front role (Part B) runs on Linux, macOS and Windows.

| Input | Meaning |
|---|---|
| `TELO_SUPERVISOR_LISTEN` | Required. The `ip:port` it listens on (`127.0.0.1:0` picks a free port), or a host-less `:<port>`: every address family the machine has (IPv6 unspecified, dual-stack where the kernel allows; IPv4 only where it refuses IPv6 sockets), what a pod of an IPv6-only cluster needs. |
| `TELO_SUPERVISOR_TOKEN` | Required, non-empty. The one bearer token a connection must present. |
| `--workspace <dir>` | Optional, absolute. What a relative `run.cwd` resolves against. Default `/workspace`. |

Both variables are removed from the supervisor's environment before anything else starts, so no run inherits them. Any other argument is refused.

**Exit status:** `2` for a configuration it refuses, `1` when it cannot listen or start, `0` after a shutdown (§ 7), `70` when the output seq is exhausted (§ 5).

**Log:** the supervisor's stdout carries nothing; its stderr carries only its own log, one line per entry: `supervisor <info|warn|error>: <message>`. Once listening it writes `supervisor info: listening on <ip:port>`, with the port actually bound.

## 2. The channel

One WebSocket at `GET /v1/supervisor` on the listen address, and any number of port forwards at `GET /v1/port-forward` (§ 8). Any other path is answered `404` without an upgrade.

Every connection, on either path, carries `Authorization: Bearer <token>` (the scheme is case-insensitive). It is judged once the upgrade completes:

| Credential | Close |
|---|---|
| no `Authorization`, another scheme, or an empty token | `4401` |
| a token that is not `TELO_SUPERVISOR_TOKEN` | `4403` |

The comparison takes a time that depends on the lengths only.

On `/v1/supervisor` (a port forward carries bytes only, § 8):

- **Text frames** are JSON control messages: one object with a string `type`.
- **Binary frames** from the front are stdin bytes (§ 4.5); from the supervisor, output frames (§ 5).

## 3. The handshake

**The front speaks first:** `{ "type": "hello", "generation": 2, "lastSeq": <n> }`, `lastSeq` an integer from `0` to `2³²−1`, the last output seq the front holds from this supervisor (`0` for none).

- No first message within **10 s** closes `4408`.
- A `hello` of another generation closes `4426`. The generation is judged **before any other field**, since another generation may define them differently.
- A first message that is anything but a valid `hello` closes `4400`.

**The supervisor answers** `{ "type": "hello", "generation": 2, "instance": <id>, "state": "idle" | "running", "runId"?: <id> }`:

- `instance` is random per supervisor process (32 hex digits). A front holding seqs from another instance is talking to a restarted container: its run is gone and its seqs mean nothing here.
- `runId` is present exactly when `state` is `running`, naming the live run.

Right after its `hello`, the supervisor sends every output frame it retains with a seq above `lastSeq`, oldest first, then live output — with nothing lost or repeated between the two.

**One connection drives a supervisor.** A connection that completes its handshake supersedes the one before it, which is closed `4409`. A second `hello` on one connection closes it `4400`.

## 4. Messages

Every message is validated strictly: a missing field, a field of the wrong type or out of range, and a field this generation does not define all close the connection `4400`. The ranges are the same everywhere: `runId` a non-empty string; `cols` / `rows` integers from `1` to `10000`; `graceMs` an integer from `0` to `3600000` (one hour).

### 4.1 Front → supervisor

| Message | Fields |
|---|---|
| `hello` | `generation`, `lastSeq` (§ 3) |
| `run` | `runId`; `argv`, a non-empty array of strings, the first non-empty, none holding NUL; `env`, an object of string values, each name non-empty and holding neither `=` nor NUL, no value holding NUL; `cwd`, a non-empty path; `io`, `"tty"` or `"streams"`; `cols` and `rows`, both or neither |
| `stop` | `runId`, `graceMs` |
| `resize` | `cols`, `rows` |

### 4.2 Supervisor → front

| Message | Fields |
|---|---|
| `hello` | `generation`, `instance`, `state`, `runId` when running (§ 3) |
| `started` | `runId` |
| `exited` | `runId` and exactly one of `code` (the exit status) and `signal` (the terminating signal's name, `"SIGTERM"`) |
| `failed` | `runId`, `reason`: a spawn that never ran |
| `refused` | `runId`, `code`: `"run_active"` or `"no_run"` |

The front validates these as strictly, and closes `4426` on a supervisor `hello` of another generation and `4400` on anything else malformed.

### 4.3 `run`

- **No run is live:** the supervisor starts the process (§ 6) and answers `started`, or `failed` when it cannot start it.
- **This run is live:** `started` again; nothing else happens.
- **Another run is live:** `refused` with `run_active`.
- **This run is the one that ended last:** its ending again (`exited` or `failed`); it is never started a second time.

Only the most recent ending is remembered.

### 4.4 `stop`

- **This run is live:** SIGTERM to its process group, then SIGKILL when it has not ended after `graceMs`. Nothing is answered now: the `exited` follows when it ends. A `stop` of a run already stopping changes nothing.
- **This run is the one that ended last:** its ending again.
- **Otherwise:** `refused` with `no_run`.

### 4.5 `resize` and stdin

`resize` sets the live run's pty size. It is ignored under `streams` and when no run is live.

A binary frame from the front is written to the live run's stdin — the pty under `tty`, its stdin pipe under `streams` — in order, as raw bytes. With no live run it is discarded. A run that closed its stdin discards what follows.

## 5. Output

Every chunk a run writes is one binary frame `[seq:4 BE][stream:1][payload]`, the byte channel's framing:

- `stream` is `0` (`tty`) under `tty`, and `1` (`stdout`) or `2` (`stderr`) under `streams`, which stay separate.
- `seq` starts at `1` and grows by one per frame for the supervisor process's whole life, across runs. A supervisor that would pass `2³²−1` exits `70`.
- **The ring:** the supervisor retains frames up to 1 MiB of payload, and always the newest frame. A front that reconnects asking for seqs the ring no longer holds is sent what it does hold; the gap is visible in the seqs.
- **Backpressure:** a connection with more than 4 MiB queued and unsent is closed `4429`. The run continues, and the reconnect is replayed from the ring.

**A message with no connection to take it is not queued.** A reconnecting front learns the state from `hello`, the output from the ring, and an ending it missed by asking with `stop` or `run`, which answer it (§ 4.3, § 4.4) and start or stop nothing. **A dropped connection stops nothing.**

## 6. Processes

- **One process group per run.** The run is started in a session of its own, with an empty signal mask.
- **`tty`:** a fresh pty per run, of `cols` × `rows` (default 80 × 24), as the run's controlling terminal and its stdin, stdout and stderr. `TERM` is `xterm` when neither `env` nor the supervisor's environment sets it. A run that left a terminal in raw mode cannot affect the next one.
- **`streams`:** a pipe each for stdin, stdout and stderr.
- **Environment:** the supervisor's own (the container's, without the two variables of § 1), overlaid with `env`. `env` lives only in the supervisor's memory and the run's environment.
- **Working directory:** `cwd`, resolved against `--workspace` when relative.
- **Ending:** when the run's process ends, the rest of its group is sent SIGKILL. `exited` is sent once the process has ended and its output is closed, or 2 s after it ended when something still holds its output.
- **Reaping:** the supervisor reaps every child, orphans included — as PID 1, or as the child subreaper when it is not.
- **The supervisor's own end:** however the supervisor ends, SIGKILL included, the live run's group is sent SIGTERM, and SIGKILL 10 s later. A keeper does it: the supervisor's executable re-run as `supervisor keep-children` in a process group of its own, which the supervisor starts first and starts again should it die.

## 7. Shutdown

On SIGTERM or SIGINT the supervisor stops accepting connections and forwards SIGTERM to the live run's group. Once the run has ended — `exited` sent — it closes the connection `1001` and exits `0`. It never escalates to SIGKILL itself: the container engine's own grace does. A port forward is not closed first: it ends with the process.

## 8. Port forwards

`GET /v1/port-forward?port=<n>` relays raw bytes between the WebSocket and one TCP connection the supervisor opens to **`127.0.0.1:<n>`**, so a front reaches a port a run binds to the container's loopback and nothing else on the network does (kubectl's port-forward, SSH's `-L`). The supervisor dials no other address.

- **Independent of the channel.** A forward says no `hello`, supersedes no connection and is superseded by none; any number may be open beside the one driving the supervisor, and none is affected by a run starting or ending.
- **The request, in order:** the bearer token as § 2 judges it (`4401` / `4403`); then the query, which is exactly `port=<n>`, `n` a decimal from `1` to `65535` with no sign or leading zero — anything else, another parameter included, closes `4400`; then the dial — a port nothing accepts a connection on closes `4502`. Nothing the front sends is read until the dial has succeeded.
- **Bytes:** each binary frame from the front is written to the port in order; what the port sends arrives as binary frames, in order, chunked as the supervisor reads it. A text frame from the front closes `4400`.
- **Backpressure:** while more than **1 MiB** read from the port is not yet written to the WebSocket's connection, the supervisor reads nothing more from the port. A forward is never closed for a slow front: the port's own sender waits instead.
- **Ending:** the port ending its connection closes the forward `1000`, behind every byte it sent; the connection failing closes `4502`. The front closing or dropping the forward ends the port's connection. A WebSocket has no half-close, so either side ending ends both directions.

## 9. Close codes

| Code | Sent by | Meaning |
|---|---|---|
| `1000` | supervisor | A port forward's port ended its connection. |
| `1001` | supervisor | It is shutting down. |
| `4400` | either | A malformed message, or one out of order; a port forward's malformed query or a text frame on it. |
| `4401` | supervisor | No bearer token. |
| `4403` | supervisor | The wrong token. |
| `4408` | supervisor | No `hello` within 10 s. |
| `4409` | supervisor | Another connection took over. |
| `4426` | either | A `hello` of another generation. The front gives the slot up (§ 15). |
| `4429` | supervisor | The front fell more than 4 MiB behind. |
| `4502` | supervisor | A port forward's port: nothing accepts a connection on it, or its connection failed. |

## 10. Vectors

`vectors/slot/` pins this generation; the crate README describes the format. `messages.json` (its `portForward` section the forward's query) and `output-frames.json` are run by both implementations' codecs, `exchanges.json` against the built executable by the crate's tests.

# Part B — the front protocol, generation 2

A session's **front** is the supervisor started as `supervisor front`, one per session inside its workload: the workspace container (docker), the session pod (kubernetes), the `telo-session-*` unit (systemd) or a child process (host). It serves the session origin's routes — the runner protocol's *session origin* routes (`packages/runner-protocol/README.md`) — itself, owns the session's processes (through its slots: in its own process, or an app container's supervisor, § 15), and passes its agent only projected events and raw open-URL requests. It knows `telo run` and the kernel's lifecycle events, and links no telo runtime.

Generation 2 added a remote slot to each app (`desired.apps[].slot`), the session agent (`desired.agent`, with the `port` it is tried at) and its `agent` event (`running`, `available`, `unavailable`, `ended`). Generation 1 is the same protocol without them; `vectors/front/1/` pins it.

## 11. Starting a front

| Input | Meaning |
|---|---|
| `TELO_FRONT_LISTEN` | Required. The session origin's `ip:port` or `:<port>` (as `TELO_SUPERVISOR_LISTEN`), the one the edge routes `sessionUrl` to. |
| `TELO_FRONT_CONTROL_LISTEN` | Required. The control listener's `ip:port` or `:<port>`, never routed from the edge. |
| `TELO_FRONT_TOKEN` | Required, non-empty. The bearer token a control connection presents. |
| `TELO_FRONT_CREATED_AT` | Required, RFC 3339. When the session's workload was created, as recorded in the store. |
| `--workspace <dir>` | Required, absolute. The session directory: what the workspace routes serve and every run starts in. |

All four variables are removed from the front's environment before anything starts. Once listening it logs `supervisor info: listening on <ip:port>` and `supervisor info: control listening on <ip:port>`, with the ports actually bound.

**Lifetime.** A front lives at most **6 h from `TELO_FRONT_CREATED_AT`**. Past it, it does not start; when it is reached, the front stops (§ 16). Its `hello` says when (`expiresAt`).

**Exit status:** `2` for a configuration it refuses, `1` when it cannot listen or start, `0` after a stop on SIGTERM or SIGINT (Ctrl-C on Windows), `3` when its lifetime is over — at start or reached.

## 12. The control connection

One WebSocket at `GET /v1/front` on the control listener; any other path is `404`. The bearer token is judged as in § 2 (`4401` / `4403`). Text frames only, one JSON object with a string `type` each; a binary frame closes `4400`.

**The front speaks first:** `{ "type": "hello", "generation": 2, "features": [...], "instance", "createdAt", "expiresAt", "seq", "apps": [{ "app", "state": "ready" | "running", "runId"? }] }`.

- `features` lists the route families the front serves at the session origin: `workspace`, `io`, `debug`. The agent reports them as the `running` status's `sessionFeatures`. Routes change only additively within `/v1`.
- `instance` is random per front process (32 hex digits).
- `seq` is the last event seq the front has emitted; `apps` is each app's state as of it.

**The agent answers** `{ "type": "attach", "generation": <g>, "lastSeq": <n> }` — `g` the front's generation, `n` the last event seq it holds from this front (`0` for none, at most 2⁵³−1). No first message within **10 s** closes `4408`; an `attach` of another generation closes `4426`, judged before any other field; anything else first closes `4400`; a second `attach` closes `4400`.

The front then sends every kept event with a seq above `lastSeq`, oldest first, then live events, with nothing lost or repeated between the two. It keeps the last **4096** events; a gap is visible in the seqs. **One connection drives a front:** an attach supersedes the connection before it, closed `4409`. A connection with more than **4 MiB** queued and unsent is closed `4429`. A dropped connection stops nothing, and a message with no connection to take it is not queued.

## 13. Versions: N and N−1

A front speaks exactly one generation, the one of the release that built it, and is never recreated for a version mismatch. An **agent speaks the front protocol generation of its own release and the one before** (N and N−1), and sends each front only what its generation defines: a generation-1 front is sent no `agent` and no `slot`. Since a front lives at most 6 h, after any one agent update every live front is one the agent still speaks to; a front two generations behind is suspended at adoption — its runs end, its workspace stays, and resume builds a current one. A new generation keeps every earlier generation's vectors that an agent still speaks (`vectors/front/<generation>/`), and the agent runs each.

## 14. Messages

Every message is validated strictly: a missing member, one of the wrong type or out of range, and one this generation does not define all close `4400`. An app name is a DNS label of at most 63 characters; `cols` / `rows` integers from 1 to 10000; `graceMs` from 0 to 3600000.

### 14.1 Agent → front

| Message | Members |
|---|---|
| `attach` | `generation`, `lastSeq` (§ 12) |
| `desired` | The whole desired state, sent after `attach` and on every change: `sessionId`; `owner` (the account an access token's `sub` must name); `origin` (the session origin, `sessionUrl`, with no path); `issuer` (the control plane's issuer, an access token's `iss`); `keys` (the control plane's public ES256 JWKs, republished on rotation); `origins` (every admitted browser origin: the control plane's own, its `origins` list, Studio desktop's fixed webview origins, any `--allow-origin`); `reloadsPerMinute` (≥ 1, the workspace-write budget); `apps`, at most 8, each `{ name, entry, command, inspectPort, slot? }` — `entry` the app's manifest relative to the workspace, `command` the telo executable and any arguments before `run` (a non-empty array), `inspectPort` the loopback port its kernel's debug stream listens on, `slot` where its runs go when that is an app container (below); `agent`, `null` or the session agent `{ name, source, port, command, env, slot? }` — `name` a DNS label, `source` the module reference it runs, `port` (1–65535) the port it listens on in its slot, which the front tries (§ 15), `command` the telo executable of its runtime and any arguments before `run`, `env` its whole environment in the clear. |
| `run` | `app`, `runId`, `env` (an object of strings, names without `=` or NUL), `io` (`tty` or `streams`), `cols` and `rows` both or neither |
| `stop` | `app`, `runId`, `graceMs` |
| `reload` | `app`: its entry is touched, which its `--watch` reloads on |

A `desired` with an app missing from the last one ends that app's live run and drops it; a new app is reported `ready`; a changed app takes its new `entry`, `command` and `inspectPort` at its next run. A changed `slot` (added, removed or another address or token) replaces the app's slot at once: its live run is told to stop on the slot it ran on and, without waiting for that slot (its container may be gone), reported ended with `reason: "its slot was replaced"`; with no live run the app is reported `ready` again.

**`slot`** is `{ address, token }`: `address` the `host:port` the app container's supervisor listens on as the front reaches it (an IP address, IPv6 in brackets, or a DNS name, and a port from 1 to 65535), `token` its `TELO_SUPERVISOR_TOKEN` (visible ASCII). Without it the app's slot is in the front's own process. A member of `slot` this generation does not define closes `4400`.

### 14.2 Front → agent

| Message | Members |
|---|---|
| `hello` | § 12 |
| `event` | `seq` (from 1, one more per event for the front's life) and `event`, one of the shapes below |
| `refused` | `app`, `runId` when the refusal answers a run or stop, `code`, `message`. Codes: `unknown_app`, `run_active` (another run is live), `no_run` (a stop of a run that is neither live nor the one that ended last), `reload_failed`, `shutting_down`. Not an event: it is not kept or replayed. |

Events:

- `{ type: "app", app, state: "ready" }` — the app's slot is idle (after `desired` adds it).
- `{ type: "app", app, state: "running", runId }` — the run started.
- `{ type: "app", app, state: "ready", ended: { runId, code? | signal? | reason? } }` — the run ended: `code` its exit status, `signal` the signal that ended it, `reason` a run that never started.
- `{ type: "run", app, generation, phase: "started", trigger: "run" | "manual" | "watch", telo? }`, `{ …, phase: "completed", code, durationMs }`, `{ …, phase: "failed", reason }` — one generation of a run, projected from the kernel debug stream (§ 15).
- `{ type: "ports", app, ports: [{ port, protocol, transport, exposure, publicHosts? }] }` — the app's declared ports, re-announced on every load.
- `{ type: "openUrl", app, generation, url }` — a raw open request, unclassified: the URL text as the application passed it, at most 8 KiB, at most 16 distinct per generation, each once.
- `{ type: "agent", state: "running" }` — the session agent's process started.
- `{ type: "agent", state: "available" }` — its port accepted a connection, the first since its process started.
- `{ type: "agent", state: "unavailable", reason }` — 60 s passed since its process started with no connection accepted; it is still tried (§ 15).
- `{ type: "agent", state: "ended", code? | signal? | reason? }` — it ended, with exactly one of its exit status, the signal that ended it, or a fixed `reason`: `"its slot was replaced"` (a changed `slot`, a deliberate restart), `"the process ended"` (ended with neither status nor signal) or `"its process could not be started"` (its slot could not be started among the causes, which the front's log holds). A directory reads any other `reason` as the last and never serves a front's words.

### 14.3 Runs

The front runs `<command…> run --watch --no-input --inspect 127.0.0.1:<inspectPort> --no-open <entry>` in the slot's workspace (`cwd` `.`: the front's session directory, or the app container's `--workspace`), with the run's `env` (and `CLICOLOR_FORCE=1` under `tty`), through the app's slot. `run` and `stop` answer as § 4.3 and § 4.4 do, by `runId`, per app: a `run` of the live run reports nothing new; a `run` or `stop` of the run that ended last emits its `ended` event again, so an agent that missed an ending learns it by asking.

## 15. Processes and projection

Each app has one slot, and so does the session agent. A slot is in the front's own process, or, with `slot`, an app container's supervisor the front drives over Part A: one connection at `/v1/supervisor` under the slot's token, reconnected after 200 ms doubling to 5 s and resumed from the last output seq the front holds; a `run` not yet answered is sent again on each reconnect, a run believed live that the supervisor's `hello` no longer names is asked for its ending with `stop` (grace `0`), and a run the `hello` names live that the front did not know is reported started. A supervisor of another `instance` is a restarted container: its run is reported ended (`reason`), and its output seqs continue past the last one the front held, so an app's seqs keep growing. A token refused (`4401` / `4403`), another generation (`4426`), a takeover (`4409`) or a refused message (`4400`) ends the remote slot for good: each run it held, and each asked of it after, is reported ended with `reason`, until a `desired` gives the app another slot. The app container's supervisor owns its runs' processes, and the inspect port is reached through its port forward (§ 8), since the kernel binds the container's loopback. The front's own slots behave as follows. On Linux and macOS a run is its own session and process group on a fresh pty (openpty) or on pipes, exactly as § 6, its group ended by the front's keeper when the front ends however it ends; the front reaps every child as PID 1 or child subreaper. On Windows a run is a Job Object of its own, killed when the front ends however it ends (nested inside the front's own job when the front is itself contained), on a fresh pseudoconsole (ConPTY) or on pipes; Windows has no signal to ask a process tree to end, so a `stop` there ends the job at once and the run reports `code: 1`. A `tty` run sees a terminal (`isatty()`) on every OS, resized by the byte channel's `resize`; under `streams` stdout and stderr stay apart.

Once a run starts, the front reads its kernel debug stream: `GET /events` on `127.0.0.1:<inspectPort>`, retried every 500 ms until the run ends, resumed with `Last-Event-ID` so a reconnect never replays a frame already delivered. `Kernel.Starting` opens a generation (`trigger` `run` for the first after a `run`, `manual` for the first after a `reload`, `watch` otherwise), `Kernel.Stopped` completes it with its `exitCode`, `Kernel.RunFailed` fails it (opening it first if it never started) with its `code`, else its `message`; a run that ends with a generation open closes it from its ending. A frame over **1 MiB** is never buffered whole: it is kept as a stand-in carrying the event's name, timestamp and size. Each app keeps 4 MiB of frames for `GET …/apps/:app/debug`, each frame's SSE `id` its cursor in the front's own sequence.

**The session agent** is one process of the session the front runs through its own slot as `<command…> run --no-input --no-open <source>`, in the slot's workspace, on pipes (`streams`), with `env` as its environment: no `--watch`, no `--inspect`, no pty, no byte channel and no debug route. It is an optional member: nothing that befalls it touches an app or the front. The front is the only layer that restarts its process, and never gives up. An ending the front did not ask for, and a slot that cannot be started (told as `ended` with `reason`), start it again after a pause of 1 s, doubling to at most 300 s, each pause lengthened at random by up to 20 %, starting over from 1 s once a run was `available` for 60 s. **Its port is tried**: after each `running`, a TCP connection to `port` — on the slot container's host for a remote slot, on `127.0.0.1` for one of the front's own — every 500 ms, every 5 s once 60 s passed; the first that is accepted is `available` and ends the trying, and 60 s without one is `unavailable` once, the trying going on. Only an ending moves it from `available`. A changed member stops it with a 10 s grace and starts it again at once when it ended, its pause begun again; a changed `slot` replaces its slot without waiting, as an app's (§ 14.1). `null` stops it with a 10 s grace and starts nothing. Its output goes to the front's log, one line per entry, `supervisor info: session agent <name> (stdout|stderr): <line>`, a line cut at 2048 bytes (marked `…`) and its control characters replaced.

## 16. Stopping

On SIGTERM or SIGINT, and when the lifetime is reached, the front refuses new runs, stops every live run and the session agent with a 10 s grace (the agent is not restarted), waits for them to end (at most 2 s more), closes the control connection `1001` and exits (§ 11).

## 17. The session origin

The front serves the runner protocol's session-origin routes over the workspace directory; the runner protocol is normative for each route's shape and its workspace vectors (`packages/runner-protocol/vectors/workspace.json`), which the crate's tests run against the front. Beyond them:

- **Admission.** A request whose `Origin` is present and not in `origins` is `403 origin_not_allowed`, whatever it carries; a request with no `Origin` is judged on its credential alone. An upgrade of the byte channel with no `Origin` or one not admitted is accepted and closed `4403`. CORS answers an admitted origin with `Access-Control-Allow-Origin` (never `Allow-Credentials`), exposes `DPoP-Nonce, WWW-Authenticate, ETag, Retry-After`, and allows `Authorization, DPoP, Content-Type, If-Match, Idempotency-Key`.
- **Access tokens.** Every route but the byte channel takes `Authorization: DPoP <token>` and one `DPoP` proof. The token is an ES256 `at+jwt` signed by one of `keys` (by `kid` when it names one), `iss` the `issuer`, `aud` (a string or a list) holding `origin`, `exp` no more than 300 s ahead (60 s skew), `cnf.jkt` present; its `sub` must be `owner`, else the session answers `404 not_found`. The proof is an ES256 `dpop+jwt` with a public P-256 `jwk` whose RFC 7638 thumbprint is `cnf.jkt`, `htm` the method, `htu` `origin` plus the path (query and fragment ignored), `iat` within 120 s, `ath` the token's hash, a `jti`, and `nonce` the current or previous server nonce. Nonces rotate every 60 s, and at once when the current one took 4096 proofs; every answer carries `DPoP-Nonce`. Refusals are `401` with `WWW-Authenticate: DPoP algs="ES256"`: `session_auth_required` (no token), `invalid_token` (`error="invalid_token"`), `invalid_dpop_proof` (`error="invalid_dpop_proof"`) and `use_dpop_nonce` (`error="use_dpop_nonce"`, retry with `DPoP-Nonce`). A proof is accepted once per front: each nonce remembers, while it is accepted, the proofs it took by their key's thumbprint and `jti`, and a proof it took before is `invalid_dpop_proof` ("the DPoP proof was used before"); outside that window a proof is refused by its nonce. Nothing is written to disk per request.
- **Before the first `desired`** every route answers `409 not_running`.
- **Workspace writes** spend the reload budget: more than `reloadsPerMinute` in a minute is `429 reload_rate_limited`; a refused change set costs nothing. A request body that is not its schema's shape is `400 validation_failed`, naming each failing member in `errors` by JSON pointer (`/body/...`, `/query/<name>`), before any meaning is judged. Every refusal is an RFC 9457 `application/problem+json` (`type`, `title`, `status`, `code`, `detail`, `errors`), and the byte channel's in-band refusal frame carries `code`. A request body past 64 MiB (67 108 864 bytes) is `413 payload_too_large`; a write the file system has no room for is `507 storage_full` (`std::io::ErrorKind::StorageFull` on every OS, mapped behind the platform seam), any other failure of the workspace `500 workspace_failed`, and a failed `io-tickets` mint `500 ticket_failed`. Files are walked without following a symlink at any component and replaced atomically.

## 18. Front vectors

`vectors/front/<generation>/` pins each generation an agent may speak; the crate runs its own generation's against the front, and an agent runs both it and the one before. `messages.json` is `{ generation, agent: { valid, invalid } }` — the agent's messages, run against the front's codec (`"$keys"` stands for a test issuer's keys). `exchanges.json` is `{ exchanges }`, each `{ name, steps }` played against a freshly started front with a fresh workspace; its steps are `connect` (with `token` `valid`, `wrong` or `none`), `send`, `sendText`, `expect` (with `ignore`), `expectClose` and `close`, each acting on the connection its `on` names (`main` when absent).

# telo-router

The session router behind an edge's one wildcard route (`*.<base domain>`). It sends each HTTP request to the upstream its table names for the request's host, and answers every other host `404 host_unrouted`. One client — the agent — pushes the table over a control stream; the router keeps the table applied last in memory and goes on serving it while no client is connected. It knows hosts and upstreams, nothing of what they serve.

It terminates no TLS, resolves no name and persists nothing. One executable, `telo-router`, for Linux, macOS and Windows; Rust only, no Node twin.

## Running it

```
telo-router --listen <socket path | ip:port | :port> --control <socket path | ip:port | :port | stdio>
            [--handover <socket path>] [--take-over <socket path>] [--grace <seconds>]
```

- `--listen` — where requests arrive: a Unix socket's path (docker and systemd: `<state>/router/edge.sock`), or a TCP `ip:port` (the host driver, on loopback; the only form on Windows), or `:port` (a pod). A host-less `:port` binds every address family the machine has, as Node's `listen(port)` does: IPv6 unspecified, dual-stack where the kernel allows, IPv4 only where it refuses IPv6 sockets, so a pod of an IPv6-only cluster accepts as well as a dual-stack one. The router puts nothing in front of a TCP address: whoever starts it chooses one only the edge reaches.
- `--control` — where the control stream is served: a Unix socket's path (docker and systemd: `<state>/router/<sha256>/control.sock`, `<sha256>` the digest of this executable), a TCP `ip:port` or `:port` (a pod; see [Control over TCP](#control-over-tcp)), or `stdio`: the process's stdin and stdout, for the parent that started it (the host driver; the only form on Windows).
- `--handover` — Unix only: where a successor asks for the listener (`<state>/router/<sha256>/handover.sock`). Without it the router cannot be replaced while it runs.
- `--take-over` — Unix only: the handover socket of the running router whose listener this one takes, binding `--listen` itself where nothing answers there (see [Replacing a router](#replacing-a-router)).
- `--grace` — how long connections may last once the router stops accepting; default 30.

Every socket it binds is mode 0600, so only its own user connects: the edge runs as the same user (65530). A socket left at a path by a router that ended is replaced; one a running program listens on, or anything at the path that is not a socket, is refused. Its own control and handover sockets are removed as it ends; the listener's never is, since a successor may hold it.

It logs to stderr, one line each. SIGTERM or Ctrl-C stops it: it accepts nothing more, connections have the grace to end, the rest are cut off, and it exits 0. A failure to start exits 1, a usage error 2.

**It listens only once it holds a table.** A router started without `--take-over` binds `--listen` when its first `table` is applied, on every driver, so a connection to it is never answered `404` for want of a table: where nothing listens, nothing is sent, and a TCP probe of `--listen` is a readiness probe. A router told to stop before that ends having listened nowhere. One taking over a listener holds its predecessor's table and serves at once, and the table applied last stays in force whatever becomes of the client, as ever.

It runs one worker thread per available core, each with a runtime of its own, all accepting from the one listening socket.

## Routing

- **The host** is the request target's authority where it has one (HTTP/2, or an HTTP/1.1 absolute-form target), else `Host`, without its port. It is matched exactly against the table's hosts, ASCII case-insensitive: no wildcard, no suffix, no trailing-dot folding.
- **A host with no route** is answered `404` with an RFC 9457 problem (`application/problem+json`):

  ```json
  {"type":"about:blank","title":"Not Found","status":404,"code":"host_unrouted","detail":"Nothing is routed at this host."}
  ```

- **An upstream that does not answer** (refused, timed out, cut off before its answer's head) is `502` with code `upstream_unreachable`; the reason is logged, never sent. A target that is not a path (`OPTIONS *`) is `400` with code `target_invalid`.
- **A request is sent on as it stands** — method, target, headers and body, streamed both ways with backpressure — less what holds for one connection only (RFC 9110 §7.6.1: `Connection` and every field it names, `Keep-Alive`, `Proxy-Connection`, `TE`, `Transfer-Encoding`, `Upgrade`). `Host` is kept, and set from the target's authority where HTTP/2 left it out. Nothing is added: the edge in front already wrote the forwarded-address fields. A body's size is the upstream's to judge.
- **A connection to an upstream is never kept** (`Connection: close`): an address may lead to another workload a moment later.
- **Switching protocols.** A request asking for one (`Connection: upgrade` and `Upgrade`, a WebSocket among them) asks the upstream the same; on its `101` the client is switched too, and the two connections carry each other's bytes until either ends. Nothing times a switched connection but a client that takes nothing for 60 seconds.
- **Streamed bodies** (a debug stream's `text/event-stream`) are handed on piece by piece as they arrive, never gathered.
- **Bounds** (`src/bounds.rs`): 4096 connections across the workers; 10 seconds to connect to an upstream; an upstream that sends and takes nothing for an hour — its answer's head or a streamed body — is cut off. The connection bound needs twice as many file descriptors.

## Upstreams

An upstream is an IP literal and a port, `a.b.c.d:port` or `[v6]:port`, the port not 0: never a name, so the router never resolves one.

## The control protocol

JSON messages, one a line (`\n`), over the control stream. The agent is the only client.

1. On every connection (on TCP, once the token is accepted) the router first says `{"type":"hello","generation":1}`. `generation` is this protocol's.
2. The agent's first message on every connection is the whole table:
   `{"type":"table","revision":7,"routes":[{"host":"s-1a2b.example.com","upstream":"10.0.3.4:7700"}]}`
3. After that, changes: `{"type":"change","revision":8,"set":[{"host":"p-3000-1a2b.example.com","upstream":"10.0.3.4:3000"}],"remove":["s-9f8e.example.com"]}`. A host set is added or moved; removing a host that has no route is no error.
4. The router answers each message, in order: `{"type":"applied","revision":8}`, or `{"type":"refused","revision":8,"code":"invalid","message":"…","pointer":"/set/0/upstream"}`. A refused message changes nothing.

`revision` is a non-negative integer the agent chooses; the router echoes it and keeps the last one applied. A `refused` names `revision` `null` where none could be read. `pointer` is an RFC 6901 pointer into the message (`""` for the whole of it), `message` text for a person. Codes:

- `invalid` — not JSON, not an object, no `revision`, an unknown `type` or member, a host that is not a DNS name (at most 253 bytes; labels of 1–63 letters, digits and hyphens, neither beginning nor ending with a hyphen; no port, no trailing dot), an upstream that is not an IP address and port, a host routed twice, removed twice, or both set and removed, or a line longer than the bound (skipped up to its newline).
- `table_required` — a `change` before this connection's `table`.

Hosts are stored in lower case. A `change` costs what it changes: the table is changed in place, never copied. One connection at a time: a new one closes the one before. When the client goes away the table applied last stays in force, until a new connection's `table` replaces it.

**The bound** is `CONTROL_MESSAGE_BYTES`, 16 MiB a line. A route takes at most `ROUTE_BYTES` (340) encoded, a removed host `REMOVED_HOST_BYTES` (256), the rest of a message `ENVELOPE_BYTES` (128). An agent whose `sessions.max` is S, each session routing its front and at most P ports, beside H share hosts (at most 64 a share), pushes tables of at most R = S × (1 + P) + H routes, and needs R × 340 + 128 ≤ 16 MiB, so R ≤ 49 344. A `change` that would be longer is sent as a `table`, which may come at any time and replaces the whole.

`vectors/control.json` pins the protocol: conversations of lines sent and answers expected, with the table after each step. The router's reader runs it (`tests/control.rs`), and so does the agent's encoder.

### Control over TCP

`--control <ip:port | :port>` serves the same protocol on a TCP address, for a router the agent cannot reach by a Unix socket or a pipe (a pod). The address is not protected by the network, so the router needs `TELO_ROUTER_CONTROL_TOKEN` in its environment (1 to 256 bytes, no line break; never a flag, which a process list shows) and refuses to start without it (exit 2).

The client sends the token as the first line of the connection, before the protocol begins, as the agent's local channel does. The router compares it in constant time; one that is wrong, missing, longer than 256 bytes, not sent within 10 seconds or sent while 32 other connections still wait to send theirs is closed with nothing said and nothing more read. Only a connection that sent the token replaces the one before. The token line is a preamble of this transport, not a message: the protocol, its `generation` and `vectors/control.json` are unchanged.

## Replacing a router

A router is replaced only when its own build changes, make before break, on Unix. The edge's route names the one listener (`edge.sock`), which never changes.

1. The agent starts the successor with the predecessor's handover socket as `--take-over`, its own `--control` and `--handover` under its own digest, and the same `--listen`.
2. The successor connects to the handover socket. The predecessor sends the listening socket itself (SCM_RIGHTS, beside one byte), then its table as one line: `{"revision":7,"routes":[…]}` (`revision` `null` before any table). The successor checks the socket is the one `--listen` names, and serves it with that table: both now accept from the socket's one queue, so no connection is refused.
3. Once it serves, the successor says `accepting` on the handover connection. Only then does the predecessor close its control stream, accept nothing more, let its connections — switched ones included — end within its grace, cut off the rest, and exit 0.
4. The agent then connects to the successor's control stream and pushes its table, as on every connection.

A successor that ends before saying `accepting` leaves the predecessor serving: it logs why and serves the next one that asks. Where nothing answers at the `--take-over` socket (it is not there, or nobody listens on it) there is no predecessor to take from — a successor its supervisor restarted after the one before ended — and the router binds `--listen` itself, as a first router does: a socket left there by a router that ended is replaced, and one another program listens on is refused (exit 1). A successor that cannot take the listener from a predecessor that answers (another listener, a table it refuses) exits 1 and says why. One handover at a time.

Fault points, where a test ends a router as a kill would (`Faults`): `handover.received` (the successor holds the listener and the table, and serves nothing yet), `handover.serving` (it serves, and has not said `accepting`), `handover.sent` (the predecessor sent both, and has heard nothing), `handover.acknowledged` (it heard `accepting`, and still accepts).

On Windows the router listens on loopback, is controlled over stdio and is never replaced while it runs.

## Building it

Its version is fixed at `0.0.0` and no release writes it: the executable's bytes are a function of this directory's sources, the lockfile, the `release-program` profile and the toolchain, never of the release that carries it. A change here is released with the control plane's group (it is part of `apps/agent`'s payload), which carries the executable.

`scripts/build.sh <target triple> <output file>` builds it reproducibly: `--locked`, the `release-program` profile, and every path the build knows (the checkout and the Cargo home) remapped, so the same tree gives the same bytes wherever it is checked out. It embeds no version and no timestamp. It needs no C compiler: its static musl build has no C at all.

```
apps/router/scripts/build.sh x86_64-unknown-linux-musl out/telo-router
```

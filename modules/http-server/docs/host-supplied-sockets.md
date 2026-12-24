# Serving a held socket

A port's socket may be held by someone other than the server — the server then
serves that socket's connections instead of binding. Two parties hold one:

- **The kernel**, for a port supplied `0`. `0` asks for any free port: in the
  port's `default:`, its environment variable (`PORT=0`), its argument, or a
  parent's `App.Instance` `ports:` value. The kernel binds a socket on
  `127.0.0.1` with a number the OS assigns and holds it for as long as the
  application runs; `ports.<name>` is that number, never `0`. This holds for a
  port a listen endpoint reads, as `Http.Server`'s `listen` does. A `0` no
  listen endpoint reads — a program binding the number itself — is only given a
  free number, with no socket held.
- **The host.** A process that embeds the Telo kernel may own a port's socket
  itself — to put its own admission in front of every connection, to keep the
  port confined to loopback, or to hold a port it picked before the application
  started.

Nothing in the manifest changes: the server's `listen.port` is the number, and
the server serves the held socket.

```yaml
kind: Telo.Application
metadata: { name: AcmeApi, version: 1.0.0 }
imports: { Http: <http-server import> }
ports: { http: { env: PORT, protocol: http, default: 0 } }
targets:
  - !ref web
---
kind: Http.Server
metadata: { name: web }
listen:
  port: !cel "ports.http"
mounts:
  - path: /
    mount: !ref api
```

Two copies of this application started side by side each get a free port, and
neither fails with `EADDRINUSE`. A test that starts its own server declares its
port this way and reads `ports.http` to reach it.

## What the server does

When it runs, an `Http.Server` asks the kernel whether a socket is held for
`listen.port` (the controller protocol's `Listener.Claim`, in Node
`ctx.claimListener`):

- **One is held.** The server binds nothing and `listen.address` is not used —
  a socket the kernel assigned is on `127.0.0.1` whatever the server writes, so
  an assigned port is never reachable from another machine. Every connection
  admitted for the port is handed over and served as an accepted one —
  keep-alive, request and header timeouts, the request body limit, a WebSocket
  or other `Upgrade` and TLS (when `listen.tls` is set) behave as on a bound
  socket. A connection a host admits begins with the bytes it already read
  while admitting it, so the first request is read exactly as the client sent
  it. A connection admitted before the server started is held and served once
  it has.
- **None is held.** The server binds `listen.address:listen.port` as always.

`http.server.started` and `<server>.Listening` carry the held socket's address
as `server.address` / `address` — and `status.localUrl` is on it — and the
started record adds `server.socket.supplied_by`: `kernel` or `host`.

Stopping the server gives the socket back (`Listener.Release`) before its
connections drain: what is admitted from then on is held until a server claims
the port again. A second server configured with a port another server has
claimed fails to start with `ERR_LISTENER_CLAIMED`, as a second bind of one
port fails with `EADDRINUSE`.

## Child applications

A child application started with `App.Instance` and handed a held number serves
that socket: a parent whose own `ports.http` was supplied `0` and which forwards
it (`ports: { http: !cel "ports.http" }`) has the child's server serve the
parent's socket. A child given `ports: { http: 0 }` is assigned a port of its
own by its kernel, so two such children never collide. A child whose port no
listen endpoint reads, handed the parent's own held number, is refused with
`ERR_PORT_LISTENER_UNDECLARED`: supply `0` to the child itself and read the
number from `status.ports`.

## What happens to an unclaimed connection

A connection still unclaimed when startup ends — no server is configured with
the port, or the application failed to start — is refused, and the kernel
warns once per port (`telo.listener.unclaimed`, naming the port's key in
`ports:` and `server.socket.supplied_by`):

- on a socket the kernel assigned, the connection is closed with no answer,
  since the kernel names no protocol;
- on a host's socket, it gets `503` with a body the host supplies.

A held port is announced on `Kernel.PortsResolved` with `address` and
`suppliedBy` (`kernel` or `host`). When the OS refuses to assign a port, the
load fails with `ERR_PORT_ASSIGNMENT_FAILED`, naming the port's key, its
environment variable and the reason.

The kernel's embedding API for a host's sockets is `HostListeners`
(`@telorun/kernel`); see `kernel/specs/controller-protocol.md` §9.4 for the
protocol.

## Requires

The module carries a `restrictions:` entry requiring the telo release whose
kernel answers `Listener.Claim`: an older kernel has no `ctx.claimListener`, and
the server would fail to start. Static checking cannot see that need, so it is
stated beside the measured floor rather than as it.

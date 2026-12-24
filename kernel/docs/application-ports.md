---
description: "How Telo.Application declares the inbound ports it listens on: name-keyed, env-bound entries with an application protocol, transport and exposure that resolve into the ports.<name> CEL scope, with bind checks and OS-assigned free ports."
---

# Application ports

`Telo.Application` accepts a `ports:` block declaring the inbound ports the app listens on. It mirrors [`variables:`](./application-env-variables.md) — a name-keyed map, env-bound, resolved at `kernel.load()` — but is specialised for ports: each value is implicitly an integer (no `type:` needed) and surfaces in its own `ports.<name>` CEL scope. `ports:` is **Application-only**; `Telo.Library` does not declare ports.

```yaml
kind: Telo.Application
metadata:
  name: AcmeApi
  version: 1.0.0
imports:
  Http: oci://ghcr.io/telorun/http-server@<version>
ports:
  http:
    env: PORT
    arg: port
    protocol: http
    default: 8080
targets: [!ref server]
---
kind: Http.Server
metadata: { name: server }
listen:
  port: !cel "ports.http"
mounts:
  - path: /v1
    mount: !ref api
---
kind: Http.Api
metadata: { name: api }
routes:
  - request: { path: /greet, method: GET }
    handler: !ref greet
    returns:
      - status: 200
        content:
          application/json:
            body: { message: !cel "result.message" }
---
kind: Telo.Value
metadata: { name: greet }
value: { message: Hello! }
```

Because the binding resource reads `!cel "ports.http"`, the declaration is the single source of truth — and because the `env:` knob is named directly on the entry, a runner or the editor knows which ports the app exposes (and which env var configures each) **before** starting the process.

| Field       | Required | Description                                                                                                                                         |
| ----------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `env`       | yes      | Name of the host environment variable supplying the port number.                                                                                    |
| `protocol`  | yes      | What the port speaks: an IANA service name (`http`, `https`, `grpc`, `mqtt`, `dns`) or a domain-prefixed name (`acme.example/sync`), which may end in `+` and the IANA name of the protocol it runs over (`acme.example/sync+http`). An open token — `tcp` / `udp` are transports, never values of it or of what follows `+`. |
| `transport` | no       | `tcp` (default) or `udp`. Selects the value's nominal type (see below).                                                                             |
| `exposure`  | no       | `network` (default) or `local`. A `local` port is reachable only from the same machine: runners never expose it, `telo run --share` never tunnels it, and a public address need naming it is refused. |
| `arg`       | no       | A command-line flag beside the env var.                                                                                                             |
| `default`   | no       | Fallback port used when the env var is unset. Missing env var with no default fails `kernel.load()`.                                                |

A runner decides from `protocol` and `exposure` what it makes reachable: it exposes `http`, `https` and `grpc` and nothing it does not know. It compares the whole protocol, so a suffix never makes a port reachable: a port declared `acme.example/sync+http` is not exposed, and a public address need naming it is not routed. An entry in the older spelling (`protocol: tcp` / `udp`, or no `protocol`) still loads, rewritten with a `DEPRECATED_PORT_TRANSPORT_PROTOCOL` warning; `telo migrate` writes it back.

Resolution mirrors `variables` exactly: read the env var, coerce as an integer, validate against the 0–65535 range (`0` asks the kernel for a free port on `127.0.0.1`; `ports.<name>` then reads that number), and fall back to `default` when unset. Failures aggregate into the same `ERR_MANIFEST_VALIDATION_FAILED` error.

A declared port that no CEL expression references is flagged with an `UNUSED_DECLARATION` warning — an unbound port is dead weight and would make a runner advertise a port the app never listens on. See [Application Environment Variables](./application-env-variables.md#unused-declarations).

## Typed values and static wiring checks

The analyzer brands each resolved port value by its `transport`: `tcp → TcpPort`, `udp → UdpPort`, and carries the `protocol` as a type argument. These are **nominal** types — structurally identical (both integers) but intentionally distinct — that exist only for static analysis; at runtime the value is a plain integer, so there is no runtime cost. The resolved `ports.<name>` is always 1–65535.

A serving kind types its listen endpoint `Telo.ListenAddress` — `{ address, port, tls? }` — with the application `protocol` it serves in the clear and the `tlsProtocol` it serves when `tls` is set. Wiring a port of another transport, or another protocol, into it is a static error (`CEL_TYPE_ARGUMENT_MISMATCH`), as is a port declared `http` on an endpoint with `tls`, or `https` on one without. A port whose protocol names what it runs over fits an endpoint serving that protocol: `acme.example/sync+http` fits one serving `http` and `acme.example/sync+https` one with `tls`, while `acme.example/sync` fits neither. The reverse does not hold — an endpoint typed `acme.example/sync+http` takes only a port naming it whole:

```yaml
kind: Http.Server
metadata: { name: server }
listen:
  port: !cel "ports.web"   # declared protocol: https
  tls:
    cert: { file: !module-path ./tls/server.pem }
    key: { file: !module-path ./tls/server.key }
```

A plain integer flows freely into a branded field (gradual typing); only a _conflicting_ brand is rejected.

## Bind checks

The bind address stays on the serving resource; the analyzer holds it to the port's `exposure`:

- `PORT_LOOPBACK_BIND` — a `network` port fed to an endpoint whose written address is loopback (`localhost`, `127.0.0.0/8`, `::1`): a runner could not reach it.
- `PORT_LOCAL_BIND_EXPOSED` — a `local` port fed to an endpoint whose written address is not loopback, including an address left to the `0.0.0.0` default.

A local-only app writes `exposure: local` on the port and `address: 127.0.0.1` on the server. Only written values are judged: an address supplied through the environment is the operator's choice. The kernel refuses the same facts at load as `ERR_PORT_LOOPBACK_BIND` / `ERR_PORT_LOCAL_BIND_EXPOSED`.

## Any free port: `0`

`0` is accepted wherever a port value is supplied — the env var, an `arg:`, `default:`, and the `ports:` value of a resource running a child application (`x-telo-application-source`) — and means "the OS picks". Which of two things the kernel does depends on who reads the port. A port a listen endpoint (a field typed `Telo.ListenAddress`) reads is bound by the kernel on `127.0.0.1` and held: a server configured with that number serves the held socket instead of binding (`suppliedBy: kernel` on its `Kernel.PortsResolved` entry, with `address: 127.0.0.1`). It is always loopback, so a port reachable from elsewhere is agreed as a concrete number; a server on an assigned port writes no `address`. A port no listen endpoint reads — a program binding the number itself, such as one a `Process.Instance` starts — is given a free number from the OS for its transport (`tcp` or `udp`) with the socket closed before any resource is created: nothing held, no `suppliedBy`; whoever reads `ports.<name>` binds it. Either way CEL never sees `0`: `ports.<name>` carries the number, and `status.ports` of an embedded application reports it. An assignment the OS refuses is `ERR_PORT_ASSIGNMENT_FAILED`. Under `telo run --watch` a held port keeps its number across edits, so the URL stays the same; a free number is kept by an edit the running application takes, and drawn again when the application is restarted.

A held socket is served only by a kind whose endpoint is typed `Telo.ListenAddress`. The kernel refuses a socket nothing can claim at load as `ERR_PORT_LISTENER_UNDECLARED`, naming the entry and its env var: a socket the host holds, or one a parent application holds, for a `ports:` entry no such endpoint reaches — directly, through a field a templated kind forwards to one, through a library input fed `ports.*` (an `imports:` entry or an import declared in a `with:` scope), or forwarded to a child application's `ports:`. A parent that forwards its own `0` port to such a child is refused this way; supply `0` to the child itself and read `status.ports`. `telo check` warns `PORT_LISTENER_UNDECLARED` only where a held socket is certain: at the port a `Telo.DesktopHost` need names when no endpoint reads it. A concrete number boots as before.

### Reading a child's ports

A parent with a resource running a child application (`x-telo-application-source`) supplies `ports: { http: 0 }` and reads the number the child got as `resources.<instance>.status.ports.<name>` — typed from the child's declared ports, so a misspelt name is `CEL_UNKNOWN_FIELD`. It is observed state: read it in a step's `inputs:`, never a compile-evaluated field.

### A busy default at the terminal

When a port's value came from its `default:` and a person is at the terminal (no `--no-input`), `telo run` test-binds it once; a port in use is asked for with the reason "in use", and Enter answers `0`. The offer to save answers writes `PORT=0` to the env file. Without a terminal nothing changes and the server's own bind is the refusal.

## Public addresses on a port

A port is where the application listens; the address it is *reached* at is a
need naming that port — `Telo.PublicUrl` (`parameters: { port: http }`) or
`Telo.PublicHostPattern` — which an `Http.Server` mount names in `hostnames`. A
need must name a `tcp` key of `ports:` that is not `exposure: local` (`NEED_PARAMETERS_INVALID` otherwise).
Each port entry of `Kernel.PortsResolved` carries `publicUrls: [{ need, host }]`
when a `Telo.PublicUrl` names it, so a host deriving addresses from
`TELO_HOST_PUBLIC_URL_TEMPLATE` routes those hosts to the port. See
[Providing needs](../../docs/guides/providing-needs.md#public-addresses).
A port whose socket is held carries `address` and `suppliedBy`: `host` when the
process embedding the kernel holds it, `kernel` when the kernel assigned it for
a port supplied `0`. Each entry also carries `protocol`, `transport` and
`exposure`.

---
status: draft
priority: high
depends-on: []
packages: [analyzer, kernel, sdk, cli, modules/app, modules/http-server, modules/*/tests, examples, packages/runner-core, apps/k8s-runner, apps/authoring-agent, docs]
refinement: not-started
---

# Ports: application protocol, a static loopback-bind check, and OS-assigned ports

## Problem

Three defects in how an Application's inbound ports are declared and bound:

1. **Silent loopback unreachability.** A serving resource bound to `127.0.0.1`
   is valid for a local `telo run` but unreachable once a runner exposes the
   port. It surfaces only as a downstream `502`, far from the cause; `telo check`
   and boot report nothing.
2. **`tcp` conflated with HTTP.** A `ports:` entry says only its transport
   (`protocol: tcp` | `udp`). The k8s-runner HTTP-fronts every `tcp` port, so a
   raw-tcp service (mqtt) gets a bogus Ingress and an `https://` URL that cannot
   work.
3. **No way to ask for a free port.** Every port is a fixed number. `telo run
   examples/job-queue` fails with `listen EADDRINUSE 0.0.0.0:8082` when an
   unrelated process holds 8082, and seven examples share `8080`. About 119 test
   manifests hardcode a child's port twice (`App.Instance` `ports: { http: 8881 }`
   and `http://127.0.0.1:8881/…` in each request), so parallel runs collide with
   each other and with whatever the machine runs. A parent cannot learn which
   port a child actually got: `App.Instance` reports only `exitCode`.

## Constraints

None.

## Surface

**Added**

- `ports.<name>.transport` — `tcp` | `udp`, default `tcp`: the transport, which `protocol` held until now.
- `Telo.ListenAddress` — value type `{ address, port }` for the local endpoint a server accepts connections on, with type arguments `protocol` and `transport`.
- `protocol` type argument on `Telo.TcpPort` / `Telo.UdpPort` — carried by `ports.*` values.
- `PORT_LOOPBACK_BIND` — analyzer error: a `Telo.ListenAddress` whose port is fed from `ports.*` with a loopback address written.
- `ERR_PORT_LOOPBACK_BIND` — kernel load-time twin of `PORT_LOOPBACK_BIND`.
- `DEPRECATED_PORT_TRANSPORT_PROTOCOL` — migration warning on a `ports:` entry in the legacy spelling.
- `transport` wire field — on each `/v1` session port mapping and each `Kernel.PortsResolved` entry.
- Port value `0` — at a supply position (`ports.<name>.default`, the env / `arg:` text of a `ports:` entry, an `App.Instance` `ports:` value): the OS assigns a free port on `127.0.0.1`.
- `App.Instance` `status.ports` — the child's resolved ports, keyed by the child's own port names.
- `status` key of `x-telo-application-source` — `status: { ports: <pointer> }`, naming the status field that carries the child's resolved ports.
- `ERR_PORT_ASSIGNMENT_FAILED` — kernel load: the OS refused to assign a port for a `ports:` entry supplied `0`.
- Datagram form of `Listener.Claim` (controller protocol §9.4) — a held `udp` socket is handed to its server as datagrams.
- `telo.listener.unclaimed` — log event for a connection no server claimed on a held socket, with a `suppliedBy` attribute.

**Changed**

- `ports.<name>.protocol` — now the application protocol, required; `tcp` / `udp` are no longer values of it.
- `protocol` wire field on the `/v1` port mapping and `Kernel.PortsResolved` — now the application protocol; the transport moves to `transport`.
- `Http.Server` `listen` — typed `Telo.ListenAddress` serving `protocol` `http` or `https`; its `address` / `port` keys are unchanged.
- k8s-runner exposure — an Ingress and URL only for `protocol` `http`, `https` or `grpc` (gRPC through the gRPC backend); every other value gets none.
- Port bounds at supply positions — 0–65535 (was 1–65535). The resolved `ports.<name>` and the port brands keep 1–65535.
- `suppliedBy` on a `Kernel.PortsResolved` entry — gains the value `kernel`.
- `server.socket.supplied_by` on `http.server.started` — gains the value `kernel`.
- `telo run` at a terminal — a port whose `default:` is in use is asked for, and Enter answers `0`.
- `pnpm run check:examples` — refuses a literal port in an example test's `App.Instance` `ports:` or request URL.

**Removed**

- `telo.host_listener.unclaimed` — replaced by `telo.listener.unclaimed`.

## Solution

### `ports:` entries: `protocol` and `transport`

`protocol` names what the port speaks; `transport` the layer below it. The
entry keeps its name and its `env` / `arg` / `default` bindings; `ports.X`
stays an integer, so no CEL read changes.

```yaml
ports:
  api:
    env: PORT
    arg: port
    protocol: http
    default: 8080
  dns:
    env: DNS_PORT
    protocol: dns
    transport: udp
    default: 53
```

- **`protocol` value.** An open token: an IANA service name
  (`^[a-z][a-z0-9-]*$`) or a domain-prefixed name. Telo keeps no closed list, so
  a module outside Telo can serve a protocol without a Telo release. A custom
  binary protocol names itself (`acme-sync`); there is no opaque sentinel.
  `tcp` / `udp` are transports, never values of `protocol` — which is what
  makes every legacy entry recognisable (see Migration).
- **`protocol` is required.** An entry without it is the legacy spelling.
- **`transport`** — `tcp` | `udp`, default `tcp`. It picks the brand of
  `ports.X` (`Telo.TcpPort` / `Telo.UdpPort`), as `protocol` did until now.
- **Type.** `ports.X` carries the type argument `protocol`. A serving kind
  declares what it serves through its listen endpoint (below). A mismatch is the
  existing `CEL_TYPE_ARGUMENT_MISMATCH`.
- **Routing belongs to the runner.** Which `protocol` values a runner exposes
  is the runner's own table, never the analyzer's. A runner does not expose a
  token it does not know.

Prior art: Consul, Kubernetes Gateway API listeners and Istio Gateway servers
name the application protocol `protocol`. Kubernetes Service ports and Compose
spell it `appProtocol` / `app_protocol` only because their `protocol` already
held the transport; Telo frees the key by moving the transport to `transport`.

### `Telo.ListenAddress` and the static loopback check

The bind address stays where the bind happens — on the serving resource. A copy
in the port declaration would be one no resource is required to read, so a
literal loopback on the server would still pass.

A serving kind types its listen endpoint as one value, `Telo.ListenAddress`:

```yaml
# serving kind's schema
listen:
  x-telo-type: { name: Telo.ListenAddress, protocol: [http, https] }
```

```yaml
# application
kind: Http.Server
listen:
  port: !cel "ports.api"     # address omitted → 0.0.0.0
```

- **Shape.** `{ address, port }`. `address` is the interface to bind, default
  `0.0.0.0`; `port` is a `Telo.TcpPort` / `Telo.UdpPort`.
- **Type arguments.** `transport` (`tcp` | `udp`, default `tcp`) picks the brand
  of `port`; `protocol` (a token or a list, compared by membership; omitted, any
  protocol) is the argument `port` must carry. A `ports.*` entry wired into an
  endpoint serving something else is `CEL_TYPE_ARGUMENT_MISMATCH`.
- **A local bind, never a connect target.** The type exists so that a loopback
  dial — a client reaching a sidecar on `localhost` — is never judged; its
  description says so, and no client kind carries it.
- Prior art: Go's `ListenAndServe(addr)`, Prometheus's `--web.listen-address`,
  Envoy's listener `address`, systemd's `ListenStream=` / `ListenDatagram=`,
  nginx's `listen` all model the endpoint as one value. Telo departs only in
  using an object instead of a `host:port` string, so `port` can come from
  `ports.X` while `address` stays separate and visually editable. A kind that
  splits host and port into unrelated fields gets no check — the split is what
  lets the two drift apart.
- **`PORT_LOOPBACK_BIND`** (error, at the endpoint's `address`) fires on a
  `Telo.ListenAddress` whose `port` is a plain chain to `ports.<name>` —
  directly, or through a library input an importer feeds from `ports.*` (such
  inputs are tracked the way host-path inputs are) — and whose address is
  loopback by any of:
  - a loopback literal;
  - the address left unset while the type's default is loopback;
  - a plain chain to a variable whose `default:` is loopback.
- **Loopback values:** `localhost`, `127.0.0.0/8`, `::1`, IPv4-mapped loopback.
- **Never judged:** a value supplied through env. An operator choosing loopback
  on their own machine is legitimate; the written default must stay reachable.
- **Both halves.** The kernel refuses the same written facts at load with
  `ERR_PORT_LOOPBACK_BIND`, pinned in both halves of
  `tests/check-run-agreement.yaml`.

### OS-assigned ports: the value `0`

`0` means "the OS picks", the convention of every socket API (Node
`listen(0)`, Go `":0"`, Spring `server.port=0`, Docker `-p 0:80`). It is
accepted wherever a port value is supplied — the env var (`PORT=0`), the `arg:`
binding, `ports.<name>.default: 0` and an `App.Instance` `ports:` value — and
never anywhere else.

- **The kernel holds the socket.** The kernel that resolves the entry binds a
  socket on `127.0.0.1` with an OS-assigned number, as an effect of its load
  whose inverse closes it, and holds it through the existing held-socket seam
  (`Listener.Claim`): a server configured with that number serves the held
  socket instead of binding, as it already does for a host-held one. Releasing
  the socket and passing the number on is rejected: another process can take
  the port between the two.
- **CEL never sees `0`.** `ports.<name>` and `Kernel.PortsResolved` carry the
  assigned number (1–65535, branded by `transport`), so the analyzer checks
  every read as today and a runner still knows the ports before boot. The
  entry is announced with `address: 127.0.0.1` and `suppliedBy: kernel`.
- **Loopback only.** A server serving a held socket ignores its
  `listen.address` (the documented rule for host-held sockets), so binding the
  wildcard would widen exposure past a `listen.address: 127.0.0.1` the author
  wrote. Every party that can learn an assigned number — the parent, a runner
  reading `Kernel.PortsResolved`, the browser `Telo.OpenUrl` opens — is on the
  same machine; a port reachable from elsewhere is agreed in advance as a
  concrete number. `PORT_LOOPBACK_BIND` is unaffected: it judges written
  addresses, and a runner always supplies a concrete port through env.
- **Both transports.** `Listener.Claim` gains a datagram form, so a `udp` entry
  supplied `0` is held and handed over the same way.
- **Who assigns.** The kernel that resolves the entry: for an `App.Instance`
  given `ports: { http: 0 }`, the child kernel at its own load. Every kernel
  claims from a chain — the sockets it assigned, then those its ancestors hold
  (the host's and every ancestor's assigned ones) — so a parent forwarding its
  own assigned `ports.http` to a child has the child's server serve the
  parent's socket. The CLI, runners, `App.Instance`, `Test.Suite` children and
  embedding hosts all get it with no setting.
- **Unclaimed connections.** A connection still unclaimed when startup ends on
  a kernel-held port is closed — the kernel names no protocol, so it answers no
  `503` — and logged as `telo.listener.unclaimed` with `suppliedBy`, which
  replaces the host-only `telo.host_listener.unclaimed`.
- **`--watch`.** A watch session takes over each assigned socket at teardown
  and supplies it to the next generation, so an edit keeps the URL and opens no
  second tab.
- **Failure.** An assignment the OS refuses is `ERR_PORT_ASSIGNMENT_FAILED`,
  naming the `ports:` key, its env var and the OS reason. It is an environment
  failure and has no analyzer twin.
- **Bounds.** The analyzer and the kernel admit 0–65535 at the supply
  positions only, together, pinned in `tests/check-run-agreement.yaml`.

Rejected: a CLI switch turning every port ephemeral (a second spelling of `0`
that cannot reach `App.Instance` children, runners or embedding hosts), and a
silent fallback on `EADDRINUSE` (non-deterministic for operators, hides a
stale instance, and the number exists only after the bind).

### A parent reads the child's ports: `App.Instance` `status.ports`

`App.Instance` gains `status.ports`, the child's resolved ports keyed by the
child's own port names, reported before `run()` returns whatever `awaitStart`
says (the child's load precedes its targets) and kept beside `exitCode`. A
test supplies `0` and reads the number in a step's `inputs:`:

```yaml
kind: Telo.Sequence
metadata: { name: test }
with:
  - kind: App.Instance
    metadata: { name: app }
    source: ../telo.yaml
    ports: { http: 0 }
targets:
  - !ref app
steps:
  - name: add
    invoke: { kind: HttpClient.Request, method: POST }
    inputs:
      url: !interpolate "http://127.0.0.1:${{ resources.app.status.ports.http }}/api/jobs"
      body: { jobType: report, seconds: 2, failFirst: 0 }
```

- **Typed from the child.** `x-telo-application-source` gains
  `status: { ports: /ports }`, a pointer from the kind's `status:` root. The
  analyzer types `resources.<name>.status.ports` as a closed object of exactly
  the child's declared port names, each branded by its `transport` and carrying
  its `protocol`, so `status.ports.htp` is `CEL_UNKNOWN_FIELD` at `telo check`.
  A member is non-nullable where the child is certain to resolve the port
  (supplied in the parent's map, given a `default:`, or required in every
  configuration), otherwise nullable (`CEL_NULLABLE_ACCESS` without a guard).
  `ports` is the only `status` member the annotation accepts; any other is
  `APPLICATION_SOURCE_ANNOTATION_INVALID`.
- **Observed state.** The existing `OBSERVED_STATE_*` rules apply; reading it
  in a compile-evaluated field is `OBSERVED_STATE_IN_STARTUP_FIELD`, which is
  why a test reads it in `inputs:`.
- **Ports, not URLs.** A child's contract declares ports; scheme, TLS, host and
  path are server configuration inside it, and a raw `tcp` or `udp` child has no
  URL. Prior art: Testcontainers `getMappedPort`, Spring `@LocalServerPort`.

### Tests, examples, and a busy default at the terminal

- **Tests stop writing port numbers.** A test that starts an application
  supplies `ports: { <name>: 0 }` and addresses it through `status.ports`; a
  test serving in-process declares a root port with `default: 0` and reads
  `ports.<name>`. The ~119 manifests are migrated. `examples/CLAUDE.md`
  replaces "Give each test its own port" with that rule, the modules guide's
  Tests section states it too, and `pnpm run check:examples` refuses a literal
  port in an example test's `App.Instance` `ports:` or request URL.
- **Examples keep fixed defaults.** An example is copied as a template, and
  `default: 0` would teach applications to bind a random loopback port, lose
  bookmarks and per-origin browser state, and leave a README unable to name a
  port. A README line pointing at `http://localhost:<n>` becomes "the page
  opens".
- **A busy default at the terminal.** When a port's value came from its
  `default:` (not env, `arg:` or a parent) and the kernel has an input resolver
  — a person at the terminal, no `--no-input` — the root load test-binds it
  once; a port in use reaches the resolver as a refused input with the reason
  "in use", and the port prompt answers Enter as `0`. The existing offer to save
  answers writes `PORT=0` to the env file. With no resolver (CI, `--no-input`,
  runners, children) nothing changes. The test-bind is advisory: the server's
  own bind stays the real refusal, and a false "in use" only produces an offer
  the person can decline. Prior art: CRA and Angular ask; Next.js falls back
  only for a port the user did not set; production servers fail hard.

### Migration of existing entries

A legacy entry is exactly one that holds `protocol: tcp`, `protocol: udp`, or
neither `protocol` nor `transport`; no entry in the new spelling matches. A core
migration, `DEPRECATED_PORT_TRANSPORT_PROTOCOL` (warning), rewrites each to
today's runner behaviour, so no app loses its Ingress:

- **`protocol: tcp`** → `protocol: http` (transport defaults to `tcp`).
- **Neither `protocol` nor `transport`** (the implicit-`tcp` default) → adds
  `protocol: http`.
- **`protocol: udp`** → the key is renamed to `transport`. Nothing says what a
  udp port speaks, so no protocol is guessed: the validator then reports the
  missing required `protocol` at the entry.

A non-HTTP server migrated to `http` fails `telo check` and load with
`CEL_TYPE_ARGUMENT_MISMATCH` at its listen endpoint when its kind declares what it
serves, instead of routing wrong. An author who writes `protocol: tcp` on a new
raw port gets it rewritten to `http`, with the warning naming the legacy
spelling.

The migration vocabulary gains a selector for "each entry of the map at a fixed
top-level key" (today's `match.key` cannot select arbitrary entry names), and
`withoutKey` accepts a list. The three rules are read identically by the Node
and Rust readers. `telo migrate` is run over the in-repo manifests; the udp
fixtures get their `protocol` by hand, as does any non-HTTP server the check
flags.

### Work by area

- **analyzer** — `protocol` / `transport` on the `ports` schema; the brand from
  `transport` and the `protocol` argument on the `ports.*` scope;
  `PORT_LOOPBACK_BIND` over `Telo.ListenAddress` values; tracking of library
  inputs fed from `ports.*`; the migration selector, list `withoutKey` and the
  entry; 0–65535 at the supply positions; the `status` key of
  `x-telo-application-source` and the typing of `status.ports`.
- **sdk** — `Telo.TcpPort` / `Telo.UdpPort` gain the `protocol` token
  parameter; new value type `Telo.ListenAddress` with its `transport` /
  `protocol` arguments fixing the type of `port`; the datagram form and the
  supplier in the `Listener.Claim` result.
- **kernel** — `ERR_PORT_LOOPBACK_BIND` at load; `transport` and the new
  `protocol` on each `Kernel.PortsResolved` entry; assigning and holding a
  socket for a `0` entry, `ERR_PORT_ASSIGNMENT_FAILED`, the claim chain
  (own assigned, then inherited), the runtime seam passing the assigned set to
  a child and exposing the child's resolved ports, closing an unclaimed
  connection on a kernel-held port, `telo.listener.unclaimed`;
  `kernel/specs/controller-protocol.md` §9.4.
- **cli** — the `--watch` session carrying assigned sockets across
  generations; the advisory test-bind of a default-sourced port and Enter as
  `0` in the port prompt.
- **app module** — `status.ports` declared and reported; the annotation's
  `status` pointer; module docs; `telo release floor` measured.
- **http-server module** — `listen` typed
  `x-telo-type: { name: Telo.ListenAddress, protocol: [http, https] }`, keys
  unchanged; `server.socket.supplied_by: kernel`;
  `docs/host-supplied-sockets.md` covers kernel-assigned sockets; module docs;
  `telo release floor` measured.
- **tests and examples** — every test manifest supplying a literal port moves
  to `0` plus `status.ports` / `ports.<name>`; `examples/CLAUDE.md`, the
  modules guide and `check:examples` (with its unit tests); README lines naming
  a port; `telo release floor` on every app that writes `0`.
- **runner-core** — the `/v1` port mapping gains `transport` (`tcp` | `udp`) and
  its `protocol` becomes the required application protocol.
- **k8s-runner** — exposure switches on `protocol`: `http` / `https` get an
  Ingress and URL, `grpc` the same through the gRPC backend annotation, anything
  else neither. The pod declares every port as a containerPort with its
  `transport`.
- **docs** — `kernel/docs/application-ports.md`, the `ports` entry in the
  analyzer guide (including `0`), the held-socket paragraph of the kernel guide,
  `docs/reference/diagnostics.md`, benefits-ledger entries for the loopback
  check and for "Any free port", the `x-telo-type` section of the analyzer guide
  (`Telo.ListenAddress`), and the authoring-agent primer (its "loopback boots
  clean, reports nothing" paragraph names `PORT_LOOPBACK_BIND`; `protocol` /
  `transport`, `Telo.ListenAddress`, port `0` and `status.ports` documented).
- **Release** — a fragment per touched unit via `telo release add`; breaking
  for `/v1` implementers (the `protocol` field changes meaning, `transport` is
  new), pre-1.0 so a minor bump.

## Verify

- An `Http.Server` with `listen: { address: 127.0.0.1, port: !cel "ports.api" }`
  fails `telo check` and boot with `PORT_LOOPBACK_BIND` / `ERR_PORT_LOOPBACK_BIND`
  at `listen.address`; so does the same server inside a library fed `ports.api`
  at the import.
- With `HOST=127.0.0.1` in env over a `0.0.0.0` variable default, it passes.
- Legacy entries `{ env: PORT, default: 8080 }` and
  `{ env: PORT, protocol: tcp, default: 8080 }` load with
  `DEPRECATED_PORT_TRANSPORT_PROTOCOL` as `protocol: http`, and the k8s-runner
  still gives them an Ingress URL.
- A legacy `{ env: DNS_PORT, protocol: udp }` migrates to `transport: udp` and
  reports the missing `protocol`.
- An entry `{ protocol: dns, transport: udp }` matches no migration rule and
  `ports.X` is a `Telo.UdpPort`.
- After migration, an entry wired into a slot declaring `mqtt` reports
  `CEL_TYPE_ARGUMENT_MISMATCH`.
- An entry declaring `protocol: mqtt` gets no Ingress and no `https://` URL.
- `telo cel types` lists `Telo.ListenAddress` with members `address` and `port`.
- `Http.Server` `listen` keeps its `address` / `port` keys in every manifest.
- No `ports.X` read anywhere changes.
- Two copies of one app started with `PORT=0` both boot, announce distinct
  numbers on `Kernel.PortsResolved` with `suppliedBy: kernel`, and neither hits
  `EADDRINUSE`; `ports.http` is never `0` in any CEL evaluation.
- `telo check` accepts `default: 0` and refuses `-1` and `65536` with
  `SCHEMA_VIOLATION`; the kernel agrees.
- A server with `listen.address: 0.0.0.0` on an assigned port is not reachable
  from another host.
- A `udp` entry supplied `0` is served through the datagram form of
  `Listener.Claim`.
- Two sibling `App.Instance`s given `ports: { http: 0 }` get distinct ports; a
  parent forwarding its own assigned `ports.http` to a child has the child serve
  the parent's socket with no `ERR_LISTENER_CLAIMED`.
- `status.ports.http` equals the child's `Kernel.PortsResolved` number;
  `status.ports.htp` against a child declaring only `http` is
  `CEL_UNKNOWN_FIELD` at `telo check`.
- Under `telo run --watch` with `PORT=0`, an edit keeps the same URL and opens
  no second tab.
- With an unrelated process on 8082, `telo run examples/job-queue` at a terminal
  offers a free port, Enter boots it and the browser opens the real URL; with
  `--no-input` it fails as today.
- The example and module test suites pass while a process holds every port the
  tests used to name; `check:examples` fails on a reintroduced
  `ports: { http: 8881 }`.

## Out of scope

- L4 exposure for protocols other than `http` / `https` / `grpc` (nginx
  tcp-services, NodePort, LoadBalancer).
- Serving kinds for further protocols (a gRPC server, WebSocket upgrades); this
  plan only lets them declare what they serve.
- A runtime reachability probe in the runner turning a refused connection on a
  declared port into a session log line.

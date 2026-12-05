---
status: done
priority: high
depends-on: []
packages: [analyzer, kernel, sdk, cli, modules/app, modules/http-server, modules/*/tests, examples, packages/runner-core, packages/editor-protocol, apps/k8s-runner, apps/studio, apps/control-plane, apps/hub-web, apps/authoring-agent, docs]
refinement: not-started
---

# Ports: application protocol, exposure, bind checks, and OS-assigned ports

## Problem

Four defects in how an Application's inbound ports are declared and bound:

1. **Silent loopback unreachability.** A serving resource bound to `127.0.0.1`
   is valid for a local `telo run` but unreachable once a runner exposes the
   port. It surfaces only as a downstream `502`, far from the cause; `telo check`
   and boot report nothing. Conversely, nothing records that an app is meant to
   listen on loopback only (a local MCP server, an admin UI), so a runner
   exposes it anyway.
2. **`tcp` conflated with HTTP.** A `ports:` entry says only its transport
   (`protocol: tcp` | `udp`). The k8s-runner HTTP-fronts every `tcp` port, so a
   raw-tcp service (mqtt) gets a bogus Ingress and an `https://` URL that cannot
   work.
3. **TLS invisible to the runner.** Nothing tells a runner that a server
   terminates TLS itself, so it sends plain HTTP to a TLS listener and the URL
   answers `502`.
4. **No way to ask for a free port.** Every port is a fixed number. `telo run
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
- `ports.<name>.exposure` — `network` (default) | `local`: a `local` port is never exposed beyond the machine.
- `Telo.ListenAddress` — value type `{ address, port, tls? }` for the local endpoint a server accepts connections on, with type arguments `protocol`, `tlsProtocol` and `transport`; declaring it promises the server serves a held socket for its port before binding (controller protocol §9.4).
- `protocol` type argument on `Telo.TcpPort` / `Telo.UdpPort` — carried by `ports.*` values.
- `token` parameter role (value-type vocabulary) — a token or a non-empty list of tokens, read as a set; compatible by subset; omitted means any.
- `memberType` and `memberArgument` parameter roles (value-type vocabulary) — a parameter picks a member's value type, or supplies a member's type argument when another member is present / absent.
- `members` on a `json` value-type entry over `object` — a structural shape with no CEL type name; its CEL face is the members merged with the slot's sibling properties.
- `bind` value-type entry key — `{ address, port }`: values of the type are a local bind endpoint, found by this flag by the bind checks, `PORT_LISTENER_UNDECLARED` and §9.4.
- `metadata.listenPortInputs` — reserved import stamp: library inputs that reach a bind endpoint's port, with the endpoint and its written address.
- `PORT_LOOPBACK_BIND` — analyzer error: a `Telo.ListenAddress` fed from a `network` port with a loopback address written.
- `ERR_PORT_LOOPBACK_BIND` — kernel load-time twin of `PORT_LOOPBACK_BIND`.
- `PORT_LOCAL_BIND_EXPOSED` — analyzer error: a `Telo.ListenAddress` fed from a `local` port with a non-loopback address written or defaulted.
- `ERR_PORT_LOCAL_BIND_EXPOSED` — kernel load-time twin of `PORT_LOCAL_BIND_EXPOSED`.
- `PORT_LISTENER_UNDECLARED` — analyzer warning: a `ports:` entry reached by no `Telo.ListenAddress` (directly, through a library input, or forwarded to a child application).
- `ERR_PORT_LISTENER_UNDECLARED` — kernel load refusal: the same entry when its socket is held (supplied `0`, or held by the host or an ancestor).
- `DEPRECATED_PORT_TRANSPORT_PROTOCOL` — migration warning on a `ports:` entry in the legacy spelling.
- `DEPRECATED_HTTP_SERVER_TLS` — http-server library migration warning: top-level `tls` moved to `listen.tls`.
- `transport` and `exposure` wire fields — on each `/v1` session port mapping (both required; a mapping without `exposure` is read as `network`) and each `Kernel.PortsResolved` entry.
- `transport` and `exposure` on `application.ports[]` of `telo module manifest --json` and on `inputs.ports[]` of the `telo deploy build` document and `closure.json`.
- `applicationContract` — view-model member (editor protocol): the Application's contract (variables, secrets, ports), `null` for a Library.
- `Controller::init` / `Controller::run`, `RunContext` and `EffectChain` in the Rust SDK — the `Telo.Service` / `Telo.Runnable` lifecycle, each entry point returning what undoes it.
- `RunContext::claim_listener` / `RunContext::claim_datagram_listener` in the Rust SDK — the §9.4 claim / accept / release surface, stream and datagram forms (`ClaimedListener`, `HandedConnection`, `ClaimedDatagramListener`, `HandedDatagram`, `ListenerSupplier`, `MAX_DATAGRAM_BYTES`, `read_peer`), reachable only from `run`.
- Port value `0` — at a supply position (`ports.<name>.default`, the env / `arg:` text of a `ports:` entry, an `App.Instance` `ports:` value): the OS assigns a free port on `127.0.0.1`.
- `App.Instance` `status.ports` — the child's resolved ports, keyed by the child's own port names.
- `RuntimeRun.ports` (SDK runtime seam) — resolves after the child's load with each declared port's `ResolvedPort` (or `null` when unresolved), `undefined` when the load did not succeed; never rejects.
- `ResolvedPort` (SDK type) — `{ port, protocol, transport, exposure, address?, suppliedBy?, publicUrls? }`, the `Kernel.PortsResolved` entry without `name`.
- `Runtime.PortsResolved` — controller-protocol notice (kernel→controller) `{ session, run, ports }`, sent once after a child's load succeeds and before `Runtime.Started`.
- `status` key of `x-telo-application-source` — `status: { ports: <pointer> }`, naming the status field that carries the child's resolved ports.
- `ERR_PORT_ASSIGNMENT_FAILED` — kernel load: the OS refused to assign a port for a `ports:` entry supplied `0`.
- Datagram form of `Listener.Claim` (controller protocol §9.4) — a held `udp` socket is handed to its server as datagrams.
- `telo.listener.unclaimed` — log event for a connection no server claimed on a held socket, with a `suppliedBy` attribute.
- `telo.listener.accept_failed` / `telo.listener.receive_failed` — log events for a claimer whose hand-over threw; the connection is destroyed or the datagram dropped.
- `telo.listener.socket_failed` — log event for a kernel-held socket that failed after binding; the socket is closed.
- `telo.port.probe_failed` — debug log event for a busy-default probe that failed for a reason other than "in use".
- `telo.listener.send_refused` — log event for a datagram the held socket refused to send, once per claim per OS error code, with `server.socket.supplied_by`, the OS error code and `peer`.

**Changed**

- `ports.<name>.protocol` — now the application protocol, required; `tcp` / `udp` are no longer values of it.
- `protocol` wire field on the `/v1` port mapping and `Kernel.PortsResolved` — now the application protocol; the transport moves to `transport`. A `/v1` mapping without `transport` is read with the old meaning.
- `protocol` on `application.ports[]` of `telo module manifest --json` and on `inputs.ports[]` of the `telo deploy build` document and `closure.json` — now the application protocol, within deploy contract `1`.
- `Http.Server` `listen` — typed `Telo.ListenAddress` with `protocol: http`, `tlsProtocol: https`; gains `tls`, moved from the top level; its `address` / `port` keys are unchanged.
- k8s-runner exposure — an Ingress and URL only for `protocol` `http`, `https` or `grpc` (gRPC through the gRPC backend, `https` reached over TLS from the edge); every other value, and every `local` port, gets none.
- `NEED_PARAMETERS_INVALID` — also a `Telo.PublicUrl` / `Telo.PublicHostPattern` naming a `local` port.
- `telo run --share` — shares `network` tcp ports only.
- `ports` in scope at an Application's `imports.<alias>.variables` / `secrets` — typed from its ports, so a library input can be fed `ports.*`; a Library's imports still withhold it.
- Port bounds at supply positions — 0–65535 (was 1–65535). The resolved `ports.<name>` and the port brands keep 1–65535.
- `suppliedBy` on a `Kernel.PortsResolved` entry — gains the value `kernel`.
- `server.socket.supplied_by` on `http.server.started` — gains the value `kernel`.
- `telo run` at a terminal — a port whose `default:` is in use is asked for, and Enter answers `0`.
- `pnpm run check:examples` — refuses a literal port in an example test's `App.Instance` `ports:` or request URL.

**Removed**

- `telo.host_listener.unclaimed` — replaced by `telo.listener.unclaimed`.
- `Http.Server` top-level `tls` — now `listen.tls`, rewritten by `DEPRECATED_HTTP_SERVER_TLS`.

## Impact

- **Performance** — one memoized pass per templated definition and one bind/reachability pass per configuration in the analysis; a kernel-held TLS connection builds its own `tls.Server` (~0.1–0.3 ms each), only on held sockets, never on a runner's bound port.
- **Complexity** — a new held-socket layer (assignment, claim chain, datagram relay, `--watch` carry), three value-type roles (`memberType`, `memberArgument`, `bind`) with a Rust twin, and the Rust SDK's `init` / `run` lifecycle bridged over napi.

## Solution

### `ports:` entries: `protocol`, `transport` and `exposure`

`protocol` names what the port speaks; `transport` the layer below it;
`exposure` whether a runner may make it reachable from other machines. The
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
  admin:
    env: ADMIN_PORT
    protocol: http
    exposure: local
    default: 9090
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
- **`exposure`** — `network` (default) | `local`. `local` means reachable only
  from the same machine; `network` means a runner may make it reachable from
  elsewhere. Four parties read it: runners never expose a `local` port (no
  Service port, Ingress, URL or publish); `telo run --share` never tunnels one;
  a `Telo.PublicUrl` / `Telo.PublicHostPattern` naming one is
  `NEED_PARAMETERS_INVALID`; and the analyzer holds the server's bind address to
  it (below). Prior art: Knative `visibility: cluster-local`, Compose `host_ip`;
  "expose" is the converged verb (Docker `EXPOSE`, `kubectl expose`).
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

### `Telo.ListenAddress` and the bind checks

The bind address stays where the bind happens — on the serving resource. A copy
of it in the port declaration would be one no resource is required to read, so
a literal loopback on the server would still pass. `exposure` is not that copy:
it is an intent with four readers, and the analyzer holds the bind to it.

A serving kind types its listen endpoint as one value, `Telo.ListenAddress`:

```yaml
# serving kind's schema
listen:
  x-telo-type: { name: Telo.ListenAddress, protocol: http, tlsProtocol: https }
```

```yaml
# application
kind: Http.Server
listen:
  port: !cel "ports.web"     # declared protocol: https; address omitted → 0.0.0.0
  tls:
    cert: { file: !module-path ./tls/server.pem }
    key: { file: !module-path ./tls/server.key }
```

- **Shape.** `{ address, port, tls? }`. `address` is the interface to bind,
  default `0.0.0.0`; `port` is a `Telo.TcpPort` / `Telo.UdpPort`; `tls`'s
  content schema is the kind's own — the type governs only what its presence
  means.
- **Type arguments.** `transport` (`tcp` | `udp`, default `tcp`) picks the brand
  of `port`. `protocol` is what the endpoint serves in the clear, `tlsProtocol`
  what it serves when `tls` is set — each a token or a list, compared by
  membership; omitted, any protocol. The argument `port` must carry is chosen by
  whether `tls` is present, so a port declared `http` on a TLS endpoint, or
  `https` on a plain one, is `CEL_TYPE_ARGUMENT_MISMATCH` at `listen.port`, at
  check and at load.
- **The endpoint is the bind declaration.** A kind typing it MUST claim a held
  socket (§9.4) before binding — the opt-in of socket activation (systemd
  `LISTEN_FDS`, launchd, inetd). A kind binding through any other field is
  invisible to every port check: it cannot serve `0` or a host-held port, and
  its address is not judged.
- **A local bind, never a connect target.** The type exists so that a loopback
  dial — a client reaching a sidecar on `localhost` — is never judged; its
  description says so, and no client kind carries it. Integer port fields stay
  what clients dial (an SMTP sender's `port`, `Container.Port`).
- Prior art: Go's `ListenAndServe(addr)`, Prometheus's `--web.listen-address`,
  Envoy's listener `address`, systemd's `ListenStream=` / `ListenDatagram=`,
  nginx's `listen` all model the endpoint as one value; nginx `listen 443 ssl`,
  Envoy's listener transport socket, Gateway API listener `tls` and Kestrel's
  `ListenOptions.UseHttps` put TLS on the listener. Telo departs only in using
  an object instead of a `host:port` string, so `port` can come from `ports.X`
  while `address` stays separate and visually editable. A kind that splits host
  and port into unrelated fields gets no check — the split is what lets the two
  drift apart.
- **What the checks read.** A `Telo.ListenAddress` whose `port` is a plain
  chain to `ports.<name>` — directly, or through a library input an importer
  feeds from `ports.*` (such inputs are tracked the way host-path inputs are) —
  and its written address: a literal, the address left unset (the type's
  default), or a plain chain to a variable's `default:`. A value supplied
  through env is never judged; an operator choosing an interface on their own
  machine is legitimate, and the written default must agree with the port.
- **`PORT_LOOPBACK_BIND`** (error, at the endpoint's `address`) — a `network`
  port whose written address is loopback.
- **`PORT_LOCAL_BIND_EXPOSED`** (error, at the endpoint's `address`) — a
  `local` port whose written address is not loopback: a non-loopback literal, a
  wildcard, the address left to the non-loopback type default, or a variable
  whose `default:` is not loopback. A local-only app writes `exposure: local`
  on the port and `address: 127.0.0.1` on the server.
- **Loopback values:** `localhost`, `127.0.0.0/8`, `::1`, IPv4-mapped loopback.
- **Both halves.** The kernel refuses the same written facts at load with
  `ERR_PORT_LOOPBACK_BIND` / `ERR_PORT_LOCAL_BIND_EXPOSED`, each pinned in both
  halves of `tests/check-run-agreement.yaml`.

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
- **Loopback only, whatever the `exposure`.** A server serving a held socket
  ignores its `listen.address` (the documented rule for host-held sockets), so
  binding the wildcard would widen exposure past a `listen.address: 127.0.0.1`
  the author wrote. Every party that can learn an assigned number — the parent,
  a runner reading `Kernel.PortsResolved`, the browser `Telo.OpenUrl` opens — is
  on the same machine; a port reachable from elsewhere is agreed in advance as a
  concrete number. Both bind checks are unaffected: they judge written
  addresses, and a runner always supplies a concrete port through env.
- **Undeclared listeners.** A held socket is served only by a kind that types
  its endpoint `Telo.ListenAddress`; any other server would bind the held number
  itself and fail with `EADDRINUSE`. `PORT_LISTENER_UNDECLARED` (warning) marks
  each root `ports:` entry that reaches no listen endpoint — directly, through a
  library input fed from `ports.*`, or forwarded to a child application's
  `ports:`. After assignment and before any controller runs, the kernel refuses
  each marked entry whose socket is held with `ERR_PORT_LISTENER_UNDECLARED`,
  naming the entry, its env var and the fix. A port supplied as a concrete
  number boots as today. The refusal depends on a supplied value, so it has no
  `tests/check-run-agreement.yaml` row, like `ERR_PORT_ASSIGNMENT_FAILED`.
- **Relay.** A controller outside the kernel's process serves a held socket
  through §9.4 channels, every byte relayed through the kernel — no OS handle
  crosses the ABI or a host boundary. Held ports exist only on one machine
  (tests, `--watch`, embedding); runners supply concrete ports, which the
  server binds itself.
- **Both transports.** `Listener.Claim` gains a datagram form, so a `udp` entry
  supplied `0` is held and handed over the same way.
- **Every SDK can keep the promise.** The Rust SDK gains the `Telo.Service` /
  `Telo.Runnable` lifecycle — `init` and `run` on `Controller`, each returning
  an `EffectChain`, and a `RunContext` handed to `run` alone, carrying its
  cancellation, `acquire_hold` and the §9.4 claim — so a claim cannot be written
  in `create` or `init`. `RunContext::claim_listener(port)` answers a
  `ClaimedListener` (`address`, `supplied_by`, a blocking `accept` yielding a
  `HandedConnection` that reads and writes as `std::io::Read` /
  `std::io::Write` and ends with `close(error)`, and `release`) or `None`;
  `claim_datagram_listener(port)` answers a `ClaimedDatagramListener` (`recv`
  yielding a `HandedDatagram`, `send(data, peer)`, `release`) or `None`.
  `ListenerSupplier`, `MAX_DATAGRAM_BYTES`, the peer grammar (`read_peer`) and
  the answer-form check are `telorun-sdk-core`'s, twins of the Node SDK's, run
  over every `Listener.Claim` and `peer` in the controller-protocol vectors. The
  napi backend implements the claim over the Node kernel's `ctx.claimListener`
  / `ctx.claimDatagramListener`, with a bounded accept backlog and the
  262144-byte datagram bound; the native backend exports no `run`, since the
  Rust kernel hosts only `Telo.Invocable` and refuses any other capability at
  load. A carrier's controller end — §8 credit and sequence, §9.4 over channels
  — belongs to the generation-10 carrier, which implements the same
  `RunContext` members. The Rust kernel supports no `ports:` yet; its "Not
  supported" line names §9.4 and port `0` beside `ports`.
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
- **A server on an assigned port writes no address.** Its held socket is on
  `127.0.0.1` and the server ignores `listen.address`, so a test server moved to
  `0` drops its `address: 127.0.0.1` instead of declaring `exposure: local`;
  neither bind check then applies. This covers the fixtures that today write
  `address: 127.0.0.1` beside `ports.http` (ai-chat, api-key-sqlite, ui-react,
  anthropic, http-server host routing, the authoring-agent chat stubs, the
  kernel's host-listener fixture) and every in-process test server the
  migration moves. `exposure: local` is written only by a fixture that is a
  local-only app and by the tests of the two bind checks.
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
spelling. A TLS server migrated to `http` meets the same mismatch once its
`tls` sits under `listen`, and declares `https`.

The migration vocabulary gains a selector for "each entry of the map at a fixed
top-level key" (today's `match.key` cannot select arbitrary entry names), and
`withoutKey` accepts a list. The three rules are read identically by the Node
and Rust readers. `telo migrate` is run over the in-repo manifests; the udp
fixtures get their `protocol` by hand, as does any non-HTTP server the check
flags.

The http-server library migration `DEPRECATED_HTTP_SERVER_TLS` moves a
top-level `tls` to `listen.tls`; `telo migrate` writes it back.

### One reader of `ports:`: the application contract

No consumer parses an Application's `ports:` block. The analyzer's existing
application contract — what a root Application asks of whoever runs it:
`variables`, `secrets`, `ports`, read from the migrated document with the
requirement verdict — is the one answer. It already feeds
`telo module manifest --json` (`application`, stored by the hub),
`telo describe` and the deploy documents; a second, ports-only answer would be
a second source for one block.

- **The port entry** becomes `{ name, description, required, requiredWhen?,
  env, default?, arg, protocol, transport, exposure }`: `protocol` the
  application protocol, `transport` and `exposure` added. The same shape
  everywhere it appears: the analyzer (Node, and a Rust twin with conformance
  vectors), `ViewModel.applicationContract.ports`, `application.ports` of
  `telo module manifest --json`, `inputs.ports` of the deploy documents, the
  `/v1` port mapping and `Kernel.PortsResolved`.
- **Kernel** — resolves port values from the contract's ports.
- **CLI** — `telo run --share` and the desktop-host need read the contract,
  never the loaded document's `ports`.
- **Studio** — reads the engine's view-model member `applicationContract`
  (`null` for a Library) for the Variables tab and the ports a run sends; it
  stops parsing `ports`, `variables` and `secrets` from the file. The engine
  computes the member over the same analysis and requirements the outline
  uses.
- **Hub** — the stored `application` is a read model rebuilt from the manifest
  text by a CLI of this release, never inferred from the fields present.
- **Deploy documents change in place.** `inputs.ports` of the
  `telo deploy build` document and `closure.json` take the new entry within
  deploy contract `1` and `format: 1`: nothing is deployed on Telo yet, so no
  generation is added and no reader of the old meaning is kept. The control
  plane reads `transport` instead of counting every non-`udp` port as tcp,
  which would misread `{ protocol: dns, transport: udp }`, and never exposes a
  `local` port.

What predates the contract change is read with the old meaning, by code that
only ever sees old data:

- **A module Studio edits against an older telo version** — that engine has no
  `applicationContract`, so Studio sends that app's ports as today, with no
  `transport`; the frozen read is deleted when Studio drops those engines.
- **`/v1` without `transport` or `exposure`** — both are required on the wire,
  so a mapping without them can only come from an older client; the runner
  reads its `protocol` as the transport, with `tcp` meaning `http`, and its
  exposure as `network`.

### Work by area

- **analyzer** — `protocol` / `transport` / `exposure` on the `ports` schema;
  the brand from `transport` and the `protocol` argument on the `ports.*` scope;
  `PORT_LOOPBACK_BIND` and `PORT_LOCAL_BIND_EXPOSED` over `Telo.ListenAddress`
  values; the `tlsProtocol` / `protocol` choice by `tls` presence in the type
  check, tested against an invented kind; the reachability pass behind `PORT_LISTENER_UNDECLARED`, reusing the
  `ports.*` chain and library-input tracking; tracking of library inputs fed
  from `ports.*`; the need-table refusal of a public address on a `local` port;
  the migration selector, list `withoutKey` and the entry; 0–65535 at the
  supply positions; the `status` key of `x-telo-application-source` and the
  typing of `status.ports`; the application contract's port entry gains
  `transport`, `exposure` and the new `protocol`, with its Rust twin and
  conformance vectors.
- **sdk** — `Telo.TcpPort` / `Telo.UdpPort` gain the `protocol` token
  parameter; new value type `Telo.ListenAddress` with its `tls` member and its
  `transport` / `protocol` / `tlsProtocol` arguments fixing the type of `port`;
  the datagram form and the supplier in the `Listener.Claim` result; the Rust
  SDK's `init` / `run` lifecycle with `RunContext` and `EffectChain`, and its
  §9.4 claim on `RunContext`, implemented by the napi backend over the Node
  kernel's claim; the core twins checked over the controller-protocol vectors.
- **kernel** — port values resolved from the application contract;
  `ERR_PORT_LOOPBACK_BIND` and `ERR_PORT_LOCAL_BIND_EXPOSED` at load;
  `ERR_PORT_LISTENER_UNDECLARED` after assignment and before any controller
  runs; `transport`, `exposure` and the new `protocol` on each
  `Kernel.PortsResolved` entry; assigning and holding a socket for a `0` entry,
  `ERR_PORT_ASSIGNMENT_FAILED`, the claim chain (own assigned, then inherited),
  the runtime seam passing the assigned set to a child and exposing the child's
  resolved ports, closing an unclaimed connection on a kernel-held port,
  `telo.listener.unclaimed`; `kernel/specs/controller-protocol.md` §9.4 gains
  "a controller whose kind types an endpoint `Telo.ListenAddress` MUST claim
  before binding" and the relay paragraph; the Rust kernel README's "Not
  supported" line names §9.4 and port `0`; the napi loader projects a Rust
  controller's `init` / `run`.
- **cli** — the `--watch` session carrying assigned sockets across
  generations; the advisory test-bind of a default-sourced port and Enter as
  `0` in the port prompt; `--share` and the desktop-host need read the
  contract, `--share` tunnelling `network` tcp ports only; the deploy
  documents' `inputs.ports` entry in place, with
  `kernel/specs/deploy-contract.md` §2.1 and §5.
- **editor-protocol** — the `applicationContract` view-model member.
- **studio** — the Variables tab and a run's ports (with `exposure`) read
  `applicationContract`; the manifest is no longer parsed for `ports`,
  `variables` or `secrets`, except the frozen read for engines without the
  member.
- **control-plane** — its port carries `transport`, `exposure` and the
  application `protocol`; tcp is decided by `transport`; a `local` port is
  never exposed.
- **hub-web** — the application contract type gains `transport` and
  `exposure`.
- **app module** — `status.ports` declared and reported; the annotation's
  `status` pointer; module docs; `telo release floor` measured.
- **http-server module** — `listen` typed
  `x-telo-type: { name: Telo.ListenAddress, protocol: http, tlsProtocol: https }`,
  `tls` moved under `listen` with the `DEPRECATED_HTTP_SERVER_TLS` migration,
  `address` / `port` keys unchanged; `server.socket.supplied_by: kernel`;
  `docs/host-supplied-sockets.md` covers kernel-assigned sockets and TLS under
  `listen`; the TLS page and the `localUrl` description; module docs;
  `telo release floor` measured.
- **tests and examples** — every test manifest supplying a literal port moves
  to `0` plus `status.ports` / `ports.<name>`, dropping `address: 127.0.0.1`
  from servers on an assigned port; `examples/CLAUDE.md`, the modules guide and
  `check:examples` (with its unit tests); README lines naming a port;
  `telo release floor` on every app that writes `0`.
- **runner-core** — the `/v1` port mapping gains required `transport`
  (`tcp` | `udp`) and `exposure` (`network` | `local`), and its `protocol`
  becomes the application protocol; a mapping without them is read with the old
  meaning and as `network`.
- **k8s-runner** — exposure switches on `protocol` and `exposure`: `http` gets
  an Ingress and URL; `https` the same with a TLS backend (on the Ingress
  router `backend-protocol: HTTPS`, not verifying the pod's certificate, since
  the hop is inside the cluster and the certificate names the app's host);
  `grpc` through the gRPC backend annotation; a routing mode that cannot reach a
  backend over TLS treats `https` as an unknown token; every other value and
  every `local` port gets neither. The pod declares no app port, since it never
  changes with the app set; the session Service carries every `network` port
  with its Kubernetes `protocol` (`TCP` / `UDP`) taken from the port's
  `transport`, and no `local` port.
- **docs** — `kernel/docs/application-ports.md`, the `ports` entry in the
  analyzer guide (including `0` and `exposure`), the held-socket paragraph of
  the kernel guide, `docs/reference/diagnostics.md`, benefits-ledger entries for
  the bind checks, local-only ports and "Any free port", the `x-telo-type`
  section of the analyzer guide (`Telo.ListenAddress`), and the authoring-agent
  primer (its "loopback boots clean, reports nothing" paragraph names
  `PORT_LOOPBACK_BIND`; `protocol` / `transport` / `exposure`,
  `Telo.ListenAddress` with `tls`, `PORT_LISTENER_UNDECLARED`, port `0` and
  `status.ports` documented).
- **Release** — a fragment per touched unit via `telo release add`; breaking
  for `/v1` implementers (the `protocol` field changes meaning, `transport` and
  `exposure` are new), for readers of `telo module manifest --json` and for
  `Http.Server` `tls` (migrated), pre-1.0 so a minor bump; the deploy documents
  change in place, within contract `1`.

## Verify

- An `Http.Server` with `listen: { address: 127.0.0.1, port: !cel "ports.api" }`
  on a `network` port fails `telo check` and boot with `PORT_LOOPBACK_BIND` /
  `ERR_PORT_LOOPBACK_BIND` at `listen.address`; so does the same server inside a
  library fed `ports.api` at the import — `PORT_LOOPBACK_BIND` at the import's
  `variables.<name>`, naming the library's endpoint and `listen.address`;
  `ERR_PORT_LOOPBACK_BIND` at load.
- With `HOST=127.0.0.1` in env over a `0.0.0.0` variable default, it passes.
- `{ protocol: http, exposure: local }` plus
  `listen: { address: 127.0.0.1, port: !cel "ports.admin" }` passes check and
  boot; the same port with `address` omitted fails `PORT_LOCAL_BIND_EXPOSED` /
  `ERR_PORT_LOCAL_BIND_EXPOSED` at `listen.address`.
- A `local` port gets no Ingress or URL on the k8s-runner and is not tunnelled
  by `--share`; a `Telo.PublicUrl` naming it is `NEED_PARAMETERS_INVALID`; a
  `/v1` mapping without `exposure` is exposed as before.
- `listen: { port: !cel "ports.web", tls: {…} }` with `ports.web.protocol: http`
  is `CEL_TYPE_ARGUMENT_MISMATCH` at `listen.port`, at check and at load; so is
  `https` with no `tls`.
- The analyzer's tests of the `tls`-presence choice use an invented kind
  (`Acme.Server` declaring `protocol: acme`, `tlsProtocol: acmes`), never
  `Http.Server`: a port declared `acme` on its endpoint with `tls` set, or
  `acmes` without it, is `CEL_TYPE_ARGUMENT_MISMATCH`, so the mechanism is
  pinned generic for any later TLS-capable server.
- A legacy top-level `tls` on `Http.Server` loads with
  `DEPRECATED_HTTP_SERVER_TLS` as `listen.tls`.
- On the k8s-runner, a TLS server on an `https` port answers through its
  session URL with no `502`.
- On the k8s-runner, a `{ protocol: dns, transport: udp }` port appears on the
  session Service as `UDP`, a `local` port is absent from it, and adding or
  removing an app leaves the session pod's UID unchanged.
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
- `telo builtins Telo.ListenAddress` prints the entry with members `address`,
  `port` and `tls`, the `bind` key, and parameters `transport`, `protocol` and
  `tlsProtocol`; no analyzer source file in either language contains the
  string `Telo.ListenAddress`.
- `Http.Server` `listen` keeps its `address` / `port` keys in every manifest.
- No `ports.X` read anywhere changes.
- An `Acme.Server` with a plain integer `port:` fed `ports.http` gets
  `PORT_LISTENER_UNDECLARED` at `telo check`; it boots with `PORT=8080` and
  fails at load with `PORT=0` as `ERR_PORT_LISTENER_UNDECLARED` naming
  `ports.http` and `PORT`, with no `EADDRINUSE`.
- An app whose stub `Http.Server` and mail sender both read `ports.smtp` gets
  no warning and passes with `PORT=0`; a parent forwarding `ports.http` to an
  `App.Instance` gets no warning.
- A Rust controller built with the napi backend, whose `Telo.Service` kind types
  `listen` as `Telo.ListenAddress`, serves a held socket under the Node kernel
  with `PORT=0` — a `tcp` echo through `claim_listener` and a `udp` echo through
  `claim_datagram_listener` — releasing in its returned chain, with no
  `EADDRINUSE`; the same kind under the Rust kernel is refused at load as an
  unsupported capability. The Rust SDK's answer-form check and peer grammar
  agree with the Node SDK's over every `Listener.Claim` and `peer` in the
  controller-protocol vectors. A `claim_listener` call in `create` or `init`
  does not compile.
- No code in the kernel, the CLI or Studio reads an Application's `ports`
  block outside the analyzer's application contract (Studio's frozen read for
  older engines excepted).
- A legacy `{ env: PORT, protocol: tcp }` reads back as
  `{ protocol: http, transport: tcp, exposure: network }` in
  `telo module manifest --json`, and Studio's Variables tab shows the same
  ports and required inputs as that output.
- An unmigrated app run from Studio, and one run from a Studio sending no
  `transport`, still get their Ingress URL.
- A closure whose port declares `protocol: http` deploys with its URL; one
  declaring `protocol: mqtt` gets none; a `{ protocol: dns, transport: udp }`
  port is never counted as tcp by the control plane.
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
  tests used to name, with no `PORT_LOOPBACK_BIND` from a migrated test server;
  `check:examples` fails on a reintroduced `ports: { http: 8881 }`.

## Out of scope

- L4 exposure for protocols other than `http` / `https` / `grpc` (nginx
  tcp-services, NodePort, LoadBalancer).
- Serving kinds for further protocols (a gRPC server, WebSocket upgrades); this
  plan only lets them declare what they serve.
- A runtime reachability probe in the runner turning a refused connection on a
  declared port into a session log line.

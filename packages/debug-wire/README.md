# @telorun/debug-wire

The Telo **debug wire format** — the language-neutral frame contract that flows
between a kernel runtime (the producer) and every consumer of its debug stream.

A single stream carries two discriminated frame kinds:

- `kind: "event"` — a kernel event (`Server.Listening`, `MyKind.MyName.Invoked`, …).
- `kind: "log"` — one line of the runtime's stdout/stderr.

Consumers route on `kind`; a frame with no `kind` is treated as an event, so a
legacy event-only stream still parses.

This package is intentionally tiny and **browser-safe** (no Node built-ins, no
framework). It is the shared seam so the CLI producer, the runner that relays the
stream, the editor, and `@telorun/debug-ui` all agree on the shape without a
wrong-direction dependency on a UI package.

[`wire-schema.json`](./wire-schema.json) is the source of truth a non-TypeScript
producer (a future Rust/Go kernel) conforms to; the TypeScript types here are its
projection.

## Kernel events a host may depend on

The dotted event vocabulary inside an `event` frame is open — a kind emits
`<Name>.Invoked`, `<Name>.Listening` and whatever else it has to say, and no
consumer is obliged to know any of them. These four are the exception: a HOST
(the runner that stands a workload up and routes traffic to it) derives observable
behaviour from them, so a kernel that does not emit them leaves that host with no
run outcomes and no way to re-route a port. They are listed here rather than left
to one implementation because a second runtime has to be able to implement
against them.

| Event | Payload | What a host does with it |
| --- | --- | --- |
| `Kernel.Starting` | `{ telo?: string }` | Opens a run generation. `telo` is the version the runtime reports for itself (`X`, or `X+unreleased` for a build made while `X` is pending); a runtime released before the field existed sends none. |
| `Kernel.Stopped` | `{ exitCode: number }` | Closes it, carrying the code. |
| `Kernel.RunFailed` | `{ phase: "load" \| "start", code?: string, message: string, unresolved?: Array<{ id: string, block: "variables" \| "secrets" \| "ports" \| "needs", name: string, env?: string, arg?: string, sensitive: boolean, type: string, schema: object, title?: string, description?: string, refusal?: string }> }` | Reports a generation that never reached a running state, with the diagnostic code where there is one. Emitted where `Kernel.Starting` never fires (a manifest that fails to LOAD) or fires and is never followed by `Kernel.Stopped` (a boot failure). `unresolved`, present when the load was refused only because inputs have no value, names each of them by its declaration (`variables.clientId`, `needs Orders.databaseAccess.url`) with what a host needs to ask for it — never a value; a runtime released before the field existed sends none. |
| `Kernel.Reconciled` | `{ reinitialized: string[], removed: string[] }` | Marks a successful reconcile of the running kernel under `telo run --watch`, in place of a `Kernel.Stopped` / `Kernel.Starting` pair: the resources rebuilt (`<Kind>/<name>`) and those removed, both empty when nothing changed. Emitted by the root kernel only, never for a refused edit or one that needed a new kernel; a runner reads it as the same run still going. |
| `Kernel.PortsResolved` | `{ ports: Array<{ name: string, port: number, protocol: string, transport: "tcp" \| "udp", exposure: "network" \| "local", publicUrls?: Array<{ need: string, host: string }>, address?: string, suppliedBy?: "host" | "kernel" }> }` | Re-routes the workload. The Application's `ports:` block resolved to integers, re-emitted on every load — so a host patches its routing without re-parsing a manifest. DECLARED, not bound: whether anything is listening is a separate observation. `protocol` is the application protocol the port speaks (`http`, `dns`), `transport` the layer beneath it, and `exposure` whether the port may be made reachable from other machines (`local`: never); a runtime released before the two fields existed sends none and puts the transport in `protocol`. `publicUrls`, present when a `Telo.PublicUrl` need names the port, lists each such need with the host its URL resolved to — the hosts a host deriving addresses from `TELO_HOST_PUBLIC_URL_TEMPLATE` routes to the port; a runtime released before the field existed sends none. `address` and `suppliedBy`, present when a socket is held for the port — `host` when the process embedding the kernel holds it, `kernel` when the kernel assigned it for a port supplied `0` (always `127.0.0.1`) — name the address that socket is bound to and who holds it. |
| `Kernel.OpenUrlRequested` | `{ url: string }` | Opens a page. One per `Telo.OpenUrl` call, the URL text exactly as the application passed it, emitted by `telo run --inspect` / `--debug` independently of the manifest's `logging:` settings and never deduplicated — the consumer decides what to open. |

A host reads these tolerantly. A payload it cannot make sense of is skipped, not
failed on: it consumes a stream from a kernel it is not versioned with.

**A stream that carries a replay buffer MUST put a monotonic `id:` on each frame
and honour `Last-Event-ID`.** Without a resume point a reconnecting consumer is
replayed history it has already seen — and a consumer that DERIVES state from the
stream (a host counting run generations) then counts it twice.

## Surface

- Types: `DebugFrame` (= `DebugEvent | DebugLog`), `DebugEvent`, `DebugLog`,
  `WireRef`, `WireBlob`.
- Guards: `isLogFrame`, `isEventFrame`, `isWireRef`, `isWireBlob`.
- Helper: `eventSuffix(event)` — the trailing segment of a dotted event name.

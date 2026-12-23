# `App.Instance`

Another application, running as a resource of this one.

```yaml
kind: App.Instance
metadata: { name: worker }
source: ./worker/telo.yaml
variables:
  instanceId: a
ports:
  http: 8051
```

| Field | Meaning |
| --- | --- |
| `source` | Where the child's manifest is — a path relative to the module declaring this resource, or a published module reference. Always a literal, and followed by `telo check` (below). |
| `variables` | Values for the child's declared `variables:`, keyed by the child's own names. |
| `secrets` | Values for the child's declared `secrets:`. |
| `ports` | Ports for the child's declared `ports:`, keyed by the child's own port names. `0` has the child's kernel assign a free port at its load, read back from `status.ports`. A forwarded port (`!cel "ports.dns"`) must have the transport and protocol of the child's port it feeds. |
| `needs` | Fulfilments of the child's own `needs:`, keyed by the child's need names: a `!ref` to a need or fulfilment of this module, or a map of the need type's fields. |
| `isolation` | Where the child runs. `none` (the default): a kernel of its own in this application's process, sharing its thread. `process`: an operating-system process of its own, so a child that hangs its thread, runs out of memory or crashes ends alone — reported as `status.exitCode` with the failure `ERR_CHILD_PROCESS_EXITED` — at the cost of starting a process. `telo` can start one; an embedding host that cannot refuses `process` with `ERR_CONTROLLER_HOST_INCOMPATIBLE`. |

Observed state:

- `status.exitCode` is `null` while the child is running, and the code it exited with once it is gone.
- `status.ports` holds the child's ports, keyed by the child's own port names: the number each resolved to, or `null` for one the child left unresolved. It is reported once the child has loaded, before this resource finishes starting, whatever `awaitStart` says. A child that fails to load reports no `status.ports`, and reading it is `ERR_OBSERVED_STATE_UNAVAILABLE`.

## Reading the child's ports

Supply `0` and read the number the child was given from `status.ports`, in a field evaluated when it runs, such as a step's `inputs:`:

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
      body: { jobType: report }
```

`telo check` types `status.ports` from the child's own `ports:`:

- It holds exactly the child's port names, so `status.ports.htp` is `CEL_UNKNOWN_FIELD`.
- Each port is a `Telo.TcpPort` or `Telo.UdpPort`, by its `transport`, and carries its `protocol`. Compare one with `int(…)`.
- A port is never null when the child is certain to resolve it: you supply it under `ports:`, it has a `default:`, or the child requires it in every configuration. Any other port may be null, and reading it unguarded is `CEL_NULLABLE_ACCESS`.
- It exists only once the child has started, so reading it in a field evaluated at load is `OBSERVED_STATE_IN_STARTUP_FIELD`.

Only ports are reported: the scheme, TLS, host and path are configuration inside the child, and a raw `tcp` or `udp` port has no URL.

## Lifecycle

The child starts when this resource runs — from the application's `targets:`, or from a `Telo.Sequence`'s — and not before, so it orders against migrations and other start-up work like any other service.

Starting waits for the child's own `targets:` to be dispatched, which means a server it declares is already listening: a step that follows can call it without polling or retrying. A child being read as a channel is the exception, and must be — an interactive child blocks on its first prompt, so its targets are never all dispatched, and waiting for that would wait until it was finished. There, the markers a reader waits for are what orders the conversation.

While a child runs it holds the application open, exactly as a listening socket or an armed schedule does. A supervisor whose only resources are children therefore stays up while any of them runs and exits when the last one finishes, with no server bolted on beside it. When the child exits, its hold is released and its code is reported.

Shutting down waits for the child to finish tearing down, so this application never outlives a child still holding a port. This holds while the child is still starting too: stopping the application, or ending the scope that holds the child, cancels a child whose targets are not all dispatched yet instead of waiting for them, and the start fails with `ERR_INVOKE_CANCELLED`. A child application of that child is stopped the same way.

## Under `telo run --watch`

An edit to the child's files replaces only what it changed inside the child. The child keeps running, so its open connections and the state its other resources hold stay, under either `isolation`, and so does this resource: `status` does not move. The line `telo` prints names what was replaced beneath the instance: `Telo.Value/web/greet` is `greet` of the application `web` runs, and `Telo.Value/web/inner/greet` one of an application it runs in turn.

When an edit changes the child's `Telo.Application` document or something its boot entries read, or fails after it had begun, this resource alone starts it anew, named `App.Instance/web`. A kind the child defines and a library it imports are replaced inside it like any other edit. A child supplied port `0` is given a new one then, and `status.ports` reports it.

A mistake in any application of the tree changes nothing in any of them: the error names the instance and the place in the child's file, and everything keeps serving until the next save. A child that has already finished runs again only when a file it is made of changed.

## Inputs are supplied by name

A child declares what it accepts as `variables:` / `secrets:` / `ports:`, each bound to an environment variable. You supply the **declaration name**, not the environment variable:

```yaml
source: ./worker/telo.yaml
variables:
  instanceId: a        # the child's `variables.instanceId`, whatever env var it binds
```

The child's declaration is the authority on what it accepts, and it is read before anything runs: a name it does not declare is refused, with the names it does declare in the message — a value silently ignored is the failure this prevents. A name you leave out falls back to the environment, then to the child's default.

## The child's state directory

When the parent runs with `TELO_HOST_STATE_DIR`, each child gets a state
directory of its own, `<state dir>/apps/<path>`, where the path is the module
path and the resource's name joined with `.` as a need path is: `apps/web` for
an instance `web` of the root, `apps/Admin.web` for the `web` of a library
imported as `Admin`; an instance declared in a `Telo.Sequence`'s `with:` sits
beneath its holder, as a scoped import's needs do (`apps/seq.web` for `web` in
the scope of `seq`). The directory is created at load. It is the child's own `TELO_HOST_STATE_DIR`
(never the parent's), so a child's `Telo.DurableDirectory` needs land at
`apps/web/needs/<need path>` and its own children nest beneath it.

The orphan rule covers `apps/` as it covers `needs/`: renaming the instance
leaves `apps/web` behind, and a load that would create `apps/site` beside it is
refused with `ERR_NEED_ORPHANED` before anything starts, otherwise it is a
`NEED_ORPHANED` warning. Move the old directory to the new path to keep its
files, or delete it. A need supplied under `needs:` keeps winning over the
derived directory.

## A child never asks

Only the root application asks for a missing input, once, before boot. A child
starts whenever its resource runs — after a crash, on a restart — and a question
there would block it on a person. An input of the child with no value is
refused when the child starts, naming the instance and the repair:

```
App.Instance/web: variable 'greeting' of ../hello-web has no value: supply it under web's variables:, or declare it on Telo.Application/HelloDesktop and pass it through, which asks for it
```

Supply it under the instance's `variables:` / `secrets:` / `ports:` / `needs:`,
or declare it on the root and pass it through, which asks for it.

## Needs are supplied by name too

A child is an application of its own: it does not inherit the host values its
parent's kernel-declared needs are answered from
(`TELO_HOST_PUBLIC_URL_TEMPLATE`, `TELO_HOST_PUBLIC_URL_SECONDARY_TEMPLATE`).
Its state directory is the one exception, described next. A need the parent
hands the child under `needs:`, keyed by the child's need name, in either of the
two forms an import's `needs:` takes, is answered before any host value:

```yaml
kind: App.Instance
metadata: { name: agent }
source: ../telo.yaml
needs:
  agentState:                       # a map of the need type's fields
    path: !cel "variables.scratch.joinPath('agent-state')"
---
kind: Telo.DurableDirectory
metadata: { name: workerState }
fields:
  path: !cel "variables.scratch.joinPath('worker-state')"
---
kind: App.Instance
metadata: { name: worker }
source: ./worker/telo.yaml
needs:
  state: !ref workerState           # a need or fulfilment of this module, whole
```

A need forwarded whole reaches the child as its fields — a need of this
module, a fulfilment it declares, or one an import exports (`!ref
Storage.directory`). In the child, a need supplied by name is answered by that
value alone — before the child's own environment variable and before any host
value — and a `supply: root` type is accepted, since the parent is supplying the
child's root. The child validates the fields against its own need type and
refuses at boot, exiting non-zero, what could not be decided before: a required
field an expression left out (`ERR_NEED_PARTIALLY_SUPPLIED`), and a directory it
cannot use (`ERR_NEED_DIRECTORY_UNUSABLE`, naming this `App.Instance` as where the
value came from). A field the child's need type marks sensitive is redacted in the child's
output. A need left out is read as any root reads it: from the child's own
environment, then refused with `ERR_NEED_UNMET` when nothing answers it.

## Checked before anything runs

`source` carries `x-telo-application-source`, so `telo check` — and the load of
this application, before any resource starts — follows it to the child's
manifest, the way it follows an import, and holds what you supply to what the
child declares:

- a source that cannot be obtained is `IMPORT_UNRESOLVED`, one that is not a
  module reference `INVALID_IMPORT_SOURCE`, and one that is not a
  `Telo.Application` (a library, the built-in vocabulary) `INVALID_IMPORT_TARGET`,
  each at `source`;
- a key of `variables`, `secrets`, `ports` or `needs` the child does not declare
  is `APPLICATION_INPUT_UNDECLARED` at that key, naming what it does declare;
- a literal the child's declaration refuses is `SCHEMA_VIOLATION`; an
  expression is typed against the declaration it fills (`CEL_TYPE_ERROR`) only
  for an `App.Instance` declared at the top level — see the limit below;
- a need forwarded whole must be a need or fulfilment of the child's need type
  (`REFERENCE_KIND_MISMATCH`), and a need of this module must state at least what
  the child's does — its version range, its features, a durable directory's
  access and size (`NEED_FORWARD_INCOMPATIBLE`); a field map is held to the type's
  fields (`NEED_FIELD_UNDECLARED`, `NEED_SLOT_MISMATCH`, `SCHEMA_VIOLATION`).

These checks cover an `App.Instance` wherever it is declared — at the top
level, in a `with:` scope, or inline in a step (`invoke: { kind: Telo.Sequence,
with: [ … ] }`, the shape a test takes) — with one limit: an expression handed to
a child declared in a `with:` scope or inline in a step is **not** type-checked
against the child's declarations. Its literals are checked; an expression of the
wrong type there is refused only by the child, when it boots.

The limit concerns what you hand to the child. What you read back, `status.ports`, is
typed from the child's declared ports for an `App.Instance` in a `with:` scope or
inline in a step as well.

The child's own manifest is not checked here — `telo check` it on its own. A kind
extending `App.Instance` through `base:` writes no `source` of its own, so its
members are checked when each child boots.

## Testing an application

An application cannot be imported, so a test reaches one by running it. Declaring it in a sequence's `with:` block ties it to the test:

```yaml
kind: Telo.Sequence
metadata: { name: test }
with:
  - kind: App.Instance
    metadata: { name: api }
    source: ../telo.yaml
    ports: { http: 0 }
targets:
  - !ref api
steps:
  - name: call
    invoke: { kind: HttpClient.Request, method: GET }
    inputs:
      url: !interpolate "http://127.0.0.1:${{ resources.api.status.ports.http }}/v1/echo?say=hello"
  - name: verify
    invoke: { kind: Assert.Equals }
    inputs:
      actual: !cel "steps.call.result.status"
      expected: 200
```

The scope is created when the sequence starts and torn down when it ends, so the port is bound for exactly the length of the test and the run exits on its own. Two tests can each stand up the same application without coordinating: each is assigned a free port, and, when it keeps state, needs a directory of its own under `needs:`.

## Several copies

There is no `replicas:` count, and that is deliberate: replicas are addressable peers. A test that stops one replica and asserts another took over needs each to be a resource with its own name, its own `!ref` and its own status path — which a count cannot give. Declare what a replica is once as a kind, then declare the members:

```yaml
kind: Telo.Definition
metadata: { name: Worker }
extends: App.Instance
schema:
  type: object
  required: [instanceId, port]
  properties:
    instanceId: { type: string }
    port: { type: integer, x-telo-type: Telo.TcpPort }
base:
  source: ./worker/telo.yaml
  variables:
    instanceId: !cel "self.instanceId"
  ports:
    http: !cel "self.port"
---
kind: Self.Worker
metadata: { name: workerA }
instanceId: a
port: 8051
---
kind: Self.Worker
metadata: { name: workerB }
instanceId: b
port: 8052
```

Ports come from the supervisor's own `ports:` block when they should be configurable from outside — that is the allocation surface a runner reads before boot, and the only one it can see.

To stop one member part-way through a test, declare it in a **nested** sequence's `with:`: leaving that sequence tears it down, deterministically, with no signals involved.

## Talking to it

`App.Instance` is a `Channel.Text`, so a running child can be read from and written to as text: `Channel.ReadUntil` waits for a prompt, `Channel.SendLine` answers it, `Channel.End` closes its input so it can finish on its own. The child's stdout is the conversational side; its stderr keeps flowing to this application as the diagnostic stream. See the `channel` module's [Holding a conversation](https://hub.telo.run/module/oci/ghcr.io/telorun/channel/).

There is no `stdin:` field. A fixed script handed over at start-up cannot answer a question that only appears once the previous one is answered, and a boot-time script is the first steps of a sequence anyway.

## Related

- `Assert.Manifest` runs a manifest to completion under a hard time bound and pins a static verdict to the runtime one. It is for manifests that are *supposed* to fail; `App.Instance` is for applications that are supposed to work.

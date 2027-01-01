---
description: "v1.0 spec: the Telo controller protocol — every operation that crosses between a kernel and a controller, its direction and payloads, the length-prefixed framed carrier pinned byte-exactly, and the generation counter both carriers report"
---

# Telo Controller Protocol Specification (v1.0)

## 0. Status, scope, and how to read this

This is a **runtime conformance specification**. It defines the **controller
protocol**: the complete set of operations that cross between a Telo kernel and a
Telo controller, the direction each travels, what each carries, and the two
carriers those operations ride — framed messages over a dedicated channel out of
process, and the C ABI in process.

It is normative because a controller is an artifact published independently of
every kernel that will ever load it. A controller written against one kernel's
source is bound to that kernel's refactoring history; a controller written
against this document runs unchanged on any kernel that conforms to it, in any
language. Nothing in a manifest shows which operations a controller reached for,
so a divergence here is invisible until a published module meets a second
runtime.

The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHOULD**, **SHOULD NOT**,
**MAY**, and **RECOMMENDED** are to be interpreted as described in RFC 2119.

### 0.1 The boundary this binds

**The spec's normative force is scoped to the controller boundary** — what
crosses between a kernel and a controller — and **not** to a kernel's internals.
A kernel that hosts controllers in its own process, calling them through its own
language's function calls, satisfies this specification by carrying the same
operations with the same meanings; it is not required to re-express its internals
as messages, and no wording here obliges an existing kernel to change how it
calls a controller it already hosts. What this document fixes is the **set** of
operations, their directions, their payloads and their failures — so that a
controller needing one of them behaves identically whichever kernel and whichever
carrier it meets.

**In scope** — one section per class of transfer:

- `4. Session` — establishing a pairing and scoping every later message to one kernel instance.
- `5. Lifecycle` — the lifecycle entry points that build, start and tear an instance down, and the revertible effects they return.
- `6. Invocation` — dispatch in both directions, and the per-call concerns that ride with it: cancellation, zones, spans, synchronous calls.
- `7. Resolution & schema` — turning what a manifest says into what a controller can use: references, schemas, and compiled values.
- `8. Channels` — flow-controlled byte streams, which is how anything too large or too long-lived to be one payload crosses.
- `9. Host facilities` — what a controller reads from the runtime hosting it: logging, metrics, child manifests, module files, the environment, the sockets a host or a kernel holds.

**Out of scope, deliberately:**

- **The kernel's own module registry.** Module loading, kind and definition
  registration, import wiring, child evaluation contexts and manifest loading
  name no message in this protocol. Those are things a kernel performs natively
  over its own state, and no kernel ever runs inside a controller host — so
  expressing them as messages would oblige a second implementation to drive the
  first kernel's registry over a wire in order to be conformant. Resource lookup
  by name is reachable as dispatch (§6.2) and as reference resolution (§7.1); the
  registry behind it is not.
- **Controller selection.** Which PURL candidate a kind's controller resolves to,
  where its bytes come from, and how they are verified, are the kernel's and the
  artifact spec's (`kernel/specs/module-artifact.md`). The protocol begins once a
  controller has been obtained (§5.1).
- **CEL.** A controller never evaluates a Telo expression. Compiled values are
  kernel-owned and are expanded by asking (§7.4).
- **What a controller does between its entry points.** The protocol says what
  crosses, not how a controller implements the work.

### 0.2 A controller that cannot be hosted

The message set is **closed** at a generation. A controller that needs an
operation this protocol does not name **cannot be hosted**, and a kernel MUST
refuse the pairing rather than degrade it: the refusal is raised at
`Controller.Create` with `ERR_CONTROLLER_HOST_INCOMPATIBLE`, naming the
controller, the kind and the operation. There is no third error code for this —
an incompatible controller and an incompatible peer are the same fact, discovered
at different moments, and a second code would only invite a caller to handle one
and not the other.

### 0.3 Generation `telo-11`

One generation counter covers both carriers, reported in the handshake (§4.1) and
written into a native controller's PURL as `abi=telo-<n>`.

- **Generation `3` is the prior, unspecified shape**: JSON payloads in `TeloBuf`
  buffers across the C ABI, described only by the ABI crate's own layout. This
  specification does **not** retroactively describe it, and a generation `3`
  controller keeps loading exactly as it does today.
- **Generations `4`, `5`, `6`, `7`, `8`, `9` and `10` are withdrawn, and nothing ever
  spoke any of them.** `4` was the first generation this specification defined, and its
  value encoding named the typed frame's millisecond timestamp payload. `5` moved
  the value encoding to `durable-execution.md` §6's typed frame. `6` added the two
  need operations (§7.5). `7` added `Runtime.Run`'s `inputs` carrying `needs`
  (§9.2) and `Throws.DisplayMessage` (§7.6). `8` added `Translations.Lookup`
  (§7.7), its answer carrying the keyed texts of the instance's kind. `9` added
  `Span.Carrier` (§6.5). `10` added `Ref.CoReferrers` (§7.1), the three listener
  messages (§9.4), `Controller.Run`'s `inputs` (§5.2), `TimeZone.Resolve` (§7.8)
  and `Session.Open`'s clock (§4.2). No carrier implemented any of them
  and no artifact could declare one, so each is superseded rather than kept
  readable.
- **Generation `11` is the generation this specification defines.** It is `10`'s
  message set plus the six meter messages (§9.5), `Attempt.Open` / `Attempt.Close`
  (§6.8), `Unit.Open` / `Unit.SetAttributes` / `Unit.Settle` with the context's `unit`
  (§6.9), the `context` of `Log.Write` and `Meter.Record` and `Log.Write`'s
  `eventName` (§9.1, §9.5), `Schema.Synthesized`
  (§7.2), `Ref.Contract` (§7.1), `Declaration.Prepare` / `Declaration.Release`
  with `Declaration.Prepare`'s `standIns`, `Declaration.Kinds`,
  `Declaration.Read` (§7.9),
  `Value.Expand`'s `maxCost` and `cost` (§7.4), the listener
  claim answering who holds the socket, with its datagram form (§9.4),
  `Watch.GenerationChanged` (§9.6), `Runtime.PortsResolved`, `Runtime.Exited`'s `failure`, `Runtime.Run`'s
  `context`, the `isolation` of `Runtime.Run` and `Runtime.Check`,
  `Runtime.PrepareReconcile`, `Runtime.ApplyReconcile`,
  `Runtime.DiscardReconcile`, `Ref.Declaration`'s `target` (§7.1) and
  `Manifest.Read` (§9.2), its zone entry keyed by a `keys` list where `10`'s had one `key`
  (§6.4), with the same value encoding:
  `durable-execution.md` §6's typed frame, whose timestamp payload is RFC 3339
  with a trimmed nanosecond fraction. No carrier speaks it yet, so it grows
  additively until one does. The runtime link between a kernel and a child
  process it started (`kernel/specs/runtime-seam.md`) speaks part of it, and
  freezes nothing: both its ends are always one build of one program. It is the value in
  `sdk/controller-protocol/generation.json`, and every `Session.Hello` a
  conformance vector carries states it.
- **No artifact may declare `abi=telo-11` until the ABI carrier lands.** A
  declaration reaching a kernel that does not implement the carrier MUST be
  refused with `ERR_CONTROLLER_HOST_INCOMPATIBLE`. Until then the ABI crate's
  `TELO_ABI_VERSION` stays `3`, which is what keeps the published `abi=telo-3`
  controller candidates valid: specifying `11` does not retire `3`.

### 0.4 Related specifications

This one says how an operation crosses. What the operation MEANS is owned
elsewhere, and this document does not restate it:
`kernel/specs/revertible-effects.md` (frames, LIFO recovery, disposal),
`kernel/specs/invocation-contract.md` (resolution, binding, default-fill,
validation), `kernel/specs/execution-zones.md` (matching, correlation, the
payload rule), `kernel/specs/logging.md` (the record model, severity, sinks),
`kernel/specs/tracing.md` (spans and their export),
`kernel/specs/durable-execution.md` (the replay contract, and §6's typed frame,
which is this protocol's value encoding). The authoring guide is
`docs/extend/controller-protocol.md`.

## 1. The protocol

### 1.1 What a message is

A **message** is one operation of the controller contract: either a lifecycle
entry point the kernel calls on a controller, or an operation a controller may
ask of the kernel while inside one. The set is the closure of that contract over
the built-in roles — `Telo.Service`, `Telo.Task`, `Telo.Operation`,
`Telo.Component`, `Telo.Provider`, `Telo.Mount`, `Telo.Sink`, `Telo.Callable` —
and the operations
the normative specifications in §0.4 already define, plus the host-provided
facilities a controller reads.

A message is **not** a member of any one language's context interface. That
derivation was considered and rejected: it pins the protocol's generation to a
refactoring history, and it cannot see its own subject — `invoke` is *two*
operations with opposite directions, the kernel calling a controller's entry
point and a controller asking the kernel to dispatch, which a member census sees
as one. They are `Controller.Invoke` and `Dispatch.Invoke` here, and they are
distinct messages.

Each message is named `<Group>.<Operation>` and carries, as data in
`sdk/controller-protocol/messages/<kebab-name>.json`, its `direction`, the `spec`
section it realises, its `request` and `response` schemas, the protocol error
codes it may carry, and whether it is `synchronous` and `reentrant`. That
directory's README states its own contract; this document and that directory are
two halves of one artifact, kept in agreement by
`pnpm run check:controller-protocol`.

### 1.2 The two ends, and the two carriers

**The protocol's two ends are the kernel and the controller.** They are never the
kernel and a host: a host process is a property of one carrier, and the other
carrier has no host process at all. Every message declares its `direction` as
`kernel-to-controller`, `controller-to-kernel` or `either`, read against those
two ends.

Two carriers deliver them:

- **Framed** (§3) — length-prefixed binary frames over a dedicated bidirectional
  channel, never the process's own standard input or output. This is how a kernel
  in one language reaches controllers written in another, and one carrier
  instance serves every kernel instance in a process, which is why a session id
  rides every envelope.
- **ABI** — the C ABI, in process. The same messages, the same payloads,
  delivered through vtable slots rather than frames.

**No message exists on one carrier only.** That is a property of the message set
as a whole, not a per-message field, and it is what makes the ABI's next
generation a carriage of this protocol rather than a second contract. Its proof
is `sdk/controller-protocol/vectors/carrier-equivalence.json` (§11).

### 1.3 What crosses, and what stays

- **Values** cross as **typed frames** — the JSON form defined by
  `kernel/specs/durable-execution.md` §6, already normative in both languages.
  A runtime MUST NOT invent a second value encoding for this protocol. Every
  schema in `messages/` that describes a value describes the frame's decoded
  value, so a `bytes` field is a value of CEL type `bytes` and not a base64
  string a reader has to know to decode. A value of a value type declaring
  `members` crosses tagged with its type's name and its plain encoding's text —
  a `Telo.Url` as `{"$telo":"Telo.Url","value":"<url-text>"}` — so the reader
  holds a URL whose members it reads, never a string; a reader refuses a tag it
  does not know by name, and the tag set needs no generation of its own.
- **Instances** cross by **handle**: a kernel-minted `ResourceInstanceId` and the
  reference identity it was resolved from. Only the id is compared; the reference
  identity is for diagnostics. A handle is valid for the lifetime of the live
  instance and within the session that minted it.
- **Anything carrying code is owned by the side that created it**, and the other
  side holds a handle. A compiled CEL value is kernel-owned and is expanded by
  asking (§7.4). An effect body and the chain it sits in are controller-owned:
  the kernel orders and reverts them by handle and never looks inside one (§5.4).
  A durable run handle does not cross at all — the kernel carries it and never
  calls it, so a second runtime threads a handle it owns rather than
  deserializing one.
- **Streams, standard input and output, and a child manifest's output** cross as
  **flow-controlled channels** (§8), never as one payload.
- **A resolved reference** at a dispatch-only slot is a **proxy** on every carrier,
  in process included; at any other slot it is live where both ends of the
  reference are bound in one realm, and a proxy otherwise. A proxy crossing a
  realm exposes exactly the target's identity and its role's entry points (§7.1).
- **Polyglot debt:** the protocol has no form for an instance inside an
  invocation's answer, so a controller answering references from another language
  waits for one.
- **Errors** cross as structured codes (§10). **Suspension and cancellation are
  distinct signals**, not errors: `ERR_DURABLE_SUSPENDED` and
  `ERR_INVOKE_CANCELLED` are re-raised by anything that catches, on both ends.

### 1.4 Handles, and who releases them

Every handle in this protocol is minted by one side and released by a message the
other side sends, or by the lifetime of something already handled:

| Handle | Minted by | Released by |
| --- | --- | --- |
| session | kernel | `Session.Close` |
| controller | controller | the session |
| instance | kernel | `Controller.Destroy` |
| chain | controller | the frame that executed it |
| effect | kernel | `Effect.Revert` or `Effect.Dispose` |
| inverse | controller | the effect that carries it |
| hold | kernel | `Hold.Release` |
| cancellation source | kernel | `Cancellation.Dispose` |
| span | kernel | `Span.Settle` |
| attempt | kernel | `Attempt.Close` |
| unit of work | kernel | `Unit.Settle` |
| validator | kernel | the instance that compiled it |
| detached task | kernel | `Dispatch.DetachSettle` |
| channel | the opener | `Channel.Close` |
| child run | kernel | `Runtime.Exited` |
| listener | kernel | `Listener.Release` |
| instrument | kernel | the session |
| registration | kernel | `Meter.Unregister` |
| prepared declaration | kernel | `Declaration.Release`, or the teardown of the instance that prepared it |
| declaration | kernel | the session |
| observable callback | controller | the registration that carries it |

A handle a peer does not recognise is a protocol violation, terminal for the
carrier instance (§3.5). A runtime MUST NOT silently ignore one: a stale instance
handle reaching `Controller.Invoke` is a kernel that lost track of a teardown,
and answering it would run work against an instance that no longer exists.

## 2. Message inventory

One row per message, in the lexical order of the file names in
`sdk/controller-protocol/messages/`, compared as UTF-8 bytes.

| Message | Direction | Section | Synchronous | Reentrant |
| --- | --- | --- | --- | --- |
| `Attempt.Close` | `controller-to-kernel` | `6. Invocation` | no | no |
| `Attempt.Open` | `controller-to-kernel` | `6. Invocation` | no | no |
| `Callable.Call` | `kernel-to-controller` | `6. Invocation` | yes | yes |
| `Cancellation.Cancel` | `controller-to-kernel` | `6. Invocation` | no | no |
| `Cancellation.Create` | `controller-to-kernel` | `6. Invocation` | no | no |
| `Cancellation.Dispose` | `controller-to-kernel` | `6. Invocation` | no | no |
| `Cancellation.Signal` | `kernel-to-controller` | `6. Invocation` | no | no |
| `Channel.Close` | `either` | `8. Channels` | no | no |
| `Channel.Credit` | `either` | `8. Channels` | no | no |
| `Channel.Data` | `either` | `8. Channels` | no | no |
| `Channel.Open` | `either` | `8. Channels` | no | no |
| `Clock.Disarm` | `controller-to-kernel` | `9. Host facilities` | no | no |
| `Clock.Fired` | `kernel-to-controller` | `9. Host facilities` | no | no |
| `Clock.Moved` | `kernel-to-controller` | `9. Host facilities` | no | no |
| `Clock.Schedule` | `controller-to-kernel` | `9. Host facilities` | no | no |
| `Controller.Bind` | `kernel-to-controller` | `5. Lifecycle` | no | no |
| `Controller.Create` | `kernel-to-controller` | `5. Lifecycle` | no | yes |
| `Controller.Destroy` | `kernel-to-controller` | `5. Lifecycle` | no | yes |
| `Controller.Init` | `kernel-to-controller` | `5. Lifecycle` | no | yes |
| `Controller.Invoke` | `kernel-to-controller` | `6. Invocation` | no | yes |
| `Controller.Provide` | `kernel-to-controller` | `5. Lifecycle` | no | yes |
| `Controller.Run` | `kernel-to-controller` | `5. Lifecycle` | no | yes |
| `Controller.SinkClose` | `kernel-to-controller` | `5. Lifecycle` | no | no |
| `Controller.SinkFlushSync` | `kernel-to-controller` | `5. Lifecycle` | yes | no |
| `Controller.SinkFlush` | `kernel-to-controller` | `5. Lifecycle` | no | no |
| `Controller.SinkWrite` | `kernel-to-controller` | `5. Lifecycle` | no | no |
| `Controller.Snapshot` | `kernel-to-controller` | `5. Lifecycle` | no | yes |
| `Declaration.Kinds` | `controller-to-kernel` | `7. Resolution & schema` | yes | no |
| `Declaration.Prepare` | `controller-to-kernel` | `7. Resolution & schema` | no | no |
| `Declaration.Read` | `controller-to-kernel` | `7. Resolution & schema` | yes | no |
| `Declaration.Release` | `controller-to-kernel` | `7. Resolution & schema` | no | no |
| `Dispatch.DetachSettle` | `controller-to-kernel` | `6. Invocation` | no | no |
| `Dispatch.Detach` | `controller-to-kernel` | `6. Invocation` | no | no |
| `Dispatch.InvokeResolved` | `controller-to-kernel` | `6. Invocation` | no | yes |
| `Dispatch.Invoke` | `controller-to-kernel` | `6. Invocation` | no | yes |
| `Dispatch.Run` | `controller-to-kernel` | `6. Invocation` | no | yes |
| `Effect.Dispose` | `controller-to-kernel` | `5. Lifecycle` | no | yes |
| `Effect.Perform` | `kernel-to-controller` | `5. Lifecycle` | no | yes |
| `Effect.Register` | `controller-to-kernel` | `5. Lifecycle` | no | no |
| `Effect.Revert` | `kernel-to-controller` | `5. Lifecycle` | no | yes |
| `Effect.Run` | `controller-to-kernel` | `5. Lifecycle` | no | yes |
| `Env.Read` | `controller-to-kernel` | `9. Host facilities` | yes | no |
| `Event.Emit` | `controller-to-kernel` | `5. Lifecycle` | no | no |
| `Hold.Acquire` | `controller-to-kernel` | `5. Lifecycle` | no | no |
| `Hold.Release` | `controller-to-kernel` | `5. Lifecycle` | no | no |
| `Listener.Accept` | `kernel-to-controller` | `9. Host facilities` | no | no |
| `Listener.Claim` | `controller-to-kernel` | `9. Host facilities` | no | no |
| `Listener.Release` | `controller-to-kernel` | `9. Host facilities` | no | no |
| `Log.Drop` | `controller-to-kernel` | `9. Host facilities` | no | no |
| `Log.LevelFor` | `controller-to-kernel` | `9. Host facilities` | yes | no |
| `Log.Threshold` | `kernel-to-controller` | `9. Host facilities` | no | no |
| `Log.Write` | `controller-to-kernel` | `9. Host facilities` | no | no |
| `Manifest.Read` | `kernel-to-controller` | `9. Host facilities` | yes | no |
| `Meter.Create` | `controller-to-kernel` | `9. Host facilities` | yes | no |
| `Meter.Enabled` | `kernel-to-controller` | `9. Host facilities` | no | no |
| `Meter.Observe` | `kernel-to-controller` | `9. Host facilities` | no | yes |
| `Meter.Record` | `controller-to-kernel` | `9. Host facilities` | no | no |
| `Meter.Register` | `controller-to-kernel` | `9. Host facilities` | yes | no |
| `Meter.Unregister` | `controller-to-kernel` | `9. Host facilities` | no | no |
| `Module.ControllerFile` | `controller-to-kernel` | `9. Host facilities` | no | no |
| `Module.File` | `controller-to-kernel` | `9. Host facilities` | no | no |
| `Native.File` | `controller-to-kernel` | `9. Host facilities` | no | no |
| `Need.Resolve` | `controller-to-kernel` | `7. Resolution & schema` | yes | no |
| `Need.Verify` | `controller-to-kernel` | `7. Resolution & schema` | yes | no |
| `Ref.CoReferrers` | `controller-to-kernel` | `7. Resolution & schema` | yes | no |
| `Ref.Contract` | `controller-to-kernel` | `7. Resolution & schema` | yes | no |
| `Ref.Declaration` | `controller-to-kernel` | `7. Resolution & schema` | yes | no |
| `Ref.Ensure` | `controller-to-kernel` | `7. Resolution & schema` | no | no |
| `Ref.Resolve` | `controller-to-kernel` | `7. Resolution & schema` | yes | no |
| `Runtime.ApplyReconcile` | `controller-to-kernel` | `9. Host facilities` | no | yes |
| `Runtime.Cancel` | `controller-to-kernel` | `9. Host facilities` | no | no |
| `Runtime.Check` | `controller-to-kernel` | `9. Host facilities` | no | yes |
| `Runtime.DiscardReconcile` | `controller-to-kernel` | `9. Host facilities` | no | no |
| `Runtime.Exited` | `kernel-to-controller` | `9. Host facilities` | no | no |
| `Runtime.PortsResolved` | `kernel-to-controller` | `9. Host facilities` | no | no |
| `Runtime.PrepareReconcile` | `controller-to-kernel` | `9. Host facilities` | no | yes |
| `Runtime.Run` | `controller-to-kernel` | `9. Host facilities` | no | yes |
| `Runtime.Started` | `kernel-to-controller` | `9. Host facilities` | no | no |
| `Schema.Check` | `controller-to-kernel` | `7. Resolution & schema` | yes | no |
| `Schema.Compile` | `controller-to-kernel` | `7. Resolution & schema` | no | no |
| `Schema.Resolve` | `controller-to-kernel` | `7. Resolution & schema` | yes | no |
| `Schema.Synthesized` | `controller-to-kernel` | `7. Resolution & schema` | yes | no |
| `Schema.Validate` | `controller-to-kernel` | `7. Resolution & schema` | yes | no |
| `Session.Close` | `kernel-to-controller` | `4. Session` | no | yes |
| `Session.Hello` | `kernel-to-controller` | `4. Session` | no | no |
| `Session.Open` | `kernel-to-controller` | `4. Session` | no | no |
| `Span.Carrier` | `controller-to-kernel` | `6. Invocation` | yes | no |
| `Span.Open` | `controller-to-kernel` | `6. Invocation` | no | no |
| `Span.Settle` | `controller-to-kernel` | `6. Invocation` | no | no |
| `Status.Set` | `controller-to-kernel` | `5. Lifecycle` | no | no |
| `Throws.DisplayMessage` | `controller-to-kernel` | `7. Resolution & schema` | yes | no |
| `TimeZone.Resolve` | `controller-to-kernel` | `7. Resolution & schema` | yes | no |
| `Translations.Lookup` | `controller-to-kernel` | `7. Resolution & schema` | yes | no |
| `Unit.Open` | `controller-to-kernel` | `6. Invocation` | no | no |
| `Unit.SetAttributes` | `controller-to-kernel` | `6. Invocation` | yes | no |
| `Unit.Settle` | `controller-to-kernel` | `6. Invocation` | no | no |
| `Value.Decode` | `controller-to-kernel` | `7. Resolution & schema` | yes | no |
| `Value.Expand` | `controller-to-kernel` | `7. Resolution & schema` | yes | yes |
| `Watch.GenerationChanged` | `kernel-to-controller` | `9. Host facilities` | no | no |
| `Zone.Attributes` | `controller-to-kernel` | `6. Invocation` | yes | no |
| `Zone.Close` | `controller-to-kernel` | `6. Invocation` | no | no |
| `Zone.Find` | `controller-to-kernel` | `6. Invocation` | yes | no |
| `Zone.List` | `controller-to-kernel` | `6. Invocation` | yes | no |
| `Zone.Open` | `controller-to-kernel` | `6. Invocation` | no | no |
| `Zone.Require` | `controller-to-kernel` | `6. Invocation` | yes | no |

**Synchronous** means the sender is blocked while the request is outstanding: it
performs no other work and reaches no further state until the response arrives.
**Reentrant** means the responder MAY issue further requests to the sender while
the request is outstanding, and the sender MUST serve them. The two together are
what make a module function reachable from inside an expression the kernel is
evaluating on the controller's behalf (§6.7).

## 3. The framed carrier

Everything in this section is byte-exact, and
`sdk/controller-protocol/vectors/framing.json` carries the rows that assert it.

### 3.1 The frame

A frame is:

```
length      u32, big-endian   bytes that follow this field
class       u8                0x01 message frame, 0x02 data frame
metaLength  u32, big-endian   bytes of the meta region
meta        metaLength bytes  UTF-8
data        the rest          uninterpreted bytes
```

- `length` MUST equal `1 + 4 + metaLength + len(data)`.
- **`MAX_FRAME_LENGTH` is 16777216** (16 MiB), the largest value `length` may
  carry. A reader MUST refuse a frame whose `length` field exceeds it, **before
  reading the body** — a reader that allocates first is a reader a peer can
  exhaust with four bytes.
- A reader MUST refuse a frame whose `metaLength` exceeds `length - 5`, and one
  whose `meta` is not well-formed UTF-8.
- A reader MUST refuse a frame whose `length` is **below 5**. The class byte and
  the four `metaLength` bytes are both mandatory, so no frame is shorter, and
  leaving 1–4 undefined would make the rule above underflow: a reader computing
  `length - 5` in unsigned arithmetic wraps it to an enormous bound, passes its
  own `metaLength` guard and slices past the buffer, so four header bytes are a
  denial of service against an otherwise conforming reader.
- `length` counts bytes and nothing else: there is no padding and no alignment.

Both fields are unsigned and big-endian. Big-endian because a frame header is
read by eye in a hex dump as often as by code, and a width fixed at four bytes
because a varint's own length is a second thing to get right at the one place a
reader has not yet validated anything.

### 3.2 The envelope

The `meta` region is the **typed-frame JSON text**
(`kernel/specs/durable-execution.md` §6) of an object with exactly four members:

- **`id`** — an unsigned integer correlating a request with its response.
- **`session`** — the session the message belongs to, or `null` on
  `Session.Hello`, which precedes every session.
- **`type`** — the message's `name`, exactly as `messages/` spells it.
- **`payload`** — the message body. On a request it is validated against that
  message's `request` schema. On a response it is the `ok` / `error` envelope
  below, and it is the `ok` member — never the envelope around it — that is
  validated against the message's `response` schema.

Each member's spelling is fixed, because two runtimes writing one envelope must
write the same bytes: `id` is a plain JSON number, whole and non-negative;
`session` is a string or `null`; `type` is a string; `payload` is the body, whose
own values are typed frames and may therefore be tagged. The meta's members are in
the typed frame's own canonical order — by key, as `durable-execution.md` §6.2
states — so nothing about how a runtime holds an envelope reaches the bytes.

`session` rides the envelope rather than being implied by the connection because
one carrier instance serves every kernel instance in a process. A frame whose
`session` names no open session is a protocol violation.

**Ids are partitioned by parity**: the kernel end mints **even** ids, the
controller end **odd** ids, unique per carrier instance rather than per session.
A reader therefore knows from a frame's `id` alone whether it holds a request the
peer initiated or a response to something it sent itself, with no fifth envelope
member to keep in agreement. An id MUST NOT be reused while a request bearing it
is outstanding.

A **response** frame carries the requester's `id` and the same `type`, and its
`payload` is an object with exactly one member:

- `ok` — the response body; or
- `error` — `{ "code": "<ERR_*>", "message": "<text>", "data": <value>, "displayMessage": <record>, "inputPointer": "<pointer>", "location": { "kind", "name", "module", "pointer" }, "frames": [ { "kind", "name", "module", "pointer", "position": { "line", "column" } } ], "droppedFramesCount": <integer>, "hostStack": "<text>", "retryable": false }`,
  every member but `code` and `message` optional. `message` is the developer's;
  `displayMessage` is the text a person is shown for the failure, as its record
  (`{ "text", "context", "lang", "computed" }`, the `TextRecord` fragment), whose
  values are `data`. A controller rethrowing a failure it caught carries the
  `displayMessage` it received unchanged, and a kernel attaches a kind's declared
  display message to an error carrying none (`kernel/specs/invocation-contract.md`).
  `inputPointer` is an RFC 6901 pointer into the inputs of the dispatch that
  raised the failure, naming the input it is about. `location` is where in a
  manifest the failure was caused — the calling resource's `kind` and `name`
  (both required), the `module` declaring it and a `pointer` into its
  declaration — attached by the kernel where a failure carrying none leaves a
  dispatch, the pointer joining the dispatch's `inputsAt` (§6.2) and the
  failure's `inputPointer`; the first location attached is kept, and a
  controller rethrowing a failure carries both members unchanged.
  `frames` is the failure's trace (`kernel/specs/invocation-contract.md` §5.5),
  innermost first, each frame `kind` and `name` required and `module`, `pointer`
  and `position` optional; `droppedFramesCount` says how many were cut at the
  bound. A controller rethrowing a failure carries `frames` and
  `droppedFramesCount` unchanged, so the frames below an out-of-process
  controller survive its return. `hostStack` is the host's own stack text; an SDK
  MUST set it when a controller's failure was not a structured refusal (a Rust
  panic, an uncoded throw) and MUST NOT set it for a coded one; a kernel keeps it
  on the failure and writes it as that entry's `host_stack`, whatever the code
  (`kernel/specs/logging.md` §4.2). `retryable`, present only as `false`, says that
  calling again with the same inputs fails the same way
  (`kernel/specs/invocation-contract.md` §4.10): a kernel sets it where the failure
  leaves a dispatch of a kind marking the code so, a controller rethrowing a failure
  carries it unchanged, and a retry loop reading it MUST NOT re-attempt.
  `displayMessage`, `inputPointer`, `location`, `frames`, `droppedFramesCount`,
  `hostStack` and `retryable` are additive members within `telo-11`, which no carrier
  speaks yet.
  An error's `cause` is not carried. **Polyglot debt:** a failure that crossed a carrier
  as `ERR_EXECUTION_FAILED` therefore gives that code as its `error.type`, where the same
  failure in process gives the type of its `cause` (`kernel/specs/tracing.md` §3).

A message whose `response` in `messages/` is `null` is a **notification**: no
response frame is ever sent for it, and a peer that sends one is in violation.

### 3.3 The two frame classes

A **message frame** (`class` `0x01`) MUST carry an empty `data` region. Its whole
content is the envelope.

A **data frame** (`class` `0x02`) MUST carry `type` `"Channel.Data"`, and its
`data` region MUST be exactly `payload.byteLength` bytes long. **`Channel.Data`
is the only data frame.** A reader MUST refuse a data frame whose `type` is
anything else, and one whose `data` length disagrees with `byteLength`.

`Channel.Open`, `Channel.Credit` and `Channel.Close` are ordinary message frames.
Flow control is therefore in the inventory and is vectorable like every other
message, while the chunk itself stays raw: a stream chunk, a controller's
standard-output write and a child manifest's output would otherwise inflate
through base64 inside the typed frame, which is the cost that disqualifies a
line-delimited JSON carrier in the first place.

A `Channel.Data` chunk MUST NOT exceed **8388608** bytes (8 MiB), which leaves a
whole envelope's room under `MAX_FRAME_LENGTH` whatever the message names. A
writer with more to send splits it across frames with consecutive `seq`.

### 3.4 Correlation and reentrancy

Frames of different exchanges interleave freely on the one connection, correlated
by `id`. **A reader MUST NOT block on dispatch**: it MUST read the next frame
while a handler it started is still running, so a `Callable.Call` arriving while
a `Value.Expand` is outstanding is served rather than deadlocking against it.
That is not an optimisation — it is the only reason a synchronous, blocking
request is representable at all, and §6.7 depends on it.

Ordering is guaranteed **per channel** (§8) and nowhere else. Two requests sent
back to back may be answered in either order, and a runtime that needs ordering
between two operations sequences them itself.

### 3.5 A refused frame is terminal

A frame a reader refuses — a length over the maximum, a truncated prefix, meta
that is not the typed frame of an envelope, an unknown `type`, a payload its
message's schema rejects, a `Channel.Data` whose `byteLength` disagrees with the
frame, an id or a session that names nothing — is **terminal for that carrier
instance**.

A terminal carrier instance records its cause **once**: every call in flight on
it, and every later call into it, MUST fail with that cause's code. The cause is
decided by which end refused and what the kernel observed:

- **The kernel refuses** a frame or message, on either carrier: the cause is
  `ERR_CONTROLLER_PROTOCOL_VIOLATION`. On the **framed** carrier the kernel MUST
  close the connection and end the host. On the **ABI** carrier the kernel MUST
  mark the controller unusable and MUST NOT make any further call into it.
- **A controller on the ABI carrier refuses** a message — a request the kernel
  sent it, a notification, or the kernel's response to a request of its own — on
  whichever thread, and whether or not a kernel call is in progress. There is no
  process to exit and no connection to close, so the ABI carrier's host table
  carries a `refuse` slot in their place. The controller MUST call `refuse` with
  its own account of the refusal as UTF-8 text when it refuses, before it returns
  from the call that carried the refused message, if there is one. The kernel
  records `ERR_CONTROLLER_PROTOCOL_VIOLATION` as the cause, with that account as
  its message, and treats the instance as terminal as above. Where the refused
  message was a request carrying a response, the refusal MUST also return to the
  kernel as the error of that call, with `ERR_CONTROLLER_PROTOCOL_VIOLATION`.
  After calling `refuse` the controller MUST NOT make any further call into the
  kernel on that carrier instance, and the kernel MUST fail any such call with
  the recorded cause. `refuse` MUST be callable from any thread and MUST NOT
  block on dispatch. A call after the cause is recorded does not replace it.
  `refuse` is not a message: it is the ABI carrier's counterpart of closing the
  connection, and it carries nothing the message set names.
- **A controller host on the framed carrier refuses** a frame: the host MUST close
  the connection. The kernel observes only the host disappearing, so the cause is
  `ERR_CONTROLLER_HOST_EXITED`; the host's own account of why reaches the
  kernel's stderr through its forwarded output (§3.6). Naming the real cause
  would need a refusal message, which is a generation change, and the kernel
  reports what it observed.

Whichever end refused, a framed host whose carrier instance is terminal is
**never restarted silently**: a kernel that restarts it would hand back a
controller with none of the state the failed calls assumed.

**A carrier instance becomes terminal only through a carrier event** — the
kernel's own refusal, a framed host's connection closing, or an ABI controller's
`refuse` — and never through a code a response carried. A controller propagates
`ERR_CONTROLLER_PROTOCOL_VIOLATION` legitimately, as the error of a dispatch into
another carrier instance that is terminal, and a kernel that read the code as a
refusal would end every carrier instance that ever called into a broken one.

A runtime MUST NOT attempt to resynchronise a stream after a refused frame. The
length prefix makes the next frame's boundary computable, which is precisely what
makes "skip it and carry on" look reasonable — and it is not: a peer that sent
one frame this protocol does not permit has already disagreed about the contract,
and every later frame from it is a guess.

### 3.6 The carrier process's own output, and a controller's

These are two different things, and conflating them is the obvious implementer
error:

- **The host process's own stdout and stderr** — whatever the process writes for
  its own reasons, including a runtime's own crash dumps — is **forwarded
  unchanged** by the kernel that started it, to the kernel's own stdout and
  stderr. It is not framed, not attributed to any resource, and carries no
  session.
- **A controller's `stdin`, `stdout` and `stderr`** are three **well-known
  channels** over §8's primitive, opened per instance with the `purpose` values
  `stdin`, `stdout` and `stderr`. They belong to a session and a resource; they
  are flow-controlled; and they are what a module writing to standard output as
  *data* uses. Writing diagnostics there is forbidden — that is `Log.Write` (§9.1).

**The protocol MUST NOT be carried over the process's own standard streams.** A
dedicated channel is what keeps the two apart: a controller's incidental
`println!` would otherwise corrupt the frame stream.

## 4. Session

### 4.1 `Session.Hello`

The first message on a carrier instance, before any session exists. The kernel
end states the generation it speaks and its own identity; the controller end
answers with the generation it speaks and its own — its telo version, and the
name and version of the runtime it runs on.

A generation mismatch MUST be refused with `ERR_CONTROLLER_HOST_INCOMPATIBLE`,
naming both generations. So a handshake's `generation` admits every generation
from `4`, the first that defines this message, with no upper bound, and no
generation change narrows it: a peer stating a generation this end does not
speak has sent a valid handshake, and is refused as a mismatch, never as a
refused message (§3.5). A runtime MUST NOT negotiate down to an older
generation: a generation is a complete message set, and half of one is not a
protocol.

### 4.2 `Session.Open` and `Session.Close`

`Session.Open` mints a session for one kernel instance; every later envelope on
that instance's behalf carries its id. `Session.Close` ends it — by then every
instance created in it has been destroyed and every frame unwound, so the
controller end is releasing bookkeeping rather than running work. It is
`reentrant` all the same, because an inverse that runs late may still reach back.

A kernel MUST NOT reuse a session id within a carrier instance, and a controller
end MUST refuse an `Session.Open` naming one already open.

**A session carries its clock.** `Session.Open`'s required `clock` has one of two
modes, the same two as `Runtime.Run`'s `context.clock` (§9.2), and the mode is fixed
for the session's life, a reconciliation included:

- `host` — `offsetMs` is the kernel instance's clock minus the host's real time, in
  whole milliseconds: `0` unless a host shifted it (`TELO_HOST_CLOCK_START`), and the
  parent's for a child manifest started without a start of its own. The controller
  end answers the controller's current instant as its own host's real time plus that
  offset, and reads an absolute deadline it sends on the same clock.
- `served` — the kernel's clock is not a function of real time (a stepped clock).
  `now` and `monotonicNow` are the kernel's readings when it opens the session, and
  from then on the kernel serves the clock with the four `Clock.*` messages (§9.2),
  scoped by the envelope's session.

Either way the host's real time, not the session's, is what the controller's logs and
spans record, while a measurement sent over `Meter.Record` is stamped by the kernel on
the session's clock.

**A session is one kernel instance for that instance's whole life.** A kernel
opens exactly one, keeps it across a reconciliation, and closes it only at its
own teardown; a child manifest is a kernel instance of its own and so a session
of its own (§9.2). A controller therefore keys in-process state that every
resource of one application must share by its session id — the SDKs surface it
as the resource context's kernel instance id — and never holds such state
per carrier instance or per process, since one carrier instance serves every
kernel instance in a process.

## 5. Lifecycle

This section carries the lifecycle entry points that build, start and tear an
instance down, and the revertible effects they return. What the lifecycle MEANS —
that `init()` allocates and `run()` performs the observable I/O (a
`Telo.Provider`, having no `run()`, acquires in `init()`), that frames open per
lifecycle entry and unwind LIFO — is `kernel/specs/revertible-effects.md`'s.

### 5.1 Binding and creating

`Controller.Bind` obtains the controller a kind names and learns two things: the
**entry points** it implements, and the controller-to-kernel operations it
**requires**. The second is what §0.2's refusal is decided on. Selecting the
candidate and fetching its bytes happen before this message and are not part of
the protocol.

**Dispatch is nominal.** Each built-in role declares an `entryPoint` — `invoke`
(`Telo.Operation`, `Telo.Component`), `run` (`Telo.Task`), `start` (`Telo.Service`), `provide`
(`Telo.Provider`), `call` (`Telo.Callable`), `write` (`Telo.Sink`), `mount`
(`Telo.Mount`) or `none` (`Telo.Type`, `Telo.Template`, never entered) — and the
kernel enters a kind only
through that of the role its `extends:` chain reaches. A method a controller
exposes beyond it MUST NOT be called. A controller that does not implement its
role's entry point MUST be refused at creation with
`ERR_CONTROLLER_ENTRY_POINT_MISSING`. A kernel that does not host a role MUST
refuse it with `ERR_ROLE_UNSUPPORTED`. The entry point says only how a kind is
entered; where it may stand is decided by kind: a `Telo.Component` is entered as
an operation is, and stands only at a slot naming it, never at a step or a boot
target, and a template body's dispatch key takes the kinds its role's roster
entry lists for it (`dispatchTargets`).

| `entryPoint` | method | required at creation | takes caller arguments | answers |
|---|---|---|---|---|
| `invoke` | `invoke(inputs)` | yes | yes | yes |
| `run` | `run()` | yes | no — its input contract applied to `{}` | no |
| `start` | `run()`, started at most once per kernel by a boot entry | yes | no | no |
| `provide` | `provide()` | only when the kind declares an `outputType` (nearest along `extends`) | no | yes |
| `call` | `call(args)` | yes | yes | yes |
| `write` | `write(record)` | yes | the record | no |
| `mount` | none: the service holding it registers it | no | — | no |
| `none` | — | no | — | — |

A call (a step, a slot's dispatch) enters an operation through `invoke` and a
task through `run`; a call passing arguments to a task MUST be refused with
`ERR_REFERENCE_KIND_MISMATCH`, never dropped, and a task answers its caller
`null`. A boot entry runs a task, starts a service, and invokes an operation once
with `{}`, discarding its answer.

`Controller.Create` builds one instance. Its request carries the resource's own
manifest document as a typed frame, the handle the kernel minted for the
instance, the owner prefix a controller composes sub-resource ids under, the
identity of the module that declared the resource and of the module that declares
the controller, and the resolved invocation contract. For a native
`Telo.Callable`, every reference at a slot whose every use is `dependency` is
carried in the manifest as the referent's configuration — what the referent's own
controller received, without `kind` and `metadata`, references inside it carried
the same way — never as a handle. Its response narrows the
bound entry points to what this instance actually carries, and — for a
`Telo.Sink` — reports the sink's identity, its fan-out level and whether it can
be drained synchronously, which the kernel needs before it may write to it.

Two members of that exchange are about how the controller was reached and when it
is released. **`entryUrl`** is the location the kernel selected the controller's
code from; selection happened before the protocol began (§0.1), so the controller
end cannot re-derive it, and a host that must load the same code again is told
rather than left to guess. **`teardownPriority`** answers what the teardown
cascade cannot infer: resources unwind in **ascending** priority as a hard tier,
and absence means `0`. It is a tier rather than an ordering edge because it states
an edge nothing captured — a log sink is reached through `Log.Write` and no
reference slot, so no walk of the manifest finds what will log on the way down,
and a sink therefore reports a HIGH value so that everything able to log has
already unwound. Within a tier the order is the cascade's own, which
`kernel/specs/revertible-effects.md` names as the counterpart to the per-resource
frame order it defines.

A controller MUST NOT perform observable I/O in `Controller.Create` or
`Controller.Init`, with one exception: a `Telo.Provider`, which has no
`Controller.Run`, MAY acquire external resources in `Controller.Init` when each
acquisition is an effect whose inverse releases it completely. The protocol
cannot enforce either, and states them because a runtime's retry semantics rest
on them: a failed `init` unwinds and **discards the instance**, so a retry sends
a fresh `Controller.Create`.

### 5.2 Snapshot, run, provide, destroy

- `Controller.Snapshot` reads **configured** state — what the resource was
  declared with, as the kernel republishes it. Observed state is pushed instead
  (§5.5).
- `Controller.Run` starts a `Telo.Service` or runs a `Telo.Task`. It carries
  an invocation context, so a boot run cancelled by a signal reaches the
  controller's own cancellation token, and — exactly when the instance has an
  input contract — `inputs`: that contract applied to the empty call, defaults
  filled and validated (`kernel/specs/invocation-contract.md` §3.2). A
  controller that ignores the member keeps working.
- `Controller.Provide` reads a `Telo.Provider`'s value.
- `Controller.Destroy` releases the instance, after every frame has unwound.

A `Telo.Mount` declares **no entry point of its own**: it is reached by whichever
service mounts it, through `Ref.Resolve` (§7.1) and the target kind's own entry
points. A `Telo.Type` has no runtime instance at all and names nothing here.

### 5.3 Sinks

A `Telo.Sink` is written to **directly**, never through a dispatch:
`Controller.SinkWrite` per record — a log record, a span record, or a metric
sink's batch (`kernel/specs/metrics.md` §5.1) — `Controller.SinkFlush` to drain,
`Controller.SinkFlushSync` to drain before returning, `Controller.SinkClose` at
teardown. Per-record dispatch would be far too slow for a logging hot path and
would emit telemetry from inside the telemetry path.

`Controller.SinkWrite` is a **notification**: a sink MUST NOT fail a write back
to the runtime. A sink failure is counted out of band (`Log.Drop`, §9.1) and
never propagated to whatever was being logged.

`Controller.SinkFlushSync` is **synchronous**: the kernel is blocked while it is
outstanding, and it is a no-op at a sink that reported `syncFlushable: false`. It
is one of exactly two synchronous `kernel-to-controller` messages, the other
being `Callable.Call` (§6.7); a runtime that treats either as fire-and-return
breaks the other end's contract — here the kernel returns from teardown before
the records are durable, there §3.4's reader deadlocks. Synchronous flush is a
sink property, not a runtime guarantee: a kernel MUST NOT block on a sink that
cannot be drained synchronously — on a single-threaded runtime that is a deadlock
rather than durability.

### 5.4 Effects

**`init()` and `run()` RETURN what undoes them**, and a runtime provides no
`teardown()`. Across this boundary the chain is **controller-owned** — each step's
body and each inverse is a closure only its author can run — so the kernel holds
handles and drives them:

1. `Controller.Init` / `Controller.Run` answer with a **chain**: an id the
   controller minted and one entry per step, in order, carrying only the step's
   `reason`. The chain is lazy; nothing has run.
2. The kernel executes it step by step with `Effect.Perform`, threading each
   step's `result` into the next step's `input`. The kernel MUST NOT retain or
   interpret a result beyond that.
3. As the body produces each inverse, the controller sends `Effect.Register` —
   the reason, and its own handle for the inverse — and receives the effect's
   kernel id. **Registration is pushed as it happens, not returned at the end**,
   which is exactly what makes the iterator body form work: a body that fails
   between allocations has already registered the completed ones, and the
   frame unwinds precisely what happened.
4. At teardown the kernel sends `Effect.Revert` per registered effect, LIFO within
   a frame, innermost frame first. It never looks inside an inverse.
5. `Effect.Dispose` is the controller asking for one effect's inverse to run now
   and leave its frame — idempotent, unordered and never cascading. A refusing
   inverse is raised to the caller here, unlike at teardown, because a disposal
   has one.
6. `Effect.Run` is the imperative door: execute a chain in place against the
   resource's current frame, for an allocation whose lifetime is an *operation*
   rather than the resource. While it is outstanding the kernel is sending
   `Effect.Perform` back, which is why both are reentrant.

A chain id is minted by the controller end and is unique within its instance. An
inverse handle is likewise the controller's.

### 5.5 Holds, status, events

`Hold.Acquire` holds the kernel open; the application exits at zero holds. The
kernel registers **nothing** for a hold: which frame owns it is a fact only the
caller has, so the caller places `Hold.Release` in a chain itself. Registering at
acquisition would put every hold on whichever frame happened to be open and would
double-register wherever a caller also states it.

`Status.Set` publishes **observed** state: it replaces rather than merges, is
sticky until teardown, is validated against the kind's `status:` block — a kind
declaring none is refused with `ERR_OBSERVED_STATE_UNDECLARED` whenever it
reports — and is illegal before the resource has started. A resource starts
when the kernel first dispatches it — `Controller.Run`, or `Controller.Invoke`,
sent only after the start is recorded — except a `Telo.Provider`, which reports
from `Controller.Init` onward (the role's `observedState`: `dispatch` or `init`;
a role whose `observedState` is `none` — `Telo.Mount`, `Telo.Sink`,
`Telo.Type`, `Telo.Callable` — may not declare `status:`). A report made during
`Controller.Init` is published when `init` returns and discarded with the
attempt when it fails or defers, so a provider's reading is readable wherever a
value resolves at startup.

`Event.Emit` puts a lifecycle or debug event on the kernel's event bus. A runtime
MUST NOT emit one per effect; recovery failures surface through the resource's
logger and the aggregate error instead.

## 6. Invocation

### 6.1 The two directions

`Controller.Invoke` is the kernel calling a `Telo.Operation`'s entry point. By the
time it is sent, inputs have been validated against the resolved `inputType`; the
result is validated against `outputType` on the way back. Neither validation is
the controller's, and a controller MUST NOT assume it can skip its own checks
because of them — a kind that declares no contract is validated against nothing.

`Dispatch.Invoke` is a controller asking the kernel to dispatch by name;
`Dispatch.InvokeResolved` does the same at an instance the caller already
resolved, so the invocation keeps the target's identity for tracing and error
wrapping. `Dispatch.Run` runs a `Telo.Task` or starts a `Telo.Service` by
name.

**Every dispatch crosses back to the kernel.** A controller holding a live
instance MUST NOT call its entry point directly and escape the chokepoint: the
invocation contract, execution zones, tracing, observed state and durable
journaling all hang off it, and a dispatch that bypasses it is silently outside
all five.

### 6.2 The invocation context

Every dispatch carries a context: the cancellation source it is scoped to, the
invocation and parent invocation ids, the trace id, the open zone stack and the
durable step path. A `Dispatch.Invoke` / `Dispatch.InvokeResolved` context may
also carry `inputsAt`, an RFC 6901 pointer to where the calling resource's
declaration writes this call's inputs (`/steps/1/inputs`). It belongs to that
one dispatch: the kernel reads it there and hands the target a context without
it, so it never reaches a nested dispatch (§3.2's `location`). It may likewise
carry `calledAt`, an RFC 6901 pointer to where the calling resource's declaration
makes this call (`/steps/1`, `/targets/0`), handled exactly as `inputsAt` is — read
at that one dispatch, never inherited — and the pointer of the caller's frame in
the failure's trace (`kernel/specs/invocation-contract.md` §5.5). `calledAt` is an
additive member within `telo-11`. Every context may also carry `owner`, the opaque
id the kernel minted for the dispatch the context belongs to (`kernel/specs/invocation-contract.md`,
"Held streams"). Unlike `inputsAt` it is inherited: the kernel replaces it at every
dispatch it hands a controller, and a controller forwards it unchanged on every
callback dispatch it issues under that context, which is what makes what the callback
returns owned by that dispatch. A context the kernel cannot match to a live owner —
an id it never minted or one whose dispatch has ended — counts as closed: a held
stream registered with it is cancelled at once. `owner` is an additive member within
`telo-11`. So is `attempt`, the id of the attempt the context runs under (§6.8),
inherited as `owner` is, and `unit`, the unit of work it is part of (§6.9), inherited
the same way; a kernel reads `unit` from the context a dispatch carries and MUST NOT
fill it in from any other. One member of the in-process context deliberately does **not**
cross: the durable run handle, which is a live object with methods. The kernel is
a pure conduit for it — it carries it and never calls it — so a second runtime
threads a handle it owns rather than deserializing this one.

### 6.3 Cancellation

`Cancellation.Create` mints a writable source for a trigger to own, and the context
it answers carries a root `owner`: it owns until the source is disposed (completed)
or cancelled (abandoned), so an inbound transport mints one per unit of inbound work;
`Cancellation.Cancel` cancels it, or arms it to trip at an absolute instant (a
deadline is not a separate concept) — `atEpochMs`, Unix-epoch milliseconds on the
SESSION's clock (§4.2), the clock the controller's own current instant is read on, which
the kernel arms on that clock rather than turning it into a delay of real time;
`Cancellation.Dispose` releases a pending
deadline and its subscribers without cancelling.

`Cancellation.Signal` is the kernel **pushing** a cancellation to a controller
that observes the token. A token is polled between units of work, so a round trip
per poll would put the carrier inside every loop; the controller end keeps a local
mirror, seeded from the context it was handed and updated by this notification,
and answers its own polls from it. A cancelled token raises
`ERR_INVOKE_CANCELLED`, which is a **signal**: anything that catches rethrows it.

### 6.4 Zones

`Zone.Open` opens the zone a resource's slot declares and returns the derived
context plus the minted entry — the providing kind, the provider's handle and
`keys`, the handles the zone is keyed on in order (the correlation key, then each
resource its kind enlists); `Zone.Close` ends that region with an outcome. A
scope on the controller's side becomes a pair here because the carrier cannot see
an async boundary the controller crossed — the controller is responsible for
sending `Zone.Close` on every path out of the region, its own failure path
included.

`Zone.Require` and `Zone.Find` name the requiring field, or no field for the
requirement at the kind's schema root. They are the same lookup with different failure modes —
a refusal with `ERR_ZONE_REQUIRED`, and absence as a valid answer — and are two
messages for that reason. `Zone.List` answers the undeclared case: every ambient
zone whose `keys` hold an instance the caller holds. `Zone.Attributes` returns what
each open zone DECLARES about its contents, from the closed vocabulary in
`sdk/zone-attributes/`, each value being the author's own reason.

All four resolve against kind schemas and annotations the kernel holds, which is
why they are kernel round trips rather than reads off the context the controller
already has. All four are synchronous: a controller asks them to decide what to
do next.

### 6.5 Spans

`Span.Open` opens a trace span at an inbound boundary and returns the child
context to thread into the handler; `Span.Settle` closes it with an outcome.
`parked` is its own outcome and not a flavour of failure — a suspended invocation
neither succeeded nor failed.

A kernel with tracing off MUST still answer `Span.Open`, returning the base
context unchanged, so a controller has one code path whether or not a sink is
attached.

`Span.Carrier` answers the span a context carries — `base`, else the ambient
context of the call being served — as W3C Trace Context headers, for work a
controller records now and continues later or elsewhere (a stored message, an
outbound request). The `traceparent` names the span by the id its exported record
carries (`tracing.md` §3), so `Span.Open` with that carrier as `inbound` opens a
child of it, in its trace; `tracestate` is present when the trace continued an
upstream one that sent it. With tracing off, or no span current, the answer holds
no `carrier`.

### 6.6 Detached work

`Dispatch.Detach` opens a detached task: the caller's cancellation and trace scope
are replaced with the uncancellable root, so request teardown cannot abort the
work, it does not nest under the request's trace and it is in no unit of work (§6.9). The task is tracked against
the resource and drained, under a bound, when the resource tears down.
`Dispatch.DetachSettle` reports that it ended. A failure goes to the event bus —
there is no caller to raise it to — and either way the drain stops waiting.

**A drain is not an inverse**: it waits for in-flight work and then abandons it,
where an inverse either succeeds or refuses, so it is not an effect and does not
unwind on a frame.

### 6.7 Callables, and reentrancy

`Callable.Call` is the kernel calling a `Telo.Callable` synchronously, with its
arguments as a typed frame keyed by parameter name. It is **synchronous** and
**kernel-to-controller** — one of exactly two, the other being
`Controller.SinkFlushSync` (§5.3) — and it is the one of the two that makes §3.4
forbid a reader to block on dispatch, because the controller end must serve it
while blocked on a request of its own.

The shape it exists for: a controller sends `Value.Expand` (§7.4) and blocks; the
kernel evaluates the expression and reaches a module function whose controller
lives at the very end that is blocked; the kernel sends `Callable.Call` on the
same carrier instance, and the controller end **MUST serve it** while its own
request is outstanding. A runtime that serialises its reads deadlocks here, and
nothing in a manifest shows why.

A `Telo.Callable`'s `call` is synchronous by contract: a controller MUST NOT make
it await anything, and a runtime MUST NOT make `Callable.Call` a door back into
asynchronous work.

### 6.8 Attempts

A controller running a retry loop of its own opens one attempt per try, so it
learns whether anything under the try may have taken effect
(`kernel/specs/invocation-contract.md` §4.10).

- `Attempt.Open` mints an attempt and answers its id with the context to dispatch
  it with: the one sent, else the uncancellable root, carrying the id as `attempt`.
  A `context` that already carries an attempt makes that one the enclosing attempt.
- A controller forwards `attempt` by forwarding its context, on every callback
  dispatch it issues under it. The kernel writes the record at its own dispatch
  chokepoint, so the record itself never crosses. The context `Zone.Open` answers
  may carry another `attempt` than the one it was sent: what a guard's slot
  dispatches is written under one of its own, which the kernel alone takes back.
- `Attempt.Close` ends the attempt and answers `repeatable`, with `blockedBy` — the
  first call that may have taken effect — when it is false; a call still running
  counts. The controller MUST send it on every path out of the try, and MUST NOT
  re-attempt one answered `repeatable: false`.

A dispatch carrying a closed attempt is written into the enclosing attempts still
open and nowhere else. An id the kernel never minted is an unrecognised handle
(§1.4).

**Polyglot debt.** No carrier speaks these messages yet, and neither `sdk/rust` nor
`kernel/rust` has an attempt record: a Rust controller running a retry loop of its
own cannot declare that it stops for one (`honorsRetryable`).

### 6.9 Units of work

A unit of work is one piece of work an inbound transport receives — a request, a
message, a tick (`kernel/specs/logging.md` §7.6, which owns what follows from it, and
`kernel/specs/tracing.md` §2.1, which says who must open one).

- `Unit.Open` opens one for `ref` and answers its id with the context to dispatch the
  unit's work on: a root context (`execution-zones.md` §7) over `cancellation`, carrying
  `unit` and, with tracing on, the unit's span, which `inbound` parents as
  `Span.Open`'s does (§6.5). It takes no base context. Without `cancellation` the
  context is the uncancellable root's.
- `Unit.SetAttributes` merges attributes into the unit `context` is in, each redacted as
  a log record of `instance` is. A context in no open unit makes it do nothing.
  `error.type` and every name under `telo.` are refused with `ERR_INVALID_VALUE`.
- `Unit.Settle` ends it with an outcome, the settle's attributes, the deciding `error`
  and the `completionRecord` the transport writes, `null` when its own level setting
  quiets it. It is accepted only from the instance that opened the unit: `unit` names
  no unit of any other, which is an unrecognised handle (§1.4). A second settle does
  nothing.

A `unit` in a context is an identity, not a handle: one that settled is a unit nothing
can be added to any more, and never a violation. All three messages are additive within
`telo-11`.

## 7. Resolution & schema

### 7.1 References

`Ref.Resolve` turns a reference slot's value — a reference sentinel, an inline
definition, or a normalized kind/name pair — into a live instance. `expects`
names the contract the slot wants, so a mis-wire says what was missing rather
than what was found.

The response reports whether the instance is **local** and lists the entry points
reachable through it. Where the target's controller is bound in the same carrier
instance and the same realm, a runtime MAY hand over the live object, except at a
dispatch-only slot (below); otherwise the handle is a **proxy** exposing exactly
those entry points and nothing else. A proxy crossing a realm MUST NOT expose a
controller's own methods beyond its kind's role entry points: a controller reaching
into another's private surface is a coupling the realm boundary is there to
prevent.

**At a dispatch-only slot — one whose every `use` member, in every case of a case
map, is `call`, `detached`, `trigger.inbound` or `trigger.consumer` — the holder
is handed the proxy on every carrier, in process included, in every run.** It
exposes the target's reference identity and its role's entry points, and each
dispatch resolves the live instance at that moment, so a runtime may replace the
instance behind it. On every carrier, a dispatch — or any other use — of a proxy
whose instance the runtime has withdrawn and not replaced yet is
`ERR_INVOKE_CANCELLED`, raised at once: it never waits for the replacement, and
is never `ERR_RESOURCE_NOT_FOUND`. A replaced instance still serving a dispatch
goes on reaching, through the proxies it holds, the instances replaced with it.
Within one kernel:

- one live instance has **one** proxy, whichever slots and holders it is placed
  in, so a holder may compare two or key by one;
- **in process**, any other member — read, tested, enumerated or written — behaves
  as it does on the live instance, a method running on that instance. The runtime
  records each such member once per proxy, for as long as the proxy stands for that
  instance, and treats the target as a dependency of **every** holder handed the
  proxy, since a proxy held at several slots cannot tell which one a read went
  through. A boot sequence is handed a proxy no controller holds. The first use of
  a member writes one log record at `debug`, `telo.ref.use_undeclared`, naming the
  member, each slot the proxy was placed in as the holder's kind and the slot, and
  `dependency` as what the slot's `use` lacks;
- **across a realm**, the proxy exposes nothing beyond its identity and entry
  points;
- what a language asks of any value without knowing it is a resource — whether it
  is a promise, how it is converted to text or written as JSON, an entry point the
  target lacks — is answered and never recorded;
- a reference the kernel is handed back (`Dispatch.*`, a zone's holder, a
  co-referrer's target) MAY be the proxy, and means the instance behind it.

A slot whose `use` includes `dependency`, and one declaring no `use`, is not
dispatch-only. What a controller's code reads is invisible to static analysis, so
an undeclared read is found only by running it, and is no error.

`Ref.Ensure` is the inverse operation: a slot value in, a reference out,
registering an inline definition into the declaring module's scope on the way. It
is a separate message from `Ref.Resolve` — the two have different failure modes,
and a controller that wants the target's identity for a dispatch wants this one.

`Ref.CoReferrers` names a reference slot of the asking instance's own kind that
declares `callsCoReferrers: { kind, slot }` by a JSON Pointer into its manifest
(`/event`), and answers the **co-referrers** of the declaration the slot names:
every module-scope declaration of `kind`, or of a kind extending it, whose
reference slot at `slot` names that same declaration in the same module instance
— the asking instance itself excluded, a template instance's body entries
included. Each crosses as a `Ref.Resolve` answer does: its handle, the entry
points reachable through it, and whether it is the live object. A declaration in
an execution scope is never one: it exists only while its scope runs, and a
runtime refuses it before the scope's holder initializes
(`ERR_CO_REFERRER_SCOPED`). Any other pointer is `ERR_REF_UNRESOLVED`, naming it.

**The co-referrers are in application load order**: the root module instance,
then its imports depth-first in `imports:` order — a `shared` library, one
instance however many imports reach it, at its first reach — and within one
instance in the order its documents are read, the body entries of each template
instance after them, a `!for-each` family in family order. The order is fixed
per application, the same for every request about one target, and both kernels
answer the same one.

The answer is read when the request is made, from an index a runtime builds once
the application has initialized and again after each reconciliation — never
fixed when the asking instance is created, so the asking instance is ordered
after none of its co-referrers and a reconciliation that adds one reaches the
next request. Asked before the application has initialized, the request is
`ERR_LOCAL_REF_PENDING`; asked while a reconciliation has withdrawn the index to
rebuild it, it is `ERR_INVOKE_CANCELLED`, as a dispatch to a target the
reconciliation unwound is. What the
caller does with the co-referrers — dispatching each through
`Dispatch.InvokeResolved`, in order, and what it does with a failure — is the
calling kind's own.

`Ref.Contract` answers what a process holding no registry needs to judge a slot
against a target: the kind, the role and the contract of the declaration a
self-relative JSON Pointer into the asking instance's declaration reaches —
ending at a reference slot of its own kind or, through one, of a declaration it
reaches (`/evaluator/sources/metrics`) — as static analysis reads them. `kind`
is canonical; `inputType` is the target's own, else its kind's nearest along
`extends`; `outputType` is read the same way, else the key set its value slot
implies; each is absent when nothing declares one. Each schema is
**self-contained** — every named shape it reaches held under its own `$defs`,
each reference to one made a local pointer — and the whole answer is plain
JSON, so one process may store it and another, running other code, judge a
stored declaration against it (§7.9's `standIns`). A pointer reaching no
declaration is `ERR_REF_UNRESOLVED`; one that is no JSON Pointer, or ends where
no reference slot is, `ERR_INVALID_VALUE`.

`Ref.Declaration` reads the manifest a name was DECLARED with, resolved in the
context that owns the asking resource. A declaration is readable whether or not
the target has been constructed, which is what lets a slot wanting a fact about
its target avoid an ordering edge — and what lets a resource read a slot pointing
at itself. A reference read off an answer means what it means where it was
WRITTEN, so each answer carries a `declaration` handle, and a request naming one
as `holder` is resolved in the context that declared that answer — its own names
and its own imports' aliases, whichever module asks. A `holder` that names no
answer is `ERR_REF_UNRESOLVED`. `holder` and `declaration` are additive members
within `telo-11`.

A `declaration` handle names the declaration, not the answer: every answer about one declaration carries the same handle for the session, whether or not its resource has been created, and two declarations never share one — the entries of two template instances, two isolated imports or two scope runs are different declarations. A request naming a live instance as `target` instead of a `name` is answered the handle of the declaration that instance was created from — an inheriting resource's own, never the configuration its parent was built from — and no `manifest`. An instance created from no declaration is `ERR_REF_UNRESOLVED`. `target` is an additive member within `telo-11`. A request carries exactly one of `name` and `target`; `alias` and `holder` only beside `name`.

A reference site whose every slot is `use: schema` — in every case of a case
map — is a **declaration read**: a runtime MUST NOT substitute an instance there
and MUST NOT defer the holder on its target. The holder receives the resolved
reference and reads through it with `Ref.Declaration` and `Schema.Resolve`.

### 7.2 Schemas

`Schema.Validate` validates a value against an author-written schema through the
runtime's own engine, so its formats and `x-telo-*` keywords apply and one
process never holds two disagreeing validators. `Schema.Compile` compiles once
and `Schema.Check` validates per invocation against the result — the shape a
controller with a per-request schema wants. A compiled validator lives as long as
the instance that compiled it.

`Schema.Resolve` resolves a named type reference to its schema, in the scope of
the module that WROTE the name — never to whichever loaded module registered a
type of the same name. The answer is the type's effective shape, its `extends`
parents folded, and it is answered ORDER-FREE: from the type's declaration when
the type has not been created yet, by the same fold, so a declaration read never
waits for the shape it names.

`Schema.Synthesized` answers the JSON Schema the value at a JSON Pointer into the
asking instance's own declaration stands for under its kind's
`x-telo-synthesized-schema` — what a query's result holds, computed from the
query's tree by the reader static analysis uses — or nothing where no node
synthesizes there. A pointer that is no JSON Pointer is `ERR_INVALID_VALUE`.

`Schema.Check` answers with a verdict and its issues; `Schema.Validate` raises
`ERR_INPUT_INVALID`. A caller asking a question gets an answer; a caller
demanding validity gets a refusal.

### 7.3 Plain-encoded values

`Value.Decode` reads a value that arrived from OUTSIDE Telo — a transport body, a
query or header map — as the schema it was promised says it holds: every slot
declaring an instance value type with a plain encoding has its text decoded, and
every declared scalar comes back in its CEL form. Text a slot's encoding does not
read is refused with `ERR_INPUT_INVALID`, naming the slot and the form.

`from` says how the value arrived: `json` (the default) as the parsed JSON it is,
whose text is never converted; `text` (a query string, path parameters, headers,
cookies), whose every string is first read as the type its slot declares in the
plain schema — `integer` / `number` from its numeric text, `boolean` from `true` /
`false`, `null` from the empty string, the first declared type reading it winning —
and whose single value at a list slot becomes a one-item list; nothing else is
converted.

### 7.4 Compiled values

A compiled CEL value is **code**, and code is owned by the side that compiled it.
A controller never evaluates a Telo expression and never receives one to
evaluate.

In every manifest document that crosses this boundary, a node holding a compiled
value is written as the JSON object

```json
{ "$teloCompiled": "/pointer/to/this/node" }
```

— an ordinary string-keyed map in the typed frame, needing no tag and no addition
to that vocabulary's closed tag set. A controller reading its own manifest sees a
placeholder wherever an expression stands, which is also what stops it treating an
unevaluated expression as a literal.

`Value.Expand` evaluates the compiled value at a pointer into the instance's
manifest, under the resource's own scope plus whatever extra bindings the
controller supplies as typed frames — the handler scope a transport binds, the
per-item bindings a composer binds. The pointer `""` expands the whole document.
Its `instance` may instead be a prepared declaration's handle (§7.9): the pointer
is then into that declaration's manifest — a pointer inside an inline declaration
it holds evaluating under that declaration's kind — and the scope is the bindings
supplied and `clock` alone.

**What a prepared declaration's expressions compute is metered; a resource's are
not.** `maxCost` is what the expansion may spend, in the units an evaluation is
charged: one per name or member read, call and element iterated, and the size of
what a function reads or builds. Absent, it is 1,000,000. The answer's `cost` is
what was spent, so a controller sharing one limit over several expansions sends
each the rest. An evaluation past it is stopped before the work it cannot pay
for and is `ERR_EVALUATION_LIMIT_EXCEEDED`, `data: { limit: "evaluation",
maximum }`, `maximum` being `maxCost`. For an instance's handle `maxCost` is
ignored and no `cost` is answered.

It is **synchronous and reentrant**: synchronous because a controller expands a
value in order to act on it, and reentrant because the expression may reach a
module function whose controller is at the blocked end (§6.7).

**A `Text` the result fills is its text record.** The texts a value expanded this
way holds are settled exactly as the kernel settles a resource's texts at
creation: which expressions bear text, and the language of the module that wrote
each, are fixed when the instance is created. A `Text` or `Message` the evaluation
produces — at the pointer, or beneath it — is judged in that language
(`ERR_MESSAGE_SYNTAX_INVALID`, `ERR_MESSAGE_SOURCE_LANGUAGE_MISSING`,
`ERR_MESSAGE_PLURAL_CATEGORY_INVALID`), a values pairing the evaluation completes
is judged against its text (`ERR_MESSAGE_PLACEHOLDER_UNBOUND`,
`ERR_MESSAGE_PLACEHOLDER_VALUE_UNSUPPORTED`), and each `Text` crosses as the record
`{ text, context, lang, computed }` with `computed: true`. A literal text the
instance's manifest already holds as a record crosses as it is. This is a reading
of the result within `telo-11`, not a new message.

**An accessor-mode field is not a compiled value.** A field its kind annotates
`x-telo-eval: accessor` names a value for the controller's own consumer to
resolve, and is never evaluated by either side. It therefore MUST NOT cross as a
`$teloCompiled` node and MUST NOT be a target of `Value.Expand`. It crosses as an
ordinary string-keyed **binding map** — `{ "root": "<binding>", "path": ["<member>", …] }`
for a chain, `path` empty for the bare binding, and `{ "value": <literal> }` for a
literal, including a literal that is itself shaped like a chain's map. A binding
map carries no tag and adds nothing to the typed frame's vocabulary; a kernel
MUST have refused, before the instance is created, any value at such a field that
is neither a plain chain rooted at one of the field's declared bindings nor a
literal holding no expression.

**A delegated-mode field is not a compiled value either.** A field its kind
annotates `x-telo-eval: { mode: delegated, environment }` holds CEL for whoever
consumes the controller's output to evaluate, and is never evaluated by the
kernel. It crosses as a string-keyed binding map and MUST NOT cross as a
`$teloCompiled` node or be a target of `Value.Expand`: `{ "expression": "<canonical
CEL>", "location": { "module", "file", "line", "column" }, "chain"?: { "root", "path" } }`
for an expression — its `variables` written in as literals, never folded, `chain`
present exactly when it is a plain member chain, `location` the place it was written
(`file` relative to the module's root) — `{ "value": <literal> }` for a value holding no
expression at any depth, and `{ "map": { <key>: <binding> } }` / `{ "list": [<binding>, …] }`
for a structure holding one. A kernel MUST have refused, before the instance is created,
any expression reading a root its field's context and environment do not hold, or calling
a function its environment does not supply.

### 7.5 Needs

A need's fulfilment crosses as a **value**, in every realm — never live and never
as a proxy. A kind that consumes one whole declares a reference slot whose kind is
a need type, and its controller opens what the slot holds by asking.

`Need.Resolve` names the slot by a JSON Pointer into the asking instance's
manifest (`/access`). The kernel answers only when that pointer is a reference
slot of the instance's **own kind** whose target is a need's fulfilment, so a
controller cannot reach another module's fulfilment; any other pointer is
`ERR_REF_UNRESOLVED`, naming the pointer. The answer carries the fulfilment's
resource handle, its fields as a typed frame, the names of the fields that are
sensitive as delivered — a field marked `x-telo-sensitive`, and a field whose
value type declares a sensitive member (a `Telo.Url`'s `password`) when its value
holds one — and the constraints (`version`, `features`) and
`parameters` of the **outermost need** of the whole-forward chain the fulfilment
came through — the need whose constraints are enforced. A slot referencing a
fulfilment directly, with no need in the chain, carries none. For a need of a
kernel-declared address type (`Telo.PublicUrl`, `Telo.PublicHostPattern`) the
answer also carries `port`, the number the need's `port` parameter names as the
application resolved it, which is what lets a server refuse an address on a port
it does not listen on. The answer carries no environment name and no source.

`Need.Verify` reports what the consumer observed on the real thing behind the
fulfilment — the actual version as semver text, the features present — one
member per constraint its slot `observes`. **The consumer observes, the kernel
decides**: the kernel compares the observation with the outermost need, and a
controller MUST NOT compare a range itself. Success answers nothing. A mismatch
is `ERR_NEED_UNMET`, whose structured `data` holds `need` (the need path),
`type`, `source` (`env`, `declaration` or `host`), `required` and `actual`. An
observation at a slot that does not observe, a member for a constraint the slot
does not observe, an observed constraint left out, or a version that is not
semver is `ERR_NEED_OBSERVATION_INVALID`, naming the kind and the slot. Observed
features the need type does not list are ignored.

**The observation is due by the end of the consumer's startup**, whether or not
the need states a constraint: when `Controller.Init` answers for a
`Telo.Provider`, when `Controller.Run` answers for a `Telo.Service`, when the
first `Controller.Run` answers for a `Telo.Task` and the first
`Controller.Invoke` for a `Telo.Operation`. A slot on a kind of any other
role cannot declare `observes`. An observing slot not reported by then is
`ERR_NEED_OBSERVATION_INVALID`.

The kernel stays the authority that redacts: every sensitive fulfilment value
joins the redaction set of every module context it reaches. The sensitivity
marks let an SDK hold a marked field in a value that prints `[redacted]` where no
kernel sees the output, and a runtime recording protocol traffic censors every
field `Need.Resolve` marks.

### 7.6 Declared display messages

A kind's `throws.codes.<CODE>.displayMessage` is attached by the kernel to an
error leaving a dispatch of that kind (`kernel/specs/invocation-contract.md`). A
refusal a controller renders OUTSIDE a dispatch — a server answering a request no
route was reached for — never leaves one, so the controller asks for it:
`Throws.DisplayMessage` names the code and the refusal's `data`, and the kernel
answers with the record the asking resource's kind declares for the code (nearest
along `extends`), or the built-in one for an ambient code, or nothing when none
gives it one. The kernel holds `data` to the code's declared `data` schema first,
exactly as at a dispatch exit: a mismatch is `ERR_OUTPUT_INVALID` naming the code,
whose structured `data` holds `code`, `data` and `issues`. It is synchronous
because the controller is building the refusal it is about to render.

### 7.7 Translations

An application declares its translations once — the root Application's
`translations.catalogs` — and every module it runs is translated through that one
set, an imported library's texts included, matched by the message core's identity
of each text and its context. Per language (tags compared case-insensitively) the
catalogs apply in list order and a later one's translation replaces an earlier
one's. The **served languages** are the application's `lang:` — the **fallback**,
`und` when it declares none — then each listed catalog's `lang`, once each.

`Translations.Lookup` is the one operation over that set. Its `preferences` are
negotiated first: each entry in order is matched against the served languages by
RFC 4647 lookup (`pl-PL` finds `pl`) and the first that finds one wins; an entry
that is not a well-formed language tag, or finds none, is skipped, never refused;
with none left, the fallback. Each of its `texts` — a text record (§7.4) — is
then looked up in the language negotiated, by RFC 4647 among the languages the
set translates that text into and the record's own: the answer is the
translation as a record carrying the text's `context` and `computed` and the
`lang` it was reached in, or the text's own record when nothing translates it
there. A record with `computed: true` is never looked up. Every answer also
carries `fallback` and `languages`, so a transport negotiating a request
language and a renderer showing texts are both one request.

Every answer also carries `keyed`: the **keyed texts** the instance's kind shows
— a library's own texts, declared by key in a `Telo.KeyedTranslations` document
— for every set its schema root names in `x-telo-text-keys`, and for no other,
so a kind naming none gets an empty object. They are keyed by the set's
canonical kind (`<Module>.<Kind>`), then by every served language, then by key.
A set's source wording, written in its declaring module's language, is the
lowest layer; each listed catalog of the set applies over it in list order. Per
key and served language, the answer is the translation reached from that
language by RFC 4647 lookup among the languages the set's catalogs translate the
key into and the source's — the last such catalog winning — else the source
wording, each a text record (§7.4) with `context: null`, `computed: false` and
the `lang` it is written in.

Asked during startup, before every listed catalog has been created, the request
fails with the deferral the kernel's initialization retries —
`ERR_LOCAL_REF_PENDING`, or `ERR_CROSS_MODULE_REF_PENDING` for a catalog an
import exports — so a controller asking from `Controller.Init` is initialized
later. A text record that does not read is `ERR_MESSAGE_SYNTAX_INVALID`. It is
synchronous because a renderer is building the text it is about to show.

### 7.8 Time zones

An application declares its default zone once — the root Application's
`timeZone:`, an IANA zone name resolved at load (`ERR_TIME_ZONE_UNKNOWN` when it
names none), `UTC` when it declares none — and every module it runs resolves
against it, an imported library's included. A child application resolves
against its own. A zone is a name of IANA tzdata 2026c that is `UTC` or holds a
`/`, matched in exact case: the `time-zone` format of `sdk/formats/time-zone.json`.

`TimeZone.Resolve` is the one resolution step a transport with a viewer runs. Its
`candidates` are the zone names the transport has for the viewer, in its order of
preference, each `{ timeZone, source, suppliedBy }`: the name as received, the
`source` it was read from, and who supplied it — `application` for a name the
application's own data or configuration produced, `client` for one the viewer's
client reported. The answer is the first candidate
naming a zone, spelled as given and never canonicalised; with none, the
Application's zone. A candidate naming no zone is skipped and never refused: the
kernel logs it on the asking resource's logger as the record
`telo.time_zone.candidate_rejected` (`event_name`), with the attributes
`time_zone.source` and `time_zone.candidate` — the name, cut to its first 64
code points — at `warn` for an `application` candidate, whose author must see
the mistake, and at `debug` for a `client` one, which may be stale or forged.
The Application's zone is readable through this answer alone, never from CEL.
It is synchronous because a transport resolves the zone before it handles the
request.

### 7.9 Prepared declarations

A controller that stores manifest documents written by its own users — a rule, a
dashboard, a saved query — has them judged as `telo check` judges a declaration
written in its module, and evaluated by the kernel, without the documents ever
becoming resources. `Declaration.Prepare` carries one YAML document (`text`, its
tags as tags) and `references`, a map from a JSON Pointer into the document to a
self-relative JSON Pointer into the asking instance's own declaration.

- **The document is a declaration of the asking instance's module**, placed
  where that instance is declared — the root application, a library, or a
  template body's entry beneath its consumers. Its `kind:` is resolved in the
  module declaring the asking instance's kind and written canonically.
- **It names no resource.** Each reference slot it has is filled through
  `references`: the value at the document pointer becomes what the instance's
  own pointer reaches, crossing references and template bodies as static
  analysis crosses them. A pointer reaching nothing is the document's
  `UNRESOLVED_REFERENCE`, naming the instance's pointer and kind. A slot is
  filled whether or not the document wrote it, the mappings on the way made; a
  document pointer through a list item the document does not have, or through a
  value that is no mapping, is its `SCHEMA_VIOLATION`. A written
  `!ref`, a slot no mapping fills and an authored reference marker are
  findings too, and so is an inline declaration at a slot that dispatches to
  what it holds — any `use` of `call`, `detached`, `trigger.inbound` or
  `trigger.consumer`, in any case of a case map (`INVALID_REFERENCE`): what the
  document dispatches comes only from `references`.
- **A slot may be filled with a stand-in instead.** `standIns` maps a JSON
  Pointer into the document to a target known only by kind and contract —
  `{ kind, inputType?, outputType? }`, as `Ref.Contract` answers one, `kind`
  spelled as the document's is or canonical, each contract self-contained and
  absent for its kind's. The slot is judged against a declaration of that kind
  holding that contract as its own: the kind the slot accepts (along
  `extends`), what its holder passes and feeds it (an `outputTo` sibling's
  output included), the members its contract requires and the literals of a
  call's `inputs:`, each finding at the document's own pointer and naming it
  "the target". A rule reading through the slot sees its kind alone, so a rule
  comparing its fields or co-referrers is skipped as for a library's
  kind-only input (`RESOURCE_RULE_SKIPPED`). Nothing is created or dispatched
  for it, and the handle's `manifest` holds at the slot a reference naming no
  resource. Judged against the stand-ins `Ref.Contract` answers for the
  targets the same `references` would reach, a document draws the errors and
  warnings it draws against those targets.
- **It may declare inline what a slot only reads.** An inline declaration at a
  slot whose every use, in every case, is `dependency` or `schema` is part of
  the document, at any depth: its `kind:` resolved as the document's is and
  written canonically (one the slot does not accept is
  `REFERENCE_KIND_MISMATCH`), held to everything the document is held to, a
  mapping through it written as a document pointer through it
  (`/rules/0/source`), and judged with the document as one written in a
  module file is — each finding at its written pointer, and the document's
  rules over what it holds judging them together. It is never an instance:
  nothing is created or initialized, and nothing is registered under its
  `metadata.name`. The name therefore declares nothing: it is held to no naming
  rule, and two inline declarations may share one, or one a declaration of the
  module holds, with no `DUPLICATE_RESOURCE_NAME`.
- **Its expressions read only what its kind declares.** In CEL, the bindings of
  the kind's own regions and `clock`; `variables`, `secrets`, `needs`,
  `resources`, `ports`, `module` and `self` are `CEL_UNKNOWN_IDENTIFIER`, a module call
  `FUNCTION_CALL_UNBOUND`. Of the tags it may hold only `!cel`, `!interpolate`,
  `!literal` and the plain types of YAML's core schema (`!!str`, `!!int`,
  `!!float`, `!!bool`, `!!null`, `!!map`, `!!seq`), a tag compared as `%TAG`
  resolves it. Any other — `!!omap`, `!!set`, `!!binary`, `!!timestamp`, one no
  runtime knows — is `PREPARED_TAG_UNSUPPORTED` at the value, with nothing
  beneath it read. A reserved metadata stamp is
  `METADATA_RESERVED_FIELD`. Its texts are written in the root Application's
  `lang:` (`und` without one). Resource and referrer rules relating it to other
  declarations see the module's other declarations, a library's own included.
- **It is bounded before it is judged**, whatever stores it. Past one of these
  it is `PREPARED_LIMIT_EXCEEDED` at `""`, its `data` naming the `limit` and its
  `maximum`, and nothing more is judged:

  | `limit` | at most | what is counted |
  | --- | --- | --- |
  | `bytes` | 262,144 | first the text as sent, before anything parses it, `data` then holding its length as `actual`; then its keys, texts and expressions in UTF-8 |
  | `values` | 30,000 | every item of a list and every member of a mapping, at every depth, a tagged value being one |
  | `expressions` | 5,000 | every `!cel`, and every hole of an `!interpolate` |
  | `declarations` | 1,000 | the document itself and every declaration it writes inline |

  An alias is counted at each place it stands. The document nests at most 100
  levels, past which it is `SCHEMA_NESTING_EXCEEDED`. A text that does not read
  as one YAML document — YAML 1.2, without merge keys — is
  `MANIFEST_PARSE_FAILED`, as is an alias inside the value its own anchor names.
  A stored text reports one structural error per document: each duplicated key,
  plain-value colon, undefined escape and reserved character written before the
  first error that loses the document's structure, then that error, and nothing
  more about the document.
  Reading takes time in proportion to the text, whatever the text is.
- **A rule that could not be checked is not a rule kept.** `telo check` warns
  where a rule of a dependency's kind spends its budget or fails, since a
  declared resource still meets its controller; a stored document meets none, so
  here each is an error, `rule` naming the rule. A resource or referrer rule
  past its 1,000,000 units is `PREPARED_LIMIT_EXCEEDED` with `limit: rules`, at
  the list its `in:` walks or, without one, at the declaration. All rules of the
  document together have 10,000,000; the one that spends them is told the same
  way with that `maximum`, and no rule after it runs. A rule whose condition
  fails is `RESOURCE_RULE_INVALID` or `REFERRER_RULE_INVALID` at the element
  reached, unless the document's schema already refuses what it read. A rule
  that reads a creation-time expression is judged on its value once the document
  is evaluated. One that reads a per-call expression or a stand-in stays skipped
  (`RESOURCE_RULE_SKIPPED`, `REFERRER_RULE_SKIPPED`): no value exists.
- **A creation-time expression that fails is a finding**, `ERR_EVALUATION_FAILED`
  at the expression, whatever failed in it. Preparing goes on, so the first
  failing expression of every declaration of the document is answered. A
  per-call field's expression raises from `Value.Expand` instead.
- **Its creation-time expressions share a cost limit** of 1,000,000 units
  (§7.4), inline declarations included. Past it the document draws an
  `ERR_EVALUATION_LIMIT_EXCEEDED` diagnostic at the declaration being evaluated,
  its `data` `{ limit: "evaluation", maximum: 1000000 }`,
  nothing after it is evaluated, and it has no handle. Each expansion of a
  per-call field has a limit of its own.
- **Only a malformed request is refused** (`ERR_INVALID_VALUE`: a `text` that is
  no string, a key that is no JSON Pointer into the document, a value that is no
  JSON Pointer, or one naming a place of the asking declaration that holds no
  reference slot; a stand-in that is no map of `kind`, `inputType` and
  `outputType`, names no resource kind, or holds a contract that is no plain
  JSON object; a pointer that is a key of both maps). Everything about the document is answered as `diagnostics`,
  `{ pointer?, code, rule?, message, severity, data? }`, `rule` being the code of the
  rule of a kind the finding is about — a resource or referrer rule, violated,
  skipped or failed — and absent on any other finding, and `data` the limit passed
  (`{ limit, maximum, actual? }`), under the two codes that name one. A `message` is the sentence true at
  `pointer`: it opens with no kind, name or tag of the document, and names another declaration
  where the finding is reported there. The declaration — `handle` and
  `manifest` — is answered exactly when none is an error. `manifest` is the
  document as a controller of its kind receives its own: creation-time fields
  evaluated, each `Text` its record, per-call fields `$teloCompiled` nodes, and
  each inline declaration a reading slot admits prepared in place, the same
  way, by its own kind. Plain-encoded literals at a call's `inputs:` are read
  against the target each mapping fills, as at creation.
- **A handle lives until `Declaration.Release`** or the asking instance's
  teardown, whichever is first; releasing one twice does nothing. `Value.Expand`
  addresses it as it addresses an instance (§7.4), and raises what it raises.

The findings only a prepared document draws, or draws for the document whole:

| code | the document | `pointer` |
| --- | --- | --- |
| `MANIFEST_PARSE_FAILED` | does not read as one YAML document | `""` |
| `PREPARED_LIMIT_EXCEEDED` | holds more bytes, values, expressions or declarations than a document may | `""` |
| `PREPARED_LIMIT_EXCEEDED` | holds too much for a rule of its kind (`limit: rules`) | the list the rule walks, else the declaration |
| `SCHEMA_NESTING_EXCEEDED` | nests more than 100 levels | `""` |
| `PREPARED_TAG_UNSUPPORTED` | holds a tag other than `!cel`, `!interpolate`, `!literal` and the plain types | the value |
| `ERR_EVALUATION_FAILED` | holds a creation-time expression that failed | the expression |
| `ERR_EVALUATION_LIMIT_EXCEEDED` | holds creation-time expressions costing more than 1,000,000 units together | the declaration being evaluated |

`Declaration.Read` answers what a text holds before it is judged, for a
controller that decides by it — whose document it is, what it is named, which
places it writes a reference into. It takes the text and answers
`{ diagnostics, document? }`: `document` the mapping the text writes, exactly
when nothing keeps it from being read; otherwise `diagnostics`, each an error at
`""` — `MANIFEST_PARSE_FAILED`, `SCHEMA_NESTING_EXCEEDED`, `SCHEMA_VIOLATION`
where the text is no mapping, and `PREPARED_LIMIT_EXCEEDED` for `bytes`,
`values` and `expressions`. The document is plain data: each alias a copy of
what it names, and each value behind a tag
`{ "__tagged": true, "engine": "cel", "source": "…" }`, the tag without its
leading `!`; under a tag no stored document may hold, `source` is absent and so
is what the tag stood on. Nothing in it is judged, so a document read may still
be refused by `Declaration.Prepare`, which reads the same text the same way: a
controller that parses the text itself may see another document than the one
judged. It depends on nothing but the text and creates nothing, so it is
synchronous. A `text` that is no string is `ERR_INVALID_VALUE`.

`Declaration.Kinds` answers what a stored document of a kind may hold, so that a
controller offering its users the choice reads it from the kinds themselves. For
`kind`, resolved as a document's `kind:` is, it lists every kind such a document
may declare inline: at each slot that only reads what it holds, every
instantiable kind the slot accepts, and the same of each of those, transitively,
a kind reached twice — one holding itself through another included — once. The
list and `Declaration.Prepare` agree: a kind it holds is accepted in some place
of such a document, and an inline declaration of any other kind is refused in
every place. A kind the document cannot write — not exported to, or not imported
by, the module declaring the asking instance's kind — and an abstract one are
therefore absent; the kind asked for is present only where a document of it may
hold another.

Each entry is `{ kind, extends, description?, schema }`: `kind` as the document
writes it, through the first import that exports it, a kind of the module itself
under the module's name; `extends` the kinds it extends, nearest first, without
its built-in role; `schema` its fields beside `kind` and `metadata`, inherited
ones included, self-contained, the kinds its `x-telo-ref` slots name written as
`kind` is, and every tagged value in it, a rule's `condition` for one, as
`{ "__tagged": true, "engine": "cel", "source": "…" }`, never compiled. The list is sorted by `kind` in code-unit order. A kind that resolves
to nothing, is abstract or is a document kind is `ERR_INVALID_VALUE`. It creates
nothing, so it is synchronous. A holder that was answered is out of date once a
reconcile would answer otherwise.

## 8. Channels

A **channel** is a one-way, flow-controlled byte stream between the two ends,
identified by a `channelId` unique within its session. Its four messages are
`Channel.Open`, `Channel.Data`, `Channel.Credit` and `Channel.Close`, and all four
are **notifications** — a channel is a stream, not a request/response exchange,
and a per-chunk acknowledgement would halve its throughput to no purpose.

**Ordering is guaranteed within a channel.** `Channel.Data` frames of one channel
MUST be delivered in `seq` order, `seq` starting at `0` and increasing by one per
frame, and they MUST sit between that channel's `Channel.Open` and
`Channel.Close`.

**Flow control is credit in bytes.** `Channel.Open` grants the initial credit;
`Channel.Credit` grants more. A sender MUST NOT send a `Channel.Data` whose
`byteLength` exceeds its outstanding credit, and each frame consumes credit equal
to its `byteLength` — framing bytes are not counted, so a receiver's budget is a
budget in payload rather than in a number it has to derive. A receiver MUST grant
credit as it consumes, and MUST NOT grant unbounded credit: a channel nobody
bounds is a buffer nobody bounds.

`Channel.Close` ends the channel. An `error` member closes it **abnormally**: the
reader sees a failure rather than end-of-input, which is what tells a truncated
stream from a finished one. A channel whose session closes is closed with it.

`purpose` says what a channel carries:

| `purpose` | carries |
| --- | --- |
| `stdin` / `stdout` / `stderr` | a controller's own standard streams (§3.6) |
| `stream` | one `Telo.Stream` value crossing as part of a payload |
| `runtime.stdin` / `runtime.stdout` / `runtime.stderr` | a child manifest's streams (§9.2) |
| `connection` | one direction of a connection admitted on a held socket and handed over (§9.4) |
| `datagram` | one direction of a held `udp` socket's datagrams, each chunk one whole datagram naming its `peer` (§9.4) |

`Channel.Data` carries `peer` on a `datagram` channel and on no other; a reader
MUST refuse a chunk that disagrees. A `peer` is numeric — an IPv4 address in
dotted decimal, or an IPv6 address in brackets with an optional `%zone`, then
`:` and a port 1–65535 — and is never a name, so no end ever resolves one; the
grammar is the `pattern` both `Channel.Data` and `Listener.Accept` carry.

A `datagram` chunk is one whole datagram, so its `byteLength` is at most 65535
(a UDP payload's 16-bit length) and a reader MUST refuse a larger one. A
datagram channel's receiver grants at least 65535 bytes in its first
`Channel.Credit`, and tops credit up as it consumes so that, once it has
consumed everything sent, its outstanding credit is again at least 65535: a
sender is never left holding a datagram its credit can never admit.

A `Telo.Stream` value is `live`: it is consumed by reading, so it exists exactly
once and MUST NOT be written into a typed frame. It crosses as a channel, named
by its `channelId` at the slot where the value stands.

**Polyglot debt.** A stream's source runs while it is pulled, so its log lines and its
dispatches belong to the call on whose behalf it is pulled, which a reader draining a
unit's stream names in process (`ctx.bindStream`). Nothing here names that context for a
`stream` channel, and its reader must be able to. The carrier that first carries one
owes the member.

## 9. Host facilities

### 9.1 Logging

`Log.Write` emits one record, as a notification. The kernel stamps the resource's
identity, its module and its import-alias scope; a controller never passes those.
`eventName` names the class of event (`logging.md` §4).

**Which call a record belongs to is its `context`, and nothing else.** A kernel cannot
tell which of several calls it has outstanding wrote a line, so the controller end MUST
fill `context` with the context of the call it is serving when the line is written, or
with the one the controller's own logging call names, and the controller's author does
nothing. The kernel reads the unit of work, the trace id and the span id from it
together: a context with no span gives no trace ids. A record without `context` belongs
to no call and carries none of the three, whatever the kernel has ambient when it
arrives. `context` and `eventName` are additive members within `telo-11`.

A controller emits diagnostics **only**
through this — writing to standard error for diagnostic purposes is forbidden,
while writing to standard output as *data* is a separate and legitimate concern
(§3.6).

`Log.Threshold` is the kernel telling a controller the effective severity
threshold for its logging scope, at creation and whenever it moves. A controller
answers its own `enabled` from this. A round trip per call would make the cheapest
question in the system the most expensive one, and a controller that cannot ask
cheaply builds records it then discards.

`Log.LevelFor` resolves a sink's declared level to a severity number, falling back
to the effective scope threshold when the sink declares none. `Log.Drop` counts
dropped records against a sink, taking a count so a sink that loses a whole batch
is not undercounted to one per failure.

A sink never attaches itself. The kernel attaches exactly the instances the root
application's `logging.sinks` / `tracing.sinks` / `metrics.sinks` list, and this
protocol carries no message for attaching one.

### 9.2 Child manifests

`Runtime.Run` starts a child manifest. **A child is its own session on its own
carrier**: `isolation` — `none`, the default, or `process` — states where the
kernel runs it, as a kernel of its own in the kernel's process or in a process of
its own spoken to over a runtime link (`kernel/specs/runtime-seam.md`); a kernel
whose host cannot start a process refuses `process` with
`ERR_CONTROLLER_HOST_INCOMPATIBLE`. It answers the controller with
the child's run id, that session's id, and the three channel ids carrying its
standard streams, relaying on the controller's carrier, under the child's
session, what the child sends it. Values for
the child's declared inputs are supplied **by the name the child declares**,
never by the environment variable it binds them to: the child's `env:` mapping is
its own business, and supplying a declared input by setting the variable behind it
lets a caller reach keys the child never declared.

`inputs.needs` fulfils the child's own root `needs:`, keyed by need name, each
value the fields of the need's type. A need forwarded whole crosses as its
fields: the child never sees the caller's fulfilment, only what it holds. At the
child's root a need is answered, in order, by the value supplied here, then the
environment (its `env:`-bound name or `TELO_NEED_…`), then the host values a
kernel derives needs from (`TELO_HOST_STATE_DIR`,
`TELO_HOST_PUBLIC_URL_TEMPLATE`), and is otherwise refused with `ERR_NEED_UNMET`.
A supply here is a root supply, so a `supply: root` type is accepted. The child
refuses at load a name it does not declare (`ERR_MANIFEST_VALIDATION_FAILED`,
naming the needs it declares), a field its type does not declare or whose value
the field's schema refuses (the same error), a required field left out
(`ERR_NEED_PARTIALLY_SUPPLIED`), and a durable directory it cannot use
(`ERR_NEED_DIRECTORY_UNUSABLE`, naming the calling resource as its source). A
sensitive field is redacted in the child as the child's need type marks it.

`traceParent` — optional, a W3C carrier (`traceparent`, `tracestate?`) the child's
boot run continues as its parent. A controller sends it when it starts a child
outside the call being served — from a `Telo.Service`'s `run()`, which runs with no
ambient span, or from work that run registered — taking it from `Span.Carrier` with
that run's context as `base`. Absent, the kernel uses the span of the call being
served, as `Span.Carrier` answers with no `base`.

`env` is a different thing and both may be sent: it is the **host environment the
child runs in**, which the child's own `variables:` / `secrets:` bind from. A
runtime forwards it to the child unchanged and interprets nothing in it; absent,
the child runs in the calling resource's own environment. It is never a second
way to supply a declared input: an entry whose key a child binds loses to the
value supplied by name, exactly as a host environment variable loses to one
supplied by name.

`Runtime.PortsResolved` is sent once the child's load has succeeded — its
inputs read, every port supplied `0` assigned and held, and every load-time
refusal passed — and before any of its boot targets is dispatched, so it always
precedes `Runtime.Started`. `ports` has one key per port the child declares: the
resolved port (its number, application protocol, transport and exposure, and the
address and holder of a held socket), or `null` for one the child left
unresolved; a child declaring no ports sends `{}`. It is sent once per run and
never for a load that did not succeed, so a controller still waiting for it when
`Runtime.Exited` arrives knows the child never resolved its ports.

`Runtime.Started` is sent once every one of the child's boot targets has been
dispatched — so a server it declares is listening — and is never sent for a child
that exited first. `Runtime.Exited` is sent when it has finished, including after
a cancel, by which time both output channels have closed. `Runtime.Cancel` stops
it and tears it down; it is idempotent and safe after the child has finished.

**A child that is refused — its load fails, or it fails before it finishes
starting — writes the refusal to its stderr channel and exits non-zero**, and
`Runtime.Exited` carries the refusal as `failure`: `code`, `message`, `details`,
`location` and `diagnostics`, each diagnostic a failure of the same shape. The
stderr text is a rendering of that `failure`, written before `Runtime.Exited` is
sent, so the two never disagree. A child that exits through a bare non-zero exit
request, or exits cleanly, sends no `failure`.

The tree holds the refusal's own code and message, then each diagnostic the
refusal carries, with a nested context's diagnostics (an import's own failed
resources) under their entry; an entry that failed only because another did
(`derived`) is left out, its nested diagnostics in its place. A failure that left
a dispatch the kernel located in a written manifest (provably the place written)
carries `location`: `source` the manifest's URL, `line` and `column` 1-based. No
other entry of a `Runtime.Exited` carries one — a static diagnostic's located,
structured form is `Runtime.Check`'s answer. A code is carried as the refusal carries it: a
diagnostic of the load's static analysis keeps the analyzer's unprefixed code, so
a caller matching `[<CODE>] <message>` can tell a refusal by analysis from the
same mistake refused by a guard (`ERR_<CODE>`).

The text is the failure's own message as written, its `details` lines two spaces in, then one line per diagnostic:
two spaces, then `[<CODE>] <message>` (`<message>` alone for a diagnostic with no
code). A diagnostic's further message lines and its `details` lines follow it,
two spaces further in, and its own diagnostics follow those, two spaces further
in. A located entry — the failure's own line when the failure is that entry — is
preceded on its line by `<source>:<line>:<column>` and two spaces, `<source>`
shown as the host's `telo run` shows it (relative to the working directory). The
text ends with a newline. The Node SDK's `formatRuntimeFailure` is this
rendering; every reader of a `failure` calls it with its own way of showing a
`source`.

`Runtime.Check` runs the static-analysis pass over a manifest and its import
graph, in the kernel's process or a checker process as its `isolation` states.
**It is answered by the analyzer of the kernel's own telo generation**, and
a runtime MAY run that analyzer inside the controller host — an analyzer is not a
kernel, and **no kernel ever runs inside a host**. Its diagnostics are the ones
`telo check` reports for the same manifest, with the same codes, messages and
locations. A failed import is one of them — its coded diagnostic at the
`imports:` entry (`path` `imports.<alias>`) — and never `loadError`, which is set
only when the graph could not be loaded at all (an unreadable entry, a refused
partial). Either is an answer, not an error.

Both are reentrant, as `Runtime.PrepareReconcile` and `Runtime.ApplyReconcile` are: a child's output is flowing on its channels while the request
that started it is still settling, and `Runtime.Check` may reach back for module
files.

Between two kernels — a kernel and the child process it started — the same two
messages ride the runtime link (`kernel/specs/runtime-seam.md`). There
`Runtime.Run` carries `context`: what the child shares with the kernel starting
it (its clock, watch generation, cache root, who supplies the
inputs and the held sockets it may claim), which a controller never sends, and no
`isolation`, since the link is the child's process; every `Runtime.Check` there
states `isolation: process`. A
clock that is not the host's real time is served across that link by the four
`Clock.*` messages, the starting kernel in the kernel's role.

**Reconciling a child.** Three messages carry an edit into a running child, in two
phases: `Runtime.PrepareReconcile` has it load the edit and build what it
replaces beside what runs, then exactly one of `Runtime.ApplyReconcile`, which puts
that in place, or `Runtime.DiscardReconcile`, which drops it. Only a kernel sends
them, to a child it started; a controller never does. Each names the `instance`
that runs the child and its `run`, and every outcome is an answer, never an error:

- `Runtime.PrepareReconcile` answers `{}` — prepared and held, everything the child
  serves untouched; `restartRequired`, the reason it can only be started anew; or
  the `failure` that refuses the edit. Neither of the last two leaves anything held.
- `Runtime.ApplyReconcile` answers `reinitialized` and `removed`, the resources the
  child replaced and removed as it names them, those of the applications it runs
  included; or the `failure` after which it has to be started anew.
- `Runtime.DiscardReconcile` answers `{}`, also when nothing is held.

A `failure` has the shape `Runtime.Exited` carries, and every entry of it whose place
the child knows carries `location`: a static diagnostic's own, a resource that could
not be created or initialized at its declaration. The generation the cycle moved to
is no part of the three: it follows as `Watch.GenerationChanged` (§9.6). What a kernel
does with the answers, and the orders it is refused for, are
`kernel/specs/runtime-seam.md` §4.

**The Clock messages.** A `served` session (§4.2) carries `Clock.Moved`,
`Clock.Schedule`, `Clock.Disarm` and `Clock.Fired` on either carrier, scoped by the
envelope's session, with the kernel in the kernel's role: it announces each move of
its clock with `Clock.Moved`, once per distinct instant and before any timer due
there fires; the controller end arms a timer with `Clock.Schedule`, and the kernel
answers its fall with `Clock.Fired` or ignores it once `Clock.Disarm`ed. A timer is
pending work of the kernel's clock until it fires or is disarmed, unless
`Clock.Schedule` states `background: true` (default `false`): nothing awaits such a
timer (a renewal, a sweep), so it never keeps the kernel's run pending, and a host
stepping the kernel's clock does not count it. A `timer`
is a number the controller end mints, unique within its session for the session's
life and never reused (on the runtime link, which carries one session, that is the
link's life). A `Clock.*` frame on a `host` session is a refused frame (§3.5), and so
is a `Clock.Schedule` naming a timer still armed.
`Manifest.Read` is the child kernel asking the kernel that started it for one
operation of one of its manifest sources, since a child process resolves no
manifest of its own; it is answered from that kernel's own chain, without asking
the child anything, and a source's refusal crosses as `ERR_MANIFEST_READ_FAILED`
or under the refusal's own code.

### 9.3 Module files and the environment

`Module.File` resolves a module-relative reference against the module that
DECLARED the resource — a path its author wrote. `Module.ControllerFile` resolves
one against the module that declares the CONTROLLER — the file ships with the code
asking for it. `Native.File` resolves a platform-specific file by the logical name
a `native:` entry declares. All three answer with a URI rather than a filesystem
path, because a path is only what one kind of host happens to hold, and all three
are asynchronous because a published module's layers are fetched on first use.

`Env.Read` reads one environment entry in the resource's module scope, one name at
a time. A map handed over at creation would ship everything a controller never
asks for across a process boundary, and a key the application binds to a declared
variable or secret MUST read as absent here — that is the same guardrail a
kernel applies in process.

### 9.4 Held listeners

A socket of a port may be held by someone other than the server configured with
its number, which then serves the socket — a `tcp` socket's connections, a `udp`
socket's datagrams — and binds nothing. Two parties hold one:

- **The host.** A process embedding a kernel may own the socket itself — to
  admit each connection before any server sees it.
- **A kernel.** A port of the root Application supplied `0` (its `default:`, its
  environment or argument text, or a parent's value for it) is bound by the
  kernel resolving it, on `127.0.0.1` with a number the OS assigns, as an effect
  of its load whose inverse closes it. The application reads the assigned number
  wherever it reads the port; it never reads `0`. Releasing the socket and
  passing the number on instead is not conforming: another process could take the
  port between the two.

A controller whose kind declares an endpoint of a value type carrying `bind` (the
built-in `Telo.ListenAddress`) MUST claim the endpoint's port before binding it,
and MUST serve a held socket instead of binding when the claim answers one. The
endpoint's address is then ignored: the holder chose it.

`Listener.Claim` asks, by port number and `transport` (`tcp`, the default, or
`udp` — a `tcp` and a `udp` socket of one number are two sockets), whether such a
socket is held. It answers with a listener handle, the address the socket is
bound to and who holds it (`suppliedBy`: `host` or `kernel`), or with a null
`listener`, after which the server binds as it otherwise would. A kernel looks
the number up in the sockets it assigned, then in those every kernel that started
it assigned, nearest first, then in the host's — so a child manifest (§9.2) started with a number its parent
holds serves the parent's socket. A port already claimed by another holder is
refused with `ERR_LISTENER_CLAIMED`, as a bind to a port in use is refused. A
claim belongs in the entry point that makes the server reachable
(`Controller.Run` for a service), never in `Controller.Init`.

`Listener.Accept` hands one admitted connection over. **No message carries an OS
handle**: a handle has no form on the ABI carrier and none portable across
processes on every host, so the connection crosses as two one-way channels of
purpose `connection` (§8), whose ids the message names. The kernel opens
`inbound`, and its first bytes are the ones already read while admitting the
connection — a request line and headers, typically — so the server reads the
connection exactly as the peer wrote it. The controller opens `outbound` and
writes to the peer through it. Closing `outbound` ends the connection once what
it carries is delivered; closing it with an `error` resets the connection. The
end of `inbound` is the peer's end of the connection. The kernel MUST NOT send a
`Listener.Accept` naming a listener before the `Listener.Claim` response that
minted it.

**Every byte is relayed through the kernel**, a datagram's as a connection's. A
controller outside the kernel's process — across the ABI, or on another host —
serves a held socket through channels and never receives the socket. Held ports exist on one machine only
(tests, an embedding host, a local run); a runner supplies concrete port numbers,
which the server binds itself.

**The datagram form.** A `udp` claim's answer also names two channels of purpose
`datagram` (§8), modelled on a datagram socket (`recvfrom` / `sendto`, systemd's
`ListenDatagram=`) rather than on a connection: `inbound`, which the kernel opens
after the answer and on which it sends each datagram received for the port, and
`outbound`, which the controller opens and on which it sends each datagram to go
out from the socket. Each `Channel.Data` on either is exactly one datagram,
whole, never split or joined, and its `peer` (§8's numeric grammar) is the
sender on `inbound` and the destination on `outbound`. Credit bounds both as on
any channel (§8 sets its floor), but a datagram is never waited for: the holder
keeps at most 262144 bytes of datagrams per socket that it cannot hand over yet
— before a claim, or while the controller's credit falls short — and drops one
that would exceed it, as a socket drops a datagram arriving at a full receive
buffer. The controller closes `outbound` once it has nothing more to send, at
the latest before it sends the release.

The answer's form is the claim's transport: a `tcp` claim is answered in the
stream form, a `udp` claim in the datagram form, either with a null `listener`.
A controller MUST refuse a datagram-form answer to a `tcp` claim and a
stream-form answer to a `udp` claim, as a protocol violation (§3.5).

**Sending is the same in every SDK.** A controller's send resolves once the
datagram is taken — on the relay, once its credit admits the chunk; in the
kernel's process, once the socket has it — and rejects only for what any SDK
decides before the socket: after the release, a `peer` outside §8's grammar, or
more than 65535 bytes. A datagram the socket itself refuses to send is dropped,
never reported to the sender, in process as on the relay, and the kernel logs
the refusal as `telo.listener.send_refused` with `server.socket.supplied_by`,
the OS error code (`error.type`) and the destination (`network.peer.address`,
`network.peer.port`) — once per claim for each error code, so a server sending
to a dead destination at its own rate cannot flood the log.

**Abnormal closes.** When the held socket fails, the kernel closes `inbound`
with an `error`. An `error` on the controller's close of `outbound` resets
nothing — a datagram socket has no connection — and the kernel only logs it.

`Listener.Release` is the claim's inverse. Once it is answered no further
connection or datagram is handed over under the handle, and the holder holds
what arrives until the port is claimed again; connections already handed over are
untouched, and a datagram claim's `inbound` is closed after the answer. A release
of a handle already released is answered and changes nothing.

What arrives is held while the kernel that owns the socket starts, until a claim
takes it — a connection whole, datagrams within the bound above. What happens to
what is still unclaimed when startup ends, or fails, or the kernel stops, is the
holder's: a kernel tells its host at those points and the host answers such
connections itself; a kernel closes those on a socket it assigned, answering
nothing, since it names no protocol. Datagrams nobody claimed are dropped by
either holder. At the end of startup the kernel owning the socket logs each held
socket no server claimed, once, as `telo.listener.unclaimed` with its
`suppliedBy`; what arrives on it afterwards, until a claim, is refused or dropped
without a further record.

### 9.5 Metrics

A controller records metrics through instruments the kernel holds
(`kernel/specs/metrics.md` §9); the aggregation, the views and the export are the
kernel's, and a controller never sees a point.

`Meter.Create` creates one of the seven OpenTelemetry instrument kinds and answers
its handle. Its required `scope` says which module the instrument belongs to:
`module` is the module declaring the asking instance (Node's `ctx.meter`, Rust's
`ctx.meter()`), `controller` the module declaring the instance's kind
(`ctx.controllerMeter`, `ctx.controller_meter()`) — what a controller records
about its own behaviour. The kernel resolves either from `instance` to the
module's name and version; a controller never names the module. The same name, type and unit in the same scope answer the same instrument; a
name another instrument holds with another type or unit, in any scope, and a name
under the runtime's reserved `telo.` prefix are refused with
`ERR_METRIC_INSTRUMENT_CONFLICT`. Identity is checked whether metrics are on or
not, so turning them on never uncovers a conflict.

`Meter.Record` is a notification carrying one measurement to a synchronous
instrument — `add` on a counter or up-down counter, `record` on a histogram or
gauge. It is never answered, as a log write is not: a value no aggregation can take
(not finite, or negative on a counter) is dropped and reported once per instrument
on the kernel's log. While tracing is on, the measurement's exemplar is the span its
`context` carries, filled in by the controller end and read by the kernel as
`Log.Write`'s is (§9.1); a measurement without `context` has no exemplar.

**Recording crosses nothing while metrics are off.** `Meter.Enabled` tells the
controller end whether the session's metrics are on — whether the root application
has a metric sink attached — and is sent whenever that changes. A session starts
with metrics off; while they are off a controller end sends no `Meter.Record` and
drops the measurement itself, which is what the kernel would do with it. This is
the counterpart of `Log.Threshold` (§9.1): asking per measurement would make the
cheapest call in a hot path a frame.

An observable instrument is read when the kernel collects rather than recorded.
`Meter.Register` registers a callback under a handle the controller minted, and
answers the registration's handle; each collection sends `Meter.Observe` once per
registration and awaits it, the answer listing the observations — a total for an
observable counter or up-down counter, the current value for an observable gauge,
per attribute set. `Meter.Observe` is reentrant: a callback may ask the kernel for
what it reports (a dispatch reading a queue's depth). A callback's failure is the
controller's own error: the kernel logs it and leaves that callback's observations
out of the collection, and the collection goes on. `Meter.Unregister` is the
registration's inverse, placed in the chain of the effect that registered it, as
`Hold.Release` is; once it is answered no collection runs the callback.

### 9.6 Watch generation

In a `telo run --watch` run the kernel tells the controller end which watch cycle
it serves (`kernel/specs/watch-generation.md`): `Watch.GenerationChanged` carries
the generation, an opaque string compared only for equality. It is sent to every
session of that kernel once right after `Session.Open`, and again after each watch
cycle whose reconciliation rebuilt at least one resource; a cycle that rebuilt
nothing, or was refused, sends none. It is never sent outside a watch run. The
controller end holds the latest value, answers it as the resource context's
`watchGeneration` (absent until the first message) and tells the listeners of
`ctx.onWatchGenerationChanged` on each one after the first. A carrier whose
protocol generation does not define the message is handed no generation, so its
controllers read it as absent.

On the runtime link a kernel sends it to every live child after a cycle that moved
the generation anywhere in the tree, and once to a child whose starting the move
overtook; the child takes it as its own and tells its controllers and its own
children. A child whose `Runtime.Run` named no `watchGeneration` is never sent one.

## 10. Error codes

A failed request answers with an `error` payload (§3.2) carrying a `code`, a
`message` and optional structured `data`. The table below is the set of codes
**this protocol defines or re-raises**; a controller's own declared `throws:`
codes cross unchanged and are not listed here.

| code | raised when | carried by |
| --- | --- | --- |
| `ERR_CONTROLLER_HOST_INCOMPATIBLE` | the two ends report different protocol generations, or a controller requires an operation this generation does not name, or an artifact declares a generation the kernel does not implement | `Session.Hello`, `Session.Open`, `Controller.Create` |
| `ERR_CONTROLLER_HOST_EXITED` | the controller host exited or closed its connection without the kernel having refused a frame | any request in flight, and any later call into the terminal carrier instance |
| `ERR_CONTROLLER_PROTOCOL_VIOLATION` | a peer sent a frame or message this protocol does not permit and the kernel refused it, or a controller on the ABI carrier refused one | any request in flight, and any later call into the terminal carrier instance |
| `ERR_INPUT_INVALID` | a value did not satisfy the schema it was promised against | `Dispatch.Invoke`, `Dispatch.InvokeResolved`, `Schema.Validate`, `Schema.Check`, `Value.Decode` |
| `ERR_OUTPUT_INVALID` | a result did not satisfy the resolved `outputType`, or an error's `data` did not satisfy the `data` schema its code declares | `Dispatch.Invoke`, `Dispatch.InvokeResolved`, `Controller.Provide`, `Throws.DisplayMessage` |
| `ERR_CONTRACT_UNRESOLVABLE` | a declared contract resolved to no schema at all | `Controller.Create`, `Dispatch.Invoke`, `Dispatch.InvokeResolved`, `Schema.Resolve` |
| `ERR_SCHEMA_PROJECTION_UNRESOLVED` | a projected schema could not be resolved | `Schema.Resolve` |
| `ERR_INVALID_VALUE` | a pointer into the asking instance's declaration is no JSON Pointer or ends where no reference slot is, a declaration to prepare or read is malformed, no stored declaration is of the kind asked (§7.9), or an attribute the runtime sets is given to a unit of work (§6.9) | `Schema.Synthesized`, `Ref.Contract`, `Declaration.Prepare`, `Declaration.Read`, `Declaration.Kinds`, `Unit.SetAttributes` |
| `ERR_FUNCTION_FAILED` | a module function raised | `Callable.Call`, `Value.Expand` |
| `ERR_INVOKE_CANCELLED` | the invocation's token was cancelled, the target was withdrawn by the runtime and does not stand again yet, or co-referrers are asked for while a reconciliation rebuilds them — a **signal**, rethrown by anything that catches | `Controller.Invoke`, `Controller.Run`, `Dispatch.Invoke`, `Dispatch.InvokeResolved`, `Dispatch.Run`, `Ref.CoReferrers` |
| `ERR_DURABLE_SUSPENDED` | a durable run parked — a **signal**, rethrown by anything that catches | `Controller.Invoke`, `Dispatch.Invoke`, `Dispatch.InvokeResolved` |
| `ERR_ZONE_REQUIRED` | a required zone was not open | `Zone.Require` |
| `ERR_EFFECT_SCOPE_CLOSED` | an effect was registered against a scope that has fully unwound | `Controller.Init`, `Effect.Perform`, `Effect.Register`, `Effect.Run` |
| `ERR_OBSERVED_STATE_BEFORE_START` | observed state was reported before the kernel dispatched the resource (its `run()` or `invoke()`), by a resource that is not a `Telo.Provider` | `Status.Set` |
| `ERR_OBSERVED_STATE_UNDECLARED` | observed state named a field the kind's `status:` does not declare | `Status.Set` |
| `ERR_OBSERVED_STATE_INVALID` | observed state did not satisfy the kind's `status:` | `Status.Set` |
| `ERR_CONTROLLER_ENTRY_POINT_MISSING` | a controller does not implement its kind's role entry point | `Controller.Create` |
| `ERR_ROLE_UNSUPPORTED` | the kernel does not host the kind's role | `Controller.Bind` |
| `ERR_RESOURCE_NOT_INVOKABLE` | a dispatch named a resource with no invocable entry point | `Dispatch.Invoke`, `Dispatch.InvokeResolved` |
| `ERR_SPAN_ATTRIBUTE_INVALID` | a span attribute name was malformed | `Span.Open` |
| `ERR_INTERPOLATION_HOLE_NOT_CONVERTIBLE` | an interpolation hole held a value CEL cannot convert to text | `Value.Expand` |
| `ERR_HOST_PATH_RELATIVE` | a computed value at a host-path slot was not absolute | `Value.Expand` |
| `ERR_MESSAGE_SYNTAX_INVALID` | a computed text is not a well-formed Message or Text, or a text to translate does not read | `Value.Expand`, `Translations.Lookup` |
| `ERR_MESSAGE_SOURCE_LANGUAGE_MISSING` | a computed text selects a plural case and the module that wrote it declares no `lang:` | `Value.Expand` |
| `ERR_MESSAGE_PLURAL_CATEGORY_INVALID` | a computed text selects a plural category the language it is written in lacks | `Value.Expand` |
| `ERR_MESSAGE_PLACEHOLDER_UNBOUND` | a text's values lack a name the text reads | `Value.Expand` |
| `ERR_MESSAGE_PLACEHOLDER_VALUE_UNSUPPORTED` | a text's value is neither a string nor a number, or a selector's is not a number | `Value.Expand` |
| `ERR_EVALUATION_LIMIT_EXCEEDED` | an evaluation of a prepared declaration cost more than its limit | `Value.Expand` |
| `ERR_MODULE_FILES_UNAVAILABLE` | a module file could not be staged or is unpinned | `Module.File`, `Module.ControllerFile` |
| `ERR_REF_UNRESOLVED` | a pointer names no reference slot of the asking instance's kind, one whose target is not a need's fulfilment, or one declaring no `callsCoReferrers`, or reaches no declaration; a `holder` names no earlier answer; a `target` created from no declaration | `Need.Resolve`, `Need.Verify`, `Ref.CoReferrers`, `Ref.Contract`, `Ref.Declaration` |
| `ERR_NEED_UNMET` | an observation does not satisfy the outermost need; `data` holds `need`, `type`, `source`, `required` and `actual` | `Need.Verify`, and the entry point whose controller reported it: `Controller.Init`, `Controller.Run`, `Controller.Invoke` |
| `ERR_NEED_OBSERVATION_INVALID` | an observation at a slot that does not observe, one missing or extra member, or a version that is not semver; or an observing slot left unreported when the entry point its deadline names returns | `Need.Verify`, and that entry point: `Controller.Init`, `Controller.Run`, `Controller.Invoke` |
| `ERR_LOCAL_REF_PENDING` / `ERR_CROSS_MODULE_REF_PENDING` | a listed translations catalog has not been created yet, or co-referrers are asked for before the application has initialized — a deferral the kernel's initialization retries, raised out of the entry point that asked | `Translations.Lookup`, `Ref.CoReferrers`, and that entry point: `Controller.Init` |
| `ERR_LISTENER_CLAIMED` | the socket held for the port is already claimed by another holder | `Listener.Claim` |
| `ERR_MANIFEST_READ_FAILED` | a manifest source of the answering kernel refused the operation; `data.error` says whether it was a source failure (with `sourceFailure`, `location`, `status`, `askedOf`, `textProblem`) or an uncoded one, and a coded refusal crosses under its own code. Also what a load is refused with when its entry manifest cannot be read; `data` belongs to the `Manifest.Read` answer, and the load's error carries none | `Manifest.Read` |
| `ERR_NATIVE_FILE_UNAVAILABLE` | no `native:` entry of that name matches the host, its staged file could not be brought to its pin, or the file could not be opened by the dynamic linker (the error names the module, the entry's platform and the missing library) | `Native.File` |
| `ERR_METRIC_INSTRUMENT_CONFLICT` | an instrument is created under a name another holds with another type or unit, or under the runtime's reserved `telo.` prefix | `Meter.Create` |

`ERR_DURABLE_SUSPENDED` and `ERR_INVOKE_CANCELLED` are **signals, not errors**.
Both ends MUST re-raise them out of any construct that catches — a `try` step, a
`catches:` block, a retry policy — and a runtime MUST NOT count either toward a
kind's declared `throws:`.

`ERR_CONTROLLER_HOST_EXITED` and `ERR_CONTROLLER_PROTOCOL_VIOLATION` are carrier
codes, in no message's `errors` list: a terminal carrier instance records one of
them as its cause, once, and every call into it fails with that code (§3.5).

## 11. Conformance

Conformance vectors live at **`sdk/controller-protocol/vectors/`** — `framing.json`,
`messages.json`, `sequences.json` and `carrier-equivalence.json` — and **they are
normative**. Each opens with a `$comment` declaring its tables so, as
`kernel/specs/durable-execution.md` §6.6 does for the typed frame. A runtime's
tests MUST execute all four, with no skip path: a row class a runner cannot
execute is a failing test, never a silent zero. A `Runtime.Exited` row's
`rendered` text (§9.2) is executed by every SDK that renders a `failure`; the
Rust SDK renders none yet and owes it with the first Rust kernel serving child
manifests.

A conforming runtime:

1. carries every message in §2, in the direction it declares, on every carrier it
   implements — and refuses a controller needing an operation the running
   generation does not name, at `Controller.Create`, with
   `ERR_CONTROLLER_HOST_INCOMPATIBLE` (§0.2);
2. reports one generation in the handshake for both carriers and refuses a
   mismatch rather than negotiating down (§0.3, §4.1);
3. compares a need's constraints kernel-side only, answering `Need.Resolve`
   for a need-type slot of the asking instance's own kind and nothing else, and
   holding every observing slot to its deadline (§7.5);
4. encodes every value as the typed frame of `kernel/specs/durable-execution.md`
   §6, and invents no second encoding (§1.3);
5. frames exactly as §3.1 says, refuses a `length` over `MAX_FRAME_LENGTH` before
   reading the body, and refuses a `Channel.Data` whose `byteLength` disagrees
   with the frame;
6. carries `session`, `id`, `type` and the payload on the envelope, partitions ids
   by parity, and sends no response for a notification (§3.2);
7. reads without blocking on dispatch, so a reentrant request is served while a
   synchronous one is outstanding (§3.4, §6.7);
8. treats a refused frame or message as terminal for the carrier instance,
   recorded once as `ERR_CONTROLLER_PROTOCOL_VIOLATION` when the kernel refused
   it or a controller on the ABI carrier refused it through `refuse` — a request,
   a notification or the kernel's response to its own request, inside or outside
   a kernel call — and as `ERR_CONTROLLER_HOST_EXITED` when a framed host closed
   its connection; ends a carrier instance only on one of those carrier events,
   never on a code a response carried; and never resynchronises and never
   restarts a host silently (§3.5);
9. keeps the carrier process's own output separate from a controller's standard
   streams, and never carries the protocol over the process's own streams (§3.6);
10. drives an effect chain as §5.4 states — lazy, stepwise, inverses registered as
    they are produced, reverted LIFO by handle, never interpreted;
11. dispatches every invocation through the kernel's chokepoint, in both
    directions (§6.1), and carries no durable run handle across (§6.2);
12. pushes cancellation rather than requiring a poll to cross (§6.3), and
    re-raises both signals out of everything that catches (§10);
13. owns compiled values kernel-side, writes a compiled node as
    `{"$teloCompiled": …}`, and evaluates no Telo expression on the controller end
    (§7.4);
14. bounds every channel by credit in bytes, delivers `Channel.Data` in `seq`
    order, and distinguishes an abnormal close from end-of-input (§8);
15. starts a child manifest as its own session and runs no kernel inside a
    controller host (§9.2);
16. executes all four vector files, in every language that implements a carrier;
17. hands a connection admitted on a held socket over as two `connection`
    channels, the inbound one beginning with the bytes read while admitting it, and
    sends no `Listener.Accept` before the claim that minted its listener is
    answered; and hands a held `udp` socket's datagrams over on the two `datagram`
    channels its claim names, one whole datagram of at most 65535 bytes per chunk
    with its numeric `peer`, refuses a claim answered in the other transport's
    form, and drops and logs a datagram the socket refuses to send (§8, §9.4).
18. hands the holder of a dispatch-only slot the proxy on every carrier, one per
    live instance, resolving that instance at each dispatch and, in process,
    answering any other member from it and recording the use (§7.1);
19. checks an instrument's identity at `Meter.Create` whether metrics are on or
    not, pushes whether they are with `Meter.Enabled`, sends no `Meter.Record`
    while they are off, and leaves a failing callback's observations out of a
    collection rather than failing it (§9.5).

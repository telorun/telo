# Telo SDK (Rust)

The Rust SDK provides the authoring surface for Telo controllers written in Rust. It defines the shared contracts (traits and lifecycle types) that controllers use to plug into the kernel, so module code stays consistent across languages.

## Crates

The SDK is three crates, one package:

- **`telorun-sdk`** (`sdk/rust`) — what a controller crate depends on, and the only one it should: the controller backends (`napi`, `native`), the bridge macros `#[controller]` and `#[function]` expand to, and every item of `telorun-sdk-core` re-exported at the same paths.
- **`telorun-sdk-core`** (`sdk/rust/core`) — everything but the backends: the serde-facing CEL value types, the typed frame, plain encodings, the value-type reader, the log record model, the controller traits and the controller-protocol conformance run. It has no features and links no backend, so a runtime (the Rust kernel) can hold all of it without compiling one in. It carries `@telorun/sdk`'s version.
- **`telorun-sdk-macros`** (`sdk/rust/macros`) — the `#[controller]` and `#[function]` attributes, re-exported by `telorun-sdk`. It carries `@telorun/sdk`'s version.

The split is a Rust packaging boundary only: each file still twins its Node counterpart in `sdk/nodejs` by name.

**The CEL value domain is not the SDK's own.** `telorun-sdk-core` depends on `telorun-cel-value` (`cel/rust/value`), the crate that declares every CEL value, its invariants and its written text, and re-exports that domain by name — as the Node SDK re-exports `@telorun/cel`'s. A controller crate still depends on `telorun-sdk` alone and reaches all of it there.

## What It Provides

> **Status:** Both backends are implemented. `napi` loads a controller into the Node.js kernel; `native` loads one into the Rust kernel (`kernel/rust`) over the C ABI in `telorun-abi`.

- **Controller trait** (`Controller`) — author-facing contract with `register`, `create`, `init`, `run`, `invoke`, and `snapshot` hooks. Implement on your struct, add `#[controller]` to the impl block, and the SDK generates the FFI bindings for the hooks the block defines.
- **Resource context** (`ResourceContext`) — per-resource handle passed to `create`. Exposes `create_type_validator(type_ref)` for resolving named or inline schemas into a `DataValidator`, and `kernel_instance_id()`, the kernel instance that owns the resource (the controller protocol's session): opaque, unique in the process, fixed for the kernel's life. Key in-process state every resource of one application must share by it, never a `static` — one process may run several kernels. It is `Ok(None)` from a host carrying none: a Node kernel released before it, and the Rust kernel, whose `abi=telo-3` carries no session. And `now()`, the current instant on the kernel's clock as a `Timestamp`, read fresh on each call — the Node kernel's `ctx.now()` under the napi backend, so a shifted clock (`TELO_HOST_CLOCK_START`) reaches it; the system clock under the native backend, which is exact because the Rust kernel refuses `TELO_HOST_CLOCK_START` (`ERR_HOST_VALUE_UNSUPPORTED`) rather than run with a clock it cannot hand on. And `clock()`, the kernel's clock as a shared `Arc<dyn Clock>` that outlives the call and is usable from any thread, `run()`'s included: `now()`, `monotonic_now()` (a `std::time::Duration` on a timeline that never steps back, no fixed origin) and `schedule(delay, fire, options)`, which calls the `Send + 'static` one-shot `fire` once and returns its `Disarm` (idempotent, safe after the timer fired; dropping it leaves the timer armed). An armed timer is pending work until it fires; one armed with `ScheduleOptions::BACKGROUND` (a renewal, a sweep — nothing awaits it) never keeps the host's run pending, which the napi backend forwards to `ctx.clock` and the native backend, whose caller blocks, has no use for. The napi backend serves the Node kernel's `ctx.clock` (a `fire` runs on the JavaScript thread and returns promptly; reads from another thread are posted to it and waited for, so never wait on such a thread from `create`, `init` or `invoke`); the native backend serves the host's real time (system time, an `Instant` reading, one timer thread), exact because the Rust kernel refuses `TELO_HOST_CLOCK_START`. **Polyglot debt:** no Rust `VirtualClock` (`on_moved`) nor `ManualClock` (with `timer_count()`, counting pending timers only) yet, shaped as the Node twins and due with their first consumer, a `kernel/rust` host clock option; a native backend speaking a carrier that opens sessions owes the session's `clock` (`Session.Open`).
- **Metrics** (`ResourceContext::meter()` / `controller_meter()`) — a `Meter` creating counters, up-down counters, histograms and gauges you record to, and observable counters, up-down counters and gauges whose callback fills an `ObservableResult` once per collection, answering a registration whose `remove()` belongs in the inverse of whatever registered it. Instruments of `meter()` are reported under the module that declares the resource, those of `controller_meter()` — what a controller records about itself — under the module that declares its kind. Under the napi backend they are the Node kernel's `ctx.meter` / `ctx.controllerMeter`: a name under `telo.`, or one created before with another kind or unit, is refused with `ERR_METRIC_INSTRUMENT_CONFLICT`, and recording costs nothing while the application attaches no metric sink. A callback's `Err` or panic is logged by the kernel and its observations are left out. Under the native backend every instrument records nothing, since the Rust kernel refuses `metrics:`. **Polyglot debt:** that meter checks no instrument identity.
- **Schema validation** (`DataValidator`) — `validate(data)` returns `Ok(())` when the value conforms, otherwise a structured error.
- **Shared error type** (`ControllerError`) — carries `code` + `message`; the kernel surfaces `code` as the structured error code. `with_unretryable()` says that the same call fails the same way again, so no retry around it repeats it; a kind states it for all its callers as `retryable: false` on the code in its `throws:`, where the Node.js kernel sets it.
- **Data exchange** — `serde_json::Value` is the universal payload type, re-exported as `telorun_sdk::Value`.
- **CEL value types** (`Timestamp`, `Duration`, `Bytes`, `Uint64`) — the CEL types JSON has no number or string for, in the form a `#[derive(Serialize, Deserialize)]` struct holds. They are serde-facing wrappers: `Timestamp` and `Duration` sit over the domain's `CelTimestamp` and `CelDuration` and convert both ways with `From`, while `Uint64` and `Bytes` mark a `u64` and a `Vec<u8>` as a CEL `uint` and `bytes`. Each implements serde's `Serialize` / `Deserialize`: it writes its plain encoding (RFC 3339 text in UTC with its fraction trimmed, seconds such as `"5400s"`, base64url, digits) and reads either that or the typed frame's tagged form. A `Timestamp` holds an instant to the nanosecond and compares as an instant, whatever offset it was written with: it reads any offset and up to nine fractional digits, refusing a tenth rather than rounding it away, and writes `2026-01-15T07:30:00Z` or `2026-01-15T07:30:00.000000001Z`. A plain `i64` is a CEL `int`; a CEL `uint` is `Uint64`.
- **The CEL value domain** (`CelValue` and what it holds) — `telorun-cel-value`'s union, re-exported: for code that handles a value dynamically rather than through a typed struct. Its sixteen variants are `Null`, `Bool`, `Int` (`i64`), `Uint` (`u64`), `Double`, `String`, `Bytes`, `List`, `Map` (`CelMap`), `Record` (`CelRecord`), `Timestamp` (`CelTimestamp`), `Duration` (`CelDuration`), `Type` (`CelTypeValue`), `Optional` (`CelOptional`), `Error` (`CelError`) and `Host` (`CelHostValue`). Re-exported beside it: `CelEvaluationCode`, `CelList` (the list a `List` holds, built with `CelList::from_iter` or `From<Vec<CelValue>>`), `PropertyMap` (the entries of a host value, built with `CelHostValue::with_entries` and read with `entries()`), `CelMapKey`, `SourceRange`, `ReservedTypeName` (the refusal of `CelHostValue::named` for a name the domain's own values carry), the constructors `cel_type_value`, `cel_some` and `cel_none`, and the functions `cel_timestamp`, `cel_timestamp_from_millis`, `timestamp_nanos`, `parse_timestamp`, `format_timestamp`, `cel_duration_from_nanos`, `duration_nanos`, `duration_nanos_from_text`, `parse_duration`, `format_duration`, `cel_map_from_entries` and `cel_map_keys`. Every one of these types can be built through those names: one with private fields through its constructor, and `CelError`, whose fields are public, by literal. Two values compare with `==` by identity in the domain, never by CEL's equality: `Int(1)` is not `Uint(1)`, and NaN equals NaN.
- **Two map representations.** A `CelRecord` is a map whose keys are all strings — what a struct, a `HashMap<String, _>` and an untagged JSON object become. A `CelMap` holds int, uint, bool and string keys together, built with `cel_map_from_entries`, which refuses a key of any other type and two keys CEL equality makes one (`1` and `1u`). A `Map` whose keys are all strings equals a `Record` of the same pairs.
- **Typed frame** (`typed_frame`) — `to_frame` / `from_frame` carry any serde value through the frame internal boundaries use (`kernel/specs/durable-execution.md` §6), byte-identical to the Node SDK on the shared conformance vectors; `encode_typed_frame` / `decode_typed_frame` do the same for a `CelValue`. Four variants have no frame and are refused on write with `ERR_TYPED_FRAME_UNENCODABLE` at the value's path: `Type`, `Optional`, `Error` and `Host`. `to_frame` / `to_value` refuse what serde hands them and the frame cannot carry — an integer beyond `i64` (a CEL `uint` is `Uint64`), a map with a key that is not an int, uint, bool or string, a map with two keys that are one key — with the same code and the JSON Pointer of the offending node (the map itself for a key). An untagged object reads as a `Record` and a tagged map as a `CelMap`; the writer orders members itself, so neither representation's own order reaches the text. A duration is written and read within protobuf's range of ±315,576,000,000 s, which is wider than the range CEL computes in.
- **Manifest paths** (`manifest_path`) — the one spelling of a place in a manifest (`routes[0].handler`, a key holding `.`, `[`, `]`, `"`, `*`, `(`, `)` or `|` quoted as `tokens["font.body"]`) and its field-path form with `[]` / `{}` wildcards: `append_concrete_key`, `join_concrete_path`, `concrete_path_below`, `concrete_path_of` / `parse_concrete_path`, `field_path_of` / `parse_field_path`, `navigate_concrete_path` and `assign_concrete_path`. The reader refuses every spelling the writer would not produce. Grammar and vectors: `sdk/manifest-path/`, run by the Node and the Rust SDK alike.
- **No plain JSON writer.** The Node SDK's `plain-json.ts`, the writer for readers outside Telo, has no Rust twin: nothing in the Rust half writes to such a reader. A Rust controller that serializes a value for one itself goes through `serde_json`, which differs from the Node writer on doubles — NaN and ±Infinity become `null` (Node writes `"NaN"`, `"Infinity"`, `"-Infinity"`) and a negative zero stays `-0.0` (Node writes `0`).

Author principle: Rust developers write Rust, nothing else. A controller crate is `Cargo.toml` + `src/*.rs` — no `build.rs`, no `package.json`, no JS tooling, no awareness of which kernel will load it.

```rust
use telorun_sdk::{controller, Controller, InvokeContext, ResourceContext, Result, Value};

pub struct MyController {
    code: String,
}

#[controller]
impl Controller for MyController {
    fn create(manifest: Value, _ctx: &dyn ResourceContext) -> Result<Self> {
        Ok(MyController {
            code: manifest["code"].as_str().unwrap_or("").to_string(),
        })
    }

    fn invoke(&self, input: Value, ctx: &InvokeContext) -> Result<Value> {
        if ctx.cancellation.is_cancelled() {
            return Ok(Value::Null);
        }
        Ok(serde_json::json!({ "echoed": input }))
    }
}
```

Place this in `modules/<your-name>/rust/src/lib.rs` and reference it from your module's `telo.yaml`:

```yaml
controllers:
  - pkg:cargo/<your-cargo-name>?local_path=./rust
```

## Functions

A callable kind (`extends: Telo.Callable` with `controllers:`) is implemented by the `Function` trait: `Config`, `Args` and `Output` are your own serde types, `create(config, ctx)` builds one instance per resource, and `call(&self, args)` answers one CEL call — synchronously, since a CEL expression has nowhere to wait. `#[function(entry = "…")]` exports it under the entry a PURL's `#fragment` names; the entry defaults to the snake_case of the type.

```rust
use serde::Deserialize;
use telorun_sdk::{function, Function, FunctionContext, Result, Timestamp, Value};

pub struct IsBefore;

#[derive(Deserialize)]
pub struct Instants { a: Timestamp, b: Timestamp }

#[function(entry = "is_before")]
impl Function for IsBefore {
    type Config = Value;
    type Args = Instants;
    type Output = bool;

    fn create(_config: Value, _ctx: &dyn FunctionContext) -> Result<Self> { Ok(IsBefore) }
    fn call(&self, args: Instants) -> Result<bool> { Ok(args.a < args.b) }
}
```

```yaml
controllers:
  - pkg:cargo/<your-cargo-name>?local_path=./rust#is_before
```

`FunctionContext` offers logging and nothing else. What `create` allocates is released by `Drop`: the kernel destroys the instance at teardown and on reload. The configuration crosses as the resource's plain JSON, and arguments and results as typed frames, so a timestamp, an int64, a `Uint64` or `Bytes` keeps its CEL type both ways; the Node kernel has already filled defaults and validated the arguments against the declared `params`, and validates the result against `returns`. An `Err` or a panic fails the calling expression as `ERR_FUNCTION_FAILED`, carrying your code — `ERR_CONTROLLER_PANIC` for a panic. A configuration the kind's schema accepted but your `Config` type cannot read fails creation with `ERR_FUNCTION_CONFIG_INVALID`: the schema and the type disagree. An `entry` must be ASCII letters, digits and underscores, or the attribute is a compile error. An instance the garbage collector releases before the kernel destroyed it still runs `Drop`; a panic there is written to stderr, since there is no caller left to report it to.

Natively a function is the `telo_function__<entry>` symbol returning `telorun-abi`'s `TeloFunction` vtable (`create`, `call`, `destroy`, `free`, with a `TeloFunctionHost` whose one slot is `log`), part of ABI version 3 (`abi=telo-3`). The Rust kernel evaluates no CEL, so it hosts no functions; under napi the entry is a namespace exporting `createFunction`.

## When to Use It

Use the SDK when building or extending Telo controllers in Rust. It is not the kernel itself; it is the contract layer that keeps controller behavior consistent across the polyglot runtime.

The SDK ships two backends, gated by Cargo features:

- `napi` — N-API bindings for the Node.js kernel.
- `native` — a C-ABI vtable export for the Rust kernel, defined in [`abi/`](abi).

**There is no default backend, deliberately.** A controller crate carries no `[features]` block, so the backend can only be chosen from outside it — and `--no-default-features` on that build would apply to the *controller* crate, not to this dependency. Each kernel therefore selects one as a dependency feature when it builds the crate:

| Kernel   | Build invocation                                            |
| -------- | ----------------------------------------------------------- |
| Node.js  | `cargo build --release --features telorun-sdk/napi`          |
| Rust     | `cargo build --release --features telorun-sdk/native`        |

A bare `cargo check` / `cargo clippy` / rust-analyzer run compiles the traits and your `impl` with no bridge at all, which is what keeps the inner loop working on a fresh clone.

**Your controller's source and `Cargo.toml` do not change between kernels.** The `Controller` trait and `serde_json::Value` are backend-independent; only the generated bridge differs.

Under napi, an integer in a `Value` your controller returns reaches the Node.js kernel as a JavaScript number when it lies within ±(2^53−1), and as a `BigInt` — a CEL `int` — beyond it, whatever its sign, so no integer arrives rounded.

`#[controller]` takes an optional `entry` naming the exported controller, which is what a `pkg:cargo` PURL's `#fragment` selects:

```rust
#[controller(entry = "writeline_controller")]
impl Controller for WriteLine { /* … */ }
```

Omit it and the entry defaults to the snake_case of the type, *and* the crate's `default` entry is exported — the one a fragment-less PURL resolves to. Two entry-less controllers in one crate collide at link time, which is the right failure: only one can be "the crate's controller".

The entry means the same thing on both backends. Natively it names the exported C symbol; under napi it becomes the export *namespace*, so the Node loader projects `module.<entry>.create`. That is also what lets one crate carry several controllers under napi, where every bridge would otherwise export a flat `create` / `register`.

The SDK covers `Telo.Operation` (`invoke`), `Telo.Service` and `Telo.Task` (`init` and `run`). `Mount`, `Provider` and `Sink` are not yet in the trait set and are added as controllers need them. The Rust kernel hosts `Telo.Operation` alone: it refuses every other role at load (`ERR_ROLE_UNSUPPORTED`), and refuses a controller defining `init` when it creates one, since `abi=telo-3` has no slot to call it through.

## Services and runnables

`init` and `run` each RETURN what undoes them, as an `EffectChain` — there is no teardown hook (`kernel/specs/revertible-effects.md`). The kernel executes the chain, keeps each step's inverse in the entry point's frame and unwinds the frame last-in-first-out at teardown, or at once when a later step fails.

- **`init(&self, ctx: &dyn ResourceContext)`** — allocates, performs no externally visible I/O. Called on the Node kernel's own thread.
- **`run(&self, ctx: &dyn RunContext)`** — makes the resource reachable; a service returns once it is. Only a `Send + Sync` controller can define it: the napi backend calls it on a thread of its own, since what it asks of the kernel waits on the kernel's thread.
- **`EffectChain`** — `EffectChain::new().effect(reason, body)`, each `body` a closure returning `Ok(inverse(...))` for what it allocated or `Ok(None)` for nothing to undo. Steps do not hand results to each other; a body captures what its inverse needs. Bodies and inverses run off the kernel's thread, so either may wait on it.
- **`RunContext`** — handed to `run` and nothing else, borrowed for the call: a claim cannot be written in `create` or `init` (it does not compile), and nothing built on it outlives `run` except what `run` returns. It carries `cancellation()` (the run's token), `acquire_hold(reason)` — a kernel hold, which keeps the application running while held, answered as the inverse that releases it, to place in the chain — and the claim.

**A held socket is claimed, not bound** (`kernel/specs/controller-protocol.md` §9.4). A kind typing an endpoint `Telo.ListenAddress` claims the endpoint's port in `run` before binding it, and serves the held socket instead when the claim answers one — a socket the embedding host holds, or one a kernel bound for a port supplied `0`:

- `claim_listener(port)` answers a `ClaimedListener` — `address()`, `supplied_by()` (`ListenerSupplier::Host` or `Kernel`), a blocking `accept()` and `release()` — or `None`, and the server binds as usual then. `accept()` yields each connection handed over as a `HandedConnection`: `peer()`, `std::io::Read` (beginning with the bytes the holder read while admitting it; `Ok(0)` is the peer's end, and a connection that failed reads as an error, never as its end), `std::io::Write` (returning once the bytes are taken) and `close(error)`, which ends it, or with a `CloseError { code, message }` resets it. A connection dropped unclosed is ended. After the release, `accept()` yields the connections handed over before it, then `None`.
- `claim_datagram_listener(port)` answers a `ClaimedDatagramListener` — the same `address()`, `supplied_by()` and `release()`, a blocking `recv()` yielding a `HandedDatagram { peer, data }`, one whole datagram, and `send(data, peer)` — or `None`. `send` returns once the datagram is taken and is refused, as `ERR_INVALID_VALUE`, only for what is decided before the socket: after the release, a `peer` outside the numeric grammar (`read_peer`: an IPv4 address, or a bracketed IPv6 one with an optional `%zone`, then `:` and a port 1–65535 — never a name, so nothing resolves one), or more than `MAX_DATAGRAM_BYTES` (65535). The socket's own refusal is dropped and logged by the kernel as `telo.listener.send_refused`.
- A port another server already claimed is `ERR_LISTENER_CLAIMED`. Both claimed types are `Send + Sync`: share one through an `Arc` between the thread serving it and the inverse that releases it.
- Under napi, at most 128 connections wait for `accept()` — one arriving past them is closed with `ECONNREFUSED` — and at most 262144 bytes of datagrams wait for `recv()`; one that would pass that is dropped, as a full receive buffer drops one.
- `listener_claim_answer_form(transport, answer)` reads a `Listener.Claim` answer for a carrier's controller end, refusing one in the other transport's form as `ERR_CONTROLLER_PROTOCOL_VIOLATION`. The Rust SDK speaks no carrier yet; the generation-10 carrier implements the same `RunContext` members over §8 channels.

```rust
use std::io::Write;
use std::sync::Arc;
use telorun_sdk::{
    controller, inverse, ClaimedListener, Controller, ControllerError, EffectChain, ResourceContext, Result, RunContext, Value,
};

pub struct Hello { port: u16 }

#[controller]
impl Controller for Hello {
    fn create(manifest: Value, ctx: &dyn ResourceContext) -> Result<Self> {
        let port = manifest["listen"]["port"].as_u64().and_then(|port| u16::try_from(port).ok());
        Ok(Hello { port: port.ok_or_else(|| ControllerError::new("ERR_HELLO_PORT", "listen.port is no port"))? })
    }

    fn run(&self, ctx: &dyn RunContext) -> Result<EffectChain> {
        let hold = ctx.acquire_hold("hello")?;
        let Some(claim) = ctx.claim_listener(self.port)? else {
            return Err(ControllerError::new("ERR_HELLO_UNHELD", "no socket is held for the port"));
        };
        let claim = Arc::new(claim);
        let serving = claim.clone();
        std::thread::spawn(move || {
            if let Err(err) = greet_each(&serving) {
                eprintln!("hello: {err}");
            }
        });
        Ok(EffectChain::new()
            .effect("kernel hold", move || Ok(Some(hold)))
            .effect("held socket", move || Ok(inverse(move || claim.release()))))
    }
}

fn greet_each(claim: &ClaimedListener) -> Result<()> {
    while let Some(mut connection) = claim.accept()? {
        connection.write_all(b"hello\n").map_err(|err| ControllerError::new("ERR_HELLO_WRITE", err.to_string()))?;
        connection.close(None)?;
    }
    Ok(())
}
```

Under napi the bridge exports `run` as `runWith(ctx, invokeCtx)`, which the Node kernel's loader projects as the instance's `run`, handed the resource context `create` received.

## Errors

Telo distinguishes two kinds of failure from an operation or a task:

- **Operational failures** — anything other than a declared domain error. In the current Rust surface, this is any `ControllerError` whose `code` is not declared in the controller's `Telo.Definition`, plus panics, I/O failures, validator rejections (`ERR_VALIDATION_FAILED`), and serde errors (`ERR_JSON`). These propagate to the kernel's infrastructure layer (HTTP → Fastify 5xx, sequence → bubbles up) and represent bugs or environment failure.
- **Domain failures** — errors whose `code` is part of the invocable's public contract (e.g. `UNAUTHORIZED`, `EXPIRED`). Route handlers match on the code via `catches:` entries; sequences handle them in `try`/`catch`. The Node.js SDK exposes a dedicated `InvokeError` type for this channel; the Rust SDK uses `ControllerError` with a declared `code` for now, and will gain a structured-error type matching the Node.js shape as the channel solidifies on the Rust side.

```rust
use telorun_sdk::{ControllerError, Result, Value};

fn verify(token: &str) -> Result<Value> {
    if token.is_empty() {
        return Err(ControllerError::new(
            "UNAUTHORIZED",
            "Token missing or invalid",
        ));
    }
    Ok(Value::Null)
}
```

A `ControllerError` your controller returns crosses to either kernel as two fields, never as text. The Rust kernel reads `code` and `message` from the C ABI's error payload. On the Node.js kernel, the napi bridge throws a JavaScript error whose `.code` is the controller's code and marks it as the controller's own, and the loader re-raises it as an `InvokeError`. So `try:` / `catches:` match a Rust controller's code the same way they match a JavaScript controller's, from `register`, `create` and `invoke` alike. Except where a call back into JavaScript threw: that exception is still pending and is what reaches the kernel, whatever code the controller returns in its place.

A value the napi bridge cannot hand to the controller — a byte chunk, a stream, anything JSON cannot represent — is refused before `invoke` runs. That refusal is the bridge's, not the controller's error, so it fails the dispatch with `ERR_EXECUTION_FAILED` and napi's message, as a JavaScript controller's plain `Error` does — a `catch:` sees it as `INTERNAL_ERROR`.

Controllers that return domain errors **must** declare their codes in their `Telo.Definition`:

```yaml
kind: Telo.Definition
metadata: { name: VerifyToken }
extends: Telo.Operation
throws:
  codes:
    UNAUTHORIZED: { description: Missing or invalid token. }
    EXPIRED:
      description: Token is past its expires_at.
      data:
        type: object
        properties:
          expiredAt: { type: string, format: date-time }
        required: [expiredAt]
```

Undeclared codes emit an `${kind}.${name}.InvokeRejected.Undeclared` observability event — the analyzer catches these statically, regardless of which SDK the controller is written in.

Composers that propagate rather than originate codes can declare:

```yaml
throws:
  inherit: true   # union of everything I call (requires x-telo-step-context)
  # or
  passthrough: true   # union is whatever my inputs.code resolves to (Run.Throw-style)
```

`inherit` is driven by the analyzer's dataflow pass over `x-telo-step-context` arrays. See [modules/run/docs/structured-errors.md](../../modules/run/docs/structured-errors.md) for the end-to-end flow.

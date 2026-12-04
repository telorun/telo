---
status: draft
priority: medium
depends-on: [listeners-and-protocols.md]
packages: [kernel, sdk, analyzer, cli, embed, bindgen, opentelemetry, modules/http-server, docs, apps/authoring-agent, apps/hub]
refinement: not-started
---

# Embedding Telo in a Node application

## Problem

A Node application cannot use a Telo module as a library. The only way in is the kernel the CLI drives: construct a `Kernel` with manifest sources, `load()`, `boot()`, then `invoke("<Kind>.<name>", inputs)` and `teardown()`. It works for one shape — a host calling an invocable of a root Application — and fails a regular app everywhere else:

- **It rewrites the host's process.** `boot()` replaces `process.env` with a locked proxy for the whole process (the warning bound to whichever kernel booted first), patches `BigInt.prototype.toJSON` globally, and writes `ESBUILD_BINARY_PATH`. The registry controller bundles resolve `@telorun/sdk` from is overwritten by every later kernel, so two Telo modules in one process — a host's test suite — are not sound.
- **Nothing is typed.** `invoke` is `any → any`, though the manifest declares `inputType`, `outputType` and `throws`. A declared `integer` comes back as a `bigint`, which the host's own `JSON.stringify` then throws on (or silently serializes through the global patch).
- **The surface is whatever the root happens to name.** The host addresses resources by `Kind.name` in the root Application; renaming an internal resource breaks the host, and a library's exported resources are unreachable. A `Telo.Library` root is refused outright.
- **Calls go one way.** The host passes values (`variables`, `secrets`, `ports`, `needs`) but cannot give the manifest a function or object to call — a payment client, a repository, the host's own business logic.
- **HTTP cannot be mounted.** `Http.Server` binds its own socket or a host-supplied connection; no Node request listener or WHATWG fetch handler exists, so an Express, Fastify or Next app cannot serve a Telo API under one of its routes.
- **Observability goes to stderr.** Sinks come only from the root Application's `logging:` / `tracing:`; the host's logger and tracer are not reachable, and a host span is not the parent of Telo's.
- **Production boots build.** Opening a module with local controllers bundles them with esbuild and writes caches beside the manifest at first use; the `Kernel` export carries ~200 CLI and publishing internals with no supported subset.

## Constraints

None.

## Surface

**Added**

- `@telorun/embed` — MIT, on the telo version line: `open(source, options)` → a module instance with `invoke(name, inputs, { signal, deadline })`, `run(name, { signal })`, `serve(name, { basePath })`, `close()`, `[Symbol.asyncDispose]`; options `variables`, `secrets`, `resources`, `needs`, `logging: { sinks }`, `tracing: { sinks, context }`; re-exports `InvokeError`, `isInvokeError` and the SDK value factories for timestamps and durations
- `serve()` endpoint members `admit(socket, head)`, `fetch(request)`, `requestListener(req, res)`, `upgrade(req, socket, head)`
- `@telorun/bindgen` — MIT, on the telo version line: emits typed bindings from a library surface (the host flavour here; the code-module flavour for code-authored modules)
- `@telorun/opentelemetry` — MIT, on the telo version line: `traceSink({ spanProcessor })`, `logSink({ loggerProvider? })`, `activeTraceContext`
- `telo add <source> [--as <Alias>]` — in a Node package holding no module entry, resolves and pins `source` and writes its host binding
- `imports/<Alias>.ts` — the committed host binding at the package root (nearest `package.json`): the source, its pin, the surface digest, a typed `<Alias>.open({ from?, … })`, the per-export failure type `<Alias>.InvokeError<"<export>">` and its guard `<Alias>.isInvokeError(error, "<export>")`
- `telo build <module> --out <dir> [--platform <os/arch[/libc]>] [--abi <family>-<version>]` — writes a built tree of a Library or Application that opens without building or writing
- `x-telo-listener: { protocol }` — annotation marking a serving kind's inbound-endpoint field and its protocol
- `X_TELO_LISTENER_INVALID` / `ERR_X_TELO_LISTENER_INVALID` — a malformed `x-telo-listener`, or two listeners of one protocol on one kind
- `EMBED_INPUT_UNBINDABLE` / `ERR_EMBED_INPUT_UNBINDABLE` — a required `resources:` input whose kind is concrete, which a host cannot fill
- `ERR_EMBED_ROOT_NOT_LIBRARY` — `open` was given an Application
- `ERR_EMBED_BINDING_STALE` — the opened module's surface differs from the one the binding was generated from
- `ERR_LISTENER_UNDECLARED` — `serve` named an export whose kind declares no listener
- `kernel/specs/embedding.md` — the language-neutral embedding contract: surface, value codec per language, lifecycle, refusals
- `kernel/specs/embedding-vectors.json` — conformance vectors every embedding implementation runs
- `docs/guides/embedding.md` — the published guide

**Changed**

- `telo upgrade` — in a host package, moves each binding's pin and regenerates its types
- `telo package` — builds through `telo build`, then wraps the tree in its carrier
- `telo describe -o json` — a Library's outline carries its `surface`: exports with resolved contracts and per-code `throws` data schemas, inputs with each abstract slot's contract, and each export's listener protocol
- `kernel/specs/packaged-application.md` — describes the built tree and its index as a standalone artifact
- `Listener.Claim` (controller protocol §9.4) — states the carriers the claimer accepts (`connection`, `http`); answered from a host-held port socket, a host request binding, or nothing
- `ctx.claimListener` — takes the accepted carriers; its accept callback receives an http exchange when the host binds requests
- `Http.Server` — `listen.port` declares `x-telo-listener: { protocol: http }`; serves the `http` carrier
- `modules/http-server/docs/host-supplied-sockets.md` → `modules/http-server/docs/serving-through-the-host.md` — covers the socket and the request binding
- `process.env` guard — installed by the CLI for the processes it starts, never by the kernel
- `BigInt.prototype.toJSON` — no longer installed by any Telo process

**Removed**

- `enableBigIntJson` (`@telorun/kernel`), `isBigIntJsonEnabled` and `BIGINT_JSON_INSTALLED_KEY` (`@telorun/sdk`)

## Solution

**The host stands where an importer stands.** The embedding root is a `Telo.Library` — the WebAssembly component-model shape: the library's `variables`, `secrets`, `resources` and `needs` are what the host supplies, and its `exports.resources` are what the host calls, by export name alone. `open` refuses an Application with `ERR_EMBED_ROOT_NOT_LIBRARY`; `telo run` and `telo package` keep refusing a Library root. `telo check` judges an embedded library as it judges any library — the embedding adds no rule of its own beyond the unbindable-slot check below. An Application whose behaviour a host wants moves it into a library once; the Application then imports that library.

**`@telorun/embed` is the supported surface.** `open(source, options)` takes a module path, an `oci://` reference or a built tree, loads and analyzes it exactly as `telo check` would (refusals are the SDK's `RuntimeError` carrying located diagnostics), then initializes every resource of the library. It starts nothing: a library has no `targets:`.
- `invoke(name, inputs, { signal, deadline })` calls an exported invocable. The `AbortSignal` and absolute deadline become the call's cancellation and remaining deadline. A failure is an `InvokeError` with `code`, `message`, `data` and `displayMessage`; `ERR_DURABLE_SUSPENDED` crosses unchanged. A non-exported name is `ERR_RESOURCE_NOT_FOUND`.
- `run(name)` runs an exported Runnable or Service as an importer's `targets:` would. It resolves when a Runnable completes or a Service has started.
- `close()` and `await using` refuse new calls, cancel calls in flight, answer served endpoints `503`, unwind every effect and resolve once everything is released. `close()` is idempotent.
- The kernel installs no signal handler and exposes no hold; the host owns its process. There is no reload API: a host reloads by opening a new instance and closing the old one, which is what `telo run --watch` does per edit.

`Kernel` stays an export for the hosts on the telo line that run Applications (the CLI, runners, the desktop host), documented as unsupported for anyone else.

**Configuration is passed, never read.** An embedded library reads nothing from the host's environment or argv, and `TELO_NEED_*` / `TELO_HOST_*` are not consulted. Every need is the host's to supply, including kernel-declared ones (`Telo.DurableDirectory`, `Telo.PublicUrl`). A missing, unknown or invalid input is refused with the codes the import controller already uses, naming the option path. Machine installation settings (`TELO_CACHE_DIR`, `TELO_OCI_MIRRORS`, `TELO_SOURCE_MIRROR`) are read as today.

**The host implements abstract slots.** A host value fills a library `resources:` input whose kind is a `Telo.Abstract`; a callable abstract is matched by signature, as today. The kernel stands the value up as the input's borrowed instance and enforces the abstract's contract at every call: `inputType` before, `outputType` after, the `throws` ceiling with an undeclared failure reported as `ERR_EXECUTION_FAILED`.
- A host value implements the SDK instance contract of the abstract's capability: `Telo.Invocable` (also as a bare function of inputs and `{ signal, deadline }`), `Telo.Runnable`, `Telo.Service`, `Telo.Provider`, `Telo.Sink` or `Telo.Callable`.
- `Telo.Mount` is refused, since its attach contract is the service kind's, not the SDK's. `Telo.Type` has no instance.
- A required input of a concrete kind cannot be filled. It is refused with `ERR_EMBED_INPUT_UNBINDABLE` at `open` and `EMBED_INPUT_UNBINDABLE` at `telo add`; the message names the remedy, a wiring library that declares the concrete resource from variables.

Static analysis and Studio see an ordinary declared library input.

**Values cross through one codec**, stated per language in `kernel/specs/embedding.md` and pinned by its vectors. For Node:

| Declared | Host receives | Host may pass |
|---|---|---|
| `integer` | `number` | `number` or `bigint` |
| `uint` | `bigint` | `bigint` |
| `bytes` | `Uint8Array` | `Uint8Array` |
| timestamp, duration, value types with members | the SDK value | the SDK value |
| string-keyed maps | plain objects | plain objects |

An `integer` output beyond ±(2^53−1) is refused with `ERR_OUTPUT_INVALID`, naming the path; it is never truncated. Undeclared outputs follow the same rule by value.

**The kernel mutates no process global, in one mode.** The `process.env` guard leaves the kernel: the kernel reports the env names its tree declares, and the CLI installs the guard for the processes it owns. `BigInt.prototype.toJSON` is installed by nobody, so a module behaves the same under `telo run` and embedded. Every Telo JSON boundary — the logging encoders, the kernel's own writes, every standard-library serializer, `Http.Server`'s reply serializer for undeclared bodies first — writes through the SDK's `toPlainJson`. A controller handing values to third-party code converts the same way, as it already must for durations, timestamps and `uint`. The esbuild executable path is passed in the child-process environment the kernel builds. The realm registry is keyed by telo version and never overwritten, so many instances, of two telo versions too, share one process.

**Inbound surfaces mount into the host's server.** A serving kind marks its inbound-endpoint field with `x-telo-listener: { protocol }`, the protocol taken from the protocol table of the `listeners:` plan. The analyzer has one reader for the annotation and checks that a `listeners:` entry's protocol agrees with the protocol of the field reading it.
- **The claim.** `Listener.Claim` states the carriers the server accepts: `connection` (bytes, as today) and `http` (a request exchange, bound in Node to the `IncomingMessage` / `ServerResponse` pair plus upgrade). The kernel answers it from whatever owns the endpoint: a host-held port (the existing socket seam runners and the desktop host use), a host request binding, or nothing, in which case the server binds its own socket.
- **`serve(name, { basePath })`** binds the listener of export `name` to the host and runs it. The returned endpoint has `admit` for every protocol, and for `http` also `fetch`, `requestListener` and `upgrade`. Bodies stream both ways. `basePath` is stripped from the request target and carried on the exchange, so the server builds external URLs correctly. No socket is bound.
- **`Http.Server`** serves the `http` carrier through its captured request handler, so every mount — `Http.Api`, `Http.Static`, `Http.Reference`, MCP, UI, CRUD and chat endpoints — is served unchanged.

The core names only protocols and the web and Node standard shapes, never a module.

**Observability reaches the host's stack.**
- **Sinks.** `logging.sinks` and `tracing.sinks` take objects implementing the SDK's log and trace sink contracts. They are attached exactly as listed sinks are, and any log sink suppresses the console fallback.
- **Trace context.** `tracing.context` is a host function returning a W3C Trace Context carrier. It is read at every `invoke`, every `run` and every served request, so Telo's spans continue the host's active span. On a served request it takes precedence over the request's `traceparent` header.
- **OpenTelemetry.** `@telorun/opentelemetry` supplies `traceSink({ spanProcessor })`, which hands each finished span, with Telo's ids kept, to the host's OpenTelemetry span processor; `logSink({ loggerProvider? })` over the Logs API, defaulting to the global provider; and `activeTraceContext`, which reads the active span context directly, so a host whose global propagator is not W3C (B3, say) still yields a `traceparent`.

**Builds are artifacts, not modes.** `telo build <module> --out <dir>` writes the tree `telo package` places inside an executable: the entry and its local modules built, a sealed `cache/` holding the warmed closure, and the payload index with its `analysisKey`. It accepts a Library or an Application root and refuses a layer missing for a named `--platform` / `--abi` target. `telo package` becomes build-then-wrap.
- Opening a **built tree** never builds and never writes; anything missing is refused, naming `telo build`.
- Opening a **source** builds and caches as `telo run` does, under the existing cache-root resolution.

The tree is never input to the host's bundler. It ships as a directory beside the host's build output and is named by `from`.

**Types come from a pinned binding.** `telo add <source> [--as <Alias>]` in a Node package resolves and pins the source and writes the committed `imports/<Alias>.ts`; `telo upgrade` moves the pin and regenerates it. The binding gives:
- `<Alias>.open({ from?, variables, secrets, resources, needs, logging, tracing })`, which opens the recorded source, or the built tree at `from`. It refuses with `ERR_EMBED_BINDING_STALE`, naming `telo upgrade`, when the opened surface's digest differs from the binding's.
- `invoke` and `run` typed per export, and `serve` typed by the export's listener protocol.
- Each input slot typed by its abstract's contract.
- Failures per export: `<Alias>.isInvokeError(error, "<export>")` narrows `unknown` to `<Alias>.InvokeError<"<export>">`, a discriminated union of that export's declared codes, each with its `data` type, plus the ambient codes. At runtime it checks the value is an `InvokeError` whose code is in that export's set, which the binding embeds.

The analyzer owns the library surface reading, the same one `telo describe -o json` prints. `@telorun/bindgen` turns it into TypeScript. The code-authored-modules plan reuses `@telorun/bindgen` for its module bindings.

**The contract is language-neutral.** `kernel/specs/embedding.md` and `kernel/specs/embedding-vectors.json` hold the surface, the codec table per language, the lifecycle and the refusals, and the Node implementation runs the vectors. A Rust embedding (`telorun-embed`) implements the same contract once the Rust kernel can host it.

**Everything else follows.**
- **Published docs:** `docs/guides/embedding.md`, written about an invented `acme` project; a host-binding section in `docs/extend/library-resource-inputs.md`; the CLI reference for `telo add`, `telo build` and host-package `telo upgrade`; every new code in `docs/reference/diagnostics.md`; the benefits-ledger entry; the SDK guide's rule for third-party JSON boundaries.
- **Authoring agent and hub:** the authoring-agent primer and the hub's library-design guide learn libraries designed for embedding (exports, abstract ports, an exported server).
- **Static/runtime agreement:** `tests/check-run-agreement.yaml` gains rows for `EMBED_INPUT_UNBINDABLE` and `X_TELO_LISTENER_INVALID`.
- **Licensing and releases:** `@telorun/embed`, `@telorun/bindgen` and `@telorun/opentelemetry` join `release.groups.telo` and the MIT list checked by `pnpm run check:licenses`. `telo release floor` runs for `modules/http-server`.
- **Repo guides:** the root `CLAUDE.md` states that `@telorun/embed` is the supported surface, that `Kernel` is internal, and that the kernel mutates no process global.

## Decisions

- **Library-only embedding root**: `exports.resources` plus declared inputs is Telo's one analyzable contract for a consumed module. Embedding an Application is rejected because every internal resource name would become host API, and because an Application's env, argv, ports, sinks and `targets:` belong to the host process.
- **A new `@telorun/embed` package**, not a facade inside `@telorun/kernel` and not `Kernel` itself. A subpath would publish the kernel's footprint under the same name, and `Kernel` would freeze ~200 internal exports. `@telorun/node` names the platform and `@telorun/runtime` names the kernel's role; "embedding" is the word V8, Lua, CPython, Deno and wasmtime use.
- **Explicit inputs, no env opt-in**: the need table already says a Library root's needs come from the importer. Reading the host's environment would make one library behave differently per process.
- **Host values fill abstract slots only**: a host object standing in for a concrete kind would imitate a controller's private interface. Registering a whole controller from the host (the Benthos plugin model) is rejected because the kind would exist only in that process, breaking `telo run`, Studio, the hub and the Rust kernel.
- **`integer` ↔ `number`, refused past 2^53**: JS hosts converge on `number` (Drizzle, ts-proto options). BigInt everywhere would cost every host a conversion at every use and at every JSON boundary.
- **No process-global mutation and no embedded-mode flag**: process policy belongs to whoever owns the process. A flag would switch between two hard-coded behaviours, and installing `toJSON` only when absent would make behaviour depend on the host.
- **`open` starts nothing**: a host must be able to open a library without binding sockets or arming schedules. Services start through `run` or `serve`.
- **The request-level claim is keyed by the exported resource**, not by a listener or port name: those names exist only on an Application root. The protocol is a declared fact of the kind, so `serve` is typed statically.
- **Fetch handler plus Node request listener**: the fetch handler is the convergence of Hono, Next, Deno, Bun and Workers, and the request listener is what Express, Connect and Koa accept. Rejected: connection-only (Express and Next cannot hand a request back as a socket) and per-module adapters (the host would name modules).
- **Failure guard keyed by export name**: declared codes belong to each export's contract, so a module-wide union (tRPC's `isTRPCClientError` shape) would accept another export's code. Export-named members on the binding would collide with `open`. A result union (neverthrow) is rejected because cancellation and `ERR_DURABLE_SUSPENDED` must stay thrown.
- **The OpenTelemetry sink feeds a span processor, not an exporter**: the processor is where OpenTelemetry hands off finished spans. Taking an exporter would run a second batching pipeline the host must tune separately.
- **Observability adapters at the edge**: W3C Trace Context and OTLP belong in the core. An OpenTelemetry API dependency in `@telorun/embed` would land on every host, including the ones that do not use it.
- **`telo build` produces an artifact; opening never switches modes**: a built tree has nothing to build, so no frozen flag is needed. `telo package` produces an executable, and `telo install` warms in place without building local modules.
- **A committed, pinned binding through `telo add`**: TypeScript cannot read YAML at compile time, and an unpinned `telo types` output would drift silently. `@telorun/bindgen` sits below both its consumers, so a host never depends on the authoring builder.
- **Rust is its own plan**: this plan writes the language-neutral spec and vectors. The `telorun-embed` crate waits for the Rust kernel to load a library root, invoke by name and tear down.

## Complete example after the change

An `acme` shop keeps its Express server and uses a Telo library for ordering. The library, `orders/telo.yaml`:

```yaml
kind: Telo.Library
metadata:
  name: Orders
  version: 1.0.0
  description: >-
    Takes orders for an online shop: validates an order, charges the customer through
    a payment provider the importer supplies, and serves an HTTP API for placing orders.
    A declined payment is reported with the provider's reason and answered as payment
    required.
  license: MIT
imports: { Http: oci://ghcr.io/telorun/http-server@<version> }
variables:
  currency: { type: string, default: EUR }
  port: { type: integer, default: 8080 }
resources:
  payments: { kind: Self.PaymentGateway, description: Charges the customer for an order. }
exports:
  kinds: [PaymentGateway]
  resources: [placeOrder, storefront]
---
kind: Telo.Abstract
metadata:
  name: PaymentGateway
  description: >-
    Charges an amount in minor units for one order and returns the charge's identifier.
    A refused payment fails with PAYMENT_DECLINED and the provider's reason.
capability: Telo.Invocable
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [orderId, amount, currency]
    properties:
      orderId: { type: string }
      amount: { type: integer, minimum: 1 }
      currency: { type: string }
    additionalProperties: false
outputType:
  kind: Telo.JsonSchema
  schema: { type: object, required: [chargeId], properties: { chargeId: { type: string } }, additionalProperties: false }
throws:
  codes:
    PAYMENT_DECLINED:
      description: The payment provider refused the charge.
      data: { type: object, required: [reason], properties: { reason: { type: string } } }
---
kind: Telo.Sequence
metadata: { name: placeOrder }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [orderId, amount]
    properties:
      orderId: { type: string, minLength: 1 }
      amount: { type: integer, minimum: 1 }
    additionalProperties: false
steps:
  - name: charge
    invoke: !ref payments
    inputs:
      orderId: !cel "inputs.orderId"
      amount: !cel "inputs.amount"
      currency: !cel "variables.currency"
outputs:
  orderId: !cel "inputs.orderId"
  chargeId: !cel "steps.charge.result.chargeId"
---
kind: Http.Api
metadata: { name: ordersApi }
routes:
  - request:
      path: /orders
      method: POST
      schema:
        body:
          type: object
          required: [orderId, amount]
          properties: { orderId: { type: string }, amount: { type: integer } }
    handler: !ref placeOrder
    inputs:
      orderId: !cel "request.body.orderId"
      amount: !cel "request.body.amount"
    returns:
      - status: 201
        content: { application/json: { body: { orderId: !cel "result.orderId", chargeId: !cel "result.chargeId" } } }
    catches:
      - when: !cel "error.code == 'PAYMENT_DECLINED'"
        status: 402
        content: { application/problem+json: {} }
---
kind: Http.Server
metadata: { name: storefront }
openapi: { info: { title: Orders, version: 1.0.0 } }
listen: { port: !cel "variables.port" }
mounts:
  - { path: /api, mount: !ref ordersApi }
```

In the Express app, `telo add ./orders` writes `imports/Orders.ts`. CI runs `telo build ./orders --out dist/orders`. The app then:

```ts
import express from "express";
import { Orders } from "./imports/Orders.js";
import { activeTraceContext, traceSink } from "@telorun/opentelemetry";
import { spanProcessor } from "./telemetry.js";

await using orders = await Orders.open({
  from: process.env.NODE_ENV === "production" ? "./dist/orders" : undefined,
  variables: { currency: "USD" },
  resources: {
    // Typed by PaymentGateway's contract; the kernel checks inputs, output and throws.
    payments: async ({ orderId, amount, currency }, { signal }) => {
      const charge = await stripe.charges.create({ amount, currency, metadata: { orderId } }, { signal });
      return { chargeId: charge.id };
    },
  },
  tracing: { sinks: [traceSink({ spanProcessor })], context: activeTraceContext },
});

const app = express();

// Served by Telo at /shop/api/orders; no socket is bound.
const storefront = await orders.serve("storefront", { basePath: "/shop" });
app.use("/shop", storefront.requestListener);

// Called directly, typed both ways.
app.post("/checkout", express.json(), async (req, res) => {
  try {
    const { chargeId } = await orders.invoke("placeOrder", { orderId: req.body.id, amount: req.body.total });
    res.json({ chargeId });
  } catch (error) {
    if (Orders.isInvokeError(error, "placeOrder") && error.code === "PAYMENT_DECLINED") {
      return res.status(402).json({ reason: error.data.reason });
    }
    throw error;
  }
});

app.listen(3000);
```

Verify:
- **Types.** A misspelled input key, a `payments` result without `chargeId`, or comparing `error.code` to a code `placeOrder` does not declare is a TypeScript error. At runtime, `Orders.isInvokeError` returns false for a code outside that export's set.
- **Tracing context.** With a B3 propagator registered globally, `activeTraceContext()` still returns a `traceparent`.
- **Stale binding.** Editing the abstract's contract and starting without `telo upgrade` fails at `open` with `ERR_EMBED_BINDING_STALE`.
- **Host globals.** After `open`, `process.env` is the host's own object, and a host-defined `BigInt.prototype.toJSON` is unchanged.
- **Mounting.** `POST /shop/api/orders` answers through Express with no socket bound. A declined charge answers `402`.
- **Tracing.** The host's request span is the parent of Telo's spans in the host's exporter.
- **Built tree.** Opening `dist/orders` on a read-only filesystem writes no byte. Deleting a bundle from it is refused, naming `telo build`.
- **Shutdown.** Leaving the `await using` scope releases every connection and timer, and the process exits with no `process.exit`.

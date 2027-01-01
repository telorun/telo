---
sidebar_label: Authoring a Module
slug: /extend/authoring-a-module
description: Add new resource kinds to Telo — declare a Telo.Definition, implement a controller, and wire them together so the kernel can run your kind.
---

# Authoring a module

Everything Telo runs is a resource of some *kind* — `Http.Server`, `Telo.Sequence`, `Console.WriteLine`. A module adds new kinds to the runtime. Each kind has two halves:

1. **Declaration** — one `Telo.Definition` document per kind in the module's `telo.yaml`. It registers the kind, names its [role](../../kernel/docs/capabilities.md), points at a controller, and declares the typed input/output schemas.
2. **Implementation** — a *controller* package (Node.js, Rust, …) that exports a `create()` function returning an instance which implements the role's entry point.

The kernel binds them: when a resource of your kind is initialized, it loads the controller named by the definition's PURL and calls `create()` to get the live instance.

This guide covers the controller-backed path. Two ways skip the controller entirely and build a kind in YAML: if your kind is a **composition of kinds that already exist**, see [Templated Definitions](./templated-definitions.md); if it is **one existing kind, specialized** (a preconfigured client, a narrowed variant), `extends` that kind and map its config with `base:` — see [Kind Inheritance](./kind-inheritance.md). Prefer either whenever it fits; reach for a controller when you need a runtime API the kernel doesn't expose.

This guide walks the smallest real example — `Console.WriteLine` — from declaration to a published, importable kind. For the field-by-field reference, see [Resource Definition](../../kernel/docs/resource-definition.md).

## The module file

A reusable module is a `Telo.Library` (importable). Its first document declares identity and what it exports:

```yaml
kind: Telo.Library
metadata:
  name: Console
  version: 0.9.0
exports:
  resources:
    - writeLine
```

`metadata.name` is the module's own name. The prefix on its kinds is the **alias the importer chooses** in its `imports:` map (`Console: oci://…/console@<version>` gives `Console.<Kind>`; another alias gives another prefix). See [Module System](../../kernel/docs/modules.md) for imports, aliases, and exports.

### Provenance

`metadata` also takes optional descriptive fields — `description`, `repository`, `homepage`, `license`, and `documentation`:

```yaml
metadata:
  name: Console
  version: 0.9.0
  description: Write lines to stdout and read them back from stdin.
  repository: https://github.com/telorun/telo
  homepage: https://telo.run/modules/console
  license: MIT
  documentation: https://hub.telo.run/module/oci/ghcr.io/telorun/console/
```

These are purely descriptive. Nothing resolves, fetches, caches, or publishes by them — a module's location is its ref, never its metadata — so they are safe to change without affecting how anyone imports the module.

Because nothing in the kernel branches on them, a mistyped one has no failure mode that would ever surface it — so `telo check` validates the block instead: known fields are type-checked, and an unrecognized key is reported only when it is a near-miss of a known one (`licence:` → did you mean `license`). The vocabulary stays open, so a key of your own passes untouched.

There is no `authors` or `maintainers` field, deliberately. Registration is open and unauthenticated, so a self-declared author verifies nothing; the hub derives a **publisher** from the ref's host and organisation instead, because ownership is a property of the host that serves the module.

Publishing projects them into the destination's own metadata surface. An OCI publish maps them onto the standard `org.opencontainers.image.*` annotations (`repository` → `source`, `license` → `licenses`), which is what makes a published package show a description and link back to its source in registry UIs.

`license` names the license; a `LICENSE` file beside `telo.yaml` is its text, and publishing carries that file in the artifact with no `files:` entry. Ship both — a license named without its text and copyright line cannot be honoured by whoever redistributes the module.

Note the field is `repository`, not `source`: inside the `imports` map, `source:` already means "where to fetch a dependency from", and reusing the word for "where this module is developed" in the same file would be ambiguous.

### Categories

`metadata.categories` says what your module is about. The hub groups its browse view by it, and the editor filters the "add resource" picker with it, so a reader who does not know your module exists can still land on it:

```yaml
metadata:
  name: CacheRedis
  categories: [Performance, Storage]
```

Write them as you want them read — they are display labels, not identifiers. The hub derives the matching key itself (`AI` → `ai`), so casing and punctuation never split a group, and a filter URL stays clean (`?category=ai`) while the UI still prints `AI`.

The list is unordered — entries carry equal weight, and the module appears under each. The vocabulary is **open**: a category is any string, and whatever labels modules declare are the groups that exist. Nothing validates them against a list, because no such list is anyone's to own. Reuse the labels the standard library already uses (`AI`, `Compute`, `Configuration`, `Coordination`, `Data`, `Observability`, `Performance`, `Reliability`, `Scheduling`, `Storage`, `Streaming`, `Testing`, `Transport`) when one fits — a synonym still splits a group, which normalization cannot fix — and coin your own when none does.

A `Telo.Definition` / `Telo.Abstract` may declare its own `categories`, which **replace** its module's for that kind. Use it when a kind belongs somewhere other than the module around it (a retry helper inside a compute module), not to repeat what the module already says.

Categories are the *declared* grouping axis. The other one is derived and needs nothing from you: a kind's `extends` target identifies the contract it implements, so every backend of one abstract is discoverable together — see [Kind Inheritance](./kind-inheritance.md).

### Purpose

`metadata.purpose` says what a whole module is for, when its root kind does not say enough: an example, a starter and a ready-made product are all applications someone can run.

```yaml
kind: Telo.Application
metadata:
  name: TodoApp
  version: 1.4.0
  purpose: starter
```

| Value | Declare it when |
| --- | --- |
| `solution` | Someone deploys the application as it is and gets a complete product, configured only through its inputs. Its companion apps and seeders do not qualify. |
| `example` | The module is built to teach one thing: you run it and read it. It is neither deployed as a product nor copied as a base. |
| `starter` | The module is built to be copied once into your own workspace and grown as your own code. |

A module has one purpose, so something meant to be copied is a `starter` even though it also teaches. Declare nothing when none applies: an application is then simply run, and a library imported.

The hub filters on the value. A search leaves out examples and starters unless it asks for them by purpose, so declaring either keeps them out of the results of someone looking for something to compose with. The vocabulary is open: any other string is accepted and can be filtered on. `telo check` reports `METADATA_UNKNOWN_VALUE` for a near-miss of one of the three named values (`starters`, `Starter`), since the hub matches them exactly.

### Deprecating a module or a kind

When something is superseded, say so where a machine can read it. `metadata.deprecated` takes a `reason` and an optional `replacedBy`, on a module doc or on any `Telo.Definition` / `Telo.Abstract`:

```yaml
kind: Telo.Definition
metadata:
  name: Migration
  description: A single standalone schema-migration script.
  deprecated:
    reason: Declare migrations inline in the keyed `migrations` map instead.
    replacedBy: Self.Migrations
```

The point is that a sentence buried in a description cannot be badged, linked, or warned about — nothing can tell "this kind mentions the word deprecated" from "this kind is deprecated". Declared, the hub badges it and links the replacement, and every manifest declaring the kind is told.

**A deprecated kind warns at the use site.** Declaring a resource of one reports `DEPRECATED_KIND` on its `kind:` line, in `telo check` and in the editor, carrying your `reason` verbatim and the resolved `replacedBy`. So the audience a deprecation is written for sees it where they can act on it, rather than only in a hub listing they would have to go looking for.

It is a **warning**: the kind still works, and refusing to run a manifest over a successor recommendation would cost a consumer more than the deprecation does. It is also scoped to the manifests the person running the check owns — a library's internal use of a kind its own author deprecated is that author's concern, not a line their consumers are told about and cannot change. There is no quick fix, because a successor needs its own import and usually a different configuration; a kind swap is not a one-node replacement.

Write the `reason` for someone reading it at a use site, mid-task, with no context: say why, and say what to do instead. It is quoted verbatim into the warning.

**`replacedBy` is resolvable, and its form follows the level.** On a kind, it is an alias-qualified kind — the same grammar `kind:`, `extends:` and `x-telo-ref` use — resolved through this file's own `imports:`: `Self.<Kind>` for a sibling, `<Alias>.<Kind>` for an imported one, `Telo.<Kind>` for a kernel built-in. On a module doc it is a **module ref**, addressed exactly as an `imports:` source would be. `telo check` reports a replacement that does not resolve, because one a reader cannot follow is no better than none.

`replacedBy` is optional: a module superseded by a kernel built-in has no module to point at, so the `reason` carries the instruction on its own.

A kind whose replacement lives in a module this one does not import cannot be named — there is no alias for it. Deprecate at module level with a module ref instead; adding a real dependency purely to name a replacement would be worse.

Deprecating is not removing. The kind keeps working exactly as before — this only tells readers what to write instead.

## Step 1 — declare the kind

Add a `Telo.Definition` document for the new kind:

```yaml
kind: Telo.Definition
metadata:
  name: WriteLine
extends: Telo.Operation
controllers:
  - pkg:telo/local/js?path=./nodejs/console.mjs&local_path=./nodejs/src/index.ts#WritelineController
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    properties:
      output:
        type: string
        description: Text written to standard output.
    required: [output]
    additionalProperties: false
schema:
  type: object
  additionalProperties: false
```

- **`extends`** — what the kind is. Its chain ends in the role the kernel drives (`Telo.Operation` here). See the [roles](../../kernel/docs/capabilities.md).
- **`controllers`** — a [Package URL](../../kernel/docs/controllers.md) locating the implementation. `pkg:telo/local/js` means the controller **ships inside the module's own artifact** as a bundle: `path=` is the built `.mjs` a published module carries, and `local_path=` is the TypeScript source it was built from, which the kernel builds on demand while the module is a working copy (Step 3). List one PURL per format or platform to ship a polyglot kind.

  A module is **one bundle**, and `#WritelineController` names the export inside it that this kind's controller is. Every kind of a module therefore points at the same `path=` / `local_path=` and differs only in its fragment. That is what keeps a module's shared state one module scope: two bundles compiled from one source file are two scopes, and anything the module keeps beside its instances — a registry, a `WeakMap` — silently becomes two of them.
- **`inputType` / `outputType`** — the typed contract the analyzer checks CEL against. `schema` validates the resource's own config fields. Both carry [`x-telo-*` annotations](../../kernel/docs/resource-definition.md) (`x-telo-eval`, `x-telo-ref`, `x-telo-type`, …) that the analyzer and editor resolve generically.

**When a field's CEL is evaluated** is its `x-telo-eval`. `compile` evaluates it once, when the resource is created — every field of a `Telo.Provider` is, unless marked otherwise. `runtime` never evaluates it at creation, whatever the kind's role: the controller evaluates it on each occasion it chooses, with `ctx.expandValue(value, bindings)` and the names an `x-telo-context` beside it declares. A provider whose hook passes each failed delivery on is the shape:

```yaml
schema:
  type: object
  properties:
    onFailure:
      type: object
      x-telo-context:
        type: object
        properties:
          message: { type: string }
          error: { type: object, properties: { code: { type: string } } }
      properties:
        invoke: { x-telo-ref: { kind: Telo.Operation, use: call } }
        inputs: { type: object, x-telo-eval: runtime }
```

```ts
const inputs = ctx.expandValue(resource.onFailure.inputs, { message, error });
```

The mark covers exactly `inputs` and what lies beneath it: every other field of `onFailure` arrives evaluated; only `inputs` reaches the controller compiled. An expression written above it (`onFailure: !cel …`) is evaluated at creation, its result filling `inputs` with data, and cannot read `message`.

A field reading `message` without the mark is evaluated when the resource is created, where nothing binds it: `telo check` reports `CEL_UNKNOWN_IDENTIFIER`, saying so. A binding that does exist at creation lists `compile` in its `x-telo-context-eval`.

## Step 2 — implement the controller

A controller module exports `create()` (required) and optionally `register()`:

```ts
import type {
  ControllerContext,
  ResourceContext,
  ResourceInstance,
  ResourceManifest,
} from "@telorun/sdk";

export function register(ctx: ControllerContext): void {}

interface WriteLineInputs {
  output: string;
}

class ConsoleWriteLine implements ResourceInstance<WriteLineInputs, string> {
  constructor(readonly ctx: ResourceContext) {}

  async invoke(inputs: WriteLineInputs): Promise<string> {
    this.ctx.stdout.write(String(inputs.output) + "\n");
    this.ctx.emit("LineWritten", { line: inputs.output });
    return inputs.output;
  }
}

export async function create(
  resource: ResourceManifest,
  ctx: ResourceContext,
): Promise<ConsoleWriteLine> {
  return new ConsoleWriteLine(ctx);
}
```

- **`create(resource, ctx)`** runs once per resource. `resource` is the parsed manifest document; `ctx` is the [`ResourceContext`](../../sdk/nodejs/README.md) — the kernel surface (`ctx.stdout`, `ctx.emit(...)`, `ctx.args`, `ctx.invoke(...)`, cancellation, spans). Return the instance.
- **`register(ctx)`** runs once before any resource of the kind is created — use it for one-time setup; omit it if there's nothing to do.

> **What a slot hands you follows its `use`.** A slot that only dispatches (`call`, `detached`, `trigger.inbound`, `trigger.consumer`) holds a handle: the resource's identity and its entry points, each dispatch reaching the live instance. Dispatch it with `ctx.invokeResolved(...)` or `resolveInvocableDispatcher(...)`. A slot you read as well as dispatch — `snapshot()`, a domain method, a field — declares both, `use: [call, dependency]`. A read the slot does not declare is still answered by the live instance, and writes one `debug` record, `telo.ref.use_undeclared`, naming the slot and the member: what you derived from the target would be stale once it is replaced, so your resource is then rebuilt with it. `telo check` cannot see what your code reads, so run your module's tests at `debug` and look for that record.

> **Reading an `x-telo-ref` slot.** The kernel injects the target into a ref field before `init()`, so `this.resource.store` is usually already the target. Read it with `ctx.resolveRef(this.resource.store, isMyContract, () => 'My.Kind "name": \'store\'', 'Cache.Store')` rather than a bare lookup: it duck-type-checks the target with your guard — so a mis-wired ref fails with a coded, actionable error naming the resource, the slot and the expected contract instead of `undefined is not a function` — and still resolves the slots injection doesn't reach. Type the field as `MyContract | KindRef<MyContract>`. A reference the controller builds itself — to hand `ctx.ensureKindRef`, `ctx.resolveRef` or a step's `invoke` — is `kindRef(kind, name, alias?)` from `@telorun/sdk`: what tells a reference from an inline declaration is its `__ref` marker, so a plain `{ kind, name }` object is an inline declaration of `kind`.

> **Host environment.** A controller must not read host configuration from the ambient `process.env` — once the kernel boots it installs a guardrail over `process.env`, so a host-config key reads back `undefined` (with a warning) even when it is set. Read host configuration through `ctx.env` (the sanctioned snapshot the kernel threads in) or, preferably, declare it as a resource field the manifest fills from a typed `variables` / `secrets`. When spawning a child process, pass `ctx.env` as its environment rather than inheriting the guarded one. (Runtime conventions like `NODE_ENV` pass through unchanged, so libraries keep their prod/dev behavior.)

> **State shared across one application.** One process may run several kernels — a child manifest started through `ctx.runtime.run` or `App.Instance` is a kernel of its own in the same process unless it asks for `isolation: process`, and a host embedding the kernel may build more than one, each loading the same controller bundle — so a module-level variable is shared by every application in the process. In-process state that every resource of one application must share (a registry, an in-memory channel) is keyed by `ctx.kernelInstanceId`: an opaque string naming the kernel that owns the resource, unique in the process, kept for the kernel's whole life (a reload keeps it) and never reused.

> **Serving long-lived clients under `telo run --watch`.** `ctx.watchGeneration` is an opaque string naming the current watch cycle (`undefined` outside a watch run), compared only for equality. A controller whose clients outlive an edit (an open page, a stream) subscribes in `run()` with `ctx.onWatchGenerationChanged(listener)`, which returns the function that unsubscribes, and puts it in the resource's effect chain; it is called with each new generation after a cycle that rebuilt something. A kernel older than the member lacks it, so guard on its absence.

The instance implements the method the kind's role is entered by:

| Role | Implement | For |
|---|---|---|
| `Telo.Operation` | `invoke(inputs, ctx?)` | request handlers, queries |
| `Telo.Task` | `run(ctx?)` | one-shot tasks, pipelines |
| `Telo.Provider` | `init?()` + `provide()` | config / secret / value sources |
| `Telo.Component` | `invoke(inputs, ctx?)` | parts of a presentation (pages, panes, fields) its holder places and calls |
| `Telo.Service` | `init()` + `run()` | long-lived servers, pools |
| `Telo.Mount` | mounted into a Service | HTTP APIs, middleware |
| `Telo.Sink` | `write(record)` + `flush()` / `close()` | log and trace record destinations |
| `Telo.Callable` | `call(args)`, synchronous | functions reached from CEL by module name |

Any instance may also implement optional `init()` and `snapshot()` (the snapshot is what `resources.<name>` exposes in CEL). Cleanup is not a method — `init()` and `run()` return it (see below).

### Undoing what you allocate

**There is no `teardown()`.** `init()` and `run()` *return* the effects they
perform, and the runtime undoes them:

```ts
init(ctx) {
  return ctx.effect("connection pool", async () => {
    const pool = await openPool(resource.url);
    return { result: pool, inverse: () => pool.end() };
  });
}
```

Each `.effect(...)` extends the chain, and receives the previous step's result —
which is how an inverse gets the handle it has to close, without a field existing
only to carry it between two methods:

```ts
run(ctx) {
  return ctx
    .effect("kernel hold", async () => ({ result: undefined, inverse: ctx.acquireHold() }))
    .effect("listening", async () => {
      const socket = await listen(this.port);
      return { result: socket, inverse: () => socket.close() };
    });
}
```

The chain is **lazy** — nothing runs until the runtime executes it — and it is a
plain value, so branches and loops build it like any other:

```ts
let chain = ctx.effect("core", …);
if (resource.cors) chain = chain.effect("cors", …);
for (const mount of mounts) chain = chain.effect(`mount ${mount.path}`, …);
return chain;
```

Inverses run last-in-first-out when the resource unwinds — a failed `init()`, a
failed `run()`, a teardown. Three consequences worth knowing:

- **A failed `init()` recovers and the instance is discarded**, so the multi-pass
  loop's next attempt builds a fresh one. Write `init()` as if it runs once; it
  does. (Bookkeeping to make a second `init()` call safe is no longer needed.)
- **A subclass extends its parent's chain** (`super.init(ctx).effect(…)`), and
  unwinding is the reverse of construction automatically.
- **`acquireHold()` is an effect**, so a hold you forget to release is reclaimed
  when the resource unwinds instead of keeping the application from finishing.

Use the generator form when one step allocates several things — each `yield`
registers that allocation's inverse the moment it completed:

```ts
ctx.effect("plugins", async function* () {
  for (const plugin of plugins) {
    await register(plugin);
    yield () => plugin.dispose();
  }
});
```

For an allocation whose lifetime is one *operation* rather than the resource (a
hold taken per run of a workflow, inside `invoke()`), execute the chain in place
and dispose it when the operation ends:

```ts
const { dispose } = await ctx.effect("run hold", …).perform();
try { … } finally { await dispose(); }
```

Disposal is idempotent and unordered. Full contract:
`kernel/specs/revertible-effects.md`.

### Waiting on the clock

Read the time with `ctx.now()` and arm every timer on `ctx.clock` — never
`Date.now()` or `setTimeout` — so a shifted clock and a host stepping the
application's time move your timers with everything else:

```ts
const disarm = ctx.clock.schedule(ms, () => resolve());
```

An armed timer is **pending work**: while it is armed the process stays up, so a
call waiting on it is never cut short by the process running out of other work.
A timer nothing awaits — a lease renewal, a sweep, a flush interval — is armed
`background`, and never keeps the process up on its own:

```ts
ctx.clock.schedule(intervalMs, () => void this.sweep(), { background: true });
```

A hold (`acquireHold()`) is the other half: it says the application is not
finished — a Service takes one while it runs — and once startup is over it keeps
the process up until it is released.

## Receiving work

A controller that receives work from outside — a request, a message, a tick — and hands it to a handler at a `trigger.inbound` slot opens **one unit of work** for each piece, before anything it runs for it. The unit gives the piece an id that every line logged while it is handled carries, one completion record, and, while tracing is on, a span.

```ts
const unit = await ctx.openUnit({
  ref: { kind: ctx.self.ref.kind, name: resource.metadata.name },
  label: "orders.created receive",
  attributes: { "acme.queue": "orders.created" },
  cancellation: source,
});
let thrown: unknown;
try {
  await handler(inputs, unit.context);
} catch (error) {
  thrown = error;
}
await unit.settle(thrown === undefined ? "ok" : outcomeOf(thrown), {
  error: thrown,
  completionRecord: {
    severity: thrown === undefined ? SEVERITY.debug : SEVERITY.error,
    message: thrown === undefined ? "Message handled" : "Message failed",
    eventName: "acme.listener.message",
  },
});
```

- **Dispatch on `unit.context`.** It is a fresh root: nothing ambient where you opened the unit comes with it.
- **The completion record is yours**: its severity, message and `eventName`. Pass `completionRecord: null` when your own level setting quiets it. The runtime adds `telo.unit.id`, `telo.unit.outcome`, `telo.unit.duration` and `error.type`, so pass the caught error as `error` and give `error.type` only for a code of your own.
- **A piece already in a unit gets no second one** — a mount serving a request adds to the request's with `ctx.setUnitAttributes(context, attributes)`. A mount that answers a failure itself reports it with the request scope's `reject(error)`, whatever status it sends, adding `{ unclaimed: true }` when it had no deliberate answer and answered it as a crash.
- **A line written from a timer or a late callback** names its unit only when you say so: `ctx.log.warn(message, attributes, { context: unit.context })`.
- **A stream you drain for a unit** is bound with `ctx.bindStream(unit.context, stream)`, so what its body logs names the unit.
- **Whatever outlives the call that starts it** — a background loop, a server, a child process — starts inside `ctx.runDetached(async () => …)`. Started any other way, its later lines name the request that happened to start it.

## Step 3 — wire the build

The controller ships as a bundle inside the module artifact, so the `nodejs/`
package is **private and never published**. It exists for two reasons only: to
declare the dependencies esbuild inlines, and to type-check the sources, which
esbuild does not do.

The module's entry point re-exports one namespace per kind, which is what the PURL
fragments select:

```ts
// nodejs/src/index.ts
export * as WritelineController from "./writeline-controller.js";
export * as ReadlineController from "./readline-controller.js";
```

```json
{
  "name": "@telorun/console-build",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "tsc -p tsconfig.lib.json"
  },
  "devDependencies": { "@telorun/sdk": "workspace:*" }
}
```

The `build` script only **type-checks**. The kernel builds the bundle itself — on
the run path from `local_path`, and on the publish path through the same builder —
so the bytes a contributor runs are the bytes that ship, with no staged artifact
to go stale.

`@telorun/sdk` stays **external** rather than inlined: the bundle ships with no
`node_modules`, so the kernel generates a package beside the bundle at load time
that re-exports its own loaded SDK. That collapses identity as well as resolution, keeping `Stream` /
`InvokeError` `instanceof` checks true across the kernel/controller boundary.
Authors write a plain `import { … } from "@telorun/sdk"`.

**A library another module owns is external too.** If your controller imports a
module you declare in `imports:`, that module's own `exports.code:` entry says
which bare specifier it is imported by, and the kernel resolves the import to *its*
entry point rather than copying its source into your bundle — so the library runs
as one module scope across every consumer. Declaring it on the library side, once,
beside the kinds it already exports:

```yaml
# the library's telo.yaml
exports:
  kinds:
    - Store
  code:
    - specifier: "@telorun/kv-store"
      format: js
      path: ./nodejs/kv-store.mjs
      source: ./nodejs/src/index.ts
```

Only module-owned libraries work this way — `kysely` or `pg` have no module
artifact to resolve against and are inlined as before. Reaching a sibling's sources
by another route (a relative path into its tree, one of its subpaths) is a build
error rather than a silent second copy.

**There is no build step during development.** `telo run` against a module on
disk builds the controller from its `local_path` source on first use and caches
it, so editing `src/*.ts` and re-running picks the edit up. The `build` script
exists so CI and `telo publish` can materialize what ships, and to type-check.

> **A dependency that resolves a file next to itself cannot be inlined.** If a
> package reads an asset relative to its own module URL — `${__dirname}/…`, or
> `import.meta.url` — the flattened bundle looks for that file beside the bundle
> instead, where it is not. Such a module keeps a `pkg:npm` candidate until it
> ships the asset in its own layer.

## Step 4 — export and consume

List the kind (and any ready-made singleton instances) in `exports`, then importers reference it across the module boundary:

```yaml
imports:
  Console: oci://ghcr.io/telorun/console@<version>
targets:
  - invoke: !ref Console.writeLine
    inputs:
      output: "Hello from Telo!"
```

Run it with `telo ./manifest.yaml` ([CLI](../../cli/README.md)) and cover it with a [test manifest](../build/testing.md).

## Errors

Throw an `InvokeError` for domain failures that are part of your kind's contract, and declare its codes in the definition's `throws:` block. Plain `Error` throws are operational failures that propagate to the kernel. See [Node.js SDK → Errors](../../sdk/nodejs/README.md) for the full contract.

### A code only one input raises

Every code in `throws.codes` is owed at every call: a route calling your kind has to catch it. Where a code can only come from an optional input — a precondition, a size bound — name it on that input with `x-telo-raises`:

```yaml
throws:
  codes:
    ERR_DOCUMENT_MISSING: { description: No document is stored under the key. }
    ERR_DOCUMENT_STALE: { description: The document changed since the version the call names. }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [key]
    properties:
      key: { type: string }
      version: { type: string, x-telo-raises: [ERR_DOCUMENT_STALE] }
```

- A call writing `version` owes `ERR_DOCUMENT_STALE`; one that leaves it out does not. An input counts as written whatever it holds, an expression included.
- Where `telo check` cannot read what the call writes, the code is owed: `inputs:` that is one expression, or a holder that composes the call in its own code.
- A `catches:` entry may name the code either way, so adding or dropping the input never makes a catch wrong.
- A code no input names is owed at every call, and so is one named on an input with a `default:`, which every call carries.
- A resource writing an `inputType` of its own replaces the contract the annotation is on, so its calls owe every code.

A kind extending yours that sets that input itself raises the code at every call. It can be called directly, but not supplied to a library whose input is constrained to your kind (`RESOURCE_INPUT_NOT_SUBSTITUTABLE`).

The annotation belongs on a property of the input object itself, and each code in the kind's `throws.codes`; anything else is `RAISES_INVALID`.

## Publish

`telo publish ./modules/<name>/telo.yaml oci://<host>/<repo> --bump=minor` partitions the module into layers — `telo.yaml` alone, one controller layer per selector, a `library` layer for the entry point dependents import, assets, and everything else — and pushes them as an OCI artifact to the target registry (e.g. `oci://ghcr.io/acme/telo-console`). Importers then reference it as `oci://<host>/<repo>@<version>`; nothing is fetched from npm at load. A controller's `path=` entry joins the payload automatically, so `files:` is only for what the manifest cannot otherwise name.

Publish refuses to ship changed bytes at an unchanged `metadata.version`: it compares each built layer's content digest against the one already published under that version. A bundle inlines its dependencies, so a fix in a shared library changes a module's bytes while touching no file the module owns — bumping the version is what makes that fix reach consumers.

To make the module discoverable, announce it to the [hub](https://hub.telo.run) once with [`telo module register oci://<host>/<repo>`](../../cli/README.md#registering-with-a-hub). The package must be one anyone can pull.

## See also

- [Resource Definition](../../kernel/docs/resource-definition.md) — every `Telo.Definition` field and `x-telo-*` annotation.
- [Roles](../../kernel/docs/capabilities.md) — the lifecycle roles a kind can take.
- [Controllers](../../kernel/docs/controllers.md) — PURL format, `local_path`, entry resolution, and the loader contract.
- [Node.js SDK](../../sdk/nodejs/README.md) · [Rust SDK](../../sdk/rust/README.md) — the per-language authoring surface.

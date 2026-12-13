---
status: draft
priority: medium
depends-on: []
packages: [kernel, sdk, analyzer, cli, modules/http-server, apps/authoring-agent, docs]
refinement: not-started
---

# Partial reload under `telo run --watch`

## Problem

`telo run --watch` rebuilds a whole kernel on every edit. Fixing one step body in a route tears down the HTTP server, drops every open connection, closes pools, restarts containers and boots every other resource again. The cost grows with the application, and state the author was inspecting (an open page, a warm pool, a running container) is lost on each save.

The kernel already has the beginning of the answer: `Kernel.reconcile()` re-reads the entry, diffs declarations, and rebuilds only the changed resources and everything holding them. `--watch` does not use it, and it could not narrow a served application if it did. It refuses with `restartRequired`, and the restart is always a whole kernel, in these cases:

- An impacted resource has already been started. Editing a route handler changes an Invocable held by a router, which is held by the server, which is a started boot target, so every edit under a running server is refused.
- A module other than the entry changed (a local library).
- A `Telo.Definition` or `Telo.Abstract` changed, including an application's own `Self.<Kind>`.
- An impacted resource was resolved by name during initialization.
- The application document changed.

Before: an edit to `routes[0].handler` of a served app prints `[watch] reloading...`, the port is released and re-bound, every connection drops, and every resource is created again. After: only the edited handler is rebuilt, the server keeps its socket and connections, and open pages reload.

## Constraints

None.

## Surface

**Added**
- `ERR_REF_USE_UNDECLARED` — a late-bound reference handle was read outside its declared dispatch entry points; the message names the slot and says to add `dependency` to its `use`.
- `Runtime.Reconcile` — runtime-seam message (in process directly, over the link for `isolation: process`) that reconciles a child application and carries the cycle's watch generation to it.
- `ctx.onWatchGenerationChange(listener)` — SDK context member, returns the raw inverse and registers nothing.
- `Watch.GenerationChanged` — controller-protocol notification carrying the same fact to out-of-process controllers.
- `Kernel.Reconciled` — debug event `{ reinitialized, removed }`, emitted instead of a `Kernel.Stopped` / `Kernel.Started` pair per partial reload.
- `[watch] reloaded <n> resources: <names>` — printed after a successful reconcile, at most 10 names written as `<Kind>/<name>` (an imported resource prefixed with its import alias path), then `and <k> more`.
- `[watch] no resource changed` — printed when the diff is empty.
- `[watch] restarting: <reason>` — printed before a full rebuild; reasons include `the application had finished`, `the application was still starting`, the kernel's own `restartRequired` text and `reconciliation failed`.
- `[watch] keeping the running application; waiting for changes` — printed after a refused edit that touched nothing.

**Changed**
- `telo run --watch` — reloads only what changed by default; no flag in either direction.
- `Kernel.reconcile()` — takes the cycle's watch generation, recurses into every module context and into child applications, and re-dispatches `run()` of a rebuilt started resource.
- `ctx.watchGeneration` — still an opaque `string | undefined` compared only for equality, now the identity of a watch cycle rather than of a kernel.
- `GET /_telo/live-reload/events` — the stream writes a new `hello` with the new generation on every applied cycle, served resource or not.
- `/readyz` — answers `503` from the unwind of a started resource until its `run()` returns again.
- `x-telo-ref` `use` of stdlib slots whose controller reads a held target outside dispatch (the `Http.Server` verifier and credential-source slots are the known case) — gains `dependency`.
- `ERR_RECONCILE_FAILED` — the watch loop treats it as a signal to rebuild the kernel.

**Removed**
- `restartRequired` reasons `an imported module changed`, `a resource kind definition changed`, `a resource kind definition is in the impact set`, `a resource is held through a by-name resolution` and `a running resource would be rebuilt`.
- The rule that a kind registration is once per kernel.

## Vocabulary

+0 −0. Every narrowing fact comes from declarations that already exist (`x-telo-ref` `use`, the analyzer's declaration crossing, bound contracts) or is recorded by the kernel; no `x-telo-*` annotation, built-in key, tag, fragment or CEL root is added. The rejected alternative was a new `x-telo-ref` property marking a slot late-bound: it would restate what `use` already says, and the two could disagree.

## Impact

- **Performance:** a reconcile still re-reads every file of the graph and re-runs the whole analysis (saving instance construction, not analysis cost), and each late-bound dispatch pays one handle-to-instance lookup.
- **Complexity:** one recursive reconcile rule replaces the entry-only rule plus five escalations, at the price of a late-bound handle, definition replacement and a `Runtime.Reconcile` message spread across kernel, sdk, analyzer, cli and http-server.

## Solution

**One recursive rule.** A changed resource, together with the holders that depend on its structure, is rebuilt in the module context that owns it. A changed module document rebuilds whatever instantiated it. The only change that still restarts the kernel is a change to the root `Telo.Application` document, or that document entering the impact set, because its `targets:`, variables, ports, logging, tracing, metrics and translations are resolved once per kernel.

**Binding edges and late-bound edges.** Today the impact set is closed over every holder edge. It becomes closed only over binding edges. A reference edge is late-bound when all three hold:

1. Every member of the slot's `use` set dispatches (`call`, `detached`, `trigger.inbound`, `trigger.consumer`).
2. No declaration read crosses it: no template `self.<path>` forward, `base:` mapping, zone `key` pointer, rule `resolve:`, callable data view or compile-eval `resources.<name>` read.
3. The target keeps its kind and its bound contract (`inputType`, `outputType`, `throws`) across the edit, because a holder decodes its call literals against that contract.

Every other edge is a binding edge and behaves as today. The analyzer is the one reader that classifies edges; condition 3 compares the two analyses a reconcile already runs. A by-name resolution during create or init is recorded as a binding edge from the resolving resource, replacing today's opaque escalation.

**Late binding.** At a late-bound site, injection places a kernel-owned handle instead of the instance. The handle exposes only the bound entry points (`invoke`, `run`, `provide`) and the resource's identity, and resolves to the live instance on every dispatch.

- Rebuilding a late-bound target withdraws it, re-initializes it and rebinds the handle. The holder is untouched.
- A call already running on the withdrawn instance ends with `ERR_INVOKE_CANCELLED`, the existing withdrawal rule.
- A call reaching the handle during the rebuild waits for the rebind and runs on the new instance. It ends with `ERR_INVOKE_CANCELLED` if its own cancellation fires or the reconcile fails. A call made from inside the reconcile's own init pass gets the init loop's `ERR_LOCAL_REF_PENDING`.
- Any other member read through a handle is `ERR_REF_USE_UNDECLARED`. Every stdlib `x-telo-ref` whose controller reads a held target outside dispatch is audited and gains `dependency` in its `use`.

**Started resources.** A started resource that is still in the narrowed impact set (its own declaration changed, or it holds the change through a binding edge, such as a router mounted with `use: dependency`) is restarted in place:

- It is unwound with the rest of the set, consumer first.
- It is re-created, re-initialized and has `run()` re-dispatched at most once per new instance, in the order the runs were first dispatched.
- The kernel holds for the whole reconcile, so the hold count never reaches zero mid-rebuild.
- A rebuilt Service binds the same resolved port, including an assigned one.
- No resource forces a kernel restart merely because it was started.

**Imported libraries, definitions and child applications.**

- Each `Telo.Import` instance loading an edited local library reconciles its child context by the same rule (a `shared` library once). The closure crosses contexts at the exported resource a `!ref Alias.name` names, not at the whole import. A change to the `Telo.Library` document makes each `Telo.Import` that instantiates it a changed resource of its own context.
- A `Telo.Definition`, `Telo.Abstract` or other registered document edit (need types, CEL environments), or an edit to a kind's controller source, replaces the registration, which lives as long as the document's resource, in both registries. Every instance whose effective kind chain, `base:` mapping or template body runs through it joins the impact set, and condition 3 then decides whether its holders bind.
- A child application's files (an `x-telo-application-source` edge) are reconciled through `Runtime.Reconcile`. A child answering `restartRequired`, or failing, has the resource that started it rebuilt in the parent.

**What the watch loop does each cycle.**

- `reconcile()` is called when the current kernel finished its boot sequence (every `targets:` entry returned) and is still running. In every other state a new kernel is built as today: a finished one-shot app re-runs completely, a kernel still booting or one whose boot failed is replaced.
- Success prints `[watch] reloaded <n> resources: <names>`, an empty diff `[watch] no resource changed`, `restartRequired` prints `[watch] restarting: <reason>` and rebuilds with the existing carries (ports, desktop host, inspect endpoint, share).
- A static refusal before anything is unwound (load, analysis or `ERR_MANIFEST_VALIDATION_FAILED`) is printed exactly as a failed load is today, then `[watch] keeping the running application; waiting for changes`; the previous version keeps serving.
- `ERR_RECONCILE_FAILED` is reported with its diagnostics, then `[watch] restarting: reconciliation failed`.
- A successful reconcile emits `Kernel.Reconciled` on the debug stream. A desktop watch host updates a rebuilt window or tray in place, as its replace-and-adopt already does, so a reconcile does not close and reopen the window.

**Watch generation.** The host supplies a fresh generation with every cycle it applies, to the new kernel on a rebuild and to `reconcile()` on a reconcile, including an empty diff. A refused reconcile keeps the old generation because the old version still serves. Live children get the new generation through `Runtime.Reconcile`, so one cycle has one generation across the tree. `ctx.watchGeneration` stays a plain string read as the current value; a controller serving long-lived clients subscribes once with `ctx.onWatchGenerationChange` (out of process: `Watch.GenerationChanged`). `Http.Server` writes a `hello` with the new generation on every open stream, and the client reloads on any `hello` that differs from its page's generation; with the member absent (an older kernel) it keeps reading the generation once.

**Docs, ledger and bookkeeping.** `kernel/specs/watch-generation.md` is rewritten (cycle identity, per-cycle supply, children), the runtime-seam spec gains `Runtime.Reconcile`, the controller-protocol spec gains `Watch.GenerationChanged`, and §2.2 of `kernel/docs/resource-lifecycle.md`, the analyzer guide's `use` paragraph, the kernel and CLI guides, `modules/http-server/docs/live-reload.md`, the authoring-agent primer's description of `--watch` and a benefits-ledger entry ("Hot reload of only what changed", under Telo itself) are updated in the same change. Fragments are added for kernel, sdk, analyzer, cli and http-server (and any stdlib module whose `use` changes), and `telo release floor` measures the floors the new member and `use` values need.

**Polyglot debt.** `kernel/rust` and `cli/rust` host no `--watch`; they owe handles, in-place restart, `Runtime.Reconcile` and the watch generation once they do.

## Decisions

- **Late binding derived from `use`, plus in-place restart of started resources** — a holder that only dispatches a target holds nothing derived from it, and `use` already states that statically. Rejected: restarting every started holder (a handler edit under a router would still drop the server's connections); a new `x-telo-ref` property (restates `use`, can disagree with it); a per-kind replace hook (a second construction path every Service author must keep equal to a fresh create); narrowing only when nothing started is impacted (narrows nothing for a served app).
- **One recursive rule at every module context, including libraries and definitions** — there is no principled cut at the entry file's boundary, and one rule is smaller than an entry-only rule plus exceptions. Rejected: keeping library and definition edits as full rebuilds, which leaves "only what changed" false for every app with a local library or an own kind.
- **Replace kind registrations instead of the once-per-kernel rule** — that rule restarted the whole application, containers and pools included, on every edit to the application's own `Self.<Kind>`, the most common definition edit.
- **Reconcile only a booted, live kernel** — a torn-down kernel has nothing to keep, and a finished one-shot app must run again for the user to see the change.
- **A refused edit keeps the previous version serving** — a refusal before the unwind has touched nothing, as webpack-dev-server, Vite and the Phoenix reloader keep the last good build.
- **Generation is the identity of a cycle; an additive subscription member beside the plain string** — turning the field into an observable object would make a module built against the older SDK render it as text and reload pages in a loop. Pages reload on every applied cycle because a server cannot know which resources a page's data passes through; a missed reload shows stale content, an extra one costs a page load.
- **No flag in either direction** — narrowed reload equals a fresh boot of every changed resource, so there is no mode whose correctness differs. A developer wanting a clean slate stops and starts the run. Rejected: an opt-in flag (everyone must discover it), an opt-out flag (a permanent mode that only brings the restart back).
- **Remaining kernel restart: the root `Telo.Application` document** — it is the root case of the library-document rule, and its values resolve once per kernel.

## Complete example after the change

A served application with one route and one handler:

```yaml
kind: Telo.Application
metadata:
  name: Greeter
imports:
  Http: ../modules/http-server
targets:
  - !ref server
---
kind: Http.Server
metadata:
  name: server
port: 8080
mounts:
  - path: /
    mount: !ref api
---
kind: Http.Api
metadata:
  name: api
routes:
  - request: { path: /hello, method: GET }
    handler: !ref hello
    response:
      - status: 200
        body: !cel result.text
---
kind: Telo.Sequence
metadata:
  name: hello
steps:
  - name: greet
    invoke:
      kind: Telo.Value
      value: { text: Hello }
```

Running `telo run --watch greeter.yaml` and changing `Hello` to `Hi` prints:

```
[watch] change detected in greeter.yaml
[watch] reloaded 1 resources: Telo.Sequence/hello
```

The server's socket and open connections, the `Http.Api` and the mount keep their instances, the next `GET /hello` answers `Hi`, and an open page reloads over the same event stream. Changing `port: 8080` to `8081` prints `[watch] reloaded 1 resources: Http.Server/server` and restarts only that server; changing `variables:` on the application prints `[watch] restarting: the application document changed`.

## Verify

- Editing a route's step body under `--watch` leaves the server's socket, its open connections, its mount and every other resource's instance identity unchanged, and the next request runs the new body.
- A request sent during the rebuild is answered by the new body, not cancelled.
- Editing a router's routes restarts only the server it is mounted in.
- A slot declared `use: call` whose controller reads the target's reading fails with `ERR_REF_USE_UNDECLARED` naming the slot.
- Editing one resource in a local library rebuilds only that resource and the importer resources bound to it.
- Editing an application's own `Telo.Definition` rebuilds its instances and leaves an unrelated container running with the same container id.
- Editing a child application's handler leaves the parent's resources and the child's other resources untouched.
- Editing `variables:` on the root restarts the kernel and prints `[watch] restarting: …`.
- An edit with a schema error leaves the previous version answering requests and prints `[watch] keeping the running application; waiting for changes`.
- A finished one-shot app prints `[watch] restarting: the application had finished` and runs again.
- With a page open, a handler edit that does not restart the server reloads the page over the same event stream; a refused edit reloads nothing; a module built against the previous SDK still serves and reloads on a full restart.
- `telo run --help` lists no new option, and the watch end-to-end test passes without one.

---
status: draft
priority: medium
depends-on: []
packages: [kernel, sdk, analyzer, cli, modules/http-server, apps/authoring-agent, docs]
refinement: not-ready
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

Before: an edit to the step body of a route's handler of a served app prints `[watch] reloading...`, the port is released and re-bound, every connection drops, and every resource is created again. After: only the edited handler is rebuilt, the server keeps its socket and connections, and open pages reload. An edit to the router itself (its routes, `request`, `returns`, a handler `!ref`) still restarts that router and the server it is mounted on, in place and not as a whole kernel; connections to that server drop.

## Constraints

None.

## Surface

**Added**
- `ERR_REF_USE_UNDECLARED` — a handle at a dispatch-only slot was read outside its entry points; the message names the slot and says to add `dependency` to its `use`.
- `Runtime.Reconcile` — runtime-seam message (in process directly, over the link for `isolation: process`) that reconciles a child application and carries the cycle's watch generation to it.
- `ctx.onWatchGenerationChanged(listener)` — SDK context member, returns the raw inverse and registers nothing.
- `Watch.GenerationChanged` — controller-protocol notification carrying the same fact to the resources of a carrier whose protocol generation defines it; a carrier that does not define it is handed no generation.
- `Kernel.Reconciled` — debug event `{ reinitialized, removed }`, emitted after every successful reconcile (empty lists when nothing was rebuilt), instead of a `Kernel.Stopped` / `Kernel.Starting` pair.
- `[watch] reloaded <names>` — printed after a successful reconcile that rebuilt something, at most 10 names written as `<Kind>/<name>` (an imported resource prefixed with its import alias path), then `and <k> more`.
- `[watch] nothing to reload` — printed when no resource was rebuilt.
- `[watch] restarting: <reason>` — printed before a full rebuild; reasons include `the application had finished`, `the application was still starting`, `the application document changed`, `the application document is in the impact set`, `reconciliation failed`.
- `[watch] keeping the running application; waiting for changes` — printed after a refused edit that touched nothing.
- `acquiresAtInit` — required boolean on every role document of the `Telo.Builtins` archive (`true` only on `Telo.Provider`), read by both roster readers and printed by `telo builtins`.

**Changed**
- `telo run --watch` — reloads only what changed by default; no flag in either direction.
- `Kernel.reconcile()` (the kernel's embedding API) — takes the cycle's watch generation, recurses into every module context and into child applications, replaces late-bound targets build-then-swap, and re-dispatches `run()` of a rebuilt started resource.
- `x-telo-ref` `use` — at a slot whose `use` members all dispatch, the holder receives a dispatch-only handle in every run; a stdlib slot whose controller reads a held target outside dispatch (the `Http.Server` verifier and credential-source slots are the known case) gains `dependency`.
- Controller-protocol §7.1 — the dispatch-only proxy is handed at a dispatch-only slot in every realm; handing the live object there is no longer allowed.
- `ctx.watchGeneration` — still an opaque `string | undefined` compared only for equality, now the identity of a watch cycle rather than of a kernel.
- `GET /_telo/live-reload/events` — the stream writes a new `hello` with the new generation on every cycle that supplies one.
- `ERR_RECONCILE_FAILED` — the watch loop treats it as a signal to rebuild the kernel.

**Removed**
- `restartRequired` reasons `an imported module changed`, `a resource kind definition changed`, `a resource kind definition is in the impact set`, `a resource is held through a by-name resolution` and `a running resource would be rebuilt`.
- `[watch] reloading...` — replaced by the lines above.
- The rule that a kind registration is once per kernel.

## Vocabulary

+1 −0: the role key `acquiresAtInit`; and one existing term widened, `x-telo-ref` `use`.

**`x-telo-ref` `use` (widened)**
- **Need:** the Greeter manifest below — a router holds the handler `greet` through `handler: !ref greet`, and editing `greet` must not touch the server. Every narrowing fact comes from declarations that already exist (`use`, the analyzer's declaration reads, bound contracts); what changes is that a slot whose `use` members all dispatch hands its holder a dispatch-only handle.
- **Cheaper options:** existing vocabulary alone loses because nothing today stops a controller reading more than dispatch, so a swapped target would leave the holder with stale members; widening is the plan's form, and replacing `use` or adding a new `x-telo-ref` property marking a slot late-bound loses because it restates `use` and the two could disagree; a module cannot do it because the holder and the kernel's injection are core.
- **Future uses:** the same `greet` reached from a `Telo.Sequence` step `invoke: !ref greet`, or from a second route of a second `Http.Api`, is edited without touching either holder; any kind holding an operation at `use: call` (a worker's handler, a schedule's invoke) gets the same.
- **Editor:** none. `use` is written in a module's `Telo.Definition`, completed and hovered by the existing `Telo.Definition` schema reader; authors of applications never see the handle.

**`acquiresAtInit` (added, a roster key)**
- **Need:** the connection edit — a handler `greet` holds `db: !ref db` (an `Sql.Connection`, a provider) and the author edits `db`: its `init()` acquires a pool, so a second one cannot be built beside the running one, and `db` and the handlers holding it are restarted in place rather than swapped. No reader may name `Telo.Provider` to know that.
- **Cheaper options:** naming the role in the kernel and both analyzers loses to the roster rule that readers read role data, never a role's name; reusing `observedState: init` loses because it promises when `status:` is reported and would break that promise for a role that reports from `init()` without acquiring; a module cannot declare a role; widening an existing term has none to widen.
- **Future uses:** the Rust kernel's `--watch` reads the same key; a future role whose `init()` acquires states it and no reader changes.
- **Editor:** none — authors never write it; `telo builtins <Role>` prints it, from the existing generic roster reader.

## Impact

- **Performance:** a reconcile still re-reads every file of the graph and re-runs the whole analysis (saving instance construction, not analysis cost); each dispatch at a dispatch-only slot, in every run, pays one handle-to-instance lookup; and every analysis and every kernel keeps one ledger entry per distinct declaration read (holder, target, place, derived value), compared only by a reconcile.
- **Complexity:** one recursive reconcile rule replaces the entry-only rule plus five escalations, at the price of a dispatch-only handle, a read ledger, a per-reconcile partition of the impact set into parts replaced in place or swapped, definition replacement and a `Runtime.Reconcile` message spread across kernel, sdk, analyzer, cli and http-server.

## Solution

**One recursive rule.** A changed resource, together with the holders that depend on its structure, is rebuilt in the module context that owns it. A changed module document rebuilds whatever instantiated it. The only change that still restarts the kernel is a change to the root `Telo.Application` document, or that document entering the impact set, because its `targets:`, variables, ports, logging, tracing, metrics and translations are resolved once per kernel.

**Early-bound and late-bound edges.** Today the impact set is closed over every holder edge. It becomes closed only over early-bound edges. A reference edge is late-bound when both hold:

1. Every member of the slot's `use` set dispatches (`call`, `detached`, `trigger.inbound`, `trigger.consumer`; a step's `invoke:` target counts as `call`).
2. No recorded read crosses it. Every reader that consults another resource's declaration records, once per holder, target and place, the value it derived: the analyzer's readers (every `x-telo-*-from` annotation, rules, template forwards, `base:`, zone keys, contract resolution, inferred contracts) and the kernel's runtime answers (`Ref.Declaration`, `Ref.Contract`, the declared-manifest read, prepared-declaration references and stand-ins, callable data views, a by-name resolution during create or init). The edge is late-bound only if every read crossing it derives an equal value in the old and new analysis, and no read of the target's published reading (`resources.<name>…` at a creation-time site) crosses it.

Every other edge is early-bound and behaves as today. A by-name resolution during create or init is recorded as an early-bound edge from the resolving resource, replacing today's opaque escalation. The ledger is recorded by every analysis and every kernel through one recording accessor, holding a frozen reference to the derived value (no hash), bounded by distinct reads and never by call count; only a reconcile compares, by equality of plain encodings. Each reader's test asserts its crossing appears in the ledger, and a reader that bypasses the accessor is a review finding.

**The handle.** At a slot whose `use` members all dispatch, in every run and on every carrier (in process, napi, out of process), the kernel hands the holder the controller-protocol dispatch-only proxy: the resource's identity and the role's entry points (`invoke`, `run`, `provide`), resolved to the live instance on every dispatch. Any other member read through it is `ERR_REF_USE_UNDECLARED`, in a plain `telo run` as under `--watch`. Every stdlib `x-telo-ref` whose controller reads a held target outside dispatch is audited and gains `dependency` in its `use`; a module author whose slot is mis-declared finds it with their own tests, not in someone else's watch session.

**Boot entries follow the same rule.** A `targets:` entry, on `Telo.Application` and on `Telo.Target` alike, is an ordinary `use: call` slot, so its edge is late-bound unless a recorded read crosses it (a `when:` reading a resource, an inline boot step whose inferred result a later entry reads, a target's changed role). The kernel's boot runner is its holder and holds a handle; a target restarted in place has its `run()` re-dispatched by the kernel, and "started at most once" is recorded per instance, not per name. Only when such a read changes does the root document join the impact set, and then the kernel restarts with `[watch] restarting: the application document is in the impact set`. The sink and catalog lists (`logging.sinks`, `tracing.sinks`, `metrics.sinks`, `translations.catalogs`) are `use: dependency` and so early-bound.

**Parts.** The impact set is split into its connected parts over its early-bound edges, and each part is replaced as one unit. A part is **restarted in place** when any member's role has `acquiresAtInit: true` (a `Telo.Provider` acquires externally in `init()`, so a second instance cannot be built beside the first), any member's `run()` has been dispatched, or any member read the watch generation without subscribing (below); every other part is **built beside and swapped**. A holder that reaches an in-place member only through a handle holds nothing derived from it and is not in its part: editing a connection restarts the connection and the handlers holding it at early-bound edges, while the router and the server above those handlers keep their instances.

**Replacement order.** One reconcile runs these in order:

1. *Static half.* Load, analysis and the read comparison. A refusal touches nothing.
2. *Build.* In the init loop's order, every built-beside part is created and initialized beside its running instances; handles inside it point at the replacements. A pending target defers as the init loop always defers.
3. *Refuse cleanly.* A failed build discards the replacements and refuses the cycle with nothing touched, whatever else the cycle would restart.
4. *Swap.* Handles are repointed atomically. New dispatches reach the new instance; each old instance finishes its in-flight dispatches, its effects are unwound when the last one settles, and its later publications are ignored. No call waits and none is cancelled.
5. *Restart the in-place parts.* Consumer first, as below. A dispatch that reaches a member through a handle between its unwind and its rebuild ends with `ERR_INVOKE_CANCELLED`, the rule for a dispatch reaching a withdrawn target on every carrier. A failure here is `ERR_RECONCILE_FAILED`, then `[watch] restarting: reconciliation failed`.

**Started resources.** A started resource that is still in the impact set (its own declaration changed, or it holds a change through an early-bound edge, such as a router mounted with `use: dependency`) is restarted in place with the rest of its part:

- It is unwound with the rest of the set, consumer first.
- It is re-created, re-initialized and has `run()` re-dispatched at most once per new instance, in the order the runs were first dispatched.
- The kernel holds for the whole reconcile, so the hold count never reaches zero mid-rebuild.
- A rebuilt Service binds the same resolved port, including an assigned one.
- No resource forces a kernel restart merely because it was started.

**Imported libraries, definitions and child applications.**

- Each `Telo.Import` instance loading an edited local library reconciles its child context by the same rule (a `shared` library once). The closure crosses contexts at the exported resource a `!ref Alias.name` names, not at the whole import. A change to the `Telo.Library` document makes each `Telo.Import` that instantiates it a changed resource of its own context.
- A `Telo.Definition`, `Telo.Abstract` or other registered document edit (need types, CEL environments), or an edit to a kind's controller source, replaces the registration, which lives as long as the document's resource, in both registries. A changed controller source is loaded exactly as a full rebuild loads it today; a source that fails to load is a failed build and refuses the edit. Every instance whose effective kind chain, `base:` mapping or template body runs through the changed document joins the impact set, and the late-bound rule above then decides whether its holders are rebuilt.
- A child application's files (an `x-telo-application-source` edge) are reconciled through `Runtime.Reconcile`, also under `isolation: process`. A child answering `restartRequired`, or failing, has the resource that started it rebuilt in the parent, which starts a fresh child.

**What the watch loop does each cycle.**

- `reconcile()` is called when the current kernel finished its boot sequence (every `targets:` entry returned) and is still running. In every other state a new kernel is built as today: a finished one-shot app re-runs completely, a kernel still booting or one whose boot failed is replaced.
- Success that rebuilt something prints `[watch] reloaded <names>`; one that rebuilt nothing prints `[watch] nothing to reload`. `restartRequired` prints `[watch] restarting: <reason>` and rebuilds with the existing carries (ports, desktop host, inspect endpoint, share).
- A refusal before anything is unwound (load, analysis, `ERR_MANIFEST_VALIDATION_FAILED`, a failed replacement build, a controller source that fails to load) is printed exactly as a failed load is today, then `[watch] keeping the running application; waiting for changes`; the previous version keeps serving, the generation is kept, and no debug event is emitted — never `Kernel.RunFailed`, which a runner would read as the run failing.
- `ERR_RECONCILE_FAILED` is reported with its diagnostics, then `[watch] restarting: reconciliation failed`; the old kernel's `Kernel.Stopped` and the new one's `Kernel.Starting` follow, as for any restart.
- A successful reconcile emits `Kernel.Reconciled`, even with empty lists. A desktop watch host updates a rebuilt window or tray in place, as its replace-and-adopt already does, so a reconcile does not close and reopen the window.

**Watch generation.** The host supplies a fresh generation with a cycle exactly when it built a new kernel or the reconcile rebuilt at least one resource, to the new kernel on a rebuild and to `reconcile()` on a reconcile. A cycle that rebuilt nothing, or was refused, keeps the old generation: no `hello`, no page reloads. Live children get the new generation through `Runtime.Reconcile`, so one cycle has one generation across the tree. `ctx.watchGeneration` stays a plain string read as the current value; a controller serving long-lived clients subscribes once with `ctx.onWatchGenerationChanged` (out of process: `Watch.GenerationChanged`, sent only on a carrier whose protocol generation defines it). `Http.Server` writes a `hello` with the new generation on every open stream, and the client reloads on any `hello` that differs from its page's generation.

The kernel records, per resource, whether its controller read `ctx.watchGeneration` and whether it holds a live subscription. On a cycle that supplies a new generation, every in-process resource that read the generation without a subscription joins the impact set and is restarted in place, so it reads the new value. A module built against the previous SDK therefore keeps reloading its pages, at the price of its server restarting on each applied cycle. A carrier whose protocol generation does not define `Watch.GenerationChanged` (every native and out-of-process carrier today) is handed no generation: its controllers read `undefined`, which is "not a watch run", nothing on it restarts, and a server there offers no live reload. A carrier that defines the message is handed the generation with each resource's creation and told every change, so its resources are never restarted for it.

**Docs, ledger and bookkeeping.** `kernel/specs/watch-generation.md` is rewritten (cycle identity, per-cycle supply, the no-new-generation rule, per-resource read tracking, children), the runtime-seam spec gains `Runtime.Reconcile`, the controller-protocol spec gains `Watch.GenerationChanged` and the §7.1 dispatch-only proxy rule (a dispatch through it to a withdrawn target is `ERR_INVOKE_CANCELLED` on every carrier), and §2.2 of `kernel/docs/resource-lifecycle.md` (the part rule), the roster README (`acquiresAtInit`, one more row; the renderer refuses a role that does not state it) and the root lifecycle line naming it, the analyzer guide's `use` paragraph (the handle, the read ledger and its one recording accessor), the kernel and CLI guides (the readiness-listener bullet keeps "`reconcile()` leaves the state alone": a reconcile keeps `/readyz` answering `200`) (`Kernel.Reconciled`, the refused-edit rule for runners, the per-session accumulation of reloaded controller code), `modules/http-server/docs/live-reload.md` (a server on a carrier that cannot be told offers no live reload), the authoring-agent primer's description of `--watch` and a benefits-ledger entry ("Hot reload of only what changed", under Telo itself) are updated in the same change. Fragments are added for kernel, sdk, analyzer, cli and http-server (and any stdlib module whose `use` changes), and `telo release floor` measures the floors the new member and `use` values need.

**Polyglot debt.** `sdk/rust` and the napi backend hand the dispatch-only proxy at dispatch-only slots; `kernel/rust` and `cli/rust` host no `--watch` and owe the handle, the part rule (reading `acquiresAtInit`), build-then-swap, in-place restart, `Runtime.Reconcile` and the watch generation once they do; `analyzer/rust` owes the same read ledger.

## Decisions

- **Dispatch-only handle derived from `use`, in every run, with build-then-swap and in-place restart of started resources** — a holder that only dispatches a target holds nothing derived from it, and `use` already states that statically. The handle is handed in every run so correctness never differs between a watch run and a plain run; a replacement is built beside the running instance (`init()` performs no external I/O, except a role that `acquiresAtInit`, which is replaced in place) so a failed build refuses the edit and nothing waits or is cancelled. Rejected: restarting every started holder, or removing late binding (a handler edit under a router would still drop the server's connections, and an operation shared by many services restarts all of them); handing the handle only under watch (a controller reading outside dispatch passes a plain run and fails under `--watch`); a forwarding handle (anything a holder derived from the old instance goes stale silently); a controller-side declaration of what it reads plus an analyzer rule (a second statement of what `use` says, which can disagree and cannot check controller code); withdraw-then-rebind with calls waiting (an unbounded wait on the request path, cancelled in-flight calls, a full kernel restart when a rebuilt handler's `init()` fails); a new `x-telo-ref` property (restates `use`, can disagree with it); a per-kind replace hook (a second construction path every Service author must keep equal to a fresh create); narrowing only when nothing started is impacted (narrows nothing for a served app).
- **A read ledger instead of a list of declaration reads** — a hand-listed set of crossings drifts as annotations are added and a missed one serves stale data silently. It records always, as a reference to the derived value, so no analysis option exists and no embedder must remember one. Rejected: keeping and extending the list; the analyzer's declaration reader alone (it misses what controllers read at runtime); recording only when asked (an option every reconciling host must set and carry to child applications, to save a hashing cost the reference form does not have); a digest per read (a browser-safe hash in the analyzer and its Rust twin for a value only a reconcile reads).
- **Replacement is decided per part, not per edge** — which resources are rebuilt is an edge fact (early-bound), how a rebuilt group is replaced is a fact of its members: a part holding a role that `acquiresAtInit`, a started resource or a generation reader without a subscription is restarted in place, and every other part is swapped. A handle in front of an in-place member fails a dispatch in the gap with `ERR_INVOKE_CANCELLED` and never waits. `acquiresAtInit` is roster data because readers read role data, never a role's name. Rejected: making early binding transitive (an edge from the application's `targets:` into a server restarted in place would put the application document in the impact set, so every router edit would restart the kernel); building providers first (a provider acquires externally, so the new one can exist only after the old is unwound); naming `Telo.Provider` in the kernel and both analyzers (drifts from the Rust twin when a role is added); reusing `observedState: init` (it promises when `status:` is reported).
- **One recursive rule at every module context, including libraries and definitions** — there is no principled cut at the entry file's boundary, and one rule is smaller than an entry-only rule plus exceptions. Rejected: keeping library and definition edits as full rebuilds, which leaves "only what changed" false for every app with a local library or an own kind.
- **Replace kind registrations instead of the once-per-kernel rule** — that rule restarted the whole application, containers and pools included, on every edit to the application's own `Self.<Kind>`, the most common definition edit. Rejected: treating every controller-source edit as `restartRequired` (restarts containers and pools on each controller edit).
- **Reconcile only a booted, live kernel** — a torn-down kernel has nothing to keep, and a finished one-shot app must run again for the user to see the change.
- **A refused edit keeps the previous version serving** — a refusal before the unwind has touched nothing, as webpack-dev-server, Vite and the Phoenix reloader keep the last good build; a failure after an in-place unwind cannot be undone and rebuilds the kernel.
- **Boot entries are ordinary `use: call` slots** — the edge rule applies to `targets:` as to any slot, so a router or mount edit never reaches the root document, and a read crossing a boot entry that changes does. Rejected: never treating a `targets:` entry as a holder edge (a `when:` reading a resource would leave the running boot sequence differing from a fresh boot, and `Telo.Target` needs the same special case); a separate edge class for targets (restates `use: call`, can disagree with it).
- **Generation is the identity of a cycle that rebuilt something; an additive subscription member beside the plain string** — turning the field into an observable object would make a module built against the older SDK render it as text and reload pages in a loop. Pages reload on every cycle that rebuilt a resource because a server cannot know which resources a page's data passes through; a cycle that rebuilt nothing reloads nothing, since nothing a page reads changed. An in-process reader that never subscribes is restarted in place on a new generation rather than left serving stale pages; a carrier that cannot be told of a change is handed no generation, so nothing on it restarts for it. Rejected: reloading on an empty diff (discards page state on every save that changed nothing); stating the older-module case as a limit (silent staleness after the first partial reload); counting every instance on an older carrier as a non-subscribing reader (restarts every native controller, its holders and its pools on every save); a live getter with no read tracking (a reader that captured the value stays stale, and older `http-server` versions are pinned in published apps).
- **`Kernel.Reconciled` for a partial reload** — `--debug` is the run's machine surface, and a partial reload must not remove the signal an applied edit carried before. Rejected: emitting nothing (readers would parse stderr prose).
- **A reconcile leaves readiness alone** — the kernel's readiness listener exists only on deployed instances, which run without `--watch`, and an in-place restart lasts milliseconds against a probe period of seconds, as NGINX and Envoy stay ready across a reload. Rejected: a `503` from the unwind of a started resource until its `run()` returns (a state transition and a spec line for a window no probe observes).
- **No flag in either direction** — narrowed reload equals a fresh boot of every changed resource, so there is no mode whose correctness differs. A developer wanting a clean slate stops and starts the run. Rejected: an opt-in flag (everyone must discover it), an opt-out flag (a permanent mode that only brings the restart back).
- **Remaining kernel restart: the root `Telo.Application` document** — it is the root case of the library-document rule, and its values resolve once per kernel.

## Complete example after the change

A served application whose two routes share one handler:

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
listen: { port: 8080 }
mounts:
  - { path: /, mount: !ref api }
---
kind: Http.Api
metadata:
  name: api
routes:
  - request: { path: /hello, method: GET }
    handler: !ref greet
    returns:
      - status: 200
        content: { application/json: { body: !cel "result" } }
  - request: { path: /hi, method: GET }
    handler: !ref greet
    returns:
      - status: 200
        content: { application/json: { body: !cel "result" } }
---
kind: Telo.Value
metadata:
  name: greet
value: { text: Hello }
```

`greet` is named because two routes hold it. The router holds it at a dispatch-only slot, so it receives a handle, not the instance.

Before: changing `Hello` to `Hi` under `telo run --watch greeter.yaml`:

```
[watch] change detected in greeter.yaml
[watch] reloading...
```

The server is torn down, port 8080 is released and bound again, and every connection drops.

After:

```
[watch] change detected in greeter.yaml
[watch] reloaded Telo.Value/greet
```

The replacement `greet` is built beside the running one, the handle is repointed, a request in flight finishes with `Hello`, the next one answers `Hi`, and the server's socket, open connections, the `Http.Api` and the mount keep their instances. An open page reloads over the same event stream.

The router's contract decodes `result` against what `greet` returns, so a change to the shape it returns changes the read the router depends on. Adding a field to `value` makes that edge early-bound for this cycle:

```
[watch] change detected in greeter.yaml
[watch] reloaded Http.Api/api, Http.Server/server, Telo.Value/greet
```

Only those three restart, in place; the kernel, the other resources and any container stay. Changing `listen: { port: 8080 }` to `8081` prints `[watch] reloaded Http.Server/server`. Saving a comment-only edit rebuilds nothing, and no page reloads:

```
[watch] change detected in greeter.yaml
[watch] nothing to reload
```

The role key is plain roster data:

```
$ telo builtins Telo.Provider
acquiresAtInit: true
```

A save that rebuilds more than ten resources lists the first ten, then the rest as a count:

```
[watch] reloaded Telo.Value/a, Telo.Value/b, Telo.Value/c, Telo.Value/d, Telo.Value/e, Telo.Value/f, Telo.Value/g, Telo.Value/h, Telo.Value/i, Telo.Value/j and 4 more
```

**The provider case.** The same server, with a handler that queries a database, held by two routes:

```yaml
kind: Telo.Application
metadata:
  name: Ledger
imports:
  Http: ../modules/http-server
  Sql: ../modules/sql
  SQLite: ../modules/sqlite
variables:
  dbFile: { env: LEDGER_DB, type: string, x-telo-type: Telo.HostPath, default: /var/lib/ledger/ledger.sqlite }
targets:
  - !ref server
---
kind: SQLite.Connection
metadata:
  name: db
file: !cel "variables.dbFile"
---
kind: Sql.Query
metadata:
  name: lookup
connection: !ref db
---
kind: Http.Server
metadata:
  name: server
listen: { port: 8080 }
mounts:
  - { path: /, mount: !ref api }
---
kind: Http.Api
metadata:
  name: api
routes:
  - request: { path: /rows, method: GET }
    handler: !ref lookup
    inputs: { sql: "SELECT 1 AS one" }
    returns:
      - status: 200
        content: { application/json: { body: !cel "result.rows" } }
  - request: { path: /count, method: GET }
    handler: !ref lookup
    inputs: { sql: "SELECT 2 AS two" }
    returns:
      - status: 200
        content: { application/json: { body: !cel "result.rows" } }
```

Changing the variable's `default` to `/var/lib/ledger/ledger-2.sqlite` restarts the connection, which `acquiresAtInit`, and `lookup`, which holds it at an early-bound edge; the router holds `lookup` only through a handle, so it and the server keep their instances:

```
[watch] change detected in ledger.yaml
[watch] reloaded SQLite.Connection/db, Sql.Query/lookup
```

A request reaching `lookup` in the instant between its unwind and its rebuild is answered as a cancelled dispatch (`ERR_INVOKE_CANCELLED`) at once; the next one runs on the new pool.

**Refused edits** keep the application serving. A static refusal:

```
[watch] change detected in greeter.yaml
SCHEMA_VIOLATION: Telo.Value/greet: unknown property "vaule"
[watch] keeping the running application; waiting for changes
```

A replacement whose `init()` fails (here an invented `Acme.Matcher` compiling a pattern), or a controller source that fails to load, prints the failure the same way and keeps the old instance answering:

```
[watch] change detected in ledger.yaml
ERR_RESOURCE_INITIALIZATION_FAILED: Acme.Matcher/rules: invalid pattern "("
[watch] keeping the running application; waiting for changes
```

A failure after something was already unwound cannot be undone:

```
[watch] change detected in ledger.yaml
ERR_RECONCILE_FAILED: SQLite.Connection/db: unable to open database file
[watch] restarting: reconciliation failed
```

Changing the application document itself, or saving while the previous run had finished:

```
[watch] change detected in greeter.yaml
[watch] restarting: the application document changed
```

**The dispatch-only slot, for module authors.** `Http.Server`'s `verifier` slot (in the shared authentication shape) declares `use: trigger.inbound`, but its controller reads the verifier's published `issuer` and `challenges`, which is more than dispatch; the credential-source slot beside it and the throttle's `budget` slot (`use: call`, whose `limit` and `window` the server reads) are audited the same way. Before:

```yaml
verifier:
  x-telo-ref: { kind: Auth.Verifier, use: trigger.inbound }
```

In a plain `telo run` or under `--watch`, the first read of `issuer` fails:

```
ERR_REF_USE_UNDECLARED: Http.Server authentication[0].verifier is a dispatch-only reference; "issuer" is read outside dispatch. Add `dependency` to its `use`.
```

After:

```yaml
verifier:
  x-telo-ref: { kind: Auth.Verifier, use: [trigger.inbound, dependency] }
```

The holder then receives the instance, and the slot's edge is early-bound.

**A controller serving long-lived clients** subscribes once; the returned inverse unsubscribes when the resource is unwound:

```ts
class AcmeServer {
  private readonly streams = new Set<{ write(chunk: string): void }>();

  run(ctx) {
    return ctx.effect("announce watch generations", () =>
      ctx.onWatchGenerationChanged((generation) => {
        for (const stream of this.streams) {
          stream.write(`event: hello\ndata: ${JSON.stringify({ generation })}\n\n`);
        }
      }),
    );
  }
}
```

**The wire.** The open stream of `GET /_telo/live-reload/events` carries one `hello` per generation that rebuilt something, and nothing for a save that rebuilt nothing:

```
event: hello
data: {"generation":"g1"}

event: hello
data: {"generation":"g2"}
```

A parent reconciling a child application (and, for an out-of-process controller, the kernel telling it the generation) sends:

```
Runtime.Reconcile        { "generation": "g2" }
  -> { "reinitialized": ["Telo.Value/greet"], "removed": [] }
  -> { "restartRequired": "the application document changed" }   (or this answer, instead)
Watch.GenerationChanged  { "generation": "g2" }
```

`--debug` shows one `Kernel.Reconciled` per successful cycle, with empty lists when nothing was rebuilt:

```
Kernel.Reconciled { "reinitialized": ["Telo.Value/greet"], "removed": [] }
Kernel.Reconciled { "reinitialized": [], "removed": [] }
```

## Verify

- Editing a route handler's step body or value under `--watch` leaves the server's socket, its open connections, its mount and every other resource's instance identity unchanged; the next request runs the new body, and a request in flight across the swap completes with the old one, never cancelled.
- A handler whose new version fails `init()` leaves the old one answering and prints `[watch] keeping the running application; waiting for changes`, even when another edit in the same save would restart something in place.
- Editing a router's routes restarts only that router and the server it is mounted in, in place, and never prints `[watch] restarting: …`.
- Changing what a handler returns (its inferred output) restarts the router that decodes it; changing only its text does not.
- A holder of an `x-telo-schema-from` slot is rebuilt when the shape it reads changes, and not otherwise; each analyzer reader's test asserts its crossing appears in the ledger.
- A language-server analysis of a large manifest is not measurably slower than before the ledger, and a long-running plain run calling `ctx.resolveDeclaredManifest` per request keeps a constant ledger size.
- A slot declared `use: call` whose controller reads the target's reading fails with `ERR_REF_USE_UNDECLARED` naming the slot, in a plain `telo run` and under `--watch`.
- Editing the connection under a served handler (the Ledger example) restarts the connection and that handler only; the server's socket, open connections and the `Http.Api` keep their identity, a request sent during the restart fails at once and never hangs, and the next one succeeds on the new pool.
- A role with `acquiresAtInit: true` is restarted in place and never built beside its running instance; no reconcile or late-binding reader, in Node or Rust, names `Telo.Provider`.
- With `TELO_HOST_HEALTH_LISTEN` set, a reconcile that restarts a server in place leaves `GET /readyz` answering `200` throughout.
- Editing one resource in a local library rebuilds only that resource and the importer resources bound to it.
- Editing an application's own `Telo.Definition` rebuilds its instances and leaves an unrelated container running with the same container id; editing a kind's controller source rebuilds its instances with the new code, and a source that fails to load refuses the edit.
- Editing a child application's handler leaves the parent's resources and the child's other resources untouched, under `isolation: process` too.
- Editing `variables:` on the root restarts the kernel and prints `[watch] restarting: …`.
- An edit with a schema error leaves the previous version answering requests, prints `[watch] keeping the running application; waiting for changes`, emits no `Kernel.RunFailed`, and under a sessions supervisor leaves the run's generation open.
- A finished one-shot app prints `[watch] restarting: the application had finished` and runs again.
- With a page open, a handler edit that does not restart the server reloads the page over the same event stream; a refused edit and a comment-only edit reload nothing.
- With a module built against the previous SDK, a handler edit restarts that server and the open page reloads; with the current module the server is not restarted and the page reloads over the same stream.
- A `--watch` app with a native controller on a carrier whose protocol generation does not define `Watch.GenerationChanged` restarts nothing on that carrier across saves, and that controller reads the generation as undefined.
- An `Http.Api` edit under a served app never prints `[watch] restarting: …`, leaves `ctx.kernelInstanceId` unchanged, and shows `Kernel.Reconciled` with no `Kernel.Stopped` under `--debug`; the same holds when the server is started through a library's exported `Telo.Target`.
- Changing a resource that a boot `when:` reads, or an inline boot step's result shape, prints `[watch] restarting: the application document is in the impact set`.
- `--debug` shows one `Kernel.Reconciled` per successful cycle, the empty one included, and the watch end-to-end test waits on it.
- `telo run --help` lists no new option, and the watch end-to-end test passes without one.

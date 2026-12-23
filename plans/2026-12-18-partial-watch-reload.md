---
status: done
priority: medium
depends-on: []
packages: [kernel, sdk, analyzer, cli, modules, docs]
refinement: ready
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

After: an edit inside a route's handler rebuilds only that handler while its returned shape is unchanged; the server keeps its socket and connections and open pages reload. An edit to the router itself (routes, `request`, `returns`, a handler `!ref`) restarts that router and its server in place, not the kernel.

## Constraints

None.

## Surface

**Added**
- `telo.ref.use_undeclared` — `debug` log record, one per handle and member: a target held at a dispatch-only slot was read outside its entry points; it names the member and the slots, and the edge becomes early-bound.
- `Runtime.PrepareReconcile` — runtime-seam message: a child application loads the edit and builds its replacements beside what runs, answering ready, `restartRequired` or the `failure` that refuses the cycle.
- `Runtime.ApplyReconcile` — runtime-seam message: the child puts what it prepared in place and answers `reinitialized` / `removed`, or the `failure` after which it is restarted.
- `Runtime.DiscardReconcile` — runtime-seam message: the child drops what it prepared and keeps what runs.
- `ctx.onWatchGenerationChanged(listener)` — SDK context member, returns the unsubscribe function; the caller wraps it in `ctx.effect`.
- `Watch.GenerationChanged` — controller-protocol notification carrying the same fact to a carrier whose protocol generation defines it; a carrier that does not is handed no generation; on the runtime link a parent sends it to every live child.
- `Kernel.Reconciled` — debug event `{ reinitialized, removed }` after every successful reconcile (empty lists when nothing was rebuilt), instead of a `Kernel.Stopped` / `Kernel.Starting` pair.
- `[watch] reloaded <names>` — after a reconcile that rebuilt something: at most 10 `<Kind>/<name>` names (an imported resource prefixed with its import alias path, an inline one written `<Kind>/<holder>.<field>`, one in a child application `<Kind>/<holder>/<name>`, one more `/` per level), then `and <k> more`; a service or task re-created because nothing starts it any more is among them.
- `[watch] nothing to reload` — when no resource was rebuilt.
- `[watch] restarting: <reason>` — before a full rebuild; the kernel's only two `restartRequired` reasons, `the application document changed` and `the application document is in the impact set`, plus `the application had finished`, `the application was not running` (still booting, or its boot failed) and `reconciliation failed`.
- `[watch] keeping the running application; waiting for changes` — after a refused edit that touched nothing.
- `acquiresAtInit` — required boolean on every role document of the `Telo.Builtins` archive (`true` only on `Telo.Provider`), read by both roster readers and printed by `telo builtins`.

**Changed**
- `telo run --watch` — reloads only what changed by default; no flag in either direction.
- `x-telo-ref` `use` — at a slot whose members all dispatch the holder receives a dispatch-only handle in every run; stdlib slots whose controller reads a held target beyond dispatch (`Http.Server`'s `verifier` and credential-source slots among them) gain `dependency`.
- `ctx.watchGeneration` — still an opaque string compared only for equality, now the identity of a watch cycle rather than of a kernel; a reader serving long-lived clients subscribes with `ctx.onWatchGenerationChanged`.
- `GET /_telo/live-reload/events` — writes a new `hello` with the new generation on every cycle that supplies one.

**Removed**
- `restartRequired` reasons `an imported module changed`, `a resource kind definition changed`, `a resource kind definition is in the impact set`, `a resource is held through a by-name resolution` and `a running resource would be rebuilt`.
- `[watch] reloading...`, replaced by the lines above.
- The rule that a kind registration is once per kernel.

## Vocabulary

+1 −0: the role key `acquiresAtInit`.

- **Need:** the Ledger manifest below — a handler holds an `SQLite.Connection` (a provider) and the author edits it: its `init()` acquires a pool, so a second one cannot be built beside the running one and it is restarted in place rather than swapped. No reader may name `Telo.Provider` to know that.
- **Cheaper options:** naming the role in the kernel and both analyzers loses to the roster rule that readers read role data, never a role's name; reusing `observedState: init` loses because it promises when `status:` is reported and would break that for a role that reports from `init()` without acquiring; a module cannot declare a role; there is no existing term to widen.
- **Future uses:** None beyond this plan.
- **Editor:** none — authors never write it; `telo builtins <Role>` prints it from the existing generic roster reader.

## Impact

- **Performance:** a reconcile still re-reads every file and re-runs the whole analysis (saving instance construction, not analysis cost); each dispatch at a dispatch-only slot, in every run, pays one handle lookup; every analysis and kernel keeps a read ledger bounded by the static graph; each running child application re-reads and re-analyzes its own files every cycle.
- **Complexity:** one recursive reconcile rule replaces the entry-only rule plus five escalations, at the price of a dispatch-only handle, a read ledger, a record of who started what, a partition of the changed set into parts replaced in place or swapped, definition replacement and a two-phase reconcile across child applications, across kernel, sdk, analyzer, cli and http-server.

## Solution

**One recursive rule.** A changed resource, together with the holders that depend on its structure, is rebuilt in the module context that owns it. A changed module document rebuilds whatever instantiated it. The only change that still restarts the kernel is a change to the root `Telo.Application` document, or that document entering the impact set, because its `targets:`, variables, ports, logging, tracing, metrics and translations are resolved once per kernel. Keeping library and definition edits as full rebuilds would leave "only what changed" false for every app with a local library or an own kind.

**Early-bound and late-bound edges.** The impact set was closed over every holder edge; it is now closed only over early-bound edges. A reference edge is late-bound when all hold:

1. Every member of the slot's `use` set dispatches (`call`, `detached`, `trigger.inbound`, `trigger.consumer`; a step's `invoke:` target counts as `call`).
2. No recorded read crosses it. Every analyzer reader that consults another resource's declaration records, once per holder, target and place, the value it derived (a frozen reference, no hash); the kernel's `Ref.Contract` and `Ref.Declaration` answers do the same, keyed by the caller's declaration of record and the declaration reached. Prepared declarations and callable data views keep no value: they record only an early-bound edge from the holder to every declaration they reached (a prepared declaration's include the kind definitions it resolved). A by-name resolution during create or init is an early-bound edge too. The ledger is therefore bounded by the static graph, never by stored documents or call count. Every read belongs to a declared resource, fixed when the reader is created: a scope member's holder, a template entry's consumer, the resource that opened a child context, and, where an import is replaced whole, the import for its library. An instance already unwound binds nothing, so no read is left without a holder. A reconcile compares old and new by equality of plain encodings; the edge is late-bound only if every crossing read is equal and no read of the target's published reading (`resources.<name>…` at a creation-time site) crosses it.
3. No undeclared read was recorded through the handle (below).

Every other edge is early-bound and behaves as today. Every analysis and every kernel records through one accessor, so there is no option for a host to set; a hand-listed set of reads would drift as annotations are added.

**Boot entries** (`targets:` on `Telo.Application` and `Telo.Target`) are ordinary `use: call` slots under the same rule, so a router or mount edit never reaches the root document. Only a changed read crossing a boot entry (a `when:` reading a resource, an inline boot step's inferred result) puts the root document in the impact set and restarts the kernel. "Started at most once" is recorded per instance, not per name, and every reach of an instance is recorded by the resource that made it, one that found it already started included. When an edit replaces or removes a starter, each service or task it had started stays up only if a starter that stands reached it too, or an unguarded entry of the next load surely starts it (the analyzer's boot walk, read through starters that stand or are themselves surely started). Any other joins the impact set and is re-created un-started, a nested `Telo.Target` and what only it started included. An entry behind a `when:` is never sure, so what it started goes down with its target and is started again if the condition holds. This is decided before anything is unwound, so a service swapped for another on the same port releases it first.

**The handle.** At a slot whose `use` members all dispatch, in every run and on every carrier (in process, napi, out of process), the kernel hands the holder the controller-protocol dispatch-only proxy: the resource's identity and the role's entry points, resolved to the live instance on every dispatch. In process, any other member (a field, a method, a membership test) is answered from the live instance, its methods bound to it, and recorded: the edge is early-bound for every holder handed that handle, so nothing derived from the old instance goes stale, and one `debug` record `telo.ref.use_undeclared` names the member and the slots. Boot entries are handed none. A handle whose target is unwound and not yet rebuilt answers any access with `ERR_INVOKE_CANCELLED`. The records are checked again in the same synchronous step before anything is repointed or unwound, and the partition redone when the impact set grew. Raising an error instead would break every application pinning an already published module whose slot omits `dependency`, possibly first on live traffic, with no static check able to see it. Every stdlib slot whose controller reads beyond dispatch is audited and gains `dependency`, which keeps reloads predictable and narrow. Rejected: restarting every started holder (a handler edit would still drop the server's connections); a new `x-telo-ref` property marking late-bound slots (restates `use`, can disagree); a per-kind replace hook (a second construction path every Service author must keep equal to a fresh create).

**Parts and replacement.** The impact set is split into connected parts over its early-bound edges, and each part is replaced as one unit: **restarted in place** when a member's role has `acquiresAtInit: true` (a second instance cannot be built beside the first) or a member's `run()` has been dispatched; otherwise **built beside and swapped**. A holder reaching an in-place member only through a handle holds nothing derived from it and is not in its part, so editing a connection restarts the connection and the handlers holding it, not the router and server above them. One reconcile runs:

1. *Static half.* Load, analysis and the read comparison; a refusal touches nothing.
2. *Build.* Child applications are prepared first (below). In the init loop's order, each built-beside part is created and initialized beside its running instances; handles inside it point at the replacements.
3. *Refuse cleanly.* A failed build of a built-beside part or a child application's refusal, discards the replacements and every prepared child and refuses the cycle with nothing touched in any kernel of the tree; a failure in an in-place part (step 5) is the one case that cannot be undone.
4. *Swap.* Handles are repointed atomically, child applications are applied right after; each old instance finishes its in-flight dispatches, then its effects are unwound. No call waits and none is cancelled (withdraw-then-rebind would wait on the request path and cancel in-flight calls).
5. *Restart the in-place parts,* the holder of a child application that failed to apply among them, a separate pass after the swap, all of them unwound consumer first, then re-created and re-initialized; then the kernel repeats the starts made by starters that stand, in the order of their entries, and each rebuilt starter starts its own entries by running, at most once per new instance. An instance no starter reaches stays un-started. The kernel holds throughout, so the hold count never reaches zero; a rebuilt Service binds the same resolved port. A dispatch through a handle to a member between its unwind and its rebuild ends with `ERR_INVOKE_CANCELLED`, the rule for a dispatch reaching a withdrawn target on every carrier. A failure here is `ERR_RECONCILE_FAILED`, then `[watch] restarting: reconciliation failed`.

Making early binding transitive would put the application document in the impact set on every router edit; building providers first is impossible because a provider acquires externally.

**Imported libraries, definitions and child applications.**

- Each `Telo.Import` instance loading an edited local library reconciles its child context by the same rule (a `shared` library once). The closure crosses contexts at the exported resource a `!ref Alias.name` names, not at the whole import; a change to the `Telo.Library` document makes each importing `Telo.Import` a changed resource of its own context.
- A `Telo.Definition`, `Telo.Abstract` or other registered document edit, or an edit to a kind's controller source, replaces the registration, which lives as long as the document's resource, in both registries (the once-per-kernel rule restarted the whole application, containers and pools included, on every edit to an own `Self.<Kind>`). A changed controller source is loaded exactly as a full rebuild loads it today; one that fails to load is a failed build and refuses the edit. Every instance whose effective kind chain, `base:` mapping or template body runs through the changed document joins the impact set.
- A child application (started by a kind whose `extends:` chain carries `x-telo-application-source`) is reconciled in two phases, also under `isolation: process`: `Runtime.PrepareReconcile`, then exactly one of `Runtime.ApplyReconcile` or `Runtime.DiscardReconcile`. A kernel runs its static half, plans, prepares every live child whose holder is not being replaced (concurrently, at most one per core; each prepares its own children first), plans again, builds, swaps, applies the children, then runs its in-place pass. A child answering `restartRequired` when prepared, or `failure` when applied, has the resource that started it rebuilt in the parent; a `failure` when prepared refuses the cycle, every child's refusal reported in one error. On apply a child plans again and answers `failure` when a widened plan cannot be built. One message with a phase would give a request-dependent answer; a single exchange would leave one child swapped when its sibling refuses. No timeout: an `init()` may be slow, and a link that ends discards what was held. A child still booting or finished is not reconciled: its holder is rebuilt when a file of the source it was started with (modules, controller sources and its own children included) changed, else left alone. Entering a child is written `/` because `web.greet` is the spelling of a value inline at `web`'s `greet`.

**What the watch loop does each cycle.**

- `reconcile()` is called when the current kernel finished its boot sequence and is still running. Otherwise a new kernel is built and `[watch] restarting: <reason>` is printed: a finished one-shot app must run again for the user to see the change, and a kernel still booting or one whose boot failed has nothing to keep.
- Success that rebuilt something prints `[watch] reloaded <names>`; one that rebuilt nothing prints `[watch] nothing to reload`. `restartRequired` prints `[watch] restarting: <reason>` and rebuilds with the existing carries (ports, desktop host, inspect endpoint, share).
- A refusal before anything is unwound (load, analysis, `ERR_MANIFEST_VALIDATION_FAILED`, a failed build, a controller source that fails to load), in this application or any child, is printed as a failed load is today, then `[watch] keeping the running application; waiting for changes`: the previous version keeps serving, the generation is kept and no debug event is emitted — never `Kernel.RunFailed`, which a runner would read as the run failing.
- A save during a cycle never interrupts it; any number of them become the one next cycle.
- A successful reconcile emits `Kernel.Reconciled`. A desktop watch host updates a rebuilt window or tray in place, so a reconcile does not close and reopen the window.

**Watch generation.** The host supplies a fresh generation with a cycle exactly when it built a new kernel or the reconcile rebuilt at least one resource anywhere in the tree; a cycle that rebuilt nothing, or was refused, keeps it (no `hello`, no reload — a no-op save must not discard page state). After its cycle each kernel sends it to every live child as `Watch.GenerationChanged`, one it restarted included, so one cycle has one generation across the tree. `ctx.watchGeneration` stays a plain string (an observable object would make an older module render it as text and reload pages in a loop); a controller serving long-lived clients subscribes once with `ctx.onWatchGenerationChanged` (out of process: `Watch.GenerationChanged`). `Http.Server` subscribes and writes a `hello` with the new generation on every open stream; the client reloads on any `hello` that differs from its page's generation. A carrier whose protocol generation does not define `Watch.GenerationChanged` is handed no generation, so its controllers read `undefined` ("not a watch run") and a server there offers no live reload.

**No flag in either direction:** after a reload exactly what a fresh boot would start is running, and every changed resource is as a fresh boot would build it, so no mode's correctness differs; a clean slate is stopping and starting the run.

**Docs and bookkeeping.** Specs and guides for each named surface (including controller-protocol §7.1, where a dispatch to a withdrawn target is `ERR_INVOKE_CANCELLED` on every carrier, and the `Http.Server` live-reload doc), `docs/authoring-primer.md`'s description of `--watch`, a benefits-ledger entry ("Hot reload of only what changed", under Telo itself), a fragment per touched unit and `telo release floor`.

**Polyglot debt.** `kernel/rust` and `cli/rust` host no `--watch` and owe the handle, the part rule, build-then-swap, in-place restart, the three child reconcile messages and the watch generation once they do; `analyzer/rust` owes the read ledger; `sdk/rust` and the napi backend hand the dispatch-only proxy at dispatch-only slots.

## Example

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

`greet` is named because two routes hold it; the router holds it at a dispatch-only slot, so it receives a handle. Changing `Hello` to `Hi` under `telo run --watch greeter.yaml`:

```
# Before                                   # After
[watch] change detected in greeter.yaml    [watch] change detected in greeter.yaml
[watch] reloading...                       [watch] reloaded Telo.Value/greet
```

After, `greet` is built beside the running one and the handle is repointed: a request in flight finishes with `Hello`, the next answers `Hi`, and the socket, connections, `Http.Api` and mount keep their instances; an open page reloads over the same event stream.

The router decodes `result` against what `greet` returns, so adding a field to `value` changes a read the router depends on and makes that edge early-bound for the cycle:

```
[watch] change detected in greeter.yaml
[watch] reloaded Http.Api/api, Http.Server/server, Telo.Value/greet
```

Only those three restart, in place. A comment-only save prints `[watch] nothing to reload` and no page reloads; editing `variables:` on the application prints `[watch] restarting: the application document changed`.

**The provider case.** A handler that queries a database, held by two routes:

```yaml
kind: Telo.Application
metadata:
  name: Ledger
imports:
  Http: ../modules/http-server
  Sql: ../modules/sql
  SQLite: ../modules/sqlite
targets:
  - !ref server
---
kind: Sql.Query
metadata:
  name: lookup
connection:
  kind: SQLite.Connection
  file: /var/lib/ledger/ledger.sqlite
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

Changing `file:` to `/var/lib/ledger/ledger-2.sqlite` restarts the connection, which `acquiresAtInit`, and `lookup`, which holds it at an early-bound edge; the router holds `lookup` only through a handle, so it and the server keep their instances:

```
[watch] change detected in ledger.yaml
[watch] reloaded SQLite.Connection/lookup.connection, Sql.Query/lookup
```

A request reaching `lookup` between its unwind and its rebuild is answered at once as `ERR_INVOKE_CANCELLED`; the next one runs on the new pool.

**Refused edits** keep the application serving. A static refusal, and a failure after something was already unwound (which cannot be undone):

```
[watch] change detected in greeter.yaml
SCHEMA_VIOLATION: Telo.Value/greet: unknown property "vaule"
[watch] keeping the running application; waiting for changes

[watch] change detected in ledger.yaml
ERR_RECONCILE_FAILED: SQLite.Connection/lookup.connection: unable to open database file
[watch] restarting: reconciliation failed
```

**The dispatch-only slot, for module authors.** `Http.Server`'s `verifier` slot declares `use: trigger.inbound`, but its controller reads the verifier's published `issuer` and `challenges`. Before:

```yaml
verifier:
  x-telo-ref: { kind: Auth.Verifier, use: trigger.inbound }
```

Reading `issuer` works, and makes the edge early-bound: an edit to the verifier restarts the server with it. With `logging: { level: debug }` the omission is visible:

```
telo.ref.use_undeclared  Http.Server authentication[0].verifier is a dispatch-only reference; "issuer" is read outside dispatch. Add `dependency` to its `use`.
```

After:

```yaml
verifier:
  x-telo-ref: { kind: Auth.Verifier, use: [trigger.inbound, dependency] }
```

The holder then receives the instance and the slot's edge is early-bound.

**A controller serving long-lived clients** subscribes once; the returned inverse unsubscribes when the resource is unwound:

```ts
run(ctx) {
  return ctx.effect("announce watch generations", () =>
    ctx.onWatchGenerationChanged((generation) => this.announce(generation)),
  );
}
```

**The wire.** A parent reconciling a child application, and the kernel telling a carrier that defines the notification:

```
Runtime.PrepareReconcile  { "instance": "web", "run": "r1" }
  -> {}
  -> { "restartRequired": "the application document changed" }   (or)
  -> { "failure": { "code": "…", "message": "…" } }              (or)
Runtime.ApplyReconcile    { "instance": "web", "run": "r1" }
  -> { "reinitialized": ["Telo.Value/greet"], "removed": [] }
  -> { "failure": { … } }                                        (or)
Runtime.DiscardReconcile  { "instance": "web", "run": "r1" }     (instead of Apply)
  -> {}
Watch.GenerationChanged   { "generation": "g2" }
```

The open stream of `GET /_telo/live-reload/events` — before, one `hello` per stream; after, a new one per cycle that rebuilt something, and none after a comment-only save:

```
event: hello
data: {"generation":"g1"}

event: hello
data: {"generation":"g2"}
```
## Verify

- Editing a route handler's step body or value leaves the server's socket, open connections, mount and every other resource's identity unchanged; a request in flight across the swap completes with the old body, never cancelled, and the next runs the new one.
- Editing an `Http.Api` restarts only that router and its server in place and never prints `[watch] restarting: …`; `ctx.kernelInstanceId` is unchanged and `--debug` shows one `Kernel.Reconciled` per successful cycle (the empty one included) with no `Kernel.Stopped`, also when the server is started through a library's exported `Telo.Target`.
- Changing what a handler returns restarts the router that decodes it; changing only its text, or a handler edit leaving its contract equal, does not.
- A holder of an `x-telo-schema-from` slot is rebuilt when the shape it reads changes, and not otherwise; each analyzer reader's test asserts its crossing appears in the ledger.
- A plain run that prepares 200 distinct stored documents (`ctx.prepareDeclaration`) keeps the same ledger size as one that prepares one; under `--watch`, editing a declaration such a document maps restarts the preparing resource and a native callable whose data view reaches a changed declaration, and both appear in `[watch] reloaded <names>`.
- A `use: call` slot whose controller reads the target's reading works in a plain `telo run`, writes `telo.ref.use_undeclared` once at `debug`, and under `--watch` editing the target rebuilds the holder, also when the first read happens while the replacements are being built; editing the throttle budget of an `Http.Server`, which is only dispatched, rebuilds the budget alone.
- Editing the connection under a served handler (the Ledger example) restarts the connection and that handler only; the server's socket, connections and `Http.Api` keep their identity, a request during the restart fails at once and never hangs, and the next succeeds on the new pool. A role with `acquiresAtInit: true` is never built beside its running instance, and no reconcile reader in Node names `Telo.Provider`.
- A handler whose new version fails `init()`, or an edit with a schema error, leaves the previous version answering, prints `[watch] keeping the running application; waiting for changes` even when another edit in the same save would restart something in place, and emits no `Kernel.RunFailed`.
- Changing a resource a boot `when:` reads, or an inline boot step's result shape, prints `[watch] restarting: the application document is in the impact set`; editing `variables:` on the root prints `[watch] restarting: the application document changed`; a finished one-shot app prints `[watch] restarting: the application had finished` and runs again, and a save while the app is still booting or after a failed boot prints `[watch] restarting: the application was not running`.
- Editing one resource in a local library rebuilds only that resource and the importer resources bound to it; editing an application's own `Telo.Definition` rebuilds its instances and leaves an unrelated container running with the same container id; editing a kind's controller source rebuilds its instances with the new code, and a source that fails to load refuses the edit.
- Editing a child application's handler leaves the parent's resources and the child's other resources untouched, under `isolation: process` too.
- With a page open, a handler edit that does not restart the server reloads the page over the same event stream; a refused edit and a comment-only edit reload nothing. A native controller on a carrier without `Watch.GenerationChanged` restarts nothing across saves and reads the generation as undefined.
- Removing an entry from a `Telo.Target`, or turning its `when:` false, closes that service's port and lists both in `[watch] reloaded`; an entry a second target also starts keeps its socket and connections. Replacing an entry by another service on the same port never prints `[watch] restarting: …`. Adding an entry starts it and leaves the running ones' identity unchanged. Dropping a nested `Telo.Target` stops what only it started; a service edited and dropped in one save is not started; dropping the last thing that runs ends the app.
- A late read by an instance the reconcile already unwound adds nothing to the ledger, and a later edit of what it read reloads narrowly; a resource in a child context a controller opened binds that controller's resource.
- Two sibling children, one edit valid and the other failing `init()`: neither changes, both answer the old version, the generation is kept, and the child's error is printed with its file and line, then `[watch] keeping the running application; waiting for changes`; the same when the failing build is the parent's.
- A child whose apply fails restarts alone, without `[watch] restarting: …`; a page of an unchanged sibling and one of a child restarted in the same cycle hold the same new generation. A grandchild edit starts a cycle and prints `Telo.Value/web/inner/greet`.
- A child ending between prepare and apply hangs nothing, and a one-shot child finishing there with unchanged files is not run again. Three saves during a slow build cause one further cycle, on the last content. Every child case gives the same result under both isolations.

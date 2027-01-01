---
description: "v1.0 spec: resource lifecycle stages (Validated, Initialized, Draining, Teardown) and topological ordering across dependency graphs"
---

# Telo Resource Lifecycle Specification (v1.0 Draft)

## 1. Overview

Telo is an execution engine (Micro-Kernel) that runs application logic defined entirely in declarative YAML manifests. Because Telo routes execution based on a `Kind.Name` registry and relies on strictly isolated contexts, managing the deterministic lifecycle of resources and modules is critical.

This specification defines the lifecycle events that orchestrate how modules and their internal resources transition through the engine's core operational phases: _Loads_, _Expands_, _Indexes_, and _Dispatches_.

## 2. The Lifecycle Stages

Every resource instance and module in the Telo dependency graph must transition through the following strictly ordered lifecycle events:

### 2.1. `Validated` (Contract Verification)

**Phase:** Post-_Loads_ and Post-_Expands_.
Before the kernel allocates memory or initiates any heavy I/O operations, it must verify the structural integrity of the module.

- **Action:** The kernel validates the provided `variables` and `secrets` against the module's JSON Schema definitions. Host environment variables are bound only through the root Application's `env:`-keyed `variables:`/`secrets:`/`ports:` entries; child modules never touch the host environment.
- **Purpose:** Ensures that the module's contract is fully satisfied and all templates are successfully expanded before proceeding.

### 2.2. `Initialized` (Context Sealing)

**Phase:** End of _Indexes_, transitioning to _Dispatches_.
This event signifies that a resource has successfully allocated its underlying state (e.g., an active database connection or an HTTP server instance).

- **Module Aggregation:** A module emits `Initialized` **only** when all of its internal `resources` and imported dependencies (`imports`) have successfully emitted their own `Initialized` events.
- **Context Sealing (The Immutability Rule):** Upon the module emitting `Initialized`, the kernel finalizes the **Module Context** in memory. This context **MUST** be sealed and become strictly read-only **for the remainder of that generation**.

  The seal is scoped to a generation rather than to the process, because the thing it protects against is a context mutating *underneath running dispatch* — not a context ever changing at all. A **reconciliation** ends one generation and opens the next: the resources whose declarations moved are unwound, the new declarations are registered, and the context seals again. What must never happen is a registration landing in a sealed context, which is the failure the rule exists to name: a resource that registers an inline definition into a module after boot lands in a pending queue nothing will drain again, so it is never created and its dispatch fails with `ERR_RESOURCE_NOT_FOUND`.

  A process that never reconciles has exactly one generation. `Kernel.reconcile()` opens the next one: it re-reads the entry and everything it imports, compares the declarations of every module that stands, and replaces what moved together with everything bound early to it (§2.4.2). `telo run --watch` calls it on every save while the application runs and builds another kernel only when it answers `restartRequired`, fails after it had begun, or nothing is running to keep.

  One reconcile runs in five steps:

  1. **The static half.** Load, analysis, the comparison and the order. The load fills a state of its own — graph, declarations, definition registry, controllers — which takes over at the swap and is dropped by a refusal, so the next reconcile compares against what runs. Nothing that runs ever reads it.
  2. **The build.** What is replaced splits into **parts**: resources joined by early-bound edges are replaced as one. A part none of whose members acquires as it initializes (a role with `acquiresAtInit: true`), nor was started as a boot entry, is created and initialized beside the instances it replaces. What the build makes — instances, declarations, readings, module calls, handles — is seen by the build alone, and its events are held.
  3. **A clean refusal.** A replacement that fails to create or initialize discards the build, its effects unwound, and is thrown with nothing that runs touched, even when another part of the same edit would have been restarted.
  4. **The swap.** What was read while the replacements were built is asked for again; when it binds more to what is replaced, the build is discarded and made again with it. Otherwise names, readings, module calls and handles move to the replacements in the same synchronous step. Each replaced instance finishes the dispatches it is serving, the streams it returned included, and is then unwound, a holder before what it holds. Nothing waits for it, and nothing it serves is cancelled: until it is done it goes on reaching the siblings replaced or removed with it, by name, through a handle and through a module call. What it reports by then is published nowhere, and since its resource goes on, no `Teardown` event tells of it. Two things do not wait for it: a restart of something it is bound to, or holds through another replaced instance, and the application's own teardown. Either unwinds it at once, everything replaced that holds it first, whatever it is serving.
  5. **The restarts.** Every other part is restarted where it stands: unwound consumer first — all of them, before anything starts — and rebuilt un-started. Then the starts are made again, each once: those of a starter that stands, by the kernel, in the order a boot makes them; those of a rebuilt starter by its own run. The kernel holds itself alive throughout, and a service binds the port it had. A dispatch reaching a member before it stands again is `ERR_INVOKE_CANCELLED`, at once.

  **Stopping the application ends a reconcile.** `Kernel.teardown()` cancels what the reconcile runs, starts nothing more of it and waits for it, up to 15 seconds: a resource that has not finished initializing by then is left behind, reported as `telo.reconcile.abandoned`, and is undone when its `init()` returns.

  **One rule in every module.** A resource changed in a library is replaced in the library's own context, by the same steps and in the same swap as the application's: in each instance of an isolated library, once in a `lifecycle: shared` one. What it reaches outside the library is what is bound to that export — a resource of the importer whose slot holds `!ref Lib.store`, that reads `resources.Lib.store` or calls `Lib.fn(…)` — and never everything bound to the import. A refusal in one module leaves every module as it was, and is told at the file and line where that module writes the resource.

  An import itself is replaced when its library's `Telo.Library` document changed (its `imports:` and `exports:` included), when a named shape its `variables:` or `secrets:` name did, when what it supplies did, when it names another library, or when an instance or a need it hands down is replaced, whether the `imports:` map or a `Telo.Import` document writes it. It is then restarted in place, whole. A `lifecycle: shared` library goes down with the last import reaching it; one that an open scope run reaches as well ends with that run.

  **A kind is replaced with its registration.** Its registration lives as long as the document that made it, so an edit to a `Telo.Definition`, a `Telo.Abstract`, a `Telo.NeedType` or a translations kind registers it again, and so does an edit to its controller's source, to anything the source is built from, or to a named shape its document names. Every resource running through it goes with it: an instance of the kind, of one extending it, of one implementing the abstract, and of one whose `base:` mapping or template body names it. The controller is loaded as a boot loads it, before anything is replaced; one that does not build or load refuses the edit, located at its file. What decides is the bundle a source builds to, never its modification time: a save that leaves every byte of the bundle as it was — nothing changed, a comment the build drops, a file put back after a refused edit — replaces nothing, and one that changes any of them, a comment the build keeps included, replaces the kind. The old code and the new are both loaded until what the old serves is done, each with module state of its own; a source edited back to a bundle the process ran before is that module again, with the state it holds. A native controller already loaded into the process (napi, cargo) is the one exception: a process loads an addon once, so an edit to its source takes a new process.

  **A file a resource was handed** — `!include-text`, `!include-bytes`, `!module-path`, `!native-path`, a file its controller resolved, a browser entry — is a part of it: a resource whose file changed is replaced though its declaration did not. A file is told by its modification time, a browser entry by its content.

  **How an outcome names what it replaced:** `<Kind>/<name>`, the kind as its declaration writes it, beneath the aliases leading to its library (`Acme.Greeter/Lib.greet`, `Acme.Greeter/Outer.Inner.greet`). A resource of an isolated library is named once per instance; one of a shared library, and a kind, once, by the shortest way to the library, the first by name among equals. An import replaced whole is named alone (`Telo.Import/Lib`). Names come in alphabetical order.

  **What runs afterwards is what a boot of the edited manifest starts.** Every start is recorded by the resource that made it — one reaching an instance that had started already included — and the application itself always stands. When an edit replaces or removes a starter, a service or task it had started stays up only where a starter that stands reached it too, or where the edited manifest surely starts it: an entry with no `when:` reaches it, from the application's `targets:` or from a `Telo.Target` that stands or is itself surely started. Every other one is replaced with its starter, before anything is unwound, and is left un-started unless something starts it again — a nested `Telo.Target` and what only it started included. So an entry dropped from a target closes that service's port, one swapped for another on the same port frees it first, what a dropped task's `run()` returned is undone, and dropping the last thing that runs ends the application. An entry behind a `when:` is never sure: what it started is restarted with its target if the condition holds. A dropped operation entry changes nothing.

  **A child application the kernel runs is reconciled with it**, in its process or in one of its own. Each running child prepares the edit before the parent builds anything (step 2), so a refusal in any of them is a clean one everywhere (step 3), and applies it right after the parent's swap; one that cannot be reconciled, or cannot apply what it prepared, is started anew by the resource that runs it, among the restarts. A child still starting or already ended is started anew only when a file it was made of changed. What it replaced is named beneath the resource running it: `Telo.Value/web/greet`. The cycle, its messages and its refusals are `kernel/specs/runtime-seam.md` §4.

  **What it will not narrow**, each returning `restartRequired` with nothing touched:

  - **The application document changed** (`the application document changed`), its `imports:` and the files its needs name included. An application run from `oci://` or `http(s)://` whose ref now reaches another copy answers the same, whatever in it changed.
  - **The application document is bound early to what did** (`the application document is in the impact set`) — a boot entry's `when:` reads a changed resource, one entry reads the result of another whose shape changed, or its `variables:` or `secrets:` name a shape that changed. `targets`, `variables` / `secrets` / `ports` / `logging` resolve once for the whole application. An entry that only starts a changed target does not reach the document. So is what a context opened for no resource read ([evaluation context](./evaluation-context.md) §5.5).

  **Signatures are taken at load time, not at reconcile time.** The kernel registers the very manifest objects it loaded, and resolving a reference writes a live instance into one — a boot target's `!ref` above all. A signature taken later renders those slots opaque and reports a change that never happened, which on the application document means escalating every reconciliation there is.

  **A failure in the fifth step leaves the kernel degraded**, and says so (`ERR_RECONCILE_FAILED`): the resources are already gone and there is no state to roll back to. Every other failure, and every `restartRequired`, guarantees that nothing was touched.

  Reconcile also assumes a **stable environment**: it compares declarations, so a `!cel "variables.port"` whose environment variable moved behind it is not detected. `telo run` resolves the environment once at startup, so this holds for a watch loop and would not for a host that re-reads the environment.

  It is not incremental in cost, only in effect. Every file of the previous graph is dropped from the loader cache and re-read, the whole analysis pass re-runs, and every library that stands is read again; what it saves is instance construction. A library is analysed on its own only when something of it, or of what it imports, is replaced.
- **Outcome:** The kernel enters the _Dispatches_ phase and begins routing ephemeral **Execution Contexts** (triggers/requests) to the module.

_(Note on Fast-Fail Execution: Telo does not utilize a continuous `Ready` state. Because the `Execution Context` is highly ephemeral and deep copying is prohibited for performance, resources must handle connection drops during the Dispatches phase by failing the specific execution instantly.)_

#### 2.2.1. Reporting a Failed Initialization

The init loop retries until no pass makes progress, so when it gives up, every resource downstream of a failure is also unfinished. Reporting them flat means one actionable line buried under N shadows of itself, and the shadows come first (a resource that never got created is listed before one whose `init()` threw). The kernel therefore **classifies** the failure set before raising `ERR_RESOURCE_INITIALIZATION_FAILED`.

**What makes an entry derived is its error CODE, never its edges.** An entry is derived when it carries `ERR_LOCAL_REF_PENDING` or `ERR_CROSS_MODULE_REF_PENDING` — a deferral, which says the resource never ran and so has nothing of its own to report. Everything else is a **root cause**, including a resource that references a failed dependency *and* fails its own validation: an edge proves an edge exists, not that this entry's failure came from it, and collapsing on that basis would swallow a real error the author has to fix. (The edge is not trustworthy on its own terms either — `collectResourceRefs` walks `with:`-scoped inline declarations, whose names resolve scope-locally, so a scoped `!ref Db` can collide with a failed module-level `Db`.)

Reference edges are used for **attribution only**: they name which failure a deferred entry is waiting on. `blockedBy` is the **root** of the chain, not the immediate blocker, since that is the name a reader has to go fix; the walk stops at the first entry that is not itself derived. A deferral with no visible edge (a `!cel "resources.X"` read) is still derived, just unattributed. Edges are captured at `create()` time, before Phase-5 injection replaces refs with live instances, so the walk never descends into a controller's object graph.

Classification never hides everything: if no entry survives as a root (every failure is a deferral), the whole set is reported unclassified.

The diagnostics of a **nested** context — an import initializing its library's resources — are attached to the importing entry as `children` rather than flattened into its message, so the child's own root causes stay distinguishable from the child's own cascade and the error count sees the real leaves rather than one `Telo.Import`. A child context's roots are reported even when the entry wrapping them is itself collapsed — they are not shadows of the *parent* context's failure. Both the aggregate message and the importing entry's headline come from `summarizeInitFailures(diagnostics)`; neither is recovered by re-parsing the other's rendered text.

Renderers consume the classification (`derived` / `blockedBy` / `children`); they do not re-derive it. The CLI prints root causes in full and collapses each chain to one line (`3 resources blocked by GrantDb: …`), with `--verbose` printing every entry.

### 2.3. `Draining` (Graceful Degradation)

**Phase:** Initiating Kernel Shutdown.
When the kernel receives a termination signal, it must safely halt operations without breaking active requests.

- **Action:** The kernel broadcasts the `Draining` signal to modules and resources.
- **Behavior:** The resource **MUST** stop accepting new dispatch requests from the kernel. However, it must remain active to allow any currently running, ephemeral `Execution Contexts` to complete their operations.
- **Purpose:** Prevents data corruption and ensures graceful shutdown for in-flight executions.

### 2.4. `Teardown` (Resource Destruction)

**Phase:** Final Kernel Shutdown.
Once a resource has safely drained its active execution queues, it undergoes physical destruction.

- **Action:** The resource releases its memory, closes connections, and emits `Teardown`.
- **Outcome:** The kernel drops the resource's references from the in-memory registry and permanently destroys its `Module Context`.

#### 2.4.1. Ordering the Cascade

Tearing a resource down is unwinding its effect frames; there is no `teardown()` to call. What orders one resource's own inverses is the frame (LIFO, innermost frame first — see the revertible-effects spec). What orders resources *against each other* is this cascade, and its one rule is that **a consumer unwinds before everything it holds**, so an inverse that hands a connection back, closes a subscription, or deregisters from a provider still finds that provider alive.

A context tears down in two steps.

**Its own resources first**, ordered by `teardownPriority` as a hard tier and, within a tier, reverse-topologically over the reference edges captured at `create()` time — before Phase-5 injection replaces refs with live instances, so the walk sees plain objects and cannot wander into a controller's object graph. A cross-module `!ref Alias.name` is projected onto the local `Telo.Import`, which is the resource whose teardown takes the library's own resources with it. Reverse insertion is the tiebreak.

`teardownPriority` remains a tier rather than becoming another edge, because it states an edge nothing captured: a log sink is reached through `ctx.log`, not through a ref slot, so no walk of the manifest can discover the resources that will log on the way down. Allowing a discovered edge to reorder across tiers would let it override a declaration made precisely because the edges are not all discoverable. A cycle emits in tiebreak order rather than raising — teardown MUST always run to completion.

**Then a sweep of any child context still standing.** A child context that belongs to a resource is torn down by that resource's own inverse: an import's `init()` returns `child.teardownResources()`, and so does a template's. It therefore unwinds at its owner's position in the step above, which is the position the edges put it at. Running a child cascade *ahead* of the own-resource loop — as the kernel previously did — tore every imported library down before any resource of the importing context, so a resource holding `!ref Alias.name` unwound against a provider that was already gone.

The sweep still runs, afterwards, because `teardownResources` is idempotent and two shapes reach it with no owner to claim them: a `lifecycle: shared` library, which is spawned under the root and deliberately gives no importer a claim on it, and an import whose `init()` never ran to register one. `teardownPriority` on a *context* orders that sweep, which is now library-against-library only.

**Part of a context can unwind on its own.** `unwindResources(names)` runs the same order restricted to a selection and leaves everything else running — what a reconciliation does once it knows which declarations moved. It is safe only because the selection is closed under what is bound early (§2.4.2): a resource left standing reaches one in it through a handle at most, which refuses a dispatch until its target stands again. The context keeps its state, and no child is swept, since a child belonging to an unwound import goes down with that import's own inverse exactly as at teardown.

Both directions of the ordering fall out of the single order rather than out of a rule about children. A library that borrows a parent instance through `resources:` unwinds before that instance, because its import initialized after it; an app resource holding a library export unwinds before the import that owns the library. Neither "children first" nor "own resources first" is correct on its own, which is why the position of the *owning resource* is the rule.

#### 2.4.2. Who Else Breaks When One Resource Is Rebuilt

Teardown reads the reference edges forward. Reconciliation reads them backwards — given resources whose declarations moved, who else has to be rebuilt — and only over the edges that are **early-bound**.

An edge is **late-bound** when its holder does nothing with the target but dispatch it and derived nothing from it that the edit changes. Such a holder was handed a handle, which resolves the live instance at each dispatch ([references](./resource-references.md)), so it stands while its target is replaced: an edited route handler leaves its router, and the server above it, as they are.

Every other edge is early-bound, and the holder goes with its target:

- **a slot that does more than dispatch** — `dependency`, `schema`, or no `use:` at all;
- **a reading made once**, as the holder is created or started — `!cel "resources.db.dsn"` in a field expanded at create time, a boot entry's `when:` — leaves no reference behind, so read edges are captured from the DECLARATION. One made per request finds what stands then, and binds only when what the target publishes changes type. Unwinding a resource also drops its published reading, so an expansion that would otherwise find a stale value defers instead, exactly as it would on a fresh boot;
- **a module call**, whose result or function the caller was built with;
- **something derived from the target that the edit changes** — the returned shape a route's CEL is typed against, an answer to `ctx.resolveContract` or `ctx.resolveDeclaredManifest`;
- **something kept that nothing derives again** — a declaration a prepared document reached, a native function's view of its data;
- **a member read through a handle outside dispatch**, by any holder of it;
- **a name resolved while the holder was created or initialized** ([by name](./resource-references.md#resolving-a-sibling-by-name-instead)).

A declaration a controller registers itself comes and goes with the resource it runs for.

## 3. Dependency Graph & Topological Ordering

To prevent "Deep Dependency Escapes" and maintain strict Zero-Trust isolation, Telo runtimes mandate a **Pre-Execution Bundling** or **Ahead-of-Time (AOT) Resolution** step. This requires the kernel to strictly enforce the order of lifecycle events across the dependency tree:

- **Bottom-Up Initialization:** A parent module cannot emit `Validated` or `Initialized` until all of its imported dependencies (proxies) have successfully reached the `Initialized` state. The Root Module is always bootstrapped and initialized last.
- **Top-Down Teardown (Reverse Order):** During kernel shutdown, the topological order must be reversed. An imported dependency **MUST NOT** receive a `Draining` or `Teardown` signal as long as a parent module still holds a reference to it and is actively processing `Execution Contexts`. See §2.4.1 for how the cascade achieves this — the reversal is over the reference edges, not over registration order, and an imported library's position is the position of the import that owns it.
- **Capabilities Lifecycle:** Because sandboxed code relies entirely on kernel-injected capability shims instead of host APIs, all security capabilities (`Telo.Capability.*`) must be the absolute last resources to undergo `Teardown`. This ensures no draining module loses network or filesystem proxy access prematurely.

---
status: draft
priority: high
depends-on: []
packages: [analyzer, kernel, sdk, ide-support, authoring-agent, hub]
refinement: not-started
---

# Keyed routers

## Problem

A resource configured from request-time data cannot be shared, and cannot reach deep consumers.

- **A Kubernetes client per cluster.** A cluster's client built from a kubeconfig stored in a database can only be built per call, in a `with:` scope, and is rebuilt with its connections on every call. Every resource using it must be redeclared in that scope, and the cluster id must be threaded through every contract down to it.
- **A database per tenant.** Each tenant's connection has the same problem, and two more: each tenant's database needs its schema before its first query, and a boot target cannot reach a database that is chosen per call. A generic library that takes a connection as a `resources:` input cannot be used per tenant at all.

A Kubernetes connector serving many clusters is the first consumer; nothing here is specific to it.

## Constraints

None.

## Surface

**Added**
- `Telo.KeyedRouter` — a built-in kind that builds one member per key and stands in for it wherever the member's kind is accepted.
- `Telo.KeyedRouter.keyType` — the key's schema; its values must encode as text. `x-telo-sensitive` in it makes the key a secret.
- `Telo.KeyedRouter.steps` — a step body run only when a key has no member.
- `Telo.KeyedRouter.member` — the declaration built once per key.
- `Telo.KeyedRouter.targets` — runnables run once per member build, before the member serves.
- `Telo.KeyedRouter.buildTimeout` — the bound on one build (default `30s`).
- `Telo.KeyedRouter.idleTimeout` — teardown of a member with no holds (default `300s`).
- `Telo.KeyedRouter.maxLifetime` — the retirement age of a member (default `3600s`).
- `Telo.KeyedRouter.maxMembers` — the bound on a process's members (default `64`).
- `key` — a CEL binding in a router's `steps` and `member`, typed from `keyType`.
- `Telo.KeyedInvoke` — a built-in invocable that enters a router with a key and dispatches its target under that key.
- `Telo.KeyedInvoke.router`, `Telo.KeyedInvoke.invoke` — the router, and the executable dispatched.
- `Telo.KeyedInvoke` input `{ key, inputs }` — the key, and the target's own inputs.
- `x-telo-routes-to` — a schema-root annotation: an instance of the kind stands in for the declaration at the given pointer.
- `dispatchOnly` — an `x-telo-ref` property: the holder never uses the slot's target in `create()` / `init()`.
- `KEYED_ROUTER_KEY_TYPE_INVALID` / `ERR_KEYED_ROUTER_KEY_TYPE_INVALID` — a `keyType` whose values do not encode as text.
- `KEYED_ROUTER_MEMBER_CAPABILITY_UNSUPPORTED` / `ERR_KEYED_ROUTER_MEMBER_CAPABILITY_UNSUPPORTED` — a `member` that is not a provider or an invocable.
- `X_TELO_ROUTES_TO_INVALID` / `ERR_X_TELO_ROUTES_TO_INVALID` — an `x-telo-routes-to` that does not point at one declaration slot of the kind.
- `X_TELO_REF_INVALID_DISPATCH_ONLY` / `ERR_X_TELO_REF_INVALID_DISPATCH_ONLY` — `dispatchOnly` beside a `use` other than `dependency`.
- `ERR_KEYED_ROUTER_EXHAUSTED` — a new key arrived with `maxMembers` reached and no idle member.
- `ERR_KEYED_ROUTER_BUILD_TIMEOUT` — a build ran past `buildTimeout`.
- `telo.keyed_router.members` — a gauge of members by `telo.keyed_router` and `state` (`building` | `serving` | `retired`), per replica.
- `telo.keyed_router.build.duration` — a histogram of builds by `outcome` (`ok` | `failed` | `timeout`).
- `Ref.Resolve` answer member `routed` — the resolved reference is a routed handle (additive within `telo-11`).
- `Controller.Route` — a kernel-to-controller message answering the member that serves a router entry.
- `docs/guides/keyed-routers.md` — the guide.

**Changed**
- `ZONE_REQUIREMENT_UNSATISFIED` / `ERR_ZONE_REQUIRED` — also cover a reach of a router that no entry of it covers, and a zone keyed through a router that is used across an entry of that router.
- `REFERENCE_KIND_MISMATCH` / `RESOURCE_INPUT_KIND_MISMATCH` — judge a router by its member's kind.
- `ERR_RESOURCE_INITIALIZATION_FAILED` — also what a keyed invoke's caller receives when a member's build fails.

**Removed**
- None.

## Vocabulary

`+5 −0`

**`Telo.KeyedRouter`**
- **Need:** both Problem manifests: one `Http.Client` per cluster used by an unchanged `Http.Request`, and one `SQLite.Connection` per tenant used by an unchanged `Notes` library, each built from data read when its key is first seen and kept across calls.
- **Cheaper options:**
  - *Existing vocabulary:* a `with:` scope tears its members down when its run ends.
  - *A module:* building members on demand, routing a handle per call and closing zones per entry are kernel duties no module can declare.
  - *Widening `with:`:* that breaks its teardown promise, and still gives every dependent a per-call copy.
  - *A keyed library import:* it makes a one-client router a library file, and the member is not usable where its kind is expected.
- **Future uses:** an OAuth client per issuer, keyed by issuer and built from a provider row; one `Smtp.Transport` per sending domain, with credentials from a vault.
- **Editor:** VS Code and studio render the form from the built-in schema. `member` uses the inline-declaration editor every reference slot already has, `keyType` the `Telo.JsonSchema` control `inputType` uses, and the bounds the duration and integer controls. No new work.

**`Telo.KeyedInvoke`**
- **Need:** the key must enter somewhere explicit. Both examples' routes enter their router with the request's id.
- **Cheaper options:**
  - *A `key:` beside every `invoke:`:* rejected, because its presence would change what the sibling accepts, and every module with a call slot would have to adopt it.
  - *Reading the key from request data automatically:* that would be ambient, with no declared entry.
- **Future uses:** a durable step per tenant; a cron sweep whose `forEach` body enters a router per tenant id.
- **Editor:** a form with the `router` reference picker and the `invoke` picker, with the forwarded contract shown on hover. All of it comes from the generic reference reader and the contract reader.

**`key`** (CEL root)
- **Need:** the loader's query and the member's `file` / `baseUrl` are computed from it.
- **Cheaper options:** `inputs` would leak the first caller's values into a member every later caller of the key shares.
- **Future uses:** every router reads it; none beyond this plan.
- **Editor:** completion and hover through the existing CEL context reader, typed from `keyType`.

**`x-telo-routes-to`** (schema-root annotation)
- **Need:** `client: !ref clusters` must pass the generic kind check at an `Http.Client` slot without the analyzer naming the router kind.
- **Cheaper options:**
  - *Hardcoding the router in the kind check:* this breaks topology-driven analysis.
  - *`extends` of the member's kind:* a router has no single member kind; each instance's member kind is chosen in the manifest.
- **Future uses:** a failover connection that stands in for its primary, an `Acme.Failover { primary, secondary }` declaring `x-telo-routes-to: /primary`; a read-replica router; a shard router.
- **Editor:** the reference picker offers a router wherever its member's kind fits, and hover names the member's kind. Both come from the one kind check this annotation feeds; no new work.

**`dispatchOnly`** (`x-telo-ref` property)
- **Need:** a Provider holding a router, such as a SQL-backed store given `connection: !ref tenantDb`, must be judged statically. A Provider may touch its dependencies in `init()`, where no key exists.
- **Cheaper options:**
  - *Refusing every Provider holder:* this excludes the whole SQL store family, though those stores do nothing at `init()`.
  - *Not checking:* this passes `telo check` and fails at boot.
- **Future uses:** any Provider whose dependency is used only per call: stores, caches, queues over a connection.
- **Editor:** completion and hover of `x-telo-ref` keys inside a `Telo.Definition` schema come from the built-in `x-telo-ref` schema; no new work.

## Impact

- **Performance:** a call through a routed handle costs one scan of the invocation context's zone stack for the router's innermost entry, plus one map lookup. A keyed invoke costs one lookup and one hold. Builds are single-flight. No hot path outside routers changes.
- **Complexity:**
  - *Kernel:* the router controller (single-flight builds, bounds, least-recently-used eviction); routing a handle per message; zone-key crossing and closing.
  - *Analyzer:* stand-in acceptance in the one kind check; a router's zone requirement at every reach; the creation rule.
  - *Protocol:* `routed` and `Controller.Route`.
  - Dependents stay single shared instances, so there is no per-member copy of any declaration and no transitive computation of which ones are bound.

## Solution

### A keyed router stands in for one member per key, and a keyed invoke names the key

*Before:* a resource whose configuration is known only during a call is built per call, inside a `with:` scope, together with its connections and TLS sessions. Every resource that uses it is redeclared in that scope, and the cluster id passes down through every contract between the request's edge and the place it is used:

```yaml
kind: Telo.Application
metadata: { name: K8sDashboard }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.14.4
  Sql: oci://ghcr.io/telorun/sql@0.31.4
  Yaml: oci://ghcr.io/telorun/yaml@0.11.1
  Http: oci://ghcr.io/telorun/http-client@0.25.0
  Server: oci://ghcr.io/telorun/http-server@0.44.2
variables:
  database: { env: DATABASE_FILE, type: string, x-telo-type: { name: Telo.HostPath, entry: file }, default: ./clusters.db }
ports: { http: { env: PORT, protocol: http, default: 8080 } }
targets:
  - !ref server
---
kind: Server.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - { path: /, mount: !ref dashboardApi }
---
kind: Server.Api
metadata: { name: dashboardApi }
routes:
  - request:
      path: /clusters/{cluster}/pods
      method: GET
      schema:
        params: { type: object, required: [cluster], properties: { cluster: { type: string } } }
    handler:
      kind: Telo.Sequence
      inputType:
        kind: Telo.JsonSchema
        schema: { type: object, required: [cluster], properties: { cluster: { type: string } } }
      steps:
        - name: row
          invoke:
            kind: Sql.Query
            connection: { kind: SQLite.Connection, file: !cel "variables.database" }
          inputs: { sql: !sql "SELECT kubeconfig FROM clusters WHERE id = ${{ inputs.cluster }}" }
        - name: parse
          invoke: { kind: Yaml.Parse }
          inputs: { text: !cel "steps.row.result.rows[0].kubeconfig" }
        - name: list
          invoke:
            kind: Telo.Sequence
            inputType:
              kind: Telo.JsonSchema
              schema:
                type: object
                required: [server, token]
                properties: { server: { type: string }, token: { type: string, x-telo-sensitive: true } }
            with:
              - kind: Http.Client
                metadata: { name: client }
                baseUrl: !cel "inputs.server"
                headers: { Authorization: !interpolate "Bearer ${{ inputs.token }}" }
            steps:
              - name: pods
                invoke: { kind: Http.Request, client: !ref client }
                inputs: { method: GET, url: /api/v1/pods }
            outputs: { body: !cel "steps.pods.result.body" }
          inputs:
            server: !cel "steps.parse.result.docs[0].clusters[0].cluster.server"
            token: !cel "steps.parse.result.docs[0].users[0].user.token"
      outputs: { pods: !cel "steps.list.result.body" }
    inputs: { cluster: !cel "request.params.cluster" }
    returns:
      - status: 200
        content:
          application/json:
            schema: { type: object, required: [pods], properties: { pods: { type: object } } }
            body: { pods: !cel "result.pods" }
```

Every request reads the database, parses the kubeconfig and builds a new client with a new TLS session.

*After:* two new built-in kinds, in the routing-resource pattern (a single object stands in for several targets and picks one per operation by a key bound to the current unit of work):
- **`Telo.KeyedRouter`** says how one member is built from a key, keeps the members it built, and stands in for its member wherever the member's kind is accepted. `!ref <router>` always names the router. Dependents (`Http.Request`, `Sql.Query`, `SQLite.Schema`, an imported library) stay single shared instances, and each call they make through the router reaches the member of the key in force.
- **`Telo.KeyedInvoke`** enters a router with a key and dispatches an executable under it.

No consumer kind declares anything new, except that a Provider kind may mark a dependency slot `dispatchOnly`.

**`Telo.KeyedRouter`** — a `Telo.Provider` the kernel serves.
- **Fields:**
  - `keyType` (optional): the key's schema, written like `inputType`. Its values must encode as text: a string schema, or a value type whose plain encoding is a string. Anything else is `KEYED_ROUTER_KEY_TYPE_INVALID` (a resource rule on the built-in entry; `ERR_KEYED_ROUTER_KEY_TYPE_INVALID` at creation). A key is an identity written into the member map, logs, traces and a redaction set, so it has one representation, text, compared and redacted the same way on every kernel; an integer id is converted with `string()` at the call. When absent, a key is any non-empty string. A key is sensitive exactly when `keyType` marks it `x-telo-sensitive`.
  - `steps` (optional): the shared step grammar, run only when a key has no member. It reads `key`. A resource declared inline in one of these steps is a module-scope declaration like any inline one: created once at load and shared by every build.
  - `member`: one full resource declaration, written as in a `with:` block. Its kind resolves through the declaring module's imports, and it is validated as a top-level resource. Its creation-time fields read `key` and `steps.<name>.result`. Anything declared inline inside it is built with it, once per key. A `!ref` inside it names an ordinary module resource, shared by every member. A member that reads no `key` is legal: it keeps identical members apart per key. The member must be a `Telo.Provider` or a `Telo.Invocable`; anything else is `KEYED_ROUTER_MEMBER_CAPABILITY_UNSUPPORTED`, and `ERR_KEYED_ROUTER_MEMBER_CAPABILITY_UNSUPPORTED` at creation.
  - `targets` (optional): `!ref` entries naming `Telo.Runnable` declarations, typically a schema migration of each member's database.
    - **When they run:** in order, once the member is created and before it serves any call, inside an entry of this router whose key is the member being built. So a target holding `!ref <router>` reaches the new member.
    - **How often:** once per member build, so again after a teardown and rebuild, and on each replica independently. A target must therefore be idempotent and safe to run concurrently, as a declared schema is, or be wrapped in `Lease.Critical` keyed by the key.
    - **Failure:** a failing target fails the build, with the codes a creation failure has.
  - `buildTimeout` (default `30s`, covering `steps`, creation and `targets`), `idleTimeout` (default `300s`), `maxLifetime` (default `3600s`) and `maxMembers` (default `64`).
- **Building a member:**
  - **Order:** a key with no member runs `steps`, then creates `member`, then runs `targets`, under the build's root invocation context.
  - **Single flight:** concurrent calls for one key wait for the same build, so it runs once. No caller's cancellation, transaction or zone reaches the build, and it runs until it completes or `buildTimeout` elapses; a waiter that cancels abandons only its own wait.
  - **Timeout:** every waiter fails with `ERR_KEYED_ROUTER_BUILD_TIMEOUT`, the build's own dispatches are cancelled and the key is cleared, so the next call builds again. An abandoned build counts toward `maxMembers` until it settles, and a creation that succeeds after expiry is torn down at once, never served.
  - **Failure:** a member creation failure reaches the caller as `ERR_RESOURCE_INITIALIZATION_FAILED`, carrying the root failure as `cause`. A failure thrown by `steps` or `targets` reaches every waiting caller unchanged, so the build's codes join the keyed invoke's throws union. A failed build caches nothing, and the next call for that key builds again.
  - **Cycles:** `steps` that reach their own router are `DEPENDENCY_CYCLE`.
- **A build's payloads are withheld:** every dispatch a build issues — its `steps`, its `targets` and whatever they dispatch at any depth — writes its trace payloads (inputs, outputs, error `data`) as `[redacted]`; spans, timings, codes and messages stay. An error leaving a build carries that withholding into every observability writer, while CEL in a `catches:` entry still reads its `data`. A build derives a credential (row → document → token) through readers that cannot mark their own output, so only the build's boundary can close the leak.
- **A member owns a redaction set**, as a scope run holds its sensitive inputs, opened when its build starts. It holds the key when `keyType` marks it sensitive, joined by every text value at a path a step's result type marks `x-telo-sensitive` as that step returns (read from the step target's resolved `outputType`, string leaves beneath included). It redacts the member's own records — the `Authorization` header in the member's `Created` event — so a credential is still marked where a step picks it out, as the first example does with `token`.
  - **On failure:** a failed or timed-out build drops the set, and the error leaving it carries the set through its whole `cause` chain. A key interpolated into a `throw`, or built into a controller's path, is `[redacted]` in every log and trace of the failure, while CEL in a `catches:` entry reads the message intact.
  - **Fixed messages:** `ERR_KEYED_ROUTER_EXHAUSTED` and `ERR_KEYED_ROUTER_BUILD_TIMEOUT` name the router, never the key.
- **Lifetime of a member:**
  - A member with no holds is torn down through its normal inverse chain after `idleTimeout`.
  - After `maxLifetime` a member is retired: later calls for its key build a new member, and the retired one is torn down when its last hold is released. This is the only invalidation, so a rotated credential is picked up within `maxLifetime` on every replica.
  - `maxMembers` bounds the live members of one process: building, held, idle, and retired but still held all count. A call for a new key fails at once with `ERR_KEYED_ROUTER_EXHAUSTED` when no member is idle to evict, so a step's `retry:` does the waiting; when some member is idle, the least recently used idle member is evicted to make room. Members are process-local: each replica keeps its own.
  - Idle and lifetime timers take no kernel hold. Shutdown tears every member down after the calls holding them have ended.
- **Occupancy** is metrics, never status, because the router's reading is its member's: `telo.keyed_router.members` (attributes `telo.keyed_router`, the router's path, and `state`) and `telo.keyed_router.build.duration` (attribute `outcome`).

**The stand-in: `x-telo-routes-to`.** The router's built-in entry declares `x-telo-routes-to: /member` at its schema root. The annotation says three things, read by one generic reader that never names a kind:
- **Acceptance.** An instance stands in for the declaration at the pointer: it is accepted at every slot that accepts that declaration's kind. `REFERENCE_KIND_MISMATCH` and `RESOURCE_INPUT_KIND_MISMATCH` name the member's kind.
- **Reading.** Its CEL reading is the routed member's reading, typed as the member kind's, and readable only where an entry covers the read (below).
- **Zones.** Every reach of it — a dependency slot, a call slot, a library input, a read — is a use of it. Every zone requirement the kind declares at its root applies at each reach, not only when it is dispatched.

An annotation that does not point at a single declaration slot of the kind is `X_TELO_ROUTES_TO_INVALID`, and `ERR_X_TELO_ROUTES_TO_INVALID` at registration. A module kind may declare the annotation too; its controller answers `Controller.Route`.

**`Telo.KeyedInvoke`**
- **Fields:** `router` (a `!ref` to a `Telo.KeyedRouter`) and `invoke` (a `Telo.Executable`: an imported invocable, a `Lease.Critical`, a `Telo.Sequence` with its own `with:`, an inline `Http.Request` over the router, or the router itself when its member is an invocable). It is a `Telo.Invocable`, written inline as a route handler or step target, or named at top level.
- **Contract:** input `{ key, inputs }`. `key` is typed from `/router/keyType`. `inputs` is typed from the target's `inputType` (the forwarding rule) and defaults to `{}`. The output is typed from the target's `outputType`. The target's own contract stays unchanged and never declares the key.
- **Throws:** the target's codes, `ERR_KEYED_ROUTER_EXHAUSTED`, `ERR_KEYED_ROUTER_BUILD_TIMEOUT`, `ERR_RESOURCE_INITIALIZATION_FAILED` and the build's codes. Which of them a caller retries is decided by its own `retry:`'s `nonRetryable`.
- **The entry is a zone.** The `invoke` slot provides a zone correlated on `/router`. The zone entry holds only the keyed invoke's and the router's identities, never the key; the router keeps its own map from entry to member. A router routes by the innermost entry, on the current dispatch, of a zone that keys it. `Telo.KeyedInvoke`'s is the one such zone this plan ships.
- **Holding:** invoking takes a hold on the member of its `key` input (building it when needed) and dispatches `invoke` with its `inputs`. Its exit is a hold-owning exit: streams leaving it are held, and the member's hold is released by the held-stream rule when the dispatch closes.
- **Tracing:** the key is traced verbatim unless `keyType` marks it sensitive, in which case it is traced as `[redacted]`.

**The routed handle.** A reference to a router resolves to an instance handle minted for the router, with the router's identity, and the `Ref.Resolve` answer carries `routed: true`. The kernel routes every message addressed to a routed handle by the invocation context the message carries:
1. It finds the innermost entry of a zone that keys the router.
2. It asks the router's controller for the member serving that entry (`Controller.Route`, answered by the kernel itself for `Telo.KeyedRouter`).
3. It delivers the message to that member.

With no entry on the context, the answer is `ERR_ZONE_REQUIRED`, naming the router. Routing never builds a member, because the entry already holds one. Where both ends share a realm, the runtime may hand over an in-realm forwarding object that exposes what the member kind's instances expose there. Each access is resolved against the invocation context in force at that access, and a shape guard the controller passed to resolution is applied to each member as it is built.

A controller holding a reference may hold the handle for its whole lifetime, call through it inside a dispatch it serves, passing that dispatch's context, and be dispatched concurrently for different members. With a `routed` handle it must not:
- read or call through it in `create()` / `init()`;
- keep anything read or obtained through it across dispatches (configuration, readings, prepared statements, sessions, executors). A derived object lives at most as long as the dispatch that obtained it, and a stream it returns is held by that dispatch;
- key its own state by the member's identity, which it never sees;
- use it from detached work (timers, background sweeps), where it raises `ERR_ZONE_REQUIRED`.

**Zones keyed through a router.** Two generic rules, naming no store:
1. **A zone key that crosses a router resolves to the routed member.** This applies wherever a zone's `key` or an `x-telo-zone-enlists` pointer passes through a router, both at the dispatch that opens the zone and at the dispatch that requires it.
2. **Entering a router closes, for its target, every open zone whose key crossed that router.**

So a `Sql.Transaction` over `!ref tenantDb` opened under an entry for `a` binds `a`'s connection, and statements under a nested entry for `b` never see it. Inside that nested entry, a kind that requires the zone is refused with `ZONE_REQUIREMENT_UNSATISFIED` / `ERR_ZONE_REQUIRED`, and a kind that only joins an open zone runs on `b`'s member, outside `a`'s transaction. The analyzer correlates a provider and a requirer keyed through a router only when no entry of that router lies on the path between them.

**Use at creation, and every other keyless reach.** Creation has no dispatch, so it has no key. Every reach of a router that no entry covers is `ZONE_REQUIREMENT_UNSATISFIED`, and `ERR_ZONE_REQUIRED` at run time, naming the router and the chain of references that reached it. That covers:
- **a dispatch outside an entry:** a boot target, a `Telo.Target`, a Service's `run()`, an inbound handler with no keyed invoke around it, detached and trigger dispatches (which start with no zones), and a callable's data slot;
- **a compile-eval read of `resources.<router>`:** direct, or through a library input or a `self.<ref>` crossing, a Provider's root and a `base:` child's own fields included;
- **the creation of a Provider that holds a router at a dependency slot,** because the lifecycle rule lets a Provider acquire in `init()`. A slot whose `x-telo-ref` declares `dispatchOnly: true` is exempt: the holder promises never to use the target in `create()` / `init()`. `dispatchOnly` beside a `use` other than `dependency` is `X_TELO_REF_INVALID_DISPATCH_ONLY`, and `ERR_X_TELO_REF_INVALID_DISPATCH_ONLY` at registration. Other roles need no mark, because they perform no I/O in `init()`; a controller that does anyway breaks the protocol and fails with `ERR_ZONE_REQUIRED`.

**Nesting and several routers.**
- **Nesting:** the innermost entry of a router wins for its target, and the outer member applies again on return. Entering closes the zones keyed through that router, as above.
- **Several routers:** a dependent reaching two routers is still one shared instance; each handle routes by its own router's innermost entry. A call through it needs an entry of each router, and a missing one is `ZONE_REQUIRED` naming that router.
- **Routers inside routers:** a router's `steps` or `member` reaching another router needs a keyed invoke of it, or a `dispatchOnly` slot.
- **Scopes:** a dependent declared in a `with:` scope may hold a router like any other dependency.

**Durable execution:** a keyed invoke's key is an ordinary input of the step that calls it, so a replay enters the same key. A durable step whose target reaches a router is covered on replay by the same entry that covered its first run.

**Rust kernel:** refuses `Telo.KeyedRouter`, `Telo.KeyedInvoke` and any kind declaring `x-telo-routes-to` with `ERR_UNSUPPORTED_MANIFEST_FEATURE`, so it never mints a routed handle. `analyzer/rust` reads both annotations and `dispatchOnly`. `sdk/rust` exposes `routed` on a resolved reference, because a Rust controller hosted by the Node kernel can receive one.

*Example — one client per cluster:* the dashboard above. Both routes use the same router, so it is named. Every request for the same cluster id goes through the same `Http.Client` member. The database is read and the kubeconfig parsed only when that id has no member, and the token the parse yields is marked sensitive by the step that picks it out. The `Http.Request` in each handler is one shared instance whose `client` routes by the key its keyed invoke entered.

```yaml
kind: Telo.Application
metadata: { name: K8sDashboard }
requires: { telo: ">=unreleased" }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.14.4
  Yaml: oci://ghcr.io/telorun/yaml@0.11.1
  Http: oci://ghcr.io/telorun/http-client@0.25.0
  Server: oci://ghcr.io/telorun/http-server@0.44.2
variables:
  database: { env: DATABASE_FILE, type: string, x-telo-type: { name: Telo.HostPath, entry: file }, default: ./clusters.db }
ports: { http: { env: PORT, protocol: http, default: 8080 } }
targets:
  - !ref server
---
kind: Telo.KeyedRouter
metadata: { name: clusters }
buildTimeout: 10s
maxLifetime: 900s
maxMembers: 64
steps:
  - name: row
    invoke:
      kind: SQLite.Query
      connection: { kind: SQLite.Connection, file: !cel "variables.database" }
    inputs: { sql: !sql "SELECT kubeconfig FROM clusters WHERE id = ${{ key }}" }
  - name: missing
    if: !cel "size(steps.row.result.rows) == 0"
    then:
      - name: notFound
        throw:
          code: CLUSTER_NOT_FOUND
          message: !interpolate "No cluster with id ${{ key }}"
          data: { clusterId: !cel "key" }
  - name: config
    invoke:
      kind: Telo.Sequence
      inputType:
        kind: Telo.JsonSchema
        schema: { type: object, required: [text], properties: { text: { type: string } } }
      outputType:
        kind: Telo.JsonSchema
        schema:
          type: object
          required: [server, token]
          properties: { server: { type: string }, token: { type: string, x-telo-sensitive: true } }
      steps:
        - name: parse
          invoke: { kind: Yaml.Parse }
          inputs: { text: !cel "inputs.text" }
      outputs:
        server: !cel "steps.parse.result.docs[0].clusters[0].cluster.server"
        token: !cel "steps.parse.result.docs[0].users[0].user.token"
    inputs: { text: !cel "steps.row.result.rows[0].kubeconfig" }
member:
  kind: Http.Client
  baseUrl: !cel "steps.config.result.server"
  headers: { Authorization: !interpolate "Bearer ${{ steps.config.result.token }}" }
---
kind: Server.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - { path: /, mount: !ref dashboardApi }
---
kind: Server.Api
metadata: { name: dashboardApi }
routes:
  - request:
      path: /clusters/{cluster}/pods
      method: GET
      schema:
        params: { type: object, required: [cluster], properties: { cluster: { type: string } } }
    handler:
      kind: Telo.KeyedInvoke
      router: !ref clusters
      invoke: { kind: Http.Request, client: !ref clusters }
    inputs:
      key: !cel "request.params.cluster"
      inputs: { method: GET, url: /api/v1/pods }
    returns:
      - status: 200
        content:
          application/json:
            schema: { type: object, required: [pods], properties: { pods: { type: object } } }
            body: { pods: !cel "result.body" }
    catches:
      - status: 404
        when: !cel "error.code == 'CLUSTER_NOT_FOUND'"
        content:
          application/json:
            schema: { type: object, required: [error], properties: { error: { type: string } } }
            body: { error: !cel "error.message" }
      - status: 503
        when: !cel "error.code == 'ERR_KEYED_ROUTER_EXHAUSTED' || error.code == 'ERR_KEYED_ROUTER_BUILD_TIMEOUT'"
        content:
          application/json:
            schema: { type: object, required: [error], properties: { error: { type: string } } }
            body: { error: cluster capacity reached }
      - status: 500
        content:
          application/json:
            schema: { type: object, required: [error], properties: { error: { type: string } } }
            body: { error: !cel "error.code" }
  - request:
      path: /clusters/{cluster}/nodes
      method: GET
      schema:
        params: { type: object, required: [cluster], properties: { cluster: { type: string } } }
    handler:
      kind: Telo.KeyedInvoke
      router: !ref clusters
      invoke: { kind: Http.Request, client: !ref clusters }
    inputs:
      key: !cel "request.params.cluster"
      inputs: { method: GET, url: /api/v1/nodes }
    returns:
      - status: 200
        content:
          application/json:
            schema: { type: object, required: [nodes], properties: { nodes: { type: object } } }
            body: { nodes: !cel "result.body" }
    catches:
      - status: 404
        when: !cel "error.code == 'CLUSTER_NOT_FOUND'"
        content:
          application/json:
            schema: { type: object, required: [error], properties: { error: { type: string } } }
            body: { error: !cel "error.message" }
      - status: 503
        when: !cel "error.code == 'ERR_KEYED_ROUTER_EXHAUSTED' || error.code == 'ERR_KEYED_ROUTER_BUILD_TIMEOUT'"
        content:
          application/json:
            schema: { type: object, required: [error], properties: { error: { type: string } } }
            body: { error: cluster capacity reached }
      - status: 500
        content:
          application/json:
            schema: { type: object, required: [error], properties: { error: { type: string } } }
            body: { error: !cel "error.code" }
```

`maxLifetime: 900s` picks up a rotated kubeconfig within fifteen minutes; `telo.keyed_router.members` reports each replica's occupancy, for sizing `maxMembers`.

*Example — a database per tenant, used by a library:* each tenant's notes live in their own SQLite file.
- `keyType` limits a tenant id to a safe file name.
- The router's `targets` bring each member's database to its schema before its first query.
- The `Notes` library is imported once, given the router as its connection, and knows nothing about tenants.

`notes/telo.yaml`:

```yaml
kind: Telo.Library
metadata: { name: Notes, description: Lists the notes stored in one notes database. }
imports:
  Sql: oci://ghcr.io/telorun/sql@0.31.4
resources:
  connection: { kind: Sql.Connection, description: The database holding the notes table. }
exports:
  resources: [listNotes]
---
kind: Telo.Sequence
metadata: { name: listNotes }
outputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [notes]
    properties:
      notes:
        type: array
        items: { type: object, required: [id, body], properties: { id: { type: integer }, body: { type: string } } }
steps:
  - name: rows
    invoke: { kind: Sql.Query, connection: !ref connection }
    inputs: { sql: "SELECT id, body FROM notes ORDER BY id" }
outputs: { notes: !cel "steps.rows.result.rows" }
```

`telo.yaml`:

```yaml
kind: Telo.Application
metadata: { name: TenantNotes }
requires: { telo: ">=unreleased" }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.14.4
  Server: oci://ghcr.io/telorun/http-server@0.44.2
  Notes:
    source: ./notes
    resources: { connection: !ref tenantDb }
variables:
  dataDir: { env: DATA_DIR, type: string, x-telo-type: { name: Telo.HostPath, entry: directory }, default: ./tenants }
ports: { http: { env: PORT, protocol: http, default: 8080 } }
targets:
  - !ref server
---
kind: Telo.KeyedRouter
metadata: { name: tenantDb }
keyType:
  kind: Telo.JsonSchema
  schema: { type: string, pattern: "^[a-z0-9-]{1,40}$" }
idleTimeout: 600s
member:
  kind: SQLite.Connection
  file: !cel "variables.dataDir.joinPath(key + '.db')"
targets: [!ref schema]
---
kind: SQLite.Schema
metadata: { name: schema }
connection: !ref tenantDb
tables:
  - kind: SQLite.Table
    table: notes
    columns: { id: { type: integer, primaryKey: true }, body: { type: text } }
---
kind: Server.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - { path: /, mount: !ref notesApi }
---
kind: Server.Api
metadata: { name: notesApi }
routes:
  - request:
      path: /tenants/{tenant}/notes
      method: GET
      schema:
        params: { type: object, required: [tenant], properties: { tenant: { type: string } } }
    handler:
      kind: Telo.KeyedInvoke
      router: !ref tenantDb
      invoke: !ref Notes.listNotes
    inputs: { key: !cel "request.params.tenant" }
    returns:
      - status: 200
        content:
          application/json:
            schema:
              type: object
              required: [notes]
              properties:
                notes:
                  type: array
                  items: { type: object, required: [id, body], properties: { id: { type: integer }, body: { type: string } } }
            body: { notes: !cel "result.notes" }
    catches:
      - status: 400
        when: !cel "error.code == 'ERR_INPUT_INVALID'"
        content:
          application/json:
            schema: { type: object, required: [error], properties: { error: { type: string } } }
            body: { error: invalid tenant id }
      - status: 503
        when: !cel "error.code == 'ERR_KEYED_ROUTER_EXHAUSTED' || error.code == 'ERR_KEYED_ROUTER_BUILD_TIMEOUT'"
        content:
          application/json:
            schema: { type: object, required: [error], properties: { error: { type: string } } }
            body: { error: tenant capacity reached }
      - status: 500
        content:
          application/json:
            schema: { type: object, required: [error], properties: { error: { type: string } } }
            body: { error: !cel "error.code" }
```

- **The schema:** `schema` is one shared `SQLite.Schema`. It runs once per member build, inside the build's entry, so it migrates the tenant being built, and is a no-op when the database already has its table.
- **The library:** `Notes.listNotes` and its `Sql.Query` are single instances whose connection routes by the key the handler entered, so any number of operations share one connection per tenant.
- **Invalid ids:** a tenant id `../etc` fails the keyed invoke's input check with `ERR_INPUT_INVALID` before any file is opened.

*Example — refused:* a boot target reaching a router outside any entry, a router of a `Telo.Sequence`, and an integer key.

```yaml
kind: Telo.Application
metadata: { name: Refused }
requires: { telo: ">=unreleased" }
imports:
  Http: oci://ghcr.io/telorun/http-client@0.25.0
targets:
  - invoke: !ref probe
---
kind: Telo.KeyedRouter
metadata: { name: clusters }
member:
  kind: Http.Client
  baseUrl: !interpolate "https://${{ key }}.clusters.internal"
---
kind: Http.Request
metadata: { name: probe }
client: !ref clusters
---
kind: Telo.KeyedRouter
metadata: { name: sequences }
member:
  kind: Telo.Sequence
  steps: []
---
kind: Telo.KeyedRouter
metadata: { name: numbered }
keyType:
  kind: Telo.JsonSchema
  schema: { type: integer }
member:
  kind: Http.Client
  baseUrl: !interpolate "https://node-${{ key }}.clusters.internal"
```

```
$ telo check ./refused.yaml
refused.yaml:7:5    error  Telo.Application/Refused: target 'probe' reaches Telo.KeyedRouter/clusters outside
                           any Telo.KeyedInvoke of it (probe.client → clusters)  ZONE_REQUIREMENT_UNSATISFIED
refused.yaml:21:3   error  Telo.KeyedRouter/sequences: member kind Telo.Sequence is a Telo.Runnable; a router
                           builds a Telo.Provider or a Telo.Invocable  KEYED_ROUTER_MEMBER_CAPABILITY_UNSUPPORTED
refused.yaml:27:1   error  Telo.KeyedRouter/numbered: keyType values must encode as text; convert an integer
                           id with string() at the call  KEYED_ROUTER_KEY_TYPE_INVALID

3 errors

$ telo run ./refused.yaml
error  ERR_MANIFEST_VALIDATION_FAILED: refused.yaml has 3 errors (ZONE_REQUIREMENT_UNSATISFIED,
       KEYED_ROUTER_MEMBER_CAPABILITY_UNSUPPORTED, KEYED_ROUTER_KEY_TYPE_INVALID); run telo check for details
```

*Verify:*
- **Building:** a fixture provider that counts its constructions, as a member.
  - Three calls for one key build one member, and two keys build two.
  - Concurrent first calls for one key run the router's `steps` once.
  - A failed build is retried by the next call.
- **Creation failure:** an `Http.Client` member that fails creation for key `bad` fails that call with `ERR_RESOURCE_INITIALIZATION_FAILED`, which a `catches:` entry naming it catches. The next call for `bad` builds again, and key `good` is unaffected.
- **Stand-in:**
  - `client: !ref clusters` is accepted at an `Http.Client` slot. At a slot of another kind it is `REFERENCE_KIND_MISMATCH` naming `Http.Client`, in both halves.
  - `Notes` given a router whose member is an `Http.Client` is `RESOURCE_INPUT_KIND_MISMATCH` naming `Http.Client`.
  - An invented `Acme.Failover` declaring `x-telo-routes-to` is accepted at `Sql.Connection` slots with no analyzer change.
  - No analyzer or kernel reader names `Telo.KeyedRouter`.
- **Shared dependents:** in the first example, 20 requests over two cluster ids create exactly two `Http.Client` members and one `Http.Request` per route, and each request reaches its own cluster's client.
- **Per tenant:** the second example passes `telo check` with `Notes` unchanged.
  - The first request for tenant `acme` creates `acme.db` with its `notes` table before the query runs.
  - Later requests while the member lives run no schema pass.
  - After `idleTimeout` and a new request, the schema target runs again and changes nothing.
  - Tenant `../etc` is answered 400 and no file is created.
- **Envelope:** `--inspect` traces the keyed invoke's `key` and `inputs` verbatim, and with `keyType` marked sensitive the key is `[redacted]` in member logs, traces and readings. A keyed invoke wrapping a `Lease.Critical` forwards its `inputs` and returns the lease's output unchanged. A keyed invoke whose target streams holds the member until the stream closes.
- **Build credentials:** the first example under `--inspect` with a log sink.
  - The `row`, `parse` and `config` dispatch payloads read `[redacted]`.
  - The member's `Created` event shows `baseUrl` verbatim and the `Authorization` header redacted.
  - The token appears in no reading, member log or traced output.
  - A failed build's error `data` is `[redacted]` in its trace, while a `catches:` entry reads `error.data.clusterId`.
  - After 10,000 builds with idle eviction, the module context's redaction set is the size it was before the first.
- **Sensitive key:** a router with a sensitive `keyType` whose build fails once by a `throw` interpolating `key`, and once by a creation failure whose `cause` message holds a path built from the key.
  - The log sink's error (outer message and every `cause`) and the trace error show `[redacted]` where the key was. The same holds under `ERR_KEYED_ROUTER_BUILD_TIMEOUT`.
  - A `catches:` entry reading `error.message` sees the key verbatim.
- **Routed handle:**
  - A conformance vector — one routed handle, two members, results that follow the key — passes for every stdlib controller holding a dependency.
  - A fixture controller reading through a routed handle in `init()` fails with `ERR_ZONE_REQUIRED` naming the router.
- **Transactions:**
  - A transaction over `!ref tenantDb` under an entry for `a`, with a nested entry for `b` whose step is a transactional enqueue on `!ref tenantDb`, is `ZONE_REQUIREMENT_UNSATISFIED` in `telo check` and `ERR_ZONE_REQUIRED` at run time.
  - The same enqueue without the nested entry commits with `a`'s transaction.
  - A plain query under the nested entry writes `b`'s database, outside `a`'s transaction.
- **Keyless reach:**
  - The refused example's `probe` fails `telo check` and boot. So does the same request from a detached dispatch, and a `SQLite.Schema` over `!ref tenantDb` listed in the application's own `targets:`.
  - `file: !cel "resources.tenantDb.file"` on a Provider fails both.
  - A SQL-backed store given `connection: !ref tenantDb` fails both until its slot declares `dispatchOnly`, then passes.
- **Nesting:**
  - A keyed invoke of `clusters` for `b` inside one for `a` reaches `b`'s client, then `a`'s again on return.
  - A request whose client and connection are two routers succeeds only under an entry of each.
- **Lifetime:**
  - After `idleTimeout` with no hold the fixture records one teardown, and before it none.
  - A member past `maxLifetime` while held is torn down only when released, and the next call builds a new one. A router with no `maxLifetime` retires a continuously held member after 3600 s.
  - With `maxMembers: 1`, a new key fails at once with `ERR_KEYED_ROUTER_EXHAUSTED` while the one member is building, held, or retired but still held. A step `retry:` with backoff naming that code succeeds once the hold is released.
- **Metrics:** `telo.keyed_router.members` follows builds, retirements and teardowns per state, and `telo.keyed_router.build.duration` records one point per build with its `outcome`.
- **Streams:** a watch streamed to an SSE client keeps its member past `idleTimeout`; it is torn down `idleTimeout` after the client disconnects, and not before.
- **Capability and key type:**
  - The refused example's `sequences` fails `telo check` and boot with `KEYED_ROUTER_MEMBER_CAPABILITY_UNSUPPORTED`.
  - `numbered` fails both with `KEYED_ROUTER_KEY_TYPE_INVALID`.
  - A router whose member reads no `key` passes and builds one member per key.
- **Build timeout:**
  - A fixture build step that never returns fails three concurrent waiters with `ERR_KEYED_ROUTER_BUILD_TIMEOUT` after `buildTimeout`, and its dispatch observes cancellation.
  - A fixture provider whose `init()` hangs and then succeeds counts toward `maxMembers: 1` until it settles, and is then torn down, never served.
- **Durable:** a durable step whose target is a keyed invoke replays to the same key.
- **Rust kernel:** a manifest declaring a `Telo.KeyedRouter`, a `Telo.KeyedInvoke` or a kind with `x-telo-routes-to`, run on the Rust kernel, is refused with `ERR_UNSUPPORTED_MANIFEST_FEATURE` naming it. `analyzer/rust` loads the new built-in entries and annotations, and the check-conformance vectors cover the refusal.

## Housekeeping

- **Agreement suite.** `tests/check-run-agreement.yaml` gains one row for each refusal, refused by both halves:
  - a router member outside `Telo.Provider` / `Telo.Invocable`;
  - a `keyType` whose values do not encode as text;
  - a router at a slot of an incompatible kind;
  - a router reached outside any entry (from a boot target, from a detached dispatch, and by a compile-eval read);
  - a Provider holding a router at a slot without `dispatchOnly`;
  - a zone keyed through a router and required across an entry of it;
  - a malformed `x-telo-routes-to`;
  - `dispatchOnly` beside another `use`.
- **Controller audit.** Every stdlib Provider dependency slot that is never used at `init()` declares `dispatchOnly`. Every stdlib controller holding a dependency is checked against the routed-handle rules (no reads in `init()`, nothing cached across dispatches) and passes the routed-handle vector.
- **Grammar floors**, under the "Changing the grammar" rule: `telo release floor` measures every module whose own file declares a `Telo.KeyedRouter`, a `Telo.KeyedInvoke`, an `x-telo-routes-to` or a `dispatchOnly`. The examples' `>=unreleased` is what it writes until this ships.
- **Releases.** One fragment through `telo release add --kind Added` naming the units `kernel`, `sdk`, `analyzer` and `packages/ide-support` (the telo line, a minor bump), and one each for `apps/hub` and `apps/authoring-agent`, plus a fragment for every stdlib module whose slots gain `dispatchOnly`.
- **Built-in vocabulary.** These are added to the built-in entries, and the `Telo.Builtins` archive is re-rendered:
  - `Telo.KeyedRouter` (with `x-telo-routes-to: /member` and its resource rules);
  - `Telo.KeyedInvoke` (with its zone on `invoke`, correlated on `/router`);
  - `x-telo-routes-to` and `dispatchOnly` in the annotation schemas;
  - the codes `ERR_KEYED_ROUTER_EXHAUSTED` and `ERR_KEYED_ROUTER_BUILD_TIMEOUT`, with their display messages.

  Both analyzers read them, and the Rust kernel's refusal joins the check-conformance vectors.
- **Benefits ledger.** One entry under Telo itself in `docs/guides/what-you-get.md`: per-key resources — `Telo.KeyedRouter` with `Telo.KeyedInvoke` builds one client or connection per cluster, tenant or other key, migrates each one's database before first use, and serves it to unchanged resources and libraries, with no id passed through the code that uses it.
- **Documentation:**
  - `docs/guides/keyed-routers.md`, covering:
    - both examples;
    - sizing `maxMembers` from `telo.keyed_router.members` per replica, against concurrently active keys, long holds and replica count (each replica keeps its own members, so backend connections scale as members times replicas);
    - a step `retry:` naming `ERR_KEYED_ROUTER_EXHAUSTED` and `ERR_KEYED_ROUTER_BUILD_TIMEOUT`, with deterministic build failures listed in `nonRetryable`;
    - a cache or circuit breaker in front of a build whose backing store must not see a failing key on every request;
    - `buildTimeout` against step `timeout:`;
    - `maxLifetime` shortened for fast credential rotation, and why retirement waits for the last hold;
    - `keyType`, and keying by a secret;
    - that a build's payloads are withheld from traces, and that a credential is still marked where a step picks it out;
    - `targets`, and making them safe to run concurrently;
    - transactions across nested entries;
    - why a dependent is shared and what a controller may do with a routed handle.
  - `kernel/specs/controller-protocol.md` gains `routed` on `Ref.Resolve`, `Controller.Route`, and the routed-handle rules. `kernel/specs/execution-zones.md` gains the two router zone rules. `kernel/specs/logging.md` §14.5 gains the member's redaction set beside the scope run, and the build-payload withholding. `kernel/specs/metrics.md` gains the two instruments.
  - The analyzer guide: `x-telo-routes-to`, `dispatchOnly`, the keyless-reach rule. The kernel guide: routers, routed handles, and member lifetime.
  - The root guide: the two built-in kinds, and the two annotations in its `x-telo-*` list.
- **Hub guide.** `guide_design_library` (`apps/hub/guides/`): a library taking a resource input works per key unchanged when given a router; mark a Provider's dependency slot `dispatchOnly` when the slot is used only per call.
- **Authoring agent primer.** In the same change:
  - `Telo.KeyedRouter` builds one member per key and stands in for it wherever the member's kind fits, so `!ref <router>` goes where a client or connection goes and every resource and library using it stays unchanged.
  - Every call that reaches a router is wrapped in a `Telo.KeyedInvoke` (`router`, `invoke`, called with `{ key, inputs }`), and a router reached at boot or outside such a call is refused.
  - `keyType` validates every key, must encode as text, and marks a secret key sensitive. `buildTimeout` bounds a build, and a router's `targets` migrate each member's database.
  - A build's payloads never reach traces. A credential a router's steps read is still marked `x-telo-sensitive` in the `outputType` of the step that picks it out.
  - Members retire after `maxLifetime` (default one hour).

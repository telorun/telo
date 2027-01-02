---
description: "v1.0 spec for resource references: x-telo-ref keyword, module identity lookup, kind constraints, and resolution phases"
---

# Telo Kernel Resource References Specification

## Overview

Resource references are the mechanism by which one resource declares a dependency on another. References are a kernel-owned contract: the reference shape, kind constraints, and validation rules are all defined by the kernel. Module definition authors declare which kind a reference slot requires via `x-telo-ref` in a schema node; the kernel enforces it at startup.

---

## 1. Reference Value Shape

Every resource reference in a YAML manifest has the same structure:

```yaml
kind: Alias.KindName # alias-prefixed kind of the target resource
name: ResourceName # name of the target resource (metadata.name)
```

Both fields are required. The kind constraint is declared in the definition schema via `x-telo-ref`, not in the reference value itself — the constraint is kernel-enforced at startup, not structurally encoded in the YAML value.

`metadata.module` and import aliases remain plain strings — they are module identifiers, not resource references, and are outside of this contract.

### Resolving a sibling by name instead

A controller can also reach a sibling with `ctx.moduleContext.getInstance(name)`, without any declared slot. It works, and it costs something specific, so it is a last resort rather than an alternative spelling.

A declared slot is the only thing that puts an **edge** in the manifest. That edge is what orders teardown, so a consumer's inverses run while what it holds is still alive, and it is what tells a host which other resources become invalid when one is rebuilt. A name passed to `getInstance` is invisible to both: nothing in the manifest says the caller is holding anything.

The kernel therefore **records** a by-name resolution taken while a resource is created or initialized — the window in which a caller can keep what it gets — against that resource. A resolution taken in a dispatch is not recorded, because it re-resolves on the next one and there is nothing to invalidate. The consequence of being recorded is that the resource is rebuilt whenever the one it named is: `Kernel.reconcile()` treats the two as bound, even where the caller only ever dispatches the target.

That is wider than a slot would be, and it orders nothing at teardown. Declare an `x-telo-ref` slot wherever a slot can express the relationship; the kernel injects the live instance before `init()` runs, so the caller pays nothing at run time either.

`resolveDeclaredInstance(name)` is the same lookup without the recording, and is reserved for a name that came out of a declared slot already — a `!ref` that reached the controller as a raw sentinel instead of being injected. Using it to avoid the recording does not make the edge exist; it only hides its absence from the host that needs it.

---

## 2. The `x-telo-ref` Schema Keyword

`x-telo-ref` is a custom JSON Schema keyword that marks a field as a resource reference slot. It declares two things: which kinds the slot accepts, and **what the declaring resource does with the target**.

```yaml
x-telo-ref:
  kind: KvStore.Store        # one alias-qualified kind, or a list of them
  use: dependency            # what this resource does with the target
  inputs: /inputs            # optional: JSON Pointer to this call's arguments
```

`kind` is an **alias-qualified kind** — the same grammar `kind:` and `extends:` use: an alias from this file's `imports:` map, `Self.<Kind>` for a kind in this same library, or `Telo.<Kind>` for a built-in, roles included. Give it a **list** for a slot that accepts several (`kind: [Telo.Task, Telo.Service]`).

The **bare string form** (`x-telo-ref: KvStore.Store`) is still accepted and declares no `use`. Every analysis that asks "does control reach this target?" reads such a slot conservatively — as if control does — which is what the walkers this replaced already assumed.

### `use` — when control reaches the target

`use` names when control reaches the target **relative to the declaring resource's own invocation**. That single fact is what every analysis derives from, which is why there is one axis rather than a family of per-concern annotations.

| `use` | Meaning |
| --- | --- |
| `schema` | Names a shape; no runtime instance exists. No edge of any kind. |
| `dependency` | Held and read; control never transfers to its entry point. Init-order edge only. |
| `call` | Control transfers during my invocation and returns to me. |
| `detached` | Control transfers through the kernel's detach primitive; I do not await it. |
| `trigger.inbound` | I register the target; control reaches it after my invocation, driven by a request or a timer, with a guaranteed-fresh ambient context. |
| `trigger.consumer` | I register it; control reaches it when someone drains a value I returned, so no guarantee holds either way. |

The line between `dependency` and `call` is **bound entry point, not method call**. The entry points are `invoke()` / `provide()` / `run()` — the methods the kernel dispatches, traces, contract-checks and zone-tracks. A `Sql.Connection` slot is a `dependency` even though the controller calls `query()` on it, and so is an `Embedding` model whose `embed()` does the real work — a domain method is not dispatch, no matter how much it does. A `Cache.View`'s source slot is a `call` because the controller drives the bound `invoke()`. A controller that does both declares both: a model slot whose target is invoked and whose accepted media types are read from its `snapshot()` is `use: [call, dependency]`.

The trigger source lives **inside the value** rather than in a sibling key: a sibling can be omitted, has no place in a case map, and would need its own diagnostic to police what an enum enforces structurally.

**`use` is a set.** A slot may dispatch its target more than one way within a single invocation — `Cache.View` calls inline on a miss and refreshes detached on a stale hit — so it writes `use: [call, detached]`. Each consumer states its own reduction: exceptions propagate if **any** member is `call`, an ambient scope's lifetime extends only if **every** member that transfers control is.

**A slot that only dispatches hands its holder a handle, not the instance.** Where every `use` a slot can take is `call`, `detached`, `trigger.inbound` or `trigger.consumer`, the controller receives the target's identity and its role's entry points, and each dispatch reaches the instance live at that moment, so the target can be replaced without its holder. Any other member — `snapshot()`, a domain method, a field — is answered by the live instance, and its first use writes one record at `debug`:

```text
telo.ref.use_undeclared  Acme.Gateway routes[0].verifier is a dispatch-only reference; "snapshot" is read outside dispatch. Add `dependency` to its `use`.
```

What the controller derived from that read would be stale once the target is replaced, so from then on every controller holding the handle depends on the target as if its slot had said `dependency`; saying so keeps that to the slots that read. One resource is one handle wherever it is held, so two slots naming it hold equal values. A slot that includes `dependency`, or declares no `use`, receives the instance. `telo check` cannot see what a controller's code reads, so a missing `dependency` shows only in that record.

**A slot whose mode is chosen by configuration declares a case map** keyed on a sibling field:

```yaml
invoke:
  x-telo-ref:
    kind: Telo.Executable
    use:
      by: /detach
      cases: { false: call, true: detached }
```

The selector **must be statically resolvable** — a literal or a schema default (a `Lease.Critical` that omits `detach:` takes the schema's `default: false` and classifies as `call`). A CEL value there is `X_TELO_REF_DYNAMIC_SELECTOR`: a call graph known only at runtime is not statically analyzable, which is the property this design exists to protect. There is deliberately **no fallback**, because no single value is conservative for every consumer — the throws union must assume `call` to keep an error path, while a scope requirement must assume the opposite to avoid inventing one. The annotation's own validity is enforced by `validate-ref-slots.ts`: an unrecognized `use` token (`X_TELO_REF_INVALID_USE`), a structured form missing `use` or `kind`, and `anyOf` branches whose declared uses disagree (`X_TELO_REF_USE_CONFLICT`) are all diagnostics, scoped to the entry's own modules.

A case map and a set answer different questions and do not substitute for each other: the map says *the configuration decides which relation holds*, the set says *several hold at once*.

**Pointers are relative to the object enclosing the slot** — the resource root for a resource-level slot, the array item for a slot inside one, so a route's `handler` can name its siblings. Nothing can address across an array boundary.

**`use` never decides which targets a slot accepts.** Acceptance is `kind:` alone — a candidate is accepted when a named kind is on its `extends:` chain — while `use` states how control moves, and `call` includes a call made while the holder is being created. The target's role says nothing about whether a slot transfers control.

**One grammar for every kind reference.** A definition schema is authored by a module author, and the alias it names is the author's own — declared in the same file's `imports:` map, resolved in the declaring module's scope, never the consumer's. So the constraint is pinned to a specific module *version* (the one the import source resolves to) and stays correct no matter what alias the consumer picks for the same library. The prefix is an ordinary import alias, so `Self` reaches the declaring library's own kinds and `Telo` reaches the built-ins.

**How the lookup works.** Before a definition is registered, the analyzer rewrites each `x-telo-ref` in its schema to the canonical `<module>.<Kind>` key, resolving the alias against the declaring module's import map — the same pre-resolution `extends:` receives. Downstream, the `DefinitionRegistry` answers a ref query with a plain lookup and needs no module context:

```text
KvStore.Store   →  alias "KvStore" → module "KeyValueStore" →  registry key "KeyValueStore.Store"
Telo.Operation  →  alias "Telo"    → module "Telo"          →  registry key "Telo.Operation"
```

A ref naming an alias the declaring file never imported does not resolve, and the constraint is skipped rather than enforced — the same lenient behaviour as any other partial-context lookup.

**Legacy identity form.** Module versions published before the alias form wrote their constraints as `"<namespace>/<module>#<Kind>"` (`std/http-server#Server`, `telo#Invocable`), resolved through an identity table fed by `metadata.namespace`. Those still resolve, so an already-published dependency keeps working; using the form in a new manifest raises `X_TELO_REF_LEGACY_IDENTITY`. `metadata.namespace` exists for nothing else and is not written by current manifests.

AJV ignores unknown keywords in `strict: false` mode (already the project default), so schemas containing `x-telo-ref` are passed to AJV as-is — no materialization or resolver plugin is needed. The reference reach (§9, Phase 1) detects reference slots by checking for the presence of `x-telo-ref` in a schema node.

**Where a slot may be written.** A reference slot is found wherever the kind's schema puts it: directly in the root's `properties`, behind a local `$ref` (`target: { $ref: "#/$defs/Target" }`), inside a root `anyOf` / `oneOf` / `allOf` branch, under a root `additionalProperties` (every key but the declared ones and the resource envelope `kind` / `metadata`), and at every depth of a recursive `$defs` shape — as deep as the resource's data goes. Every site is a Phase-5 injection site, an inline-extraction site and a reference-validation site alike. A non-local `$ref` is never followed, and a step body is not a slot: a step's `invoke:` resolves at dispatch.

---

## 3. Using References in Definition Schemas

Any schema node with `x-telo-ref` marks a reference slot:

```yaml
# modules/http-server/http-server.yaml
kind: Telo.Definition
metadata:
  name: Server
  module: Http
extends: Telo.Service
schema:
  type: object
  properties:
    notFoundHandler:
      type: object
      properties:
        invoke:
          # registered now, driven later by an inbound request
          x-telo-ref: { kind: Telo.Executable, use: trigger.inbound }
    middlewares:
      type: array
      items:
        x-telo-ref: { kind: Http.Middleware, use: trigger.inbound }
    mounts:
      type: array
      items:
        type: object
        properties:
          path:
            type: string
          mount:
            # held, never dispatched by the server
            x-telo-ref: { kind: Telo.Service, use: dependency }
```

```yaml
# modules/run/telo.yaml
schema:
  properties:
    steps:
      items:
        properties:
          invoke:
            x-telo-ref:
              kind: Telo.Executable
              use: call
              inputs: /inputs
```

---

## 4. Kind-Level Narrowing

Referencing a concrete kind (`kind: Http.Middleware`) constrains a slot to that resource kind **or any kind that transitively `extends` it** (general single inheritance — subtypes are substitutable). Referencing an abstract kind accepts every kind that transitively extends it. Both use the same transitive subtype index; the constraint is enforced semantically in Phase 3 by resolving the value and comparing the alias-resolved kind against the target kind and its descendants. All reference shapes are structurally identical.

For slots that accept multiple kinds, give `kind` a **list**:

```yaml
handler:
  x-telo-ref:
    kind: [Http.Middleware, Telo.Value]
    use: trigger.inbound
```

Phase 3 validates that at least one entry is on the `extends:` chain of the reference's resolved kind.

**Why a list and not `anyOf`.** An `anyOf` puts each `x-telo-ref` in its own branch, so once the annotation is structured, a branch could carry a *different* `use` than its neighbour — a disagreement with no meaning, since which kinds are acceptable is a property of the target while `use` is a fact about the slot. One slot, one `use`, several acceptable kinds. The analyzer always unioned those branches into a single list internally, so the list simply makes the surface match the model that was already underneath.

The older `anyOf` spelling still resolves for already-published modules; its branches are unioned exactly as a list. Do not use `oneOf` or `allOf` in reference slot positions.

### `Telo.Executable`

`Telo.Executable` is the built-in parent of the roles `Telo.Operation` and `Telo.Task`: "control can be transferred to this". A slot that accepts either writes `kind: Telo.Executable` rather than listing both.

Which of the three to name follows what the **holder** does with the target:

- Name `Telo.Operation` where the holder itself passes arguments (built by its controller, or declared on the slot with `passes`, `restInputs` or `inputType`) or uses the answer (in its controller — caching it, handing it to a model, parsing with it, reading a member — or declared with `outputType` or `outputTo`).
- Name `Telo.Executable` everywhere else, including a slot where the author *may* write arguments at the slot's `inputs:` pointer or read the answer in an expression. Returning the answer unchanged, or storing it opaquely, is not using it.

A task takes no arguments and answers nothing, and `telo check` holds a manifest to that where the slot admits one:

- a non-empty `inputs:`, on a slot or a step, whose target is a task is `REFERENCE_KIND_MISMATCH` at the reference (`{}` or no `inputs:` is accepted);
- a task's answer is typed `null` wherever a binding reads it (`steps.<step>.result`, `x-telo-context-ref-from: <slot>/outputType`), so reading a member of it is a type error;
- a slot whose kind admits a task and declares `passes`, `restInputs`, `inputType`, `outputType` or `outputTo` is refused at the kind, under that key's `X_TELO_REF_INVALID_*` code.

A module kind cannot extend it (`EXTENDS_NOT_DECLARABLE`), because it names no entry point a controller could implement. It never gates `use`: a slot may declare `use: call` against any kind at all.

**`Telo.Service` is deliberately outside it.** A service's `run()` is a lifecycle start the kernel dispatches differently — with no ambient scope, so inbound work roots its own trace — and a step's `invoke:` must keep rejecting it. Slots that genuinely accept both, like boot targets, stay lists: `kind: [Telo.Task, Telo.Service]`.

---

## 5. Dependent Schema Typing

Two mechanisms handle schema references across definitions. Which to use depends on whether the target type is known statically at definition authoring time.

### Static cross-module references via `$ref` + `$id`

Every `Telo.Definition` schema is automatically assigned an `$id` by the analyzer when the definition is loaded — derived from the module name and the type name — the same `telo://<module>/<Name>` scheme a named `Telo.Type` registers under. Authors never declare `$id` manually. This makes all definition schemas addressable by standard JSON Schema `$ref`:

```yaml
kind: Telo.Definition
metadata:
  name: Connection
  module: Postgres
extends: Sql.Connection
schema:
  # $id: "telo://postgres/Connection" — assigned automatically by the analyzer
  properties:
    url: { type: string }
  $defs:
    PoolOptions:
      type: object
      properties:
        max: { type: integer }
        idleTimeout:
          type: object
          properties:
            millis: { type: integer }
```

`$defs` entries are type definitions, not instance properties — a `Postgres.Connection` resource instance only declares `url`. `PoolOptions` is exposed for consumers and never appears in instance data.

Any definition schema can reference types from another module using a standard `$ref`:

```yaml
$ref: "telo://postgres/Connection#/$defs/PoolOptions"
$ref: "telo://http-server/Server#/properties/headers"
```

The analyzer loads all definition schemas into AJV's schema store keyed by their implicit `$id`. Cross-module `$ref` resolution is handled by AJV directly.

### Open-set dependent typing via `x-telo-schema-from`

Static `$ref` requires the target type to be known at definition authoring time. This breaks when the schema must depend on which resource a field references at manifest authoring time — the set of valid kinds is open and extensible by third-party modules.

`x-telo-schema-from` is a custom JSON Schema keyword that resolves a field's schema dynamically by following a property path to the referenced resource's definition schema:

```yaml
# Illustrative: a statement whose pooling options are typed by whichever
# engine's connection it happens to reference.
kind: Telo.Definition
metadata:
  name: Query
  module: SQL
schema:
  properties:
    connection:
      x-telo-ref:
        kind: Self.Connection
        use: dependency
    statements:
      type: array
      items:
        type: object
        properties:
          pool:
            x-telo-schema-from: "connection/$defs/PoolOptions"
```

`connection/$defs/PoolOptions` is a path expression: `connection` names an `x-telo-ref` property, `/$defs/PoolOptions` is a JSON Pointer into the resolved kind's schema. When `connection` references a `Postgres.Connection` resource, `pool` validates against that kind's `PoolOptions`. When it references a connection kind from a third-party module written long after `SQL.Query` — an engine nobody had in mind here — it validates against *that* kind's `PoolOptions` instead. That open set is the whole point: a static `$ref` would have to name every engine in advance.

**Path scope:** the first segment is resolved relative to the schema location where `x-telo-schema-from` appears. A leading `/` makes the path absolute — resolved from the resource root. No leading `/` means relative — resolved from the nearest enclosing `properties` block (sibling).

Relative — `x-telo-ref` is a sibling property at the same schema level:

```yaml
statements:
  type: array
  items:
    type: object
    properties:
      connection:
        x-telo-ref: { kind: Self.Connection, use: dependency }
      pool:
        x-telo-schema-from: "connection/$defs/PoolOptions" # relative: sibling connection
```

Absolute — `x-telo-ref` is at the resource root:

```yaml
schema:
  properties:
    connection:
      x-telo-ref: { kind: Self.Connection, use: dependency }
    statements:
      type: array
      items:
        type: object
        properties:
          pool:
            x-telo-schema-from: "/connection/$defs/PoolOptions" # absolute: root connection
```

AJV ignores this keyword during its standard validation pass — the dependent schema check is an explicit Phase 3 step run by the analyzer after all references are resolved (see Section 9).

The abstract base kind acts as a nominal type tag — it constrains the `x-telo-ref` slot without declaring any schema contract:

```yaml
kind: Telo.Abstract
metadata:
  name: Connection
  module: SQL
extends: Telo.Provider
# a Telo.Abstract never declares controllers — it cannot be instantiated
```

Concrete implementations extend it and declare their `$defs` slots independently. If one does not declare the expected `$defs` path, `x-telo-schema-from` resolution fails at validation time.

---

## 6. Inline Resources

A reference slot accepts two forms: a named reference or an inline resource definition.

**Named reference** — `!ref` to a declared resource:

```yaml
invoke: !ref MyHandler
```

**Inline definition** — `kind` + the resource's own config fields (no `name` required):

```yaml
invoke:
  kind: Telo.Value
  inputType:
    kind: Telo.JsonSchema
    schema:
      type: object
      properties: { a: { type: number }, b: { type: number } }
  value:
    sum: !cel "inputs.a + inputs.b"
```

Inline resources are detected during the normalization phase (Phase 2) by the presence of keys beyond `kind`/`name`/`metadata`. They are extracted into first-class manifests — under the `metadata.name` they write, else a deterministic one — and replaced in-place with a `{kind, name}` reference before Phase 3 runs. By the time Phase 3 begins, all inline resources are registered and indistinguishable from named resources.

### Naming scheme

An inline resource that writes a `metadata.name` keeps it. It is a declaration of the set it lands in — the module, the template body holding it, or the scope array of the member holding it — so a `!ref`, `resources.<name>` and `exports.resources` name it there, and a second declaration of the name in that set is `DUPLICATE_RESOURCE_NAME` (`ERR_DUPLICATE_RESOURCE` at boot). What an item of a `!for-each` holds keeps the identity the repeat gives it, whatever it writes.

An inline resource that writes none is named after the parent resource name and the field path, joined by underscores. Array items use the item's `name` field when available, otherwise the index:

```text
{parentName}_{pathSegment}[_{itemName|index}]_{fieldName}

TestBasicAddition_steps_AddTwoNumbers_invoke
TestBasicAddition_steps_0_invoke              # when step has no name
```

Names must satisfy `^[a-zA-Z_][a-zA-Z0-9_]*$`.

---

## 7. Scoped Resources

### Concept

Resources in Telo have one of two lifetimes. Most resources are **singleton-scoped**: initialized once at kernel boot and torn down when the kernel stops. But some resources are **execution-scoped**: they exist only for the duration of a single operation, initialized when the operation starts and torn down when it ends. Each invocation of the operation gets a fresh set.

The canonical use case is `Telo.Task`: start an HTTP server inside the scope, run test steps against it, and have the server torn down automatically when the job completes — without keeping the process alive. The pattern is not exclusive to tasks; any resource kind can declare a scoped field under any name it chooses.

### Declaring a scoped field with `x-telo-scope`

A definition author marks a field as an execution scope using the `x-telo-scope` custom schema keyword. Its value is a JSON Pointer (RFC 6901) declaring where in the parent resource's config the scope is visible — all x-telo-ref resolutions within that path have access to the scoped resources. A scope visible in multiple paths uses an array.

**A scope is declared on a named top-level property only** — a property in the schema root's `properties` or in a root `anyOf` / `oneOf` / `allOf` branch's, written directly or through a local `$ref`. The kernel stands the scope up from that one field of the resource. Anywhere else — nested under an object, on an array item, under `additionalProperties`, inside a recursive shape, below an `x-telo-schema-from` — `telo check` reports `SCOPE_SLOT_MISPLACED` at the annotation, and the kernel refuses the definition when it registers it with `ERR_SCOPE_SLOT_MISPLACED`, so a dependency's kind is refused too.

**JSON Pointer visibility is a prefix match.** A ref slot is considered "within the scope" if its field path, expressed as a JSON Pointer, starts with the declared pointer. For example, `x-telo-scope: /steps` covers `/steps/0/invoke`, `/steps/1/handler`, and any deeper path under `/steps`. Both the analyzer (deciding which refs check the scope when resolving names) and Phase 5 (deciding which ref slots to skip at boot) use this same prefix rule. The field value is an array of resource manifests, including `Telo.Import` entries:

```yaml
# Telo.Task definition schema
kind: Telo.Definition
metadata:
  name: Job
  module: Kernel
extends: Telo.Task
schema:
  type: object
  properties:
    with:
      x-telo-scope: /steps # resources in 'with' are visible to x-telo-ref fields within /steps
    steps:
      type: array
      items:
        type: object
        properties:
          invoke:
            x-telo-ref: Telo.Operation
```

### Example

```yaml
kind: Telo.Sequence
metadata:
  name: DataSync
  module: MyApp
steps:
  - name: Fetch
    invoke:
      kind: Http.Request
      name: FetchData # resolved against the 'with' scope
with:
  - kind: Telo.Import
    metadata:
      name: Http
    source: oci://ghcr.io/telorun/http-client
  - kind: Http.Request
    metadata:
      name: FetchData
    url: "https://api.example.com/data"
```

### Runtime injection — `ScopeHandle`

`x-telo-scope` fields participate in Phase 5 injection alongside `x-telo-ref` fields. Rather than injecting a live resource instance, the kernel replaces the raw manifest array with a `ScopeHandle` — an object the controller calls to open the scope:

```typescript
export interface ScopeHandle {
  run<T>(inputs: Record<string, unknown> | null, fn: (scope: ScopeContext) => Promise<T>): Promise<T>;
}

export interface ScopeContext {
  /** Returns the initialized instance for the given name.
   *  Throws synchronously if the name was not declared in the scope —
   *  this is always a programming error; all scope members are statically
   *  validated in Phase 3 before the kernel ever reaches runtime. */
  getInstance(name: string): ResourceInstance;
  /** The run's opaque identity, carried by a dispatch issued inside it. */
  readonly runIdentity: object;
}
```

`ScopeHandle.run()` initializes all declared resources in the scope, executes the callback with a `ScopeContext` giving access to those instances by name, then tears them down when the callback rejects, or when it resolves and every stream in what it returned has settled — the value is handed back at once with those streams held, so a scoped resource's stream stays readable after `run()` returns (`kernel/specs/invocation-contract.md` §4.9). Each call to `run()` produces a fresh initialization, from its own copy of the declarations. The controller decides when and how many times to open the scope — the kernel has no involvement in that decision. Its first argument is the inputs of the call opening the scope: an object on a scope the kind declares `x-telo-scope: { regions, openedBy: dispatch }`, whose members' creation-time fields read them as `inputs`, and `null` on any other; a disagreement is `ERR_SCOPE_OPENING_INVALID`:

```typescript
async invoke(inputs) {
  await this.config.with.run(inputs, async (scope) => {
    const fetcher = scope.getInstance("FetchData");
    await fetcher.invoke(inputs);
  });
}
```

`Injected<T>` transforms `x-telo-scope` fields from `ResourceManifest[]` to `ScopeHandle`, the same way it transforms `x-telo-ref` fields from `{kind, name}` to live instances. This pattern is not specific to `Telo.Task` or `run()` — any resource kind that declares an `x-telo-scope` field receives a `ScopeHandle` and manages it as it sees fit.

### Lifetime

Scoped resources are initialized when `ScopeHandle.run()` is called and torn down when it returns. They are never pre-initialized at boot. Each call to `run()` gets a fresh initialization — resources do not carry state across calls.

Outer (singleton-scoped) resources are already initialized when a scope opens. Scoped resources may therefore hold `x-telo-ref` slots pointing to outer resources — injection works normally because the targets exist at scope initialization time. Outer resources cannot hold injected references to scoped resources — they are initialized at boot, before any scope exists.

References from the parent's config into the scope (such as `steps[].invoke`) are not injected at boot. The controller resolves them at runtime via `scope.getInstance(name)`.

### Static validation

`x-telo-scope` fields are excluded from AJV validation of the parent resource — the kernel strips them before schema validation, then validates their contents separately as a child manifest set:

- Each declaration in the scope is validated against its definition schema.
- `Telo.Import` entries in the scope are resolved and their definitions registered for scope-local use.
- References between scoped resources are validated within the scope.
- References from scoped resources to outer resources are validated normally.
- References from a scoped resource to a resource declared in a **different** scope (a sibling scope belonging to another parent resource, or a scope at a different nesting level) are rejected. Each scope is self-contained with respect to other scopes; the only cross-boundary direction allowed is scoped → outer.
- For any x-telo-ref field within the JSON Pointer path declared by `x-telo-scope`, the analyzer includes the scope's resources when resolving references — if the referenced name is not found in the outer manifest set, the scope is checked before reporting an error.

---

## 8. Package Responsibilities

Reference injection spans two packages. The split follows a single rule: logic that does not require live `ResourceInstance` objects belongs in the analyzer.

### `@telorun/analyzer` (shared)

The analyzer owns all logic that both the kernel and IDE need:

| Export                                          | Used by                                        |
| ----------------------------------------------- | ---------------------------------------------- |
| `reachSites(schema, data, schemaFrom?)`         | Kernel (Phase 5, scope creation, the inherited-controller path), every analyzer pass |
| `DefinitionRegistry.declaredReachOf(resource, aliases?, aliasesByModule?)` | IDE (Section 10 port list), the module graph |
| `normalizeInlineResources(manifests, registry)` | Kernel (Phase 2)                               |
| `validateReferences(resources, context)`        | Kernel (Phase 3), IDE (diagnostics)            |
| `buildDependencyGraph(resources, registry)`     | Kernel (Phase 4), `telo check` and the editor (`DEPENDENCY_CYCLE`) |

Both read ONE traversal of a kind's schema (the reach, §9 Phase 1), which records `x-telo-ref` nodes (reference slots) and `x-telo-scope` nodes (scope slots) separately; a scope entry carries its JSON Pointer visibility path. `reachSites` enumerates one resource's CONCRETE sites — what the kernel substitutes and what every analyzer pass reads; the registry's `declaredReachOf` lists the kind's PATTERNS, its kind resolved in the declaring module's scope and its schema-from slots expanded — what the editor draws as ports, filled or not. No consumer resolves a pattern against a value itself.

`validateReferences` takes an `AnalysisContext` as its second parameter — the same type already used by `StaticAnalyzer.analyze()`, carrying both `AliasResolver` and `DefinitionRegistry`.

`buildDependencyGraph` takes a `DefinitionRegistry` and reads each resource's concrete sites from it — the caller does not pre-compute or pass them separately.

`DefinitionRegistry` is extended in two ways:

1. `referenceSites(resource, aliases?, aliasesByModule?)` returns a resource's concrete sites, its kind resolved in the alias scope of the module that declared it and its static `x-telo-schema-from` slots expanded; `declaredReachOf` returns the patterns. The reach is memoized per kind and owner scope, the site list per resource object.
2. Three queries over the registered kinds, answered from the `extends:` index: `subtypes(kind)` returns the definitions that transitively extend the kind through `extends:` (equivalent to `instanceof` in OOP), a role included; `assignableKinds(constraint)` returns the set a slot accepts, which is that set for every kind the constraint names. Used by the slot checks and the editor dropdown.

### `@telorun/sdk` — `KindRef<T>`, `Ref()`, `ScopeRef`, and `Scope()`

The SDK exports type markers and TypeBox builders for both reference slots and scope slots as separate named exports to avoid type/value collisions.

`Injected<T>` transforms the raw config shape into the controller's view — `KindRef<U>` fields become what the slot holds (the live instance, or a handle on it at a slot that only dispatches, §2) and `ScopeRef` fields become `ScopeHandle` objects:

```typescript
// SDK
export interface KindRef<T extends ResourceInstance = ResourceInstance> {
  readonly kind: string;
  readonly name: string;
}

/** Marker type for x-telo-scope fields. Has no runtime value — used only
 *  as a discriminant for Injected<T> to transform the field to ScopeHandle. */
export interface ScopeRef {
  readonly __scope: true;
}

export type Injected<T> = {
  [K in keyof T]: T[K] extends KindRef<infer U>
    ? U
    : T[K] extends KindRef<infer U>[]
      ? U[]
      : T[K] extends ScopeRef
        ? ScopeHandle
        : T[K];
};
```

Raw TypeScript interface — author is responsible for keeping the exported `schema` consistent:

```typescript
interface MyConfig {
  invoke: KindRef<Invocable>;    // x-telo-ref: Telo.Operation
  server: KindRef<HttpServer>;   // x-telo-ref: Http.Server
  with:   ScopeRef;              // x-telo-scope: /steps
  port:   number;
}

async function create(config: Injected<MyConfig>, ctx: ResourceContext) {
  await config.invoke.invoke(payload); // an operation
  config.server.listen();              // HttpServer
  await config.with.run(async (scope) => { ... }); // ScopeHandle
}
```

### TypeBox — `Ref()` and `Scope()` builders

`Ref()` emits the correct `x-telo-ref` JSON Schema keyword and the correct `KindRef<T>` TypeScript type from a single declaration. `Scope()` emits the `x-telo-scope` JSON Schema keyword with the JSON Pointer visibility path and the `ScopeRef` TypeScript type — both the schema keyword and the path are emitted from the same call:

```typescript
// SDK
export const Ref = <T extends ResourceInstance>(ref: string) =>
  Type.Unsafe<KindRef<T>>({ "x-telo-ref": ref });

export const Scope = (visibilityPath: string | string[]) =>
  Type.Unsafe<ScopeRef>({ "x-telo-scope": visibilityPath });
```

Usage:

```typescript
import { Type, Static } from "@sinclair/typebox";
import { Ref, Scope, KindRef, ScopeRef, Injected } from "@telorun/sdk";

const MyConfig = Type.Object({
  invoke: Ref<Invocable>(Telo.Operation),
  server: Ref<HttpServer>(Http.Server),
  with:   Scope("/steps"),
  port:   Type.Integer(),
});

async function create(config: Injected<Static<typeof MyConfig>>, ctx: ResourceContext) {
  await config.invoke.invoke(payload); // an operation
  config.server.listen();              // HttpServer
  await config.with.run(async (scope) => { ... }); // ScopeHandle
}
```

The TypeBox schema object can be used directly as the `schema` field in a `Telo.Definition`. **The exported `schema` is the source of truth for validation.** The TypeBox approach is recommended because it keeps the JSON Schema and TypeScript types in sync automatically.

### `kernel/nodejs` (kernel-only)

Phase 5 (injection) is kernel-only because it works with live `ResourceInstance` objects that do not exist in the analyzer's domain. The kernel reads the resource's concrete sites from the analysis registry — the same enumeration `telo check` reads — and at each one:

- Substitutes a `{kind, name}` reference value in place with the resolved live instance, or with its dispatch-only handle where every `use` of the slot dispatches (§2).
- Replaces a scope field's manifest array with a `ScopeHandle` that the controller calls to open the scope at runtime.

Both replacements happen before `init()` is called.

---

## 9. Startup Phases

Reference injection is implemented across five sequential phases that span `loadFromConfig` and `start()`.

**Phases 1–2 happen during `loadFromConfig`**: Phase 1 during definition registration, Phase 2 after all manifests and definitions are loaded. **Phases 3–5 happen during `start()`**, before `initializeResources()` is called.

### Import loading is eager

`Telo.Import` resources are resolved during `loadFromConfig`, not lazily during the init loop. Each import's child manifests — including their definitions — are loaded and registered before `start()` is called. `Telo.Import` entries declared inside `x-telo-scope` fields are also resolved eagerly, so all definitions from all scopes are registered and known before Phase 3 validation runs. The scoped resources themselves are not initialized at load time — only their definitions are registered.

### Phase 1 — The reference reach

A kind's schema is traversed once (memoized per schema object) into its **reach**. The traversal follows a local `$ref` against the document it sits in, walks the root's `properties`, its `anyOf` / `oneOf` / `allOf` branches and its `additionalProperties`, records a reference back to a node already on the descent as a back-edge rather than unrolling it, never follows a non-local `$ref`, and stops at `x-telo-scope`, at `x-telo-schema-from` and at a step body. It records:

- A node containing `x-telo-ref` is a **reference slot**. Every slot any branch declares at one pattern is kept, kinds unioned (a `kind:` list and `anyOf` branches alike). A sibling `anyOf` / `oneOf` branch giving the same key a plain value (`target: { type: string }`) is one of the slot's value branches, at any depth: a value it accepts is left in place for the controller, never substituted. An `allOf` member or the object's own `properties` beside a branch is not an alternative and adds none.
- A node containing `x-telo-scope` is a **scope slot**, legal only on a named top-level property (§7). The JSON Pointer visibility path is recorded alongside the field path.

Two views read it. The **declared patterns** (below; a recursive slot is listed at its outermost occurrence). The **concrete sites** of one resource, schema and data in tandem: a `[]` segment iterates an array, a `{}` segment every key its schema does not declare (at the root, never `kind` / `metadata`), a back-edge is followed as deep as the data goes — a datum aliasing one of its own ancestors ends the walk rather than looping — and a static `x-telo-schema-from` slot is expanded by walking the anchor definition's WHOLE schema, entered at the anchor node, in the anchor definition's module alias scope. Each site is visited once with the union of every slot that reaches it.

The declared patterns of a few kinds:

```text
fieldPath       → { refs,                                                              isArray }
───────────────────────────────────────────────────────────────────────────────────────────────
invoke          → { refs: [Telo.Operation],                                        false   }
middlewares[]   → { refs: [Http.Middleware],                              true    }
mounts[].mount  → { refs: ["Telo.Service"],                                          true    }
server          → { refs: [Http.Server],                                  false   }
handler         → { refs: [Http.Middleware, Telo.Value],     false   }
with            → { scope: "/steps" }
```

The `[]` suffix means the field is an array — a concrete site names one element (`mounts[1].mount`). The dotted spelling is for display: a pattern is held as a list of segments — a property name exactly as written, or a wildcard for every item (`[]`) or every undeclared key (`{}`) — so a property whose name holds a dot (`font.body`) is one key, never a path of two, and no property name is mistaken for a wildcard.

### Phase 2 — Inline resource normalization

After all manifests are loaded and all definitions registered, the kernel normalizes inline resources using a work queue. The queue is initialized with all top-level resources and all resources declared inside `x-telo-scope` fields. Resources are processed in order; newly extracted resources are appended to the queue and processed in the same pass. The queue is drained to empty — nested inline resources (an inline resource whose own slots contain further inline values) are handled automatically because each extracted resource is enqueued immediately.

Two kinds of slot hold an inline declaration (a value with a `kind` and no `name`), and each is extracted as a new manifest that inherits `metadata.module` from its parent and replaces the inline value with `{kind, name}`:

- **A reference site** of the resource's reach. The name is its written `metadata.name` (`xTeloOrigin.named`), else built from the parent resource name and the site's path (underscores as separators; array items use the item's `name` field or index). It is stamped `xTeloOrigin.keysFromParent`, the site's keys and indices, from which the kernel builds the declaration pointer of its identity (`brand#/font.body`).
- **A step's dispatch target**, found through the kind's step-body slot at any nesting depth (`walkStepArray`), never through the reach — the reach stops at a step body, since a step target resolves at dispatch rather than by Phase-5 substitution. The name is its written `metadata.name`, else `inlineStepTargetName` (`@telorun/sdk`): the owner kind — the kind whose controller runs the body — the owner's name, the step's path and the step's name, which is the name the step engine has always registered it under and so its durable identity. It is stamped `xTeloOrigin.stepTarget`, and carries no declaration pointer.

Where an extraction is created: a reference slot lying in a region of a scope its owner declares (a sequence's `targets:`) resolves against that scope, so the extraction joins the scope's declaration array and is created per scope run. Everything else — step targets included — is created where its owner is: the global set, or the scope array holding a scope member; never in a scope the owner itself declares, which would make every step target of a sequence with a `with:` block a scoped resource and move its identity. A declaration written inside a scope's region but created outside it records the scope as `xTeloOrigin.outsideScopes`, and a reference from it to a name the scope declares is reported as `SCOPED_NAME_OUT_OF_REACH`; a `resources.<name>` read of such a name in its CEL is `CEL_UNKNOWN_FIELD`, since the scope's `resources` never holds its members there, and the message says the same.

An extraction out of an imported library's forwarded export is that library's code: it is stamped `forwardedInternal` and treated by every entry-scoped pass exactly as the export it came from, but it is never counted as an export.

After Phase 2 completes, all reference slot values are `{kind, name}` pairs. Inline resources are indistinguishable from explicitly declared named resources in all subsequent phases.

### Phase 3 — Reference validation

After normalization and before any resource is initialized, the kernel validates every reference value at its concrete site using `validateReferences`. Each `x-telo-ref` value is parsed directly.

For each reference site, the value must satisfy at least one kind the slots reaching it accept (`anyOf` semantics). Per entry, validation dispatches on whether the target is a `Telo.Abstract` or `Telo.Definition`:

1. **Structural validation** — the reference object has both `kind` and `name` fields of type string.
2. **Kind validation** — dispatched per ref value:
   - `Telo.Abstract` target → `registry.assignableKinds(targetKind)` must include the referenced resource's definition.
   - `Telo.Definition` target → the alias-resolved reference `kind` must equal the target's canonical kind.
3. **Scope validation** — uses the `AliasResolver` from `AnalysisContext`:
   - Scoped resources may reference outer (singleton-scoped) resources — outer resources are initialized before any scope opens.
   - Outer resources may not hold injected references to scoped resources — they are initialized at boot before any scope exists. References from the parent's config into a scope (within the JSON Pointer path declared by `x-telo-scope`) are validated for name and kind but are not injection-time dependencies.
   - Cross-module references without an explicit `Telo.Import` are rejected at any scope level.
4. **Resolution validation** — a resource with the given `kind` and `name` exists in the visible manifest set.

Failures in any check halt boot immediately with a descriptive error identifying the field path, the reference value, and the violated constraint.

**`x-telo-schema-from` validation** runs as a final step in Phase 3, after all references are resolved. At this point the concrete kind of every referenced resource is known. For each resource whose definition schema contains one or more `x-telo-schema-from` fields, the analyzer:

1. Resolves the path's first segment to its `x-telo-ref` property value — already validated above, so the kind is known.
2. Looks up the resolved kind's definition schema in the registry.
3. Navigates the remainder of the path (a JSON Pointer) into that schema to obtain the target sub-schema.
4. Re-validates the field's value in the resource config against the resolved sub-schema using AJV.

AJV ignores `x-telo-schema-from` as an unknown keyword during the standard schema validation pass. The dependent schema check is a separate explicit validation step driven by the analyzer — not delegated to AJV's keyword processing. If the path does not resolve (the referenced definition has no `$defs` entry at the declared pointer), boot halts with an error identifying the backend kind and the missing path.

### Phase 4 — Dependency graph construction & cycle detection

The kernel builds a directed acyclic graph (DAG) via `buildDependencyGraph`. Each resource declared at module level is a node; each reference at an injection site, and each module call a resource's expressions make, becomes a directed edge from the referencing resource to the referenced one (a `use: schema` reference names a shape and orders nothing). A resource declared inside an `x-telo-scope` is created when its scope opens, not at boot, so it is not a node, and a reference into the source's own scope is not an edge.

If a topological sort of the DAG fails, a circular dependency exists. Boot halts with the full cycle path:

```text
Circular dependency detected:
  Telo.Sequence "DataSync"
    → Http.Server "Api"
    → Telo.Sequence "DataSync"
```

### Phase 5 — Ordered initialization & injection

Resources are initialized in topological order. Before a resource's `init()` is called, the kernel:

1. Reads the resource's concrete sites — the reach's enumeration, not a dotted path the kernel walks itself — so a slot behind a local `$ref`, in a root union branch, under a root `additionalProperties` or at any depth of a recursive shape is reached exactly as a plain `properties` slot is.
2. At each reference site holding `{kind, name}`: resolves it to the live `ResourceInstance` (already initialized, guaranteed by topological order) and substitutes it — or, at a slot that only dispatches, its handle — in place. A cross-module reference whose import has not published yet, or a local one registered but not initialized, defers the resource to a later pass of the init loop.
3. A reference naming a scope-local resource names nothing at boot, so it remains a `{kind, name}` pair; the controller resolves it at runtime via `ScopeContext.getInstance(name)` after opening the scope.
4. At each scope site (a named top-level property, §7), replaces the manifest array with a `ScopeHandle` the controller calls to open the scope at runtime.

The controller receives a config object where singleton reference fields hold their target, scope-path reference fields are untouched `{kind, name}` pairs, and scope fields are `ScopeHandle` objects. Scoped resources are never initialized at this point — they initialize on demand when the controller calls `ScopeHandle.run()`.

---

## 10. Visual Editor Integration

The visual editor lists a kind's reference slots from the declared patterns of the same reach (Phase 1) — a pattern several branches declare once, with its kinds unioned:

```text
field path              → { refs }
──────────────────────────────────────────────────────────────────────────────────────
notFoundHandler.invoke  → { refs: [Telo.Operation]                                        }
mounts[].mount          → { refs: ["Telo.Service"]                                          }
middlewares[]           → { refs: [Http.Middleware]                              }
steps[].invoke          → { refs: [Telo.Operation]                                        }
handler                 → { refs: [Http.Middleware, Telo.Value]     }
```

At interaction time, when a user focuses a reference field, the editor performs one lookup per ref and unions the results:

```text
for each ref in refs:
  if ref resolves to Telo.Abstract:
    registry.assignableKinds(targetKind)   // DefinitionRegistry, the kinds the slot accepts
  else:
    registry.getByKind(targetKind)
→ union results, group by kind, render as dropdown
```

For `x-telo-ref` slots, the editor also offers an inline definition form using the referenced definition's schema — the same slot accepts either a name picker or an inline config.

For `x-telo-scope` fields, the editor renders a collapsed block in the detail panel showing the count of resources declared inside the scope, with an **Enter** affordance. Clicking **Enter** is a canvas-level navigation: the breadcrumb gains a new crumb for the scope, the entire canvas switches to show only the resources within that scope, and the sidebar resource tree shows the scope's own resource list. Reference autocomplete within the scope is restricted to resources declared inside the scope plus singleton resources from the outer manifest; resources from sibling scopes are not offered.

This is an O(1) registry lookup. No schema traversal happens at interaction time.

---

## 11. Notes on Existing Mechanisms

### `contexts` / `InvocationContext`

`ResourceDefinition.contexts[]` carries a JSONPath `scope` and `schema` for static invocation context checking. Once reference injection is in place, the `scope` field is redundant — the reference reach derives all call-site paths automatically from `x-telo-ref` nodes in the schema, without authors writing JSONPath manually. The input compatibility check can be performed during Phase 3 using the referenced definition's `inputs` schema directly. `contexts` should be considered for removal once reference injection is complete.

### `DefinitionRegistry` vs `ControllerRegistry`

The kernel maintains two parallel definition stores: `ControllerRegistry.definitionsByKind` and `DefinitionRegistry` (from the analyzer). Both are populated on every `registerResourceDefinition` call. `ControllerRegistry` should be refactored to use `DefinitionRegistry` internally so there is one authoritative store, and `getAnalysisContext()` returns the same instance without a separate sync step.

### `ensureKindRef` and `withManifests`

`ctx.ensureKindRef()` inspects a config value, registers it as a manifest if it has fields beyond `kind`/`name`, and returns a normalized `{kind, name}` reference; it also rescues a raw `!ref` sentinel into that shape. (It was called `resolveChildren`; that name is deprecated and now delegates here.) `ctx.withManifests()` handles scoped execution at controller `run()` time — it creates a child `EvaluationContext`, initializes the provided manifests in it, runs a callback, then tears the child context down. What the resources of such a child, or of one `ctx.spawnChildContext()` opens, read of other declarations counts as read by the resource that opened it, so a reload rebuilds that one.

For a LOADED manifest, Phase 2 has already extracted every inline declaration — step targets included — so a composer's `StepEngine.resolveInvokes` hands `ensureKindRef` a `{kind, name}` it returns unchanged. What it still registers is a body assembled at runtime, which never passes through load: a template body's children and steps built in code. It cannot be removed while those exist.

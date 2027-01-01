---
description: "v1.0 spec for Telo.Definition: schema, role, topology, invocation contract, and controller declarations"
---

# `Telo.Definition` Specification

## Overview

A `Telo.Definition` is the schema, contract, and execution specification for a named resource kind. Every resource in a Telo manifest is an instance of a definition. The definition tells the kernel how to validate, execute, and relate instances of that kind; it tells the analyzer what is valid to write; and it tells the editor how to render and edit instances visually.

A definition is composed of several independent **facets**, each serving a distinct layer:

| Facet               | Field(s)            | Purpose                                                         | Consumed by                         |
| ------------------- | ------------------- | --------------------------------------------------------------- | ----------------------------------- |
| Identification      | `metadata`          | Names the type within a module                                  | All                                 |
| Role                | `extends`           | What the type is, ending in one built-in role                   | Kernel runtime, analyzer, editor    |
| Structural pattern  | `topology`          | How the type is internally composed                             | Kernel execution, analyzer, editor  |
| Config schema       | `schema`            | Shape of properties instances accept, including all annotations | Kernel validation, analyzer, editor |
| Invocation contract | `inputs`, `outputs` | Parameters and return shape when invoked                        | Kernel runtime, analyzer            |
| Execution           | `controllers`       | Implementation of runtime behavior                              | Kernel execution                    |

Facets are orthogonal. Any combination is valid. A definition need not declare all facets.

---

## 1. Identification

```yaml
kind: Telo.Definition
metadata:
  name: Api # PascalCase type name, unique within the module
  module: Http # Module namespace this type belongs to
```

The fully-qualified kind name is `<module>.<name>` — e.g. `Http.Api`. Resource instances reference the type by this qualified name in their `kind` field.

`metadata.module` uses the module's kebab-case slug.

---

## 2. Role (`extends`)

`extends` says what this type is: a built-in role, an abstract or another kind. Its chain reaches exactly one role, and the kernel uses that role to determine when and how to interact with instances during the init loop, run phase, and shutdown.

```yaml
extends: Telo.Task
```

See [capabilities.md](capabilities.md) for the full specification.

### Built-in roles

| Role            | Kernel behavior                                                                                                                           |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `Telo.Operation` | The instance is called with inputs and returns a result. Other resources may reference it as a handler or step target.                   |
| `Telo.Task`     | The kernel calls `run()` and awaits it. The work is one-shot.                                                                              |
| `Telo.Service`  | Started at boot or by a target and kept running; never called.                                                                             |
| `Telo.Provider` | The instance provides values consumed by other resources. All CEL expressions referencing its outputs are fully expanded at compile time. |
| `Telo.Component` | The instance is a part of a presentation: the resource holding it places it and calls it with what the placement passes. Never a step, a boot target or a request handler. |
| `Telo.Mount`    | The instance is attached to a service at a declared prefix or path.                                                                        |
| `Telo.Sink`     | The runtime writes records to it.                                                                                                          |
| `Telo.Type`     | A pure shape, never instantiated.                                                                                                          |
| `Telo.Callable` | A function called from CEL.                                                                                                                |
| `Telo.Template` | The built-in documents such as `Telo.Definition` and `Telo.Import`. A module kind cannot extend it.                                        |

---

## 3. Structural Pattern (`topology`)

`topology` names the structural composition pattern of the type. It is an annotation consumed by the kernel's built-in execution engine (when no controller is present), by the analyzer for structural validation, and by the editor for topology-aware UI rendering.

```yaml
topology: Router
```

`topology` and the role are orthogonal — they describe different things and may be freely combined.

For the full specification of known topologies, topology role annotations (`x-telo-topology-role`), and the execution model, see [topology.md](topology.md).

---

## 4. Config Schema (`schema`)

`schema` describes the shape of properties that instances of this type may declare. It follows JSON Schema with Telo-specific extension keywords for resource semantics that JSON Schema cannot express natively.

```yaml
schema:
  type: object
  properties:
    host:
      type: string
      default: "0.0.0.0"
    port:
      type: integer
    routes:
      type: array
      items:
        type: object
        properties:
          handler:
            x-telo-ref: Telo.Operation
  required:
    - port
    - routes
```

### Extension keywords

#### `x-telo-ref`

Marks a field as a reference to another resource. The value names the kind — a role, an abstract or a concrete kind — that must be on the referenced resource's `extends:` chain.

```yaml
handler:
  x-telo-ref: Telo.Operation # must reference an operation
```

At runtime, the field value is the referenced resource rather than a plain identifier: its live instance, or — where the slot's `use` only dispatches — a handle whose every dispatch reaches the instance live at that moment. The analyzer validates that the referenced resource exists and fulfills the declared contract.

To accept several kinds, list them; `Telo.Executable` covers both operations and tasks:

```yaml
server:
  x-telo-ref: { kind: [Telo.Task, Telo.Service], use: call }
```

The structured form says what the declaring resource does with the target — `use:` — and, optionally, what the target must **return**. `outputType:` is a JSON Schema, in the same vocabulary as any node of the kind's schema (`x-telo-type`, named shapes), that the target's output contract must be assignable to:

```yaml
invoke:
  x-telo-ref:
    kind: Telo.Operation
    use: call
    outputType:
      type: object
      required: [output]
      properties:
        output: { x-telo-type: Telo.Stream }
```

A kind constraint says what a target is, never what it returns: `Telo.Operation` admits every sequence. With `outputType:`, `telo check` resolves the target's output contract the way a step's `steps.<name>.result` is typed — the target's own `outputType`, then its kind's, then the keys of its `outputs:` map — and reports `REFERENCE_OUTPUT_MISMATCH` at the slot when it definitely cannot be that shape (a closed contract without a required field, a field of another type). A target that declares no output contract gets no verdict, so the controller's own check at dispatch stays the backstop. A value that is not a schema object is `X_TELO_REF_INVALID_OUTPUT_TYPE`. With `outputTo: { slot: /verifier, member: presentation }` the target's output, null removed, must fit that member of the sibling slot's target's input contract (`CONTRACT_INPUTS_MISMATCH` at the slot), and that contract must declare the member (`CONTRACT_SLOT_INPUTS_UNDECLARED` at the target's slot), as it must every member an `inputType` on the slot says the holder passes. A misdirected `outputTo` — not `{ slot, member }`, or a pointer naming no sibling reference slot — is `X_TELO_REF_INVALID_OUTPUT_TO`, and the kernel refuses it when the kind registers (`ERR_X_TELO_REF_INVALID_OUTPUT_TO`).

#### `x-telo-scope`

Marks a field as a **scope container**. Resources declared under this field are locally scoped to the parent resource's lifetime — they are initialized before they are needed and torn down when the parent completes or is torn down.

```yaml
with:
  x-telo-scope: /steps # resources under "with" are scoped to /steps execution
```

The value is a JSON Pointer to the field whose execution the scoped resources are contained within.

#### `x-telo-topology-role`

Maps a schema field to a named structural role within the resource's topology. Required for both built-in execution (so the kernel can locate the correct fields) and for editor rendering (so the editor can generically render topology-aware UI without per-kind plugins).

```yaml
routes:
  x-telo-topology-role: entries
  items:
    properties:
      request:
        x-telo-topology-role: matcher
      handler:
        x-telo-topology-role: handler
        x-telo-ref: Telo.Operation
```

Role annotations are required whenever a `topology` is declared, regardless of whether a controller is also present. The controller replaces runtime execution but the editor and analyzer still read role annotations.

For the role names defined per topology, see [topology.md § Role Annotations](topology.md#role-annotations).

#### `x-telo-schema-from`

Derives the schema for a field dynamically from the schema of another resource's definition. The value is a reference path of the form `<refField>/$defs/<TypeName>`.

```yaml
options:
  x-telo-schema-from: backend/$defs/NodeOptions
```

The analyzer resolves the path by finding the resource referenced by the `backend` field and navigating to the `$defs/NodeOptions` sub-schema within its definition's schema. This allows option fields whose shape is determined by a user-selected backend resource to be validated correctly.

#### `x-telo-serializable`

On a slot holding a shape — an `x-telo-ref` whose `use` is `schema`, inline or `!ref`, or a JSON-Schema-valued field — `x-telo-serializable: true` says that values of that shape are stored or serialized (a queue's message type), so the shape may hold no live value type at any depth:

```yaml
messageType:
  x-telo-ref: { kind: Telo.Type, use: schema }
  x-telo-serializable: true
```

A resource naming a shape that holds a `Telo.Stream` — in a property, an item, a map value, a union branch or a named shape it reaches — is refused by `telo check` (`SCHEMA_NOT_SERIALIZABLE`, naming the path to it) and when the kernel creates it (`ERR_SCHEMA_NOT_SERIALIZABLE`).

`x-telo-serializable: multipart/form-data` says the values are sent as a multipart body (RFC 7578), one part per top-level property, so a file travels as a part of its own: a top-level byte stream (`x-telo-type: { name: Telo.Stream, of: Telo.Bytes }`), or a top-level `array` whose `items` is one, is allowed, and every other live value — at any depth below the top, or a top-level stream of anything but bytes — is refused as above, the message saying to move it to the top or declare it as the data it carries:

```yaml
inputModel:
  x-telo-ref: { kind: Telo.Type, use: schema }
  x-telo-serializable: multipart/form-data
```

The annotation anywhere else, or with any value but `true` or `multipart/form-data`, is `SERIALIZABLE_ANNOTATION_INVALID`.

#### `x-telo-path-params-for`

On a map of path variables (a named property declared `type: object`), `x-telo-path-params-for: { template, through? }` says the map fills the `{name}` placeholders of a path template held in a sibling field: `template` is a JSON Pointer to that field, `through` names the field holding it on a declaration a `!ref` there names. An unbound placeholder or unused entry is refused by `telo check` (`PATH_PARAMETER_UNBOUND`, `PATH_PARAMETER_UNUSED`) and when the kernel creates the resource (`ERR_PATH_PARAMETER_UNBOUND`, `ERR_PATH_PARAMETER_UNUSED`), in a value typed through `x-telo-value-schema-from` too. See the [path templates guide](../../docs/extend/path-templates.md).

---

## 5. Invocation Contract (`inputs`, `outputs`)

When the type is an operation, `inputs` and `outputs` declare the invocation contract as JSON Schema.

```yaml
inputs:
  type: object
  properties:
    userId: { type: string }
    includeDeleted: { type: boolean, default: false }
  required:
    - userId

outputs:
  type: object
  properties:
    user: { type: object }
    found: { type: boolean }
```

The kernel validates invocation arguments against `inputs` before calling the controller, and validates the return value against `outputs` before returning it to the caller. This catches malformed data at the boundary — particularly important when controllers wrap external APIs or LLM structured outputs, where the returned shape is not guaranteed. The analyzer additionally uses both schemas statically: `inputs` to validate call site arguments, `outputs` to validate downstream CEL expressions that access the return value.

---

## 6. CEL Evaluation Contexts (`x-telo-context`)

CEL expressions in resource instances evaluate against a variable context — a set of named values available at that point. The CEL context for a field is declared directly on that field in the schema using the `x-telo-context` annotation.

This keeps context declarations co-located with the fields they apply to. The schema is the single source of truth for everything about a field — its shape, its resource reference, its topology role, and its CEL evaluation context.

```yaml
schema:
  type: object
  properties:
    routes:
      type: array
      items:
        type: object
        properties:
          handler:
            x-telo-ref: Telo.Operation
            x-telo-context:
              type: object
              properties:
                request:
                  type: object
                  properties:
                    path: { type: string }
                    method: { type: string }
                    query: { type: object }
                    body: { type: object }
                result:
                  type: object
                  additionalProperties: true
              additionalProperties: false
```

The value of `x-telo-context` is a JSON Schema object. Its top-level properties are the variable names accessible to CEL expressions at that field's location in an instance. The annotation may appear on any field — not only invocable references, but also plain string fields that contain CEL expressions.

The analyzer validates that:

- CEL expressions at the annotated field only access variables present in the context schema (when `additionalProperties: false`).
- Resources referenced from an annotated field have `inputs` schemas compatible with the declared context.

### Context schema annotations

#### `x-telo-context-from`

Replaces a context node's properties at analysis time with values read from the **manifest instance** at the given slash-separated path. Use this to narrow an otherwise open context variable to exactly the fields declared by the resource author.

```yaml
handler:
  x-telo-context:
    type: object
    additionalProperties: false
    properties:
      request:
        # Replace this node with the contents of request.schema from the manifest instance
        x-telo-context-from: "request/schema"
        type: object
```

At analysis time the analyzer walks from the manifest item (e.g. the route object) along `request → schema` and merges the keys found there as named properties into the context node, closing it with `additionalProperties: false`. If the path resolves to nothing, the node is left open.

This is the mechanism used to make query-string typos (`request.query.nonExistentKey`) a static error when the route declares an explicit query schema.

#### `x-telo-context-ref-from`

Replaces a context node at analysis time with the **`outputSchema`** (or any sub-path) of a resource referenced by a field beside the one the context is declared on — in the same object, whether that is an array item, a nested object or the resource itself. Use this to give downstream CEL expressions precise type information about the result an invocable returns.

```yaml
response:
  type: array
  x-telo-context:
    type: object
    additionalProperties: false
    properties:
      result:
        # Replace this node with the outputSchema of the resource referenced by "handler"
        x-telo-context-ref-from: "handler/outputSchema"
        type: object
        additionalProperties: true # fallback when outputSchema is not declared
```

The value is `<refField>/<subpath>`. The analyzer resolves `refField` to the manifest value of that sibling key (expected to be a `{ kind, name }` resource reference), looks up that resource in the manifest set, and navigates `subpath` within it to find the schema to substitute. Falls back to the declared fallback schema (typically `additionalProperties: true`) when the referenced resource has no such path.

This is the mechanism that types the `result` variable in HTTP response body CEL expressions based on the `outputSchema` declared on the handler resource (e.g. `Sql.Select`).

A `subpath` of several segments may cross reference slots: past a field the referenced declaration's kind declares as a reference (`x-telo-ref`), the walk continues inside the declaration that field names, resolved in the module that wrote it. A type reference it ends on is read as the shape it names, `extends` folded. `x-telo-context-ref-from: "source/collection/model"` beside a `source` slot types the binding as a record of the model the source's collection names; inside a map of such entries, each entry is typed from its own `source`. A walk that reaches no type falls back as above.

The node keeps the nullability it declares. A binding written `type: [object, "null"]` (or `nullable: true`) beside the annotation is typed from the reference AND may be null, so every member read through it needs a guard — `message != null && message.id` — and an unguarded one is `CEL_NULLABLE_ACCESS`. The same holds for `x-telo-context-from-root` and `x-telo-context-from-ref-kind`, which replace a node the same way.

#### `x-telo-bindings-from`

Gives a kind **named CEL bindings**: an author-declared map of intermediate values, each readable by bare name inside the annotated contexts and inside the other bindings. Declare the field in the schema, then point every context that should see the names at it.

```yaml
bindings:
  type: object
  additionalProperties: true
  # The name is the interface — bindings are read bare — so constrain it.
  propertyNames:
    pattern: "^[A-Za-z_][A-Za-z0-9_]*$"
  x-telo-context:
    type: object
    x-telo-bindings-from: bindings
    properties:
      inputs: { type: object, x-telo-context-from: "inputType" }
value:
  x-telo-context:
    type: object
    x-telo-bindings-from: bindings
    properties:
      inputs: { type: object, x-telo-context-from: "inputType" }
```

The field is read from the **resource root**, not the per-scope manifest item, so contexts anchored anywhere (a decision table annotates both its rows and its `default`) resolve the same map. Every annotated context must name the same field — more than one is `BINDING_FIELD_AMBIGUOUS`.

The analyzer merges each binding name into the context, typed from its expression when that expression is a plain chain into an already-typed variable and left open otherwise, and reports:

- `BINDING_CYCLE` — a binding that reaches itself, directly or through others. Edges come from parsing each expression's root identifiers, so a binding named after another's *field* is not an edge.
- `BINDING_NAME_RESERVED` — a name the CEL environment already binds at that site (the ambient `variables` / `secrets` / `needs` / `resources` / `ports` plus whatever the contexts declare), or a CEL keyword.

The controller reaches them with `ctx.bindScope(bindings, scope)`, which returns a scope evaluating each binding **lazily and at most once**, so a binding nothing reads never runs and a binding means exactly what inlining its expression would. A name already in scope is skipped rather than shadowing it. Pass the returned scope to `expandValue` by identity — copying it (`{ ...scope }`) forces every binding at the copy.

---

## 7. Execution (`controllers`)

`controllers` lists one or more Package URL (PURL) candidates identifying the controller that implements runtime behavior for this type. The kernel selects the first candidate compatible with the current runtime.

```yaml
controllers:
  - pkg:npm/@telorun/http-server@>=0.1.0?local_path=./nodejs#http-server-api
  - pkg:cargo/telorun-http-server@>=0.1.0?local_path=./rust#http-server-api
```

**When `controllers` is present:** the controller handles all runtime execution. The topology annotation remains fully active — the editor and analyzer still use it. The controller replaces only the execution layer.

**When `controllers` is omitted:** the kernel uses the built-in execution engine for the declared topology. This is the mechanism for defining resource kinds without writing code. If no topology is declared or the topology is unknown, `controllers` is required.

For the full specification of PURL format, resolution order, entry points, and the controller module interface, see [controllers.md](controllers.md).

---

## 8. Complete Example

A definition that combines all facets:

```yaml
kind: Telo.Definition
metadata:
  name: Api
  module: Http

# Role: instances are mounted onto a Service
extends: Telo.Mount

# Structural pattern: the editor renders a route table; the analyzer validates handler refs
topology: Router

# Execution: Fastify controller overrides built-in Router dispatch
controllers:
  - pkg:npm/@telorun/http-server@>=0.1.0?local_path=./nodejs#http-server-api

# Config schema with topology role annotations and resource references
schema:
  type: object
  properties:
    routes:
      x-telo-topology-role: entries
      type: array
      items:
        type: object
        properties:
          request:
            x-telo-topology-role: matcher
            type: object
            properties:
              path: { type: string }
              method: { type: string }
          handler:
            x-telo-topology-role: handler
            x-telo-ref: Telo.Operation
            # CEL context available to the handler invocable and its inputs
            x-telo-context:
              type: object
              properties:
                request:
                  type: object
                  properties:
                    path: { type: string }
                    method: { type: string }
                    query: { type: object }
                    body: { type: object }
                result:
                  type: object
                  additionalProperties: true
              additionalProperties: false
          response:
            type: array
            items:
              type: object
              properties:
                status: { type: integer }
                when:
                  type: string
                  # CEL context for the `when` expression on each response entry
                  x-telo-context:
                    type: object
                    properties:
                      result:
                        type: object
                        additionalProperties: true
                    additionalProperties: false
                body: {}
  required:
    - routes

# Invocation contract: can be invoked with a request, returns a response
inputs:
  type: object
  properties:
    request:
      type: object
      properties:
        path: { type: string }
        method: { type: string }
        body: { type: object }

outputs:
  type: object
  properties:
    status: { type: integer }
    body: { type: object }
```

---

## 9. Facets Are Independent

Each facet is read by different consumers and may be declared independently. The table below shows valid combinations for common kind archetypes:

| Archetype                      | Role         | `topology` | `schema`               | `inputs`/`outputs` | `controllers` |
| ------------------------------ | ------------ | ---------- | ---------------------- | ------------------ | ------------- |
| Long-running service           | `Service`    | —          | ✓                      | —                  | ✓             |
| Operation                      | `Operation`  | —          | ✓                      | ✓                  | ✓             |
| Sequence job (no code)         | `Task`       | `Sequence` | ✓ with topology roles  | —                  | —             |
| HTTP API                       | `Mount`      | `Router`   | ✓ with roles + context | ✓                  | ✓             |
| Generic event router (no code) | `Operation`  | `Router`   | ✓ with topology roles  | ✓                  | —             |
| Config provider                | `Provider`   | —          | ✓                      | —                  | ✓             |

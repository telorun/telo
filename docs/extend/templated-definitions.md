---
sidebar_label: Templated Definitions
slug: /extend/templated-definitions
description: Define a new resource kind without writing a controller — compose existing kinds declaratively with a dispatch body (resources, invoke/provide/run/mount, targets, inputs, result).
---

# Templated definitions

A `Telo.Definition` does not always need a controller. When your new kind is a **composition of kinds that already exist**, you can build it entirely in YAML: declare the internal resources it wires up, and delegate its role's entry point to one of them. There is no code, the kind stays fully visual in the editor, and it remains statically analyzable.

This is the *templated* form of a definition. It is the counterpart to the controller-backed form in [Authoring a Module](./authoring-a-module.md): same `Telo.Definition` document, but instead of `controllers:` pointing at a package, a **dispatch body** describes how to assemble and run the instance.

## Templated vs. controller-backed

| Reach for a template when… | Reach for a controller when… |
|---|---|
| the behaviour is a composition of existing kinds (a SQL query, an HTTP call, a cache lookup) | you need a Node/Rust API the kernel doesn't expose yet |
| it's reusable and you want it type-safe at the manifest level | the logic is novel runtime behaviour, not a wiring of existing kinds |
| you want it editable and analyzable without shipping a package | you need imperative control the template engine can't express |

Templates are the preferred extension path whenever they fit: before writing a controller, check whether the work is a composition that belongs in a generic templated kind. `JS.Script` is deprecated and no substitute for either.

## Anatomy

A templated definition omits `controllers:` and instead supplies:

| Field | Role |
|---|---|
| `extends` | required — the role the instance fulfils (`Telo.Operation`, `Telo.Component`, `Telo.Task`, `Telo.Service`, `Telo.Provider`, `Telo.Mount`), or a `Telo.Abstract` / kind that reaches one |
| `schema` | the kind's config; `self` is typed from it |
| `inputType` / `outputType` | the invocation contract (operations and tasks) |
| `resources` | internal sub-resources instantiated per outer instance — the kinds the template composes |
| `invoke:` / `provide:` / `run:` / `mount:` | the **dispatch target** — a `!ref` to the internal resource that fulfils the role ([which key](#which-key-a-role-takes)) |
| `targets:` | tasks and services only, instead of `run:` — the internal resources the instance **starts**, in order, when it runs (`!ref` entries, inline declarations, or repeats and choices emitting them) |
| `inputs` | top-level sibling — the values passed *to* the dispatch target |
| `result` | top-level sibling — post-call mapping applied to the target's output |
| `status` / `observed` | the observed state the kind reports, and how it is derived from what its entries report ([below](#observed-state--observed)) |

The dispatch field, `inputs`, and `result` are **top-level siblings** on the definition — the same `{ name, inputs, invoke }` factoring used by `Telo.Sequence` steps.

### Which key a role takes

A body key is legal only for the role that dispatches it (`TEMPLATE_DISPATCH_ROLE_MISMATCH`), and its target must be one of the kinds that role lists for it (`REFERENCE_KIND_MISMATCH`), judged by kind as a reference slot is:

| Key | Kind's role | Dispatch target |
|---|---|---|
| `invoke:` | `Telo.Operation` | an operation |
| `invoke:` | `Telo.Component` | a component or an operation |
| `run:` | `Telo.Task`, `Telo.Service` | a task or a service |
| `targets:` | `Telo.Task`, `Telo.Service` | an operation, a task or a service |
| `provide:` | `Telo.Provider` | a provider or an operation |
| `mount:` | `Telo.Mount` | a mount |

A component is invoked as an operation is, yet an operation's `invoke:`, a provider's `provide:` and a `targets:` list refuse it: a drawn part is only ever called by what holds it.

A `Telo.Type` is a shape, never entered, so its kinds write no body key and need no controller.

A body dispatched as one role cannot also be called another way: a thing that is both a long-running service and something callers invoke is two kinds, the service and an operation holding it.

A body is not fixed text: `!for-each` turns the consumer's list or map into list items, map entries, named resources or steps, and `!if` / `!switch` choose a value, an item or a resource's kind from what the consumer wrote ([below](#repeats-and-choices-inside-a-body)).

## Operation template

Compose a `Sql.Query` into a reusable `Read` kind. Each `Read` instance owns its own query resource, delegates `invoke()` to it, and feeds it SQL built from the instance's config and the caller's inputs:

```yaml
kind: Telo.Definition
metadata:
  name: Read
extends: Telo.Operation
schema:
  type: object
  required: [connection, table]
  properties:
    connection:
      x-telo-ref: Sql.Connection
    table:
      type: string
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    properties:
      filters: { type: object, additionalProperties: true }
    required: [filters]
resources:
  - kind: Sql.Query
    metadata: { name: query }
    connection: !cel "self.connection"
invoke: !ref query
inputs:
  sql: !cel "'SELECT * FROM ' + self.table + (keys(inputs.filters).size() > 0 ? ' WHERE ' + join(keys(inputs.filters).map(k, k + ' = ?'), ' AND ') : '')"
  bindings: !cel "keys(inputs.filters).map(k, inputs.filters[k])"
```

- `resources` declares the internal `Sql.Query`, under a **literal** name. A name composed from `self` (`!cel "self.metadata.name + '-query'"`) is deprecated (`DEPRECATED_TEMPLATE_ENTRY_NAME`). Every instance of a template owns its children in a child context of its own, so two instances never collide on a literal name and a per-instance suffix buys nothing; what it costs is that a `!ref` is looked up verbatim, so a CEL-named entry is one nothing can name.
- `invoke` names it with a `!ref`, the same spelling every other reference uses. A `!ref` naming no entry is `TEMPLATE_DISPATCH_UNKNOWN`. A bare string or a `{ kind, name }` object there is the deprecated spelling: `telo check` warns `DEPRECATED_TEMPLATE_DISPATCH_FORM` and the kernel still runs it, because published modules carry it — write `!ref` instead.
- Reference slots **inside** an entry follow the same rule: `!ref` or an inline declaration, naming a sibling entry or a resource of the declaring module (`TEMPLATE_REF_UNKNOWN` otherwise).
- A reference the **instance** holds reaches an entry only through a bare `!cel "self.<path>"`, which forwards the value untouched — a single slot (`connection: !cel "self.connection"`) or a whole value holding several (`routes: !cel "self.routes"`, where each route's `handler` is a reference the instance declared). Any other expression is evaluated by CEL and yields data, so a computed value at or above a reference slot is `REF_SLOT_COMPUTED` — and `ERR_REF_SLOT_COMPUTED` at boot, refused before the body is expanded, which is what reaches you when the body belongs to a published dependency your own `telo check` says nothing about: to forward routes, declare them on the kind already shaped as the router expects rather than assembling them with `map`. The same rule holds outside a body, at a resource field the kind evaluates at creation.
- A forwarded path may **continue past a reference** (`model: !cel "self.model.schemas.list"`, or a repeat's `!cel "each.value.source.label"`). Past it, the path reads what the referenced resource was **declared with** — the fields its author wrote, and for a kind extending another with `base:`, that kind's own fields rather than the mapping onto its parent — never a member of the controller's instance. A method or property the instance holds under a declared field's name changes nothing, and a value only the controller fills in (a default it applies, a field it computes) is not there to forward. A reference the declaration holds is handed on as the live instance. `telo check` and the run read the same declaration.
- A forwarded value is **checked as the entry kind's own field**. At boot the entry receives it verbatim, so `telo check` validates what each consumer writes there exactly as it would a resource of the entry's kind: its schema (inheritance and `x-telo-schema-from` resolved), its reference slots and their `inputs:`, and the CEL inside it in the entry's contexts — `request.*` in a route's `inputs:`, `result.*` in its `returns:` — unless your kind marks the path `x-telo-eval: compile`, which evaluates it before it is forwarded. Each finding is reported on the consumer's own line (`workflows[0].returns[0].status`), under its usual code. So your kind's `schema:` declares only what it adds — titles, a field it requires that the entry does not — and never restates the entry's constraints or `x-telo-context` blocks. The one thing it must keep is every **reference slot** under the forwarded value: a reference is resolved where the consumer declared it only when your kind's schema marks the slot `x-telo-ref`. A declaration that disagrees with the entry's field is `TEMPLATE_FORWARD_INCOMPATIBLE` at your kind.
- For each consumer, `telo check` judges **every entry as that consumer instantiates it**, forwarded or not: what the consumer forwards, the entry's literals as written, its other expressions as written (typed once, by your definition's own check), and each `!ref` to a sibling as that sibling as the same consumer instantiates it. So a rule reading across entries — a layout's referrer rule resolving `/source/collection` through a sibling `source: !ref source` and on into the consumer's own collection — judges each consumer's real wiring. A finding at a place the consumer wrote is reported there; a finding at a place your body wrote is reported once, at your definition, when your own check makes the same finding there (a literal the entry's schema refuses, or a resource or referrer rule among your entries that your body alone decides — your check judges each entry as a resource of your module and each `!ref` to a sibling as that sibling), and otherwise at each consumer, naming the entry and field (`` `CrudUi.Admin` body entry `listing`, field `source`: … ``). A `self.<path>` the consumer leaves unset hands the entry nothing, as at boot. A `!ref` from the body to a resource of your own module is resolved in your module, never to a consumer's resource of the same name; when that resource is not exported a consumer's check cannot see past it, and a rule that would read through it reports that it did not run.
- `inputs` is what gets passed to the `Sql.Query`. Inside it, CEL sees both `self` and `inputs` (the caller's arguments to `Read`). The map is checked against the dispatch target's declared `inputType` like any call site: a literal that does not satisfy it is `TEMPLATE_TARGET_MISMATCH`, and a `!cel` whose type does not fit the argument — a string into an `integer`, a `self` field declared nullable into an argument that takes no null — is `CEL_TYPE_ERROR` at that argument, where it would otherwise fail at dispatch with `ERR_INPUT_INVALID`.

## Provider template

A provider composes a source kind and shapes its output. `provide()` takes no caller arguments, so the body sees only `self`. The top-level `result` maps the target's output into the shape required by the `extends`-declared abstract:

```yaml
kind: Telo.Definition
metadata:
  name: TokenProvider
extends: Auth.Credential
schema:
  type: object
  required: [secret]
  properties:
    secret: { type: string }
resources:
  - kind: Telo.Value
    metadata: { name: source }
    inputType:
      kind: Telo.JsonSchema
      schema:
        type: object
        required: [value]
        properties: { value: { type: string } }
    outputType:
      kind: Telo.JsonSchema
      schema:
        type: object
        required: [raw]
        properties: { raw: { type: string } }
    value:
      raw: !cel "inputs.value"
provide: !ref source
inputs:
  value: !cel "self.secret"
result:
  token: !cel "'bearer ' + result.raw"
```

- `provide` names the dispatch target.
- `inputs` feeds it (`self` only — no `inputs` variable for providers).
- `result` rewrites the target's output. Inside `result`, CEL sees `result`, typed from the dispatch target's `outputType`; the produced value is validated against the `outputType` of the abstract this kind `extends`.
- With no `result`, an `invoke:` or `provide:` template hands the target's answer on as it is, so the target's `outputType` has to fit the kind's — its own, or the nearest along `extends`. `telo check` reports `TEMPLATE_TARGET_MISMATCH` at `invoke` / `provide` for a member the kind requires that the target's `outputType` does not name, whether or not it allows others (declare it there, optional if the target may leave it out, or write `result:`), one the target always answers and the kind does not allow, or one of another type. A member the target declares optional, and a target whose `outputType` names no members or is absent, are left to the call, which refuses a bad answer as `ERR_OUTPUT_INVALID`.
- With no `inputs`, an `invoke:` template hands its caller's inputs to the target as they are, so the target's `inputType` has to take whatever the kind's own — or the nearest along `extends` — admits. `telo check` reports `TEMPLATE_TARGET_MISMATCH` at `invoke` for a member the kind names, optional or not, that a target with `additionalProperties: false` does not; for one the target requires that the kind does not name, or leaves optional with no `default`; and for one of another type. A target written as an `anyOf` / `oneOf` is refused only when one set of inputs the kind admits fits none of its alternatives. Write `inputs:` with the members the target takes, or dispatch to a target that takes them all. A kind with no `inputType` anywhere is not judged: it passes on whatever its caller writes, unchecked, and the target refuses a bad call as `ERR_INPUT_INVALID`.

## Mount template

A `Telo.Mount` template declares an internal mountable surface (typically an `Http.Api`) plus any handlers it needs, then names the surface with `mount:`. `modules/crud` is the canonical example — `Crud.Api` builds four SQL handlers and one `Http.Api`, all from `self`. Its list route answers with an envelope — one page of rows, the count of every match and the cursor of the next page — rather than a bare array:

```yaml
kind: Telo.Definition
metadata:
  name: Resource
extends: Telo.Mount
schema:
  type: object
  required: [connection, table]
  properties:
    connection: { x-telo-ref: Sql.Connection }
    table: { type: string }
resources:
  - kind: Self.Reader          # an internal handler kind of the same library
    metadata: { name: reader }
    connection: !cel "self.connection"
    table: !cel "self.table"
  - kind: Http.Api
    metadata: { name: api }
    routes:
      - request: { method: GET, path: / }
        handler: !ref reader
        returns:
          - status: 200
            content:
              application/json:
                body: !cel "result"   # { rows, total, next }
mount: !ref api
```

See [`modules/crud/telo.yaml`](../../modules/crud/telo.yaml) for the full CRUD surface.

## Starting several entries — `targets:`

`run:` forwards the instance's one `run()` to one entry. A kind that has more
than one thing to start — a server and the poller beside it, a schema migration
before the server that reads the table — lists them in `targets:` instead, the
template's counterpart to an Application's boot sequence:

```yaml
kind: Telo.Definition
metadata:
  name: App
extends: Telo.Service
schema: { … }
resources:
  - kind: DurableLocal.Resumer
    metadata: { name: resumer }
    workflow: !ref process
  - kind: Http.Server
    metadata: { name: server }
    listen:
      port: !cel "self.port"
    mounts: [ … ]
targets:
  - !ref resumer
  - !ref server
```

When an instance runs, each target is started in order through the kernel's
run path — traced, marked started, and holding what its own `run()` allocated
(a listening socket, a kernel hold) for as long as the instance lives. A target
that fails stops the ones after it.

A target is called with `{}`: it receives neither the instance's inputs nor the
definition's `inputs:`. It runs inside whatever encloses the instance's run — a
step's retry, a transaction, a durable region — so `telo check` holds it to that
region as it would a call written there. What a started service does later leaves
through the service's own trigger slots (a route, a schedule) and is outside it.

- Each item is `!ref <entry>` naming a `resources:` entry, an inline
  declaration of an executable or a service — created with the
  body's entries and started like one — or an `!if` / `!switch` / `!for-each`
  choosing or emitting either (see below). Anything else is
  `TEMPLATE_TARGETS_INVALID`, a name matching no entry is
  `TEMPLATE_TARGET_UNKNOWN`. An operation there is invoked once with `{}`, its
  output discarded.
- Only on a `Telo.Service` or `Telo.Task` definition
  (`TEMPLATE_DISPATCH_ROLE_MISMATCH`) — an operation, provider or mount is never
  run, so nothing would start its targets.
- Not beside `run:` (`TEMPLATE_TARGETS_WITH_RUN`); a single entry is
  `targets: [!ref <entry>]`.

Each refusal is reported by `telo check` at the definition and, for a
dependency's definition the consumer's check does not read, by the kernel when
the definition is registered (`ERR_TEMPLATE_TARGETS_WITH_RUN`, …). A module
writing `targets:` on a definition declares `requires: telo: ">=0.96.0"`.

## Observed state — `observed:`

A templated kind has no controller to call `ctx.setStatus`, so what it reports
is derived from what its entries report. Declare the shape with `status:`, as
any kind does, and map onto it with `observed:`:

```yaml
kind: Telo.Definition
metadata:
  name: Tally
extends: Telo.Task
schema: { type: object, properties: {} }
status:
  type: object
  properties:
    total: { type: integer }
resources:
  - kind: Acme.Counter          # reports `status.runs` each time it runs
    metadata: { name: counter }
run: !ref counter
observed:
  total: !cel "resources.counter.status.runs"
```

After a `Tally` named `tally` has run, `resources.tally.status.total` is the
counter's latest `runs`. An entry whose own status already has the right shape
is mapped whole: `observed: !cel "resources.counter.status"`.

- **What it reads.** `self`, and `resources` holding the body's own entries
  only — a module resource is `CEL_UNKNOWN_FIELD` there, and `inputs`,
  `result`, `request` and `clock`, which belong to a call rather than to the
  instance, are `CEL_UNKNOWN_IDENTIFIER`. Each entry is typed from its kind's
  `status:`.
- **When it is published.** Each time an entry it reads publishes a reading, and
  only once every entry it reads has one — every member of a family, and a
  family whose loop yields nothing at once, read as an empty map: an entry that
  has not reported yet publishes nothing, so a read of the kind's own status
  still says why it is missing. The value is reported as the instance's own
  `setStatus` is — it replaces the last one, stays published until teardown,
  and is held until the instance starts: a `Telo.Provider` template's until
  `init()` returns (dropped if that fails), an operation template's until its
  first invocation, a task or service template's until it runs. A computed
  integer is published as the integer `status:` declares.
- **Checked against `status:`** — statically, where the expression's type does
  not fit (`CEL_TYPE_ERROR` at `observed:`), and at run, where a value does not
  validate (`ERR_OBSERVED_STATE_INVALID`, naming the templated resource). A
  refused value fails the publication of the entry that set it off — that
  entry's `run()` or invocation, or for a provider entry the template's
  `init()`.
- **Only entries that run.** A read of an entry's status that nothing the kind
  dispatches to starts — through `targets:`, a dispatch slot, a step's
  `invoke:` or a slot that calls it — is `OBSERVED_STATE_NEVER_RUN`, unless the
  entry is a `Telo.Provider`.

`status:` and `observed:` come together on a templated kind. A templated kind
declaring `status:` — or inheriting one through `extends` — with no `observed:`
is `OBSERVED_STATE_UNREPORTED`, since nothing would ever report it; an
`observed:` with no `status:` along `extends` is `OBSERVED_STATE_UNDECLARED`.
A `Telo.Mount`, `Telo.Sink` or `Telo.Type` kind cannot declare `status:` at
all, templated or not: the kernel never dispatches one, so it never starts, and
its `status:` is `OBSERVED_STATE_UNREPORTED` whatever `observed:` says. The
kernel refuses each when the definition registers
(`ERR_OBSERVED_STATE_UNREPORTED` / `ERR_OBSERVED_STATE_UNDECLARED`), so a
dependency's kind is refused too. `observed:` on a kind with a controller, or
with no body, is a schema violation.

## Repeats and choices inside a body

A body's lists, mappings and `resources:` entries may be decided by what the
consumer wrote. `!for-each` turns a consumer's collection into list items or map
entries; `!if` and `!switch` choose a value, an item, or the kind behind a
named entry.

```yaml
resources:
  - kind: Http.Api
    metadata: { name: api }
    routes:
      - !for-each
        in: !cel "self.hooks"
        as: hook
        emit:
          - request: { path: !interpolate "/hooks/${{ hook.key }}", method: POST }
            inputs: { event: !cel "request.body", source: !cel "hook.key" }
            handler: !cel "hook.value.handler"
            returns: [{ status: 202 }]
          - request: { path: !interpolate "/hooks/${{ hook.key }}", method: GET }
            handler: !cel "hook.value.status"
            returns: [{ status: 200 }]
  - kind: SQLite.Table
    metadata: { name: records }
    columns:
      id: { type: integer, primaryKey: true }
      ...: !for-each
        in: !cel "self.fields"
        key: !cel "each.key"
        emit: { type: !cel "each.value.type" }
targets:
  - kind: Http.Server
    listen: { port: !cel "self.port" }
    mounts:
      - { path: /, mount: !cel "self.api" }
      - !if
        if: !cel "self.adminPort == self.port"
        then: { path: /admin, mount: !cel "self.admin" }
  - !if
    if: !cel "self.adminPort != self.port"
    then:
      kind: Http.Server
      listen: { port: !cel "self.adminPort" }
      mounts: [{ path: /, mount: !cel "self.admin" }]
```

- **The source** (`in:`) is a bare `self.<path>` or `<binding>.value.<path>`
  whose schema is a list or a map; the consumer writes it literally, so every
  element is known before boot. The path may continue past a reference
  (`self.api.evaluator.sources`), read off the declaration the reference names
  in the module that wrote it — a library's own declaration for an instance the
  library declares, and for one of its `resources:` inputs the declaration its
  importer supplied, the application's own or another library's export — and may
  index a map by an enclosing loop's key or a list by its index
  (`self.groups[group.key]`); a source that is neither is `REPEAT_SOURCE_INVALID`.
  A computed source is `REPEAT_COMPUTED` at the consumer's key, a map key that is
  an integer (`"2024"`) `REPEAT_NUMERIC_KEY`.
- **The binding** is `each`, or the name `as:` gives: a record of `value` (the
  element, typed from the source), `index`, and `key` for a map source only. It
  is in scope in every expression the `emit:` holds, including those the
  entry's own kind evaluates per call. A bare `<binding>.value.<path>` hands the
  consumer's value through untouched, references included, exactly as a bare
  `self.<path>` does; anything else is CEL, whose values are data. A name an
  enclosing loop, a CEL global or the emitted kind already binds is
  `BINDING_NAME_RESERVED`.
- **A forward may index by a binding.** `self.<path>[<binding>.key]` reads the
  member of a map under the element's key, `self.<path>[<binding>.index]` the
  item of a list at its index — the spelling of a family member reference — and
  the path may continue past either. It is still a bare forward: the entry is
  handed the consumer's value untouched, references included, and checked as its
  own field, and where the consumer's map has no such key or its list no such
  item the entry is handed nothing, as for an unset `self.<path>`. Any other index
  (`[self.pick]`, `[src.value]`) is CEL, so at or above a reference slot it is
  `REF_SLOT_COMPUTED`.

  ```yaml
  resources:
    - !for-each
      metadata: { name: forms }
      in: !cel "self.api.evaluator.sources"
      as: src
      emit:
        kind: Self.Form
        source: !cel "self.api.evaluator.sources[src.key]"
        fields: !cel "self.labels[src.key]"
  ```
- **Numbers read as the schema declares them.** In an expression, `self` and a
  binding's `value` hold each declared `integer` as an integer and each `number`
  as a double, whatever the consumer's YAML looked like, so `self.factor * 10`
  and `each.value.factor * 10` run as `telo check` types them; a value in a
  collection with no declared type follows the rule a pure step's literal
  `value:` does (an integral number is an integer). A bare `self.<path>` or
  `<binding>.value.<path>` handed to a field is not read this way: the entry's
  controller receives the value as the consumer wrote it.
- **What `emit:` is** depends on where the repeat stands: in a list, the items
  each element contributes (a sequence for several, in emit order per element);
  under a `...` key, the value of the one entry each element contributes, keyed
  by `key:`, at the place the `...` is written beside literal entries. Two
  elements emitting one key, or a key a literal entry holds, are
  `REPEAT_KEY_DUPLICATE` at the consumer's element.
- **A choice** is `!if` (`if:` a boolean, `then:`, optional `else:`) or `!switch`
  (`switch:` a string, integer or boolean, `cases:`, optional `default:`); a
  `!switch` with no `default:` must cover its selector's domain. Where no branch
  is chosen it contributes **nothing to its container** — no list item, no
  field or map entry, no declaration — and a field the schema requires is then
  a violation. It reads `self`, a loop's binding, a declaration a reference names
  (as written, its kind's defaults filled, in the module that wrote the
  reference, or what an importer supplied for a resource input, as for a
  repeat's source), `module.<field>` or the module's own inputs and needs. At a `resources:` entry the tag
  carries the entry's `metadata` and each branch is one unnamed declaration, so
  the entry's name is the same whatever is chosen. A value the consumer
  computes from anything its own inputs and needs do not decide before boot, or
  one read across a reference into another module's declaration (an export it
  imports), is not known before boot. Where the choice depends on it, it is
  `BRANCH_UNDECIDABLE` at the consumer's value — for a library's own resource at
  the application's `imports.<Alias>`, and for an input or a need an import
  computes once, at that import. Where it does not (`self.report &&
  variables.detailed` with `report: false`), the choice is decided, and a choice
  inside a branch not taken is not read at all.
- **Every name and expression belongs to the module that wrote it.** A
  declaration an importer supplied is read with the names, named shapes,
  variables, secrets and needs of the module it is written in, through any number of
  libraries handing it on, and each import of a library is decided by what that
  import supplies. An entry that is itself a template reads what it is handed
  the same way: `api: !cel "self.api"` hands on the consumer's own reference, and
  what the entry decides on it is decided where the consumer wrote it.
- **A presence test reads no value.** `has(self.realm.email)` and
  `'email' in self.realm` ask the same thing, whether the consumer wrote the
  key, and answer alike for a literal, a secret, any other expression, a key an
  `!if` leaves out (absent where its branch is not taken) and a key beneath one
  that is itself absent (`false`).

```yaml
resources:
  - !switch
    metadata: { name: connection }
    switch: !cel "self.database.engine"     # an `enum: [sqlite, postgres]` field
    cases:
      sqlite: { kind: SQLite.Connection, file: !cel "self.database.file" }
      postgres: { kind: Postgres.Connection, access: !cel "self.database.access" }
```

The consumer's `engine` picks the kind behind `connection`; every other entry
refers to `connection` alone. Choices outside a body, over the application's own
inputs, are the subject of [Choosing by configuration](../guides/choosing-by-configuration.md).

`telo check` checks a definition with **no consumer**: every branch, and every
`emit:` over a representative element, against the kind its position holds. A
choice over a closed domain (`enum`, `const`, boolean) is checked for
exhaustiveness and reachability at the definition; a comparison of open values
(`self.adminPort == self.port`) is decided per consumer, and two conditions
written as the same comparison, or its negation, always take matching branches —
so the `admin` server above exists exactly when the second `targets:` item is
chosen. A finding that arises only for some values says for which:
`(when self.mode is b)`, `(when 'self.adminPort == self.port' is false)`. Each
consumer then expands the body by what it wrote, and what it forwards into an
entry is checked as that entry's field, at the consumer's own path.

**At run, each instance expands the body when it initializes — by the same
expansion `telo check` runs for each consumer.** Its choices are decided from
the instance as its author wrote it — a reference crossed is read through the
declaration it names, defaults filled, never through what that resource
publishes — and from the library's own inputs; its repeats iterate the
collections it holds, in written order. What the body starts is computed from
the expanded `targets:`: an inline declaration, or one an element emits, is
created with the body's entries and started in order, one per element. An
expression an emitted item holds keeps its loop's binding wherever it is later
evaluated: in a delegated field, handed to an evaluator outside the kernel, each
read of the binding's `key`, `index` or a data member of its `value` is written in
as that element's literal, and a read of the whole binding, or of a resource or
reference it holds, is `CEL_UNKNOWN_IDENTIFIER`. An inline declaration inside an
emitted item is created once per element, named by where it is written and the element it was emitted for. What
the expansion refuses (a choice reading anything nothing before boot decides, a
computed source, an integer-like key, a `targets:` list naming no entry in this
instance) is refused together, under the codes `telo check` reports, as one
failed start. An entry of a templated kind is expanded in turn by what the body
gives it, and what its choices need of a computed import is refused at that
import too. A dependency's own declaration of another library's templated
kind is expanded the same way, its choices decided through the import's bindings,
and refused at the `imports:` entry that brings it in.

### Families — one list into N named resources

A `!for-each` at a `resources:` entry (or an `x-telo-scope` member) declares a
**family**: its tag carries the `metadata` a plain entry would, and `emit:` is one
unnamed declaration — or an `!if` / `!switch` / nested `!for-each` emitting one.
Each element of the source gets one **member**.

```yaml
resources:
  - !for-each
    metadata: { name: crons }
    in: !cel "self.jobs"
    emit:
      kind: Scheduler.Cron
      cron: !cel "each.value.cron"
      invoke: !cel "each.value.invoke"
targets:
  - !for-each
    in: !cel "self.jobs"
    emit: !ref crons[each.key]
```

- **The family is one name**: judged once, beside the body's other entries (an
  entry of the same name is `DUPLICATE_RESOURCE_NAME`). It is never exported.
- **A member is referenced by binding**: `!ref crons[each.key]` (map source) or
  `!ref crons[each.index]` (list source), one index per family depth
  (`!ref ops[table.key][op.key]`). Each binding must be a loop around the
  reference iterating the family's own source at that depth — the outermost the
  same source, a deeper one iterating the previous binding along the family's
  own path — so a member's existence is proven at the definition, never per
  consumer. `!ref crons` with no index, an index on a name that is no family, the
  wrong depth, a binding out of scope or over another source, and `key` over a
  list (or `index` over a map) are `REF_MEMBER_INVALID`. Inside a flow collection
  quote it: `{ store: !ref "stores[each.key]" }`.
- **Every element has a member**: a sequence in a family's `emit:`, and an `!if`
  there with no `else:`, are `REPEAT_EMIT_INVALID`. To drop elements, use an
  unnamed repeat at a list position instead.
- **A member's identity** is the family's name and its element's index path as
  CEL index literals — `crons['nightlyReport']`, `stores[0]`,
  `ops['users']['list']`. That is its name in the instance's registry, its
  `telo.resource.name` on spans and in kernel events, and how messages name it.
  Keyed by the element, never by its position, so adding an element leaves every
  other member's name unchanged.
- **After a reload a member keeps its name.** A rebuilt instance expands its body
  again, whether `kernel.reconcile()` replaced it or the whole kernel was
  rebuilt. Either way a member is named by its family and its element's key
  (`crons['a']`), so inserting or removing an element leaves every other member's
  name unchanged.

An indexed `!ref` outside a template body has no family to name and is
`REF_MEMBER_INVALID`.

### Step repeats

A `!for-each` in a list of steps emits steps. Unnamed, its steps run in source
order and publish no result. Named, it joins the body's step names:

```yaml
steps:
  - !for-each
    name: runs
    in: !cel "self.jobs"
    emit:
      invoke: !ref tasks[each.key]
  - !for-each
    name: totals
    in: !cel "self.jobs"
    emit:
      value: !cel "steps.runs[each.key].result.scaled"
```

`steps.runs` is a map from element key to `{ result }`, typed from the emitted
step's result — `steps.runs[each.key].result` reads the result of the step
emitted for that element. An emitted step carries no `name:` (an emitted step
naming itself, a sequence in a named repeat's `emit:`, and a nested `!for-each`
there are `REPEAT_EMIT_INVALID`): the expansion gives each one its identity
instead — `runs['nightlyReport']`, keyed by element — and a durable run journals
it under that key (`steps/runs['nightlyReport']`), so a resumed run replays each
element by its key whatever was added around it. A list source's results are a
map with int keys, which the analysis leaves open.

## A `resources:` entry is a declaration of its own kind

Write each entry exactly as you would write the same resource at the top level. Its CEL is resolved through **that kind's** annotations — its `x-telo-context` regions, its step body, its error branches — so every name the kind binds is in scope where it binds it:

```yaml
resources:
  - kind: Telo.Sequence
    metadata: { name: body }
    inputType:
      kind: Telo.JsonSchema
      schema:
        type: object
        properties: { q: { type: string } }
    steps:
      - name: rows
        invoke: !ref query
        inputs:
          bindings:
            - !cel "inputs.q"          # the SEQUENCE's own arguments
  - kind: Run.Projection
    metadata: { name: labels }
    collection: !cel "inputs.rows"
    steps:
      - name: label
        value: !cel "item.body"        # the ITERATION's element
```

An entry is checked as that resource would be: against its kind's schema, with every `!ref` — including a step's `invoke:` — naming a sibling entry or a resource of the declaring module, and no two entries under one name. A resource one entry holds can be declared inline where it is held (a route's `handler: { kind: Telo.Sequence, … }`); it is created with the rest of the body, and its own kind types its CEL and says when each expression is evaluated, exactly as if it were an entry named by `!ref`. That holds at a slot that only reads what it declares (`use: schema`), and for one an `!if` or a `!for-each` writes: a mark written inline in a chart reads `row` for each row drawn, however the entry holding the chart is evaluated. Only a shape, such as an inline `Telo.JsonSchema`, stays part of the entry it is written in. Given a `metadata.name`, it is a name of the body as an entry's is — a sibling's `!ref` and `resources.<name>` reach it, and it may share no name with an entry.

A body is not limited to one dispatch. `inputs` inside a nested body types from **that entry's own `inputType:`**, never the enclosing definition's — the template reaches its body through a mapping free to rename or narrow, so typing against the outer contract would accept names the body never receives.

Which nodes survive the template's `init()` is decided by the nested kind too: a field it marks `x-telo-eval: runtime`, or one under a CEL-bearing region, is left compiled for its own controller to evaluate. Everything else is resolved once against `self`.

## A feature of several pages — a router template

A feature with more than one screen (a list, a form that adds, one item's detail) is a templated kind that `extends: Ui.Router` and `invoke:`s one named `Ui.PageRouter` among its `resources:`. The router writes its pages in place, each with a `metadata.name` where another page or a menu links it, and links them by `!ref`, its front page included, never by the router's name or a literal `href`. An application mounts the instance under a prefix, and every link inside follows the prefix; two instances of the kind in one application each link only to their own pages, because every instance has declarations of its own.

```yaml
kind: Telo.Definition
metadata: { name: Area }
extends: Ui.Router
schema: { type: object, additionalProperties: false, properties: {} }
resources:
  - kind: Ui.PageRouter
    metadata: { name: router }
    pages:
      - kind: Ui.Page
        metadata: { name: list }
        path: /
        title: Items
        children:
          - { kind: Ui.Text, text: Items, style: title }
          - { kind: Ui.Link, text: New item, to: { kind: Ui.Navigate, href: { path: !ref form } } }
      - kind: Ui.Page
        metadata: { name: form }
        path: /new
        title: New item
        children: []
invoke: !ref router
```

A library linking its own pages by a literal address breaks under a prefix, and no check finds it. A page the library exports by name while holding it only inside the kind's body is reported unrouted when an application links it: export a `Ui.PageRouter` instance, or keep the page to itself.

## CEL scopes inside a template

| Variable | Typed from | Available in |
|---|---|---|
| `self` | this definition's `schema`, plus `self.kind` and `self.metadata` | everywhere — `resources` (at any depth), `base`, `inputs`, `result`, `observed`, and CEL in `schema` |
| `inputs` | the enclosing `inputType` at top-level `inputs:`; a nested entry's OWN `inputType` inside it | top-level `inputs` — **operations and tasks only** — and wherever the nested kind binds it |
| `result` | the dispatch target's `outputType` | top-level `result` |
| `resources` | the defining module's resources, plus this body's own entries; in `observed:`, the body's own entries alone | everywhere in the body — see below |
| whatever the nested kind binds | that kind's own annotations | inside the entry that declares it — `item` / `index` in an iteration, `request` in a route, `error` in a `catch:` |

`self` is the instance's declaration and nothing else. `self.name` is the `name` field your `schema` declares, typed as declared and absent when an optional one is left out. The resource's own name is `self.metadata.name`. Reading a field your `schema` does not declare is `CEL_UNKNOWN_FIELD`, even where the schema is open and inside `has(…)`; an `!if` / `!switch` condition and a splice's `key:` read declared fields only, too. Declare a field the body reads, `{}` when it may hold anything.

`self` may be mixed with a call-time name in one expression. A field the instance leaves out reads as its schema `default:` through `self`, read as the same literal written there would be — a `Telo.Url` or `Telo.Duration` default is the URL or duration it spells, never its text. One rule decides which defaults fill `self`, the one resource validation follows. A default fills a member the instance leaves out under `properties`; beneath each item of an `items` schema, and at a tuple position the list leaves out; beneath each item past a tuple (`additionalItems`); beneath each member `additionalProperties` describes (one no `properties` entry names and no pattern matches) or a `patternProperties` pattern matches; beneath the object when a `dependencies` schema's key is present; and under `then` when `if` passes, `else` when it fails. Each of those is reached through a `$ref` (a named shape included) or an `allOf` member, never inside `anyOf`, `oneOf`, `not`, `if` itself, `contains` or `propertyNames`; beneath a value the instance writes in part as beneath one it leaves out, and beneath a default just filled. An `if` is judged as validation judges it: on the value as filled so far — after the node's `$ref` and `allOf` defaults, before its own `properties` defaults. Where the value `if` reads is an expression evaluated only when the body runs, `if` is decided only when every value it could take gives the same answer; otherwise neither branch fills `self`. Where it is an expression evaluated when the resource is created, `telo check` judges the entry without deciding anything on what either branch would fill, since the run will know it. So a body forwarding `storage: !cel "self.storage"` hands the entry `{ size: 3, engine: wal }` when the instance writes `storage: { size: 3 }` and the schema defaults `engine`, and `telo check` judges the entry with that value.

**`resources` inside a body is the module's record with the body's own entries over it.** Every entry is readable by name from every CEL site of the body — the entries' own fields, `inputs:` and `result:` — so a step reads `resources.server.url`, or `resources.tally.status.runs` for a sibling that reports observed state, typed from the sibling's kind. A body name shadows a module resource of the same name, exactly as a body `!ref` resolves siblings first. A family is one name holding a map from element key to member reading — `string` keys for a map source, `int` keys for a list source, one map per loop of a nested family — so a repeat over the family's source reads `resources.crons[each.key].status.lastRun`, typed for string keys; an int-keyed family is left open by the analysis, like a list source's step results. A family's member identity (`crons['nightlyReport']`) is never a name in the record. Readings are fresh: a reading republished after a member runs is what the next read sees. The module rules apply unchanged: a body entry's startup (compile-eval) read of a sibling's observed state is `OBSERVED_STATE_IN_STARTUP_FIELD` unless the sibling is a `Telo.Provider` — the entry is then created after it, after every member of a family read through its index — and an entry of the body is invisible to the module's own resources (`CEL_UNKNOWN_FIELD`). Nothing starts a body's entries from the analysis's point of view, so `OBSERVED_STATE_NEVER_RUN` is not reported for a body sibling read inside the body; the definition's own `observed:` is judged against its dispatch ([above](#observed-state--observed)).

An expression reading nothing but `self` is resolved once, when the instance is created — unless it calls a function whose result differs per call (`uuidv4()`, or a deprecated clock function such as `now()`), which is always evaluated where the nested kind evaluates the field.

The analyzer validates every expression against the scope in force at its position, so a typo like `self.tabel`, `inputs.fitlers` or `item.bodyy` is a `telo check` error rather than a runtime surprise. Where a scope is open — a name the declaring kind leaves untyped — a typo below it is not decidable and is not reported.

## `extends` and `Self`

`extends` declares the [`Telo.Abstract`](../../kernel/docs/inheritance.md) this kind implements (e.g. `Auth.Credential` above). The prefix is an import alias, or **`Self`** — auto-registered to point at the declaring library's own module — when the abstract or composed kind lives in the same library. `Self.<Kind>` lets a template compose or implement a sibling kind without an import (a self-import would loop the loader), and resolves ungated, independent of `exports.kinds`. The CRUD example uses `Self.Reader` to compose its own internal handler kind.

## See also

- [Resource Definition](../../kernel/docs/resource-definition.md) — every `Telo.Definition` field and `x-telo-*` annotation, including the no-controller execution rule.
- [Inheritance](../../kernel/docs/inheritance.md) — `Telo.Abstract`, `extends`, and `Self`.
- [Authoring a Module](./authoring-a-module.md) — the controller-backed path, for behaviour a template can't express.
- [Choosing by configuration](../guides/choosing-by-configuration.md) — `!if` / `!switch` outside a body, the dimensions a condition may read and how every combination is checked.
- [Sharing Across Libraries](./library-resource-inputs.md) — `resources:` inputs and `lifecycle: shared`, for what a template's composition cannot reach.
- `modules/crud` and `modules/sql-repository` — real templated modules.

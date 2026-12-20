---
description: "Short definitions for the vocabulary the Telo documentation assumes: manifest, resource, kind, role, controller, module, reference, and the rest."
---

# Glossary

Short definitions for the vocabulary the rest of the documentation assumes.

### Manifest

A YAML file of one or more `---`-separated documents. The first is a
`Telo.Application` or `Telo.Library`; each one after it declares a resource.

### Manifest language

What a manifest is written in: a declarative language whose syntax is YAML, with
[CEL](https://github.com/google/cel-spec) embedded for expressions. It is
self-extensible and has two levels — a `Telo.Definition` declares a kind, and a
resource is an instance of one — sharing one syntax, one module system and one
type checker. Modules extend its vocabulary with new kinds; its grammar is fixed.

### Resource

One declared thing — a server, a handler, a connection. Written as a document
with a `kind:`, a `metadata.name`, and its configuration at the top level (there
is no `spec:` wrapper).

### Kind

The type of a resource, written `<Alias>.<Name>` — e.g. `Http.Server`. The
prefix is an **import alias you chose**, not a fixed namespace.

### `Telo.Definition`

The document that *declares* a kind: its JSON Schema, what it `extends`, and its
implementation — a controller, or a template composing existing kinds. Kinds are
declared in modules, never built into the kernel.

### `Telo.Abstract`

A kind that cannot be instantiated — a contract with no default implementation
(`Sql.Connection`, `Codec.Encoder`). Something else `extends` it to provide one.

### Controller

The code implementing a kind's lifecycle. Ships inside its module's artifact and
is loaded at boot. Which one to load is named by a PURL on the definition.

### Role

What a kind is at runtime — `Telo.Operation`, `Telo.Task`, `Telo.Service`,
`Telo.Provider`, `Telo.Component`, `Telo.Callable`, `Telo.Mount`, `Telo.Sink`,
`Telo.Type`. A kind
reaches exactly one through `extends:`, and it decides the one method the kernel
calls. Reference slots that name a role accept every kind reaching it.

### Module

An importable unit of kinds and resources: a `Telo.Library`, or the
`Telo.Application` at the root. Also the unit of publishing and versioning.

### `Telo.Application`

The runnable root of a manifest. The only place that reads host environment
variables, the only place with `ports:` and `targets:`, and never importable.

### `Telo.Library`

An importable unit. Has no `targets:`, cannot be run directly, and exposes only
what it lists under `exports:`.

### Import alias

The PascalCase name you bind a module to in `imports:`. It becomes the prefix for
that module's kinds (`Http.Server`) and for its exported instances
(`!ref Console.writeLine`).

### Target

An entry in an application's `targets:` list — what to start once everything has
initialized. Takes a task or a service; an operation listed there is invoked once with `{}`.

### Mount

A `Telo.Mount` resource — an HTTP router (`Http.Api`) or middleware — attached to a
server under a path prefix with the server's `mounts:` list. See
[Your first HTTP API](/learn/first-http-api).

### Step

One entry of a step body (`Telo.Sequence`'s `steps:`; `Telo.Sequence` is built in and needs no import): an `invoke`, a `value`, a
conditional, a loop, a `switch`, a `try`, a `throw`. Its result is read by later
steps as `steps.<name>.result`. See [Composing behaviour](/learn/composing-behaviour).

### Need

A typed request a module makes of whoever runs it — a database address, a
directory, a public URL — declared under `needs:` and fulfilled by an import or,
at the root, read from the environment at load. See
[Declaring a need](/learn/declaring-a-need).

### Hold

What a long-lived resource takes to keep the process alive. `Http.Server`
acquires one when it starts listening and releases it on teardown; the app exits
when the last hold is gone.

### `!ref`

The reference tag. `!ref Name` for a resource in this module, `!ref Alias.name`
for an instance an import exports. See [`!ref` and `!cel`](/learn/refs-and-cel).

### `!cel`

The expression tag. Wraps a [CEL](https://github.com/google/cel-spec) expression
evaluated against whatever is in scope at that point.

### `!interpolate`

The text tag. Literal text with `${{ expr }}` holes, always a string — the CEL
join of the text with `string(<hole>)` for each hole. See
[`!ref` and `!cel`](/learn/refs-and-cel#cel--compute-a-value).

### `!sql`

The statement tag. Shares the `!interpolate` hole grammar, but each hole becomes a
bound parameter instead of text pasted into the statement. See
[Talking to a database](/learn/talking-to-a-database#sql-binds-parameters--it-does-not-build-a-string).

### Binding

A named CEL value readable by its bare name. `Telo.Value` and `Run.Choice` take a
`bindings:` map to name intermediate values. See
[naming an intermediate value](/learn/refs-and-cel#naming-an-intermediate-value).

### Snapshot / published state

What a resource's author *configured*, read by the kernel after it initializes
and published at `resources.<name>.<field>` for other resources' CEL.

### Observed state

What a resource *learned* while running — reported by its controller and
published at `resources.<name>.status.<field>`. It exists only after the
resource has started, which is why reading it in a startup field is a static
error.

### Invocation contract

A kind's or instance's declared `inputType` / `outputType`. The kernel binds it
at construction, fills declared defaults, and validates every call — so a
contract violation is `ERR_INPUT_INVALID` / `ERR_OUTPUT_INVALID`, not corrupt
data downstream.

### `inputs` / `outputs` vs `inputType` / `outputType`

`inputs` and `outputs` are always **values**; `inputType` and `outputType` are
always **schemas**. No exceptions anywhere in Telo.

### Scope

A region where resources exist only for the duration of a run — a
`Telo.Sequence`'s `with:` block, for instance. Scoped resources are created on
entry, torn down on exit, and fresh per run.

### Init loop

The pass over every resource, in dependency order derived from the references
and from the imports and definitions each kind comes from: each resource is
created and initialized in turn. One whose dependency is only visible at
runtime is deferred and retried next pass. This is why you never declare an
ordering.

### Analyzer

The static checker behind `telo check`, the VS Code extension, and the load
phase of `telo run`. Resolves imports, validates against kind schemas, and
type-checks every CEL expression.

### Diagnostic

A static finding, with an `UPPER_SNAKE_CASE` code and a source location.
Runtime failures use `ERR_*` codes instead. Both are listed in the
[diagnostics reference](/reference/diagnostics).

### `x-telo-*` annotations

Extensions in a kind's JSON Schema that tell the tooling what a field *means* —
which kinds a reference slot accepts (`x-telo-ref`), whether a field is
evaluated (`x-telo-eval`), what CEL context is in scope (`x-telo-context`). This
is how the analyzer and the editor stay generic: they hardcode no kind.

Nearly all of them are metadata that changes no validation. `x-telo-type` is
the exception: bytes have no JSON Schema type, so the annotation itself is what
checks the slot — and because bytes always arrive by reference, an inline literal
where one is expected is a static error. A union with a byte branch must use
`anyOf`, not `oneOf`: tooling that does not know the keyword reads that branch as
matching anything, which would make the union ambiguous.

### Module artifact

A published module: `telo.yaml` plus layers for controllers and assets, each
addressed by digest. Verified against the `#sha256-` pin on the import that
named it.

### Hub

[hub.telo.run](https://hub.telo.run) — the federated index of published modules
across registries, and the authoritative reference for any kind's schema. Also
serves the MCP endpoint coding agents use.

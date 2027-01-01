---
sidebar_label: Kind Inheritance
slug: /extend/kind-inheritance
description: "Specialize any existing kind — abstract or concrete — with single inheritance. A child inherits the parent's controller, role, and schema, and maps the parent's config through a base: construction mapping."
---

# Kind inheritance

`extends: X` on a `Telo.Definition` says "this kind is an X", everywhere X is
accepted, transitively. X can be **any** kind: a built-in role
(`Telo.Operation`, `Telo.Task`, `Telo.Service`, …), a `Telo.Abstract`, or a
**concrete kind** with a real controller. This is ordinary single inheritance:
the child reuses the parent's controller and behavior while presenting a
friendlier schema and preset config.

The motivating case: an API client that *is*, for every runtime and type purpose,
a preconfigured `http-client` `Client` — so it drops into anything that
expects a `Client`, and any operation that expects one can point at it.

## What a child inherits

A child that `extends` a concrete kind and declares **no** own `controllers:` /
template body inherits, by delegation:

- **The controller.** A resource of the child is **one instance**, created by
  the controller of the nearest ancestor that has one, in the context that owns
  the resource. Without `base:` that controller receives the resource itself, so
  everything the consumer wrote in it — a step's `invoke: !ref`, a `variables`
  read, a `with:` scope — resolves in the consumer's module, exactly as for a
  resource of the ancestor. With [`base:`](#base--the-super-mapping), it receives
  the configuration the mapping builds. Each part of the definition chain
  resolves in the module that wrote it: a `base:`, `inputs:` or `result:` mapping
  and a template body run in the scope of the module holding them (a `!ref` a
  mapping writes names that module's resource), and the controller's own files
  (`ctx.resolveControllerFile`, `ctx.resolveNativeFile`,
  `ctx.resolveControllerBrowserEntry`) are those of the module that declares the
  controller. The instance duck-types as its ancestor (it has the `Client`'s
  `.snapshot()`), so consumers and reference injection need no awareness of the
  subclass.
- **The role — immutably.** A kind's role is the nearest role along its
  `extends:` chain, and it cannot change further down. A chain reaching no role is
  `KIND_ROLE_MISSING`. The roles are a closed set; a module kind cannot extend
  `Telo.Executable` or `Telo.Template` (`EXTENDS_NOT_DECLARABLE`).
- **The schema.** With `base:` present, the child's author-facing schema is its
  **own** schema — the parent's config fields become internal, set solely through
  `base:`, so the child genuinely narrows. One thing of the parent's stays in
  force: what its root `x-telo-context` says of the roots it does not declare
  ([`"*"` or a barrier](./referrer-typed-bindings.md)), since the child stands
  wherever the parent does. Without `base:`, the child's schema is
  `merge(parent, own)` — a pure additive extension exposing the parent's config
  fields plus its own. A merge-form child forwards its **whole** config as the
  parent's, so a parent that closes its schema (`additionalProperties: false`)
  cannot accept an added field; declaring one is
  `EXTENDS_CLOSED_PARENT_ADDS_FIELD`, and the fix is a `base:` mapping.
- **The rule behind every item here.** A declaration always means what its
  author wrote; everything derived along `extends` is answered by the
  effective-kind query on the definition registry, and nothing writes a derived
  value over a declaration. A reader that interprets an instance uses the
  effective answer; a reader that judges the declaration uses the authored
  document.
- **Schema projections — by replacement, nearest declarer.** A merge-form child
  inherits its ancestors' `x-telo-schema-projection` / `-from`: the nearest
  declarer wins, and a child declaring either form replaces what it would
  inherit. The walk stops at a `base:` hop, since that child's schema is its
  own — such a kind declares its own projection.
- **The rules — by addition**, with a controller of its own or without one.
  Without `base:`, the child is judged by its
  ancestors' [resource rules](./resource-rules.md#inheritance) and
  [referrer rules](./referrer-rules.md#inheritance) as well as its own, and may
  add rules but never remove or replace one: a code it inherits is refused at the
  child. With `base:` it inherits none, since its schema is its own.
- **The published reading.** `resources.<child>` is the parent instance's
  `snapshot()`. Without `base:`, the fields the child declares **that the parent
  did not** are published over it, so a field the parent has never heard of reads
  back as `resources.<child>.<field>`. A *redeclared* inherited field is not:
  narrowing a field's schema (a description, a pattern, a widget hint) says
  nothing about publication, and the parent's `snapshot()` stays the sole
  authority on what a parent instance publishes — including its normalizations,
  its deliberate omissions and its redactions. Two values are withheld even for
  an own field, because neither is a reading: one whose slot is `x-telo-eval:
  runtime` (still an unevaluated expression when the reading is taken) and one
  holding a live resource instance. With `base:` the reading is the parent's
  alone — there the child's fields are construction inputs consumed by the
  mapping and do not exist on the instance.
- **The invocation contract — by replacement, not merge.** `inputType` /
  `outputType` resolve to the **nearest declaration** along the chain: declare
  neither and the child presents its ancestor's signature unchanged; declare one
  and it *fully replaces* the ancestor's. Config merges because construction is
  additive; a call signature is not — merging a child's required inputs into its
  parent's would produce a union no caller could satisfy.
- **The errors it throws — by replacement, not merge.** `throws:` resolves to
  the nearest declaration along the chain, the child first: a child declaring
  none throws what its ancestor declares, and one declaring a block replaces the
  ancestor's. An `inherit: true` block reads what the controller receives — the
  resource as written, or what `base:` builds from it, a verbatim
  `self.<path>` standing for what the resource holds there — so a mapping
  invoking a throwing target presents that target's codes, and one forwarding
  `steps: !cel "self.steps"` presents the consumer's. A mapping computing what
  it drives makes the union unbounded.

A child is **Liskov-substitutable** for every ancestor at any `!ref` slot,
transitively — a `GithubClient` satisfies any slot typed
`x-telo-ref: Http.Client`. Replacing the contract does not change that: `extends`
decides which slots accept a resource, and never carries the dispatch contract.
What a replaced contract does affect is *wiring*, per slot — see
[Presenting your own signature](#presenting-your-own-signature).

## Presenting your own signature

A child that inherits a controller may present a different call signature by
declaring its own contract **plus the mapping that bridges it back**:

| declared     | required mapping | what it does                                   |
| ------------ | ---------------- | ---------------------------------------------- |
| `inputType`  | `inputs:`        | turns the child's signature into the parent's call |
| `outputType` | `result:`        | turns the parent's result into the child's        |

The mapping is not optional. The inherited controller understands only the shape
it was written for, so a declaration without one would never be applied —
`telo check` reports `CONTRACT_MISSING_MAPPING`.

```yaml
kind: Telo.Definition
metadata: { name: RepoStars }
extends: Http.Request
schema:
  type: object
  required: [client]
  properties:
    client: { x-telo-ref: Http.Client }  # re-declared to expose it; forwarded below
base:
  client: !cel "self.client"
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [owner, repo]
    properties:
      owner: { type: string }
      repo: { type: string }
outputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [stars]
    properties: { stars: { type: integer } }
inputs:
  url: !cel "'/repos/' + inputs.owner + '/' + inputs.repo"
  method: GET
result:
  stars: !cel "result.body.stargazers_count"
```

One dispatch now checks four boundaries where none were checked before: the
child's inputs, the mapped values against the parent's contract, the parent's
result, and the mapped result against the child's `outputType`.

`RepoStars` stays wired wherever `Http.Request` is. Where the wiring rule bites is a
slot whose consumer builds the arguments itself from the slot's declared kind
alone — it would send the parent's shape to something that accepts the child's,
so `telo check` rejects it (`CONTRACT_SLOT_INPUTS_UNSATISFIABLE`). At a slot that
takes a paired author `inputs:` — a `Telo.Sequence` step, an inline target step —
the author supplies the arguments and the call site is checked instead.

## `base:` — the super mapping

`base:` is the "`super(...)`" of Telo. It is a top-level sibling on the
definition: an object of CEL expressions over `self` (typed from the child's own
schema), evaluated once to build the config passed to the inherited controller.
It mirrors the existing `inputs:` / `result:` top-level-sibling factoring.

`self` holds the fields this kind declares, plus `self.kind` and `self.metadata`: `self.name` is the child's own `name` field, never one only the parent declares, and the resource's name is `self.metadata.name`. Reading a field the child does not declare is `CEL_UNKNOWN_FIELD`. A templated parent reads as its own `self.name` what `base:` maps into `name`.

`base:` runs once, at creation, and sees only `self` — never a call's `inputs`. What varies per call is mapped by `inputs:` / `result:` (see [Presenting your own signature](#presenting-your-own-signature)).

```yaml
kind: Telo.Definition
metadata: { name: GithubClient }
extends: Http.Client              # concrete parent; its role (Telo.Provider) is inherited
schema:
  type: object
  required: [token]
  properties:
    token: { type: string }       # with base:, this IS the author surface
base:                             # the base kind's config, derived from self
  baseUrl: https://api.github.com
  headers:
    Authorization: !cel "'Bearer ' + self.token"
    Accept: application/vnd.github+json
```

`base:` constructs the parent's config **once**. How that config then *behaves* is
the parent controller's contract: fixed for kinds that consume config in
`create()` (like `Http.Client`), or baked defaults the controller re-layers per
call (like `Http.Request`, whose `inputs` a caller can still override).

**An absent field stays absent through every level.** A `base:` entry that forwards
a field its author left out (`accessToken: !cel "self.accessToken"`) contributes
no key to the parent's config, so a parent whose own `base:` asks
`has(self.accessToken)` sees `false` however many levels of `base:` lie between.
When an expression in a `base:` mapping fails, the error names the definition and
field that wrote it — `in base.headers of GoogleAuth.GoogleClient (<source>)` —
not only the resource being created.

**A step body `base:` builds keeps its `value:` expressions.** When `base:`
writes the parent's step body (`Telo.Sequence`'s `steps:`), an expression inside a
step's `value:` is not evaluated at creation: the parent receives it as an
expression reading this instance's `self` and evaluates it when the step runs.
So a number `self` supplies stays what its field declares — `value: !cel
"self.ratio"` over `ratio: 3` declared `type: number` is the double 3 — while a
number written in the step is read as written (`value: 3` is an int). If it
fails when the step runs, the error names its field the same way.

**An inline declaration in `base:` is a resource of each instance.** At a
reference slot, a mapping may write a declaration in place, as a resource does —
in a list, inside another declaration, or at a step's `invoke:`:

```yaml
kind: Telo.Definition
metadata: { name: GithubReport }
extends: Http.Request
schema:
  type: object
  required: [token]
  properties: { token: { type: string } }
base:
  client: { kind: Self.GithubClient, token: !cel "self.token" }
  inputs: { url: /user }
```

Each resource of the kind gets its own: created before the configuration that
holds it and torn down after it, in the module that wrote the mapping, reading
what an entry of a [template body](./templated-definitions.md) reads — `self`,
that module's `resources` and imports, and whatever the slots it stands in bind.
`telo check` judges it at the mapping. Give it a `metadata.name` only where
another declaration of the same mapping refers to it (`!ref <name>`). A chart, a
mark or a page part is one too: its expressions read what is bound where it
stands, and a plain `self.<path>` hands on what the author wrote. Only a data
shape stays where it is written. `base:`
takes no `!if`, `!switch` or `!for-each`; a kind whose parts vary is a template.

**A base-form child's own fields are compile-eval, without annotation.** They are
construction inputs and nothing else — no controller ever sees them, `base:`
reads them once at creation — so an expression written at one is evaluated there,
against the startup scope (`variables`, `secrets`, `ports`, `needs`, `module`, and the
resources already published). That is the same posture `Telo.Provider` takes for
the same reason, and it is why such a field needs no `x-telo-eval: compile`. The
consequences are the ones compile-eval always has: the expression is
type-checked at `telo check`, and a read of observed state (`resources.x.status.…`)
is `OBSERVED_STATE_IN_STARTUP_FIELD`, because nothing has run yet. A field the
child annotates `x-telo-eval: runtime` still wins, for exactly its own subtree:
the fields beside it reach the mapping evaluated.

**A definition may not declare `base:` and a body.** `base:` is read only on the
inherited-controller path, and `resources:` / `controllers:` / a dispatch slot
selects the template path instead — where `base:` is never evaluated. Declaring
both is `BASE_WITH_TEMPLATE_BODY` at `telo check` and `ERR_BASE_WITH_TEMPLATE_BODY`
at the kernel. A kind that stands up children of its own is a
[template](./templated-definitions.md); one that reshapes an existing
controller's config is this.

> **Forwarding a reference field.** When `base:` forwards a reference the child
> holds (e.g. `client: !cel "self.client"`), write it as a **bare** `self.<field>`
> access — nothing more. By the time `base:` runs, that field is a **live resource
> instance**, and a live instance cannot flow through a CEL expression (CEL's type
> checker rejects it). So `!cel "self.enabled ? self.client : null"`,
> `!cel "[self.client]"`, or any wrapping of the reference will fail. Keep
> reference forwarding and value-building CEL in separate `base:` fields — the same
> rule that governs `self`-derived references in a templated `resources:` body.
> A bare path may go on past the reference (`!cel "self.client.baseUrl"`): it
> reads what that resource was declared with, never a member of its controller's
> instance — in `base:`, `inputs:` and `result:` alike.

## Worked example — a GitHub client library

A small library that exposes a `GithubClient` plus one wrapped operation:

```yaml
kind: Telo.Library
metadata:
  name: Github
  namespace: acme
  version: 0.1.0
imports:
  Http: oci://ghcr.io/telorun/http-client@<version>
exports:
  kinds:
    - GithubClient
    - SearchRepos
---
kind: Telo.Definition
metadata: { name: GithubClient }
extends: Http.Client
schema:
  type: object
  required: [token]
  properties:
    token: { type: string }
base:
  baseUrl: https://api.github.com
  headers:
    Authorization: !cel "'Bearer ' + self.token"
    Accept: application/vnd.github+json
---
# An operation that inherits Http.Request's controller. base: builds the parent
# request from THIS instance's config; the request fields are computed from `q`.
kind: Telo.Definition
metadata: { name: SearchRepos }
extends: Http.Request
schema:
  type: object
  required: [client, q]
  properties:
    client: { x-telo-ref: Http.Client }  # re-declared to expose it; forwarded below
    q: { type: string }
base:
  client: !cel "self.client"
  inputs:
    url: /search/repositories
    method: GET
    query:
      q: !cel "self.q"
```

Consuming it — the client is constructed from `{ token }`, and because it *is* a
`Client`, both the wrapped `SearchRepos` and a raw `Http.Request` can point at it:

```yaml
kind: Telo.Application
metadata:
  name: GithubDemo
  version: 1.0.0
imports:
  Gh: oci://ghcr.io/acme/github@0.1.0
  Http: oci://ghcr.io/telorun/http-client@<version>
secrets:
  ghToken: { env: GITHUB_TOKEN, type: string }
targets:
  - invoke: !ref topRepos
  - invoke: !ref rateLimit
---
kind: Gh.GithubClient
metadata: { name: api }
token: !cel "secrets.ghToken"
---
kind: Gh.SearchRepos                # a wrapped operation
metadata: { name: topRepos }
client: !ref api                    # GithubClient into the inherited Http.Client slot
q: "stars:>10000"
---
kind: Http.Request                  # the escape hatch: a raw request for an unwrapped endpoint
metadata: { name: rateLimit }
client: !ref api                    # same GithubClient, straight into Http.Request's client slot
inputs:
  url: /rate_limit
  method: GET
```

At runtime both instances are native instances of their parents: `api` runs
`http-client`'s `Client` controller (from its `base:`-mapped config) and `topRepos`
runs the `Request` controller. Because `api` *is* a `Client`, it drops into every
`client` slot with no special handling.

## Inheritance vs. templated composition

Both let you define a kind without writing a controller — pick by intent:

| | Kind inheritance (`extends` + `base:`) | [Templated composition](./templated-definitions.md) |
| --- | --- | --- |
| Identity | The instance **is** the parent (duck-types as it, `.snapshot()` etc.) | The instance wraps internal children and forwards a dispatch method |
| Reuse | One parent controller, preset via `base:` | Several existing kinds wired together |
| Substitutable at a parent's `!ref` slot | Yes, transitively | No — it is its own kind |
| Config | `base:` maps `self` onto the parent's config once | Internal `resources:` bodies are `self`-only |

Reach for **inheritance** when your kind is one existing kind, specialized. Reach
for **templated composition** when it is an assembly of several.

## `Telo.Abstract`

`Telo.Abstract` is the **non-instantiable** base: it uniquely means *no
default implementation — must be extended*. Use it for a contract with no default
implementation (`Sql.Connection`, `Codec.Encoder`, `Ai.Model`, …); use plain
`extends` of a concrete kind when you want to reuse an existing controller.
An abstract reaches a role like any kind (`extends: Telo.Provider` on a connection
contract, say).

## Sharing a schema without sharing a role

Kinds of different roles never share a parent. They share a schema through a named
shape: a `Telo.JsonSchema` both reference. A `Telo.Abstract` that extends no role
cannot stand in for one: it reaches no role, and neither does a kind extending it,
so each is `KIND_ROLE_MISSING`, the child's message naming where its chain ends. A queue's background worker (a service)
and its one-shot drain (a task) take the same delivery rules this way, and every
annotation in the shape — reference slots, zones, contexts, evaluation marks — is
read through it exactly as when written in place.

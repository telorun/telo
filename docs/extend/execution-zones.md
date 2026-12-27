---
sidebar_label: Execution Zones
slug: /extend/execution-zones
description: "Declare that a resource must be reached through another resource's body — a transaction, a durable run, a batch — and have telo check say so before the path ever executes."
---

# Execution zones

Some resources only make sense **inside** another resource's body. A SQL
statement bound to a transaction has to be reached through that transaction; a
durable step that can park has to be reached through the run that owns its
journal. Until now that requirement was discoverable only by running the path —
possibly on a rare branch, possibly in production — even though the whole answer
is in the manifest.

An **execution zone** makes it declarable. Two schema annotations, and `telo
check` reports a statement wired onto a path that reaches it outside any
transaction before the route is ever exercised.

The runtime contract is normative in
[`kernel/specs/execution-zones.md`](../../kernel/specs/execution-zones.md);
this page is the authoring guide.

## The shape

A zone is **identified by the kind that provides it**. There is no new kind, no
capability, nothing instantiated — and the providing side never names a zone,
because the zone a slot provides *is* the declaring kind. Only the requiring
side writes a name, through the same alias-qualified grammar `extends` and
`x-telo-ref` use, so a misspelling is a resolution failure rather than a
silently unenforced constraint.

```yaml
# The provider: dispatching through `steps` establishes this kind's zone.
kind: Telo.Definition
metadata:
  name: Transaction
extends: Telo.Operation
schema:
  properties:
    connection:
      x-telo-ref: { kind: Self.Connection, use: dependency }
    steps:
      x-telo-ref: { kind: Telo.Executable, use: call }
      x-telo-provides-zone: /connection   # ← correlation key, not the zone
---
# The requirer: must be reached through such a zone.
kind: Telo.Definition
metadata:
  name: Command
extends: Telo.Operation
schema:
  properties:
    transaction:
      x-telo-ref: { kind: Self.Transaction, use: dependency }
      x-telo-requires-zone:
        zone: Self.Transaction
        key: [/connection, /transaction/connection]
        reason: the statement would execute outside any transaction
```

Note what the `transaction:` slot is: a `dependency`, not a call. Control never
transfers through it. What it carries is the *requirement*.

### `x-telo-provides-zone: true | <pointer> | { key?, …attributes }`

On a body slot. The value is the **correlation key**, never the zone: `true`
establishes the zone uncorrelated, and a self-relative JSON pointer names the
kind's own field whose resolved reference the zone carries as its correlation
payload.
A field holding a library's resource input correlates on the declaration the
importer supplied for it, so a transaction a library opens on a connection it
was lent discharges a requirement on the importer's own connection.

The object form carries that pointer as `key` beside the zone's **attributes**
— see [Zones that constrain their contents](#zones-that-constrain-their-contents).

### `x-telo-requires-zone`

On a resource's field, **or at your kind's schema root**. The string form
(`x-telo-requires-zone: Self.Batch`) names the zone kind and asserts nothing
else. The object form names it as `zone`, or leaves it out and names
`attributes` instead — *any* zone keyed on the target that declares them (below).
It adds:

- **`key`** — one self-relative JSON pointer or an ordered list tried in order,
  first hit winning. A pointer may traverse a `!ref` into the referenced
  resource's own field. When nothing resolves the requirement discharges
  *uncorrelated* — any zone of the right kind satisfies it.
- **`reason`** — optional; the runtime consequence, quoted after the path in
  diagnostics.
- **`attributes`** — the attributes (below) the satisfying zone must declare;
  required when `zone` is left out.

**Field or root?** A field requirement applies only when that field is set —
`Sql.Command.transaction` means "*when you name a transaction, one must be
open*". A root requirement is unconditional: every instance of the kind needs
it. Put it at the root when your kind only makes sense inside a region at all,
because attaching such a requirement to some arbitrary field would read
"…when you set this option".

**`attributes` asks what the zone guarantees, not merely what kind it is.** A
kind can extend the abstract you require — passing every kind check — while its
body omits the attribute you actually depend on. `Durable.Sleep` requires
`Durable.Run` *with `replayed`*, because a workflow kind whose body does not
declare that is a region nothing replays, and parking inside it parks against
nothing.

**Ask for what you depend on, not for whose region it is.** An outbox enqueue
needs its message written in the same database transaction as the change it
announces; it does not care whether a `Sql.Transaction` opened that transaction
or a store's own change did. So `QueueSql.TransactionalEnqueue` requires no kind at all:

```yaml
x-telo-requires-zone:
  key: /queue/connection
  attributes: [atomic]
  reason: the message would be stored apart from the data written in the same transaction
```

Any zone keyed on the queue's connection whose slot declares `atomic` satisfies
it — a transaction, or a store's change whose zone reaches that connection
through [enlistment](#a-zone-keyed-on-a-store-reaches-its-connection).

## A zone keyed on a store reaches its connection

A module that is generic over a store keys its zone on the store — it holds a
store, never the connection behind it, and must not name one. A handler running
inside that zone writes on a connection. `x-telo-zone-enlists`, at a kind's
schema root, joins the two: a zone keyed on an instance of the kind is also
keyed on each resource the pointers reach from that instance.

```yaml
kind: Telo.Definition
metadata: { name: Store }
schema:
  type: object
  x-telo-zone-enlists: /connection
  properties:
    connection: { x-telo-ref: { kind: Sql.Connection, use: dependency } }
```

A zone the generic module provides with `key: /manager/store` is then keyed on
the store and on its connection, so a statement or an enqueue on that connection
inside the zone joins it, and both commit or roll back with the change.

- The value is one self-relative pointer or an ordered list; every pointer that
  resolves is enlisted.
- Its first hop must be a reference property of your kind. A pointer may then
  cross that reference into the referenced resource's own field, resolved where
  it was written; it never crosses a need.
- It is transitive: what an enlisted resource's kind enlists is enlisted too,
  each resource once.
- A child extending your kind without `base:` inherits it; a `base:` child
  declares its own.

At runtime the zone's entry carries every handle it is keyed on, in order, and
`zonesFor(instance)` answers a zone whenever the instance is among them.

A store that opens its own transaction for such a zone must bind it on the
connection: a statement on a connection that an `atomic` zone is keyed on, when
nothing opened a transaction of that zone there, is refused
(`ERR_SQL_ZONE_FOREIGN`) rather than run outside it.

## Why a key is a list

`connection:` is optional on `Sql.Query` / `Command` / `Selection`, and the
idiomatic statement omits it, letting the controller derive one from the
transaction it names:

```ts
resolveSqlConnection(connection) ?? transaction?.getConnection()
```

A single `key: /connection` would resolve to nothing in exactly that common
shape, leaving correlation undefined where it matters most. The list
`[/connection, /transaction/connection]` is the manifest-level transcription of
that `??`. Traversal is mechanical — read field, resolve reference, read field —
so the analyzer names no kind; what derivation exists is declared by the author
who owns the controller.

A traversing pointer may only reach into a kind **the declaring module owns**
(`Sql.Command` may read `Sql.Transaction.connection` because one author owns
both). Naming a field of another module's kind is `ZONE_PROVIDER_UNRESOLVED`:
that is the one shape where the annotation would depend on a field name its
author cannot keep true.

## What the checker does with it

Zone semantics are a **projection of `use`** — the typed reference graph already
says, for every edge, when control reaches the target relative to the declaring
resource's own invocation, and zones read that one fact:

| `use` | what happens to a requirement crossing it |
| --- | --- |
| `call` | propagates callee → caller; a providing slot discharges it |
| `detached`, `trigger.inbound` | **error** — the runtime *guarantees* a fresh context, so it can never be satisfied |
| `trigger.consumer` | **warning** — the drain site decides where the dispatch runs |
| `dependency`, `schema` | no edge; requirements neither enter nor leave |

Two more rules matter in practice. A **case map** resolves per instance, so a
`Cache.View` under the default `revalidate: sync` is a plain `call` and a
requirement travels straight through it. A **set** like `[call, detached]` says
several relations hold at once — the controller really does detach on some
dispatch — so the requirement is violated on that path and it **errors**;
propagation, separately, needs *every* member that dispatches to be `call`
(`dependency` beside it says nothing about when the target runs). And nothing encloses
an Application's `targets:`, so an open requirement arriving at boot errors
there.

A **templated** instance calls what its body dispatches: the entry its `invoke:`,
`run:` or `provide:` names, and every entry its `targets:` start. Each is inside
whatever encloses the instance's run. A service is no exception — its start is
awaited there, and the work it does later leaves through its own `trigger.*` slots.

The check **under-approximates on purpose**: an edge whose `use` cannot be
decided neither propagates nor terminates, it warns. The runtime is the
enforcement; static analysis moves the failure earlier for the paths it can see.

## Diagnostics

- **`ZONE_REQUIREMENT_UNSATISFIED`** (error) — the requirement reached an edge
  that provably clears the zone, or reached boot. Names the requiring resource,
  the wanted zone and its correlation target, the propagation path, and the
  author's `reason`.
- **`ZONE_REQUIREMENT_DEFERRED`** (warning) — genuinely undecidable: a
  `trigger.consumer` edge (a consumer may drain the value *inside* the zone), an
  unresolvable case-map selector, or an edge with no declared `use`. The message
  says which. Note the discriminator against the error above: an edge is
  undecidable only when the target *might* be in a zone, never when a guaranteed
  fresh context is among the ways it is dispatched.
- **`ZONE_EXPORT_UNSATISFIABLE`** (error) — a library exports a resource whose
  open requirement correlates on something it neither exports nor takes as a
  resource input, so no importer can satisfy it. Raised at the library's own
  check, the one desk where it is fixable.
- **`ZONE_PROVIDER_UNRESOLVED`** (error) — the zone name resolves to no kind.
- **`ZONE_ANNOTATION_INVALID`** (error) — an annotation neither half can read: a
  `provides` value that is not `true` or a pointer, a `requires` object naming
  neither a `zone` nor any `attributes`, a correlation key that is not a
  self-relative JSON Pointer, or an `x-telo-zone-enlists` that is not at the
  schema root, is not pointers, or starts at a field that is no reference. A
  kind registering one is refused at start (`ERR_ZONE_ANNOTATION_INVALID`), a
  dependency's included. These
  are reported rather than tolerated because the two annotations fail in
  opposite directions — an unreadable requirement is silently unenforced, an
  unreadable provision invents failures — and a bare-name key would be read by
  the runtime but skipped by the checker, so the two would disagree about what
  the manifest means.
- **`ZONE_ATTRIBUTE_UNKNOWN`** (error) — an attribute name outside the closed
  vocabulary. Lists the valid names and suggests a spelling, rather than leaving
  a typo to read as an attribute nothing enforces.
- **`ZONE_ATTRIBUTE_INCOMPLETE`** (error) — an attribute declared without one its
  entry `requires:` (`atomic` without `noSuspend`, `replayed` without `repeated`).
- **`ZONE_ATTRIBUTE_VIOLATED`** (error) — a call to a kind violating an attribute
  inside a region declaring it; for `repeated`, a call under a retry or a
  redelivery that no stable key or guard clears, and that a retry placed
  directly on it does not accept through the codes its kind marks `retryable: true`
  ([Repeat safety](./repeat-safety.md)).

All of these are **entry-module-scoped**: a published dependency's annotations
are not the consumer's to fix.

## Zones that constrain their contents

Some bodies must forbid what a *requirement* cannot express. A requirement says
"I must be inside a zone of kind X" — a statement about ancestry. What a
transaction needs to say is different in kind: *whatever runs inside me must not
park*, because the connection it holds cannot outlive this process. That is a
statement about contents, and no requirement spells it.

So a providing slot may declare **attributes** — a closed vocabulary shipped as
data under `sdk/zone-attributes/`, which both kernels read identically:

```yaml
steps:
  x-telo-ref: { kind: Telo.Executable, use: call }
  x-telo-provides-zone:
    key: /connection
    atomic: >-
      a rollback discards these writes, so a consumer that recorded them
      individually would be holding records of work the database erased
    noSuspend: >-
      the transaction holds this connection open, and a body that parked here
      would resume in a process where neither it nor the transaction exists
```

| Attribute     | Declare it when                                                                          |
| ------------- | ----------------------------------------------------------------------------------------- |
| `atomic`      | failure discards everything inside together. Requires `noSuspend`.                          |
| `idempotent`  | re-executing the region after a completed execution is observably a no-op; a failed execution may run again. |
| `noSuspend`   | the region holds something bounded that cannot outlive this process.                        |
| `repeated`    | execution inside may run again after an earlier execution may already have taken effect.    |
| `replayed`    | execution inside may be re-run from a record of a previous one. Requires `repeated`.        |

**The value is your reason, not `true`.** Whatever refuses on your attribute
quotes that sentence at the author, so write the consequence rather than the
condition — "the lease lapses unrenewed while the run sleeps, so another holder
may already be running" beats "leases cannot suspend". This is also what keeps
the vocabulary small: `noSuspend` is worn by a transaction, a lease, a claim and
later a deadline scope — four providers, four reasons, one name.

**`repeated` states a fact, not a guarantee.** The other attributes promise
something a violating kind breaks however it is configured. What runs inside a
`repeated` slot may run again, and a call can be made safe against that, so its
violation is discharged by a stable key at a marked input or by a nested
`idempotent` slot, and a retry directly on a kind whose codes are marked
`retryable: true` repeats only the failures that prove nothing took effect. `replayed` requires `repeated`: the step in flight at a crash
has no record and runs again. Declaring `replayed` alone is
`ZONE_ATTRIBUTE_INCOMPLETE`. See [Repeat safety](./repeat-safety.md).

**The vocabulary is closed on purpose.** Every attribute exists to be branched
on, and a module cannot contribute an analyzer pass — so a third-party attribute
would get a runtime reader and no static check, which is exactly the half that
does not catch the failures worth catching. Adding one is a data file plus a
core reader.

Reading them back at runtime is `ctx.zoneAttributes()`:

```ts
const held = this.ctx.zoneAttributes(invokeCtx).find((z) => z.attributes.noSuspend);
if (held) {
  throw new InvokeError(
    "ERR_DURABLE_SUSPEND_FORBIDDEN",
    `cannot park inside ${held.kind}: ${held.attributes.noSuspend}`,
  );
}
```

Note what the kernel does NOT do: it never branches on a name. It resolves the
declaring kind's schema — the one place that lookup is already available — and
hands the values over uninterpreted, exactly as `readRefSlot` returns `use`.

### Saying you cannot honour one

The check above is the enforcement, and it only fires when your controller
actually runs. `x-telo-violates-zone` is how you say the same thing where
`telo check` can see it:

```yaml
kind: Telo.Definition
metadata: { name: Await }
schema:
  type: object
  x-telo-violates-zone:
    noSuspend: >-
      this waits for a delivery from outside the run, which may be days away
  properties: { … }
```

At the schema root, because it is a property of the kind rather than of one of
its slots: a kind that suspends suspends however it is configured.

A kind's violations are the **union along `extends`**: an implementation carries
its abstract's mark without declaring anything and can never drop it.

This is the third relation, and the other two cannot express it. `provides` says
what your region guarantees about its contents; `requires` says what you need of
the region around you; neither says *I break that guarantee*. Without it the
requirement is not enough to tell hazards apart — `Durable.Value` requires the
same replaying region `Durable.Await` does and parks nothing.

The diagnostic prints both sentences, which is why both are required as prose:

```
Durable.Await 'approval' is inside a Lease.Critical 'guarded' region that
declares 'noSuspend' (the lease expires on its own TTL and is renewed only
while this body runs…), but Durable.Await cannot honour it: this waits for a
delivery from outside the run, which may be days away…
```

Declare it **as well as** the runtime refusal, not instead of it. The check is a
downward walk from the providing slot and may miss an edge it cannot see
statically; your controller is what makes the guarantee real.

## Writing the controller

A zone-bearing kind is always two halves that must agree, so the runtime half is
written against the same annotations. A controller names **its own annotation
site, never a kind** — it has no alias scope of its own, and a hand-copied
canonical string is exactly the disagreement this design exists to prevent.

```ts
// Providing — "steps" is this kind's own slot. The kernel reads
// `x-telo-provides-zone` there for the zone kind (itself) and the correlation
// key, so nothing here names either.
return this.ctx.withZone("steps", (zoneCtx, entry) => {
  bind(entry); // hand the entry to whatever holds this zone's private state
  return this.ctx.invokeResolved(kind, name, this.steps, inputs, zoneCtx);
});

// Requiring — "transaction" is this kind's own field. Throws ERR_ZONE_REQUIRED
// when no matching zone is open, including one open on a different connection.
const zone = this.ctx.requireZone("transaction", invokeCtx);

// Requiring at the schema root — no field to name, so no field is passed. The
// same matching, correlation and ERR_ZONE_REQUIRED message as the field form.
const rootZone = this.ctx.requireZone(invokeCtx);
```

A requirement declared at the schema root is read by the **field-less** form,
`requireZone(ctx?)` / `findZone(ctx?)`. Use it rather than raising
`ERR_ZONE_REQUIRED` yourself: the kernel derives the zone kind, the correlation
target (a key such as `/ledger/connection` crossing a `!ref` included) and the
message from the annotation, exactly as for a field.

`withZone` is a scope function rather than a push/pop pair, because push/pop
cannot be honest across async boundaries. It hands back the derived context (to
thread into the body dispatch, the discipline cancellation already has) and the
minted entry (what a provider with private state keys its own map on).

For the undeclared ambient case — a statement with **no** `transaction:` still
joins an open one — there is no annotation to read, so the provider asks for
zones keyed on an instance it holds and lets its own map discriminate:

```ts
const entry = zone ?? this.ctx.zonesFor(this).find((e) => this.#executors.has(e));
```

### Where private state lives

**Provider-private state hangs off an injected instance, never a module
import.** A module's controllers may ship as separate bundles, each inlining its
own copy of every shared source file, so a `const map = new WeakMap()` beside
the controllers is one map *per bundle* — the write and the read never meet.
Put it on the resource that already crosses the boundary by reference (the
connection, injected into both), keyed on the `ZoneEntry`:

```ts
// modules/sql/nodejs/src/sql-connection-base.ts
readonly #executors = new WeakMap<ZoneEntry, Kysely<any>>();
```

And when a caller passes an explicit zone your map does not know, **throw**
rather than fall back to the unzoned path: the caller declared a requirement,
and a silent fallback turns a delivery split into silently non-transactional
execution — strictly worse than a loud failure.

### Registering an inbound trigger

An inbound registrant (HTTP route, MCP tool, timer, queue consumer) dispatches
with a context it minted, never `undefined`:

```ts
const cancellation = this.ctx.createCancellationSource();
const span = await this.ctx.openSpan(this.ctx.rootContext({ cancellation }), { … });
await this.ctx.invokeResolved(kind, name, handler, input, span.context);
```

That is what makes the handler's zone stack empty regardless of what was ambient
when the trigger was registered — and it is what the checker's hard error on
`trigger.inbound` edges rests on. Every other clearing is automatic:
`ctx.runDetached` replaces the ambient context, and a `Telo.Service`'s `run()`
is dispatched with no ambient scope at all.

## A complete third-party example

An outbox that must be written inside a batch. Uncorrelated, the simpler shape:

```yaml
kind: Telo.Definition
metadata:
  name: Batch
extends: Telo.Operation
schema:
  properties:
    steps:
      x-telo-ref: { kind: Telo.Executable, use: call }
      x-telo-provides-zone: true
---
kind: Telo.Definition
metadata:
  name: Enqueue
extends: Telo.Operation
schema:
  properties:
    batch:
      x-telo-ref: { kind: Self.Batch, use: dependency }
      x-telo-requires-zone:
        zone: Self.Batch
        reason: the message would be written outside any batch, losing atomicity
```

```ts
// batch-controller.ts
return this.ctx.withZone("steps", (zoneCtx, entry) => {
  pending.set(entry, []);
  return this.ctx.invokeResolved(kind, name, this.steps, inputs, zoneCtx);
});

// enqueue-controller.ts
const zone = this.ctx.requireZone("batch");
pending.get(zone)!.push(message);
```

Neither controller writes the module's own name, the other kind's name, or an
alias. `"steps"` and `"batch"` are fields of the schema sitting right beside the
code; everything else — which kind the zone is, what it correlates on, which
resource provides it — comes from the annotation.

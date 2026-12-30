---
sidebar_label: Reference Slot Outputs
slug: /extend/reference-slot-outputs
description: "Say where a referenced resource's output goes, which arguments the holder passes it itself, and type a binding from what it answers — so telo check refuses a pairing whose shapes cannot meet."
---

# Reference slot outputs

Sometimes a kind dispatches one referenced resource and hands its result to
another. A mount's credential source reads a request and returns a
presentation, and the verifier beside it takes that presentation. Whether the two
fit is decided by their contracts, not by their kinds. `x-telo-ref` says so with
`outputTo`:

```yaml
verifiers:
  type: array
  items:
    type: object
    properties:
      verifier:
        x-telo-ref: { kind: Auth.Verifier, use: call }
      from:
        x-telo-ref:
          kind: Http.CredentialSource
          use: call
          outputTo: { slot: /verifier, member: presentation }
```

- `slot` is a JSON Pointer to a sibling reference slot. It is anchored like
  `inputs:` and a case map's `by:`: at the object enclosing the annotated slot,
  which is the list item here.
- `member` names the member of that slot's target's input the output fills.
- `from`, optional, is a JSON Pointer into the output naming the value handed
  over (below). Without it, or as `""`, the whole output is.

A slot declaring `outputTo`, `inputType`, `outputType`, `passes` or `restInputs`
takes operations (`Telo.Operation` or a kind extending it): a task takes no
arguments and answers nothing, so declaring one of these keys on a slot whose
kind admits a task — `Telo.Executable` included — is refused under that key's
`X_TELO_REF_INVALID_*` code.

The one spelling that is rewritten instead is a slot writing `kind:
Telo.Executable`, as a single name, beside one of these keys: it loads as `kind:
Telo.Operation` with the warning `X_TELO_REF_ADMITS_TASK`, and `telo migrate`
writes it back.

The target slot may be as open as `Telo.Operation`, which takes every
operation, because whether a target takes the member is judged where both ends
are known: at each resource that declares them.

A stream is compared by its item: a source answering
`{ x-telo-type: { name: Telo.Stream, of: <item> } }` fits a member typed as a
stream exactly when its `of:` item fits the member's. A member that takes a list
or a stream (`anyOf: [{ type: array, items: <item> }, { x-telo-type: { name:
Telo.Stream, of: <item> } }]`) is a union: the source fits when it fits one
branch, so a stream fits by the stream branch's item.

The member `outputTo` names is one the holder passes itself — its controller
hands the source's output over when it dispatches the target, beside any
arguments it declares with `inputType` (below):

```ts
const samples = await ctx.invoke(source.kind, source.name, {}, { holderInputs: { time }, ctx: invokeCtx });
await ctx.invoke(record.kind, record.name, resource.inputs ?? {}, { holderInputs: { time, samples }, ctx: invokeCtx });
```

So a required member the author's `inputs:` map leaves out is no
`CONTRACT_SLOT_INPUTS_UNSATISFIABLE` when `outputTo` fills it — where the object
holding the slot (the item, for a slot in a list) holds a value at the source slot;
with the source absent or `null` nothing fills it — and the map writing it is
`CONTRACT_INPUTS_MISMATCH` at the map's key — the call would carry it twice.

## Handing over part of the output

A source often answers an envelope — a page of rows beside a cursor, a query
result beside its statistics — while the target takes only the rows. `from`
names that value:

```yaml
source:
  x-telo-ref:
    kind: Telo.Operation
    use: call
    outputTo: { slot: /record, member: samples, from: /items }
```

The controller reads the value at `from` in what the source answered and hands
that over as the member, the same pointer its kind declares:

```ts
const { items } = await ctx.invoke(source.kind, source.name, {}, { ctx: invokeCtx });
await ctx.invoke(record.kind, record.name, {}, { holderInputs: { samples: items }, ctx: invokeCtx });
```

## When another field reads the output too

A holder may read the source's output itself, whatever the target does with it:
a kind that picks links out of the fields it read uses them with a handler that
takes none. `alsoReadBy` names that sibling field:

```yaml
fields:
  x-telo-ref:
    kind: Telo.Operation
    use: call
    outputTo: { slot: /handler, member: record, from: /fields, alsoReadBy: /links }
links:
  type: array
  x-telo-eval: runtime
  x-telo-context:
    type: object
    properties: { record: { x-telo-context-ref-from: fields/outputType/fields } }
handler:
  x-telo-ref: { kind: Telo.Operation, use: call }
```

Where the object holding the slot has a value at `alsoReadBy`, a target that
does not declare the member is accepted, and the controller hands it nothing
extra. With nothing written there — left out, or `null` — the source's output
has no reader but the target, so a target that does not declare the member is
refused as below, and the message offers leaving the source out. A target that
does declare it is held to the same rules either way.

The field must read the output: a binding of its `x-telo-context` has an
`x-telo-context-ref-from` starting at the slot that declares `outputTo`.

## What `telo check` judges

**At each resource**, the analyzer takes the source's declared output, resolved
as `steps.<name>.result` is typed (the instance's own `outputType`, then its
kind's along `extends`), reads the value at `from` in it (the whole output
without one), and removes `null` from it: a source returning null presents
nothing. That value must fit the named member of the input contract the sibling
target resolves to. With `from`, a pointer the output does not declare, and a
value the output may lack (a member it does not require, on the way or at the
end) where the target requires the member, are mismatches too. A definite
mismatch is `CONTRACT_INPUTS_MISMATCH` at the source's slot, naming both resources. Since the member is validated whole
when the target is dispatched, a member the source always carries that a closed
object in the target (`additionalProperties: false`) does not name is one. A
target that wants to refuse some sources narrows its member to the variants it
accepts. A source that declares no output contract gives no verdict.

The target's input contract must declare the member, whether it is closed, open
or absent: a target the holder hands a member it never says it reads is
`CONTRACT_SLOT_INPUTS_UNDECLARED` at the target's slot, naming the target, the
member and the source slot, unless another field reads the output too
(`alsoReadBy`, above). The load refuses it too. A target whose contract
cannot be read (a shape that does not resolve, a library's resource input whose
concrete resource the importer supplies) gives no verdict.

**At the kind**, `X_TELO_REF_INVALID_OUTPUT_TO` is reported in these cases:

- `outputTo` is not `{ slot, member, from?, alsoReadBy? }` with a pointer and a
  member name, carries another key, or holds a `from` or an `alsoReadBy` that is
  no JSON Pointer;
- the pointer names nothing in the enclosing object, names the slot itself, or
  names a field that is not a reference slot;
- `alsoReadBy` names nothing in the enclosing object, the slot itself or the
  slot the output is handed to, or a field with no `x-telo-context` binding
  whose `x-telo-context-ref-from` starts at the slot.

The pointer is followed through named shapes. A kind or named shape in an
imported library is reported at the `imports:` entry that reaches it.

## Runtime

The kernel refuses a misdirected `outputTo` when the kind or named shape
registers, as `ERR_X_TELO_REF_INVALID_OUTPUT_TO`. It binds each target's input
contract when the resource is created, so a value that does not fit is refused
when it is dispatched, as `ERR_INPUT_INVALID`.

## Arguments the holder passes itself

A kind that calls its target on its own schedule often supplies some arguments
itself — an alert rule passes the instant it evaluates at, and the author writes
only the rest. `inputType` on `x-telo-ref` declares them:

```yaml
source:
  x-telo-ref:
    kind: Telo.Operation
    use: call
    inputs: /inputs
    inputType: { type: object, properties: { time: { x-telo-type: Telo.Timestamp } } }
inputs: { type: object, default: {} }
```

`telo check` judges the author's `inputs:` map and the holder's arguments
together against the target's input contract:

- a member the map writes that the holder passes too — declared in `inputType`,
  or filled by a sibling slot's `outputTo` — is `CONTRACT_INPUTS_MISMATCH` at the
  map's key: the call would carry it twice;
- a holder argument the target's input contract does not declare — closed, open
  or absent — is `CONTRACT_SLOT_INPUTS_UNDECLARED` at the slot, and one whose
  type the target's member refuses is `CONTRACT_INPUTS_MISMATCH` there;
- a required input neither side supplies — the holder's `inputType` and the
  members `outputTo` fills on one side, the map on the other — is
  `CONTRACT_SLOT_INPUTS_UNSATISFIABLE` at the `inputs:` map (at the slot when no
  map is written), naming what the holder passes;
- an `inputType` that is not a schema object declaring a `properties` map is
  `X_TELO_REF_INVALID_INPUT_TYPE` at the kind.

The controller passes the arguments when it dispatches, beside the author's map:

```ts
await ctx.invoke(source.kind, source.name, resource.inputs ?? {}, {
  holderInputs: { time: ctx.now() },
  ctx: invokeCtx,
});
```

The Node kernel merges the two maps before the dispatch. A member both write is
refused as `ERR_INPUT_INVALID`, its `data.issues` pointing at each member; the
merged map is then held to the target's input contract as any call is. The Rust
kernel and the `Dispatch.Invoke` controller message do not carry holder
arguments yet.

## Arguments the holder passes from its own data

A holder often passes its target something it holds, or something it was handed
itself: a form passes each field its `model`, a listing passes its layout its
`model` and its source's collection. `passes` on a `use: call` slot says where
each input member comes from:

```yaml
fields:
  type: array
  items:
    x-telo-ref: { kind: Acme.Field, use: call, passes: { model: 2/model } }
```

Each location is one of two forms:

- a Relative JSON Pointer from the slot's value: a number of levels to climb,
  then a JSON Pointer from there. `2/model` from `fields[3]` climbs to the
  resource and reads `model`; `1/source/collection` from a top-level slot reads
  `source` and continues past that reference slot into the declaration it
  names, as a rule's `resolve:` pointer does;
- `{ inputs: <JSON Pointer> }`: a member of the inputs the declaring resource is
  itself called with, as its direct caller's slot passes them —
  `{ inputs: /collection/schemas/update }` in a kind its listing calls with
  `{ model, collection }`.

A member `passes` names counts as passed by the holder, so the call-site checks
above treat it as `inputType`'s members are treated. `inputs:` keeps its meaning:
a slot may pass members of its own and take the author's map beside them.

What a call passes is what a [referrer rule's `resolveInputs:`](./referrer-rules.md)
binds, which is how one rule on a field kind judges the field wherever it is
placed.

`telo check` refuses, at the kind, `X_TELO_REF_INVALID_PASSES` for each of these
(`ERR_X_TELO_REF_INVALID_PASSES` when the kind registers):

- a location that is neither form;
- a relative location climbing above the kind document;
- one that reaches no property the kind's schema declares, every segment
  walked, past reference slots into the kinds they may hold;
- an `{ inputs: }` pointer naming nothing the kind's own `inputType` declares,
  or a kind declaring no `inputType`;
- a member key a slot kind's closed `inputType` does not declare.

An `inputType` is read the same however it is written: inline, as
`{ kind: Telo.JsonSchema, schema }`, or as a reference to a named shape. A slot
reaches the kind it names and every kind extending it, so a location a subkind
declares is accepted.

A slot written inside a named shape is judged in each kind embedding it: a kind
embedding a shape whose slot passes `{ inputs: /collection/schemas/update }`
must declare `collection.schemas.update` in its own `inputType`. A location
through a named shape some configurations read differently is not walked.

## Arguments that arrive as data

Some holders get the rest of each call from data they read at run time — an
evaluator calls a source named by a saved rule, with that rule's stored
arguments. `restInputs: data` says so:

```yaml
sources:
  type: object
  additionalProperties:
    x-telo-ref:
      kind: Telo.Operation
      use: call
      inputType: { type: object, properties: { time: { x-telo-type: Telo.Timestamp } } }
      restInputs: data
```

A required input of the target that neither `inputType` nor an `inputs:` map
supplies is then no `CONTRACT_SLOT_INPUTS_UNSATISFIABLE`: the holder validates
what arrives against the target's contract itself. The other checks above still
apply. Since that data is stored or sent somewhere, every remaining member of
the target's input contract must be serializable: one holding a live value at
any depth (a `Telo.Stream`) is `SCHEMA_NOT_SERIALIZABLE` at the slot, naming the
member's path, and the kernel refuses the same as `ERR_SCHEMA_NOT_SERIALIZABLE`
when it creates the holder. A target whose contract cannot be read gets no
verdict, and at run time the merged call is still held to the target's contract
(`ERR_INPUT_INVALID`).

`data` is the only value; anything else is `X_TELO_REF_INVALID_REST_INPUTS` at
the kind, and the kernel refuses a dependency's at registration
(`ERR_X_TELO_REF_INVALID_REST_INPUTS`). A slot whose author map fills every
argument does not need the key.

## A binding typed from what the target answers

A binding can be typed from the slot target's resolved output with
`x-telo-context-ref-from`. A path reaching the target's `inputType` /
`outputType` reads the target's contract, nearest along `extends`, as a call's
result is typed: the target's own field, else the one its kind declares or
inherits, with every part a [schema projection](./schema-projections.md) derives
taken from the target's own entries. It is read so past every reference the path
crosses. Once a path reaches such a contract, or a reference to a named shape,
every later segment is read through that type: a name is a member, and `*` is
the element of a list or the item of a stream:

```yaml
condition:
  type: boolean
  x-telo-eval: runtime
  x-telo-context:
    type: object
    properties:
      sample: { x-telo-context-ref-from: source/outputType/*, x-telo-context-eval: runtime }
```

Here `sample` is one item of the stream the rule's `source` answers, so
`sample.value > 0.5` is type-checked against the target's contract, and a
misspelled member is `CEL_UNKNOWN_FIELD`. A target whose chain of kinds declares
no contract, or a tail naming nothing, keeps the binding's own keywords; a `*` before the path
reaches a reference slot is `CONTEXT_REF_FROM_INVALID`. `x-telo-value-schema-from`
reads the same tail (`/source/outputType/*/labels`). A text beside such a binding
can take its values from it — see
[text records](./text-records.md#values-from-the-scope).

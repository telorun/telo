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

The target slot may accept any kind — `Telo.Executable` takes every invocable
and runnable — because whether a target takes the member is judged where both
ends are known: at each resource that declares them.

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
`CONTRACT_SLOT_INPUTS_UNSATISFIABLE` when `outputTo` fills it, and the map writing
it is `CONTRACT_INPUTS_MISMATCH` at the map's key — the call would carry it twice.

## Handing over part of the output

A source often answers an envelope — a page of rows beside a cursor, a query
result beside its statistics — while the target takes only the rows. `from`
names that value:

```yaml
source:
  x-telo-ref:
    kind: Telo.Executable
    use: call
    outputTo: { slot: /record, member: samples, from: /items }
```

The controller reads the value at `from` in what the source answered and hands
that over as the member, the same pointer its kind declares:

```ts
const { items } = await ctx.invoke(source.kind, source.name, {}, { ctx: invokeCtx });
await ctx.invoke(record.kind, record.name, {}, { holderInputs: { samples: items }, ctx: invokeCtx });
```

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
member and the source slot. The load refuses it too. A target whose contract
cannot be read (a shape that does not resolve, a library's resource input whose
concrete resource the importer supplies) gives no verdict.

**At the kind**, `X_TELO_REF_INVALID_OUTPUT_TO` is reported in these cases:

- `outputTo` is not `{ slot, member, from? }` with a pointer and a member name,
  carries another key, or holds a `from` that is no JSON Pointer;
- the pointer names nothing in the enclosing object, names the slot itself, or
  names a field that is not a reference slot.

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
    kind: Telo.Executable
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

## Arguments that arrive as data

Some holders get the rest of each call from data they read at run time — an
evaluator calls a source named by a saved rule, with that rule's stored
arguments. `restInputs: data` says so:

```yaml
sources:
  type: object
  additionalProperties:
    x-telo-ref:
      kind: Telo.Executable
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
`x-telo-context-ref-from`. Once its path reaches a type field — the target's
`inputType` / `outputType`, or a reference to a named shape — every later segment
is read through that type: a name is a member, and `*` is the element of a list
or the item of a stream:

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
`sample.value > 0.5` is type-checked against the target's own declaration. A
tail naming nothing keeps the binding's own keywords; a `*` before the path
reaches a reference slot is `CONTEXT_REF_FROM_INVALID`. `x-telo-value-schema-from`
reads the same tail (`/source/outputType/*/labels`). A text beside such a binding
can take its values from it — see
[text records](./text-records.md#values-from-the-scope).

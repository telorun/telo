---
description: "v1.0 spec: execution zones — the ambient zone stack on the invocation context, the provides/requires annotations, correlation, instance identity, clearing guarantees, and the provider-private payload rule"
---

# Telo Execution Zones Specification (v1.0)

## 0. Status, scope, and how to read this

This is a **runtime conformance specification**. It defines how a Telo runtime
carries the ambient **zone stack**, how a controller opens a zone declared by its
schema and how another asserts it is inside one, what identities a zone entry
carries, when the stack is guaranteed cleared, and where a provider's private
state may live.

It is normative for the same reason the invocation contract is: the annotations
bind every controller of a kind, including a second language's — `console`
already ships dual Node/Rust controllers — and a manifest-facing
promise enforced only by one implementation's tests is not a contract.

The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHOULD**, **MAY** are per
RFC 2119.

**In scope:** the zone entry model, the ambient carriage on the invocation
context, the derived-context rule, the two schema annotations and their runtime
resolution, correlation-key resolution, instance identity, the clearing
guarantees, the inbound-registrant obligation, and the payload rule.

**Out of scope:** the static zone projection (`ZONE_REQUIREMENT_*` diagnostics
are checker behaviour, not runtime behaviour), and the `use` vocabulary it
projects (see `x-telo-ref` in `CLAUDE.md`).

## 1. What a zone is

A **zone** is a region of execution established by a providing resource around
the dispatch of its body, which other resources can require having been reached
through. A zone is **identified by the kind that provides it** — no new kind, no
capability, nothing instantiated. The providing side never names a zone: the
zone a slot provides is the declaring kind, period. That makes
provision-on-behalf-of unrepresentable — a schema cannot claim its slot
establishes another module's zone.

## 2. The zone entry

A zone entry is **identities and nothing else**:

```ts
interface ZoneEntry {
  readonly kind: string;                     // canonical <module>.<Kind> of the provider
  readonly provider: ResourceHandle;
  readonly keys?: readonly ResourceHandle[]; // absent or empty = uncorrelated zone
}
```

- `keys` is ordered: the instance the providing slot's key pointer resolves to
  first, then each resource the kinds of the keyed instances enlist (§4.4),
  breadth-first, each instance once.

- A runtime MUST NOT put provider-private payload on the entry (see §8).
- A runtime MUST represent instance identity as a **handle**, never the
  instance: a `ResourceHandle` is `{ id, ref }` where `id` is a kernel-minted
  string unique per **live instance** and stable for its lifetime, and `ref` is
  the declaration-site `{ kind, name }` — diagnostics only. Two entries denote
  the same resource iff their ids are equal; nothing in the contract uses
  `instanceof` or object identity, so an entry serializes across the ABI and is
  realm-safe by construction.
- The id MUST be minted at `create()` — the runtime's single instance-production
  site — so an instance is never observable without one. A `with:`-scoped
  resource has one declaration but one instance **per scope run**; each run's
  instance MUST get its own id. There MUST be no reverse mapping from handle to
  instance on any public surface.

## 3. Carriage: the stack rides the ambient invocation context

The zone stack is the `zones` member of the `InvokeContext` — the same ambient
object that carries cancellation and trace identity — ordered **outermost
first**, absent meaning none. A runtime MUST NOT carry zones in a second ambient
store beside the invocation context: a parallel store means enumerating every
site that must clear it, and one missed site is a false guarantee under a hard
error.

**The derived-context rule.** Wherever a runtime rebuilds an invocation context
from another (tracing branches, span derivation, boot-target contexts), it MUST
derive from the base rather than construct a fresh literal, so every field it
does not deliberately override — `zones` included — propagates unchanged.
Propagation MUST be identical with tracing on and off; a conformance test MUST
assert this. (Node kernel: `deriveContext(base, overrides)` in the SDK.)

## 4. The annotations

Both sit beside a slot's `x-telo-ref` in the declaring kind's `schema:`. Neither
classifies dispatch — the slot's `use` already did.

### 4.1 `x-telo-provides-zone: true | <pointer> | { key?, …attributes }`

On a body slot: dispatching through it establishes the declaring kind's zone.
The value is the **correlation key**, never the zone: `true` establishes it
uncorrelated; a self-relative JSON pointer names the kind's own field whose
resolved reference the zone carries as its correlation payload
(`Sql.Transaction.steps` declares `/connection`).

The **object form** carries that same pointer as `key` (absent = uncorrelated)
beside the zone's **attributes** — what the region GUARANTEES about everything
executed inside it:

```yaml
x-telo-provides-zone:
  key: /connection
  atomic: a rollback erases writes a journal recorded as done
  noSuspend: the transaction holds a connection a parked run would lose
```

An attribute is what lets a region forbid something a *requirement* cannot
express. A requirement says "I must be inside a zone of kind X"; an attribute
says "whatever runs inside me must respect this", which is a statement about
contents rather than about ancestry, and the two are not interchangeable —
parking inside a `Lease.Critical` body is wrong even though every enclosing-zone
requirement it carries is satisfied.

**`repeated` is the one attribute that states a fact rather than a guarantee**:
what runs inside may run again after an earlier execution may already have taken
effect. The others promise something a violating kind breaks however it is
configured; a fact is something a call can be made safe against, so a violation of
`repeated` is discharged — by a stable value at a marked member, or by a nested
slot declaring `idempotent` (§4.3.1).

**They are attributes on this annotation rather than a second annotation family
because a slot that constrains its contents is a slot that already establishes a
zone.** A separate family would restate the zone's location, its `extends`
resolution and its runtime open call, and a kind-level flag could not say WHICH
field holds the body without per-kind knowledge (a sibling `afterCommit:`
legitimately sits outside the transaction).

#### 4.1.1 The attribute vocabulary

The vocabulary is **CLOSED**, and it is **DATA**: one JSON file per attribute
under `sdk/zone-attributes/`, which every runtime reads identically (Rust with
`include_str!`, Node through a copy the build makes). An entry declares its
`name`, a `value` schema, its `requires:` dependencies and a `description`, and
**no code** — the meaning lives entirely with the consumer that reads it.

| Attribute     | Means                                                                                                                 |
| ------------- | --------------------------------------------------------------------------------------------------------------------- |
| `atomic`      | Effects inside are discarded together on failure. **Requires `noSuspend`.**                                             |
| `idempotent`  | Re-executing the zone after a completed execution is observably a no-op; a failed execution may run again. Nothing is discarded, so there is no rollback for a consumer to join. |
| `noSuspend`   | The zone holds something bounded that cannot outlive the current process — a connection, a lease, a claim.               |
| `repeated`    | Execution inside may run again after an earlier execution may already have taken effect. A fact about the contents, not a guarantee to them (§4.3.1). |
| `replayed`    | Execution inside may be re-run from a record of a previous one, so it must reach the same decisions and serialize. **Requires `repeated`**: the step in flight when a run stopped has no record, so it runs again. |

**Each value is the author's REASON**, required by being the value itself rather
than a sibling of a boolean. A consumer refusing on an attribute quotes that
sentence verbatim, and there is no `true` to accept — so `atomic: true` fails the
declared schema rather than reading as a valid declaration with nothing to say.
It is also what keeps the set small: one name serves many providers because the
prose carries the variation, so the vocabulary grows with kinds of *hazard*
rather than kinds of provider.

**`requires:` compiles to JSON Schema's `dependentRequired`**, so `atomic ⇒
noSuspend` and `replayed ⇒ repeated` are declarations in the data beside the
thing they constrain rather than hardcoded pairs of names in a validator. A slot
declaring one without the other is `ZONE_ATTRIBUTE_INCOMPLETE`.

Names are **bare, not `Telo.`-qualified**: the position already implies the
namespace, and a closed set has no second namespace to disambiguate against. The
cost is stated rather than hidden — reopening the vocabulary later means a
prefixed spelling and a migration, not a new key beside the old ones.

A runtime MUST reject an unknown attribute name and a value failing its entry's
schema. It MUST NOT branch on any attribute name: interpreting one is entirely
the consumer's, and a runtime that acted on `noSuspend` would be a runtime with
an opinion about a feature it does not implement. There is one exception, the
attempt record (`invocation-contract.md` §4.10), and it is a runtime's own feature:
a kind whose chain violates `repeated` is one whose codes marked `retryable: true` count,
and what a slot declaring `idempotent` and not `repeated` dispatches is taken back
from the record once its holder completed, or once the outermost `atomic` zone
holding its key did.

### 4.2 `x-telo-requires-zone: <kind> | { zone?, key?, reason?, attributes? }`

On a resource's field, **or at the kind's schema root**: the resource must be
reached through such a zone. A root annotation is **unconditional** — every
instance of the kind requires it, whatever it is configured with, which is what a
kind that only makes sense inside a region actually means. A field annotation
applies only when that field is set, so putting an unconditional requirement on
one would read "…when you set this option".

The string form names the zone kind, uncorrelated. The object form names it as
`zone`, or leaves it out: a requirement with no `zone` and a non-empty
`attributes` is **kindless** — any zone keyed on the requirement's target whose
slot declares every listed attribute satisfies it. An object form with neither
is `ZONE_ANNOTATION_INVALID` statically and `ERR_ZONE_ANNOTATION_INVALID` at
registration. The object form adds:

- `key` — one self-relative JSON pointer or an ordered list tried in order,
  first hit winning. A pointer MAY traverse a `!ref` into the referenced
  resource's own field (read field → resolve reference → read field). When no
  pointer resolves, the requirement is **uncorrelated** — any zone of the right
  kind satisfies it; a runtime MUST NOT invent a correlation the manifest does
  not state.

**Every hop of a key is resolved where it was written, never where it is read.**
A reference is resolved in the scope of the declaration holding it — the
lookup the runtime injects references with there: the scope's members innermost
out, then the module's own declarations (`Self.<name>` included); a library's
`resources:` input names the instance its importer supplied; `<Alias>.<name>`
goes through that module's import of the alias, following re-export entries to
the declaring module. A hop past a live instance continues in the declaration
that instance was created for, which becomes the writer of the next hop; a hop
past a reference continues in the declaration it names, which becomes the writer
in turn. So a key written in a library and reaching a resource the application
declared, or the reverse, correlates on what each module wrote. The pointer's
end is the instance the final value resolves to in its writer's scope. **A need
is never crossed**: a hop or end reaching a need or its fulfilment resolves to
nothing. A key resolving to nothing leaves the requirement uncorrelated in both
halves; a key resolving across modules is matched strictly, so two `isolated`
imports of one library are two correlation targets and a `shared` library is
one.
- `reason` — optional; the runtime consequence, quoted in failures.
- `attributes` — a list of attribute names (§4.1.1) the satisfying zone MUST
  declare; required when `zone` is absent.

**`attributes` asks what the zone GUARANTEES, which the kind test cannot
answer.** A kind may extend the required abstract — satisfying every kind check —
while its body slot omits the attribute the requirer actually depends on. A
durable workflow whose body does not declare `replayed` is a zone the durable
checks never look inside, and a run parking there parks against nothing. A
requirement naming an attribute a discharging zone does not declare is an error
at the discharging slot; the requirement is still discharged, because the zone
genuinely is open, and reporting it unsatisfied as well would name one defect
twice with opposite words.

The zone kind uses the alias-qualified grammar `extends` and `x-telo-ref` use
(`Self.<Kind>`, `<Alias>.<Kind>`, `Telo.<Kind>`), resolved in the **declaring**
module's scope and rewritten to canonical `<module>.<Kind>` at registration.

**A zone slot is discharged whichever shape the body takes.** A body may be a
`!ref` to an executable held at the annotated slot, or a step array declared
natively at it. In the second case the dispatch originates at a *step inside* the
array while the annotation sits on the array, so a runtime or analyzer that looks
only at the dispatching slot finds no annotation — and every requirement inside a
natively-bodied zone becomes unsatisfiable. Both shapes MUST discharge.

### 4.3 `x-telo-violates-zone: { …attributes }`

At a kind's **schema root**: this kind cannot honour these guarantees about a
region it is placed inside.

The third relation, and the one the other two cannot express. `provides` states
what a region guarantees about its contents; `requires` states what a resource
needs of the region around it. Neither says *this resource breaks that
guarantee* — so without it an attribute has a promise and nothing able to name
what falsifies it, and two kinds with identical requirements are
indistinguishable when only one of them is a hazard (`Durable.Value` needs the
same replaying region `Durable.Await` does, and parks nothing).

Values are the author's **reason**, as on `provides`, and for a sharper purpose:
the diagnostic prints the region's promise beside the resource's rebuttal, and
neither sentence is anything a tool could generate.

```yaml
x-telo-violates-zone:
  noSuspend: >-
    this waits for a delivery from outside the run, which may be days away
```

Declared at the root because it is a property of the KIND rather than of one of
its slots: a kind that suspends suspends however it is configured.

**A kind's violations are the union along `extends`**, each attribute with its
nearest declared reason, whichever form the child extends in (`base:` included).
An implementation therefore carries its abstract's mark without declaring
anything, and can never drop it. `analyzer/repeat-safety-conformance/` pins the
union, the vocabulary's requirements and the annotation of §4.3.1.

A resource declaring a violation, reached inside a region declaring that
attribute, is an **error**. Both halves are declarations, so nothing about the
runtime can reconcile them. The check is a **downward walk** from the providing
slot and may under-approximate — an edge the call graph cannot see is invisible —
so the runtime refusal in the violating controller remains the enforcement, in
the *enforced at runtime, warned early* division this document takes throughout.
`repeated` differs in both respects: its violation can be discharged, and no
controller raises a code for it — a load refuses through its analysis, and a retry
loop stops repeating a kind that marks its codes
(`invocation-contract.md` §4.10).

**A templated kind's body is inside whatever encloses the instance's run.** An
instance calls the entry its `invoke:`, `run:` or `provide:` names and every entry
its `targets:` start, a service's included: its start is awaited and receives the
caller's zones. What a started service registers for later leaves through that
service's own `trigger.*` slots. The entries are those of the body as the consumer
expands it, so one a construct places counts only where the construct places it. A
`mount:` is no call. This holds for a requirement (§4.2), a violation and the
repeat check alike.

#### 4.3.1 `repeated`: what repeats a call, and what clears it

A call to a kind violating `repeated` is `ZONE_ATTRIBUTE_VIOLATED` inside anything
that repeats it. Two sorts of region do.

A **retry** repeats a call after it failed, under any budget but a literal `0` (a
computed budget counts):

- a step's own `retry:`, an Application's `targets:` entries included;
- the invoked resource's own retry field — one built from the shared `RetryPolicy`
  fragment, or a deprecated `retries:` count — and, where the resource writes none,
  the same field of a resource it holds through a `use: dependency` slot;
- a policy a kind ties to one of its slots with `x-telo-retry-for`, over what that
  slot calls.

A resource's own budget is read in one order: its policy's `attempts`, where
written (an expression is a computed budget); else its deprecated count, where
written, `0` included; else `0`, where it writes a policy stating no `attempts`;
else, writing neither, the dependency's, in the same order. A schema default of `0`
is not written. Along `extends` the fields are compared within one kind's level. A
controller of a kind taking the deprecated count MUST honour it over a dependency's
policy, or the run and this check disagree.

A **re-run** repeats a call after it may have completed: a slot whose zone
declares `repeated`. A loop is neither.

The walk follows `call` edges, a templated kind's body included. A `detached`
dispatch is not followed, and a slot naming no `inputs:` pointer is walked and not
judged, since its holder composes the call in code. A bare boot entry — an item of
`targets:` holding a reference, or its `{ ref, when }` form — is judged with `{}`,
the arguments it is called with. So is the entry a templated body's `run:` names and
each entry its `targets:` start: neither the consumer's arguments nor the
definition's `inputs:` reach one.

A resource's own retry lies inside the resource, so a call to it is judged under
that retry wherever its arguments are written, a `trigger.*` slot's included; only
a `detached` dispatch is left out.

**A guard ends a re-run.** A nested slot declaring `idempotent`
and not `repeated` ends a re-run for what it contains, at any depth, when its
holder's own call is cleared by the holder's marks, or the holder has none; a guard
whose key changes on every run ends nothing. A slot declaring both attributes ends
nothing: its contents are judged as its own region. Under a retry that honours the
marks, a guard that completed is replayed and one that failed passes its body's
verdict on, so a marked call it holds is accepted at any depth. Under any other
retry, and for a kind with no retryable codes, a guard clears nothing: a retry fires
after a failure, a failed guard body may run again, and no run says what it did.

**A retry that honours the marked codes accepts a call that is not cleared.** The
kind's own failures then decide each repeat (`invocation-contract.md` §4.10). All
of these hold:

- the kind has retryable codes;
- the call is the retried dispatch itself, or sits, at any depth, in a guard whose
  own call is cleared for this retry or whose holder has no mark. A guard requiring
  an `atomic` zone counts where the outermost zone meeting that requirement is
  opened inside what is retried;
- the loop honours the marks. A step's `retry:` always does. Any other says so
  with `honorsRetryable`, below;
- no value that may change between attempts stands at a `true` mark, since the run
  would read it as a key and repeat an unknown outcome under a new one. A null or
  an unlisted value is accepted: the run reads the value itself.

An unguarded call held in anything else the retry repeats — a list of steps, a
template's body — stays refused although the record would keep it safe: the retry
would silently cover nothing after the call. So does one in a guard whose key can
change between attempts, and one whose guard requires an `atomic` zone opened
outside what is retried: its key stays recorded there after a failed body, so the
next attempt would find it and skip the call. A zone's key a checker cannot resolve
is taken to meet the requirement, as an open requirement is.

**`x-telo-retry-for: { slot?, codes?, honorsRetryable?: true | { unless: <pointer> } }`**
stands on a field holding a retry policy. `slot` names the resource's slot the
policy re-attempts and `codes` the codes that makes unreachable. Without `slot` the
policy re-attempts the resource's own call, or, on a dependency, the calls made
through it. `honorsRetryable` promises that the controller opens an attempt record
per try and stops when it says so; with `unless: /<field>`, a top-level field of the
same resource, only where that field is not written. A callee's retry that a
dependency's field supplies is honoured only when both fields declare it, each
`unless` read on the resource declaring it. `codes` without `slot`, and neither
`slot` nor `honorsRetryable`, are `RETRY_FOR_INVALID`.
`analyzer/repeat-safety-conformance/` pins the shape and the retryable set.

**A cleared call answers for its template's body**: what clears it ends the region
for everything its definition's body calls.

**`x-telo-idempotent-input: true | { enum: [...], defaultAt?: <pointer> | [<pointer>, ...] }`** marks
the member of a kind's input contract that clears a call: with `true`, any stable
value there; with `enum`, a literal it lists, compared as written. It sits on a
top-level member, or on a member of the items of a top-level list — cleared when
the list is a literal whose every item carries the member, or an expression whose
element type has it required and not nullable. Anywhere else it clears nothing.
A guard's key is marked the same way.

`defaultAt` names the places of the callee's configuration its controller falls back
to: JSON Pointers from the resource's root, highest precedence first, a single one
written alone being a list of one. The controller MUST fall back in that order, to
those places and no other. The value judged is the first of these, which decides
whether or not it clears:

1. what the call writes, `null`, an expression and an argument map computed as a whole
   included;
2. the member's own `default:`, which is filled into the call before the callee reads
   it;
3. what each `defaultAt` place holds **as written**, in order: what the resource, or the
   `base:` mapping building it, hands the kind declaring the contract. `null` counts as
   written, and an expression at or above a place counts as written and as no literal;
4. where no place is written, the schema `default:` of each place, in the same order (an
   absent object on the way reads as empty);
5. nothing, which clears nothing.

No place is read under step 4 before every place has been read under step 3. Steps 1
and 2 read the call as `invocation-contract.md` §4.2 completes it, so a `default:` on
a node a reference names is in no call and clears nothing; the mark itself is found
through the references and `allOf` parts of the member. A contract the resource writes
itself, and a shape some configuration varies, clear nothing. A
malformed mark is `SCHEMA_VIOLATION` and reads as none. So is, at the mark, a
`defaultAt` that is an empty list, repeats a pointer or stands beside the member's own
`default:`, and one naming no member the schema of the kind declaring or taking the
contract declares, a reference slot never crossed. A mark a named shape writes is held
to each kind taking the shape as its contract, at that kind's `inputType`.

A value is **stable** when it cannot be null and a repeat sends it again unchanged.
Which reads change depends on the region that repeats and on where the value is
written. `inputs.*` is stable in every region and is not traced to what a caller
passes.

| Region and place                                         | Not stable                                                                                        |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| A step's own `retry:`, at its own `inputs:`              | null — the inputs are evaluated once                                                              |
| The invoked resource's own retry                         | null — it re-sends the call it was handed                                                         |
| A slot declaring `replayed`, recorded, at a step's own `inputs:` | null — the inputs are read back from the record                                           |
| A slot declaring `replayed`, recorded, written anywhere else | null, a nondeterministic call, `clock`, an unresolved module call, `resources.<name>.status`  |
| A slot declaring `replayed`, not recorded                | the list of any other region                                                                      |
| Any other                                                | null, a nondeterministic call, `clock`, an unresolved module call, `steps.*`, `resources.<name>.status` |

The walk from a `replayed` slot starts **recorded** and stops being so, for good,
where it enters a slot whose zone declares `atomic`, `idempotent` or `replayed`,
whatever else it declares: such a slot runs again as one unit, or is a run of its
own. A call reached both ways is judged both ways. A step's own `inputs:` include a
member handed on to a slot's target, the whole map written as one expression, and
the `inputs:` of a step in a body the walk reaches (a sequence a step invokes, a
template's entry). Written anywhere else are a template body's `inputs:` and the
argument map a resource holds beside its slot, both evaluated each time the resource
is called. A guard's own key is judged by the same table. The two retry rows hold
inside a `replayed` region as outside one.

A call MUST be cleared, or accepted as above, for every region around it that no
guard ended, each by its own rule. The verdict is per call site, so one resource
called two ways is refused only where it is unsafe. The error is reported at the call
when the entry's own modules wrote it, otherwise at what repeats it, and names a
retry before a re-run. For a kind with retryable codes it names them and says what
kept the retry from being accepted. Whatever a checker cannot decide clears nothing.

**Polyglot debt:** the Rust analyzer walks no zone, so a load on the Rust kernel
does not refuse a repeated call the Node analyzer refuses.

### 4.4 `x-telo-zone-enlists: <pointer> | [<pointer>, …]`

At a kind's **schema root**: a zone keyed on an instance of this kind is also
keyed on each resource these pointers reach from that instance. Every pointer
that resolves is enlisted, in order. It is what lets a store-generic module key
its zone on its store and still reach the store's connection, which it never
names: a statement on the connection a store enlists joins the store's zone.

- Each pointer is self-relative and resolved where it was written (§4.2's rule
  for a key): it may cross a reference into the referenced resource's own field,
  and it never crosses a need.
- Its first hop MUST be a reference property of the kind; anything else — a
  pointer that is no JSON Pointer, the annotation below the root, a first hop
  naming a plain field — is `ZONE_ANNOTATION_INVALID` statically and
  `ERR_ZONE_ANNOTATION_INVALID` at registration.
- Enlistment is transitive: an enlisted instance's kind may enlist in turn. A
  visited set ends a cycle, and an instance appears in `keys` once.
- A merge-form child inherits its parent's annotation; a `base:` child declares
  its own.

## 5. The controller surface

A controller names **its own annotation site, never a kind**. This is forced: a
controller has no alias scope of its own — `ctx.moduleContext` is the scope that
owns the *resource* (the consumer's application), not the module that declared
the kind — and a hand-copied canonical string is exactly the
annotation/controller disagreement this design exists to prevent. Every field of
the entry is therefore **derived**: `kind` and `keys` from the annotations,
`provider` from the owning resource.

A runtime MUST expose on the resource context:

- **`self`** — this resource's own handle.
- **`withZone(slot, fn)`** — opens the zone declared by this resource's `slot`
  around `fn`. MUST throw when `slot` carries no `x-telo-provides-zone` (a
  controller and its schema disagreeing is a defect, not a fallback). MUST be a
  **scope function** (push/pop cannot be honest across async boundaries) that
  hands `fn` the derived context — the controller threads it into the body
  dispatch, the discipline cancellation already has — and the minted entry,
  which a provider with private state keys its own map on. The derived context
  MUST also be installed as the ambient for the duration of `fn`.
- **`requireZone(field, ctx?)`** — the zone required by this resource's `field`,
  matched per §6 against `ctx` (default: the ambient context); throws
  `ERR_ZONE_REQUIRED` when none matches. **`findZone`** is the non-throwing
  form.
- **`requireZone(ctx?)`** / **`findZone(ctx?)`** — the same lookup for the
  requirement at the kind's **schema root** (§4.2), named by no field. The
  matcher, the correlation (key pointers, a pointer traversing a `!ref`
  included) and the `ERR_ZONE_REQUIRED` message are the field form's; a root
  carrying no `x-telo-requires-zone` is `ERR_ZONE_ANNOTATION_MISSING`. A kind
  whose requirement is unconditional declares it at the root and calls this
  form, so its controller never raises `ERR_ZONE_REQUIRED` itself. On the
  protocol it is `Zone.Require` / `Zone.Find` with no `field`.
- **`zonesFor(instance, ctx?)`** — ambient zones keyed on `instance` (its
  handle is in `keys`), innermost first. The undeclared case: a statement with no
  `transaction:` still joins an open transaction. No kind parameter — the
  provider's own per-instance map discriminates.
- **`zoneAttributes(ctx?)`** — every open zone paired with what it DECLARES
  about its contents (§4.1.1), innermost first. Resolved off the **declaring
  kind's schema**, never off the entry: an entry is identities only *because*
  that keeps it ABI-serializable and stops any module reading another's private
  state off the stack, and attributes on it would trade that away for every
  zone. The runtime resolves and returns them **without branching on a name**,
  exactly as `readRefSlot` returns `use` without acting on it. A zone whose slot
  declares no attributes reports an empty record, never absence.
- **`rootContext(opts?)`** — a context inheriting **nothing** from the ambient:
  no zones, no trace parent, no caller token (optionally a cancellation
  source's). See §7.

**Polyglot debt:** `kernel/rust` and `sdk/rust` implement none of this surface —
neither form of `requireZone` / `findZone`, nor `withZone`, `zonesFor` or
`zoneAttributes` — so a Rust controller cannot open or assert a zone. A Rust
kernel hosting a zone-bearing kind owes all of it, the field-less form included.

## 6. Matching and correlation

A zone entry satisfies a requirement when its `kind` **is, or transitively
`extends`,** the required kind — the Liskov acceptance `x-telo-ref` slots
already have — or, for a kindless requirement, the slot its kind provides
declares every required attribute; **and** the correlation holds:

- requirement uncorrelated (no key pointer resolved) → the kind or attribute
  match suffices;
- requirement correlated → the entry's `keys` MUST hold a handle with the same
  id.

Matching walks the stack **innermost first**. Correlation identity is the live
instance (§2), which mirrors the runtime exactly: a transaction open on a
different connection does not answer, and two live instances of one
`with:`-scoped connection are different connections.
A library's resource input is the instance its importer supplied, borrowed,
so a key resolving to the input correlates on the importer's declaration — per
import of an `isolated` library — and a static checker reads it as that
declaration; an optional input left unsupplied correlates on nothing.

## 7. Clearing guarantees

"Cleared" is the default state of the world, not a list of sites:

- A detached dispatch (`runDetached`) replaces the ambient context with the
  uncancellable root, shedding every zone with no zone-specific code.
- A `Telo.Service`'s `run()` is dispatched with **no** ambient scope (the
  existing rule, so a long-lived service does not leak its boot scope onto every
  socket callback); work its listeners trigger starts zone-free by construction.
- Nothing MAY hang a clearing guarantee on tracing: a tracing facility is off by
  default, and a safety property must not change with a debug flag.

**The inbound obligation.** The one shape the defaults do not cover is a
`trigger.inbound` registered from *inside* an invocation by something that is
not a Service. An inbound registrant (HTTP route, MCP tool, timer, queue
consumer) MUST dispatch its handler with an explicitly-minted root context —
`rootContext()`, a cancellation source's context or a unit of work's
(`openUnit`), which are both one — never `undefined`, so the handler's stack is
empty regardless of what was ambient at registration. A plain root context, a
cancellation source's included, is in no unit of work either ([logging.md](./logging.md)
§7.6): only the unit's own context carries one. This obligation is what the static checker's hard error on
`trigger.inbound` edges rests on.

**Residue, stated:** work fired outside the runtime's primitives (a bare
floating promise) inherits whatever the platform propagates — but such work is
already outside detached-task tracking and teardown draining, a pre-existing
contract violation rather than a new hole.

## 8. The payload rule

**Provider-private state hangs off an INJECTED INSTANCE, never a module
import.** A module's controllers may be delivered as separate bundles, each
inlining its own copy of every shared source file, so module-scoped state (a
`const map = new WeakMap()` beside the controllers) is one map **per bundle** —
the write and the read never meet. A runtime and its modules MUST NOT rescue
this with realm collapse: an inlined source file leaves no import to redirect.

Instead, the state lives as an **instance field on the resource that already
crosses the boundary by reference** (e.g. the connection, injected into both the
transaction controller and the statement controllers), keyed on the minted
`ZoneEntry`. The consumer-facing lookup that takes an explicit entry MUST
**throw** on an entry its own map does not know rather than fall back to an
unzoned path — the caller declared a requirement, and a silent fallback converts
a delivery split into silently-unzoned execution, strictly worse than a loud
failure.

This holds in every language: `kernel/rust` passes its invocation context
explicitly and has no ambient store, so "cleared" is the absence of a field
there and the property holds by construction; a zone stack is two strings and a
declaration label per entry, so it crosses the ABI with no realm-crossing
references.

## 9. Error codes

- **`ERR_ZONE_REQUIRED`** — `requireZone` found no matching zone. An
  `InvokeError`, so it survives into a `catch` and is nameable in `catches:`.
  The message MUST name the required kind, the correlation target when one
  resolved (`no sql.Transaction zone open on sqlite.Connection 'appDb'`; a
  kindless requirement names its attributes instead,
  `no zone declaring atomic open on Acme.Connection 'appDb'`), and quote the
  annotation's `reason` when present.
- **`ERR_ZONE_ANNOTATION_INVALID`** — a kind registering a malformed
  `x-telo-zone-enlists` (§4.4) or an `x-telo-requires-zone` naming neither a
  `zone` nor any `attributes` (§4.2); statically `ZONE_ANNOTATION_INVALID`.
- **`ERR_ZONE_ANNOTATION_MISSING`** — `withZone`/`requireZone` named a slot that
  carries no such annotation, or the field-less `requireZone` / `findZone` found
  none at the schema root: a controller/schema disagreement, a defect.
- **`ERR_ZONE_UNRESOLVED`** — a requirement's zone kind resolves to no
  registered kind at runtime (statically `ZONE_PROVIDER_UNRESOLVED`).

`ERR_ZONE_REQUIRED` is raised by a controller on its own behalf and MAY be
declared in a kind's `throws:`; the other three are runtime defects and MUST NOT
be.

A controller whose kind declares `x-telo-violates-zone` for any attribute but
`repeated` raises on its own behalf too, with a code of its own choosing, quoting
the zone's declared reason verbatim — the sentence belongs to the author who made
the promise, and a generated message is exactly what requiring a reason exists to
prevent. `Durable.Sleep` and `Durable.Await` raise `ERR_DURABLE_SUSPEND_FORBIDDEN` this way.

Static diagnostics, for reference: `ZONE_REQUIREMENT_UNSATISFIED`,
`ZONE_REQUIREMENT_DEFERRED`, `ZONE_EXPORT_UNSATISFIABLE`,
`ZONE_PROVIDER_UNRESOLVED`, `ZONE_ANNOTATION_INVALID`, `ZONE_ATTRIBUTE_UNKNOWN`,
`ZONE_ATTRIBUTE_INCOMPLETE`, **`ZONE_ATTRIBUTE_MISSING`** (§4.2 — a discharging
zone that does not declare a required attribute) and **`ZONE_ATTRIBUTE_VIOLATED`**
(§4.3).

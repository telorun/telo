---
description: "v1.0 spec: the invocation contract — how a resource's declared inputType/outputType is resolved, typed by the declaration it is bound to, bound, default-filled and enforced at dispatch, and how contract violations are reported"
---

# Telo Invocation Contract Specification (v1.0)

## 0. Status, scope, and how to read this

This is a **runtime conformance specification**. It defines what a Telo runtime
does with a resource's declared invocation contract: which declaration applies,
when it is bound, which dispatch verbs it governs, how defaults are filled, what
is validated, and how a violation is reported.

It is normative because the behaviour is only partly expressible in prose plus
one implementation. `useDefaults` is a non-standard AJV extension with
implementation-defined behaviour under `anyOf` and nesting; two runtimes that
guess differently would accept different manifests and fill different values, and
a manifest that works on one would silently misbehave on the other.

The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHOULD**, **SHOULD NOT**,
**MAY**, and **RECOMMENDED** are to be interpreted as described in RFC 2119.

**In scope:** contract resolution along `extends`, the mapping requirement,
contract nodes typed by the bound declaration, binding and the verbs it covers, default-fill semantics and traversal order,
validation and what it exempts, error codes and their status against `throws:`
unions, and ordering relative to the dispatch span.

**Out of scope:** the static checks a checker performs (they are diagnostics, not
runtime behaviour), the `telo#Type` reference grammar (see the type-field section
of `CLAUDE.md`), and how a controller implements the work between the two
validations.

## 1. What a contract is

A resource's **invocation contract** is two independently-declared schemas:

- **`inputType`** — what a caller sends to `invoke()`.
- **`outputType`** — what `invoke()` or `provide()` returns.

Both are `telo#Type` fields: a bare type name, a `!ref` to a type resource, an
inline `{ kind, schema }`, or a raw JSON Schema. A runtime MUST accept all four
forms wherever a contract is declared.

A `!ref` names a type in the scope of the module that WROTE it — `!ref Money` is
that module's own `Money`, `!ref Types.Money` the one its `Types` import exports —
at kind level and instance level alike. A runtime MUST resolve it to that
declaration, never to whichever loaded module registered a type of the same name.

A contract may be declared on a **kind** (a `Telo.Definition` / `Telo.Abstract`
field) or on an **instance** (a resource that writes the property, which the kind
opts into by declaring it in its own schema). Declaring the property IS the
opt-in; a runtime MUST NOT require any additional annotation.

## 2. Resolution

### 2.1 Layering

For a given direction, a runtime MUST resolve the contract in this order and stop
at the first that yields a schema:

1. the **instance manifest's** own declaration;
2. the **kind's** declaration, resolved per §2.2;
3. **undefined** — the resource has no contract in that direction.

A resource with no contract in a direction MUST NOT have that direction
validated. Absence is the absence of a claim, never a claim of emptiness: a
runtime MUST NOT substitute a closed or empty schema.

### 2.2 Resolution along `extends`

A kind's contract is the **nearest declaration** along its `extends` chain,
self first. A definition that declares one **fully replaces** its ancestor's; a
definition that declares none inherits its ancestor's verbatim, at any depth.

Contracts **MUST NOT** be merged. This differs deliberately from the author-facing
config schema and the observed-state block, which do merge: construction config
and reported state are additive, a call signature is not. Merging a child's
required fields into its parent's produces a union no caller can satisfy, and it
would reject the one thing a child declares a signature FOR — accepting something
different.

Each hop MUST be resolved in the scope that **declared** the definition the kind
was read off: `extends` aliases are lexical, and a `telo#Type` reference goes
through import aliases, so a chain crossing module boundaries re-scopes at every
hop.

### 2.3 The mapping requirement

A definition that declares its own contract while **inheriting its controller**
(it `extends` a concrete kind, declares no own controller or template body) MUST
also declare the bridging mapping:

| declared      | required mapping |
| ------------- | ---------------- |
| `inputType`   | `inputs:`        |
| `outputType`  | `result:`        |

Without it the inherited controller — which understands only the shape it was
written for — would receive the child's shape unchanged. A runtime MUST NOT apply
an unmapped replacement silently; a checker MUST reject it.

A definition with its own controller or template body is exempt: its controller
IS the implementation of whatever it declares, so there is nothing to bridge.

Substitutability is unaffected by replacement. `extends` decides which slots
accept a resource; it never carried the dispatch contract. Whether a particular
slot may hold a resource whose contract differs from the slot's declared kind is
a wiring question, decided per slot by whether the caller can supply the
arguments at all.

### 2.4 Nodes typed by the declaration

A contract node MAY carry `x-telo-value-schema-from: <location>`. The value at
that node must then satisfy, **beside the node's own keywords**, every type the
location names from the declaration the contract is bound to. This is how a kind
whose instances forward caller data to resources they reference lets those
resources say what the data must be: the type is declared once, where the data
is read, and the caller-facing contract is derived from it.

**The location** is relative to the bound declaration and is one of:

- a **field name** (`contextType`) — the declaration's own top-level field;
- a **JSON Pointer** (`/providers/*/contextType`, RFC 6901 escaping) — walked
  from the declaration's root, one segment per field, where the segment `*`
  ranges over **every item of a list or value of a map**; the declaration itself
  and a computed value are no map.

**Several locations.** The annotation MAY be a non-empty LIST whose every element
is one location in any form this section admits (a field name, a JSON Pointer,
or the object form below): `[/providers/*/contextType, /resolver/contextType]`.
Every type every element reaches MUST hold — the same conjunction several items
or values of one `*` location already form — each element's `member`, when it has one,
applying to the types that element reaches. An element reaching nothing
contributes nothing. An empty list, or an element that is itself no location
(a list included), is refused at registration like an unreachable location
(below), naming the element.

**A member of the type.** The annotation's object form, `{ from: <location>,
member: <pointer> }`, reads the location as above and holds the value
to ONE PROPERTY of each type it reaches rather than to the type: the property
whose name `member` yields. `member` takes one of two spellings, told apart by
its first character. A Relative JSON Pointer from the
annotated node — a non-negative integer of levels out, then `#` (the key that
node is reached by) or a JSON Pointer to the string naming the property; `0#` is
a map value's own key, so a map typed by a model is held key by key. Or an
absolute JSON Pointer (`/key`), read from the root of the declaration holding the
value the location reached — the bound declaration for a bare field or a pointer
crossing no reference, and past references the last declaration crossed: the
property's name is the string written at the pointer there, or, the field being
absent, the `default:` the effective author schema of that declaration's kind
declares at the pointer (inheritance resolved); anything else contributes
nothing. Each type reached is paired with the member read from its own holder,
so a `*` location pairs each item's type with that item's member and never mixes
them. An absolute member is known wherever the type is, so it types a contract
node as that property's schema. **A map's
values keyed by their own key are typed on the map**: every key its annotated
`additionalProperties` (or `patternProperties` entry) governs MUST name a
property the type declares at its root, and its value MUST satisfy that
property — a key naming none is refused, as an unknown argument at a call site
and as `ERR_INPUT_INVALID` for a computed map at dispatch. A key the kind's own
schema fixes (the map's `properties`) keeps its own reading; at a fixed key the
member is that property alone, and a name the type does not declare there
contributes nothing; a type declaring no properties at its root types no key.
Inside a contract a relative member is known only where it is the node's own
key (`0#`): a property's name, or a map's key; a member any other relative
pointer names is data and contributes nothing there.

**Conditions.** The object form MAY carry `when`, a non-empty LIST of
conditions, with or without `member`; the location then asks for its types only
where EVERY one holds:

```yaml
x-telo-value-schema-from:
  - /members/*/member/contextType
  - from: /members/*/member/members/*/member/contextType
    when:
      - { at: /depth, matches: { minimum: 2 }, absent: true }
      - { at: /members/*/only, matches: { contains: { const: start } }, absent: true }
```

- `at` is a JSON Pointer from the root `from` is read from, crossing references
  by the rule below. Where its leading segments are those of `from`, a `*` among
  them is **the element the location stands on**; a `*` past that part is
  refused at registration.
- The condition holds where the value there passes the JSON Schema `matches`, or,
  with `absent: true`, where nothing is there. A member its object leaves out
  reads as the `default:` the kind's schema declares for it. `matches` compiles
  on its own and names no named shape; without it only absence holds. A
  reference `at` ends on is judged as `{ kind, name }` of what it names.
- **A value not known makes the location ask for nothing**: statically, a
  computed value at `at` or on the way to it, or a part of it that leaves
  `matches` undecided; at dispatch, one still not evaluated. A runtime judges the
  evaluated value, so a call `telo check` accepts MAY be refused when it is made.

**Crossing a reference.** When the value reached so far sits at one of the
holding declaration's reference sites — the sites the runtime substitutes with a
live instance, as its kind's schema declares them — and segments remain, the walk
continues **inside the declaration that reference names**, to any depth. Each
reference MUST be resolved in the scope of the module that declared the
declaration holding it (the bound resource's own scope only for the first one):
a bare name means that module's resource, an alias goes through that module's
imports. A value at any other path is data, whatever its shape, and the walk
continues through it as plain fields.

**A contract field past a reference resolves as a contract.** When the last
segment names `inputType` or `outputType` of a declaration reached by crossing a
reference, and that declaration does not write the field itself, the value is
the contract its kind declares for that direction, resolved to the nearest
declaration along `extends` (§2.1) and read in the scope of the definition
declaring it — so `/invoke/outputType` types a node by the invoked resource's
output contract wherever along its kind that contract is declared.

**What a location yields.** Every value the walk ends at is read as a **type
field**, in the forms `inputType` / `outputType` accept (a named type by
reference, an inline type, a raw JSON Schema), resolved in the scope of the
declaration holding it. The node's effective schema is the node as written,
without the annotation, plus an `allOf` holding every type reached — so the value
MUST satisfy all of them. Types combine by conjunction, never by merging: two
types that each close their own property set cannot both hold, and that is the
contract's answer rather than something a runtime repairs.

**Each reached type is its own document.** Its document-local references — `#`,
`#/$defs/…`, `#/definitions/…`, any `#/…` pointer — MUST resolve against that
type and never against the contract it types, so a type that names its own
definitions, or itself, constrains the value exactly as it does anywhere else,
and two reached types declaring a definition of the same name do not meet. A
reference to a named shape inside it resolves as written. Everything a runtime
reads off a declared node — a `default:` to fill (§4.2), a scalar's
representation (§4.3), a sensitive mark — it MUST read through a reached type as
through any other part of the contract.

**Nothing found contributes nothing.** A branch of the walk that reaches no value
— an absent field, a list with no items, a value that is not a container — a
value that names no type, and a declaration that does not declare the field all
leave the node exactly as written. A node no branch typed is validated by its own
keywords alone. A runtime MUST NOT raise for any of these: a referenced resource
of a kind that declares no such field is an ordinary participant.

**A refusal names who asks.** A refusal of a member missing from the value that a
reached type requires, static or at dispatch, MUST name every place of the
declaration asking for it — its location with each `*` resolved,
`members.builder.member.contextType` — since a caller sees only the combined
contract.

**When it is resolved.** The derivation is a fact about the manifest and its references, so it
MUST be resolved against the declarations as the runtime holds them — including
a reference a static checker could not follow, such as a resource a library
receives from its importer — and MUST be in force by the first dispatch. The
node's own `default:` is filled before validation like any other (§4.2), so an
omitted value is judged as its default. A static checker MUST judge an omitted
value as that default and MUST NOT judge a computed value as it: an expression
may yield what the default lacks.

**A location nothing can be written at is refused when the kind is registered**,
with `ERR_VALUE_SCHEMA_FROM_INVALID`: an annotation that is not a non-empty
string, the object form with a well-formed `member`, `when` or both, or a
non-empty list of those, a pointer with an empty
segment, a condition that is not `{ at, matches, absent }`, whose `at` holds a
`*` past the part it shares with `from` or is unreachable as a location is, or
whose `matches` does not compile on its own, a `member` that takes the key of a node reached by an index (or of the
root), a `member` pointer naming a node the schema does not declare a string —
for an absolute member, the schema of the kind itself when the location crosses
no reference slot, else of each kind the last crossed slot names, resolved in the
declaring module's scope and not judged where it does not resolve —
or a location whose segments — up to
the first reference slot — name something the kind's own author schema (with
inheritance resolved) does not declare. A segment is declared when it is a
property of the node reached (through a document-local `$ref`, an `allOf` /
`anyOf` / `oneOf` branch, or a map's value schema), or `*` at a node declaring
`items` or a map's value schema, never at the declaration's root. Past a reference slot the location continues in another declaration,
whose kind the schema does not fix, and is not judged; nor is a node typed from
elsewhere. Refusing at registration covers a dependency's kind, which a
consumer's static check does not report.

The same annotation on a **configuration** slot of a kind's `schema:` reads its
location by these rules and is a static check of the value written there; it has
no dispatch behaviour. Its literals are validated against what the location
reaches, and every expression written there — an accessor's chain included —
is held to it by its type, so a misfitting expression is refused as one that does
not fit its slot. The registration refusal covers it all the same: the
location is judged wherever the kind writes the annotation — in its `schema:`,
its `inputType` or its `outputType`, written there or in the named shape the
field names, as that field resolves — in whichever module declares the shape,
the kind's own or one reached through an import alias, with the shape's
`extends` parents folded, so an annotation a parent shape declares is the
child's — and a kind carrying an unwritable one in any of them MUST be
refused with `ERR_VALUE_SCHEMA_FROM_INVALID`. A runtime MUST read that shape
from the declarations it holds when the kind is registered, never from created
instances. A field that resolves to no declaration is not judged; it names no
contract (§5.1). A named shape's annotation is
judged per kind, against the schema of each kind whose contract field names the
shape; a shape no kind's contract field names is not judged, nor is one reached
only by a reference from inside a contract, which is not typed either. An
annotation is read at a schema position only: a property an author NAMED
`default`, `const`, `enum` or `examples` is a schema, while the value under the
keyword of that name is data, neither typed nor judged.

## 3. Binding

### 3.1 Where

A runtime MUST bind a resource's resolved contract to its dispatch entry point at
**instance creation**, such that **a resource instance is never observable in an
unbound form**.

Binding at creation rather than at each handoff is normative because the handoffs
cannot be enumerated safely: a reference reaches a consumer through injection into
its configuration, through explicit reference resolution, through scope handles,
and through the dispatch chokepoint, and a consumer that holds the instance may
dispatch it directly. Enforcing at one of those and not the others leaves the
contract unenforced on the others without any signal that it is.

How a runtime expresses the binding is unconstrained — a wrapped entry point, a
struct field, a decorator. What is normative is the invariant above, not any
particular mechanism.

### 3.2 Which verbs

| verb                | input side | output side |
| ------------------- | ---------- | ----------- |
| `invoke(inputs, …)` | bound      | bound       |
| `provide()`         | n/a        | bound       |
| `run(…)`            | bound      | not bound   |

`provide()` takes no caller arguments, so it has no input side; its result is
validated exactly as an invocable's, by the same path.

`run()` takes no caller arguments: **a run is its contract applied to the empty
call**. For an instance with an input contract a runtime MUST fill the
contract's defaults into `{}`, validate the result (`ERR_INPUT_INVALID` when the
contract refuses it), and hand the value to the runnable entry point as its
inputs — after the dispatch context, so a controller that ignores it keeps
working (`Controller.Run`'s `inputs`, `kernel/specs/controller-protocol.md`
§5.2). An instance with no input contract receives none. The value travels in
the run request, never in the dispatch context. `run()` returns nothing, so its
output side is not bound. A resource whose resolved contract refuses `{}` — a
required input, or any other keyword `{}` fails — is unsatisfiable at a run
dispatch site, and a checker MUST reject that wiring.

A task — a kind whose role's entry point is `run` — takes no arguments from its
caller and answers nothing. A call passing it arguments (anything but nothing or
`{}`) MUST be refused (`REFERENCE_KIND_MISMATCH` statically,
`ERR_REFERENCE_KIND_MISMATCH` at dispatch), never dropped; the call's answer is
`null`, and a checker types a binding read from it as `null`.

A bare `targets:` entry — an Application's, a `Telo.Target`'s, a template's, or a
sequence's own over its `with:` members — names an executable or a service and is
dispatched through its role's entry point. An operation there is invoked once with
`{}`, its output discarded and a throw failing the boot; it is a run dispatch site
in the sense above. A runtime and a checker MUST refuse an entry that is neither
executable nor a service.

### 3.3 Argument forwarding

A bound entry point MUST forward **every** argument it receives. The contract
concerns the first argument only; later parameters carry the dispatch context
(cancellation, tracing) and belong to the caller and the callee. A binding that
declares only the inputs parameter silently drops that context — a detached body
would never observe cancellation, and anything holding a resource across it would
never be released.

### 3.4 Composition with an inherited mapping

Where a child both inherits a contract-bearing parent and declares its own
contract with a mapping (§2.3), the bindings compose by position:

1. the child's contract validates the caller's inputs;
2. `inputs:` maps them onto the parent's call;
3. the parent's contract validates the mapped values;
4. the inherited controller runs;
5. the parent's contract validates its result;
6. `result:` maps it back;
7. the child's contract validates the mapped result.

A runtime MUST NOT introduce a distinct wrapping object for this case. The parent
instance is returned as-is and the mapping is bound to it, so the child remains a
parent instance for every non-dispatch purpose — lifecycle, reported state, and
any member a consumer reaches for.

## 4. Dispatch

### 4.1 Order

On a bound `invoke()` a runtime MUST, in this order:

1. produce the effective inputs (§4.2), building each value of a type declaring
   `members` (§4.6);
2. validate them against the input contract, if one resolved;
3. dispatch;
4. build each value of a type declaring `members` in the result, then validate it
   against the output contract, if one resolved.

Validation MUST happen inside the dispatch span, so a violation is attributed to
the call it belongs to.

### 4.2 Defaults

Default-filling and input validation are **one pass** over the effective inputs.

The effective inputs MUST be a copy that is **deep along every path a default can
be written to** and MAY share structure elsewhere. A flat shallow copy is
non-conforming: defaults are written at every level they are declared, so a
nested default would mutate the object the caller still holds. The set of such
paths is derivable from the compiled schema, so the copy is bounded by the
schema's defaults rather than by the size of the payload.

A default MUST be applied only where the property is absent. An explicit `null`
is a value, not an absence. The default applied is the one written on the
property's OWN schema — one written beside a `$ref` counts, one declared on the
node the reference names does not — and a checker that fills defaults before
judging a call MUST read them by the same rule.

A default at a node whose value type is held as an instance (a URL, a duration, a
timestamp) MUST be applied as the value its written literal decodes to through the
type's plain encoding — exactly the value the same literal written at the node by an
author becomes — never as the raw text. A default that does not decode is applied as
written, so the node's type assertion refuses it as it refuses such a literal.

Defaults inside composition keywords (`anyOf`, `oneOf`) are **NOT RECOMMENDED** in
a contract. Which branch a validator evaluates — and therefore which default it
applies — is implementation-defined across validators, so a contract relying on
it would fill different values on different runtimes for the same manifest. A
runtime MUST apply defaults deterministically for a given schema and input, and
SHOULD document the branch order it follows; authors who need a default on a
branching shape SHOULD lift it to the enclosing `properties` instead, where the
rule above is unambiguous.

### 4.3 Numeric representation

A runtime whose expression language produces a wide-integer type distinct from
its JSON number type (CEL evaluates an integer literal to one) MUST validate a
view in which those values are rendered as ordinary numbers, and MUST dispatch
the original values. A validator that does not recognise the wide type would
otherwise reject every computed integer reaching a declared `integer` input, for
a reason no author can act on — while converting the dispatched value would cost
a controller the full range it may need.

Defaults filled into that view are ADDITIVE, so a runtime MUST carry back only
the keys the fill added; a key the caller supplied keeps its original value. The
carry-back MUST reach values nested inside arrays: a schema may declare a default
under `items`, and stopping at the array boundary drops that fill silently.

A module's declared `variables` and `secrets` are not arguments of a call, and
take the opposite rule: a runtime MUST normalize each to the numeric
representation its entry declares — `integer` to the wide-integer type when the
value is within that type's range, `number` to the JSON number type when the
conversion is exact, anything else unchanged — once, where the values are bound
to the module (the root Application after its inputs are resolved, a Library
import after its block is decoded and validated against the library's entries
(§4.6) and before two imports of a shared library are compared). A value type
whose representation is an instance keeps it. Every reader, an expression and a controller alike, then holds
the representation the declaration names.

A number written literally in a pure `value:` step of the step grammar has no
declaration, and takes JSON Schema's own integer rule: a runtime with a
wide-integer type MUST read it as that type when it is integral and within the
type's range, and as its JSON number type otherwise — for the whole value, and
at every depth of a literal map or list. The rule is about the value, not its
spelling: `3`, `3.0` and `1e3` are integers and `3.5` is not. A runtime MUST NOT
apply it to a number an expression computes, including one computed by an
expression that is a member of a literal map or list, and MUST NOT apply it to a
result read back from a durable record, which is returned as recorded. A
runtime that substitutes values into a step body before it runs — a templated
kind resolving `self` in its body, including a resource scoped inside a body
entry, or an inherited kind's construction mapping building its parent's
configuration — MUST leave an expression in a `value:` an expression, evaluated
when the step runs against the same `self`, so that what it computes is never
read as a written number. Static analysis types the step's result by the same
rule, so a manifest multiplying a literal `3` by `2.0` is refused before it runs.

### 4.4 Serializing a wide integer

Where a value crosses a JSON boundary — a response body, a record frame, a
persisted value — a wide integer MUST be emitted as its **exact decimal digits**.
JSON places no precision limit on a number, so this is lossless, and it is what a
schema-driven serializer already produces for a declared `integer`; a runtime with
two serialization paths MUST NOT let them disagree at any magnitude. A runtime
MUST NOT satisfy this by converting to its JSON number type, which silently loses
precision beyond 2^53, and MUST NOT emit a quoted string, which changes the type a
receiver sees.

How a runtime achieves this is its own affair: the Node kernel installs
`BigInt.prototype.toJSON` over `JSON.rawJSON` at boot, a runtime whose integers
are already a JSON number type needs nothing.

Two destinations are NAMED exceptions, because their own wire formats mandate
otherwise and both are read by a receiver that cannot hold the value:

- the `otlp` log encoding, whose 64-bit fields are quoted decimal strings
  (`kernel/specs/logging.md` §11.3);
- the `json` log encoding, which degrades a value beyond the safe-integer range
  to a decimal string for the same reason.

A runtime MUST NOT extend this list to a general-purpose boundary. An exception
is a property of the destination format, never of the value.

### 4.5 What validation exempts

Validation MUST skip every node whose declared value type is `live`, **in both
directions**, wherever that node appears — a property, an array item, a union
branch. Live values travel on inputs as much as on results, and the value at such
a node is a live object, not data: traversing it is the same defect as walking a
live resource instance that occupies a declared reference slot.

Exemption is a property of the TYPE, never of a position: a rule that skipped
only a marked PROPERTY would leave an array-of-streams element constrained even
while descending into it. It is also exemption from VALIDATION and never from
TYPING — a live type's declared type arguments remain visible to every static
check that reads them.

Validation MUST NOT descend into reference-typed properties for the same reason.

### 4.6 Declared scalars and plain-encoded text

A produced value MUST be normalized, along exactly the paths the resolved
`outputType` declares a scalar at, to the representation that declaration names:
a declared `integer` (and every `json` value type carrying the CEL type `int`) to
the runtime's wide integer, a `number` to its JSON number, and a value type
carrying the CEL type `uint` to its unsigned integer. Only an EXACT conversion is
performed — a fractional number at an integer slot, or a magnitude the target
representation cannot hold, MUST arrive unchanged so the value is rejected rather
than quietly repaired. On the way out the next reader is the expression language,
which already types the declaration. On the way in the controller MUST receive its
arguments as the call site produced them — it is host-language code — but wherever
the resource evaluates an expression over them, `inputs` MUST be read normalized
along the resolved `inputType`'s declared scalar paths, without rewriting the value
the controller holds. A transport reading a value from outside the runtime against
a declared schema (a request body, query, params or headers) MUST normalize it the
same way before an expression reads it.

A value type whose representation is an INSTANCE holds that instance in both
directions. Text is read into one only where the value arrives from outside the
runtime — and, for a type whose entry declares an `integerForm`, so is a JSON
integer, read as the text `<integer><unit>` through the same encoding (a
`Telo.Duration`'s `250` is `250ms`). The integer form admits only an integer every
runtime reads exactly (magnitude at most 2^53 − 1, a number with a zero fraction
counting as the integer it equals), and the encoding's own grammar and range
decide the rest, so a negative integer is a negative duration exactly as `-250ms`
is. A digit-only STRING is text and is read only as text, and an expression's
integer is never read through the integer form: a computed value must already be
the instance. A conforming runtime MUST decode text, and an integer at a slot
whose type has an integer form, at exactly these sites, each against the schema
the site resolves to:

- a resource's own configuration, against its kind's schema;
- an Application `variables:` / `secrets:` env value, and the `default:` standing
  in for an unset one, against that entry's residual schema;
- an import's `variables:` / `secrets:`, and the library `default:` standing in for
  an entry the import does not supply, against the library's declared entry —
  decoded when the import initializes, then validated against that entry;
- every slot a resource writes whose schema comes from ELSEWHERE — a call's
  argument map (a step's `inputs:`, the map a reference slot names through its
  `inputs:` pointer, a template definition's top-level `inputs:`, a boot target's
  inline step), an `x-telo-schema-from` slot and an `x-telo-value-schema-from`
  slot — decoded when the resource holding them is CREATED, not per dispatch;
- a value a transport receives — an HTTP request's body, query, path parameters
  and headers — against the schema its route declares, before the handler sees
  it. The runtime offers controllers this decoding as a context service
  (`ResourceContext.readPlainEncoded` in Node), which also refuses text the
  encoding does not read with `ERR_INPUT_INVALID`; a transport documents and
  validates such a slot as the TEXT a client sends (`type: string, format:
  date-time` for a timestamp).

At a union (`anyOf` / `oneOf`) the value is decoded against the one branch it is
written against. Where every branch a text or an integer fits is a value type with
a plain encoding — `anyOf: [Telo.Duration, Telo.Timestamp]` — that branch is the
ONE whose encoding reads the value: `2s` is a duration, `2026-01-01T00:00:00Z` a
timestamp, and an integer the type declaring an integer form. A value two branches'
encodings read, or none, selects no branch and is left as written. A union holding
any other branch (a plain `string`) is never narrowed this way, since that branch
reads the text as itself. Every site above, and a static checker, selects the
branch by this one rule.

The decoding MUST use the type's declared plain encoding and nothing else, and
text — or an integer — the encoding does not read MUST be left as written so the slot's own
assertion refuses it — with the same message the static checker produces —
wherever the runtime validates that slot: a configuration at creation, an
argument map at its dispatch. A slot whose schema is DERIVED from another kind's
(`x-telo-schema-from`, `x-telo-value-schema-from`) is decoded at creation and
asserted statically only, since no runtime reader validates a slot against a
schema borrowed from another kind. A COMPUTED value is never decoded (it must
already be the instance), and neither is text an embedding tag produced: a
runtime MUST decode before it resolves embeds, so a file's contents are never
read as an encoding.

A value type declaring `members` (`Telo.Url`) is BUILT, not only decoded: its text,
or an object of its members, becomes the instance, held to the slot's type
arguments. Beyond the sites above, a conforming runtime MUST build such a value in
BOTH directions of a bound contract — a call's arguments before they are validated,
a result before it is validated — since an expression may produce the text or the
object at either, and a transport's inbound value through the same context service.
A value built at a contract boundary joins no redaction set — a set grows by one
text per distinct value, and a dispatch site sees a new value per call — and is
protected by the value rule of the logging spec (`kernel/specs/logging.md` §14),
which every observability writer applies wherever the value is written. One that
does not build is the TYPE's
refusal, but at a contract boundary it is never raised in place of the direction's
code: it is carried INSIDE `ERR_INPUT_INVALID` / `ERR_OUTPUT_INVALID` (§5.1), as
an entry of the error's data, so the set of codes a dispatch can raise stays the
closed ambient union whatever value types exist.

A HOST PATH (`Telo.HostPath`, a `json` value type declaring `fromHost`) is
absolute wherever it is held, and the `x-telo-type` assertion refuses a relative
one — judged host-neutrally, so a POSIX path, a drive-letter path and a UNC path
are absolute on every host. The one site a relative host path is READ is the
Application `variables:` / `secrets:` site above: a conforming runtime MUST
resolve every host path in that value against the entry's `fromHost` anchor
(`working-directory`: the process working directory) before validating it. A
compile-eval expression at a host-path slot is only a placeholder when the
configuration is validated, so its RESULT MUST be refused at creation when it is
relative (`ERR_HOST_PATH_RELATIVE`). `!module-path` and `!native-path` resolve to
an absolute path at creation, beside the embeds.

### 4.7 Writing for a reader outside the runtime

A value written where the reader is not a Telo runtime — a transport body and its
OpenAPI document, a log line (`json`, `pretty`, `otlp`), a debug-wire trace
payload, a runner session event, a CLI JSON document — MUST be written in the
PLAIN encoding, keyed on the value, and MUST NOT carry the typed frame's `$telo`
tag (`durable-execution.md` §6), whose readers are Telo runtimes alone:

- a timestamp as RFC 3339 text in UTC, a duration as seconds (`"5400s"`), bytes
  as base64url without padding — each value type's declared `encoding`;
- a `uint` as its exact decimal digits, as §4.4 writes an int;
- NaN, +Infinity and -Infinity as the strings `"NaN"`, `"Infinity"` and
  `"-Infinity"` (the protobuf JSON mapping, which OTLP/JSON also follows), and a
  negative zero as `0` (RFC 8785);
- a map whose keys are not all strings as an object keyed by each key's text
  (`1`, `true`). Two keys whose text is one — `1` and `"1"` — MUST be refused
  rather than one of them dropped.

A reader recovers the type from the schema it was promised. Two destinations keep
their own rendering of bytes, because their formats define one: a log record's
`bytes` attribute (base64, or a blob pointer on the debug wire — `logging.md`
§6.1), and a debug-wire payload's byte buffer, offloaded to its blob store.

### 4.8 The argument map at a paired site

A call's argument map is PAIRED with its target by the property a reference
slot's `x-telo-ref` `inputs:` pointer names, read against the object enclosing
the slot, or by the property a step item marks `x-telo-topology-role: inputs`.

An omitted argument map at a paired site dispatches exactly the `default:` its
property declares; a property that may be omitted declares one, as a literal
object. A property the enclosing object requires is never omitted and needs none.

A written map is dispatched exactly as evaluated: nothing spread, nothing nested,
and a written `{}` is `{}`.

A reference slot may also declare `completedWhen: <pointer>`, anchored as
`inputs:` is, naming a sibling its schema declares `type: boolean`. Where that
sibling holds a literal `true`, the target obtains every input the map leaves
unbound before it runs, so a static checker MUST NOT refuse a required input
missing from the map there; it still refuses a key the contract does not declare
and a value of the wrong type. Absent or `false` — or written as an expression —
it changes nothing. The target's own rules are what guarantee completeness. A
`completedWhen` naming no boolean sibling, or on a slot pairing no `inputs:`, is
refused at the kind (or the named shape declaring the slot) and when it registers.

A static checker MUST judge an omitted map as that literal default against the
target's resolved input contract, and report what it finds at the reference — the
slot, or the step's invoke field — since no map exists to point at. It MUST refuse
a kind whose paired property may be omitted with no `default:`, or with one that
is not a literal object (`ARGUMENT_MAP_DEFAULT_INVALID`, at the declaring module).
Where a kind published before this rule declares no default, its consumers' sites
stay unjudged. A runtime MUST NOT write the default into the declaration: it is
filled where the dispatch reads it.

A reference slot may declare `inputType: <schema>`, an object schema whose
`properties` name the members the slot's HOLDER passes the target itself. The
author's map then supplies the rest: a static checker MUST refuse a map writing a
member `inputType` names (`CONTRACT_INPUTS_MISMATCH`, at that key), a member the
holder passes that the target's input contract does not admit, and a required
input neither supplies (`CONTRACT_SLOT_INPUTS_UNSATISFIABLE`); an `inputType`
that is not a schema object with a `properties` map is refused at the kind
(`X_TELO_REF_INVALID_INPUT_TYPE`). At dispatch the runtime merges the holder's
members into the evaluated map before the contract is applied; a member both
write is `ERR_INPUT_INVALID`, carrying one `data.issues` entry per member. The
Node kernel takes the holder's members as `ctx.invoke`'s `holderInputs` option;
the controller protocol's `Dispatch.Invoke` does not carry them yet.

### 4.9 Held streams

A run of a scope (`x-telo-scope`) ends only when its holder has produced the run's
value **and** every stream that left the run has settled — finished, failed, or
cancelled by its consumer. Every runtime that hosts scopes MUST implement this
section; a runtime hosting none (the Rust kernel today) has no held stream.

**What is held.** A stream reachable through maps and lists from a value leaving a
scope run is held: the run's produced value, and the inputs of a detached or
trigger dispatch issued inside the run. So is a stream leaving a dispatch that owns
a held stream (a stream derived from one), and a stream reachable from an item of a
held stream, found as the consumer pulls that item. A runtime MUST wrap a held
stream to observe its settlement, MUST NOT pull ahead of its consumer or buffer an
item, and MUST NOT wrap, track or cancel a stream found anywhere else: a stream
that leaves no scope run and no dispatch owning a held stream reaches its consumer
as the identical object. A stream inside a host object
that is neither a map, a list nor a stream is outside this section.

**Where values are walked.** A runtime walks a value for streams only at a scope
run's end, at a detached or trigger dispatch whose issuer is inside a scope run or
owns a held stream, and at the return of a dispatch that owns a live held stream.
No other dispatch's value is walked. A walk MAY skip a subtree whose resolved
contract admits no stream at any depth (every object closed, no live value type).

**Where instances may be replaced.** A runtime that may replace an instance while it
runs (a watch run) also has to know when the instance's last dispatch has ended,
which a stream it returned outlasts. In such a run alone it MAY walk every value a
dispatch returns and observe how each stream in it is read. It still MUST NOT wrap or
cancel one that is not held: the stream reaches its consumer as the identical object.

**Owners.** Every dispatch has an owner of its own, carried as the invocation
context's opaque `owner`: inherited by every context derived from it, replaced by
the runtime at each dispatch. A dispatch is detached or trigger when its context's
owner is not the owner of the dispatch that issued it — for work run detached
(`ctx.runDetached`), the dispatch that started the work. A held stream found in a
dispatch's returned value is registered with the owner of the context the dispatch
was issued under; one found in a detached or trigger dispatch's inputs, with that
dispatch. A dispatch's ownership closes once it has produced its value (or failed)
and every held stream leaving it has settled; the runtime then cancels every held
stream it still owns. A derived stream therefore keeps its source alive: the
source's owner is among the derived stream's producers and closes only once the
derived stream settles.

**Roots.** A context a source minted by the runtime's cancellation-source factory
carries (`ctx.createCancellationSource()`, `Cancellation.Create`) is a root owner:
it owns until the source is disposed or cancelled, and then cancels what it owns.
The boot runner opens one owner for its whole `targets:` run, closed when the last
target returns. A context carrying no owner the runtime minted — the bare root
`ctx.rootContext()`, a source the SDK's free function made, a context written as a
literal — owns nothing: a held stream that would be registered with it, or with a
closed owner, is cancelled at once.

**Settlement and refusal.** A held stream settles when every iterator opened on it
has settled; one no iterator opened settles when its owner closes. A pull of a
cancelled held stream, and an iterator opened on one that has settled, raise
`ERR_INVOKE_CANCELLED`, the message saying why: the stream reached a caller that
opened no context (naming the fix), the dispatch or inbound work that received it
ended without reading it, or it was already consumed and its scope has ended.

**Teardown.** A run no stream leaves is torn down before its handle returns, a
failure raised to the holder. Otherwise the handle returns the value at once and
the run is torn down once those streams settle and every run opened inside it has
been torn down; a failure of that teardown is reported on the holder's log under
`scope.teardown.failed`. Detached work started inside a run holds what its issuer
holds until its first dispatch has walked its inputs. A runtime shutting down, or
tearing the holder down, cancels a pending run's held streams first and then waits
for its teardown.

### 4.10 The attempt record

A retry loop MUST NOT repeat an attempt after which a call may have taken effect,
where the call's kind says which of its failures prove that nothing did. A loop whose
kind promises at-least-once delivery of a message is the exception: it repeats an
unknown outcome, MUST bound the calls it makes for one message, lapsed claims
included, MUST hand the call an identity that is the same on every repeat, and MUST
NOT declare `honorsRetryable`. The
failure reaching the loop cannot tell: a deadline replaces it, and turns an answer
that came late into a failure too. So each attempt has a **record**, carried as the
invocation context's `attempt` and inherited by every context derived from it.

**The marked codes.** A code is *retryable* for a kind when any declaration along
its `extends` chain marks it `retryable: true` (§5.3) and the chain declares the
`repeated` hazard (`execution-zones.md` §4.3.1); a chain declaring none has no
retryable code. A code is *unretryable* for a kind when any declaration along the
chain marks it `retryable: false`, whatever hazard the chain declares. A runtime
computes both sets once, when the kind is registered.

**The unretryable failure.** The mark `false` belongs to the failure, not to a call
or to its code. A runtime MUST set it on a structured failure where the dispatch of
a kind with that unretryable code returns it, and MUST NOT remove it. The failure
carries it outward for as long as it passes unchanged, a `rethrow:` included. One
that a handler caught carries nothing further: what the handler raises in its place,
the same code included, is a failure of its own. The mark is never shown to a
manifest: an error binding and a serialized failure do not hold it, while a failure
crossing the controller protocol does (`controller-protocol.md` §3.2).

**Opening.** A loop opens one record per attempt and dispatches the attempt under
it: a step's `retry:`, an Application's `targets:` entries included, and any
controller whose kind declares `honorsRetryable`. A loop holding no context to
derive from derives from the uncancellable root, so no retry runs without a record.
A record opened under another is written into both, so a call blocking an inner
attempt blocks every enclosing one at once.

**Writing.** A dispatch of a kind with retryable codes, under a context carrying a
record, is written:

- it is **entered** once its inputs satisfied its contract, just before its
  controller runs, as a call that may have taken effect. A call refused by a
  cancelled context, or by its own input contract, is not entered;
- a call that is **cleared** — a value at an input its contract marks
  `x-telo-idempotent-input`, read in the order `execution-zones.md` §4.3.1 gives,
  from what the call sends and the configuration the kind declaring the contract
  received — is not entered. A contract the resource writes itself, and a shape
  some configuration varies, hold no mark. A `true` mark is met by any value but null, an `enum`
  mark by a literal it lists, a mark on a list's items by every item meeting it;
- it is taken back only when it fails with a retryable code of its kind. Any other
  failure, an uncoded one and a result leave it standing. So does a call still
  running when its attempt ends;
- its controller, and all it dispatches, runs under no record: the kind's own
  verdict stands for its whole call. For a task returning effects, the call ends
  when they have executed.

A **guard's completion clears its contents**. A guard is a slot whose zone declares
`idempotent` and not `repeated` (`execution-zones.md` §4.3.1), of a holder whose call
is cleared, or whose contract marks no member; a contract holding a shape some
configuration varies is one whose marks are unknown, so its slot is none. What the
slot dispatches, which runs in the zone the holder opens there, is entered as any
call is, and:

- once the holder's call returned, every entry from inside the guard is taken back,
  that of a call its body caught, or left running, included. A repeat replays what
  the guard recorded;
- a holder that failed takes nothing back: each entry stands as its own call left it;
- while the holder's call runs, it stands in the record itself, as a call that may
  have taken effect;
- a holder requiring an `atomic` zone has recorded its key only once that zone is
  committed. Its entries are taken back when the call that opened the outermost
  `atomic` zone meeting the requirement returns, and never when that call failed or
  was opened outside every attempt.

Taking back reaches every enclosing attempt, as entering does. It is the runtime's
own, off the annotations: a guard's controller does nothing for it.

Concurrent calls of one attempt are written alike, and any one standing blocks it.
Detached work carries no record. A call no static check can see — its inputs
composed in code — is written as any other.

**Reading.** Having caught a failure, a loop re-attempts only when, in this order:
the failure is none a loop never repeats (one carrying the unretryable mark, a
`nonRetryable` code, a cancellation, a suspension, a contract error); budget is left;
the record is clean. Otherwise it raises the failure it caught, unchanged, having
waited nothing. A loop that promises at-least-once delivery MUST likewise not repeat
a call whose failure carries the unretryable mark. A loop stopped by the record alone MUST
log `telo.retry.withheld` at `warn` before raising it, with `error.type` (the
failure's type, `tracing.md` §3), `telo.resource.kind` and `telo.resource.name` (the first call that
blocked it), `telo.retry.attempt` (the attempt that failed, from 1) and
`telo.retry.attempts` (the re-attempts the policy allows).

A record is never journaled. A durable retry journals a due time only for an
attempt it decided to repeat, so a withheld failure is the step's outcome; an
attempt cut off by a crash runs again as the re-run §4.3.1 of
`execution-zones.md` governs.

**Polyglot debt:** the Rust kernel runs no retry loop; it owes the record, and the
controller protocol's `Attempt.Open` / `Attempt.Close`, with its first one.

## 5. Errors

### 5.1 Codes

| code                        | raised when                                              |
| --------------------------- | -------------------------------------------------------- |
| `ERR_INPUT_INVALID`         | inputs did not satisfy the resolved `inputType`           |
| `ERR_OUTPUT_INVALID`        | a result did not satisfy the resolved `outputType`        |
| `ERR_CONTRACT_UNRESOLVABLE` | a declared contract resolved to no schema at all          |
| `ERR_VALUE_SCHEMA_FROM_INVALID` | a kind's `x-telo-value-schema-from` names a location nothing can be written at (§2.4); raised at registration |
| `ERR_SCHEMA_NESTING_EXCEEDED` | validating against the contract nests past the engine's stack; nothing was judged. Outside the ambient union (§5.2) |

A declared contract that cannot be resolved — a named type that never registered
— MUST raise rather than degrade to "unvalidated". Silently disabling
enforcement is the failure mode nobody notices: every later call passes because
nothing is checking. It is a distinct code because nothing is wrong with the
data; the contract itself is unusable.

A violation MUST be raised as a **structured** error carrying its code, not a
plain one. A runtime that assigns a generic code to unstructured failures would
otherwise make a contract violation indistinguishable from a crash inside a catch
block, leaving an author unable to match it or to rethrow it faithfully.

The message MUST identify the target, the direction, and the offending detail. A
caller several steps away cannot otherwise tell which boundary rejected the value
or which side supplied it. A value the contract's schema refuses is described in
the detail as plain JSON — an instance value in its type's plain encoding (an
instant in RFC 3339, a duration as `"5400s"`, bytes as base64url), a value holding
a sensitive member as `[redacted]`.

Every refusal a schema makes under `ERR_INPUT_INVALID` / `ERR_OUTPUT_INVALID` — a
bound contract's in either direction, a module function's arguments or result, an
error's `data` its kind does not declare — MUST carry `data: { issues }`, one finding
per refusal in the issue vocabulary as `readPlainEncoded` maps them below: a value
type that does not read is `format` / `{ format }`, a missing property `required` /
`{ missingProperty }` (its pointer naming the property), anything else `invalid`
with no params. No issue quotes the value. The built-in entries of the two codes
(`sdk/error-codes/`) declare that `data`: `null`, or an object holding `issues`, so
a `catches:` entry naming the code reads `error.data.issues` behind a null guard.
`kernel/contract-refusal-conformance/` pins the code, message and `data` every
kernel answers.

A value type's own refusal at a contract boundary — a value of a type declaring
`members` that does not build (§4.6) — MUST be raised as the direction's code, never
as the type's own: the type's code (its `acceptsText.code`, `ERR_`-prefixed, e.g.
`ERR_URL_INVALID`) is data an entry declares, and raising it at dispatch would widen
what every dispatch can throw with every new value type, beyond what any `catches:`
list, coverage check or retry exclusion can model. The error's data MUST carry one
entry per value that did not build, under `issues`, each a finding in the issue
vocabulary (`sdk/issue-keywords/`) — its `pointer` (a JSON Pointer into the inputs or
the result, `/url`; the empty pointer for the value itself), `keyword: format` and
`params: { format: <the type's name> }` — beside the type's `code`; the reason is no
member of an entry, and the rendered text MUST carry each entry with its reason
(`/url: ERR_URL_INVALID: not a Telo.Url — <reason>`). Neither MAY quote the value,
which may hold a credential. A transport's inbound value that its slot's schema
refuses (`readPlainEncoded`) carries its findings under `issues` the same way: a
value type that does not read is `format` / `{ format }`, a missing property
`required` / `{ missingProperty }` (its pointer naming the property), anything else
`invalid` with no params — so one `issues` list never holds two shapes. The same
entry is what an application's `ERR_MANIFEST_VALIDATION_FAILED` carries for an
environment value or a `default:` of the type; at a resource's creation, at an
import's field-by-field need supply and at an import's `variables:` / `secrets:`
(§4.6) the type's code is raised as itself, naming the import and the variable
there. Any other mismatch between an import's supply and the library's declared
entry is `ERR_RESOURCE_SCHEMA_VALIDATION_FAILED` (a relative host path
`ERR_HOST_PATH_RELATIVE`), naming the import, the variable and the failed keyword,
rendered from the failure's issue rather than from a message quoting the value.

### 5.2 Status against declared unions

These codes, and `ERR_FUNCTION_FAILED` (§7.3), form an **ambient** union: they are
raised by the runtime for every kind alike, not declared by any kind.

- A `catches:` entry MAY name one, and a checker MUST accept it and MUST
  type-check it against this set exactly as it does a declared code.
- A kind's declared-throws completeness rule MUST NOT count them. Folding them
  into every union would make every bounded catch block incomplete at once.
- A kind MUST NOT declare either code in its own `throws:`. The contract is
  enforced in one place, so declaring it in a second would describe the same
  failure twice and diverge.
- A retry policy MUST NOT re-attempt one: each is a verdict on the shape of the
  call, or on a synchronous call that fails the same way again.

### 5.3 A declared union as a ceiling

A kind's `throws:` is the third part of its contract. A `Telo.Abstract` MAY
declare one, as a literal `codes` list only (`inherit` and `passthrough` need a
body, which an abstract does not have, so neither key is admitted). A literal
`codes` list is legal on a kind of every declarable role — a service
declares the refusals it answers with, and their display messages (§5.4) — but only a kind
whose role is dispatched by `invoke` or `run` feeds a throw union or a ceiling.

- The nearest ancestor along `extends` that declares a literal `codes` list,
  abstract or concrete, is the **ceiling**. A definition whose literal codes
  include one the ceiling does not MUST be refused at registration
  (`ERR_THROWS_NOT_SUBSTITUTABLE`), and a checker MUST report it
  (`THROWS_NOT_SUBSTITUTABLE`).
- A descendant's own list replaces and never merges, as §2.2 requires of every
  contract part. The per-dispatch undeclared-code check against the
  implementation's own list makes the ceiling hold transitively.
- Which input raises a code (`x-telo-raises`) is no part of the ceiling: a
  descendant replacing `inputType`, or a resource writing its own, may raise a
  code of the list at every call. A checker judging a library against the kind of
  a `resources:` entry MUST therefore report a supplied resource that raises such
  a code at every call, or on another input that kind declares
  (`RESOURCE_INPUT_NOT_SUBSTITUTABLE`, at the import). An input the kind's contract
  does not declare does not count. A runtime refuses nothing here: the code is
  within the ceiling.
- An ancestor whose block is `inherit` or `passthrough` bounds nothing of its
  own and is looked past, so a literal list above it still bounds everything
  below it. A definition whose own block is one of them is not judged at
  registration.
- The shape of a `throws:` block, and which roles may carry
  `inherit` / `passthrough` and contribute to unions and ceilings (the
  `throwsAllowed` roles, `Telo.Operation` and `Telo.Task`; a
  kind of any other role may carry a literal `codes` list only), MUST be the same
  rule for a checker and a runtime.
- A code's entry MAY state `retryable`. `true`: after this failure nothing took
  effect, so the same call may be made again and may succeed. `false`: the same call
  made again fails the same way. A code stating neither promises nothing. Unlike the
  list, a mark is **inherited per code** along `extends`: it survives a descendant's
  own `throws:`, which can neither remove nor change it. A retry loop reads both as
  §4.10 states. A runtime MUST refuse at registration
  (`ERR_THROWS_RETRYABLE_INVALID`), and a checker MUST report
  (`THROWS_RETRYABLE_INVALID`):
  - `true` on a `Telo.Definition` whose chain declares no `repeated` hazard, where
    nothing would read it since every failure is already retried. It is legal on any
    `Telo.Abstract`, and `false` is legal everywhere;
  - a mark contradicting the one an ancestor states for the same code.
- A checker resolving what a dispatch MAY throw through a target known only by
  its kind (a library's resource input) MUST read the nearest declared list along
  that kind's chain, and MUST treat a chain declaring none as unbounded, never
  as empty.

### 5.4 Display messages

A structured error carries two messages. `message` is the developer's, for logs
and traces. `displayMessage`, when present, is the text a person is shown for
the failure, as a text record (`{ text, context, lang, computed }`) in the
language it was written in, whose values are its `data`. A code's entry in
`throws.codes` MAY declare `displayMessage`, a `Text` in the declaring module's
`lang:` whose placeholders name only required string or number properties of the
entry's `data` schema (`MESSAGE_PLACEHOLDER_UNBOUND` /
`MESSAGE_PLACEHOLDER_VALUE_UNSUPPORTED`, the runtime refusing the same at
registration as `ERR_<code>`). The ambient codes (§5.2) carry built-in English
display messages, the `errorCodes` section of the built-in vocabulary.

Where a structured error leaves a dispatch, a runtime:

- MUST, when the dispatched kind declares the error's code with a
  `displayMessage` (the nearest declaration along `extends`) or the code is
  ambient, first validate the error's `data` (absent read as `null`) against that
  entry's `data` schema when it declares one, and on a mismatch raise
  `ERR_OUTPUT_INVALID` instead, with `data` `{ code, data, issues }` naming the
  original code — so rendering a display message never fails;
- MUST then attach the entry's display message, unless the error already
  carries one: one attached nearer the failure is never replaced;
- MUST NOT validate the data of a code no entry gives a `displayMessage`.

A `throw` step is `{ code, message?, displayMessage?, data? }`. `message` is a
string and may be computed. `displayMessage` is a literal `Text` with values from
`data`, a caught error's display message, or null; any other expression there is
refused (`TEXT_ARGUMENT_COMPUTED` / `ERR_TEXT_ARGUMENT_COMPUTED`). The error's
developer message is `message` when given, else the display message formatted in
its own language with `data`, else the code. A `throw` running inside a `catch:`
branch records the caught failure as the new error's `cause`, which the log
record's cause chain writes and which no catch context, controller-protocol
payload or durable record carries.

A `rethrow: {}` step re-raises the failure the in-scope `error` names unchanged —
its code, both messages, data, cause and stack. It is legal only where the
nearest `x-telo-error-context` region enclosing it binds an `error` that cannot
be null (a `catch:` branch at any depth); in a `finally:` or outside every
region a checker MUST report `RETHROW_WITHOUT_CAUGHT_ERROR` and a runtime MUST
raise `ERR_RETHROW_WITHOUT_CAUGHT_ERROR`. Its contribution to a throw union is
the enclosing `try`'s propagated union, as for `code: !cel "error.code"`.

A controller rethrowing a failure MUST carry its `displayMessage` unchanged; one
rendering a refusal outside any dispatch reads its kind's entry through
`ctx.declaredDisplayMessage(code, data)`, which applies the same validation.

### 5.5 Failure trace

A failure carries the path it took through the manifest as **frames**, so a log
names the resources and manifest lines it passed through rather than the host
code that ran them.

**A frame** is `{ kind, name, module?, pointer?, position? }`: a resource, the
module declaring it, an RFC 6901 pointer into its declaration, and `position`, a
`{ line, column }` (1-based) in the module's file. `position` MUST be given only
under the rule `location` (the controller protocol's error payload) follows: for
a declaration the load read from a file, whose written document agrees with the
declaration along the pointer. A template body's entry, a `base:` parent and a
scope member are named with no position.

**Frames are added on the failure path only, at each exit a failure leaves.** A
dispatch that succeeds records nothing. Frames are listed innermost first.

- At a dispatch exit a runtime MUST add, when the failure has no frames yet, the
  frame of the target (an empty pointer, positioned at its declaration), and then
  MUST always add the frame of the caller, its pointer the call site.
- The call site is the dispatch context's `calledAt`, beside `inputsAt` and
  handled like it: an RFC 6901 pointer read at that one dispatch and never
  inherited by a nested one. The step engine MUST state it for every step
  (`/steps/1`; a nested step at its full path), the boot runner for every target
  (`/targets/0`), and a router for a route's handler (`/routes/3/handler`). A
  dispatch that states none gives the caller's frame with no pointer.
- A failure in a resource's `create()`, `init()` or `run()` MUST carry that
  resource's frame; one in a boot target adds the Application's frame at
  `/targets/<i>`.
- Frames are bounded at 64. Past that the innermost are kept and
  `dropped_frames_count` says how many were cut.

**Frames follow the failure.**

- `rethrow: {}` keeps them, and the exits above keep adding.
- A `throw` step starts a fresh trace with its resource's frame, pointed at the
  step. Inside a `catch:` its `cause` keeps the caught failure's frames.
- A retry raises the frames of the last attempt.
- When a runtime wraps a thrown value (`ERR_EXECUTION_FAILED`,
  `ERR_FUNCTION_FAILED`), the wrapper carries the frames and the wrapped value
  becomes its `cause`.
- A controller rethrowing a failure carries its frames unchanged.
- Frames belong to the thrown value. One value raised twice — held and thrown
  again by a controller, outside `rethrow: {}` — keeps the frames of its first
  path and adds those of its second.
- Frames are diagnostic only. They MUST NOT appear in a catch context (`error.frames`
  is `CEL_UNKNOWN_FIELD`), in a durable record or in a trace payload. `location`
  is unchanged.

**A host stack is recorded only for an uncoded failure.** An entry of the error
value (the error or any `cause`) whose own thrown value has no non-empty string
`code`, or whose code is `ERR_FATAL`, carries `host_stack`, as does one an
out-of-process controller's SDK reported with a `hostStack` (a panic); every
other coded failure carries none. There is no switch and no environment variable. How frames and
`host_stack` are written is the log record's `ErrorValue` (`kernel/specs/logging.md`
§4.2).

**Polyglot debt.** The Rust kernel builds frames with `kind`, `name` and `module`
only; pointer and position are not yet given, and `calledAt` is not yet read.

## 6. Conformance

A conforming runtime:

1. resolves contracts per §2, nearest-declaration and never merging;
2. rejects an unmapped replacement on a controller-inheriting definition (§2.3);
3. binds at creation so no instance is observable unbound (§3.1);
4. binds `invoke` and `provide` and not `run` (§3.2);
5. forwards every dispatch argument (§3.3);
6. fills defaults over a copy deep along default-bearing paths (§4.2);
7. validates both directions, exempting streams in both (§4.5), over a view where wide integers read as numbers (§4.3);
8. serializes a wide integer as exact decimal digits at every JSON boundary but
   the named log encodings (§4.4);
9. raises the ambient codes structurally, and excludes them from declared-union
   counting (§5);
10. raises rather than silently skipping when a declared contract resolves to no
    schema (§5.1);
11. refuses a definition whose literal throw codes exceed its ancestor's
    ceiling (§5.3), attaches declared display messages and validates their data
    where an error leaves a dispatch, and refuses a `rethrow` with no caught
    failure in scope (§5.4);
12. binds module calls per module scope at creation, refusing and deferring as
    §7.1 states, and evaluates them as §7.2 and §7.3 state;
13. binds every function's `call` and hands a native function's controller the
    function context, as §7.4 states;
14. types a contract node carrying `x-telo-value-schema-from` by every type its
    location — or every location of its list — reaches, resolving each reference crossed in the scope of the
    module that declared its holder, leaves a node nothing typed as written, and
    resolves each reached type's document-local references against that type,
    and refuses an unreachable location at registration in every position a kind
    writes the annotation — in its `schema:`, its `inputType` or its
    `outputType`, written there or in the named shape the field names,
    resolved across imports and with its `extends` parents folded (§2.4);
15. adds frames only on the failure path as §5.5 states, bounds them at 64 with
    `dropped_frames_count`, keeps them out of every catch context, durable record
    and trace payload, and records a host stack only for an uncoded failure.
16. dispatches an omitted argument map at a paired site as its property's
    `default:`, and a written one exactly as evaluated (§4.8).
17. repeats an attempt of a retry loop only while its record is clean, and says on
    the log when the record alone stopped one; marks a failure of an unretryable
    code where its call returns, and repeats none carrying the mark (§4.10); refuses
    a misplaced or contradicted `retryable` (§5.3).

## 7. Module functions

A callable resource (a kind whose role is `Telo.Callable`) is reached from a CEL expression
through a module name — `Self.fn(…)`, `<ModuleName>.fn(…)` or `<Alias>.fn(…)` —
and never dispatched. This section is what a runtime does with such a call. A
runtime that evaluates no CEL hosts no functions and is exempt.

### 7.1 Binding

A runtime MUST bind every module call a resource's manifest makes when it creates
that resource, before any of the resource's expressions evaluate — including a
call in a branch that never runs. The call resolves in the module whose names it
was written with: for a template body, the module that DEFINED the template.

- `Self.<name>` / `<ModuleName>.<name>` names a resource that module declares;
  `<Alias>.<name>` one the import's library lists in `exports.resources`.
- A name no resource answers to is refused with `ERR_FUNCTION_UNRESOLVED`, a
  declared but unexported one with `ERR_FUNCTION_NOT_EXPORTED`, and a resource
  whose `extends:` chain does not reach `Telo.Callable` with
  `ERR_FUNCTION_NOT_CALLABLE`.
- A callee that exists but has not initialized MUST defer the caller as a pending
  reference does (`ERR_LOCAL_REF_PENDING`, or `ERR_CROSS_MODULE_REF_PENDING`
  through an import), and the call is a dependency of the caller for ordering,
  failure attribution, teardown and reconciliation. A body that calls itself,
  directly or through another function, is therefore a dependency cycle, and MUST
  be refused with `ERR_CIRCULAR_DEPENDENCY` before any resource in it is created.

Only a created resource's manifest binds. An expression evaluated outside one — an
Application's `logging:` block, resolved while the application loads, and a type
rule's `condition`, evaluated against the value alone — has no function in scope,
and a call there fails.

A binding is made once per module scope per qualified name — two isolated imports
of one library bind twice, a shared one once — and evaluating a call MUST NOT
resolve it again. When the callee is withdrawn its binding MUST be dropped, and an
evaluation that still reaches it fails as a cancellation.

### 7.2 Arguments

A call site is positional and a callable receives one object keyed by parameter
name, mapped through the signature in force for the callee. An omitted optional
parameter takes its schema's `default`, normalized to the representation the
schema declares (§4.6), and `null` when it declares none. An argument count the
parameter list does not accept MUST be refused with
`ERR_FUNCTION_ARITY_MISMATCH`, never truncated or padded — a structured error a
`try:` step can catch, outside the ambient union.

A `Telo.Function` body MUST be evaluated with its parameters and the module's
function bindings in scope and nothing else: no module inputs, resources, ports,
module metadata, steps or request.

### 7.3 Errors

Whatever a callable throws MUST fail the evaluation as `ERR_FUNCTION_FAILED`, a
structured error whose data carries `function` (the qualified name as written),
the thrown `message`, and its `code` when it had one — except an error that already
is `ERR_FUNCTION_FAILED`, which names the function that actually failed, a
cancellation or a durable suspension, and a function's binding refusals (§7.4),
which all pass unchanged. A holder calling a function it holds through a slot
gets the same classification, with `function` naming the instance as
`<kind>/<name>`.

A failed expression MUST keep a coded error's code and data: a runtime that
rewrapped them into an uncoded failure would make `ERR_FUNCTION_FAILED`
unreachable to a `try:` or a `catches:` list.

### 7.4 Binding a function's call

A runtime MUST bind every callable instance's `call` to the signature in force for
it when it creates the instance — a `Telo.Function` as well as a native function —
so no holder reaches it unbound. An instance a kind inherits its controller for IS
its ancestor's instance, bound when that was created, and is not bound again.

- Before each call it fills defaults (a fresh copy per call) and normalizes
  declared scalars as §7.2 states, and refuses arguments the parameters do not
  admit with `ERR_INPUT_INVALID`. A promise-like result is `ERR_FUNCTION_ASYNC`;
  any other result is normalized and validated against `returns`, refused with
  `ERR_OUTPUT_INVALID`. These three carry `function` in their data and pass
  unwrapped (§7.3). A refused promise that later rejects is reported, never left
  unobserved.
- A CEL call binds its positional arguments to parameter names and hands them to
  the bound call, so a call is bound and validated once.
- An instance with no synchronous `call(args)` MUST be refused with
  `ERR_CONTROLLER_INVALID` naming the function as `<kind>/<name>`.

A callable kind whose definition declares no body field (no property annotated
`x-telo-returns-from`) and does not inherit its controller is NATIVE: its result
comes from its controller's code.

- Its controller's `create(resource, ctx)` MUST receive a function context
  offering exactly `resolveControllerFile`, `resolveNativeFile`, `log` and
  `effect` — no environment, no resource, no I/O. Allocations `create` makes are
  registered through `effect` and join the resource's create frame, so teardown
  and reload release them. A kind inheriting a native controller creates its
  ancestor's instance through the ordinary context, and the ancestor's controller
  receives the function context.
- A controller exporting no `create` MUST be refused with `ERR_CONTROLLER_INVALID`
  naming the function as `<kind>/<name>`.
- Arguments arrive as CEL values: an integer as a 64-bit integer, a timestamp or
  duration as the runtime's native value, bytes as the runtime's byte type, and a
  `Text` argument as its text record (§7.5).
- A function whose code runs in another language's runtime receives its
  configuration as the resource's plain JSON and its arguments, and returns its
  result, as typed frames (`durable-execution.md` §6), so no value changes type
  crossing that boundary. A panic there fails the evaluation as
  `ERR_FUNCTION_FAILED` carrying the code `ERR_CONTROLLER_PANIC`. Its instance is
  destroyed as the inverse of its creation, at teardown and on reload.

### 7.5 Text parameters

A parameter whose schema is the built-in `Text` fragment
(`telo://manifest#/$defs/Text`) takes a text written AT THE CALL.

- When it binds a call (§7.1), a runtime MUST refuse an argument at such a parameter
  that is not written as literals alone with `ERR_TEXT_ARGUMENT_COMPUTED`, and MUST
  judge the literal text in the `lang:` of the module the call is bound in —
  `ERR_MESSAGE_SYNTAX_INVALID`, `ERR_MESSAGE_SOURCE_LANGUAGE_MISSING`,
  `ERR_MESSAGE_PLURAL_CATEGORY_INVALID`.
- A parameter whose schema carries `x-telo-text-values-for: /<name>` holds the values
  of the `Text` parameter `<name>`. Every placeholder and selector the text reads MUST
  be a key of them (an omitted values argument is an empty map), each value a string
  or a number, a selector's a number — refused with
  `ERR_MESSAGE_PLACEHOLDER_UNBOUND` / `ERR_MESSAGE_PLACEHOLDER_VALUE_UNSUPPORTED`:
  when the call is bound for values written as literals, and before the function
  runs (§7.4) for values an expression computes.
- A NATIVE function receives each `Text` argument as the record
  `{ text, context, lang, computed }`: `text` the message as written, `context` its
  context or `null`, `lang` the `lang:` of the module the call is bound in (`und` when
  it declares none) and `computed: false`. A holder calling a function through a slot
  it holds names no module, so the text is `computed: true` in `und`. A `Telo.Function`
  body reads the text as written, as its parameters are typed.
- The argument record a call is validated against is one schema of the parameters,
  each parameter's schema a root of its own whose shared fragments resolve inside it.

A runtime that builds no text records MUST refuse a resource whose kind's schema or
parameters reach the `Text` fragment (`ERR_UNSUPPORTED_MANIFEST_FEATURE`) rather than
hand its controller a raw message. **Polyglot debt:** `kernel/rust` is such a runtime.

### 7.6 Texts a controller evaluates

A field a controller evaluates after creation — one its kind marks
`x-telo-eval: runtime`, or one a CEL region covers — may hold or produce a `Text` or a
`Message`. A runtime MUST settle what such an evaluation produces exactly as it settles
a resource's texts at creation:

- which expressions bear text — one at, below or above a `Text` / `Message` slot, and
  one half of a values pairing — and the `lang:` of the module that wrote each are
  fixed when the instance is created, forwarded values carrying their writer's;
- each text produced is judged in that language (`ERR_MESSAGE_SYNTAX_INVALID`,
  `ERR_MESSAGE_SOURCE_LANGUAGE_MISSING`, `ERR_MESSAGE_PLURAL_CATEGORY_INVALID`) and a
  `Text` is handed back as its record with `computed: true`; a literal already settled
  at creation is handed back as it is;
- a values pairing the evaluation completes is judged against its text
  (`ERR_MESSAGE_PLACEHOLDER_UNBOUND`, `ERR_MESSAGE_PLACEHOLDER_VALUE_UNSUPPORTED`).

This holds in process and across the controller boundary (`Value.Expand`). An
`x-telo-eval: accessor` field is never evaluated, so a kind whose schema types a text
at or beneath one is refused when it is registered (`ERR_TEXT_SLOT_ACCESSOR`); a values
pairing whose values are accessor fields is read as their bindings — a literal's
`{ value }` as that value, a chain's `{ root, path }` as a key present with a value its
consumer resolves.


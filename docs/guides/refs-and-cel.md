---
description: "The two YAML tags that carry everything dynamic in a Telo manifest: !ref to point at a resource, !cel to compute a value, what is in scope where, and the errors you meet first."
---

# `!ref` and `!cel`

Two YAML tags carry everything dynamic in a Telo manifest. `!ref` points at
another resource; `!cel` computes a value. Most first-week diagnostics are about
one of them, so they are worth ten minutes up front.

## `!ref` — point at a resource

```yaml
handler: !ref greet              # a resource in this module
mount:   !ref api                # same
output:  !ref Console.writeLine  # an instance exported by the import aliased `Console`
```

The rules are short:

- **`!ref <name>`** resolves a resource declared in the same module scope.
- **`!ref <Alias>.<name>`** resolves an instance an imported library exports.
  The part before the **first dot** is the import alias.
- A resource name must be a plain identifier — `^[A-Za-z_][A-Za-z0-9_]*$`, and
  not a CEL keyword (`INVALID_NAME`). A dot is what the split above reserves;
  a hyphen is read by CEL as subtraction. The alias is `PascalCase` and the
  resource `camelCase`, which is what distinguishes `!ref Console.writeLine`
  from `kind: Console.WriteLine` — see the
  [style guide](./style-guide.md).
- **The tag is mandatory.** A bare string (`handler: greet`) or the old object
  form (`handler: { kind: Telo.Value, name: greet }`) is rejected with
  `INVALID_REFERENCE_FORM`, which names the `!ref` to write. The object form is
  read that way only for a kind that declares no `name` field; for a kind that
  does, `{ kind, name }` is an inline declaration (below). A library you import
  that was published with the object form still runs: there it is read as the
  reference it means.

### The slot decides what is acceptable

Every reference slot declares which kind it takes. Point it at the wrong sort of
resource and you get `REFERENCE_KIND_MISMATCH` from `telo check`, naming what
the slot expects — not a runtime failure. A kind that inherits from the expected
one is accepted too, so a specialized `Sql.Connection` fits any slot that takes
the abstract.

### Per-call data lives beside the ref, never inside it

A reference names a resource and nothing else. Anything about *this particular
call* is a sibling key:

```yaml
- name: greet
  invoke: !ref greet      # which resource
  inputs:                 # what to pass it — a sibling, not part of the ref
    name: !cel "request.query.name"
```

### Inline instead of referenced

Where a slot takes a reference, it usually also accepts an **inline
declaration** — an object with a `kind:` and the kind's own fields. A field
called `name` is one of them when the kind declares it, so
`icon: { kind: UiLucide.Icon, name: house }` declares an icon:

```yaml
handler:
  kind: Telo.Value
  bindings:
    who: !cel "variables.audience"
  value:
    message: !cel "'Hello, ' + who + '!'"
    greeting: !cel "who"
```

Declare a resource inline when one slot holds it, and in a document of its own
when several do.

An inline declaration may write a `metadata.name`. It is then a declaration of
the module like any other: `!ref`, `resources.<name>` and `exports.resources`
name it from any document, and it stays where it is held:

```yaml
kind: Acme.Book
metadata: { name: handbook }
cover:
  kind: Acme.Page
  metadata: { name: cover }
  title: Handbook
---
kind: Acme.Link
metadata: { name: toCover }
page: !ref cover
```

One written beneath a member of a `with:` scope is a name of that scope, and one
in a template body a name of that body, so two instances of one template never
collide. Two declarations of one name in one of these are
`DUPLICATE_RESOURCE_NAME`. Beneath an item a `!for-each` emits, the repeat names
what it emits and a written name declares nothing.

`bindings:` is how a temporary value gets a name. `who` is computed once and
read twice, so the expression it stands for is written once — that is the
declarative answer to reaching for a script the moment a calculation needs a
scratch variable. The next section covers it properly.

## `!cel` — compute a value

```yaml
port:    !cel "ports.http"
enabled: !cel "variables.mode == 'production'"
message: !interpolate "Hello, ${{ inputs.name }}!"
```

A computed value of any type is written `!cel`. Text with values embedded in it
is written `!interpolate`: literal text with `${{ … }}` holes, each hole a CEL
expression. It always produces a string, and each hole is converted exactly as
CEL's `string()` converts it — a timestamp as RFC 3339, a duration as `5400s`,
bytes as UTF-8. `telo check` reports a hole it cannot convert (a list, a map) as
`INTERPOLATION_HOLE_NOT_CONVERTIBLE` and one that may be null as
`CEL_NULLABLE_ACCESS`; a hole that turns out null at run time fails with
`ERR_INTERPOLATION_HOLE_NOT_CONVERTIBLE`. Concatenation inside `!cel`
(`!cel "'Hello, ' + inputs.name"`) is still valid.

A plain string holding `${{ … }}` is the deprecated untagged spelling. At load
the `untagged-interpolation` migration rewrites it to the tagged form and
reports `DEPRECATED_UNTAGGED_INTERPOLATION` as a warning; `telo migrate` rewrites
the file itself. Text that is literally `${{` is written `!literal`.

### What is in scope, and where

CEL sees different names depending on where the expression is written. This is
the single most useful table on the page:

| Name | Available in | Comes from |
| --- | --- | --- |
| `variables.<n>`, `secrets.<n>` | anywhere in the module | the module's declared inputs |
| `ports.<n>` | anywhere in the root application | its `ports:` block |
| `needs.<n>.<field>` | anywhere in the declaring module, an import's `variables:` / `secrets:` included | its [`needs:`](./declaring-a-need.md) block |
| `module.<field>` | anywhere in the declaring module | that module doc's own `metadata` |
| `resources.<n>.<field>` | anywhere, after that resource publishes | what its author configured |
| `resources.<n>.status.<field>` | only in fields that resolve *after* it has run | what it observed at runtime |
| `inputs.<n>` | inside a callable's body | the values passed at the call site |
| `steps.<n>.result` | inside a `Telo.Sequence` | an earlier step's result |
| `clock.now` | wherever the kernel evaluates per call — a handler, a step, a guard, a worker — and in a `with:` member's creation-time fields, never at load | the current instant, one per expansion |
| `request.*` | inside an HTTP handler's `inputs:` / `returns:` | query, body, params, headers, path, method |
| `result.*` | inside a `returns:` block | what the handler returned |
| `error.*` | inside `catch:` / `finally:` / `catches:` | the caught failure: `code`, `message`, `step`, `data` |
| a bare name | inside a kind that declares `bindings:` | a value you named yourself — see below |

Everything here is **typed**. `steps.greet.result.mesage` is a
`CEL_UNKNOWN_FIELD` error at check time, not `undefined` at 3am. That holds
through a named shape too: an `inputType` or `outputType` property written as
`!ref Money` types `inputs.price.amont` and `steps.quote.result.price.amont`
against `Money`'s fields.

`module.<field>` is the one that saves you from restating a value you already
wrote down:

```yaml
serverInfo:
  name: my-mcp
  version: !cel "module.version"     # not a second literal to keep in sync
```

It is **closed** over the fields the module doc actually declares, so
`module.verison` is an error rather than an empty string at runtime, and it is
per **module**: a resource inside an imported library reads that library's
metadata, not the application's, because a library's version is its own.

### Time

`clock.now` is the current instant, a timestamp. It exists wherever the kernel evaluates an expression per call — an Application's inline boot targets included — and in the fields a `with:` member is created with, which read the instant that member is created at, and nowhere a value is decided once at load (a compile-time field of a resource created at load, a choice, a rule, a `Telo.Function` body, where it is `CEL_UNKNOWN_IDENTIFIER`). Every expression and `!interpolate` hole evaluated in one pass over one value — a step's whole `inputs` map, a `when:`, a route's response — reads the same instant, so two fields written a moment apart are exactly the interval you wrote:

```yaml
inputs:
  issuedAt: !cel "clock.now"
  dueAt: !cel "clock.now + duration('72h')"                  # exactly 72 hours later
  issuedOn: !cel "dateIn(clock.now, request.timeZone)"       # the viewer's calendar date
```

A sequence that waits reads fresh time after the wait; a retried step re-sends the inputs it already decided. To carry an instant between steps, read it from the result: `steps.create.result.issuedAt`. A function that needs the time takes a `Telo.Timestamp` parameter and the caller passes `clock.now`. `now()`, `today()`, `nowIso()`, `nowMillis()` and `nowSeconds()` are deprecated, and `telo check` names each replacement.

#### Testing against a shifted clock

Set `TELO_HOST_CLOCK_START` to an RFC 3339 instant and the kernel's clock reads that instant when the application loads, then advances at the real rate, so waits, timeouts and token lifetimes still behave. A suite sets it through `Test.Suite.env`:

```yaml
kind: Test.Suite
metadata: { name: billingTests }
include: ["tests/billing/*.yaml"]
env: { TELO_HOST_CLOCK_START: "2026-03-01T09:00:00Z" }
```

Every kernel started beneath the root (an `App.Instance` child, a nested run) reads the root's clock, unless the environment it is handed names the variable, which it then reads as its own. Controllers read it through the same clock, so a signed token carries the shifted `iat`. Logs and traces keep real time. A malformed value is refused at load, and `telo run` with the variable set to a bad value names the variable.

### Naming an intermediate value

One expression that computes four things at once is unreadable, and splitting it
across four resources costs four dispatches. `Telo.Value` and `Run.Choice` take a
`bindings:` map instead: each entry names a value, readable by bare name in the
kind's expressions and in the other bindings.

```yaml
kind: Telo.Value
metadata: { name: priceLine }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [qty, unitPrice, discountRate, taxRate]
    properties:
      qty: { type: number }
      unitPrice: { type: number }
      discountRate: { type: number }
      taxRate: { type: number }
bindings:
  net: !cel "gross - discount"
  gross: !cel "inputs.qty * inputs.unitPrice"
  discount: !cel "gross * inputs.discountRate"
value:
  net: !cel "net"
  tax: !cel "net * inputs.taxRate"
```

`net` is written first and reads two bindings declared after it. That is fine:
**order comes from the references, not the manifest** — which is why `bindings:`
is a map (order carries no meaning) while `steps:` is a list (order is the
point). A binding that reaches itself is a `BINDING_CYCLE` error.

Each binding is computed **on first read, at most once per call** — and never at
all if nothing reads it. So a binding means exactly what pasting its expression
into each use site would mean. In a decision table that is the difference
between computing a shared value once and computing it per row:

```yaml
kind: Run.Choice
metadata: { name: shippingTier }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [items]
    properties:
      items:
        type: array
        items:
          type: object
          required: [grams]
          properties:
            grams: { type: integer }
bindings:
  weight: !cel "sum(inputs.items.map(i, i.grams)) / 1000.0"
choices:
  - when: !cel "weight > 30.0"
    value: { tier: freight }
  - when: !cel "weight > 2.0"
    value: { tier: parcel }
default:
  value: { tier: letter }
```

Bindings are evaluated before any step runs, so they never see `steps.*`. For a
value derived from a step's result, use a step that carries `value:` instead of
`invoke:` — it publishes `steps.<name>.result` like any other step, but
dispatches nothing:

```yaml
steps:
  - name: cart
    invoke: !ref loadCart
  - name: total
    value: !cel "sum(steps.cart.result.lines.map(l, l.price * double(l.qty)))"
  - name: charge
    invoke: !ref paymentGateway
    inputs:
      amount: !cel "steps.total.result"
```

A binding may not shadow a name already in scope — `inputs`, `steps`, `error`,
`variables`, `secrets`, `resources`, `ports`, `needs`. `telo check` says so
(`BINDING_NAME_RESERVED`) rather than leaving you with a name that silently
never resolves.

### Not every field evaluates CEL

A kind's schema decides which of its fields are evaluated. Writing an expression
in a field that is not one of them gives `CEL_IN_NON_EVAL_FIELD` — the value
would have been read as a literal string, which is almost never what you meant.
When you hit it, check the kind's schema on the [hub](https://hub.telo.run) for
which fields accept expressions.

The distinction also has a timing side. Some fields are evaluated **once at
load** (a server's `port:`), others **on every call** (a route's `inputs:`).
A step's `timeout:` and the numbers of a `retry:` policy are of the first kind
(`timeout: !cel "variables.stepTimeout"`), while a step's `name`, `invoke` and
the keys of a `switch`'s `cases` are literals that never take a tag. That is
why observed state cannot be read in a startup field: at load time
nothing has run yet, and `telo check` says so (`OBSERVED_STATE_IN_STARTUP_FIELD`).

### Null-safety is enforced

If a value's schema admits `null`, dereferencing it without a guard is a static
error (`CEL_NULLABLE_ACCESS`). Guards are recognised in both forms:

```yaml
code: !cel "error != null && error.code"
code: !cel "error == null ? 'ok' : error.code"
```

The common case is `error` inside a `finally:` block, which is null when the
`try:` succeeded.

A guard proves only a plain chain of names (`error`, `steps.page.result.next`).
A member read off anything else that may be null — a function's result, an
indexed element, a conditional — is reported too, and is repaired with a
presence read or by naming the value first:

```yaml
host: !cel "steps.page.result.baseUrl.resolve(href).?host.orValue('')"
host: !cel "cel.bind(u, steps.page.result.baseUrl.resolve(href), u != null ? u.host : '')"
```

## Putting both together

```yaml
- name: charge
  invoke: !ref paymentGateway               # !ref: which resource
  inputs:
    amount: !cel "steps.cart.result.total"  # !cel: computed from an earlier step
    currency: !cel "variables.currency"     # !cel: from module config
  retry:
    attempts: 3                             # a plain literal needs no tag
```

Rule of thumb: **`!ref` for identity, `!cel` for value, no tag for a literal.**

Two more tags embed a file that ships beside the manifest — `!include-text` and
`!include-bytes`. See [Embedding files](./embedding-files.md).

## When something goes wrong

`telo check` finds all of this before you run anything — see
[Catching errors before they run](./static-analysis.md), and the
[diagnostics reference](../reference/diagnostics.md) for any specific code. The three
you will meet first:

- `CEL_UNKNOWN_FIELD` — the name is not in scope at that point; check the table above.
- `CEL_IN_NON_EVAL_FIELD` — the field is not evaluated; the expression would be literal text.
- `INVALID_REFERENCE_FORM` — write `!ref Name`, not a bare string.

---
status: draft
priority: medium
depends-on: [2026-12-17-capability-is-not-inheritance.md]
packages: [analyzer, kernel, sdk, modules/ui, modules/metrics-ui, apps/studio, apps/authoring-agent, apps/hub]
refinement: not-ready
---

# Telo.Component — a role for drawn pieces of interface

## Problem

The kinds of the declarative UI modules that a holder places and calls with a context — pages, page layouts, panes, listing layouts, table columns, filters, form fields — declare `capability: Telo.Invocable`. That role says they are operations. They are not: the app asks a page for its part once per request with the request, a listing asks its layouts and columns with the model and the collection, a form asks its fields with the model. Each answers the part it contributes to its holder's output.

Because Invocable sits under `Telo.Executable`, every slot that names `Telo.Executable` accepts these kinds — about forty generic slots: a step's `invoke:`, `targets:`, `Http.Api` handlers, queue workers, MCP and AI tools, broadcast, cache, lease, idempotency, domain events. Today:

- `invoke: !ref somePage` at a step passes `telo check`, and the page is dispatched as if it were logic.
- Studio's step, target, route and tool pickers list about thirty UI kinds beside `Telo.Value`, the Sql and Http operations and the rest.

Excluding UI kinds at one slot would leave the other thirty-nine broken, and a rule that names a kind is forbidden. The defect is the role.

## Constraints

None.

## Surface

**Added**

- `Telo.Component` — a value of `capability:` on a `Telo.Definition` or `Telo.Abstract`: a part of a presentation that the resource holding it places and calls. Not under `Telo.Executable`.

**Changed**

- A step's `invoke:`, a boot `targets:` entry, an `Http.Api` handler, a queue worker, an MCP or AI tool and every other slot that names `Telo.Executable`, `Telo.Invocable` or `Telo.Runnable` — a component written there is `REFERENCE_KIND_MISMATCH` from `telo check`, and `telo run` refuses at load.
- The pickers of those slots in Studio and the editor — no component is offered.
- `capability:` of `Ui.Page`, `Ui.PageLayout`, `Ui.Pane`, `Ui.ListingLayout`, `Ui.TableColumn`, `Ui.Filter`, `Ui.Field` — `Telo.Component`.
- Kinds extending those, `MetricsUi.ExpressionField` included — the restated `capability: Telo.Invocable` line is deleted; keeping it is `EXTENDS_CAPABILITY_MISMATCH` from `telo check`.

**Removed**

None.

## Vocabulary

+1 −0

**`Telo.Component`**

- **Need.** A manifest that writes `invoke: !ref home` at a step must be refused, and the pickers must not offer UI kinds, while other modules' pages, forms and listings still name and place them. That needs a role that is called like an invocable and wired differently.
- **Cheaper options.**
  - *Invocable stays, the slot excludes:* every generic slot carries an exclusion.
  - *Invocable stays, a mark is inherited* — a built-in `Telo.Component` abstract the `ui` base kinds extend. No capability line is deleted, but what a capability slot accepts then depends on `extends:`, which the dependency separates from capability; a reader asking by capability counts a part as an invocable unless it also walks the chain; and the single `extends:` is spent, so a kind under another module's abstract could not be a part.
  - *The same mark as a key on the abstract* leaves `extends:` free, but is a second declaration beside `capability:` that changes what `capability:` means, with every capability reader reading both.
  - *No capability in slots; they name a parent every operation extends:* every operation kind in every module opts in so that the few parts need not be marked.
  - *Provider:* a holder does not read a value from a part, it passes a context and gets a part back.
  - *Template:* the role of built-in documents.
  - *A module:* the roster is closed to modules; only the kernel adds a lifecycle.
  - *Widening Invocable or Executable:* both would then mean something other than "a step can transfer control here".
- **Name.** Independent systems converge on "component" for a unit a parent places and drives with what it passes down (React, Angular, Svelte, Blazor, Ember, Lit, Qt Quick, Web Components). `Ui.Component` is a kind of another module, so it is no collision. `Telo.Renderable` would promise a method named for drawing, and there is none. `Telo.Renderer` already means the host that draws (`Ui.Renderer`). `Telo.Composable` is true of every Telo resource and names one system's function colouring. `Telo.Surface` is untrue of fields and columns and contradicts `Ui.Surface`. `Telo.Widget` collides with `x-telo-widget`; `Telo.View` would contradict `Ui.View`. `Telo.Piece` has no convergence; `Telo.Section` is untrue of fields and columns.
- **Future uses.** A mail module whose message parts a letter holds — the stream under Solution.
- **Editor.** Completion and hover for `capability:` come from the roster's enum and descriptions, and Studio's capability field reads the same enum. Role-constrained pickers drop components through the assignable-kinds reader the dependency introduces. New work: Studio's inputs/outputs group shows for a component as for an invocable.

## Impact

- **Performance:** None. A component is called exactly as it is today.
- **Complexity:** one roster role, named beside Invocable where code names that role, one refusal sentence in the step rule, and one "is handed `inputs`" predicate.

## Solution

### The role

`Telo.Component` is a closed-roster entry, declarable, with no parent role, so `extends:` may not name it. In every other fact it is as Invocable is: it may declare `throws:` (`throwsAllowed: true`), and it reports observed state after its first `invoke()` (`observedState: dispatch`), which is also its `observes` deadline.

**Promise.** A part of a presentation — a page, a region, a form field, a column, a layout. The resource that holds it places it and calls it with the context its placement passes; it answers the part it contributes to its holder's output. It is never a step, a boot target or a request handler.

### How it is called

As an invocable is today: `invoke(inputs)` under `inputType` / `outputType`, with `passes:`, `resolveInputs`, `inputs:` / `result:` and a templated `invoke:` body meaning what they mean now. What separates a component from an operation is that no executable slot accepts it. There is no protocol, SDK or template change, and a holder in another language reaches a component as it reaches an invocable.

A second entry point (`render`) was rejected: it needs the controller protocol, both SDKs, the ABI, both kernels and the template controller to carry a parallel contract call with no difference in behaviour, a holder-side message since nothing else could send it, and an `invoke` fallback for templated parts computed by `Telo.Value` or `Telo.Sequence`.

Holder slots keep `use: call`: `use` states how control moves, and the slot's `kind:` already says what is held.

Where code names `Telo.Invocable` to decide behaviour, it names `Telo.Component` beside it: the module graph's dispatch row, the observation deadline, `openedBy: dispatch`, Studio's inputs/outputs group. The Rust kernel is the exception and does not host the role: nothing there can call a component, so one stays `ERR_CAPABILITY_UNSUPPORTED`.

`inputs` is in CEL scope for a component as for an executable. The predicate for "this role is handed `inputs`" is its own; the `Telo.Executable` lineage is unchanged, since the step rule reads it.

A module declares a part and a holder of parts like this; the controllers are ordinary invocable ones:

```yaml
kind: Telo.Library
metadata: { name: Letters, version: 1.0.0 }
exports: { kinds: [Part, Greeting, Letter] }
---
kind: Telo.Abstract
metadata: { name: Part }
capability: Telo.Component
inputType: { type: object, required: [name], properties: { name: { type: string } } }
outputType: { type: object, required: [html], properties: { html: { type: string } } }
---
kind: Telo.Definition
metadata: { name: Greeting }
extends: Self.Part
controllers: [pkg:telo/local/js?path=./greeting.mjs#Greeting]
schema: { type: object, additionalProperties: false, properties: {} }
---
kind: Telo.Definition
metadata: { name: Letter }
capability: Telo.Invocable
controllers: [pkg:telo/local/js?path=./letter.mjs#Letter]
inputType: { type: object, required: [name], properties: { name: { type: string } } }
outputType: { type: object, required: [html], properties: { html: { type: string } } }
schema:
  type: object
  required: [parts]
  additionalProperties: false
  properties:
    parts:
      type: array
      items: { x-telo-ref: { kind: Self.Part, use: call } }
```

```yaml
kind: Telo.Application
metadata: { name: Acme, version: 1.0.0 }
imports: { Letters: ./letters }
targets:
  - { name: welcome, invoke: !ref welcome, inputs: { name: Ada } }
---
kind: Letters.Letter
metadata: { name: welcome }
parts: [{ kind: Letters.Greeting }]
```

A templated field written like this keeps working, with no edit:

```yaml
kind: Telo.Library
metadata: { name: Money, version: 1.0.0 }
imports: { Ui: oci://ghcr.io/telorun/ui }
exports: { kinds: [AmountField] }
---
kind: Telo.Definition
metadata: { name: AmountField }
extends: Ui.Field
schema: { type: object, additionalProperties: false, properties: {} }
resources:
  - kind: Ui.InputField
    metadata: { name: amount }
    property: !cel "self.property"
invoke: !ref amount
inputs:
  model: !cel "inputs.model"
```

### Refusing a component as an operation

At a reference slot, the dependency's acceptance rule already refuses it: a component is accepted where the slot names its kind, its abstract, `Telo.Component` or a list containing one of those, never where it names an executable role. A step's `invoke:` has its own rule in the Node analyzer, which refuses roles with no entry point; it refuses `Telo.Component` too, with a sentence of its own. A boot target's inline invoke is judged by both, so it reports both. The Rust analyzer has neither rule today.

```yaml
kind: Telo.Application
metadata: { name: Acme, version: 1.0.0 }
imports:
  Http: oci://ghcr.io/telorun/http-server
  Ui: oci://ghcr.io/telorun/ui
  UiReact: oci://ghcr.io/telorun/ui-react
  Stars: ./stars
  Money: ./money
ports: { http: { env: PORT, protocol: http, default: 8080 } }
targets:
  - !ref server
  - { name: draw, invoke: !ref home, inputs: { request: { headers: {} } } }
---
kind: Ui.Page
metadata: { name: home }
path: /
title: Home
children:
  - { type: text, text: Welcome }
  - { type: text, text: Staff only, when: !cel "'x-role' in request.headers" }
  - type: composite
    ref:
      kind: Ui.Form
      model:
        kind: Telo.JsonSchema
        schema:
          type: object
          properties:
            score: { type: integer, minimum: 1, maximum: 5 }
            fee: { type: number }
      fields: [{ kind: Stars.Rating, property: score }, { kind: Money.AmountField, property: fee }]
---
kind: UiReact.App
metadata: { name: site }
title: Acme
theme: !ref UiReact.defaultTheme
pages: [!ref home]
---
kind: Http.Server
metadata: { name: server }
listen:
  port: !cel "ports.http"
mounts:
  - { path: /, mount: !ref site }
```

Today this passes `telo check` and runs the page as logic at boot. After:

```console
$ telo check app.yaml
app.yaml:12:32  error  Telo.Application/Acme: reference at 'targets[1].invoke' → 'Ui.Page' (capability 'Telo.Component') does not implement 'Telo.Executable' — 'Telo.Executable' takes a kind whose capability is 'Telo.Invocable' or 'Telo.Runnable'  REFERENCE_KIND_MISMATCH
app.yaml:12:32  error  Telo.Application/Acme: step invoke at 'targets[1].invoke' → 'Ui.Page' is a Telo.Component — a part its holder places — and cannot be invoked in a step  REFERENCE_KIND_MISMATCH

2 errors
```

Without the `draw` target the manifest passes, before and after, unchanged.

### A module's own component

A kind that extends a `ui` abstract inherits the role. Before:

```yaml
kind: Telo.Library
metadata: { name: Stars, version: 1.0.0 }
imports: { Ui: oci://ghcr.io/telorun/ui }
exports: { kinds: [Rating] }
---
kind: Telo.Definition
metadata: { name: Rating }
capability: Telo.Invocable
extends: Ui.Field
controllers: [pkg:telo/local/js?path=./rating.mjs#Rating]
schema: { type: object, additionalProperties: false, properties: {} }
```

After, the controller untouched:

```yaml
kind: Telo.Library
metadata: { name: Stars, version: 1.0.0 }
imports: { Ui: oci://ghcr.io/telorun/ui }
exports: { kinds: [Rating] }
---
kind: Telo.Definition
metadata: { name: Rating }
extends: Ui.Field
controllers: [pkg:telo/local/js?path=./rating.mjs#Rating]
schema: { type: object, additionalProperties: false, properties: {} }
```

Keeping the old line is refused:

```console
$ telo check stars/telo.yaml
stars/telo.yaml:8:13  error  Telo.Definition/Rating: declares 'capability: Telo.Invocable' but extends 'Ui.Field' whose inherited capability is 'Telo.Component'. Capability is inherited and immutable — omit 'capability' or restate it identically.  EXTENDS_CAPABILITY_MISMATCH

1 error
```

### Module changes

- **ui.** `Ui.Page`, `Ui.PageLayout`, `Ui.Pane`, `Ui.ListingLayout`, `Ui.TableColumn`, `Ui.Filter` and `Ui.Field` take the role; the kinds extending them (navigation panes, navbar, navigation column, the eight layouts, the three columns, the date-range filter, the eight fields) delete their restated capability.
- **Composites stay Providers**, `Ui.Prompt` with them: each is read once, at its holder's creation, with no context, which is what Provider promises. Moving them would rewrite every composite controller and three slots and change Studio's compile-time reading, with no failure observed from where they are. Surfaces, filter placements, state stores, navigation placements, icons, button displays, effects, queries, mutations and sources stay Providers for the same reason.
- **metrics-ui.** `ExpressionField` takes the role; `ParseExpression` and `PrintExpression` stay Invocable.
- **Unchanged.** `ui-react`, `crud-ui`, `alert-rules-ui` and `alerting-ui`; the conformance module's `CheckTheme` and `CheckControls`; the decision strategies (`Auth.Verifier`, `Auth.PasswordVerifier`, `Auth.Policy`, `Http.Credential`, `Http.CredentialSource`), which answer a value a flow uses and are no part of a presentation.
- **Tests.** `Probe.Invoke.target` accepts a component beside an invocable; tests that put pages, layouts and panes at a step go through it. The fixture field, filter and column kinds delete their restated capability.

### What breaks, and for whom

- **App authors:** nothing in their manifests. Only a UI part placed at a step, target, route, worker or tool is now refused.
- **Authors of modules that extend a `ui` abstract:** once per kind, delete the restated capability. A new one inherits the role and writes nothing.
- **Consumers of a third-party UI module that restates the capability,** an older published module of the standard library included: `telo check` reports `EXTENDS_CAPABILITY_MISMATCH`, an error for a path import and a warning at `imports:` for a published one, and the app runs as before. That kind stays an operation until its publisher deletes the line; there is no runtime guard. A flow that needs a page inside it uses a templated operation whose `invoke:` names it.
- **Modules that adopt the role** carry a floor measured by `telo release floor`.

### Documentation

The capabilities sections of the root, analyzer and kernel guides; the declarative-UI paragraphs of `modules/CLAUDE.md` that call these kinds Invocable; the extend guide for capabilities; the `ui` module's docs and the READMEs of the touched modules; the authoring agent's primer; the hub guides for building a UI and designing a library. One `Added` fragment per touched unit states the break and what to write instead.

## Verify

1. **Pickers.** Studio's step, target, route, queue-worker and tool pickers list no page, layout, pane, column, filter or field kind, and from `metrics-ui` only `ParseExpression` and `PrintExpression`. Every form, listing and filter bar still offers the field, layout, column and filter kinds of other modules.
2. **Refusal.** The `draw` target above gives the two `REFERENCE_KIND_MISMATCH` findings from `telo check`, and `telo run` refuses at load; a page at an `Http.Api` handler is refused too. Both are pinned in the check/run agreement suite.
3. **Declaring one.** The `Letters` stream checks and runs; `AmountField` checks and renders in the form above, its `inputs` in scope.
4. **Observed state.** A component kind with `status:` or an `observes` slot checks as it does under Invocable.
5. **Capability conformance.** A roster row and a `slots` row (`Telo.Executable` does not accept `Telo.Component`; a component slot accepts it) pass in every runner that runs those rows; the Rust kernel runs no `slots` rows.
6. **Module tests.** The manifest tests of `ui` and `metrics-ui` pass, and those of `ui-react`, `crud-ui`, `alert-rules-ui` and `alerting-ui` pass unedited.
7. **Sweep.** No kind in the repo that extends a `ui` component abstract restates `Telo.Invocable`.

---
status: done
priority: medium
depends-on: [2026-12-19-roles-are-kind-tree-roots.md]
packages: [sdk, analyzer, kernel, modules/ui, modules/metrics-ui, modules/crud-ui, modules/alert-rules-ui, modules/alerting-ui, modules/ui-react, examples, apps/studio, apps/authoring-agent, apps/hub]
refinement: not-started
---

# Telo.Component — the role of drawn pieces of interface

## Problem

The kinds of the declarative UI modules are drawn pieces: pages, page layouts, panes, listing layouts, table columns, filters and form fields, and the composites — views, listings, forms, filter bars, chats. None is an operation, yet the first group is one kind of role and the second another:

- The first are operations, so about forty slots that run one accept them: `invoke: !ref somePage` at a step passes `telo check` and the page is dispatched as if it were logic, and Studio's step, target, route and tool pickers list about thirty UI kinds.
- The composites are providers, a role for settings and value sources, although their holders draw them.

## Constraints

None.

## Surface

**Added**

- `Telo.Component` — built-in role: a part of a presentation that the resource holding it places and calls. Not under `Telo.Executable`.
- `dispatchTargets` — key on built-in role entries: per template body key, the kinds that key accepts. Not author-writable.

**Changed**

- `Ui.Page`, `Ui.PageLayout`, `Ui.Pane`, `Ui.ListingLayout`, `Ui.TableColumn`, `Ui.Filter`, `Ui.Field`, `Ui.Composite`, `Ui.Prompt` — components, and every kind under them.
- Composite kinds — entered by `invoke()` where they were entered by `provide()`; a templated one writes `invoke:`.
- The slots holding a composite node's `ref`, a table's component column `cell` and a call's `prompt` — `use: call`.
- A component at a step, target, route, worker or tool — `REFERENCE_KIND_MISMATCH`, and not offered by their pickers.
- Template `invoke:`, `run:`, `provide:`, `mount:`, `targets:` — accept by kind: a component's `invoke:` takes a component or an operation; an operation's or provider's body refuses a component.

**Removed**

- `provide()` on composites and `Ui.Prompt`.

## Vocabulary

+1 −0

**`Telo.Component`**

- **Need.** A manifest that writes `invoke: !ref home` at a step must be refused while pages, forms and listings of other modules still name and place those kinds.
- **Cheaper options.**
  - *`Telo.Operation` with each slot excluding parts:* every generic slot carries an exclusion.
  - *`Telo.Operation` with an inherited mark:* a kind would declare it is an operation and then be refused where operations go.
  - *`Telo.Provider`:* a holder does not read a value from a part, it passes a context and gets a part back.
  - *`Telo.Template`:* the role of built-in documents.
  - *A module:* only the runtime defines a lifecycle.
- **Name.** Independent systems converge on "component" for a unit a parent places and drives with what it passes down (React, Angular, Svelte, Blazor, Ember, Lit, Qt Quick, Web Components). `Telo.Renderable` would promise a method named for drawing, and there is none. `Telo.Renderer` already means the host that draws. `Telo.Widget` collides with `x-telo-widget`; `Telo.View` would contradict `Ui.View`. `Telo.Surface` is untrue of fields and columns. `Ui.Component` is a kind of another module, and is itself a `Telo.Component`.
- **Future uses.** A mail module whose message parts a letter holds — the stream under Solution.
- **Editor.** `extends:` completion and hover from the role's description; pickers drop components by the one acceptance rule. No new work.

## Impact

- **Performance:** None. A part is called as it is today.
- **Complexity:** one role; composite controllers and their holders move from `provide()` to `invoke()`.

## Solution

### The role

`Telo.Component` is a declarable role with `entryPoint: invoke`. It may declare `throws:` and reports observed state after its first `invoke()`, as an operation does.

**Promise.** A part of a presentation. The resource that holds it places it and calls it with what the placement passes; it answers its share of the holder's output. It is never a step, a boot target or a request handler.

Drawing a part stays `invoke()`: binding, validation, tracing and cancellation are the same for a part and an operation, and the role carries the difference in purpose. A separate `render()` would be a second protocol member for an identical call. A slot holding a part keeps `use: call`, which says how control moves; the slot's `kind:` already says what is held.

```yaml
kind: Telo.Library
metadata: { name: Letters, version: 1.0.0 }
exports: { kinds: [Part, Greeting, Letter] }
---
kind: Telo.Abstract
metadata: { name: Part }
extends: Telo.Component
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
extends: Telo.Operation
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

### Refused as an operation

```yaml
kind: Telo.Application
metadata: { name: Acme, version: 1.0.0 }
imports:
  Http: oci://ghcr.io/telorun/http-server
  Ui: oci://ghcr.io/telorun/ui
  UiReact: oci://ghcr.io/telorun/ui-react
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

```console
$ telo check app.yaml
app.yaml:10:32  error  Telo.Application/Acme: reference at 'targets[1].invoke' → 'Ui.Page' extends 'Telo.Component', not 'Telo.Executable' — 'Telo.Executable' takes a 'Telo.Operation' or a 'Telo.Task'  REFERENCE_KIND_MISMATCH

1 error
```

Without the `draw` target the manifest passes, unchanged.

### Composites

A composite and a pane are one thing that differs only in what its holder passes, so composites are components too. `Ui.Composite` keeps its fields creation-time values by declaring the root `x-telo-eval: compile` a provider carries today, declares an empty input contract, and keeps its `{ node?, assets }` output. A holder calls it once, at its own creation, with `{}`. `Ui.Prompt` does the same, answering the prompt it provides today. Browser-evaluated and per-request fields keep their own annotations. The `form` slots of `Ui.Query` and `Ui.Listing` stay `use: schema`: they read the declaration and never call it.

A templated composite, before:

```yaml
kind: Telo.Library
metadata: { name: Notes, version: 1.0.0 }
imports: { Ui: oci://ghcr.io/telorun/ui }
exports: { kinds: [Callout] }
---
kind: Telo.Definition
metadata: { name: Callout }
extends: Ui.Composite
schema:
  type: object
  additionalProperties: false
  required: [heading]
  properties:
    heading: { $ref: "telo://manifest#/$defs/Text", x-telo-text-values: {} }
resources:
  - kind: Ui.View
    metadata: { name: view }
    content: { type: text, text: !cel "self.heading", style: subheading }
provide: !ref view
```

After:

```yaml
kind: Telo.Library
metadata: { name: Notes, version: 1.0.0 }
imports: { Ui: oci://ghcr.io/telorun/ui }
exports: { kinds: [Callout] }
---
kind: Telo.Definition
metadata: { name: Callout }
extends: Ui.Composite
schema:
  type: object
  additionalProperties: false
  required: [heading]
  properties:
    heading: { $ref: "telo://manifest#/$defs/Text", x-telo-text-values: {} }
resources:
  - kind: Ui.View
    metadata: { name: view }
    content: { type: text, text: !cel "self.heading", style: subheading }
invoke: !ref view
```

The old body is refused:

```console
$ telo check notes/telo.yaml
notes/telo.yaml:19:1  error  Telo.Definition/Callout: 'provide:' is not how a 'Telo.Component' is dispatched — write 'invoke:'  TEMPLATE_DISPATCH_ROLE_MISMATCH
notes/telo.yaml:6:1  error  Telo.Definition/Callout: has no controller, no inherited controller and no 'invoke:'  KIND_IMPLEMENTATION_MISSING

2 errors
```

### Module changes

- **ui.** The kinds under Surface extend the role; its composite controllers implement `invoke()` and every holder calls it.
- **crud-ui, alert-rules-ui, alerting-ui, metrics-ui and the ui-gallery example.** Their templated composites write `invoke:`. `MetricsUi.ExpressionField` follows `Ui.Field`; `ParseExpression` and `PrintExpression` stay operations.
- **ui-react.** `UiReact.App` already calls pages; its composite test fixtures write `invoke:`.
- **Stay providers.** Surfaces, filter placements, state stores, navigation placements, icons, button displays, effects, queries, mutations, sources and design tokens: each answers a setting its holder reads, never a part of what is drawn.
- **Stay operations.** `CheckTheme`, `CheckControls`, and the decision strategies (`Auth.Verifier`, `Auth.PasswordVerifier`, `Auth.Policy`, `Http.Credential`, `Http.CredentialSource`).
- **Tests.** `Probe.Invoke.target` accepts a component beside an executable; page, layout and pane tests reach their kinds through it.

### Also owed

The `ui` docs and the READMEs of the touched modules; the declarative-UI paragraphs of the modules guide; the authoring agent's primer; the hub guide for building a UI; a capability-conformance row for the role; `telo release floor` on adopting modules; one `Added` fragment per touched unit stating the break.

## Verify

1. Studio's step, target, route, queue-worker and tool pickers list no drawn kind, and every form, listing and filter bar still offers the kinds of other modules.
2. The `draw` manifest gives the one finding shown and `telo run` refuses it at load; pinned in the check/run agreement suite, as is a page at an `Http.Api` handler.
3. The `Letters` stream checks and runs.
4. Every composite kind has the same eval sites before and after, and `!cel` is still offered on its fields in Studio.
5. The old `Callout` is refused and the new one draws.
6. The manifest tests of the touched modules pass.

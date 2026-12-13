---
status: draft
priority: medium
depends-on: [2026-12-17-capability-is-not-inheritance.md]
packages: [analyzer, kernel, sdk, modules/ui, modules/ui-react, modules/crud-ui, modules/metrics-ui, modules/alert-rules-ui, modules/alerting-ui, examples, packages/ide-support, apps/studio, apps/authoring-agent, apps/hub]
refinement: not-started
---

# Telo.Component — a role for drawn pieces of interface

## Problem

The kinds of the declarative UI modules — pages, panes, layouts, table columns, filters, form fields — declare `capability: Telo.Invocable`, and the composites (`Ui.View`, `Ui.Listing`, `Ui.Form`, `Ui.Filters`, `Ui.Chat`, `Ui.SplitView`, `Ui.TimeSeriesChart`, `Ui.Component`) declare `capability: Telo.Provider`. Neither role says what they are. Their holders place them and call them with the context the placement provides: the app invokes a page once per request with the request, a listing invokes its layouts and columns with the model and the collection, a form invokes its fields with the model. A kind of this shape is a piece of a presentation, not an operation.

Because Invocable sits under `Telo.Executable`, every slot that names `Telo.Executable` accepts these kinds — about forty generic slots: a step's `invoke:`, `targets:`, `Http.Api` handlers, queue workers, MCP and AI tools, broadcast, cache, lease, idempotency, domain events. Today:

- `invoke: !ref somePage` at a step passes `telo check`, and the page is dispatched as if it were logic.
- Studio's step, target, route and tool pickers list about thirty UI kinds beside `Telo.Value`, the Sql and Http operations and the rest.
- The composites are Providers, which promises settings evaluated at creation and no invocation contract; the kernel holds them as value sources although their holders draw them.

Excluding UI kinds at one slot would leave the other thirty-nine broken, and a rule that names a kind is forbidden. The defect is the role.

## Constraints

None.

## Surface

**Added**

- `Telo.Component` — a value of `capability:` on a `Telo.Definition` or `Telo.Abstract`: a piece of a presentation that the resource holding it places and dispatches with the context its placement passes. Not under `Telo.Executable`.
- `TEMPLATE_DISPATCH_CAPABILITY` — an error on a templated kind whose `capability` is `Telo.Component` and whose body is `provide:` or `run:` instead of `invoke:`; mirrors `TEMPLATE_TARGETS_CAPABILITY`. The kernel refuses it at registration as `ERR_TEMPLATE_DISPATCH_CAPABILITY`.

**Changed**

- A step's `invoke:`, a boot `targets:` entry, an `Http.Api` handler, a queue worker, an MCP or AI tool and every other slot that names `Telo.Executable` (or `Telo.Invocable` / `Telo.Runnable`) — a UI component kind written there is `REFERENCE_KIND_MISMATCH` from `telo check` and `ERR_REFERENCE_KIND_MISMATCH` from `telo run`, worded "`Ui.TableLayout` is a `Telo.Component`; `Telo.Executable` takes a kind whose capability is `Telo.Invocable` or `Telo.Runnable`".
- The pickers of those slots in Studio and the editor — no UI component kind is offered.
- `Telo.Executable` description — "a step or a boot target can transfer control to this"; components also receive control, from their holders.
- `capability:` of the UI module kinds — `Telo.Component` on the abstracts (`Ui.Composite`, `Ui.Page`, `Ui.PageLayout`, `Ui.Pane`, `Ui.NavigationPane`, `Ui.Navbar`, `Ui.NavigationColumn`, `Ui.ListingLayout`, `Ui.TableColumn`, `Ui.Filter`, `Ui.DateRangeFilter`, `Ui.Prompt`, `Ui.Field`); every concrete kind inherits it.
- A UI kind that restates `capability: Telo.Invocable` or `Telo.Provider` beside an `extends:` of a component abstract — `EXTENDS_CAPABILITY_MISMATCH` at the line; delete the line.
- A templated UI kind — writes `invoke:` where it wrote `provide:`.
- Slots that hold a component and read it as a value — `use: call` where they said `use: dependency` (for example the composite node's `ref`).
- The `ui` test probe — `Probe.Invoke.target` takes a component as well as an invocable; tests that put pages, layouts and panes at a step go through it.

**Removed**

None.

## Vocabulary

+1 −0

**`Telo.Component`**

- **Need.** A manifest that writes `invoke: !ref somePage` at a step must be refused, and the pickers must not offer UI kinds, while the same kinds stay nameable and placeable by other modules' forms, listings and pages. That needs a role that is dispatched like an invocable and wired differently.
- **Cheaper options.**
  - *Invocable stays, the slot excludes:* every generic slot carries an exclusion, or every UI kind carries a flag; either is a condition on a kind or a per-slot key, and a second declaration of what a role already states.
  - *Provider:* no invocation contract, and the holder does not read a value, it dispatches with context.
  - *Template:* the role of built-in documents.
  - *A module:* the roster is closed to modules by design; only the kernel adds a lifecycle.
  - *Widening Invocable or Executable:* both would then mean something other than "a step can transfer control here".
- **Name.** Independent systems converge on "component" for a unit a parent places and drives with what it passes down (React, Angular, Svelte, Blazor, Ember, Lit, Qt Quick, Web Components), and each draws the line this role needs: a component is drawn by its parent, never called as an ordinary function. Telo already says it: `Ui.Component`, `Ui.ComponentExport`, `Ui.ComponentLayout`, `Ui.ComponentColumn`, the `ui_react-1` ABI. `Telo.Renderer` loses because "renderer" already means the host that draws these pieces (`Ui.Renderer`, every delegated field's environment). `Telo.Composable` is true of every Telo resource and names one system's function colouring. `Telo.Surface` is untrue of fields, columns and layouts and contradicts `Ui.Surface`. `Telo.Widget` collides with `x-telo-widget`; `Telo.View` is the whole presentation layer in MVC and would make `Ui.View` one of forty `Telo.View`s.
- **Future uses.** A module that draws documents: `capability: Telo.Component` on `Pdf.Section`, `Pdf.Table` and a page layout, placed by a `Pdf.Document` through `use: call` slots. A terminal-interface module with panes and prompts. A mail module whose message parts a template holds. None of them is ever a step.
- **Editor.** Completion and hover for `capability:` come from the roster's enum and descriptions, and Studio's capability field reads the same enum. Every role-constrained picker drops components through the assignable-kinds reader the earlier plan introduces. The palette groups components through its existing grouping by capability. One new reading in Studio: whether a kind shows an inputs/outputs contract now follows the roster's dispatch flag instead of naming Invocable and Runnable.

## Impact

- **Performance:** None. A component takes the same dispatch path as an invocable.
- **Complexity:** one roster entry handled at the handful of sites Invocable already has, and one template rule. In exchange roughly forty generic slots, their pickers and every third-party UI module need no exclusion, and the composites stop being Providers by accident.

## Solution

### The role

`Telo.Component` is a closed-roster entry, declarable, with no parent role, so it joins the earlier plan's role hierarchy as one row and `extends:` may not name it.

**Promise.** A piece of a presentation — a page, a region, a form field, a column, a layout, a composite. The resource that holds it places it and is the only one that dispatches it, with the context its placement passes. It answers the part it contributes to its holder's output. It is never a step, a boot target or a request handler.

**What the kernel does.** `init()` (allocation only, no externally visible I/O), then `invoke(inputs)` from its holder. Dispatch is Invocable's: contract checks, `throws:`, tracing, cancellation, `ctx.invoke`. The invocation contract (`inputs`/`outputs`, `inputType`/`outputType`) is the same one, so the typed inputs a holder passes (`{ request }`, `{ model, collection, relations }`, `{ model, presetValues }`) stay checked through `passes:` and referrer rules' `resolveInputs`.

**Implicit evaluation.** A field a component does not annotate is evaluated at creation, as a Provider's are. This keeps the composites' present semantics and spares component authors writing annotations; `REF_SLOT_COMPUTED` covers a component's root as it covers a Provider's.

**Where Invocable has an entry, Component gets the same one:** the `observes` deadline (first `invoke()`), `x-telo-scope` `openedBy: dispatch`, the template controller's `invoke:` target, the module graph's dispatch row, the implicit compile-time evaluation sites. Both analyzers and both kernels.

### Which slots accept it

A component is accepted at a slot that names its kind, its abstract, `Telo.Component`, or a kind list containing one of those. It is never accepted where a slot names `Telo.Executable`, `Telo.Invocable` or `Telo.Runnable`. This is the earlier plan's single acceptance predicate with one roster row, so no reader changes.

UI slots keep their declaration (a kind, `use: call`, `passes:`). A slot that holds a component and today reads it as a value moves to `use: call`.

### Templated components

A templated kind whose capability is `Telo.Component` dispatches its body through `invoke:`. `provide:` or `run:` is `TEMPLATE_DISPATCH_CAPABILITY`, with `ERR_TEMPLATE_DISPATCH_CAPABILITY` at registration in both meta-controllers, mirroring `TEMPLATE_TARGETS_CAPABILITY`.

### Module changes

- **ui.** The abstracts listed under Surface take the role; the concrete kinds inherit it (composites and their kinds `View`, `Chat`, `SplitView`, `TimeSeriesChart`, `Listing`, `Form`, `Filters`, `Component`; `Prompt`; pages and page layouts; panes, navigation panes, navbars and navigation columns; listing layouts and their eight layouts; table columns and their three columns; filters and the date-range filter; fields and their nine fields). Stay `Telo.Provider`: surfaces (`Surface`, `Overlay`, `ViewportOverlay`, `Dialog`, `Drawer`, `Popover`, `InlineSurface`, `Panel`), filter placements, state stores, navigation placements, `Icon` / `FileIcon`, button displays, `Effect` / `Destination` and their kinds, `Query`, `Mutation`, `CollectionEndpoint`, `CollectionSource`, `ConversationSource`, `DateRangePresets`, `OptionSource`, `CollectionOptions`, `ComponentExport`, `DesignTokens` — settings and declarations a component reads.
- **ui-react.** No kind changes role: `App`'s slots name `Ui.Page` and `Ui.PageLayout` and are unchanged; `Theme` and `Controls` stay Providers. Its composite fixtures drop the restated capability.
- **crud-ui.** `Admin` becomes a Component; `CollectionSource` stays a Provider.
- **metrics-ui.** `ExpressionField` and `Explorer` become Components; `ParseExpression` and `PrintExpression` stay Invocable.
- **alert-rules-ui, alerting-ui, the ui-gallery example.** Their composite kinds become Components; the templated ones write `invoke:`.
- **Unchanged.** The conformance module's `CheckTheme` and `CheckControls` stay Invocable; the Lucide icons stay Providers. Strategies that answer a decision or a value a flow uses directly (`Auth.Verifier`, `Auth.PasswordVerifier`, `Auth.Policy`, `Http.Credential`, `Http.CredentialSource`) are not pieces of a presentation and stay Invocable.
- **Tests.** The probe kind takes a component at its target; page, layout, pane and call-tree manifests reach their kinds through it, and composites read through the read probe move to the invoke probe.

### What breaks, and for whom

- **App authors:** nothing changes in their manifests. Instances of UI kinds are written as before; only a UI kind placed at a step, target, route or tool is now refused.
- **Authors of modules that extend a `ui` abstract:** ongoing, a new field, layout, column, filter, pane or composite inherits the role and writes nothing. Once, a kind that restates `capability: Telo.Invocable` or `Telo.Provider` deletes that line, and a templated composite writes `invoke:`.
- **Consumers of a third-party UI module that has not been republished:** the module is refused at the `imports:` entry with `EXTENDS_CAPABILITY_MISMATCH` until its publisher republishes. A migration cannot carry this: core migrations run before definitions are read and cannot see a parent's role. The plan assumes few such modules and no manifest outside the repo that uses a UI kind as a free-standing step or handler; neither was checked against the hub. A flow that needs a page inside it would call for an operation kind that wraps the component, which is not part of this plan.
- **Modules that adopt the role** carry a floor measured by `telo release floor`.

### Documentation

The capabilities sections of the root guide, the analyzer guide and the kernel guide (a component is dispatched by its holder; the roster gains a row); the `modules/CLAUDE.md` declarative-UI paragraph that calls `Ui.Composite` a provider of `{ node?, assets }`; the `ui` module's docs and the READMEs of the touched modules; the authoring agent's primer; the hub guides for building a UI and designing a library; the extend guides for capabilities and templated definitions. One `Added` fragment per touched unit states the break and what to write instead.

## Verify

1. **Pickers.** Studio's step, target, route, queue-worker and tool pickers list no kind from `ui`, `crud-ui`, `alert-rules-ui` or `alerting-ui`, and from `metrics-ui` only `ParseExpression` and `PrintExpression`. Every form, listing and filter bar still offers the field, layout, column and filter kinds of other modules.
2. **Refusal.** A step `invoke: !ref somePage` gives `REFERENCE_KIND_MISMATCH` from `telo check` and `ERR_REFERENCE_KIND_MISMATCH` from `telo run`, with the wording under Surface; the same pair is pinned in the check/run agreement suite.
3. **Fixtures.** The fixture field kinds that declare no capability (`external-field`, `external-filter`, `column-kind`, `help`) are accepted in forms, bars, tables and layouts, and refused at a step.
4. **Templates.** A templated component writing `provide:` is `TEMPLATE_DISPATCH_CAPABILITY` from `telo check` and `ERR_TEMPLATE_DISPATCH_CAPABILITY` at registration in both kernels, in the agreement suite and the check-conformance vectors.
5. **Capability conformance.** A roster row and a `slots` row: `Telo.Executable` does not accept `Telo.Component`; a component slot accepts it. All four runners pass.
6. **Module tests.** The manifest tests of `ui`, `ui-react`, `crud-ui`, `metrics-ui`, `alert-rules-ui` and `alerting-ui` pass, with pages, layouts and panes reached through the probe.
7. **Sweep.** No kind in the repo that extends a `ui` component abstract restates `Telo.Invocable` or `Telo.Provider`.
8. **Names.** No `Telo.*` term and no `x-telo-*` annotation uses "renderer" for the piece; `Ui.Renderer` keeps its meaning.

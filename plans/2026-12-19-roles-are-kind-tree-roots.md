---
status: done
priority: medium
depends-on: [2026-12-17-capability-is-not-inheritance.md]
packages: [analyzer, kernel, sdk, cli, modules, examples, starters, blueprints, packages/ide-support, packages/language-server, packages/editor-protocol, packages/debug-ui, apps/studio, apps/hub, apps/hub-web, apps/authoring-agent]
refinement: not-started
---

# Roles are the roots of the kind tree

## Problem

What a kind is takes two keys. `capability:` names a lifecycle role and `extends:` names the kind it specializes, and every role is already a built-in abstract. The role is single, inherited and may not change down a chain, so `capability:` can only repeat the chain or contradict it, and checks exist to refuse the contradiction.

The roles are named for how a kind is entered, not for what it is, and the model leaks:

- `Telo.Invocable` means "has `invoke()`", which drawn parts of an interface also have, so slots that run operations accept them.
- `Telo.Sequence` is `Telo.Runnable` and is also invoked at steps, so what a role says about dispatch cannot be trusted and dispatch is decided by which methods an instance happens to have.
- A step's `invoke:` therefore has a second rule beside the slot rule, which passes `Telo.Provider` and `Telo.Service` kinds that fail at run.

## Constraints

- Implementation should not focus on making this backwards compatible with the old telo apps. If backwards compatibility can be achieved than fine, but it must not be the goal nor driver of the design.

## Surface

**Added**

- `Telo.Operation` — built-in role: called with inputs, answers outputs under its contract.
- `Telo.Task` — built-in role: one-shot work, started and awaited.
- `entryPoint` — key on a built-in role: the method the kernel dispatches (`invoke`, `run`, `start`, `provide`, `call`, `write`, `mount`, `none`).
- `role` — the role of a kind in the outline, module graph, editor protocol, `telo module manifest --json` and the hub API and database.
- `KIND_ROLE_MISSING`, `ERR_KIND_ROLE_MISSING` — a kind whose `extends:` chain reaches no role.
- `EXTENDS_NOT_DECLARABLE`, `ERR_EXTENDS_NOT_DECLARABLE` — a module kind extending `Telo.Executable` or `Telo.Template`.
- `TEMPLATE_DISPATCH_ROLE_MISMATCH`, `ERR_TEMPLATE_DISPATCH_ROLE_MISMATCH` — a template body key the kind's role does not name.
- `KIND_IMPLEMENTATION_MISSING`, `ERR_KIND_IMPLEMENTATION_MISSING` — a concrete kind with no controller, inherited controller or body.
- `ERR_CONTROLLER_ENTRY_POINT_MISSING` — a controller that does not implement its role's entry point, at creation.
- `ERR_ROLE_UNSUPPORTED` — the Rust kernel meeting a role it does not host.
- `CAPABILITY_REMOVED` — migration warning: `capability:` became `extends:` or was deleted.
- `ROLE_RENAMED` — migration warning: `Telo.Invocable` / `Telo.Runnable` became `Telo.Operation` / `Telo.Task`.
- `X_TELO_REF_ADMITS_TASK` — migration warning: a slot's `kind: Telo.Executable` beside `passes`, `restInputs`, `inputType`, `outputType` or `outputTo` became `Telo.Operation`.
- `THROWS_ON_NON_DISPATCH_ROLE` — replaces the `_CAPABILITY` spelling.

**Changed**

- `extends:` — names what a kind is; every `Telo.Definition` and `Telo.Abstract` reaches exactly one role through it.
- `x-telo-ref` `kind:` — names kinds only, roles being kinds; a candidate is accepted when a named kind is on its `extends:` chain.
- `Telo.Executable` — a parent of `Telo.Operation` and `Telo.Task` that module kinds cannot extend.
- `Telo.Sequence` — a `Telo.Operation`.
- A bare `targets:` entry — accepts an executable or a service; an operation there is invoked once with `{}`.
- Template body keys — legal only for the role that dispatches them.
- `REFERENCE_KIND_MISMATCH` at a role slot — names the candidate's role and the roles the slot takes; a step reports one finding.
- `outlineVersion` — `3`.
- `Queue.Consumer` — a `Telo.JsonSchema` named shape that `Queue.Worker` and `Queue.Drain` reference.

**Removed**

- `capability:`.
- `Telo.Invocable`, `Telo.Runnable`.
- `CAPABILITY_UNKNOWN` (`EXTENDS_UNKNOWN_TARGET` instead), `CAPABILITY_NOT_DECLARABLE`, `CAPABILITY_SHADOWS_EXTENDS`, `EXTENDS_CAPABILITY_MISMATCH`, and their `ERR_` twins.
- `PROVIDE_ON_NON_PROVIDER`, `MOUNT_ON_NON_MOUNT`, `PROVIDE_DISPATCHER_CONFLICT`, `MOUNT_DISPATCHER_CONFLICT`, `PROVIDER_MISSING_IMPLEMENTATION`, `TEMPLATE_TARGETS_CAPABILITY`, and their `ERR_` twins.
- `ERR_CAPABILITY_UNSUPPORTED`.

## Vocabulary

+3 −3 (adds `Telo.Operation`, `Telo.Task`, `entryPoint`; removes `capability`, `Telo.Invocable`, `Telo.Runnable`)

**`Telo.Operation`**

- **Need.** A slot that runs an operation must accept a query and refuse a drawn part, although both are entered by `invoke()`.
- **Cheaper options.** *Keep `Telo.Invocable`:* it names a method that two different things share.
- **Future uses.** Every operation kind of every module.
- **Editor.** Completion and hover on `extends:` from the role's description; new work: completion offers the declarable roles, and Studio's capability field becomes a parent choice.

**`Telo.Task`**

- **Need.** A one-shot job (`Sql.Schema` run at boot) needs a role of its own name.
- **Cheaper options.** *Keep `Telo.Runnable`:* it names `run()`, which a service has too.
- **Future uses.** Every one-shot kind.
- **Editor.** As `Telo.Operation`.

**`entryPoint`**

- **Need.** The kernel and analyzer must know how a role is dispatched without naming roles in code.
- **Cheaper options.** *Code that names each role:* every new role is found and edited in each reader, in two languages. *A key authors write:* it could only restate the role.
- **Future uses.** Any role added later, `Telo.Component` first.
- **Editor.** Not authored; nothing to edit.

## Impact

- **Performance:** None on a hot path. A kind's role is resolved once per registration.
- **Complexity:** one relation and one acceptance rule replace two keys, a role hierarchy, a step rule and a method-presence exception; every module manifest is rewritten once.

## Solution

### The rule

`extends: X` means "this kind is an X", everywhere X is accepted, transitively. A kind's role is the nearest role along that chain, and it cannot change further down. A kind whose chain reaches no role is `KIND_ROLE_MISSING`. A slot's `kind:` names kinds (a module abstract, a concrete kind, a role, or a list), and a candidate is accepted when one of them is on its chain. `use:` states how control moves and never decides acceptance; `call` includes a call made while the holder is being created.

The pattern is the root base class of Android components and Unity scripts: the runtime implements a closed set of lifecycles and user code extends exactly one. Telo departs in holding each root's facts as data.

### The roles

| Role | `entryPoint` | What it is |
|---|---|---|
| `Telo.Operation` (under `Telo.Executable`) | `invoke` | Called with inputs, answers outputs. |
| `Telo.Task` (under `Telo.Executable`) | `run` | One-shot work, awaited; returns what undoes it. |
| `Telo.Service` | `start` | Long-lived; started at boot or by a target, never called. |
| `Telo.Provider` | `provide` | A configuration or value source; fields evaluated at creation. |
| `Telo.Mount` | `mount` | Mounted into a service. |
| `Telo.Sink` | `write` | A record stream the runtime writes to. |
| `Telo.Type` | `none` | A pure shape. |
| `Telo.Callable` | `call` | A function reached from CEL. |
| `Telo.Template` | `none` | The built-in documents. |

`Telo.Executable` has no entry point and is not declarable. `Telo.LogSink`, `Telo.TraceSink` and `Telo.MetricSink` extend `Telo.Sink`; `Telo.Translations` extends `Telo.Provider`; `Telo.JsonSchema` extends `Telo.Type`; `Telo.Target` extends `Telo.Service`; `Telo.Value` and `Telo.OpenUrl` extend `Telo.Operation`; `Telo.Function` extends `Telo.Callable`; the built-in documents extend `Telo.Template`; a need type's synthesized kind extends `Telo.Provider`.

Everything that names a role to decide behaviour reads `entryPoint` instead: `inputs` is in scope for `invoke` and `run`; `openedBy: dispatch` needs `invoke`, `run` or `start`; the observation deadline is the first dispatch; the module graph's dispatch row and Studio's inputs/outputs group follow it.

### What an author writes

Before:

```yaml
kind: Telo.Library
metadata: { name: Greetings, version: 1.0.0 }
exports: { kinds: [Greet, Seed, Desk] }
---
kind: Telo.Definition
metadata: { name: Greet }
capability: Telo.Invocable
controllers: [pkg:telo/local/js?path=./greet.mjs#Greet]
schema: { type: object, additionalProperties: false, properties: {} }
---
kind: Telo.Definition
metadata: { name: Seed }
capability: Telo.Runnable
controllers: [pkg:telo/local/js?path=./seed.mjs#Seed]
schema: { type: object, additionalProperties: false, properties: {} }
---
kind: Telo.Definition
metadata: { name: Desk }
capability: Telo.Invocable
controllers: [pkg:telo/local/js?path=./desk.mjs#Desk]
schema:
  type: object
  required: [handler]
  additionalProperties: false
  properties:
    handler: { x-telo-ref: { kind: Telo.Invocable, use: call } }
```

After:

```yaml
kind: Telo.Library
metadata: { name: Greetings, version: 1.0.0 }
exports: { kinds: [Greet, Seed, Desk] }
---
kind: Telo.Definition
metadata: { name: Greet }
extends: Telo.Operation
controllers: [pkg:telo/local/js?path=./greet.mjs#Greet]
schema: { type: object, additionalProperties: false, properties: {} }
---
kind: Telo.Definition
metadata: { name: Seed }
extends: Telo.Task
controllers: [pkg:telo/local/js?path=./seed.mjs#Seed]
schema: { type: object, additionalProperties: false, properties: {} }
---
kind: Telo.Definition
metadata: { name: Desk }
extends: Telo.Operation
controllers: [pkg:telo/local/js?path=./desk.mjs#Desk]
schema:
  type: object
  required: [handler]
  additionalProperties: false
  properties:
    handler: { x-telo-ref: { kind: Telo.Operation, use: call } }
```

A slot that takes anything a flow can run names `Telo.Executable`. One that passes arguments or reads the answer names `Telo.Operation`: declaring `passes`, `restInputs`, `inputType`, `outputType` or `outputTo` on a slot admitting a task is refused under that key's `X_TELO_REF_INVALID_*` code, except that a scalar `kind: Telo.Executable` beside one is migrated to `Telo.Operation` (`X_TELO_REF_ADMITS_TASK`).

An application using it is unchanged:

```yaml
kind: Telo.Application
metadata: { name: Acme, version: 1.0.0 }
imports: { Greetings: ./greetings }
targets:
  - !ref seed
  - { name: hello, invoke: !ref greet }
---
kind: Greetings.Greet
metadata: { name: greet }
---
kind: Greetings.Seed
metadata: { name: seed }
```

### Refusals

```yaml
kind: Telo.Application
metadata: { name: Acme, version: 1.0.0 }
imports: { SQLite: oci://ghcr.io/telorun/sqlite }
targets:
  - { name: read, invoke: !ref db }
---
kind: SQLite.Connection
metadata: { name: db }
file: ":memory:"
```

```console
$ telo check app.yaml
app.yaml:5:28  error  Telo.Application/Acme: reference at 'targets[0].invoke' → 'SQLite.Connection' extends 'Telo.Provider', not 'Telo.Executable' — 'Telo.Executable' takes a 'Telo.Operation' or a 'Telo.Task'  REFERENCE_KIND_MISMATCH

1 error
```

```yaml
kind: Telo.Library
metadata: { name: Broken, version: 1.0.0 }
---
kind: Telo.Abstract
metadata: { name: Rules }
schema: { type: object, properties: { limit: { type: integer } } }
---
kind: Telo.Definition
metadata: { name: Settings }
extends: Telo.Provider
schema: { type: object, additionalProperties: false, properties: {} }
resources:
  - kind: Telo.Value
    metadata: { name: one }
    value: 1
invoke: !ref one
```

```console
$ telo check broken/telo.yaml
broken/telo.yaml:4:1  error  Telo.Abstract/Rules: reaches no role — extend one, or make it a named shape  KIND_ROLE_MISSING
broken/telo.yaml:16:1  error  Telo.Definition/Settings: 'invoke:' is not how a 'Telo.Provider' is dispatched — write 'provide:'  TEMPLATE_DISPATCH_ROLE_MISMATCH
broken/telo.yaml:8:1  error  Telo.Definition/Settings: has no controller, no inherited controller and no 'provide:'  KIND_IMPLEMENTATION_MISSING

3 errors
```

### Shared schema without a shared role

Kinds of different roles share a schema through a named shape, never a parent. `Queue.Consumer` becomes a `Telo.JsonSchema` holding the delivery rules, referenced by `Queue.Worker` (a service) and `Queue.Drain` (a task). Every annotation in it — reference slots, zones, contexts, eval marks — is read through the named shape exactly as when written in place.

### Dispatch

Dispatch is nominal: the kernel enters a kind only through its role's entry point, and a method a controller exposes beyond it is never called.

- `Telo.Sequence` is a `Telo.Operation` and has no `run()`.
- A boot entry is dispatched through its role's entry point. A bare `targets:` entry — Application, `Telo.Target`, a template's, a sequence's own over its `with:` members — accepts an executable or a service. An operation there is invoked once with `{}`, its output discarded, a throw failing the boot. Required inputs `{}` cannot satisfy are `CONTRACT_INPUTS_AT_RUN_SITE`, and the repair is an inline invoke step with `inputs:`.
- A template body key is legal only where the role's entry point names it: `invoke:` for `invoke`, `run:` / `targets:` for `run` and `start`, `provide:` for `provide`, `mount:` for `mount`; a role whose entry point is `none` is never entered, so its kinds write no body key and need no implementation. Writing `run:` with `targets:` stays `TEMPLATE_TARGETS_WITH_RUN`. An `invoke:` target must be dispatched by `invoke`, a `run:` target by `run` or `start`, a `provide:` target by `provide` or `invoke`, a `mount:` target by `mount`.
- A kind that would be both a service and a thing that is called is two kinds: the service, and an operation holding it.
- Every controller and manifest that relies on a method or a step leniency the role does not name is split or given the right role.

### Legacy spellings

A legacy spelling whose meaning one document states loads with its warning. A legacy layout the role model cannot state is refused: a role reached only through `capability:` beside an `extends:` whose chain reaches no role (`KIND_ROLE_MISSING`), and a template body key the migrated role does not dispatch (`TEMPLATE_DISPATCH_ROLE_MISMATCH`). A dependency's refusal is reported at the `imports:` entry; where the defect is written in a published artifact whose files carried core migrations, the message names their codes and `telo upgrade` (`-r` when a path-reached library writes the import of the artifact) on the reporting file.

- `capability:` with no `extends:` is renamed to `extends:`; beside `extends:` it is deleted, because the role comes from the parent. Both warn `CAPABILITY_REMOVED`.
- `Telo.Invocable` and `Telo.Runnable` are renamed wherever a kind name is written — `extends:`, `x-telo-ref`, `callsCoReferrers`, zone requirements, referrer and resource rules, library `resources:` and `needs:` — warning `ROLE_RENAMED`. The migration engine gains a match over those positions, read from the one reader that says where a kind is named.
- `telo migrate` writes both back.
- The dependency's rewrite of `extends: Telo.<role>` into `capability:`, with `EXTENDS_SHADOWS_CAPABILITY`, `EXTENDS_ROLE` and `ERR_EXTENDS_ROLE`, is removed if it shipped.

```yaml
kind: Telo.Library
metadata: { name: Old, version: 1.0.0 }
---
kind: Telo.Definition
metadata: { name: Greet }
capability: Telo.Invocable
controllers: [pkg:telo/local/js?path=./greet.mjs#Greet]
schema: { type: object, additionalProperties: false, properties: {} }
```

```console
$ telo check old/telo.yaml
old/telo.yaml:6:13  warning  Telo.Definition/Greet: 'capability:' is now 'extends:' — run `telo migrate`  CAPABILITY_REMOVED
old/telo.yaml:6:13  warning  Telo.Definition/Greet: 'Telo.Invocable' is now 'Telo.Operation' — run `telo migrate`  ROLE_RENAMED

0 errors, 2 warnings
```

### Both languages

The Rust analyzer and kernel read roles the same way, and both refuse a boot entry that is neither executable nor a service. The Rust kernel hosts every role whose entry point it implements — `invoke` today — and refuses the rest with `ERR_ROLE_UNSUPPORTED`. The controller interfaces in the SDK (`Invocable`, `Runnable`, `Provider`) keep their names: they name the method a controller implements, which several roles share.

### Also owed

The built-in vocabulary archive; capability-conformance, check-conformance and outline vectors; the check/run agreement suite; `telo release floor` for every module; the root, analyzer, kernel, SDK and built-ins guides; the kind-inheritance, manifest-migrations, diagnostics, controller-protocol and invocation-contract docs; the authoring agent's primer; the hub guides for building a UI and designing a library; one `Added` fragment per touched unit stating the break.

## Verify

1. After `telo migrate`, no `capability:`, `Telo.Invocable` or `Telo.Runnable` remains, and the tests of every touched module pass.
2. Both analyzers: `Telo.Sequence` and a Sql query are assignable to `Telo.Executable`; a provider, a service and a mount are not.
3. The two refusal manifests give exactly the findings shown, and `telo run` refuses both at load; each is pinned in the check/run agreement suite.
4. A published artifact using the old spellings loads and runs, with the two warnings; one of the two refused layouts is refused at the `imports:` entry, by `telo check` and by `telo run`.
5. `Queue.Worker` and `Queue.Drain` give the same findings, zones, contexts and run behaviour as before.
6. A bare `targets:` entry naming a sequence runs it once; one with a required input is `CONTRACT_INPUTS_AT_RUN_SITE`.
7. A source sweep finds no role name deciding dispatch.
8. Studio's parent choice offers the declarable roles, and its pickers list what `telo check` accepts.

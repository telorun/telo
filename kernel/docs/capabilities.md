---
description: "The closed set of built-in roles a kind reaches through extends — Operation, Task, Service, Provider, Mount, Sink, Type, Callable, Template — and the one method the kernel dispatches for each"
sidebar_label: Roles
---

# Roles

`extends: X` on a `Telo.Definition` or `Telo.Abstract` means "this kind is an X", everywhere X is accepted, transitively. Every kind reaches exactly one built-in **role** along that chain. The role says how the kernel interacts with instances during the init loop, the run phase and shutdown, and it cannot change further down the chain.

```yaml
kind: Telo.Definition
metadata: { name: Client }
extends: Telo.Provider
```

A kind whose chain reaches no role is `KIND_ROLE_MISSING`. A concrete kind with no controller, inherited controller or template body is `KIND_IMPLEMENTATION_MISSING`. When a domain concept needs two roles — a server that is also called — it is two kinds: the service, and an operation holding it.

---

## The roles

Each role declares an `entryPoint`: the one method the kernel dispatches.

| Role              | `entryPoint` | What it is                                                                  |
| ----------------- | ------------ | --------------------------------------------------------------------------- |
| `Telo.Operation`  | `invoke`     | Called with inputs, answers outputs under its contract.                     |
| `Telo.Task`       | `run`        | One-shot work, started and awaited; returns what undoes it.                 |
| `Telo.Service`    | `start`      | Long-lived; started at boot or by a target, never called.                   |
| `Telo.Provider`   | `provide`    | A configuration or value source; fields evaluated at creation.              |
| `Telo.Component`  | `invoke`     | A part of a presentation its holder places and calls; never a step or target. |
| `Telo.Mount`      | `mount`      | Mounted into a service at a declared prefix or path.                         |
| `Telo.Sink`       | `write`      | A record stream the runtime writes to.                                      |
| `Telo.Type`       | `none`       | A pure shape, never instantiated.                                           |
| `Telo.Callable`   | `call`       | A function reached from CEL.                                                |
| `Telo.Template`   | `none`       | The built-in documents (`Telo.Application`, `Telo.Library`, `Telo.Definition`, …). |

`Telo.Executable` is the parent of `Telo.Operation` and `Telo.Task`: a slot naming it takes anything a flow can run. A module kind cannot extend `Telo.Executable` or `Telo.Template` (`EXTENDS_NOT_DECLARABLE`).

Dispatch is nominal: the kernel enters a kind only through its role's entry point, and a method a controller exposes beyond it is never called. Where a kind may STAND is decided by kind, never by entry point: a `Telo.Component` is entered through `invoke` as an operation is, yet a step, a boot target or a slot naming `Telo.Operation` refuses it, and a template body's `invoke:` / `run:` / `targets:` / `provide:` / `mount:` takes the kinds its role lists for the key (the roster's `dispatchTargets`). A controller that lacks the method its role's entry point names is refused when the instance is created (`ERR_CONTROLLER_ENTRY_POINT_MISSING`); a mount is reached by its holder, and a role entered through `none` requires nothing.

---

## Controller interfaces

The SDK's interfaces are named after the method a controller implements, which several roles share.

### `Telo.Operation`

```ts
interface Invocable<TInput, TOutput> {
  invoke(inputs: TInput): Promise<TOutput>;
}
```

The kernel expands call-site `inputs`, applies the call's retry policy, validates them against `inputType` and validates the result against `outputType`. Any step, route handler or explicit call uses this contract. See [invocable.md](capabilities/invocable.md) for the invocation layer.

**Typical use:** request handlers, database queries, function-like steps, LLM calls.

### `Telo.Task`

```ts
interface Runnable {
  run(): Promise<void>;
}
```

The kernel calls `run()` when a boot entry or a step reaches the task, and awaits it. A rejected promise is a fault.

**Typical use:** migrations, one-shot jobs, test suites.

### `Telo.Service`

```ts
interface Service {
  run(): Promise<void>;
}
```

Started at boot or by a target and kept running; a service holds the kernel while it is armed. It is never called.

**Typical use:** HTTP servers, message queue consumers, persistent listeners.

### `Telo.Mount`

Attached to the service holding it at a declared prefix or path: the service registers it while it starts, and the kernel never enters it. A templated mount (`mount:`) forwards that registration to the entry its `mount:` names, which must be a mount.

**Typical use:** route groups, middleware layers.

### `Telo.Provider`

```ts
interface Provider {
  init(): Promise<void>;
}
```

Initialized during the multi-pass init loop, before tasks and services start. Compile-time CEL expansion applies to every field, because a provider's outputs must be resolved before the controllers that depend on them are initialized.

**Typical use:** connection pools, configuration stores, secret managers, shared clients.

---

## What a bare target accepts

A bare `targets:` entry — an Application's, a `Telo.Target`'s, a template's, a sequence's own over its `with:` members — takes an executable or a service. An operation listed there is invoked once with `{}`, its output discarded, and a throw fails the boot. An operation whose required inputs `{}` cannot satisfy is `CONTRACT_INPUTS_AT_RUN_SITE`; write an inline invoke step with `inputs:` instead.

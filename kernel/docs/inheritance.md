---
description: "Inheritance via extends: abstract interface declaration (Telo.Abstract) and implementation pattern for pluggable subsystems"
---

# Inheritance

`extends` on a `Telo.Definition` or `Telo.Abstract` says what the kind **is**: a built-in role, an abstract interface or another kind. Declaring an abstract of another module is the extension point for pluggable subsystems: one module defines the contract, other modules provide implementations.

```yaml
# modules/postgres/telo.yaml
kind: Telo.Library
metadata:
  name: Postgres
  version: 1.0.0
imports:
  Sql: ../sql
---
kind: Telo.Definition
metadata:
  name: Connection
extends: Sql.Connection
```

A kind is accepted wherever any kind on its `extends:` chain is, transitively. That chain ends at exactly one [role](./capabilities.md), which the kind inherits and cannot change.

`extends` takes an **alias-form** string `"<Alias>.<AbstractName>"` — the same shape as kind prefixes (`kind: Http.Api`, `kind: Sql.Query`). The alias is resolved against the declaring file's own `imports:` map, so the target's module version is pinned through the import source. Identity-form strings (`"std/sql#Connection"`) are intentionally rejected: they don't carry version information and they duplicate resolution paths. `x-telo-ref` takes the same alias form, for the same reasons.

---

## Declaring an Abstract Interface (`Telo.Abstract`)

A module declares an abstract interface with `kind: Telo.Abstract`. This registers a named slot that other modules can target via `extends`.

```yaml
# modules/sql/telo.yaml
kind: Telo.Abstract
metadata:
  name: Connection
extends: Telo.Provider
```

`Telo.Abstract` accepts `metadata`, `extends`, and `schema` — but never `controllers` (it has no runtime implementation). Its role passes to every implementation: an abstract that extends `Telo.Operation` makes each of them an operation. An abstract that reaches no role is `KIND_ROLE_MISSING`; a schema shared between kinds of different roles is a `Telo.JsonSchema` named shape, not a parent.

---

## Providing an Implementation

A definition extends an abstract interface by (a) importing the abstract's library via the module doc's `imports:` map and (b) setting `extends` to `<Alias>.<AbstractName>`:

```yaml
kind: Telo.Library
metadata:
  name: Postgres
  version: 1.0.0
imports:
  Sql: ../sql
---
kind: Telo.Definition
metadata:
  name: Connection
extends: Sql.Connection
schema:
  type: object
  properties:
    url: { type: string }
    poolSize: { type: integer }
controllers:
  - pkg:telo/local/js?path=./nodejs/postgres.mjs&local_path=./nodejs/src/index.ts#ConnectionController
```

**Analyzer behavior:** For every reference typed `x-telo-ref: Sql.Connection`, the analyzer accepts any resource whose kind has `SQL.Connection` (the canonical form after alias resolution) on its `extends:` chain. A role is a kind like any other, so a slot naming `Telo.Operation` or `Telo.Executable` is judged the same way.

---

## Legacy spellings

Published modules may name a kind's role with a `capability:` key, and the operation and task roles as `Telo.Invocable` and `Telo.Runnable`. Both are rewritten at load, so such modules keep working, and `telo migrate` writes the rewrite to the file:

- `capability:` with no `extends:` is renamed to `extends:`; beside `extends:` it is deleted. Warns `CAPABILITY_REMOVED`.
- `Telo.Invocable` and `Telo.Runnable` become `Telo.Operation` and `Telo.Task` wherever a kind name is written. Warns `ROLE_RENAMED`.

```yaml
# Legacy, migrated and warned
capability: Telo.Invocable

# Canonical
extends: Telo.Operation
```

---

## Reference from Schema

Abstract kinds are referenced in other definitions' schemas using `x-telo-ref`, in the **same alias-qualified form** `extends` takes:

```yaml
# In Sql.Query's schema
properties:
  connection:
    x-telo-ref:
      kind: Self.Connection
      use: dependency
```

`Self.<Kind>` names a kind the declaring library owns; `<Alias>.<Kind>` names one it imports; `Telo.<Kind>` names a built-in. The constraint is resolved in the **declaring** module's scope and rewritten to the canonical `<module>.<Kind>` before registration, so the registry answers reference queries with no module context — which is what lets one grammar serve both fields.

The legacy identity form (`"std/sql#Connection"`) still resolves, for module versions published before the unification, and warns as `X_TELO_REF_LEGACY_IDENTITY`.

---

## Summary

| Field           | Purpose                                               | Scope                                                 |
| --------------- | ----------------------------------------------------- | ----------------------------------------------------- |
| `extends`       | Says what the kind is: a role, an abstract or a kind  | Any definition; alias-form via file's `imports:` map  |
| `Telo.Abstract` | Declares a pluggable abstract interface               | Any library                                           |

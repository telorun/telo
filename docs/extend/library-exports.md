---
sidebar_label: Re-exporting a Contract
slug: /extend/library-exports
description: "Mark an import reexport: true so a library brings the kinds and shapes of a contract it implements, and its importers configure one module instead of two."
---

# Re-exporting a contract

A store, queue or engine is configured in one module and operated through a contract module. Without help, an application importing `acme-store` would also import `acme-contract` only to write the contract's `Query` or `Enqueue` kinds. A library avoids that by marking the import of its contract:

```yaml
kind: Telo.Library
metadata: { name: AcmeStore, version: 1.0.0 }
imports:
  Contract: { source: ../acme-contract, reexport: true }
exports:
  kinds: [Connection]
```

An application then imports `acme-store` alone and writes `AcmeStore.Query` beside `AcmeStore.Connection`. `AcmeStore.Query` is the contract's `Query`: it takes any engine's connection, and the contract's controller runs.

A feature library for a screen is the other shape: it imports `ui` without `reexport` and exports one kind that `extends: Ui.Router` when the feature has more than one page, so its importer mounts it with one `mounts` entry and links it by `!ref` (see [templated definitions](/extend/templated-definitions#a-feature-of-several-pages--a-router-template)).

## What a marked import brings

A *contract* of a library is any module declaring an abstract on the `extends` chain of one of the library's concrete kinds. The library's *selection* starts with its own concrete kinds and grows until nothing more joins. A contract's concrete kind joins when:

1. **Operation** — it has a single-valued reference slot (a property, not a list item) whose declared kind a selected kind is or extends. A slot typed by a role or another `Telo.*` kind never counts.
2. **Closed variant** — it extends a contract abstract that types a reference slot of a selected kind, and no kind of the library extends that abstract.
3. **Zone step** — one of its zone requirements names a kind a selected kind is or extends (a `Sleep` step that requires the journal's run zone).

A kind's reference slots include those inside a named shape its schema takes, so a slot moved into a shared shape still counts.

The import brings the selected kinds, the concrete kinds their slots declare (and theirs in turn), every shape or instance those kinds' documents name (an `inputType`, a `$ref`, a `!ref` in a template body), the shapes those shapes name, and the contract's ready-made instances of them — each only when the marked module exports it. Abstracts and the contract's other kinds are never brought, so same-named kinds such as `Connection` or `Table` do not collide. The selection is computed at every load: when the contract gains an operation, the library picks it up by bumping the import.

A shared half that applications never import (`acme-queue-sql`) marks nothing; the engines built on it mark it.

## Collisions

A computed name that an own kind, a hand-written `exports.kinds` entry or another marked import already exports is `EXPORT_KIND_DUPLICATE` (`EXPORT_RESOURCE_DUPLICATE` for a shape or instance), reported at the import and naming both owners. Unmark one import, or rename the less generic kind. A hand-written `Alias.Kind` entry equal to a computed one is accepted. An `Application` import has no `reexport` key.

## Reading the result

`telo module manifest --json` lists every re-export, hand-written or computed, as `reexports: [{ name, list, owner: { ref, name, version } }]`, `list` being `kinds` or `resources` and `owner` the module that declares the name. A registry reads it to show which backends bring which kinds.

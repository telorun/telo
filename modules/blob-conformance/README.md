# Blob Conformance

`blob-conformance` — the promises of a [`Blob.Store`](https://hub.telo.run/module/oci/ghcr.io/telorun/blob/)
that one process can show, as one run against the store you hand it. A storage module imports it
in its own tests; a store that passes can stand behind `Blob.Put`, `Blob.Get`,
`Blob.Head` and `Blob.Delete` in any application.

## Why use this

- **One suite for every backend.** The cases are the
  [store contract](https://hub.telo.run/module/oci/ghcr.io/telorun/blob/)'s, conditional writes
  included, and ask nothing of a store beyond it. They cover the promises one process
  can show; [the rest](docs/suite.md#what-stays-with-the-storage-module) a storage
  module tests itself. A backend in another repository runs the same ones as the
  backends Telo ships.
- **No setup.** Every case works beneath a key prefix it mints and removes what it
  stored, so a shared bucket or directory needs no preparation and runs may
  overlap.
- **A failure names the promise.** The run stops at the first broken one with the
  expected and actual values.

## Contents

| Name | What it is |
| --- | --- |
| [`suite`](docs/suite.md) | A `Telo.Target` running every case in order. The only export. |

| Input | Type | Required | Purpose |
| --- | --- | --- | --- |
| `store` | a `Blob.Store` | yes | The store under test, supplied under `resources:` at the import. |

## Example

A storage module's test, exiting non-zero when a promise is broken:

```yaml
kind: Telo.Application
metadata: { name: VaultConformance, version: 1.0.0 }
imports:
  Acme: ../
  BlobConformance:
    source: oci://ghcr.io/telorun/blob-conformance@<version>
    resources: { store: !ref vault }
targets: [!ref BlobConformance.suite]
---
kind: Acme.VaultStore
metadata: { name: vault }
vault: conformance
```

## Reference

- [The suite](docs/suite.md) — each case, and what a storage module still tests itself.

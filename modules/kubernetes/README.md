# Kubernetes

`kubernetes` — apply, read and delete the objects of one namespace of a Kubernetes cluster, with
the rights the host grants the application for that namespace as a typed need. It drives
built-in kinds and the kinds an installed operator defines alike, reports a missing operator
as its own failure, and trusts only the certificate authority the need names.

## Kinds

- **`Kubernetes.NamespaceAccess`** — need type, one per module. Fields `server`, `namespace`,
  `caCertificate` and `tokenFile`; parameter `rules`, a list of `{ apiGroups, resources, verbs }`
  over namespaced resources. A host supplies it only where its admin allows it and only with
  exactly the rules asked. See [docs/namespace-access.md](docs/namespace-access.md).
- **`Kubernetes.Connection`** — provider over that access (`access: !ref <need>`). It trusts
  the need's CA alone, reads the token file again on every request and remembers the kinds the
  cluster serves.
- **`Kubernetes.Apply`** — input `{ object }`, output `{ object }`: server-side apply as field
  manager `telo`, conflicts forced. `object` requires `apiVersion`, `kind` and `metadata.name`.
- **`Kubernetes.Get`** — input `{ apiVersion, kind, name }`, output `{ object }`, null when the
  object does not exist.
- **`Kubernetes.Delete`** — same input, output `{ deleted }`: true once the object no longer
  exists, false while a finalizer holds it.

Each operation takes a `connection` and acts in that connection's namespace; an object that
names another namespace is refused, never moved. The operations are safe to repeat, so a plain
`retry:` covers a temporary API server failure. Details and failure codes:
[docs/operations.md](docs/operations.md).

## Example

```yaml
kind: Telo.Application
metadata: { name: AcmeProvisioner, version: 0.1.0 }
imports: { Kubernetes: ../kubernetes }
needs:
  access:
    kind: Kubernetes.NamespaceAccess
    parameters:
      rules:
        - { apiGroups: [acme.example], resources: [clusters], verbs: [get, create, patch, delete] }
targets:
  - name: cluster
    invoke: { kind: Kubernetes.Apply, connection: !ref shop }
    inputs:
      object:
        apiVersion: acme.example/v1
        kind: Cluster
        metadata: { name: main }
        spec: { instances: 1 }
---
kind: Kubernetes.Connection
metadata: { name: shop }
access: !ref access
```

Readiness is the caller's CEL over what `Apply` and `Get` answer: there is no waiting kind.

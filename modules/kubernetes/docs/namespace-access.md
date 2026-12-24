# Namespace access

`Kubernetes.NamespaceAccess` is the need a module declares to act in one namespace of a cluster.
A module declares at most one (`unique`), lists in `parameters.rules` what it does there, and
reads the rest from the fulfilment:

| Field | What it is |
| --- | --- |
| `server` | The API server's address, `https://host[:port]`. |
| `namespace` | The namespace every request acts in. |
| `caCertificate` | PEM text of the certificate authority the server's certificate chains to. It is the only authority trusted; the system's roots are not consulted. |
| `tokenFile` | A host path to the file holding the service account token. |

```yaml
needs:
  access:
    kind: Kubernetes.NamespaceAccess
    parameters:
      rules:
        - { apiGroups: [acme.example], resources: [clusters, databases], verbs: [get, create, patch, delete] }
        - { apiGroups: [""], resources: [secrets], verbs: [get, create, patch, delete] }
```

Each rule names API groups (`""` is the core group), resources and verbs over namespaced
resources. A host supplies the need only where its administrator allows cluster rights for the
project and only in a namespace the environment has to itself, and it grants exactly the rules
asked. Anywhere else the need is unsupplied and the application does not start; the host says
why.

## Token rotation

The connection reads `tokenFile` on every request and sends its trimmed text as a bearer token.
A host that rotates the token in place needs no restart. An unreadable or empty file is
`ERR_KUBERNETES_UNAVAILABLE`, which names the file and never prints the token.

## Testing without a cluster

A module's own tests supply the need as a fulfilment it writes itself, pointing `server` at an
HTTPS server the test serves on loopback and `caCertificate` at that server's authority:

```yaml
kind: Kubernetes.NamespaceAccess
metadata: { name: access }
fields:
  server: !interpolate "https://127.0.0.1:${{ ports.http }}"
  namespace: shop
  caCertificate: !include-text ./tls/ca.pem
  tokenFile: !cel "variables.scratch.joinPath('token')"
```

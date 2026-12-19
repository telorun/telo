# Handling a library's events

A library announces an event; its importer reacts with a `Domain.Handler` declared in the importer's own module.

```yaml
imports:
  Domain: oci://ghcr.io/telorun/domain-events@<version>
  Iam:
    source: ./iam
    resources: { connection: !ref db }
---
kind: Domain.Handler
metadata: { name: auditUserCreated }
event: !ref Iam.UserCreated
when: !cel "!event.email.endsWith('@example.com')"
invoke: { kind: Sql.Command, connection: !ref db }
inputs:
  sql: "INSERT INTO audit_log (action, subject) VALUES ('user.created', ?)"
  bindings: [!cel "event.userId"]
```

- The library and the application each import `domain-events`; its kinds are one canonical kind each.
- `Iam.UserCreated` must be in the library's `exports.resources`; handling a non-exported event is `UNRESOLVED_REFERENCE`.
- `event` is typed from the event's schema: `event.kye` is `CEL_UNKNOWN_FIELD`, for an imported and a same-module event alike.
- `inputs` is checked against the target's `inputType`. Omitted, the target is invoked with `{}`, so a target that requires an input is `CONTRACT_INPUTS_MISMATCH`. `inputs: !cel "event"` forwards the payload whole and is checked as a whole.
- `when` is a runtime boolean over `event`; false skips the target.

## A library reacting to another library's events

A library that reacts to another library's events (an `audit` library) exports an operation or a task; the application wires it with a handler whose `invoke` is that resource. A handler declared inside a library is checked at that library's own `telo check` and again at every importer's, where every emit of the application is in view.

## Identity

An event is matched as declared in the module instance the reference reaches. A library imported twice as `isolated` has two events, each needing its own handler; a `shared` one has one, and a handler on it runs for every emit reaching it.

`telo check` of an application warns at a handler whose event no emit in the application names, since it is never called. When an emit names the same event in another instance — the declaring library imported more than once as `isolated` — the warning says to declare that library `lifecycle: shared`.

## Announcing an event another module declares

An event is often declared in a contract module and announced by the modules that implement it: a metrics contract declares that points were purged, and every store backend announces it. For a handler the application writes to see every announcement, two things hold:

- **The declaring module is `shared`.** With `lifecycle: shared` every import of it — the application's and each backend's — reaches one instance, so the event the backend announces is the event the application's handler names. Isolated, each import holds its own event and the handler is never called.
- **The emit lives in the announcing kind's template body**, as one inline `Domain.Emit` per event, handed to the controller kind's own reference slot, so the application declares no emit and wires nothing:

```yaml
# In the backend library, importing the contract as Contract.
kind: Telo.Definition
metadata: { name: Maintenance }
extends: Telo.Service
schema:
  type: object
  required: [store]
  properties: { store: { x-telo-ref: { kind: Self.Store, use: dependency } } }
resources:
  - kind: Self.Sweeper
    metadata: { name: sweeper }
    store: !cel "self.store"
    pointsPurged: { kind: Domain.Emit, event: !ref Contract.PointsPurged }
targets: [!ref sweeper]
```

Only a kind with a dispatch or a run of its own announces; a provider such as a store returns what changed and lets the announcing kind run the change and the emit in one transaction, so a handler joins it and a failing handler rolls the change back.

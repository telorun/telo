# alert-rules

Scheduled alerting and recording rules over any source that answers labelled values. A rule group is evaluated every `interval`, at instants that are whole multiples of it, by any number of evaluator replicas between them; its alerting rules turn samples into pending and firing alerts posted to alert managers, and its recording rules write their samples to a target, such as a gauge, for the rules after them. Its semantics follow Prometheus rule evaluation wherever they overlap.

Import it as `AlertRules`. It is a shared library (one instance per application) and takes no inputs:

```yaml
imports:
  AlertRules: oci://ghcr.io/telorun/alert-rules@<version>
```

A store backend keeps the groups and their state; this module declares the contract and ships no backend of its own. [`alert-rules-sqlite`](https://hub.telo.run/module/oci/ghcr.io/telorun/alert-rules-sqlite/) and [`alert-rules-postgres`](https://hub.telo.run/module/oci/ghcr.io/telorun/alert-rules-postgres/) keep them in the application's own database and re-export everything here, so one import configures a store.

## Kinds

- **`AlertRules.RuleGroup`** — `store`, `name` (the group's identity on its store), `interval`, `queryOffset` (default `0s`: the sources are read at the evaluation instant less it), `limit` (default `0`, none: the most alerts or series one rule may produce) and `rules`, evaluated in order. Two rules of one group with one name, and two groups of one name on one store, are refused before the app runs.
- **`AlertRules.AlertingRule`** — `name` (the alert's `alertname`), `source`, `inputs`, `condition` (CEL over `sample`; omitted, every sample is active), `for`, `keepFiringFor`, `labels` (CEL over `sample`), `annotations` (texts whose placeholders are the sample's labels and `value`), `onNoData` (`noData` | `alerting` | `ok` | `keepLast`) and `onError` (`error` | `alerting` | `ok` | `keepLast`).
- **`AlertRules.RecordingRule`** — `name`, `source`, `inputs` and `record`, any invocable taking `{ time, samples }`; the source's answer is handed to it unchanged, and `telo check` holds it to what the target takes.
- **`AlertRules.Ruler`** — the rule manager of one `store`, which everything else works through: `alertmanagers` (each called with `{ alerts }`, such as `Alerting.PostAlerts`), `sources` and `recordTargets` (what a saved rule's `source` and `record` name, by key; a source is called with `time` and the rest of its arguments from the saved rule's `inputs`) and `resendDelay` (default `1m`). It does nothing on its own: the operations and previews call it, and an evaluator evaluates its groups.
- **`AlertRules.Evaluator`** — a service evaluating, when it is due, every group its `ruler` declares and every group saved on its store (never a group only another application declares), and holding its declared groups on the store while it runs, so a group another application stops declaring is removed only once no evaluator declaring it is left and its 2-minute hold has lapsed. It keeps the application running while it runs, so an application whose only target is an evaluator stays up; stopping it cancels the pass in flight, waits for it to settle and releases its leases before the application exits.
- **Runtime groups** — `AlertRules.SaveGroup`, `RemoveGroup`, `Enable`, `Disable`, `ListGroups`, `GetRuleVersion` and `GetGroup` manage groups an operator writes while the app runs, each holding `ruler` and reading a declared group read-only whether or not an evaluator has run: a saved group is validated exactly as `telo check` validates a declared one, versioned, switched rule by rule, and every change is announced as `AlertRules.RuleAdded`, `RuleChanged`, `RuleRemoved`, `RuleEnabled` or `RuleDisabled`. `AlertRules.SourceInputType` is the shape of the arguments a saved rule writes for one source. See [runtime groups](docs/runtime-groups.md).
- **`AlertRules.Preview`** — evaluates one rule over a past range through its `ruler` and answers each alert's life, writing nothing. See [preview](docs/preview.md).
- **`AlertRules.Store`** — the abstract a backend implements; the contract is [`docs/store-contract.md`](docs/store-contract.md).
- **Shapes** — `AlertRules.Sample` (`{ labels, value }`, what a source answers in `samples`), `AlertRules.PostableAlert` (what the evaluator posts), `AlertRules.GroupDefinition`, `RuleDefinition` and `Actor` (what the runtime-group operations take), and `AlertRules.PreviewInput` (what `Preview` takes), each a shape a transport can read a request against.

A rule's `source` is any invocable taking `{ time }` and answering `{ samples }`, a list or a stream of samples; `sample` in `condition`, `labels` and `annotations` is typed from those samples, so a label the source does not answer is refused by `telo check`.

## Example

```yaml
kind: Telo.Application
metadata: { name: Shop, version: 1.0.0 }
imports:
  AlertRules: oci://ghcr.io/telorun/alert-rules@<version>
  RuleStore: oci://registry.acme.dev/alert-rules-store@1.0.0  # any AlertRules.Store backend
  Metrics: oci://ghcr.io/telorun/metrics@<version>
  Alerting: oci://ghcr.io/telorun/alerting@<version>
targets: [!ref evaluator]
# metricsStore, the gauges ordersFailed and failureRate and the alert manager
# are declared as the metrics and alerting modules document.
---
kind: RuleStore.Store
metadata: { name: rules }
---
kind: AlertRules.Ruler
metadata: { name: ruler }
store: !ref rules
alertmanagers: [{ kind: Alerting.PostAlerts, manager: !ref manager }]
---
kind: AlertRules.Evaluator
metadata: { name: evaluator }
ruler: !ref ruler
---
kind: AlertRules.RuleGroup
metadata: { name: checkout }
store: !ref rules
name: checkout
interval: 30s
rules:
  - kind: AlertRules.RecordingRule
    name: FailuresByReason
    source:
      kind: Metrics.Query
      source: !ref metricsStore
      expr: { aggregate: sum, by: [reason], expr: { call: rate, args: [{ selector: { metric: !ref ordersFailed }, range: 5m }] } }
    record: { kind: Metrics.Write, store: !ref metricsStore, instrument: !ref failureRate }
  - kind: AlertRules.AlertingRule
    name: CheckoutFailing
    source: { kind: Metrics.Query, source: !ref metricsStore, expr: { metric: !ref failureRate } }
    condition: !cel "type(sample.value) == double && sample.value > 0.5"
    for: 5m
    labels: { severity: page }
    annotations: { summary: "Checkout is failing for {$reason}" }
```

## Documentation

- [Rules](docs/rules.md) — alerting and recording rules, sources, conditions, labels and annotations, no data and errors.
- [Evaluation](docs/evaluation.md) — the ruler and the evaluator, when a group runs, the state of a series, resends, replicas and restarts.
- [Runtime groups](docs/runtime-groups.md) — saving, versioning, switching and reading groups while the app runs, and their events.
- [Preview](docs/preview.md) — what a rule would have done over a past range.
- [Store contract](docs/store-contract.md) — what a storage backend implements.

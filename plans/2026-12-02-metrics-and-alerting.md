---
status: done
priority: high
depends-on: []
packages: [kernel, sdk, analyzer, modules/otlp, modules/ui, modules/metrics, modules/metrics-sql, modules/metrics-postgres, modules/metrics-sqlite, modules/otlp-receiver, modules/prometheus, modules/alerting, modules/alerting-sql, modules/alerting-postgres, modules/alerting-sqlite, modules/alerting-http, modules/alert-rules, modules/alert-rules-sql, modules/alert-rules-postgres, modules/alert-rules-sqlite, modules/alert-rules-http, modules/sql, modules/sqlite, modules/postgres, modules/metrics-ui, modules/alerting-ui, modules/alert-rules-ui, blueprints/monitoring, apps/authoring-agent, apps/hub, docs]
refinement: not-started
tracking: feat/metrics-and-alerting
---

# Metrics, alerting and alert rules

## Problem

A Telo application cannot measure itself or tell anyone when something is wrong.

- **No metrics.** The kernel has logs and traces. `kernel/specs/tracing.md` and `logging.md` both say there is no metrics signal. An author who wants a request rate, an error count or a queue depth must write it into a log line and parse it elsewhere. The runtime records nothing about its own dispatches, so an app cannot alert on its error rate even with tracing turned on.
- **Nowhere to keep metrics or query them.** No module stores time series, answers a query, receives OTLP metrics from another app, or speaks the Prometheus API that Grafana and existing tools read.
- **No alerting.** Nothing groups, routes, silences, acknowledges, escalates or delivers alerts. Every app that needs "email on-call when checkout fails" hand-builds a scheduler, a state table, deduplication, retries and a UI. One such hand-built system exists: about 11,000 lines of TypeScript covering metric declarations, samples, rules with versions, `count` / `sustained` / `absent` conditions, suppression, acknowledgement, channels, leased deliveries with backoff, a 24-hour preview, retention and an HTTP API. All of it is bespoke to one application and one source of data.

What is needed is a generic, reusable stack covering everything that system does and what established monitoring stacks (OpenTelemetry, Prometheus, Alertmanager, Grafana) do:
- metrics an app records in its manifest or receives over OTLP, stored in the same app or another one;
- alerts raised by rules over any data source, or posted directly by any producer;
- routing, grouping, silencing, acknowledgement, escalation and delivery;
- HTTP APIs and UIs for all of it.

## Constraints

None.

## Surface

**Added**

*Export resolution*
- `EXPORT_KIND_DUPLICATE` / `ERR_EXPORT_KIND_DUPLICATE` — two `exports.kinds` entries with one name, reported at the second, naming both.
- `EXPORT_RESOURCE_DUPLICATE` / `ERR_EXPORT_RESOURCE_DUPLICATE` — the same for `exports.resources`.

*Zone enlistment*
- `x-telo-zone-enlists` — schema-root annotation: one self-relative pointer or an ordered list, its first hop a reference property of the kind; a zone keyed on an instance of the kind is also keyed on each resource the pointers reach, transitively. A merge-form child inherits it; a `base:` child declares its own.
- `ERR_ZONE_ANNOTATION_INVALID` — a kind registered with a malformed zone annotation (an enlistment, or a requirement naming neither `zone` nor `attributes`), a dependency's included; static twin `ZONE_ANNOTATION_INVALID`.

*Kernel and built-in vocabulary*
- `metrics:` — Application-only block `{ sinks, views }`; only listed sinks attach, as for `logging:` / `tracing:`; refused on a Library.
- `Telo.MetricSink` — built-in sink contract every metric exporter implements, handed one batch per `interval`; `interval` (export period, a positive duration, default `60s`), `temporalityPreference` (`cumulative` | `delta`, default `cumulative`: with `delta`, counters, observable counters and histograms export deltas and up-down counters stay cumulative).
- `Telo.LogMetricSink` — built-in metric sink writing each export batch as log records.
- `telo://manifest#/$defs/MetricAggregation` — built-in fragment typing a view's `aggregation`: exactly one of `drop: {}`, `sum: {}`, `lastValue: {}`, `explicitBucketHistogram: { boundaries }`, `base2ExponentialBucketHistogram: { maxSize, maxScale }`; an absent `aggregation` keeps the instrument's default.
- `metrics.views[]` keys `instrument`, `scope`, `name`, `description`, `attributes`, `aggregation`, `cardinalityLimit` — reshape or drop an instrument's stream before export.
- `telo.dispatch.duration` — runtime histogram (seconds) of every dispatch; attributes `telo.resource.kind`, `telo.resource.name`, `telo.dispatch.outcome`, `error.type`.
- `telo.dispatch.active` — runtime up-down counter of dispatches in flight.
- `telo.sink.dropped` — runtime counter of records, spans and metric points a sink dropped.
- `process.cpu.time`, `process.memory.usage`, `process.memory.virtual`, `process.thread.count`, `process.open_file_descriptor.count`, `process.uptime` — OTel process semantic-convention instruments the kernel reports.
- `service.name`, `service.version`, `service.instance.id` — resource attributes on every export batch.
- `otel.metric.overflow` — attribute of the one series a stream folds into past its cardinality limit (default 2000).
- `ctx.meter` — controller API to create instruments and record to them, scoped to the module declaring the resource.
- `ctx.controllerMeter` — the same, scoped to the module declaring the kind, for a controller recording its own behaviour.
- `ctx.resolveSynthesizedSchema(pointer)` — controller seam answering the schema the value at a JSON Pointer into the resource's own declaration synthesizes, or nothing; controller protocol message `Schema.Synthesized`.
- `ctx.prepareDeclaration(text, { references })` — controller seam judging a document the controller's users stored as a declaration of its module and evaluating it without creating a resource: answers `{ diagnostics, declaration? }`, the declaration a handle with `manifest`, `expandValue(value, context)` and `release()`; an inline declaration at a reference slot that only reads it (`use: dependency` / `schema`) is admitted and prepared in place; one at a slot that dispatches is `INVALID_REFERENCE`; controller protocol messages `Declaration.Prepare` / `Declaration.Release`, `Value.Expand` addressing the handle.
- Controller protocol generation `telo-11` — adds the meter messages, `Schema.Synthesized` and the two prepared-declaration messages; `sdk/rust` speaks the meter messages.
- `ERR_METRIC_INSTRUMENT_CONFLICT` — two instruments with one name but a different type or unit.
- `ERR_METRIC_VIEW_INVALID` / `METRIC_VIEW_INVALID` — a view naming an aggregation its instrument cannot take, or explicit bucket `boundaries` that are not strictly increasing.
- `kernel/specs/metrics.md` — normative spec of the signal.
- `docs/guides/metrics.md` — guide to recording and exporting metrics.
- `plainSchema(map): map` — CEL catalog function in its own catalog library `plainSchema` v1: the plain JSON form of a schema at every depth (a value type as the schema of its written text, a json brand as its base).
- `plainSchema` — required key of a non-live instance value-type entry (`sdk/value-types/*.json`): the JSON Schema of the text its encoding writes.

*Analyzer*
- `x-telo-resource-rules` key `coDeclared: true` — binds `coDeclared` to every other declaration of the rule's kind in the same module.
- `x-telo-ref` key `inputType:` — the arguments the slot's holder passes itself, merged with the author's `inputs:` map when the call site is judged.
- `x-telo-ref` key `restInputs: data` — the target inputs the holder does not pass and the `inputs:` map does not fill arrive per call as data the holder judges; a required one is not unsatisfiable, and each must be serializable.
- `X_TELO_REF_INVALID_REST_INPUTS` / `ERR_X_TELO_REF_INVALID_REST_INPUTS` — a `restInputs` value other than `data`, at the kind and at registration.
- `x-telo-ref` `outputTo` key `from` — a JSON Pointer into the source's output naming the value handed to `member`; absent, the whole output.
- `x-telo-synthesized-schema` — on a schema node: the schema a value of the node stands for, written as a schema expression (`from`, `schema`, `pick` / `omit` with `names`, `add`, `merge`, `either`, `cases` with `when: { at, equals, absent }`); read by every location reader that lands on the node. On the schema root of a `Telo.Type` kind, every declaration of the kind is a named shape — the shape the root computes from it — registered under `telo:<module>/<name>` and read wherever a `Telo.JsonSchema` is; the kind needs no controller.
- `stringify` — schema-expression operator: its operand with every property as `{ type: string }`, except one whose schema admits only strings and names no `x-telo-type`; requiredness, closedness and an open object's undeclared members (as text) kept.
- `x-telo-property-name-of` — on a string node: the string must name a property of the schema a schema expression yields.
- `x-telo-resource-rules` / `x-telo-referrer-rules` key `kinds:` — named kind lists a condition tests with `satisfies(<declaration>, kinds.<name>)`.
- `SYNTHESIZED_SCHEMA_INVALID` / `ERR_SYNTHESIZED_SCHEMA_INVALID`, `PROPERTY_NAME_OF_INVALID` / `ERR_PROPERTY_NAME_OF_INVALID` — a malformed annotation.
- `PROPERTY_NAME_UNDECLARED` / `ERR_PROPERTY_NAME_UNDECLARED` — a name the schema expression's schema does not declare.
- `PREPARED_TAG_UNSUPPORTED` — a stored document a controller prepares holds a tag other than `!cel`, `!interpolate` and `!literal`.
- `metadata.xTeloJudged` — loader stamp marking a declaration judged on its own; written by an author it is `METADATA_RESERVED_FIELD`.
- Indexed template forwards — a bare forward or a repeat's `in:` in a template body may index a map by an enclosing binding's key or a list by its index (`self.labels[src.key]`, `self.titles[n.index]`), handing nothing where the entry is absent; a repeat's `in:` may continue past references (`self.api.ruler.sources`).
- `CO_REFERRER_UNREACHED` — warning, in an application: a module-scope co-referrer (a `Domain.Handler`) whose target no `callsCoReferrers` dispatch names; when one names another instance of it, the message says the declaring library is imported more than once as isolated and should be `lifecycle: shared`.

*`metrics` (`Metrics`)*
- `lifecycle: shared` on the `metrics` library — one instance per application, so `PointsPurged` is one event whichever module announces or handles it.
- `Metrics.Instrument` — abstract: `name` (durable identity), `unit` (UCUM), `description`, `attributes` (closed JSON Schema of the attribute set).
- `Metrics.SynchronousInstrument` — abstract under `Instrument` for instruments recorded with `Metrics.Record`.
- `Metrics.Counter`, `Metrics.UpDownCounter`, `Metrics.Histogram`, `Metrics.Gauge` — synchronous instruments. `Histogram` takes `boundaries` as an advisory.
- `Metrics.ObservableCounter`, `Metrics.ObservableUpDownCounter`, `Metrics.ObservableGauge` — asynchronous instruments; `observe` names any `Telo.Executable` answering `{ measurements: [{ attributes, value }] }`, so a `Telo.Sequence` over SQL can observe a queue depth.
- `Metrics.Record` — invocable; `instrument` slot; inputs `{ value, attributes }`, typed from the instrument.
- `Metrics.RuntimeInstrument` — abstract over `Metrics.RuntimeCounter`, `Metrics.RuntimeUpDownCounter`, `Metrics.RuntimeHistogram`, the mirrors of the kernel's instruments; nothing records to them.
- `Metrics.dispatchDuration` (`RuntimeHistogram`), `Metrics.dispatchActive` (`RuntimeUpDownCounter`), `Metrics.sinkDropped` (`RuntimeCounter`) — exported instances mirroring the kernel's instruments, so expressions can reference them.
- `Metrics.Expression` — named shape: a query as a closed tree.
- `Metrics.Source` — abstract read side; `maxSeries`, `maxSamples`.
- `Metrics.Store` — abstract extending `Source` with writes; `retention`, `downsampling`, `maxSeriesPerMetric`.
- `Metrics.StoreSink` — a `Telo.MetricSink` writing into a `Metrics.Store` in the same app.
- `Metrics.Query` — invocable; `source` slot plus `expr`; input `{ time }`; output the closed `{ samples }`, a stream of `{ labels, value }` with `labels` typed from the expression.
- `Metrics.Evaluate` — invocable; `source` slot; input `{ time, expr }`, `expr` the `Metrics.Expression` shape naming metrics by wire name; output the closed `{ samples }`, a stream of `{ labels, value }` with `labels` an open map of strings.
- `Metrics.EvaluateRange` — invocable; input `{ start, end, step, expr }`; output `{ series: [{ labels, points }] }`.
- `Metrics.Series` (`{ series }`), `Metrics.LabelNames` (`{ names }`), `Metrics.LabelValues` (`{ values }`), `Metrics.Metadata`, `Metrics.Exemplars` (`{ series }`) — read invocables, as the Prometheus API answers them, each in an object so it can gain fields.
- `Metrics.Write` — invocable; `store` and `instrument` (a `Metrics.Gauge`) slots; input `{ time, samples }`: each sample is `{ labels, value }`; `labels` is the gauge's attributes plus optional `job` / `instance`; `samples` is a list or a stream.
- `job`, `instance` — labels of every stored series (`""` when the sender named none), typed required strings in a raw selector's labels, ordinary members of an `Evaluate` result when present.
- `target_info` — the series holding a target's other resource attributes, one gauge point of value `1` per ingest.
- `exported_<label>` — how a point attribute named like a label the query view fills (`__name__`, `job`, `instance`, `otel_scope_name`, `otel_scope_version`, `le` on a histogram) appears in the view.
- `METRICS_ATTRIBUTE_RESERVED` / `ERR_METRICS_ATTRIBUTE_RESERVED` — an instrument declaring an attribute named like one of those labels, or `le`.
- `Metrics.PointsPurged` — domain event.
- `METRICS_FUNCTION_INSTRUMENT_MISMATCH` — warning: a function that does not suit the instrument, such as `rate` over a gauge.
- `METRICS_INSTRUMENT_RESERVED` — an instrument name under the reserved `telo.` prefix.
- `METRICS_INSTRUMENT_NAME_DUPLICATE` — two instruments declared with one `name`.
- `METRICS_COMPONENT_INVALID` — `component` on a selector of an instrument that has none.
- `ERR_METRICS_QUERY_TOO_LARGE` — a query exceeding the source's `maxSeries` / `maxSamples`.
- `ERR_METRICS_EXPRESSION_INVALID` — PromQL text that does not parse, or a tree that fails at evaluation.
- `modules/metrics/conformance/` — vectors pinning parsing, printing and evaluation.

*Metrics storage*
- `MetricsSql.Store` — abstract SQL store over `connection`, `schema` and table slots.
- `MetricsSql.Maintenance` — Service running rollups and retention sweeps for one store.
- `MetricsPostgres.SeriesTable`, `MetricsPostgres.PointTable`, `MetricsPostgres.Store` — the PostgreSQL engine's kinds.
- `MetricsSqlite.SeriesTable`, `MetricsSqlite.PointTable`, `MetricsSqlite.Store` — the SQLite engine's kinds.
- `job`, `instance` — internal columns of `MetricsPostgres.SeriesTable` and `MetricsSqlite.SeriesTable` (`text`, not null, `''` when absent), in the series digest and the name-then-job index.

*Transports*
- `OTLP.MetricSink` — a `Telo.MetricSink` that batches, retries and sends OTLP metrics; `endpoint`, `headers`, `resourceAttributes`, `timeout`, `protocol` (`http/protobuf` | `http/json`), `compression`, `buffer`, `maxExportBatchSize`.
- `OTLPReceiver.HttpEndpoint` — HTTP mount serving `POST /v1/metrics` (protobuf and JSON) into a `Metrics.Store`; `store`, `maxBodyBytes`.
- `Prometheus.QueryApi` — HTTP mount serving the Prometheus HTTP API over a `Metrics.Source`: `/api/v1/query`, `/api/v1/query_range`, `/api/v1/series`, `/api/v1/labels`, `/api/v1/label/{name}/values`, `/api/v1/metadata`, `/api/v1/query_exemplars`, `/api/v1/status/buildinfo`.
- `Prometheus.Source` — a `Metrics.Source` reading any server that speaks that API; `client`, `url`.

*`alerting` (`Alerting`)*
- `lifecycle: shared` on the `alerting` library — one instance per application, so each of its events is one event whichever backend announces it.
- `Alerting.Manager` — abstract alert manager.
- `Alerting.StoredManager` — manager kept in an `Alerting.Store`; `store`, `route`, `inhibitRules`, `resolveTimeout`, `externalUrl`.
- `Alerting.Route` — named recursive shape; `matchers`, `continue`, `groupBy`, `groupWait`, `groupInterval`, `repeatInterval`, `muteTimeIntervals`, `activeTimeIntervals`, `receiver`, `escalation`, `routes`.
- `Alerting.Matcher` — named shape `{ label, op, value }`; `op` is `=`, `!=`, `=~` or `!~`, with patterns in RE2.
- `Alerting.InhibitRule` — named shape; `sourceMatchers`, `targetMatchers`, `equal`.
- `Alerting.PostableAlert` — named shape; `labels`, `annotations`, `startsAt`, `endsAt`, `generatorURL`.
- `Alerting.PostAlerts`, `Alerting.ListAlerts`, `Alerting.ListAlertGroups`, `Alerting.Silence`, `Alerting.ExpireSilence`, `Alerting.ListSilences`, `Alerting.Acknowledge`, `Alerting.Unacknowledge` — the manager's operations; `manager` takes any `Alerting.Manager`.
- `Alerting.ListNotifications` — the notification log; `manager` takes an `Alerting.StoredManager`.
- `Alerting.Dispatcher` — Service that flushes groups and delivers notifications; `manager` (an `Alerting.StoredManager`), `concurrency`.
- `Alerting.Receiver` — invocable delivering one notification through one named integration; `integrations: { <name>: { invoke, inputs, sendResolved, sendAcknowledged } }`, inputs CEL over `notification`; input `{ notification, integration }`.
- `Alerting.Notification` — named shape of what a receiver is handed.
- `Alerting.EscalationPolicy` — escalation a route names under `escalation`; `steps: [{ after, receivers }]`, `repeat`.
- `Alerting.TimeInterval` — named recurring window; `times`, `weekdays`, `daysOfMonth`, `months`, `years`, `location`.
- `Alerting.Store` — abstract store.
- `Alerting.AlertFired`, `Alerting.AlertResolved`, `Alerting.AlertAcknowledged`, `Alerting.SilenceCreated`, `Alerting.SilenceExpired`, `Alerting.NotificationSent`, `Alerting.NotificationFailed`, `Alerting.AlertsPurged` — domain events.
- `ALERT_NOT_FOUND`, `SILENCE_NOT_FOUND`, `SILENCE_INVALID`, `ACKNOWLEDGEMENT_UNSUPPORTED`, `INTEGRATION_NOT_FOUND` — operation error codes.
- `alt_`, `agr_`, `sil_`, `ntf_` — public id prefixes of alerts, alert groups, silences and notifications.

*Alerting storage and transport*
- `AlertingSql.Store` — abstract SQL store.
- `AlertingPostgres.AlertTable`, `AlertingPostgres.AlertGroupTable`, `AlertingPostgres.SilenceTable`, `AlertingPostgres.NotificationTable`, `AlertingPostgres.Store` — the PostgreSQL engine's kinds. `Store.deliveries` names a `QueuePostgres.Table`.
- `AlertingSqlite.*` — the same kinds for SQLite, with `deliveries` naming a `QueueSqlite.Table`.
- `AlertingHttp.Api` — HTTP mount serving the Alertmanager v2 API (`/api/v2/alerts`, `/api/v2/alerts/groups`, `/api/v2/silences`, `/api/v2/silence/{id}`, `/api/v2/receivers`, `/api/v2/status`), plus `/api/v2/acknowledgements`.
- `AlertingHttp.Manager` — an `Alerting.Manager` reached over that API, whether Telo's or a real Alertmanager.

*`alert-rules` (`AlertRules`)*
- `lifecycle: shared` on the `alert-rules` library — one instance per application, for the same reason.
- `AlertRules.RuleGroup` — `store`, `name`, `interval`, `queryOffset`, `limit`, `rules`.
- `AlertRules.Rule` — abstract invocable; called with `{ time }` a rule evaluates once, keeping no state. `name` is the durable identity within its group. `source` is a `Telo.Executable` `use: call` slot (`inputs: /inputs`) taking `{ time }` and answering an open object requiring `samples`, a list or a stream of `AlertRules.Sample`; `inputs` are the source's other arguments.
- `AlertRules.AlertingRule` — `condition`, `for`, `keepFiringFor`, `labels`, `annotations`, `onNoData` (`noData` | `alerting` | `ok` | `keepLast`), `onError` (`error` | `alerting` | `ok` | `keepLast`).
- `AlertRules.RecordingRule` — `record` names an invocable taking `{ time, samples }`; its `source` adds `outputTo: { slot: /record, member: samples, from: /samples }`.
- `AlertRules.Ruler` — Provider; `store` (`callsCoReferrers` to `RuleGroup`), `alertmanagers` (each taking `{ alerts }`), `sources` (each answering `{ samples }`, each taking `time` from the evaluator and the rest from each saved rule's `inputs`), `recordTargets` (each taking `{ time, samples }`), `resendDelay`; what operations, previews and evaluators work through; no I/O until called.
- `AlertRules.Evaluator` — Service; `ruler` (required); evaluates the ruler's groups and holds the application open while it runs.
- `AlertRules.Sample`, `AlertRules.PostableAlert` — exported shapes: what a source answers, and what the evaluator posts.
- `AlertRules.GroupDefinition`, `AlertRules.RuleDefinition`, `AlertRules.Actor` — exported shapes: a group as `SaveGroup` takes it, one rule of it (`type: alerting | recording`, `source` / `record` a key), and who made a change.
- `AlertRules.SaveGroup`, `AlertRules.RemoveGroup`, `AlertRules.Enable`, `AlertRules.Disable`, `AlertRules.Preview`, `AlertRules.ListGroups`, `AlertRules.GetRuleVersion`, `AlertRules.GetGroup` — operations.
- `AlertRules.SourceInputType` — a derived data shape: one source's input contract without `time`, the `inputs` a saved rule writes for it.
- `AlertRules.Store` — abstract store.
- `AlertRules.RuleAdded`, `AlertRules.RuleChanged`, `AlertRules.RuleEnabled`, `AlertRules.RuleDisabled`, `AlertRules.RuleRemoved` — domain events.
- `ALERT_RULES_RULE_NAME_DUPLICATE` — two rules with one `name` in a group.
- `ALERT_RULES_GROUP_NAME_DUPLICATE` — two declared groups with one `name` on one store.
- `RULE_INVALID`, `GROUP_NOT_FOUND`, `GROUP_READ_ONLY`, `VERSION_CONFLICT`, `RULE_NOT_FOUND`, `VERSION_NOT_FOUND`, `PREVIEW_INVALID` — operation error codes.
- `actor: { kind: user | system, id }` — a required input of `SaveGroup`, `RemoveGroup`, `Enable` and `Disable`, carried by every rule event.
- `rgp_`, `rul_` — public id prefixes of rule groups and rules.
- `AlertRulesSql.Store` — abstract SQL store.
- `textInList(expression, values)` — a member of the engine `Schema` instance (`SqlTextListSchema`, guarded by `rendersTextListMembership`, in `@telorun/sql`), rendered by `SQLite.Schema` and `Postgres.Schema`: membership in a list of texts bound as one value; the SQL rule store refuses a schema without it.
- `AlertRulesPostgres.GroupTable`, `AlertRulesPostgres.StateTable`, `AlertRulesPostgres.Store` — the PostgreSQL engine's kinds.
- `AlertRulesSqlite.GroupTable`, `AlertRulesSqlite.StateTable`, `AlertRulesSqlite.Store` — the SQLite engine's kinds.
- `AlertRulesHttp.Api` — HTTP mount serving the Prometheus `/api/v1/rules` and `/api/v1/alerts`, plus group management under `/api/v1/rule-groups`, `GET /api/v1/rule-groups/{group}` reading a group whole by version.

*UI and blueprint*
- `Ui.TimeSeriesChart` — interactive time-series chart: lines and areas over a range, zoom, series toggles, hover readout.
- `MetricsUi.Explorer` — metrics explorer composite.
- `Ui.ParsedTextField` — `Ui.Field` showing a structured value as text: `valueModel` (the named shape the property must reference), `parse` (`POST { text }` → `{ value }`, or a 400 issue at `/body/text`) and `format` (`POST { value }` → `{ text }`), each a `Ui.RequestTarget`; wire field `type: parsedText`.
- `UI_FIELD_VALUE_MODEL_MISMATCH` — a `Ui.ParsedTextField` on a property that does not reference its `valueModel`.
- `fields: ["*"]` on `Ui.Form` / `Ui.Prompt` — the entry for every model property no other entry enters, in declaration order, each as its bare name; `UI_FIELD_UNSUPPORTED` judges each property it covers (at the `*` entry), a required property it covers counts as entered, `*` twice is `UI_FIELD_DUPLICATE`; a property literally named `*` is entered as `{ kind: Ui.InputField, property: "*" }`. A form's or prompt's `model` that is an inline declaration (or a `!ref`) of a derived `Telo.Type` kind is read as the shape it stands for, as is a `crud` shape slot.
- `Ui.ObjectField` — `Ui.Field` entering one object property as a nested record over its own required `model` (a `Telo.Type`, a derived one read as the shape it stands for), with `fields` and `groups` as on a form; inside them `values` is the nested record, and every field-fit rule fires against `model`; the form or prompt validates, holds unsaved, resets and lands a 400 issue at `/body/<property>/<rest>` on the nested field as one record.
- `UI_FIELD_MODEL_MISMATCH` / `ERR_UI_FIELD_MODEL_MISMATCH` — a `Ui.ObjectField` on a property that is not an object, or whose `model` does not fit it (a narrower model fits; only a definite mismatch is reported).
- `type: object` on the `Ui.SpecNode` field wire shape — `{ property, label, description, labels, model, fields, groups, group?, visible? }`, the nested fields concrete.
- `conformance/issue-landing.json` — where a 400 issue lands on a form's fields, a nested field included.
- `MetricsUi.Api` — HTTP mount over a `Metrics.Source` serving the explorer's reads (`GET /range`, `/labels`, `/label-values`, `/metadata`, `/exemplars`), `PUT /expression` (an expression's canonical text or a 400 issue on the field), and the two routes an expression field reads and writes through: `POST /expression/parse` (`{ text }` → `{ value }`, a `Metrics.Expression` with its durations as text) and `POST /expression/format` (`{ value }` → `{ text }`, the body read through `Metrics.Expression`).
- `MetricsUi.ExpressionField` — `Ui.Field` (a `Ui.ParsedTextField` over `Metrics.Expression`) showing a property that references `Metrics.Expression` as PromQL text, through the `MetricsUi.Api` mounted at `basePath`; any other property is `METRICS_UI_EXPRESSION_PROPERTY_INVALID`.
- `MetricsUi.ParseExpression` — `{ text }` to `{ expr }`: PromQL text to the expression tree a metrics query takes; `ERR_METRICS_UI_PROMQL_SYNTAX` with the position on a syntax error.
- `MetricsUi.PrintExpression` — `{ expr }` to `{ text }`: the tree printed as canonical PromQL text.
- `AlertingUi.Api` — HTTP mount over an `Alerting.StoredManager` serving the console's routes: `GET /groups`, `/alerts` (label and state filters), `/timeline`, `/silences`, `/receivers`, `/notifications`, `PUT` / `DELETE /acknowledgement`, `POST /silences`, `POST /silences/preview` and `DELETE /silences`; changes are made as the request's principal, else `{ kind: system, id: ui }`.
- `AlertingUi.Admin` — `Ui.Composite` alert console over a mounted `AlertingUi.Api` at `basePath`: alerts, groups, an alert's timeline, silences with a preview, acknowledgement, receivers and the notification log.
- `AlertRulesUi.Api` — HTTP mount over an `AlertRules.Ruler` serving the rule manager's routes: `GET /groups`, `/rules`, `/versions`, `POST /rules/enable`, `/rules/disable` and `/preview`, `GET`/`PUT`/`DELETE /groups/{group}` and `/groups/{group}/rules/{rule}` with the group's version as a strong `ETag` and `If-Match` (`412` stale, `409` lost race), `POST /groups/{group}/rules` adding a rule (`RULE_EXISTS`, 409, for a taken name), and `GET /sources` and `/record-targets` listing the ruler's keys as collection rows; changes are made as the request's principal, else `{ kind: system, id: ui }`.
- `AlertRulesUi.Admin` — `Ui.Composite` rule manager over the `AlertRulesUi.Api` named by `api`, mounted at `basePath`: rule groups, the rule editor, preview and versions; `sources: { <key>: { fields } }`, keyed by the ruler's source keys (`ALERT_RULES_UI_SOURCE_UNKNOWN` otherwise).
- `Telo.Target` — built-in kind, capability `Telo.Service`: `targets:` in the Application `targets:` grammar (`!ref`, `{ ref, when? }`, an inline invoke step), each entry started in order through the run path of the context owning it; its run returns once the last entry has returned, and a failing entry stops the rest.
- `TARGET_DUPLICATE` — warning: a boot entry reaches an instance an earlier entry in the application's boot order already started; at the second entry, naming the first; not raised when both reaches pass through a `Telo.Target` of a `lifecycle: shared` library.
- `Monitoring.stack` — the blueprint's `Telo.Target`: schema, metrics maintenance, dispatcher, evaluator and server, in that order.
- `Monitoring.metricsStore`, `Monitoring.ruleStore`, `Monitoring.manager`, `Monitoring.server` — the blueprint's exported instances an application references.

*Re-exports.* Each backend lists these under its own `exports`, under the import-what-you-configure rule. The shared halves re-export nothing.
- `metrics-postgres`, `metrics-sqlite`:
  - `exports.kinds`, from `metrics`: `Counter`, `UpDownCounter`, `Histogram`, `Gauge`, `ObservableCounter`, `ObservableUpDownCounter`, `ObservableGauge`, `Record`, `StoreSink`, `Query`, `Evaluate`, `EvaluateRange`, `Series`, `LabelNames`, `LabelValues`, `Metadata`, `Exemplars`, `Write`; from `metrics-sql`: `Maintenance`.
  - `exports.resources`, from `metrics`: `Expression`, `dispatchDuration`, `dispatchActive`, `sinkDropped`, `PointsPurged`.
- `prometheus`:
  - `exports.kinds`, from `metrics`: the seven instrument kinds, `Record`, `Query`, `Evaluate`, `EvaluateRange`, `Series`, `LabelNames`, `LabelValues`, `Metadata`, `Exemplars`.
  - `exports.resources`, from `metrics`: `Expression`, `dispatchDuration`, `dispatchActive`, `sinkDropped`.
- `alerting-postgres`, `alerting-sqlite`:
  - `exports.kinds`, from `alerting`: `StoredManager`, `Dispatcher`, `PostAlerts`, `ListAlerts`, `ListAlertGroups`, `Silence`, `ExpireSilence`, `ListSilences`, `Acknowledge`, `Unacknowledge`, `ListNotifications`, `Receiver`, `EscalationPolicy`, `TimeInterval`.
  - `exports.resources`, from `alerting`: `Route`, `Matcher`, `InhibitRule`, `PostableAlert`, `Notification` and the eight domain events.
- `alerting-http`:
  - `exports.kinds`, from `alerting`: `PostAlerts`, `ListAlerts`, `ListAlertGroups`, `Silence`, `ExpireSilence`, `ListSilences`, `Acknowledge`, `Unacknowledge`.
  - `exports.resources`, from `alerting`: `PostableAlert`, `Matcher`.
- `alert-rules-postgres`, `alert-rules-sqlite`:
  - `exports.kinds`, from `alert-rules`: `RuleGroup`, `AlertingRule`, `RecordingRule`, `Ruler`, `Evaluator`, `SaveGroup`, `RemoveGroup`, `Enable`, `Disable`, `Preview`, `ListGroups`, `GetRuleVersion`, `GetGroup`.
  - `exports.resources`, from `alert-rules`: `Sample`, `PostableAlert`, `Actor`, `RuleDefinition`, `GroupDefinition` and the five domain events.
- `Ui.KeyValueField` — a form field entering a map property as key–value rows (`property`, `group`, `visible`, `control` for each value); on a form, a prompt and an object field.
- `UI_KEY_VALUE_PROPERTY_INVALID` / `ERR_UI_KEY_VALUE_PROPERTY_INVALID` — a key–value field's property is not an object with no `properties` and an `additionalProperties` schema; a map of objects is `UI_FIELD_CONTROL_UNSUPPORTED`.
- `type: keyValue` — the wire field spec `{ property, label, description, control, group?, visible? }`.
- `entryKey`, `entryValue`, `addEntry`, `removeEntry`, `duplicateKey`, `emptyKey` — keyed texts of `Ui.Translations`, in all fourteen served languages.
- `held-value`, `entries`, `entry`, `entry-add`, `entry-remove` — `ui-react` parts: a stored value of another branch of a union drawn read-only, and the key–value rows.
- `modules/ui/conformance/held-values.json` — conformance rows for held values.

**Changed**
- `AlertRules.Evaluator` — its fields move to `AlertRules.Ruler`; it holds only `ruler`.
- `evaluator:` → `ruler:` (naming an `AlertRules.Ruler`) on `AlertRules.SaveGroup`, `RemoveGroup`, `Enable`, `Disable`, `ListGroups`, `GetRuleVersion`, `GetGroup`, `Preview`, `AlertRulesHttp.Api` and `AlertRulesUi.Api`.
- `AlertRules.RuleDefinition` `source` and `record` — plain keys of the ruler's `sources` and `recordTargets` (`{ type: string, minLength: 1 }`); an inline declaration is refused by the schema.
- A value typed as a union, `enum` or `const` of strings and numbers fills a text placeholder (`x-telo-text-values-from`, `x-telo-text-values`, a throws `displayMessage`); a plural selector still takes numbers only.
- `!ref <Alias>.<Shape>` and `telo://<Alias>/<Shape>` for a re-exported shape — resolve to the owner's shape, through any number of hops.
- `kernel/specs/tracing.md`, `kernel/specs/logging.md` — the "no metrics signal" statements are replaced by a pointer to `metrics.md`.
- `SCHEMA_NOT_SERIALIZABLE` / `ERR_SCHEMA_NOT_SERIALIZABLE` — also a member of a target's input contract left to per-call data by a `restInputs: data` slot that holds a live value, at the slot and at the holder's creation.
- `SINK_UNATTACHED` — also reported for a metric sink declared but not listed in `metrics.sinks`.
- `ERR_UNSUPPORTED_MANIFEST_FEATURE` — the Rust kernel also refuses `metrics:`.
- `x-telo-provides-zone` / `x-telo-requires-zone` `key` pointers and template forwards — a reference is resolved where it was written, across modules.
- `x-telo-requires-zone` — `zone` is optional when `attributes` is non-empty: such a requirement is met by any zone keyed on its target whose providing slot declares every listed attribute; the runtime message reads `no zone declaring <attributes> open on <Kind> '<name>'`.
- `ZONE_ANNOTATION_INVALID` — also a requirement naming neither `zone` nor `attributes`, and a malformed `x-telo-zone-enlists`.
- `ZoneEntry.key` → `keys` — the ordered handles a zone is keyed on (the declared key, then the enlisted resources breadth-first; empty is uncorrelated), in controller protocol generation `telo-11`; `zonesFor` and requirement matching read every key.
- `QueueSql.Enqueue` / `QueueSql.EnqueueMany` — require `{ key: /queue/connection, attributes: [atomic] }` in place of a `Sql.Transaction` zone.
- `IdempotencySql.Once` — requires `{ key: /ledger/connection, attributes: [atomic] }` in place of a `Sql.Transaction` zone.
- `Ui.Form` `onSubmit.inputs` / `autosave.inputs` — read `values` and every placement root except `values` (`row`, `data`, `query`, `params`, `result`, `input`, `form`); `form` joins the placement roots (`Ui.Form` `record.key` / `initialValues`, `Ui.Destination`, `Ui.Toast`), typed from the referrer and withheld elsewhere, and in a query node's `content` is the record the drawn `data` was read for.
- `modules/ui/conformance/form-placement.json` — conformance rows for `form` in a content tree matching the drawn `data`.
- `ERR_SQL_ZONE_FOREIGN` — also raised for a statement under an `atomic` zone keyed on the connection that the connection never bound.
- `AlertRules.Enable` / `AlertRules.Disable` — take `{ group, rules, actor }` and answer `{ changed }`, in one transaction.
- `Http.Api` `request.schema` — may reference a named shape (`$ref: "telo://<Alias>/<Shape>"`), read in the scope of the module that wrote the route: the request is validated and decoded by it, and the OpenAPI document lists its plain twin as a component.
- `@telorun/metrics` `parsePromql` / `printPromql` — take and answer a `Metrics.Expression` value whose durations are duration values; a metrics query refuses any other duration as `ERR_METRICS_EXPRESSION_INVALID` naming the node.
- `Ui.controlFits` and its TS twin — a union (`anyOf`, no `type`) with exactly one branch a control fits is judged as that branch, so a bare name, `*` and `Ui.InputField` enter it; two scalar branches still do not fit.
- `Ui.controlFits` and its TS twin — a property is read as its plain JSON form before any rule, so a duration, an instant, a URL or a port fits wherever the JSON it is written in fits and a stream fits nothing (`UI_FIELD_UNSUPPORTED` names it); `Ui.Form`, `Ui.Prompt`, `Ui.ObjectField` and every other served model are delivered in the plain form, with no `x-telo-type`.
- `Ui.Match` — gains `additionalProperties` and `propertyNames` (schemas; a boolean `additionalProperties` is not in the profile), pinned by `conformance/match.json`.
- `ui-react` form fields — a stored value of another branch of a union is drawn read-only, sent unchanged and still validated, unless the person removes it or replaces it with a value of the entered branch.

**Removed**

None.

## Solution

The work lands in dependency order, in one feature:
0. export resolution, then reference crossing;
1. the kernel signal;
2. `metrics` and its storage;
3. the OTLP and Prometheus transports;
4. `alerting`;
5. `alert-rules`;
6. the UIs and the blueprint.

No core module imports a transport or `ui`.

**Imports.** Every module here follows the import-what-you-configure rule.
- A backend (a store engine, `Prometheus.Source`, `AlertingHttp.Manager`) re-exports what Surface lists under *Re-exports*, and imports each contract it re-exports directly. So an application imports the backend it configures (aliased by the contract's name: `Metrics: …/metrics-postgres`) plus the engines it configures (`postgres`, `queue-postgres`), never the contract or a shared half.
- An app that only exports metrics, with no store, imports `metrics` itself.
- A new contract operation joins every backend's `exports` in the same change.

**Before:** `postgres`, `queue-postgres`, `metrics`, `metrics-sql`, `metrics-postgres`, `alerting`, `alerting-postgres`, `alert-rules` and `alert-rules-postgres`. **After:** `postgres`, `queue-postgres`, `metrics-postgres`, `alerting-postgres` and `alert-rules-postgres`.

### 0. Export resolution

The backends below re-export their contract's kinds, shapes and instances. Two defects stand in the way today, and this feature fixes both first.
- **Re-exported shapes.** `!ref Re.Item` or `telo://Re/Item`, where `Re` re-exports `Own.Item`, passes `telo check` and fails at run with `Type "telo:Re/Item" not found in schema registry`. After: a re-exported shape resolves to its owner's identity (`telo:<Owner>/<Shape>`) through any number of hops, with a JSON Pointer suffix, in the analyzer and the kernel alike, both following `exports.resources` re-export entries to the declaring module.
- **One name, two kinds.** `exports.kinds: [SQLite.Table, QueueSqlite.Table]` passes `telo check`, and a consumer's `C.Table` fails at boot. After: two entries of one list with one name are an error at the second, naming both, even when both lead to one owner (`EXPORT_KIND_DUPLICATE`, `EXPORT_RESOURCE_DUPLICATE`). A kind and a shape may share a name. Both kernels raise it where they build the export table, so a dependency is refused too (`ERR_`-prefixed); `analyzer/rust` reports it beside `INVALID_EXPORT`, with a check-conformance vector.

Root `CLAUDE.md`, `modules/CLAUDE.md`, the hub's `design-library` guide and the authoring-agent primer state the backend re-export rule: a backend re-exports every concrete operation of its contract that has a slot for a kind it declares, every shape those operations' inputs or outputs name, and every exported instance; never an abstract, an in-memory variant or another backend's kinds; shared halves re-export nothing.

**Verify:** agreement rows for a re-exported shape used by `!ref` and by `telo://` at one and two hops, at a contract slot and at a non-contract shape slot; for a duplicate as entry and as dependency, in both lists; the Rust analyzer's conformance vector matches Node's diagnostic.

### Reference crossing

The storage backends hand an application's connection to a library's template entries (the maintenance sweep runs inside a transaction on the application's database). Two defects stand in the way.
- **Zone keys.** A `key` pointer crossing `!ref Lib.…` is treated as naming nothing, so the requirement is uncorrelated: the kernel and `telo check` both accept a transaction opened on the wrong connection.
- **Forwards.** A template body forwarding `self.store.connection` from an application-declared store hands its entry the application's `!ref db`, which the entry then resolves in the library's own scope and fails to find (`Resource 'db' not found in module context`).

After: a reference is resolved in the scope of the declaration that wrote it, never in the scope of whoever reads it.
- **One crossing.** A hop past a live instance continues in the declaration that instance was created for, which writes the next hop; a hop past a reference continues in the declaration it names, resolved in its writer's scope.
- **The writer's scope** is the lookup reference injection uses there: scope members innermost out, then the module's own declarations (`Self.<name>` included); a library's `resources:` input is the importer's instance; `<Alias>.<name>` goes through that module's import, following re-export entries.
- **A need is never crossed.**
- **Key pointers.** A key ends at the instance its final value resolves to in its writer's scope; nothing resolving leaves the requirement uncorrelated in both halves. Correlation across modules is strict: a mismatch is `ERR_ZONE_REQUIRED` at run and `ZONE_REQUIREMENT_UNSATISFIED` at check. Two `isolated` imports of one library are two targets; a `shared` library is one.
- **Forwards.** A reference read off a crossed declaration is handed on bound to its writer's scope; reference injection at the receiving slot, `ctx.resolveRef` and `ctx.resolveDeclaredManifest` resolve it there. A `use: schema` slot is still never injected.

**Zone enlistment.** A store-generic module keys the zone its change opens on its store (`key: /manager/store`), and the SQL store kind enlists its connection (`x-telo-zone-enlists: /connection`), so the zone is keyed on both. A domain-event handler's statement or outbox enqueue on that connection joins the change's transaction and rolls back when any handler throws; the generic module names no connection. The outbox and idempotency requirements ask for an `atomic` zone keyed on their connection rather than a `Sql.Transaction`, so a store's change satisfies them. A connection refuses a statement under an `atomic` zone keyed on it that it never bound (`ERR_SQL_ZONE_FOREIGN`) rather than run it outside the change.

**Verify:** a kernel unit test walks a key through a live instance, a never-injected reference and an `<Alias>.<name>` hop; agreement rows refuse a transaction on another module's connection in both halves, accept a matching one, refuse the holder of the second of two imports of one library inside the first's transaction, and run a cross-module forward whose entry receives the application's instance.

### 1. Metrics as the third kernel signal

The kernel follows the OpenTelemetry API/SDK split, as it already does for logs and traces.

**What the kernel owns**
- **Recording.** Controllers create instruments and record through `ctx.meter`. The kernel aggregates in process, per stream, under the aggregation a view chooses or the instrument's default:
  - counters sum;
  - gauges keep the last value;
  - histograms use explicit buckets.
- **Export.** The kernel hands each listed `Telo.MetricSink` one batch every `interval` of that sink's own.
  - Each instrument's points come in the temporality the sink's `temporalityPreference` assigns to its instrument kind, as OpenTelemetry defines it: `cumulative` exports everything cumulatively, and `delta` exports counters, observable counters and histograms as deltas and up-down counters cumulatively. Gauges have no temporality.
  - Both settings belong to the sink because the destination dictates them (a store's resolution, a backend's temporality), and one app may export to several destinations at different rates.
- **Turning it on.** Metrics are on when the root Application lists at least one sink under `metrics.sinks`. With none listed, recording costs nothing.
- **Views.** `metrics.views` reshape what is exported: rename, keep only some attribute keys, set a stream's cardinality limit, or change the aggregation.
  - `aggregation` holds exactly one key of the built-in `MetricAggregation` fragment, the set OpenTelemetry defines: `drop` (the instrument is not exported), `sum`, `lastValue`, `explicitBucketHistogram` (`boundaries`) or `base2ExponentialBucketHistogram` (`maxSize`, `maxScale`). A view without it keeps the instrument's default.
  - The kernel implements every aggregation, so the set is closed and no module adds one.
  - Histogram points always carry their minimum and maximum.
- **Cardinality.** Past the limit (default 2000 series per stream), new attribute sets fold into one series carrying `otel.metric.overflow=true`. A runaway label therefore never grows memory without bound.
- **Exemplars.** With tracing on, each histogram and counter point carries exemplars with the current trace and span id, so a slow bucket links to a trace.

**What the kernel records about itself**
- `telo.dispatch.duration` and `telo.dispatch.active` for every dispatch.
- `telo.sink.dropped` for every sink that drops records.
- The OTel process instruments.

Every batch carries `service.name` (the Application's name), `service.version` and `service.instance.id`. The `telo.` prefix is reserved for the runtime.

**Two kernel refusals**
- Instruments that share a name but differ in type or unit are refused at load (`ERR_METRIC_INSTRUMENT_CONFLICT`).
- A view naming an aggregation its instrument cannot take, or explicit bucket boundaries that are not strictly increasing, is refused before the app runs and at load (`METRIC_VIEW_INVALID` / `ERR_METRIC_VIEW_INVALID`).

**Built-in sinks.** `Telo.LogMetricSink` writes each batch as log records, the metrics twin of `Telo.LogTraceSink`. `OTLP.MetricSink` sends batches over OTLP/HTTP. It batches, honours `Retry-After`, retries with backoff and drops the oldest batch when its buffer is full, counting what it dropped in `telo.sink.dropped`.

**Protocol and Rust kernel**
- The meter calls cross the controller boundary as new messages in protocol generation `telo-11`; `sdk/rust` speaks them.
- The Rust kernel refuses `metrics:` with `ERR_UNSUPPORTED_MANIFEST_FEATURE` until it hosts the signal.

**Before:** a `metrics:` key is an unknown Application key. An error rate is reachable only through logs.
**After:** `metrics: { sinks: [{ kind: OTLP.MetricSink, endpoint: … }] }` exports dispatch latency and error counts per resource with no other line written.

### 2. `metrics`: instruments, queries, sources and stores

**Instruments are declarations.**
- `Metrics.Counter`, `UpDownCounter`, `Histogram` and `Gauge` are synchronous. Each declares a `name` (its durable identity, independent of the resource name), a `unit` in UCUM, a `description` and `attributes`. `attributes` is a closed JSON Schema, so the allowed attribute keys and values are known statically.
- `Metrics.Record` records one value. Its inputs `{ value, attributes }` are typed from the instrument, so `telo check` refuses:
  - an undeclared attribute;
  - a value outside an attribute's declared enum;
  - a negative literal on a counter.
- The observable kinds name an `observe` invocable that the kernel calls once per collection. It returns `[{ attributes, value }]`, for a queue depth or a pool size.
- An instrument's scope is the module declaring the instrument resource, by name and version. Its `name` is unique within that module (`METRICS_INSTRUMENT_NAME_DUPLICATE`, checked through `coDeclared`); two modules may declare the same name.
- `Metrics.dispatchDuration` and the other exported instances mirror the kernel's own instruments, so a rule can reference them.

**Queries keep PromQL's semantics and function set but are stored as a tree.** `Metrics.Expression` is a closed tree whose node shapes follow the Prometheus parser's syntax tree:
- **Selector:** `metric` is a `!ref` to an instrument, or its wire `name` (either form in a manifest; a name queries a metric another app sends, and types its labels open). It also takes `matchers`, optional `component` (`bucket` | `count` | `sum` for a classic histogram or summary), `offset` and `at`.
- **Range selector:** `{ range, selector }`.
- **Call:** `{ call, args }`.
- **Aggregation:** `{ aggregate, by | without, param, expr }`.
- **Binary operation:** `{ binary, left, right, bool, on | ignoring, group }`.
- **Literals:** a number, `{ string }`, or `{ label }` for a label-name argument (`label_replace`'s source, `label_join`'s sources, `sort_by_label`'s labels).
- **Unary minus:** `{ negate }`.
- **Subquery:** `{ subquery, range, step }`.

Every PromQL function and operator is supported, including native-histogram functions, `absent_over_time`, `predict_linear`, `holt_winters`, `label_replace`, `quantile_over_time`, `@` and `offset`. PromQL **text** appears only at the HTTP boundary and in the UI's text mode. The module's parser and printer round-trip it losslessly, and Prometheus 3's quoted UTF-8 names reach OTel-style instrument names. In a manifest and at rest the tree is the only form, which is what makes it type-checkable and visually editable.

**Static checks on an expression**
- The shape states, as `x-telo-synthesized-schema` data on each node, the label set the node yields (a selector its instrument's `attributes`, `by` picks, `without` omits, `on` / `ignoring` / `group` decide a binary operation, `label_replace` adds); `Metrics.Query`'s output `labels` read it, so a rule reading a dropped label is refused.
- Every label position (matchers, `by` / `without`, `on` / `ignoring`, `group` includes, label-name arguments) carries `x-telo-property-name-of`, so a label its operand lacks is `PROPERTY_NAME_UNDECLARED`.
- `component` on an instrument without components is `METRICS_COMPONENT_INVALID`.
- `rate` over a gauge, and similar mismatches, are the warning `METRICS_FUNCTION_INSTRUMENT_MISMATCH`.

`modules/metrics/conformance/` pins parsing, printing and evaluation against Prometheus' own answers.

**Reading and writing**
- `Metrics.Source` is the read contract, with `maxSeries` and `maxSamples` bounds (`ERR_METRICS_QUERY_TOO_LARGE`).
- `Metrics.Store` adds writes, raw `retention`, `downsampling` tiers (`[{ resolution, after, retention }]`) and `maxSeriesPerMetric`.
- The read invocables are:
  - `Metrics.Query`: its expression is declared up front, so its output labels are a closed record typed from what the expression keeps.
  - `Metrics.Evaluate`: the expression arrives as input, naming metrics by wire name, so its output labels are an open map of strings.
  - `Metrics.EvaluateRange`, `Series`, `LabelNames`, `LabelValues`, `Metadata` and `Exemplars`.
- `Metrics.Write` writes timestamped samples to a gauge, which is what recording rules write to.

**Storage**
- **Data model.** The store keeps OTLP points as received: sums (cumulative or delta), gauges, explicit and exponential histograms, summaries, and exemplars. There is no raw-sample model; queries handle both temporalities.
- **Idempotent ingest.** Ingest is idempotent per series and timestamp, with series keyed by a digest of name, scope, `job`, `instance` and attributes. A retried batch therefore stores nothing twice, and two replicas of one service never merge into one series.
- **Target.** A series belongs to the target its resource names: `job` is `service.namespace/service.name` (or `service.name`, empty without one), `instance` is `service.instance.id`. The resource's other attributes are one `target_info` series per target (value `1`, empty scope, one point per ingest at the request's latest instant). One function in `metrics` turns an ingest request into the series to store, and every store stores what it returns.
- **Series limit.** `maxSeriesPerMetric` counts active series only: those with a point in the last hour on the store's clock, so a restarted replica is not refused for its dead predecessor.
- **Maintenance.** `MetricsSql.Maintenance` runs rollups into the downsampling tiers and the retention purges on the database clock, in sweeps that skip locked rows. Any number of replicas can run it. Each purged batch is announced as `Metrics.PointsPurged` inside the transaction removing it, so a handler joins that transaction and a failing handler keeps the points.
- **Who announces.** `metrics` is `lifecycle: shared`, so the event is one event for the whole application. Only a kind with a dispatch or a run entry point announces: `MetricsSql.Maintenance` is a templated kind whose body declares one inline `DomainEvents.Emit` per event, handed to its internal controller's required `use: call` slot (`pointsPurged`), and the controller invokes it with the context carrying the open transaction. A store, being a provider, never announces. The application declares no emit, only its handlers; a handler no emit names is the warning `CO_REFERRER_UNREACHED`.
- **Engine split.** The SQL family follows the `queue-sql` split: `MetricsSql` holds the shared code, while `MetricsPostgres` and `MetricsSqlite` declare their `SeriesTable` and `PointTable` (listed in the engine `Schema`, which creates and migrates them) and narrow the store's slots.
- **Same-app wiring.** `Metrics.StoreSink` is the same-app path: the app's own metrics flow straight into its store.

### 3. Transports

- **Another app's metrics** reach a store through `OTLPReceiver.HttpEndpoint`, mounted on an `Http.Server` at `/v1/metrics`:
  - it accepts protobuf and JSON and bounds the body by `maxBodyBytes`;
  - it answers OTLP `partial_success` when a series exceeds its store's limit;
  - it answers `503` with `Retry-After` while the store is unavailable, which `OTLP.MetricSink` honours.
- **The OTel → Prometheus mapping** is the converged one: `job` and `instance` are labels of every series (`""` when the sender named none), `target_info` carries the resource's other attributes, and a point attribute named like a label the view fills (`__name__`, `job`, `instance`, `otel_scope_name`, `otel_scope_version`, and `le` on a histogram) appears as `exported_<name>`. A sender without a unique `service.instance.id` merges its replicas; the receiver docs say so.
- **Prometheus API out:** `Prometheus.QueryApi` serves any `Metrics.Source` over the Prometheus HTTP API, so Grafana and other Prometheus clients read Telo data unchanged.
- **Prometheus API in:** `Prometheus.Source` reads any server that speaks that API (Prometheus, Mimir, Thanos, VictoriaMetrics, or another Telo app) through an `HttpClient.Client`. A remote series' `job` and `instance` labels are its target, so a Telo app's series come back with the same identity.

### 4. `alerting`: the alert manager

`alerting` is the Alertmanager role. It is generic over producers, imports neither `metrics` nor `alert-rules`, and works alone.

**Posting and lifecycle**
- Anything posts alerts through `Alerting.PostAlerts`: a handler step, a `catch:` branch, a worker, an alert rule, or an external system through `AlertingHttp.Api`.
- An alert is identified by its label set. It resolves when a producer posts it with an `endsAt` in the past, or when nobody re-posts it within `resolveTimeout`.

**Routing and suppression** (`Alerting.StoredManager`)
- **Routing tree:** each route matches on labels, groups by `groupBy`, and paces notifications with `groupWait`, `groupInterval` and `repeatInterval`.
- **Time windows:** `muteTimeIntervals` and `activeTimeIntervals` name `Alerting.TimeInterval` windows, such as maintenance hours or business hours in a `location`.
- **Inhibition:** inhibit rules mute target alerts while a matching source alert fires with equal labels.
- **Silences:** a silence mutes matching alerts between `startsAt` and `endsAt`, with an author and a comment.

**Acknowledgement**
- `Alerting.Acknowledge` and `Unacknowledge` take an alert id or matchers, and an actor `{ kind: user | system, id }`.
- An acknowledged alert stops escalating and stops repeat notifications until it resolves or is unacknowledged.
- Receivers are told when an integration sets `sendAcknowledged`.
- A remote manager without the acknowledgement endpoints, such as a real Alertmanager, fails with `ACKNOWLEDGEMENT_UNSUPPORTED`.

**Receivers**
- `Alerting.Receiver` is an invocable holding a map of named integrations, each naming any executable (mail, SMS, chat, a webhook) with `inputs` written in CEL over `notification`, typed by the named shape `Alerting.Notification`: `status`, `receiver`, `groupLabels`, `commonLabels`, `commonAnnotations`, `alerts` and `externalUrl` (the manager's `externalUrl` as text, null when unset). One call `{ notification, integration }` delivers one notification through one integration and returns null; an undeclared name is `INTEGRATION_NOT_FOUND` and a target's failure passes through. `sendResolved` / `sendAcknowledged` are planning flags the manager reads from the receiver's declaration; it delivers only by dispatching the receiver, and addresses each delivery by the integration's name.
- `Alerting.EscalationPolicy` is configuration a route names under `escalation`, applying to that route only and never inherited. Each step's `receivers` are told once its `after` has passed since the group's first notification, while the group has firing, unacknowledged alerts; after the last step the steps run `repeat` more times, each round starting the route's `repeatInterval` after the previous one. Acknowledging or resolving stops it.
- No channel kinds ship: delivery reuses the modules that already send mail, SMS or HTTP.

**Delivery**
- `Alerting.Dispatcher` claims alert groups under leases with fencing tokens, so replicas never double-flush. It and the notification log take an `Alerting.StoredManager`, because a remote manager dispatches for itself.
- Each notification is enqueued with a deterministic id into a queue table the author names, using `queue-sql`'s store and worker semantics.
- Delivery is at least once, ordered per group and receiver, with retries and backoff.
- Each attempt is written to the notification log (`Alerting.ListNotifications`).

**Retention, events and ids**
- Resolved alerts, expired silences and notifications are purged by the store's `retention`, emitting `Alerting.AlertsPurged`.
- Every state change emits a domain event (`AlertFired`, `SilenceCreated`, `NotificationFailed`, …) inside the store's own transaction, so a failing handler rolls the change back.
- `alerting` is `lifecycle: shared`, so each event is one event for the application. The kinds with a dispatch or run entry point (the operations, `Alerting.Dispatcher`, the retention service) announce from their template bodies, one inline emit per event at their controller's required `use: call` slot; the store never announces, and the application declares no emit.
- Public ids are prefixed `alt_`, `agr_`, `sil_` and `ntf_`.

**HTTP**
- `AlertingHttp.Api` serves the Alertmanager v2 API, so `amtool`, Grafana and Prometheus servers post to and read from a Telo manager unchanged. Acknowledgement is an extension under `/api/v2/acknowledgements`.
- `AlertingHttp.Manager` is the reverse direction: an `Alerting.Manager` that is a remote Alertmanager or another Telo app.

**Storage.** The SQL family follows the `queue-sql` split. Each engine's `Store` names its four tables, plus a queue table for deliveries.

### 5. `alert-rules`: scheduled rules over any source

`alert-rules` evaluates rules on a schedule. It imports neither `metrics` nor `alerting`.

**Sources and destinations**
- A rule's `source` is any invocable taking `{ time }` and returning `{ samples }`, a list or stream of `{ labels, value }`. Examples: a `Metrics.Query`, a SQL count, a log count, or a `Telo.Sequence` combining several queries with CEL. A `Telo.Sequence` over one `Sql.Query`, mapping its rows to samples with CEL, and a `Telo.Sequence` combining two queries each drive an alerting rule with no rule-specific module.
- The rule's `inputs:` supply the source's other arguments.
- The `x-telo-ref` slot declares, through the new `inputType:` key, that the holder itself passes `time`. The call site is therefore judged whole against the source's contract:
  - a missing argument is `CONTRACT_SLOT_INPUTS_UNSATISFIABLE`;
  - an argument the evaluator supplies, written in `inputs:`, is `CONTRACT_INPUTS_MISMATCH`;
  - a source whose output is not `{ samples }` of `{ labels, value }` (a bare list, `{ rows }`) is `REFERENCE_OUTPUT_MISMATCH`.
- Alerting rules post to `alertmanagers`: any invocable whose input fits Alertmanager v2 postable alerts. `Alerting.PostAlerts` fits, and so does `AlertingHttp.Manager`'s client.

**Groups and evaluation**
- `AlertRules.RuleGroup` (the Prometheus vocabulary) evaluates its rules in order every `interval`, at aligned timestamps minus `queryOffset`. Within one evaluation, a recording rule's output is visible to the alerting rules after it.
- `limit` caps the alerts or series one rule may produce; past it, the rule errors.
- `AlertRules.Ruler` holds the store, the alert managers, the `sources` / `recordTargets` a saved rule names by key and `resendDelay`; operations, previews and evaluators work through it, and it starts nothing.
- `AlertRules.Evaluator` (`ruler:`) claims due groups under leases with fencing tokens, so any number of replicas evaluate each group exactly once per interval; stopping it releases the leases it holds, so an evaluator started again over the store evaluates at once.
- Pending and firing state is persisted per group, rule name and series labels, recording the version and digest it was evaluated under, so a restart neither drops nor re-fires alerts.

**Alerting rules**
- Without `condition`, every returned sample fires (Prometheus mode).
- With `condition` (runtime CEL over `sample`), only samples it holds for fire. A source that returned rows under the threshold is then "ok", not "no data".
- A series fires after `for` and keeps firing for `keepFiringFor` after it clears.
- `onNoData` decides what an empty answer means, and `onError` what a failed query means. Each can mean firing, ok, keeping the last state, or an alert of its own labelled `rule_state`.
- Firing alerts are re-sent every `resendDelay` with `endsAt` set ahead, so the manager resolves them if the evaluator stops.
- `labels` are CEL over `sample`. `annotations` are `Text` whose placeholders are the series' labels by name plus `value`, translated through the app's translations.
- `sample` is typed from the element of the `samples` the source's resolved output contract declares. Over a `Metrics.Query` it is a closed record, so a misspelled label in `condition`, `labels` or an annotation is refused before the app runs.

**Recording rules.** A recording rule writes its source's samples to `record`, for example `Metrics.Write` on a gauge. With `Metrics.Write`, each sample is `{ labels, value }`; `labels` is the gauge's attributes plus optional `job` / `instance`; `samples` is a list or a stream — so the rule hands the `/samples` of its source's answer over as `samples` (`outputTo.from`), a stream passed through as the target reads it rather than held, and `telo check` holds the query's labels to the gauge's attributes as declared, at the rule's `source`: a label the gauge does not declare, or text where it declares an integer, is `CONTRACT_INPUTS_MISMATCH`. `Write` lifts `job` and `instance` out of the labels as the series' target, so a recorded series keeps its target.

**Declared and runtime groups**
- **Declared groups** are found as co-referrers of the ruler's `store`. They are read-only at runtime and versioned by digest.
  - Every operation reads a name's group through one effective view: a saved row; else, for a name this ruler declares, its own declaration (digest, interval, rules in order) with each rule's record taken by name from the stored declared row where one exists (otherwise the derived `rul_…` id, enabled, `health: unknown`; never-synced: the derived `rgp_…` id, `version: null`); else a live declared row as stored; else nothing. Nothing on a read path writes.
  - A declared group's stored record carries `declaration: { holds: [{ digest, generation, expiresAt }] }` (null for a saved group, and null exactly when `version` is not): one hold per declaration digest, the first sync of a digest adding its hold at the highest generation on the row plus 1, and any running evaluator of that digest renewing it to 2 minutes once less than half remains, on its own cadence of at least every 5 s. The newest live declaration is the unexpired hold of the highest generation; the record's `digest`, `intervalMs` and rule records follow it. A sync writes only when there is no record, its own hold is absent, its own hold has less than half its time left, or its own hold is the newest live one and the record's digest is not its own (it adopts: digest, interval and records by name, `dueAt` reset only on an interval change); every write drops expired holds. A record is live unless it is declared, the reading ruler does not declare it and no hold is unexpired; one that is not live reads as absent everywhere, and only it may be deleted — by any evaluator's sync, which posts its firing alerts resolved.
  - An evaluator leases a group only if it can evaluate it: `leaseGroups` and `nextDueAt` take `declaredNames`, the names its ruler declares, and a store leases every saved record plus a declared one only under a name in that list (SQL: `version IS NOT NULL OR name IN (…)`, the names bound as one value through a fragment the engine `Schema` renders). A replica declaring a group whose newest hold is another digest evaluates it by its own declaration at the record's interval, writes health only to the records the row holds and series under its own digest; a leased declared record its ruler does not declare is a store violation, logged, with nothing committed.
  - `SaveGroup` under a name its ruler declares or a live declared row holds is `GROUP_READ_ONLY`, checked before validation; over a declared row no longer live it creates the saved group, deleting the old row and its series and posting its firing alerts resolved. `RemoveGroup`, `Enable` and `Disable` are `GROUP_READ_ONLY` when the effective group is declared and `GROUP_NOT_FOUND` when there is none; a saved group under a declared name stays removable, handing the name to the manifest.
- **Runtime groups** have the same shape, except that `source` and `record` hold a key of the ruler's `sources` / `recordTargets` maps, because a stored document cannot hold a reference.
  - `SaveGroup` (`{ group, expectedVersion?, actor }` → `{ group, version, digest, changed }`) judges the group as `telo check` judges it declared in the ruler's place; every finding is a `RULE_INVALID` `data.issues` entry with `telo check`'s code at its pointer into the input, and nothing is stored. Each evaluator prepares a saved group again per version; one that no longer validates is not evaluated and every rule's health is `error` with the findings.
  - It versions the group with optimistic concurrency: omitted `expectedVersion` creates only, a mismatch is `VERSION_CONFLICT`, a save equal to what is stored answers the current version with `changed: false`; every version is kept with `savedAt` and `actor`.
  - `Enable` / `Disable` switch rules in one transaction with no new version (a save keeps each remaining rule's switch); `RemoveGroup` deletes the group and posts its firing alerts resolved. A declared group is `GROUP_READ_ONLY` to all four.
  - `alert-rules` is `lifecycle: shared`, and its events are announced as `alerting`'s are: from the operations' template bodies, never by the store, with no emit in the application. A save announces added and changed rules in the new order, then removed ones in the old order, each with the version after it; a change that changes nothing announces nothing.
  - `GetRuleVersion` (`{ group, rule, version? }`) answers the rule as a version defined it; `GetGroup` (`{ group, version? }`) answers `{ id, declared, version, digest, savedAt, actor, group }`, `group` the definition `SaveGroup` takes (null for a declared group), so an editor reads, changes one rule and saves at that version; `ListGroups` answers health, last evaluation, duration and pending and firing counts per rule.
- **Preview.** `AlertRules.Preview` evaluates one rule — `{ group, name }` of the effective group (a saved group under a declared name is the saved one), or a `RuleDefinition` not yet saved — over a past range at the group's interval (or `interval`), simulating `for` and `keepFiringFor`. It writes nothing and posts nothing, answers each alert's `activeAt`, `firedAt` and `resolvedAt`, and caps the list at 500 plus a `truncated` count; a backwards range, more than 11,000 evaluations or a recording rule is `PREVIEW_INVALID`.

**HTTP.** `AlertRulesHttp.Api` serves Prometheus' `/api/v1/rules` and `/api/v1/alerts`, which Grafana reads, plus group management under `/api/v1/rule-groups`.

### 6. UIs and the blueprint

The UI modules follow the `crud-ui` pattern: composites over the core modules' operations, imported by the app and never by a core module.
- `Ui.TimeSeriesChart` is the generic chart every page uses.
- **`MetricsUi.Explorer`:**
  - an expression editor (`MetricsUi.ExpressionField`, PromQL text read into the expression tree and written back through `MetricsUi.Api`);
  - a range and step picker, with a chart and table of results;
  - a label browser, instrument metadata, and exemplars linking to their trace id.
- **`AlertingUi.Admin`:**
  - alerts grouped as the route groups them, filtered by matchers and state (active, silenced, inhibited, acknowledged);
  - an alert's timeline (fired, notified, acknowledged, resolved), with acknowledge and unacknowledge;
  - silences, created with a preview of the alerts they would mute, and expired;
  - receivers and the notification log.
- **`AlertRulesUi.Admin`:**
  - groups with their health;
  - a rule editor: per key of the ruler's `sources`, `ruleForms['<key>']` editing the rule `ruleChoice` names (read from `GET /groups/{group}/rules/{rule}`, saved whole by `PUT` there under its `ETag`) and `ruleCreateForms['<key>']` adding one to the group `ruleCreateChoice` names (`POST /groups/{group}/rules`); both over `RuleDefinition` without `source` (fixed to the key): `type`, `name`, an object field `inputs` over `{ kind: AlertRules.SourceInputType, source: <that source> }` with `sources.<key>.fields` then `"*"`, the alerting fields with `labels` / `annotations` as key–value fields, and `record` a choice over `GET /record-targets`; `sources.<key>.fields` supplies a field kind where no generic control fits (`MetricsUi.ExpressionField` for an expression);
  - preview, version history, enable and disable;
  - declared groups shown read-only.
  - A source input no field can edit is refused before the app runs.

`blueprints/monitoring` wires a store, the manager, the dispatcher, the ruler and its evaluator, the receivers, the HTTP APIs and the three UIs, and exports `stack` — a `Telo.Target` an application boots with one `targets:` entry — beside the instances an application references (`metricsStore`, `ruleStore`, `manager`, `server`). An instance starts at most once per kernel, in both kernels' boot paths and in the analyzer: an entry reaching one already started continues without running it, and `telo check` warns `TARGET_DUPLICATE`.

### Documentation and bookkeeping

- **Module docs:** each module has `docs/` and a `README.md`; `kernel/specs/metrics.md` and `docs/guides/metrics.md` are new.
- **Descriptions:** the `alert-rules` library description leads with alerting rules over any source (metrics, SQL, logs) and names recording rules.
- **Benefits ledger:**
  - "Metrics without an SDK", under Telo itself;
  - "Alerting on any data source" and "An alert manager", under Standard library.
- **Primer and guides:** the authoring-agent primer and the hub guides gain the signal, the instrument model, the expression tree and the three families.
- **Project guides:** root `CLAUDE.md` gains the signal next to logging and tracing, and the analyzer guide gains the `inputType:` slot key.
- **Release:** every unit ships a fragment, and `telo release floor` runs on every module using the new slot key.

### Verify

- An app with `metrics.sinks: [Telo.LogMetricSink]` logs `telo.dispatch.duration` per resource with outcome. With no `metrics:` block it records nothing.
- Writing 3000 attribute sets to one counter exports 2000 series plus one series marked `otel.metric.overflow`.
- With `temporalityPreference: delta`, a counter exports deltas and an up-down counter exports cumulative values. Two sinks with different `interval`s each receive batches at their own period.
- A view with `aggregation: { sum: {}, drop: {} }`, or with explicit bucket boundaries `[1, 1, 2]`, is refused by `telo check` and at load. `telo builtins` lists no aggregation kind.
- `telo check` refuses each of these at the line that holds it:
  - a `Metrics.Record` with an undeclared attribute;
  - an expression grouping on an undeclared label;
  - an alerting rule whose annotation reads a label its `Metrics.Query` drops;
  - a recording rule whose labels do not fit its gauge;
  - a rule source with the wrong output shape.
- Every vector in `modules/metrics/conformance/` agrees with Prometheus' answer.
- An app exporting over `OTLP.MetricSink` to a second app's `OTLPReceiver.HttpEndpoint` stores each point once, including when the receiver answered `503` and the batch was retried.
- Grafana, pointed at `Prometheus.QueryApi`, draws a dashboard, and at `AlertRulesHttp.Api` lists rules and their state.
- `amtool` posts to, silences on, and queries `AlertingHttp.Api`.
- An `alerting`-only app, with alerts posted by a handler, routes, groups, silences, acknowledges, escalates and delivers, and loads no rule tables.
- `alert-rules` and `alert-rules-*` import neither `metrics` nor `alerting`, and neither of those imports any `alert-rules*` module.
- The complete example loads with only the imports it lists. Each re-exported kind declared through a backend's alias is one canonical kind in diagnostics. No backend's export lists hold one name twice.
- Two evaluator replicas evaluate each group once per interval. Two dispatcher replicas deliver each notification once, apart from retries after failure.
- A source with no rows under its threshold, with the threshold written in `condition`, does not trigger `onNoData`.
- A `Telo.Sequence` over one `Sql.Query`, mapping its rows to samples with CEL, and a `Telo.Sequence` combining two queries each drive an alerting rule with no rule-specific module.
- A rule source answering `{ rows }` is `REFERENCE_OUTPUT_MISMATCH` at the rule's `source`. An `ObservableInstrument` observed by a `Telo.Sequence` over SQL reports its queue depth. An annotation `"{$value} errors on {$route}"` over a `Metrics.Query` passes `telo check` and formats `1234.5` as `1,234.5` under `en` and a NaN sample as `NaN`.
- `AlertRules.Preview` over 24 hours of a flapping series answers at most 500 alerts plus `truncated`, and writes nothing.
- The PostgreSQL suites run under `tests/integration/` with their own container. The SQLite suites run in the root suite.

## Decisions

- **A saved group is prepared as declarations, never compiled by the module.** `SaveGroup` writes the group as one `Self.RuleGroup` document with its rules inline (condition `!cel`, label values `!interpolate`, annotations as `Text`) and prepares it with `ctx.prepareDeclaration`; each diagnostic is a `RULE_INVALID` `data.issues` entry `{ pointer, code, message }` rebased onto the input. A replica prepares a group when it claims it, cached per version, releasing a replaced declaration; a group that no longer prepares puts every rule at health `error` and is not evaluated. Declared and stored groups run through one evaluation. A host without the seam is refused with `ERR_CONTROLLER_HOST_INCOMPATIBLE`.
- **Versions.** `SaveGroup` without `expectedVersion` is create-only; an equal save is a no-op answering the current version; the version starts at 1 and advances only when the digest changes. A declared group has `version: null` and a `digest`. Enabled-ness is outside the digest, and a new rule starts enabled. A removed or disabled rule's state is deleted after its firing alerts are posted with `endsAt` at that instant.
- **Rule events.** One event per rule, payload `{ group, groupName, rule, ruleName, version, digest, actor }`, announced inside the transaction from the operations' template bodies; within a save, Added / Changed in the new order, then Removed in the previous order.

- **Metrics are a kernel signal, not only a module.** Metrics derived from spans exist only when every span is exported, and the runtime's own dispatch metrics must exist in every app. Rejected: metrics from spans; a module-only meter that cannot see dispatches.
- **Aggregations are a fragment, not kinds.** An aggregation runs in the kernel on every measurement and yields one of the point types the sink contract carries, so the set is closed and has no lifecycle. As kinds, each would be a resource with no capability, and every author and agent would learn six built-in names. Rejected: an abstract plus five aggregation kinds; a `default` key, which only re-spells an absent `aggregation`; `recordMinMax`, since min and max are always recorded.
- **Cadence and temporality are the sink's.** OTel pairs one periodic reader with each exporter, and Micrometer, Dropwizard and Prometheus all set the period per destination; a Telo metric sink is that pair. The temporality is OTel's per-instrument-kind preference, so a delta backend never receives up-down counters as deltas. Rejected: keys on the `{ sink, when }` entry, which logging and tracing share; one `metrics.interval` for every sink; `lowMemory`, which no backend needs.
- **Instrument names are unique per declaring module.** OTel's identity is (scope, name), and an author-declared instrument's scope is the module that declares it, so `telo check` judges uniqueness in the namespace the runtime uses, and two independently published libraries never collide. Rejected: a meter resource every instrument references; an analysis-wide peers binding; a controller-only refusal.
- **OTel instruments, not raw samples.** OTel is the converged model, and exporters, receivers and Prometheus all speak it. The reference's `count` / `sustained` / `absent` conditions become `increase(…) >= n`, a held comparison with `for`, and `absent_over_time`. Rejected: the reference's sample-and-label-table model.
- **Query labels are synthesized from the tree as data.** The label set is a fold over the expression, so the fold is a generic annotation (`x-telo-synthesized-schema`) the shape states and one reader computes, in the browser and the kernel alike. A selector's labels are its instrument's attributes under `stringify`, so every label is text as stored; `Metrics.Query` writes `""` for each label the synthesized schema requires and a series lacks (a stored series keeps no empty attribute), so a required label is always present and an optional one may be absent. Query's output is not validated per sample. Rejected: author-declared labels, a second copy checked by the same fold; module-shipped typing code; a union that still types a dropped label.
- **PromQL semantics as a closed tree.** PromQL gives the complete, known function set. The tree keeps manifests statically typed and visually editable, and text lives only at the boundaries. Rejected: PromQL strings in manifests, which can't be type-checked; a home-grown query language.
- **One mapping from OTLP resources to Prometheus targets.** `job` and `instance` are in a series' identity, derived from `service.namespace`, `service.name` and `service.instance.id`, and the rest of the resource is `target_info`, as Prometheus' and the OTel collector's OTLP → Prometheus mapping converge. Rejected: the whole resource in the identity, which splits a series whenever a version attribute changes; a setting that promotes chosen resource attributes to labels, which the mapping needs no more than a joined `target_info`; the receiver prefixing a sender's attributes, which hides the missing instance id instead of naming it.
- **Points stored as received.** Converting temporality on ingest loses information and breaks idempotency. Queries handle both temporalities.
- **Three families, not two modules.** `alerting` is generic over producers, and `alert-rules` is generic over sources and destinations. `metrics` stays a data module. Folding rules into `metrics` would make every metrics user carry an alert manager. Folding them into `alerting` would give alert-only apps a ruler and leave recording rules misplaced. A per-source bridge (`metric-rules`) would mean one rule system per source.
- **`alert-rules`, not `rules`, `ruler`, `alerting-rules` or `metric-alerts`.** "Alert rules" is the umbrella term source-generic evaluators use, as in vmalert, Grafana Alerting and Azure Monitor. "Metric alerts" means the metric-only variant, `rules` names nothing, `ruler` is jargon, and `AlertingRules.RecordingRule` would mislabel a kind.
- **Recording rules stay with alerting rules.** One scheduler, and a recording rule's output is visible to the alerting rules after it in the same evaluation, as in Prometheus, Mimir and Loki.
- **Structural slots, not a source abstract.** A source fits by its contract and imports nothing. Rejected: an `AlertRules.Source` abstract each source must extend, which would force `metrics` to import `alert-rules`.
- **A separate `condition`.** It is what makes `onNoData` mean the same thing for every source. A threshold folded into the query turns a healthy system into "no data".
- **Every rule has a `name`.** One durable identity key for both rule types; the `alertname` label is an alerting rule's `name`. Rejected: Prometheus' separate `alert` / `record` strings, because `record` is a slot here.
- **Sources answer an envelope.** Every metrics read operation and every rule source answers an object that can grow additively (`{ samples }`, `{ series }`, `{ names }`, `{ values }`, `{ measurements }`), and `outputTo.from` hands the recording target only the samples. A bare list or stream cannot gain a field without breaking each reader, and a SQL sequence's natural answer is an object. Rejected: a source contract of a bare list or stream.
- **No expression layer in rules.** Combining queries is a source like any other (`Telo.Sequence`), so composition has one mechanism.
- **Runtime rules name sources by key.** A stored document cannot hold a reference. The ruler's `sources` map is the closed set runtime rules may use, and every save is validated against it.
- **No channel kinds in `alerting`.** Contact-point integrations name any invocable, so delivery reuses the mail, SMS and HTTP modules.
- **Delivery reuses `queue-sql`.** Leases, retries, ordering and transactional enqueue are already solved there. Rejected: a delivery table and worker of alerting's own.
- **Domain events, not an audit table.** Audit is a consumer's choice. Events are emitted inside the store's transaction so they never disagree with the state.
- **Backends re-export by the rule, with no exceptions.** `prometheus` re-exports the instrument kinds and `Record` because instruments fill `Query`'s slots, even though a remote source rarely needs them; a carve-out would make the export lists judgement calls. Rejected: per-module exceptions.
- **`Dispatcher` and `ListNotifications` take an `Alerting.StoredManager`.** Only a stored manager dispatches and keeps a log, so `alerting-http` does not re-export them. Rejected: any `Alerting.Manager`, which would offer a dispatcher that means nothing against a remote Alertmanager.
- **Compatibility with established APIs.** The OTLP receiver, the Prometheus query API, the Alertmanager v2 API and the Prometheus rules API let Grafana, `amtool`, Prometheus and OTel SDKs interoperate unchanged.
- **The Rust kernel refuses `metrics:`.** The signal lands on the Node kernel first, and the refusal names the feature rather than ignoring the block.

## Complete example

One application records order failures, keeps its metrics in its own PostgreSQL database, alerts on-call by email when checkout failures stay above a rate, escalates to a lead after 15 minutes, and serves the APIs and UIs.

```yaml
kind: Telo.Application
metadata: { name: Shop, version: 1.0.0 }
lang: en
ports:
  http: { env: PORT, default: 8080 }
needs:
  database: { kind: Postgres.DatabaseAccess }
  site: { kind: Telo.PublicUrl, optional: true, parameters: { port: http } }
secrets:
  resendApiKey: { env: RESEND_API_KEY, type: string }
imports:
  Http: ../../modules/http-server
  Postgres: ../../modules/postgres
  QueuePostgres: ../../modules/queue-postgres
  MailResend: ../../modules/mail-resend
  Metrics: ../../modules/metrics-postgres
  MetricsUi: ../../modules/metrics-ui
  Prometheus: ../../modules/prometheus
  Alerting: ../../modules/alerting-postgres
  AlertingHttp: ../../modules/alerting-http
  AlertingUi: ../../modules/alerting-ui
  AlertRules: ../../modules/alert-rules-postgres
  AlertRulesUi: ../../modules/alert-rules-ui
metrics:
  sinks:
    - { kind: Metrics.StoreSink, store: !ref metricsStore, interval: 15s }
targets:
  - !ref metricsMaintenance
  - !ref dispatcher
  - !ref evaluator
  - !ref server
  - invoke: { kind: Telo.OpenUrl }
    inputs:
      url: !interpolate "${{ resources.site != null ? resources.site.url : resources.server.status.localUrl }}/alerts"
---
kind: Postgres.Connection
metadata: { name: db }
access: !ref database
---
kind: Postgres.Schema
metadata: { name: appSchema }
connection: !ref db
tables: [!ref series, !ref points, !ref alerts, !ref alertGroups, !ref silences, !ref notifications, !ref deliveries, !ref ruleGroups, !ref ruleState]
---
kind: Metrics.SeriesTable
metadata: { name: series }
table: metric_series
---
kind: Metrics.PointTable
metadata: { name: points }
table: metric_points
---
kind: Metrics.Store
metadata: { name: metricsStore }
connection: !ref db
schema: !ref appSchema
series: !ref series
points: !ref points
retention: 30d
downsampling:
  - { resolution: 5m, after: 2d, retention: 180d }
  - { resolution: 1h, after: 30d, retention: 730d }
---
kind: Metrics.Maintenance
metadata: { name: metricsMaintenance }
store: !ref metricsStore
---
kind: Metrics.Counter
metadata: { name: ordersFailed }
name: shop.orders.failed
unit: "{order}"
description: Orders whose checkout failed.
attributes:
  type: object
  additionalProperties: false
  required: [reason]
  properties:
    reason: { enum: [payment, stock, timeout] }
---
kind: Telo.Sequence
metadata: { name: recordCheckoutFailure }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [reason]
    properties: { reason: { enum: [payment, stock, timeout] } }
steps:
  - invoke: { kind: Metrics.Record, instrument: !ref ordersFailed }
    inputs:
      value: 1
      attributes: { reason: !cel "inputs.reason" }
---
kind: MailResend.Transport
metadata: { name: mail }
apiKey: !cel "secrets.resendApiKey"
from: { name: Shop alerts, address: alerts@shop.example }
---
kind: Alerting.Receiver
metadata: { name: onCall }
integrations:
  mail:
    invoke: !ref mail
    sendResolved: true
    inputs:
      to: oncall@shop.example
      subject: !interpolate "[${{ notification.status }}] ${{ notification.commonLabels.alertname }}"
      text: !cel "notification.alerts.map(a, a.annotations.summary).join('\n')"
---
kind: Alerting.Receiver
metadata: { name: lead }
integrations:
  mail:
    invoke: !ref mail
    inputs:
      to: lead@shop.example
      subject: !interpolate "Unacknowledged: ${{ notification.commonLabels.alertname }}"
      text: !cel "notification.alerts.map(a, a.annotations.summary).join('\n')"
---
kind: Alerting.EscalationPolicy
metadata: { name: checkoutEscalation }
steps:
  - { after: 15m, receivers: [!ref lead] }
repeat: 2
---
kind: Alerting.TimeInterval
metadata: { name: deployWindow }
weekdays: [tuesday]
times: [{ start: "06:00", end: "07:00" }]
location: Europe/Warsaw
---
kind: Alerting.AlertTable
metadata: { name: alerts }
table: alerting_alerts
---
kind: Alerting.AlertGroupTable
metadata: { name: alertGroups }
table: alerting_groups
---
kind: Alerting.SilenceTable
metadata: { name: silences }
table: alerting_silences
---
kind: Alerting.NotificationTable
metadata: { name: notifications }
table: alerting_notifications
---
kind: QueuePostgres.Table
metadata: { name: deliveries }
table: alerting_deliveries
---
kind: Alerting.Store
metadata: { name: alertStore }
connection: !ref db
schema: !ref appSchema
alerts: !ref alerts
groups: !ref alertGroups
silences: !ref silences
notifications: !ref notifications
deliveries: !ref deliveries
retention: { resolvedAlerts: 365d, notifications: 90d, silences: 90d }
---
kind: Alerting.StoredManager
metadata: { name: manager }
store: !ref alertStore
resolveTimeout: 5m
route:
  receiver: !ref onCall
  groupBy: [alertname]
  groupWait: 30s
  groupInterval: 5m
  repeatInterval: 4h
  routes:
    - matchers: [{ label: team, op: "=", value: checkout }]
      escalation: !ref checkoutEscalation
      muteTimeIntervals: [!ref deployWindow]
inhibitRules:
  - sourceMatchers: [{ label: severity, op: "=", value: critical }]
    targetMatchers: [{ label: severity, op: "=", value: warning }]
    equal: [team]
---
kind: Alerting.Dispatcher
metadata: { name: dispatcher }
manager: !ref manager
---
kind: AlertRules.GroupTable
metadata: { name: ruleGroups }
table: alert_rule_groups
---
kind: AlertRules.StateTable
metadata: { name: ruleState }
table: alert_rule_state
---
kind: AlertRules.Store
metadata: { name: ruleStore }
connection: !ref db
schema: !ref appSchema
groups: !ref ruleGroups
state: !ref ruleState
---
kind: Metrics.Evaluate
metadata: { name: metricsEvaluate }
source: !ref metricsStore
---
kind: Metrics.Gauge
metadata: { name: checkoutFailureRate }
name: shop.checkout.failure_rate
unit: "{order}/s"
description: Failed checkouts per second, by reason, over five minutes.
attributes:
  type: object
  additionalProperties: false
  required: [reason]
  properties:
    reason: { enum: [payment, stock, timeout] }
---
kind: AlertRules.Ruler
metadata: { name: ruler }
store: !ref ruleStore
alertmanagers:
  - { kind: Alerting.PostAlerts, manager: !ref manager }
sources: { metrics: !ref metricsEvaluate }
recordTargets:
  checkoutFailureRate: { kind: Metrics.Write, store: !ref metricsStore, instrument: !ref checkoutFailureRate }
---
kind: AlertRules.Evaluator
metadata: { name: evaluator }
ruler: !ref ruler
---
kind: AlertRules.RuleGroup
metadata: { name: checkout }
store: !ref ruleStore
name: checkout
interval: 30s
queryOffset: 15s
rules:
  - kind: AlertRules.RecordingRule
    name: checkoutFailureRate
    record: { kind: Metrics.Write, store: !ref metricsStore, instrument: !ref checkoutFailureRate }
    source:
      kind: Metrics.Query
      source: !ref metricsStore
      expr:
        aggregate: sum
        by: [reason]
        expr:
          call: rate
          args: [{ range: 5m, selector: { metric: !ref ordersFailed } }]
  - kind: AlertRules.AlertingRule
    name: CheckoutFailing
    source:
      kind: Metrics.Query
      source: !ref metricsStore
      expr: { metric: !ref checkoutFailureRate }
    condition: !cel "sample.value > 0.5"
    for: 10m
    keepFiringFor: 5m
    onNoData: ok
    onError: alerting
    labels:
      team: checkout
      severity: !cel "sample.value > 2.0 ? 'critical' : 'warning'"
    annotations:
      summary: "Checkout failing for {$reason}: {$value} orders per second"
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - { path: /api/prometheus, mount: !ref prometheusApi, authentication: { anonymous: allow } }
  - { path: /api/alertmanager, mount: !ref alertmanagerApi, authentication: { anonymous: allow } }
  - { path: /api/metrics, mount: !ref metricsApi, authentication: { anonymous: allow } }
  - { path: /api/alerting, mount: !ref alertsApi, authentication: { anonymous: allow } }
  - { path: /api/rules, mount: !ref rulesApi, authentication: { anonymous: allow } }
  - { path: /, mount: !ref ui, authentication: { anonymous: allow } }
---
kind: Prometheus.QueryApi
metadata: { name: prometheusApi }
source: !ref metricsStore
---
kind: AlertingHttp.Api
metadata: { name: alertmanagerApi }
manager: !ref manager
---
kind: MetricsUi.Api
metadata: { name: metricsApi }
source: !ref metricsStore
---
kind: AlertingUi.Api
metadata: { name: alertsApi }
manager: !ref manager
---
kind: AlertRulesUi.Api
metadata: { name: rulesApi }
ruler: !ref ruler
---
kind: AlertRulesUi.Admin
metadata: { name: rulesAdmin }
api: !ref rulesApi
basePath: /api/rules
sources:
  metrics: { fields: [{ kind: MetricsUi.ExpressionField, property: expr, basePath: /api/metrics }] }
---
kind: Ui.Page
metadata: { name: alertsPage }
path: /alerts
title: Alerts
children:
  - { type: composite, ref: { kind: AlertingUi.Admin, basePath: /api/alerting } }
---
kind: Ui.Page
metadata: { name: metricsPage }
path: /metrics
title: Metrics
query: { from: { type: string, format: date-time }, to: { type: string, format: date-time } }
children:
  - { type: composite, ref: { kind: MetricsUi.Explorer, basePath: /api/metrics } }
---
kind: Ui.Page
metadata: { name: rulesPage }
path: /rules
title: Rules
children:
  - { type: composite, ref: !ref rulesAdmin }
---
kind: UiReact.App
metadata: { name: ui }
title: Shop monitoring
theme: !ref UiReact.defaultTheme
pages: [!ref alertsPage, !ref metricsPage, !ref rulesPage]
```

Another application, running elsewhere, sends its metrics to this one, with no store of its own:

```yaml
kind: Telo.Application
metadata: { name: Worker, version: 1.0.0 }
variables:
  metricsUrl: { env: METRICS_URL, type: string, default: "http://localhost:8080/otlp/v1/metrics" }
imports:
  OTLP: ../../modules/otlp
metrics:
  sinks:
    - { kind: OTLP.MetricSink, endpoint: !cel "variables.metricsUrl", interval: 30s }
```

The receiving app adds one mount: `{ path: /otlp, mount: { kind: OTLPReceiver.HttpEndpoint, store: !ref metricsStore, maxBodyBytes: 4194304 } }`.

## Cards

Recommended parts for `/implement`, in build order. Each card is one complete change and carries its own analyzer checks, module docs, release fragments (`telo release add`), and authoring-agent primer and hub guide lines. Each runs only the tests its paths reach.

### 1. The kernel metrics signal — `high`
- **Intent.** The root Application exports in-process metrics through listed sinks, and the runtime records its own dispatch, sink and process instruments.
- **Paths.** `kernel/nodejs`, `kernel/specs/metrics.md` (new; `tracing.md`, `logging.md` amended), `sdk/nodejs`, `sdk/builtins` (`Application.json`, `MetricSink`, `LogMetricSink`, the `MetricAggregation` fragment), `sdk/controller-protocol` with its spec, `sdk/rust`, `kernel/rust` (the refusal only), `analyzer/nodejs`, `tests/check-run-agreement.yaml`, `docs/guides/metrics.md`, `docs/guides/what-you-get.md`, root `CLAUDE.md`, `apps/authoring-agent/chat/primer.md`.
- **Acceptance.**
  - `metrics.sinks` attaches only listed sinks, and nothing is recorded without one.
  - Each sink is handed a batch at its own `interval`, in its own `temporalityPreference`.
  - Views rename, filter attributes, re-aggregate, drop and cap cardinality.
  - Overflow folds into one `otel.metric.overflow` series.
  - Exemplars carry the active trace and span.
  - `telo.dispatch.*`, `telo.sink.dropped` and the process instruments are exported with the three resource attributes.
  - `ctx.meter` works across the controller protocol in generation `telo-11`, from Node and Rust controllers.
  - The following are refused statically and at load, with agreement rows:
    - an instrument conflict;
    - an invalid view;
    - non-increasing boundaries;
    - `metrics:` on a Library;
    - a listed-but-missing sink (`SINK_UNATTACHED`).
  - The Rust kernel refuses `metrics:`.
- **Checks.**
  - `pnpm --filter @telorun/kernel test`, `pnpm --filter @telorun/analyzer test`, `pnpm --filter @telorun/sdk test`, each narrowed to the touched files;
  - `pnpm run check:controller-protocol`;
  - `cargo test -p telorun-sdk -p telo-kernel`;
  - `pnpm run test tests/check-run-agreement.yaml`.

### 2. Holder-supplied slot inputs and output-typed bindings — `high`
- **Intent.** A reference slot declares the arguments its holder passes itself (`x-telo-ref` `inputType:`), so a call site's `inputs:` are judged whole against the target's contract. A binding can be typed from the target's resolved output contract, including a `Telo.Stream`'s items.
- **Paths.** `analyzer/nodejs` (the ref-slot reader, the call-site and slot-wiring checks, the covariant comparator, the context reader), `analyzer/nodejs/CLAUDE.md`, root `CLAUDE.md`, `docs/extend/reference-slot-outputs.md`, `tests/`.
- **Acceptance.**
  - A target needing more than the holder plus `inputs:` supply is `CONTRACT_SLOT_INPUTS_UNSATISFIABLE`.
  - An author map writing a holder-supplied member is `CONTRACT_INPUTS_MISMATCH`.
  - `outputType:` and `outputTo` compare a stream by its `of:` item.
  - `x-telo-context-ref-from` types a binding from a slot target's resolved output, and `x-telo-text-values-from` can name that binding.
  - A malformed `inputType:` is refused at the kind.
  - The kernel merges holder inputs before dispatch, and a misfit is `ERR_INPUT_INVALID`.
- **Checks.** `pnpm --filter @telorun/analyzer test` narrowed to the touched files; a manifest test under `tests/` for each refusal.

### 3. `metrics`: instruments and recording — `standard`
- **Intent.** Authors declare instruments and record to them from a manifest, and the same app's metrics can flow into a store.
- **Paths.** `modules/metrics` (instrument kinds, `Record`, the exported runtime mirrors, the `Source` / `Store` abstracts and their code specifier, `StoreSink`, `Write`, `PointsPurged`).
- **Acceptance.**
  - `Record` inputs are typed from the instrument, so an undeclared attribute, an enum miss and a negative counter literal are refused by `telo check`.
  - Observable instruments are collected through their `observe` invocable.
  - A `telo.`-prefixed name and a duplicate `name` are refused.
  - `StoreSink` hands each batch to its store.
  - `Write` writes gauge samples whose labels fit the gauge.
- **Checks.** `pnpm run test --include 'modules/metrics/tests/*.yaml'`.

### 4. `metrics`: the expression and the query engine — `high`
- **Intent.** PromQL semantics as the closed `Metrics.Expression` tree. Its parser and printer round-trip text, and one evaluator answers every query invocable over any source that reads points.
- **Paths.** `modules/metrics` (expression shape, parser, printer, evaluator, `Query`, `Evaluate`, `EvaluateRange`, `Series`, `LabelNames`, `LabelValues`, `Metadata`, `Exemplars`), `modules/metrics/conformance/`.
- **Acceptance.**
  - Every PromQL function, operator, modifier and subquery evaluates as Prometheus does, pinned by the conformance vectors. This includes native histograms and both temporalities.
  - Text round-trips losslessly through the tree, including quoted UTF-8 names.
  - An undeclared label, an invalid `component` and a function-instrument mismatch are reported statically.
  - `Metrics.Query` output labels are a closed record derived from the expression.
  - Source bounds raise `ERR_METRICS_QUERY_TOO_LARGE`, and a bad expression raises `ERR_METRICS_EXPRESSION_INVALID`.
- **Checks.** The module's unit tests over the conformance vectors; `pnpm run test --include 'modules/metrics/tests/*.yaml'`.

### 5. Metrics storage — `standard`
- **Intent.** Metrics are kept in the app's own PostgreSQL or SQLite database, with idempotent ingest, retention and downsampling.
- **Paths.** `modules/metrics-sql`, `modules/metrics-postgres`, `modules/metrics-sqlite`.
- **Acceptance.**
  - Points of every OTLP type are stored as received, and a re-sent batch stores nothing twice.
  - Queries read the finest tier covering their range.
  - `Maintenance` rolls up and purges on the database clock from any number of replicas without double work, announcing each purged batch as `PointsPurged` inside its transaction, with no emit declared by the application; a failing handler keeps the points.
  - `maxSeriesPerMetric` is enforced.
  - Both engines re-export what Surface lists, and a test importing only `metrics-sqlite` and `sqlite` declares every re-exported kind and resource.
- **Checks.**
  - `pnpm run test --include 'modules/metrics-sqlite/tests/*.yaml'`;
  - the PostgreSQL suite under `modules/metrics-postgres/tests/integration/` with its own container.

### 6. Metrics transports — `standard`
- **Intent.** Metrics move between apps over OTLP, and are read and served over the Prometheus HTTP API.
- **Paths.** `modules/otlp` (`MetricSink`), `modules/otlp-receiver`, `modules/prometheus`.
- **Acceptance.**
  - `OTLP.MetricSink` batches, retries with backoff, honours `Retry-After` and counts drops.
  - The receiver accepts protobuf and JSON, bounds the body, answers `partial_success` and `503` with `Retry-After`, and stores a retried batch once.
  - `QueryApi` answers every listed endpoint as Prometheus does.
  - `Prometheus.Source` reads a Prometheus-compatible server.
  - `prometheus` re-exports what Surface lists, and a test importing only `prometheus` declares every re-exported kind.
- **Checks.** `pnpm run test --include 'modules/otlp/tests/*.yaml' --include 'modules/otlp-receiver/tests/*.yaml' --include 'modules/prometheus/tests/*.yaml'`.

### 7. `alerting` and its storage — `high`
- **Intent.** An alert manager that any producer posts to. It routes, groups, inhibits, silences, acknowledges, escalates and delivers at least once, from any number of replicas.
- **Paths.** `modules/alerting`, `modules/alerting-sql`, `modules/alerting-postgres`, `modules/alerting-sqlite`.
- **Acceptance.**
  - **Alert lifecycle.** Alerts are identified by labels and resolve by `endsAt` or `resolveTimeout`.
  - **Routing and pacing.**
    - Routes match, `continue` and group, paced by `groupWait`, `groupInterval` and `repeatInterval`.
    - Mute and active intervals honour their `location`.
    - Inhibition and silences suppress.
  - **Acknowledgement and escalation.**
    - Acknowledgement stops escalation and repeats until resolved or unacknowledged.
    - Escalation steps fire after their delays and repeat.
  - **Delivery.** Receivers invoke any executable with `notification` typed.
    - Delivery goes through the named queue table, ordered per group and receiver, with retries.
    - Two dispatcher replicas never deliver one notification twice except on retry after failure.
  - **Events and retention.** Domain events are emitted inside the store transaction. Retention purges emit `AlertsPurged`.
  - **Re-exports.** Both engines re-export what Surface lists, and a test importing only `alerting-sqlite`, `sqlite` and `queue-sqlite` builds a working manager.
- **Checks.**
  - `pnpm run test --include 'modules/alerting/tests/*.yaml' --include 'modules/alerting-sqlite/tests/*.yaml'`;
  - the PostgreSQL suite under `modules/alerting-postgres/tests/integration/`.

### 8. `alert-rules` and its storage — `high`
- **Intent.** Scheduled alerting and recording rules over any source, declared or managed at runtime, evaluated once per interval across replicas.
- **Paths.** `modules/alert-rules`, `modules/alert-rules-sql`, `modules/alert-rules-postgres`, `modules/alert-rules-sqlite`, the modules' `requires:` (via `telo release floor`).
- **Acceptance.**
  - **Evaluation.**
    - Groups evaluate in order at aligned times minus `queryOffset`, and a recording rule's output is visible to later rules.
    - `condition`, `for`, `keepFiringFor`, `onNoData`, `onError` and `limit` behave as the plan states.
    - Firing alerts are re-sent every `resendDelay`.
    - State survives a restart, and two evaluator replicas evaluate each group once; an evaluator stopped mid-pass releases its leases, so one started again evaluates at once.
  - **Static checks.**
    - `sample` is typed from the source's output, and a misspelled label is refused.
    - A recording rule's labels must fit its target.
  - **Runtime groups.**
    - Saves are validated (`RULE_INVALID`) and versioned (`VERSION_CONFLICT`).
    - Declared groups are read-only (`GROUP_READ_ONLY`) and listed with their derived ids before any evaluator runs; ids are unchanged by the first pass.
    - A saved group under a declared name lists as saved until removed, then as declared.
    - Two applications over one store, one declaring a firing group: while it runs nothing is resolved; after it stops the group's alerts are posted resolved once and its row is gone within the hold. A save over an expired declared row succeeds and posts its alerts resolved.
    - The application not declaring that group never leases it and no rule of it is ever written with health `error`. Two applications declaring one group differently share it: the stored digest and interval are the newer declaration's, each ruler lists its own rules, the record is rewritten about once per hold half-period per declaration, and once the newer stops the older takes it back in one write. The SQL store's eligibility holds with more declared names than SQLite binds parameters.
    - `Preview` writes nothing and caps at 500 alerts plus `truncated`.
  - **Source independence.**
    - A SQL-backed invocable and a `Telo.Sequence` drive rules with no rule-specific module.
    - Neither `metrics` nor `alerting` is imported.
  - **Re-exports.** Both engines re-export what Surface lists, and a test importing only `alert-rules-sqlite` and `sqlite` declares and evaluates a group.
- **Checks.**
  - `pnpm run test --include 'modules/alert-rules/tests/*.yaml' --include 'modules/alert-rules-sqlite/tests/*.yaml'`;
  - the PostgreSQL suite under `modules/alert-rules-postgres/tests/integration/`;
  - `telo release check`.

### 9. HTTP APIs for alerting and rules — `standard`
- **Intent.** Alertmanager-compatible and Prometheus-rules-compatible HTTP, so existing tools work unchanged.
- **Paths.** `modules/alerting-http`, `modules/alert-rules-http`.
- **Acceptance.**
  - `AlertingHttp.Api` serves the v2 API, and `amtool` posts, silences and queries through it. Acknowledgement is served under `/api/v2/acknowledgements`.
  - `AlertingHttp.Manager` drives a remote manager, failing `Acknowledge` with `ACKNOWLEDGEMENT_UNSUPPORTED` where the endpoint is absent.
  - `AlertRulesHttp.Api` serves `/api/v1/rules` and `/api/v1/alerts` in Prometheus' shape, plus group management.
  - `alerting-http` re-exports what Surface lists, and a test importing only `alerting-http` posts and silences through the remote manager.
- **Checks.** `pnpm run test --include 'modules/alerting-http/tests/*.yaml' --include 'modules/alert-rules-http/tests/*.yaml'`.

### 10. The time-series chart and the three UIs — `standard`
- **Intent.** A metrics explorer, an alert console and a rule editor, built on a generic interactive chart.
- **Paths.**
  - `modules/ui` (`TimeSeriesChart`) and its renderer in `modules/ui-react`, with conformance;
  - `modules/metrics-ui`, `modules/alerting-ui`, `modules/alert-rules-ui`.
- **Acceptance.**
  - The chart zooms, toggles series and reads out on hover, and passes the renderer's conformance.
  - **Explorer:** edits an expression as a tree or as PromQL text, charts and tabulates a range, browses labels, and links exemplars to traces.
  - **Alert console:** lists grouped alerts by state, shows an alert's timeline, acknowledges and unacknowledges, creates silences with a preview, and expires them.
  - **Rule editor:**
    - builds each source's form from its contract, using `ExpressionField` for an expression;
    - previews and lists versions;
    - enables and disables;
    - shows declared groups read-only.
  - A source input no field can edit is refused before the app runs.
- **Checks.** `pnpm run test --include 'modules/ui/tests/*.yaml' --include 'modules/ui-react/tests/*.yaml' --include 'modules/metrics-ui/tests/*.yaml' --include 'modules/alerting-ui/tests/*.yaml' --include 'modules/alert-rules-ui/tests/*.yaml'`; `pnpm --filter @telorun/ui-react-build test`.

### 11. The monitoring blueprint and example — `standard`
- **Intent.** The whole stack from one import, and an example showing it.
- **Paths.** `blueprints/monitoring`, `examples/monitoring` with its `tests/`, `sdk/builtins/`, `kernel/nodejs/`, `analyzer/`, `tests/check-run-agreement.yaml`, `docs/`, `apps/hub/guides/`.
- **Acceptance.**
  - The blueprint exports exactly `stack`, `metricsStore`, `ruleStore`, `manager` and `server`; `stack` is a `Telo.Target` starting the schema, metrics maintenance, dispatcher, evaluator and server in order, and the console serves `/alerts`, `/metrics` and `/rules`.
  - `Telo.Target` is built in (archive, Node kernel controller; the Rust kernel refuses it as every `Telo.` built-in it lacks); an instance starts once per kernel; `TARGET_DUPLICATE` and the boot graph's reach for `OBSERVED_STATE_NEVER_RUN` are the analyzer's, pinned with the cycle refusal in the check/run agreement suite.
  - The example boots with `!ref Monitoring.stack`, reads the console's address as `resources.Monitoring.server.status.localUrl`, and its test also reads `/api/rules/groups` and `/rules`.
  - The example runs self-contained:
    - SQLite by default;
    - a stand-in mail capture;
    - `Telo.OpenUrl` to the alert console;
    - the `site` need.
  - Its test posts an alert and sees it delivered.
  - The ledger gains the alerting entries.
- **Checks.** `telo check` over the blueprint and the example; the example's own test through `examples/test-suite.yaml` narrowed to it; `tests/check-run-agreement.yaml`.

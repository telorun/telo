# Rules

A rule group holds an ordered list of rules. Each rule names a `source`, reads it once per evaluation, and either turns its samples into alerts (`AlertRules.AlertingRule`) or writes them somewhere (`AlertRules.RecordingRule`).

## Sources

A source is any `Telo.Operation` that takes `{ time }` and answers `{ samples }`, a list or a stream of `{ labels, value }` (`AlertRules.Sample`): a `Metrics.Query`, a `Telo.Sequence` over a SQL query, an operation of your own. The answer is an object so it can gain fields; `samples` is the only one a rule reads, and one answering a bare list or `{ rows }` is refused by `telo check` at `source`. `time` is the evaluation instant less the group's `queryOffset`. The rule's `inputs` are the source's other arguments.

```yaml
kind: Telo.Sequence
metadata: { name: queueDepth }
inputType: { kind: Telo.JsonSchema, schema: { type: object, required: [time], properties: { time: { x-telo-type: Telo.Timestamp } } } }
outputType: !ref Backlog   # { samples: [{ labels: { queue }, value }] }
steps:
  - name: rows
    invoke: { kind: Sql.Query, connection: !ref db }
    inputs: { sql: "SELECT queue, count(*) AS depth FROM jobs GROUP BY queue" }
outputs:
  samples: !cel "steps.rows.result.rows.map(r, {'labels': {'queue': r.queue}, 'value': r.depth})"
```

The answer is typed: inside `condition`, `labels` and `annotations`, `sample` has the element of the source's declared `samples` as its type, so `sample.labels.servce` against a source answering `service` is refused by `telo check`, as is a label a `Metrics.Query` aggregates away. A sample's `value` is a number, or `NaN`, `+Inf` or `-Inf` written as text; a condition comparing it narrows first (`type(sample.value) == double && sample.value > 0.5`).

## Alerting rules

For each sample the `condition` holds for, the rule has one active alert. Its labels are the sample's labels, then the rule's `labels` (which replace a sample label of the same name), then `alertname` set to the rule's `name`; a label whose value is empty is left out, as an alert manager reads it. Its annotations are the rule's `annotations` formatted for the sample: each is a text whose placeholders are the sample's labels by name plus `value`, written in the module's `lang:` and translated like any other text.

- `for` — an active alert is pending until it has been active that long, then firing. `0s` fires at once.
- `keepFiringFor` — a firing alert whose sample stops being active keeps firing that long.
- `onNoData` — what an answer with no samples means: `noData` (default) fires one alert labelled `rule_state: noData`; `alerting` fires one alert with the rule's `alertname` alone; `ok` means nothing is active; `keepLast` leaves every alert as it was.
- `onError` — what a failed evaluation means (the source or the record target failed, an expression failed, the rule passed the group's `limit`, or its `source` or `record` names a key the ruler's `sources` or `recordTargets` lacks — `SOURCE_NOT_FOUND` / `RECORD_TARGET_NOT_FOUND`, `data.key` the key): `error` (default) fires one alert labelled `rule_state: error`; `alerting`, `ok` and `keepLast` as above. The rule's health is `error` whichever is chosen, and the failure is logged.

A sample under the threshold is not "no data": a source answering samples none of which hold has nothing active.

## Recording rules

A recording rule hands its source's `samples`, a list or a stream, unchanged to `record` as `samples` (the slot's `outputTo` reads `/samples` of the answer), a stream passed through as the target reads it rather than held, with `time` set to the instant the source was read at. `record` is any `Telo.Operation` taking `{ time, samples }`, such as `Metrics.Write` over a gauge. `telo check` holds the source's answer to what the target takes: a label the gauge does not declare, a declared attribute the query drops, or text where the gauge's attribute is an integer is refused at `source`.

Rules after a recording rule in the same group read what it wrote in the same evaluation.

## Limits

A group's `limit` bounds what one rule produces: more alerts from an alerting rule, or more series from a recording rule, fails that rule (`onError` applies) and leaves the others evaluated. A recording rule's stream is held to it as the target reads, so a target that has written some samples before the limit passes is not undone. `0` sets no limit.

## A rule called directly

A rule is itself invocable with `{ time }`: an alerting rule answers the alerts active at that instant with no state kept (`for` and `keepFiringFor` do not apply), and a recording rule reads and writes once, answering how many samples it wrote.

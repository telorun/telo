# Adding fields to the current record

A request, a queued message, a scheduler tick or a desktop action is a **unit of work**: it ends with one completion record and one span. `Log.SetUnitAttributes` adds your own fields to both, so the one line about a request says who made it and what it was about. The module exports a ready-made instance, `Log.setUnitAttributes`.

```yaml
kind: Telo.Sequence
metadata: { name: checkout }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    properties: { userId: { type: string }, orderId: { type: string } }
    required: [userId, orderId]
steps:
  - name: identify
    invoke: !ref Log.setUnitAttributes
    inputs:
      attributes:
        user.id: !cel "inputs.userId"
        order.id: !cel "inputs.orderId"
```

## Input

| Field | Type | Meaning |
| --- | --- | --- |
| `attributes` | map | Required. Each value is a string, boolean, integer, number, `null`, or a list or map of those, at any depth. |

It returns `{}`.

## Where the fields go

- On the unit's completion record and its span, and on no other line. To put a field on a particular line, pass it to `Log.emit`.
- Setting a name twice keeps the last value.
- A unit whose record is below its level still gets them on its span.

## Redaction

Each value is redacted as a log record's attributes are, by the redaction of this module's import and again by that of whoever opened the unit. A value equal to one of the application's `secrets:`, or at a `logging.redact` path, is `[redacted]` on the record and on the span. A secret neither of those holds, or one inside a longer string, is not covered — as on any log line.

## Refused names

`error.type` and every name beginning `telo.` belong to the runtime. `telo check` refuses a literal one (`CONTRACT_INPUTS_MISMATCH`), and a computed one is `ERR_INPUT_INVALID` at run time.

## Outside a unit

With no unit open — a boot target, work detached from a request, the body of a durable workflow, a failure handler that runs after the message's record was written — the call does nothing and raises nothing.

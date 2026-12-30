# Log

Write a structured log record from a manifest, and add fields to the record of the request or message being handled. `Log.Emit` emits exactly one record per call — a startup warning naming what an application exposes, an audit line, a milestone in a pipeline — through the application's own logging pipeline.

## Why use this

- **One record, the runtime's own pipeline** — the record carries the emitting resource and its import scope, the active trace and span ids when it runs inside a traced call, and goes through the scope's threshold, redaction and every sink in `logging.sinks`, exactly like the runtime's own records.
- **Typed attributes** — attributes are structured values (strings, booleans, numbers, null, and lists or maps of those), not text interpolated into the message.
- **One record per request, with your fields** — `Log.setUnitAttributes` puts a user id or an order id on the completion record and the span of the current unit of work, so one line answers who and what without repeating them on every line.
- **Checked statically** — the level and every input key are part of the input contract, so `telo check` refuses `level: loud` or a misspelled key.

## Kinds

| Kind | Purpose |
| --- | --- |
| `Log.Emit` | Emit one log record with a level, a message and attributes. Takes no configuration. |
| `Log.SetUnitAttributes` | Add attributes to the record and span of the current unit of work. Takes no configuration. |

The module exports a ready-made instance of each, `Log.emit` and `Log.setUnitAttributes`, so a consumer references it instead of declaring one.

## Example

```yaml
kind: Telo.Application
metadata: { name: Api, version: 1.0.0 }
imports:
  Log: oci://ghcr.io/telorun/log@<version>
secrets:
  apiToken: { env: API_TOKEN, type: string, default: "" }
targets:
  # Say out loud, once at boot, that the API is open.
  - name: warnOpen
    when: !cel "secrets.apiToken == ''"
    invoke: !ref Log.emit
    inputs:
      level: warn
      message: API_TOKEN is not set; every route is reachable without a token
      attributes: { port: 8080 }
```

## Adding fields to the current record

```yaml
steps:
  - name: identify
    invoke: !ref Log.setUnitAttributes
    inputs:
      attributes: { user.id: !cel "inputs.userId" }
```

## Reference

- [Emitting a record](docs/emit.md) — the input contract, what the record carries, and how thresholds and sinks apply.
- [Unit attributes](docs/unit-attributes.md) — where the fields land, how they are redacted, and which names are refused.

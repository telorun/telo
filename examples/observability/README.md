# I want to see what my API does for each request: its logs and its traces

`observability` is a small HTTP API that reports on itself. Every request writes structured log lines and a trace of spans, all sharing one trace id, and they are printed in the terminal. The traces can also be exported to an OpenTelemetry collector.

## What you'll see

An API with two routes, browsed through `/docs`: `GET /v1/orders` succeeds and `GET /v1/payments` is declined with a 402. In the terminal, each request prints its log records and its spans as they finish. A span is a record with the event name `telo.span`, its duration, its outcome and the trace id it shares with the request's log lines.

## Run it

```sh
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/observability/telo.yaml
```

Nothing else is needed. `PORT` changes the port. Output is pretty on a terminal and one JSON object per line when piped, for example `telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/observability/telo.yaml | grep telo.span`.

## Try this

1. Call `curl localhost:8846/v1/orders`, then find its records by trace id. The `Listing orders` log line, the span of the log call, the span of the handler and the span of the request all carry the same `trace_id`. [Test](tests/traces-a-request.yaml)
2. Call `curl localhost:8846/v1/payments`. The response is a 402, and the error `ERR_PAYMENT_DECLINED` is recorded as `error.type` on the handler's span and on the request's span, whose `telo.span.outcome` is `rejected`. [Test](tests/records-an-error-on-its-span.yaml)

Both tests run with no collector.

## How it works

The Application declares what receives records. `logging.sinks` lists a console sink writing to stdout. `tracing.sinks` lists the built-in `Telo.LogTraceSink`, which writes each finished span as a log record through the same pipeline. Tracing is off until a trace sink is listed, and listing one is all it takes: every dispatch is a span, and every log record written inside one carries its trace id.

A request to `/v1/orders` opens a span for the request, and the route's handler sequence a child span. Its step calls `Log.emit`, which writes a log record stamped with the current trace id and has a span of its own. `/v1/payments` runs a sequence that logs a warning and then throws `ERR_PAYMENT_DECLINED`. The route's `catches` turns it into the 402, and the failure stays on the spans as `error.type`.

A second trace sink, `Otlp.TraceSink`, is listed with `when: variables.otlpEndpoint != ''`. The variable reads `OTLP_ENDPOINT` and defaults to empty, so the sink is not attached and nothing else has to run.

## Change it

- Point `OTLP_ENDPOINT` at a local collector, for example `OTLP_ENDPOINT=http://localhost:4318 telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/observability/telo.yaml`, call the routes and find the same trace there, with the same trace id.
- Raise the log level with `logging: { level: debug }` and see what else the runtime reports.
- Mark a value from the call on its span with `x-telo-span-attribute` in a contract, so a trace shows an order id.

---
slug: /build/logging
description: "Every Telo application logs with no configuration. Set the level, keep secrets out, choose sinks and their durability, redact, sample, log from a controller and ship records to OTLP."
---

# Logging

The first time you run an application, it talks:

```
{"time":"2026-11-01T10:23:55.441382917Z","level":"INFO","severity":9,"msg":"Listening","resource":{"kind":"HttpServer.Server","name":"server","id":"HttpServer.Server.server"},"attributes":{"server.address":"0.0.0.0","server.port":8080,"url.full":"http://localhost:8080","url.scheme":"http"},"event_name":"http.server.started"}
```

Nothing in your manifest asked for that. Telo emits **structured log records**,
not text lines. Every record carries a timestamp, a severity, a message,
structured attributes, the resource that produced it, and, when it was emitted
inside a dispatch, the trace and span it belongs to. All of that is attached
automatically; a controller just calls `ctx.log`. Because the JSON form has
fields rather than a formatted string, nothing has to be parsed back out.

The `resource` names its emitter by the kind's own module name,
`HttpServer.Server`, not by the alias your manifest imported it under
(`Http.Server`). Logging is configured entirely from the manifest.

## Zero configuration

There is no logging to switch on. An application with no `logging:` block
behaves exactly as if a single console sink were declared, and the format
follows where the output is going.

**On a terminal**, human-readable, aligned, coloured:

```
10:24:27.961  INFO   HttpServer.Server.server  Listening  server.address=0.0.0.0  server.port=8080  url.scheme=http  url.full=http://localhost:8080
```

**Piped or redirected**, one JSON object per line, ready for whatever collects
it (the line at the top of this page).

The console sink writes to **standard error** unless it sets
`destination: stdout`, and the choice of format follows that stream, so a
container without a TTY emits JSON lines on stderr while `Console.writeLine`
output stays on stdout. Same records, two encodings. You do not configure the
switch: `telo ./telo.yaml` reads well by hand and
`telo ./telo.yaml 2> app.log` produces something machine-readable.

## Setting a level

One field on the application:

```yaml
kind: Telo.Application
metadata:
  name: GreetingApi
logging:
  level: warn
```

Six levels are nameable: `trace`, `debug`, `info` (the default), `warn`, `error`,
`fatal`. At `warn` the listening line above disappears, because it is an `info`
record: the app runs identically and simply says less. This is worth reaching for
in a test that stands a server up, where most of the output is request logs it
does not care about.

`fatal` does **not** exit the process. Severity is a data field, never control
flow. It does trigger an immediate flush, so a fatal record is durable on the
console and file sinks by the time the call returns.

### Reading the level from the environment

The level is an ordinary field, so it takes an expression like any other. Declare
a variable and reference it. This is the only supported path, and it keeps the
value visible to `telo check` and to the editor:

```yaml
variables:
  logLevel:
    env: LOG_LEVEL
    type: string
    default: info
logging:
  level: !cel "variables.logLevel"
```

`LOG_LEVEL=debug telo ./telo.yaml` for a noisy local run, the default in
production, and no separate logging configuration file in either case.

## Redaction

Values bound to `secrets:` are redacted automatically, with no configuration:
the promise [Configuring an application](./configuration.md) makes when it tells
you to put sensitive values there. So
is any value whose type declares a sensitive member — a `Telo.Url` holding a
password is written as `[redacted]` in every log record, trace and span attribute,
and in an error message quoting a value it refuses, wherever it was built and
whichever module logs it, while its `host` is not. A URL read at load (a resource's
configuration, an environment variable, a need's fulfilment, an import's variable,
or one nested inside any of these) also redacts its password and its text where they
are logged as plain strings; a URL built per call does not, so log the URL rather
than text you derive from it. Beyond that, name paths explicitly:

```yaml
logging:
  redact:
    paths:
      - request.headers.authorization
      - items[*].tokens[*].value
    censor: "[redacted]"
```

Paths support dot notation, bracket notation (`a["b-c"]`), and wildcards —
including more than one per path. The key is always preserved and only the value
replaced, so a reader can still tell the field was present.

One distinction that catches people: **what you deliberately print is not a log
record.** `Console.writeLine` writes to standard output, so a secret you
interpolate into it yourself is printed exactly as written. Redaction governs the
log pipeline, not your own output.

Redaction runs before serialization and before any sink sees the record. Bad
paths are caught by `telo check`, not at runtime.

Request and response headers are **not** captured by default; capturing them
requires configuration naming the headers.

## One record per request, message or tick

A request, a queued message, a scheduler tick, an MCP call or a desktop action is one **unit of work**. Two things follow, with tracing off as much as on, and with nothing to declare:

- Every line logged while it is handled carries `telo.unit.id` — the transport's, your handlers' and your imported libraries' — so one search shows everything that one request did.
- When it ends, the transport writes **one completion record** saying what happened: what was asked, how it ended (`telo.unit.outcome`: `ok`, `rejected`, `failed`, `cancelled`, `parked`), how long it took (`telo.unit.duration`, seconds) and, on a failure, the error.

```json
{"level":"ERROR","msg":"Request completed","event_name":"http.server.request","attributes":{"http.request.method":"POST","http.route":"/checkout","http.response.status_code":500,"user.id":"user_456","telo.unit.id":"3f9a1c0e5b7d2a69","telo.unit.outcome":"failed","telo.unit.duration":0.214,"error.type":"TypeError"},"err":{"type":"ERR_EXECUTION_FAILED","message":"Cannot read properties of undefined (reading 'amount')","cause":{"type":"TypeError","message":"Cannot read properties of undefined (reading 'amount')"}}}
```

`error.type` names the cause, while `err` is the runtime's wrap of an uncoded failure, with the trace through your manifest and the original as its `cause`. A handler's error is printed here, once.

A request is recorded whatever happens to it. A message or a tick is recorded when it fails or is retried; a successful one is at `debug`, so an idle worker does not fill the log. See each transport's documentation for its messages, levels and attributes.

Add your own fields to the record with [`Log.setUnitAttributes`](../../modules/log/docs/unit-attributes.md):

```yaml
- name: identify
  invoke: !ref Log.setUnitAttributes
  inputs: { attributes: { user.id: !cel "inputs.userId" } }
```

The record is judged as any log call of whoever receives the work: the `logging.level` of the module that declares the server, worker or schedule, then redaction, sampling and each sink's `level`. Work you start and do not wait for, a loop that keeps running and a durable workflow's body belong to no request: their lines carry no `telo.unit.id`.

## Choosing where records go

`logging.sinks` is a list. Each entry is either an inline definition or a `!ref`
to a sink declared elsewhere — the same ref-or-inline shape used everywhere else
a resource is accepted.

```yaml
logging:
  level: info
  sinks:
    - kind: Telo.ConsoleSink
      encoding: auto          # auto | pretty | json
      color: auto             # auto | always | never
    - kind: Telo.FileSink
      destination: /var/log/my-app.jsonl
      level: warn             # this sink only
      on_full: drop_new       # drop_new | drop_old
```

`Telo.ConsoleSink` and `Telo.FileSink` are kernel built-ins — no import needed.

To attach a sink only under a condition, write the entry as `{ sink, when }`. The
condition is resolved once at startup, with `variables`, `secrets`, `ports` and
`needs` in scope; `false` leaves the sink unattached:

```yaml
logging:
  sinks:
    - kind: Telo.ConsoleSink
    - sink:
        kind: Telo.FileSink
        destination: /var/log/my-app-audit.jsonl
      when: !cel "variables.audit"
```

Only the sinks the list names receive records. A sink declared anywhere else — on
its own at the top level, or inside an imported library — receives nothing, and
`telo check` warns `SINK_UNATTACHED` at it. When no listed sink is attached, the
runtime falls back to the single console sink, as if `sinks:` were omitted.

A sink's `level` filters at fan-out, after the record exists. The level that
decides whether a record is *created* is the most verbose level across all
enabled sinks, so "everything to the audit file, warnings only to the console"
works: the record is built once and offered to each sink.

`encoding: auto` is decided per sink destination, not per process — a console
sink on `stdout` and another on `stderr` can resolve differently.

### Colour from the environment

`color: auto` (the default) consults the environment, in this order:
`NO_COLOR` → `FORCE_COLOR` → `CLICOLOR_FORCE` → `CLICOLOR` → `TERM` →
`isatty()`. `always` and `never` override all of it.

The Telo CLI honours **`CLICOLOR_FORCE`** directly — it is the convention with
the widest native reach across ecosystems, so one variable serves a Rust, Go or
Node workload alike. Node's own colour libraries (`supports-color`, and therefore
chalk) read `FORCE_COLOR` and ignore it, so the CLI bridges the two for its own
ecosystem: on start, before any library has computed a colour level, it sets
`FORCE_COLOR` when `CLICOLOR_FORCE` is present and `FORCE_COLOR` is not.

An existing `FORCE_COLOR` is never overwritten, which is what lets
`FORCE_COLOR=0` alongside `CLICOLOR_FORCE=1` mean "off for Node, forced for
everything else".

### Buffered sinks and durability

Asynchronous sinks are bounded. `on_full` states what happens when the buffer
saturates:

| Value | Behaviour |
|---|---|
| `drop_new` (default) | Drop the incoming record. |
| `drop_old` | Ring buffer — evict the oldest. |
| `block` | Suspend the producer until the buffer drains. |

**`block` is rejected at load on Node.js.** Blocking the producer on a
single-threaded event loop also suspends the writer, so it would deadlock rather
than provide durability. Telo fails with a diagnostic naming the sink instead of
silently giving you `drop_new` — the opposite of the guarantee you asked for.

Every drop is counted. When drops stop, one `warn` record reports the count and
the cause; nothing is ever discarded silently. A sink that stays unreachable is
reported again only after new records are written to it, so an outage writes no
warning a second into your other logs.

## Raising verbosity for one dependency

Attach the override to the **import**, not to a name:

```yaml
logging:
  level: info          # app-wide default
imports:
  Db:
    source: oci://ghcr.io/telorun/sql@<version>
    logging:
      level: debug     # this import's subtree only
  Api:
    source: ./api
```

Config cascades and can be narrowed at each hop, so raising `Api` lifts
everything beneath it without editing `Api`'s manifest.

Overrides attach to imports because module names are not unique —
`ghcr.io/telorun/sql` and `ghcr.io/acme/sql` are both named `sql`, and the same module imported twice is two
subsystems sharing one name. Import aliases are already unique.

Every record carries the `scope` that selected its threshold, so the path on a
log line is exactly the path you write to change that instance's level:

```json
{ "level": "DEBUG", "msg": "query", "module": "sql", "scope": "Api.Db" }
```

Imports may set `level`, `redact`, and `sampling`. They may **not** declare
`sinks` — sinks are process-level I/O owned by the root Application, and a
library opening a log file on its importer's behalf would be a side effect
nobody authorized.

A server's request records follow the module that **declares** the server, not
the module its kind comes from: a server your application declares follows the
root's `logging.level`, and a level on the `Http` import does not quiet it. To
quiet one mount, give the mount entry its own `logging.level`:

```yaml
mounts:
  - path: /health
    mount: !ref health
    logging:
      level: warn   # a healthy poll leaves no record; a 5xx still does
```

## Sampling

Off by default. When enabled, a repeated message throttles within each window:

```yaml
logging:
  sampling:
    first: 100        # emit the first 100 per window
    thereafter: 100   # then every 100th
    tick: 1s
```

Records at `error` and above are never sampled by default. Operating guidance (level from an env var, OTLP) is in [Running in production](../deploy/production.md#logs-and-traces). Sampled records are
counted like any other drop.

## Emitting from a controller

```ts
ctx.log.info("listening", { "net.host.port": 8080 });
ctx.log.error("upstream failed", { "http.response.status_code": 502 }, { error: err });
```

### What an error record shows

A failure logged with `{ error: err }` shows the path it took through the
manifest, not the code that ran it. Each resource it passed through is a frame,
innermost first, with the manifest pointer of the call (`#/steps/1`) and its
line and column where the file position is known:

```
12:34:56.789  ERROR  HttpServer.Server.server  UNIQUE constraint failed: users.email
  ERR_EXECUTION_FAILED: UNIQUE constraint failed: users.email
    at SQL.Command.insertUser (users/telo.yaml:58:1)
    at Telo.Sequence.createUser#/steps/1 (users/telo.yaml:40:5)
    at HttpServer.Api.api#/routes/0/handler (telo.yaml:18:19)
  caused by SQLITE_CONSTRAINT_UNIQUE: UNIQUE constraint failed: users.email
```

In the `json` encoding the record's `err` carries `stack` (these lines, files
relative to the entry module's directory), `frames` (each frame with its module's
full source), `dropped_frames_count` when a trace past 64 frames was cut, and
`cause`. The `pretty` encoding shows files relative to the working directory so a
terminal can open them. A resource generated from a template or a `base:` parent
is named without a position. A `throw` inside a `catch:` starts its own trace and
keeps the caught failure's under its `cause`.

The JavaScript stack is written as `host_stack` only for a failure with no code:
a `TypeError` in a controller, a library's exception, `ERR_FATAL`. Such a failure
is logged as `ERR_EXECUTION_FAILED` carrying the trace, and its `cause` holds the
host stack. A coded failure carries none, and there is no switch.

Guard an expensive call so its arguments are never evaluated:

```ts
if (ctx.log.enabled(SEVERITY.debug)) {
  ctx.log.debug("state", { snapshot: expensiveToRender() });
}
```

**When to guard.** The standard library follows one rule: *guard a `debug` call
when it sits on a per-operation path **and** builds arguments.* A call that
passes no attributes allocates nothing, so a guard there only adds a second
threshold check; a per-request or per-statement call that builds an attribute
object allocates on every operation whether or not anything is listening. A
lifecycle event that happens once per connection or per token refresh is not a
per-operation path and needs no guard.

### Choosing a level

The standard library's convention, worth following in a third-party module:

| Level | For |
|---|---|
| `info` | Something a default-configured operator needs: a schema migration, a token refresh, an at-most-once replay that suppressed a body, metered usage. |
| `debug` | The routine per-operation outcome — a cache hit, an allowed request, a statement, a lease acquire/release. |
| `warn` | Degraded but continuing: a swallowed failure, a fail-closed default, an infrastructure write that failed. |
| `error` | A failure the caller cannot see, or an invariant break that must outlive the caller's error handling. |

The load test for `info` is the one worth applying deliberately: **if the record
scales with request volume, it belongs at `debug`.** Sampling is off by default,
so nothing bounds an `info` on a hot path — a rate limiter logging every
rejection at `info` turns the log into the amplifier the limiter exists to
prevent.

The deliberate exception is an **access log**, where the record *is* the primary
artifact rather than a decision taken inside one. `Http.Server` writes a record
per request at `info` for that reason (an error response at `error`), and it is
switched off by the level of the module that declares the server, or per mount.
The distinction is whether the record describes the operation itself or
something the operation decided along the way.

Bind attributes once with `ctx.log.with({ component: "db" })` — record
attributes win over bound ones.

### Attribute keys

Follow OpenTelemetry semantic conventions where one exists
(`http.request.method`, `db.query.text`, `file.path`, `process.exit.code`).

Two rules keep that honest:

- **Use OpenTelemetry's name whenever OpenTelemetry names the concept — and its
  unit with it.** This holds regardless of which signal the convention was
  written for: metric names and attribute keys are separate namespaces, so
  `db.client.operation.duration` on a record is fine. What is *not* fine is that
  name carrying a different magnitude. OTel durations are **seconds, as a
  double**, so a millisecond value under one of those names is wrong by 1000×
  to every consumer that knows the convention.
- **Never put a unit in a key.** The unit belongs to the convention, which is
  why it is `…request.duration`, not `…request.duration_ms`. A `_ms` suffix is a
  sign the name is invented.
- **Never invent a key inside a namespace OpenTelemetry owns.** Where OTel names
  nothing — `ai.agent.steps`, `sql.migration.name`, `httpserver.access.stage`,
  `cache.key` — use the module's own prefix rather than borrowing `gen_ai.*`,
  `db.*` or `http.*` for something they do not define.
- **Don't reuse a convention whose meaning you cannot honour.** `url.full` means
  the absolute URL; publishing a query-stripped value under it hands a consumer
  something that silently differs from the request made. Use the attributes that
  are accurate (`server.address`, `url.path`), or a module-scoped key.

The `telo.*` namespace is reserved for the runtime.

### Naming an event

A record's **message is prose and nothing should ever match on it** — it is the
one field that differs between a Node or Rust implementation of the same
kind, because it usually comes from whatever library is underneath.

When a record represents a *class* of event rather than a one-off line, name it
with `eventName`. That is the stable key a consumer, a test, or a dashboard
keys on, and it is what lets two implementations of one kind be read by the
same consumer:

```ts
ctx.log.info("Listening", attributes, { eventName: "http.server.started" });
```

`Http.Server` is the worked example — `http.server.started`,
`http.server.request`, `http.server.request.started`, `http.server.stopped`.
A second implementation of that kind emits the same four names with the same
attributes from its own framework's middleware, and every message string may
differ without any consumer noticing.

A controller emits diagnostics only through `ctx.log`. Writing to stdout as
*data* — what the `Console` module does — is a separate concern and is
unaffected.

## Shipping records elsewhere

Any module can publish a sink. The `otlp` module exports records to an OpenTelemetry
collector:

```yaml
imports:
  Otlp: oci://ghcr.io/telorun/otlp@<version>
secrets:
  collectorToken:
    env: OTLP_TOKEN
    type: string
logging:
  sinks:
    - kind: Telo.ConsoleSink
    - !ref shipped
---
kind: Otlp.Sink
metadata:
  name: shipped
endpoint: https://collector.example.com/v1/logs
headers:
  authorization: !cel "'Bearer ' + secrets.collectorToken"
```

**A reader that goes away never ends the application.** When whoever reads its stderr
or stdout closes the pipe (`telo run ./telo.yaml | head`), the run goes on to its own
end and status. The log lines a console sink could not write are counted in
`telo.log.dropped` and `telo.sink.dropped`, and the first loss on stdout writes one
`warn` record, `telo.stdout.reader_gone`, to the sinks still being read.

An OTLP sink cannot be flushed synchronously — delivery is a network round-trip.
A `fatal` record's flush is initiated but not awaited, so records held only there
may be lost if the process dies immediately after. Use a file sink when you need
audit durability. It writes a `fatal` record before the logging call returns, and
every other record at its next flush, at most `flush_interval` later (`1s` by
default), so a process killed with `SIGKILL` can lose up to that much of them. An
orderly shutdown loses nothing. Lower `flush_interval` to narrow the window.

## Reference

The normative contract is [`kernel/specs/logging.md`](../../kernel/specs/logging.md).
It defines the record model, the severity scale, sink behaviour, the encodings,
and the conformance vectors every Telo runtime must pass.

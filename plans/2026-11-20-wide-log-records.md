---
status: done
priority: medium
depends-on: []
packages: [kernel, sdk, modules/http-server, modules/http-dispatch, modules/queue, modules/broadcast, modules/scheduler, modules/mcp-server, modules/desktop, modules/log, modules/ndjson-codec, modules/sse-codec, modules/sql, modules/playwright, docs]
refinement: ready
---

# One completion record per unit of work, and an id on every line of it

## Problem

Every `ctx.log` call becomes its own record on every sink. A single HTTP request writes `http.server.request.started`, whatever the handlers and imported libraries log, and `http.server.request` at the end — several lines, interleaved with every other request in flight. With tracing off (the default) nothing on those lines says which request they belong to, so they cannot even be grouped after the fact. The question an operator actually asks — "show me the failed checkouts for this user, with the payment provider's error" — needs one record per request holding everything that request learned, with the user on it.

Inbound transports handle units of work (`Http.Server` a request, the queue `Worker` and `Drain` and the broadcast `Subscription` a message, `scheduler` a tick, `mcp-server` stdio a request, `desktop` an action), but the logging pipeline knows nothing of them. Tracing knows some of them: `Http.Server`, the queue and the `Subscription` open a span per unit by hand, while `scheduler`, `mcp-server` stdio and `desktop` open none, against the tracing spec's own rule. A queue attempt that fails and will be retried logs nothing at all. A separate logging call would make every transport author run two lifecycles that can disagree.

## Constraints

None.

## Surface

**Added**

- `telo.unit.id` — attribute of a record that belongs to a unit of work: 16 lowercase hex characters, equal to the unit's `span_id` when the unit is traced.
- `telo.unit.outcome` — attribute of a completion record: `ok`, `rejected`, `failed`, `cancelled` or `parked`.
- `telo.unit.duration` — attribute of a completion record: seconds, as a double.
- `scheduler.tick`, `queue.delivery`, `broadcast.delivery`, `broadcast.gap`, `mcp.server.operation`, `desktop.action` — the `event_name`s of the completion records of those transports.
- `telo.queue.delivery.disposition` — attribute of a `queue.delivery` record and its span: `completed`, `deferred`, `retried`, `dying` or `dead`, what the store confirmed became of the message; absent when the delivery settled nothing.
- `http.server.request.failed_after_close` — the `event_name` of the `error` record for a failure raised after the request's completion record was written.
- `Log.SetUnitAttributes` and its ready-made instance `Log.setUnitAttributes` — input `attributes` (typed as `Log.Emit`'s), output `{}`: adds attributes to the completion record and the span of the current unit of work.
- `ctx.openUnit({ ref, label, attributes?, cancellation?, inbound? })` — opens a unit of work on a fresh root; returns a promise of `{ context, settle(outcome, { attributes?, error?, completionRecord }) }`. `completionRecord` is `{ severity, message, eventName }`, or `null` when the transport's own level setting quiets it.
- `ctx.setUnitAttributes(context, attributes)` — merges attributes into the unit the context carries.
- `ctx.bindStream(context, stream)` — the stream, each pull and its early end run with `context` ambient; it can be ended early, never thrown into.
- `context` — an option on the SDK's logging calls, beside `eventName`, naming the invocation context a record belongs to: its `telo.unit.id`, `trace_id` and `span_id` are all read from it.
- `unit` — a member of the invocation context (SDK and wire): the unit's identity, inherited by every derived context.
- `telo.stdout.reader_gone` — the `event_name` of the one `warn` record saying that nothing reads the application's stdout any more.
- `unclaimed` — an option of the request scope's `reject(error, { unclaimed: true })`: nothing had a deliberate answer for the reported error, so the request's record is `error` whatever the status.
- `outcomeOf(thrown)` — an SDK function: the outcome a thrown value means.
- `Unit.Open`, `Unit.Settle`, `Unit.SetAttributes` — controller-protocol messages within `telo-11`.
- `mcp.method.name`, `gen_ai.tool.name`, `gen_ai.prompt.name` — attributes of an `mcp-server` stdio unit and of the `http.server.request` an `Mcp.HttpEndpoint` call arrives in: the first for a served method, the last two when the name matched a declared entry; `error.type: tool_error` — when the tool answered `isError: true`.
- Unit spans `<schedule> tick`, `<tray> click`, `<tray> menu item <n>`, and for `mcp-server` stdio the method plus the matched tool or prompt name.

**Changed**

- `http.server.request` — carries the unit's attributes, `telo.unit.*`, `error.type` and the deciding error; also written for an aborted request (`info`, "Request aborted", `telo.cancellation.reason`).
- "Tick failed", "Action failed", the queue's dead-letter, failed-`onDead` and unexpected-delivery records, the broadcast's delivery-failure and failed-`onGap` records — become the completion records above, with their `event_name` and the failure as the record's error instead of inside its message.
- A failed queue attempt that will be retried — writes a `warn` completion record; today it writes nothing.
- `Log.Write` — gains optional `context` and `eventName`; `Meter.Record` gains optional `context`. A message's unit and span ids come from its `context`, and one without it belongs to no call.
- `ctx.rootContext()`, `ctx.runDetached` — also shed `unit`, as they shed `zones`.
- A cancellation token's `signal` — aborts with the `ERR_INVOKE_CANCELLED` error instead of the bare reason string.
- `Ndjson.Encoder`, `Sse.Encoder` — write no `error` record once their own call is cancelled; a cancellation that reached them from elsewhere still writes it.
- `dispatchReturns` (`http-dispatch`) — takes the request's invocation context and hands it to the encoder it calls.
- `ResponseSink.stream` (`http-dispatch`) — loses its `onError` parameter.
- `Http.Api.streamFailed` — the event of an `Http.Api` route's failed stream: emitted where the handler's stream throws, so also behind an SSE or NDJSON encoder, or where an encoder's output does, and no longer when a client leaves.
- Span ids — minted from one process-wide counter, so two kernels in one process never export equal ids.
- A unit's span — carries the attributes as its completion record has them, redacted the same way, not only by the value rule.
- Queue and broadcast span outcome — `rejected` for a coded failure instead of `failed`; a failed queue span carries `error.type`.
- `error.type` on dispatch spans, the application span, `telo.dispatch.duration` and `telo.retry.withheld` — names the failure beneath an `ERR_EXECUTION_FAILED` wrap; today every dispatch above the failing one says `ERR_EXECUTION_FAILED`.
- `Mcp.StdioServer` at the end of stdin — answers the requests it has read for up to one second before it closes and lets the application exit with code 0; today it drops them. A failing stdout closes it at once instead of ending the process with an uncaught error.
- `telo run` and a child application after a closed stdout or stderr — run on to the application's own end and status, what is written there lost and a console sink's lost records counted; today they crash with an uncaught `EPIPE`, exit 1, teardown skipped.
- `telo.sink.dropped` — also counts log records a sink lost by throwing or by a failed write to a closed stream; today neither is counted.
- `telo.log.dropped` — a sink that stays down is reported once per run of lost records, no longer every second.
- Broadcast span `<subscription> error` — a child of its delivery's span instead of a root.

**Removed**

- `http.server.request.duration`, `httpserver.request_id` — from the HTTP request records; `telo.unit.duration` and `telo.unit.id` replace them.
- `telo.broadcast.error.code` — from the broadcast's delivery-failure and failed-`onGap` records; `error.type` replaces it.
- `http.server.request.span_failed` — the `event_name`; a settle never rejects because of telemetry.
- The HTTP server's separate records of an unclaimed or uncoded failure and of a reply stream that failed after its headers — the completion record carries the error. Only an error raised after the request's record was written has a record of its own.

## Vocabulary

None.

## Impact

- **Performance** — per unit, one id and one bounded attribute map with a redaction pass, also with tracing off; per record, one more attribute; per chunk of a streamed reply, one re-entry of its context.
- **Complexity** — one open/settle pair in six transports, replacing the hand-written span and completion log of three; each keeps its own outcome and severity rules. One more context member shed at two sites, three protocol messages, and a stream binding, one option on `reject`, and the watch on a streamed reply moved ahead of its encoder. No buffering, timer or setting.

## Solution

**Units.** A unit of work is one piece of work an inbound transport receives: a request, a message, a tick, an action. `ctx.openUnit` opens it and its `settle` ends it. The transport states one set of facts once (start, identity, upstream trace, outcome, attributes, error) and the kernel feeds them to both signals: the unit's span while tracing is on, and the transport's completion record. The label is low-cardinality and is the span's name.

**The completion record.** The settle writes the transport's own completion record — `http.server.request` for a request — in place of the record the transport logs today, never beside it. Its severity, message and event name are the transport's. Its attributes are the opening ones, then those set during the unit, then the settle's, later wins; the kernel then writes `telo.unit.id`, `telo.unit.outcome`, `telo.unit.duration`, `error.type` on a `rejected` or `failed` unit (the settle's own value, else the code or class name of the deciding error, read through the kernel's `ERR_EXECUTION_FAILED` wrap to the failure it carries, by the SDK's `errorTypeOf`, as on every dispatch span) and, when the unit's own cancellation fired, `telo.cancellation.reason` on a `cancelled` one. The settle's `error` is the record's `error` as given, so an uncoded failure's `err` is the wrap with its frames and the original is its `cause`. The span carries the same attributes except `telo.unit.*`, which its own fields already say.

The record is judged as any log call of the opening instance is: the threshold of the module that declares it, redaction, sampling, then each sink's `level`. A server the root declares follows the root's `logging.level`, and a mount's `logging.level` stays the transport's own gate, below which it passes `completionRecord: null`. The option is required, so a transport that forgets it does not build.

**Ordinary records.** They are written the moment they are logged, as today, plus `telo.unit.id`. A record logged with a `context` belongs to that context's unit; one logged without belongs to the ambient dispatch, so every controller's `ctx.log` call inside a request gets the id with no change to the controller. That one context decides the unit and the trace and span ids together; a given context without a span yields no trace ids, never the ambient ones. Over the controller protocol the kernel cannot tell which of several concurrent calls wrote a line, so the controller end (the SDK) fills `context` with the call being served and the controller's author does nothing. `Telo.LogTraceSink`'s records state their own span's ids and carry no `telo.unit.id`. A transport passes `context` on every record of its own about a unit (`http.server.request.started`, a lost queue lease).

A stream's body runs under whoever pulls it, so a transport that drains a unit's stream binds it with `ctx.bindStream`; the line saying that a chat stream failed then names its request. A dispatch such a body makes without a context of its own inherits the request's cancellation and trace too. What a call starts and leaves running after it (a loop, a server, a child process) belongs in `ctx.runDetached`, so its later lines name no request; started any other way, they may name the call that started it. The row sweep in `sql` and the journal-expiry loop in `playwright` move there.

**Where the identity rides.** `unit` sits on the invocation context beside `zones` and follows every dispatch made on a context derived from the unit's. A root context (`ctx.rootContext()`, or a cancellation source's) and `ctx.runDetached` carry none, and a service's `run()` starts with none. A dispatch given a context reads `unit` from that context alone; unlike the trace id, it is never filled in from the ambient one. It is present whether or not tracing is on. One process-wide counter mints span and unit ids.

**The call.** `ctx.openUnit` takes no base context: the context it returns is `ctx.rootContext({ cancellation })` plus the unit and, with tracing on, its span. A valid `inbound` `traceparent` parents that span on the upstream one; otherwise it roots a trace. Start time, identity and `cancellation` are taken at the call, before any wait. `settle` is idempotent, writes its record synchronously at the call so a controlled exit sees it, and never rejects because a sink failed. `ctx.openSpan` keeps its shape, `inbound` included.

**Who opens one.** Whoever receives a piece of work and hands it to a handler at a slot marked `trigger.inbound`, its own or that of something mounted on it, MUST open exactly one unit for it, before anything it runs for that piece. When that same piece is already in a unit (`Mcp.HttpEndpoint`, a verifier or a guard serving the request), it opens none; a new message is a new piece even when it was published inside a unit, so an in-memory broadcast delivery has its own. A mount that answers a failure itself MUST report it to the request with the request scope's `reject`, whatever status it sends. It adds `unclaimed: true` when it had no deliberate answer for the error and answered it as it would a crash; a refusal it classifies itself — validation, access, an unknown name, its own status mapping — is claimed, as is an error a `catches:` entry took. `Mcp.HttpEndpoint` does so for every JSON-RPC request it answers with a failure: the original error of a throw, a coded `tool_error` naming the tool for `isError: true`, and its own code, else the JSON-RPC one, for an unknown method or name and invalid params. It sets the `mcp.*` / `gen_ai.*` attributes with `ctx.setUnitAttributes`, unless one POST carries several requests. It marks as unclaimed exactly the throws stdio writes at `error`, `ERR_MCP_RESULT_INVALID` included, by one classification both transports share. On a batch the last report decides the record. Any other kind MAY: an alert dispatcher, a rule evaluator, a workflow resumer and an observable instrument call what they poll for and open none, and a browser session stays an `ctx.openSpan` on a root context. A `Queue.Drain` delivery is a unit of its own, with its own upstream trace; the drain call's own lines belong to its caller's unit. A transport that opens no units writes ordinary records with no id.

**Streamed replies.** `http-dispatch` watches the handler's `output` before it enters the encoder, and the encoder's own output, and reports the reply's first throw, once, as unclaimed, where it is thrown: before the response is torn down, and before an SSE or NDJSON encoder turns it into an error frame and a clean end. So a chat reply whose provider drops is an `error` record though its status is 200 and the client received a well-formed stream. The encoder's own `error` line stays, since it is the only report when a stream is written to a file; it carries the same `telo.unit.id`. An error a handler yields as a value (a turn's closing part) is a delivered answer, and `ok`. An item an SSE or NDJSON encoder itself refuses, a handler's mistake, is on the encoder's `error` line alone, and the request is `ok`. Once the request is cancelled or its connection is gone, a pull's throw is part of the teardown and is not reported; a handler's own throw still is. A cancellation thrown while the request is alive (a replayed journal whose producer was cancelled) is reported like any other error. An encoder is silent by the same test, its own call's context, never by the kind of error thrown.

**Setting attributes.** `ctx.setUnitAttributes`, and `Log.setUnitAttributes` in a manifest, put a business field on the completion record and the span, and on no other line. Each value passes the log redaction of the instance that set it when given; the merged map is then limited and passes the opener's once at the settle, and that one result feeds both the record and the span, `completionRecord: null` included. So a value equal to one of the root's `secrets:`, or at a root `logging.redact` path, is `[redacted]` on both when the root declares the transport. A secret neither instance's module holds, or one inside a longer string, is not covered, as on any log line. `error.type` and every name beginning `telo.` are refused: by the kind's input schema in a manifest, and as `ERR_INVALID_VALUE` from a controller. With no open unit — detached work, a durable workflow's body included, a boot target, a unit already settled, so a broadcast `onError` too — the call does nothing; the subscription's docs say to put such fields on a `Log.emit` there.

**Outcome.** The first rule that matches decides it. Work stopped from outside (peer gone, shutdown, lease lost, message cancelled) with no earlier failure is `cancelled`. Work the transport itself refused or gave up on, by a code or status rather than a throw, or answered with the protocol's own failure flag, is `rejected`, with that code as `error.type`. Something thrown is `outcomeOf(thrown)`: cancellation `cancelled`, suspension `parked`, a coded error `rejected`, anything else `failed`. Otherwise `ok`.

**Severity.** The transport picks it, since only it knows whether an ending is routine. `ok`, `cancelled` and `parked` are `debug` unless the table says otherwise.

| Transport | Unit | Opening attributes | Completion record |
|---|---|---|---|
| `Http.Server` | A request: opened in the first root request hook, settled once at the raw response's `close`, streamed and hijacked replies included. | method, route | `http.server.request`: `error` for a 5xx, a `failed` outcome, or a `rejected` one whose deciding error was reported `unclaimed`, else `info`; a response the client left, with no earlier error, is `info`, `cancelled`, `telo.cancellation.reason: client-disconnect`; a cancellation reported before the close is `info`, `cancelled`, with the error and no reason. Settle adds `http.response.status_code` when headers were sent. A body refusal and an uncoded error answered with a 4xx are `rejected`; a deciding error a `catches:` entry rendered is still the record's `error`. An error raised before the response closed decides the unit even when the response never completed, and the server then settles before it cancels the request: a reply stream whose source fails is `outcomeOf` that error, never a disconnect. "Request aborted" is the message of every response that never completed; outcome and severity say who ended it. `Http.Server` marks as unclaimed what it answers with a 5xx of its own, and a streamed reply's own failure as unclaimed too (see **Streamed replies**). An error reported after the record was written gets one ordinary `error` record, `http.server.request.failed_after_close`, on the unit's `context`, when it is unclaimed or `failed`; a cancellation, a claimed error and a 4xx get none. |
| `Queue.Worker`, `Queue.Drain` | A delivery, `onDead` included, label `<consumer> deliver`, `inbound` the stored carrier. | message id, attempt | `queue.delivery`, by the table below. |
| Broadcast `Subscription` | A delivery, label `<subscription> deliver`; an invalid payload, `<subscription> receive`; a gap with an `onGap` hook, `<subscription> gap`. A gap with no hook stays an ordinary warning. | topic; `telo.broadcast.gap` | `broadcast.delivery` and `broadcast.gap`: `error` on failure. An invalid payload is `rejected` with `ERR_BROADCAST_MESSAGE_INVALID`. A delivery settles before its `onError` runs, on the delivery's context under a child span; a failed `onError` stays an ordinary record. |
| `scheduler` | A due tick, label `<schedule> tick`, opened after the `when` gate and before its `inputs` are evaluated. A skipped tick and an invalid or throwing gate are ordinary records and no unit. | none | `scheduler.tick`: `error` on failure. |
| `mcp-server` stdio | Each JSON-RPC request, `initialize`, lists and unknown methods included; notifications are none. Opened when read, settled when its response is handed to the transport or it is cancelled: by `notifications/cancelled`, by a reused id, by the server stopping, or by the client leaving, which is stdout failing, or stdin having ended with the request still unanswered one second later. Label: the method, plus the tool or prompt name when it matched a declared entry. | `mcp.method.name` for a served method, and `gen_ai.tool.name` / `gen_ai.prompt.name` on a match | `mcp.server.operation`: `ok` at `debug`; `info` and `rejected` for an unknown method, tool, prompt or resource, invalid params, an error a `catches:` entry matched, and a tool answer with `isError: true` (`error.type: tool_error`, no `error`); at `error` a throw nothing matched; `cancelled` at `info` with `telo.cancellation.reason: client-disconnect` when the client left, at `debug` otherwise. |
| `desktop` | A tray click or menu-item choice, label its description. | `desktop.action` | `desktop.action`: `error` on failure. |

| Queue ending | Outcome | Severity | Disposition |
|---|---|---|---|
| Handler returned | `ok` | `debug` | `completed`, or `deferred` when handed back by `defer` |
| Lease lost or not renewable, message cancelled, shutdown | `cancelled` | `debug` | none |
| Attempt failed and will be retried | `outcomeOf` the throw; `rejected` for `ERR_QUEUE_TIMEOUT` | `warn` | `retried` |
| Dead-lettered | that of the failure which ended the message | `warn` | `dead` |
| `onDead` threw or timed out | that of the `onDead` failure | `warn` | `dying` |
| Unexpected delivery error | `outcomeOf` the throw | `error` | none |
| Claimed while stopping and handed back unrun | no unit | ordinary records | none |

The disposition states only what the store confirmed. When the store call fails it is absent, an ordinary record reports the failure, and a message that could not be marked dead has the "will be retried" message.

**Protocol.** `Unit.Open`, `Unit.Settle`, `Unit.SetAttributes`, the context's `unit` and the `context` of `Log.Write` and `Meter.Record` and `Log.Write`'s `eventName` are additive within `telo-11`; §9.1 and §9.5 say where a message's ids come from. `ctx.bindStream` has no message: no carrier exists to exercise one. `Unit.Settle` is accepted only from the opening instance.

**Releases.** The seven modules whose controllers call the new SDK members (`http-server`, `queue`, `broadcast`, `scheduler`, `mcp-server`, `desktop`, `log`) each add a `restrictions:` entry requiring the telo release that ships them, which no floor measurement sees. Every fragment is `Added` but those of `sql`, `playwright`, `ndjson-codec` and `sse-codec`, which are `Fixed`; `http-server`'s states which attributes and records went and what replaces them.

**Documentation.** `kernel/specs/logging.md` gains a "Units of work" section (the id, which unit a record belongs to, the completion record and its attributes) with conformance vectors, and its `telo.unit.*` names. `kernel/specs/tracing.md` gains the unit's span, who must open a unit, the outcome rules and the one id counter. `kernel/specs/controller-protocol.md` gains the messages, and its §8 records as polyglot debt that nothing names the context a `stream` channel's source is pulled under, which its reader must be able to name; `kernel/specs/execution-zones.md` §7 admits a unit's context as a root context and says that a plain root context, a cancellation source's included, carries no unit. The logging spec records as polyglot debt that the Rust SDK has no unit call. `docs/guides/logging.md`, `docs/guides/tracing.md`, the controller-authoring guide (`bindStream` and `runDetached` for anything that outlives its call included) and `docs/authoring-primer.md` follow; so do each touched module's docs (`http-dispatch`'s README and `http-server`'s tracing page state the `reject` rule), `modules/http-server/docs/log-events.md` among them (it and the logging guide stop saying that a level on the `Http` import quiets a server the root declares), and `log`'s description, which says it can also add fields to the current request's or message's own record. The benefits ledger gains one entry under Telo itself: one record per request, and per failed or retried message or tick (a successful one at `debug`), carrying the fields you add, and one id on the lines logged during it, with tracing off. The logging guide says the same.

## Example

A shop API whose checkout calls a payment provider, a receipt queue whose handler fails, and a sync that fails.

```yaml
kind: Telo.Application
metadata: { name: Shop }
imports:
  Http: ../../modules/http-server
  HttpClient: ../../modules/http-client
  Log: ../../modules/log
  Octet: ../../modules/octet-codec
  Queue: ../../modules/queue-sqlite
  Scheduler: ../../modules/scheduler
  SQLite: ../../modules/sqlite
variables:
  paymentUrl: { env: PAYMENT_URL, type: string }
secrets:
  paymentToken: { env: PAYMENT_TOKEN, type: string }
ports: { http: { env: PORT, protocol: http, default: 8080 } }
targets:
  - !ref appSchema
  - !ref server
  - !ref receiptWorker
  - !ref supplierSync
---
kind: SQLite.Connection
metadata: { name: db }
file: ":memory:"
---
kind: Queue.Table
metadata: { name: queueMessages }
table: queue_messages
---
kind: SQLite.Schema
metadata: { name: appSchema }
connection: !ref db
tables: [!ref queueMessages]
---
kind: Queue.Queue
metadata: { name: receipts }
connection: !ref db
schema: !ref appSchema
table: !ref queueMessages
name: receipts
retention: 24h
messageType:
  kind: Telo.JsonSchema
  schema: { type: object, additionalProperties: false, required: [userId], properties: { userId: { type: string } } }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - { path: /, mount: !ref shopApi }
catches:
  - { status: 503, content: { application/json: { body: { error: !cel "error.code" } } } }
---
kind: Http.Api
metadata: { name: shopApi }
routes:
  - request:
      path: /checkout
      method: POST
      schema:
        body: { type: object, properties: { userId: { type: string } }, required: [userId] }
    handler:
      kind: Telo.Sequence
      inputType:
        kind: Telo.JsonSchema
        schema: { type: object, properties: { userId: { type: string } }, required: [userId] }
      steps:
        - name: identify
          invoke: !ref Log.setUnitAttributes
          inputs: { attributes: { user.id: !cel "inputs.userId" } }
        - name: announce
          invoke: !ref Log.emit
          inputs: { level: info, message: charging the customer }
        - name: charge
          invoke:
            kind: HttpClient.Request
            client:
              kind: HttpClient.Client
              baseUrl: !cel "variables.paymentUrl"
              credential: { kind: HttpClient.BearerToken, token: !cel "secrets.paymentToken" }
          inputs: { url: /charges, method: POST, body: { customer: !cel "inputs.userId" } }
        - name: refused
          if: !cel "steps.charge.result.status >= 400"
          then:
            - name: decline
              throw:
                code: ERR_PAYMENT_DECLINED
                message: !interpolate "the payment provider answered ${{ steps.charge.result.status }}"
        - name: receipt
          invoke: { kind: Queue.Enqueue, queue: !ref receipts }
          inputs: { message: { userId: !cel "inputs.userId" } }
    inputs: { userId: !cel "request.body.userId" }
    returns:
      - { status: 201, content: { application/json: { body: { paid: true } } } }
    catches:
      - when: !cel "error.code == 'ERR_PAYMENT_DECLINED'"
        status: 402
        content: { application/json: { body: { error: payment declined } } }
  - request: { path: /export, method: GET }
    handler:
      kind: Telo.Sequence
      steps:
        - name: fetch
          invoke:
            kind: HttpClient.Request
            client: { kind: HttpClient.Client, baseUrl: !cel "variables.paymentUrl" }
          inputs: { url: /export, responseType: stream }
      outputs: { output: !cel "steps.fetch.result.body" }
    returns:
      - { status: 200, mode: stream, content: { application/octet-stream: { encoder: { kind: Octet.Encoder } } } }
---
kind: Queue.Worker
metadata: { name: receiptWorker }
queue: !ref receipts
timeout: 1m
retry: { attempts: 1, initialDelay: 1s }
inputs: { userId: !cel "message.userId" }
invoke:
  kind: Telo.Sequence
  inputType:
    kind: Telo.JsonSchema
    schema: { type: object, properties: { userId: { type: string } }, required: [userId] }
  steps:
    - name: identify
      invoke: !ref Log.setUnitAttributes
      inputs: { attributes: { user.id: !cel "inputs.userId" } }
    - name: send
      throw: { code: ERR_RECEIPT_REFUSED, message: the mail relay refused the receipt }
---
kind: Scheduler.Interval
metadata: { name: supplierSync }
every: 30s
invoke:
  kind: Telo.Sequence
  steps:
    - name: fetch
      throw: { code: ERR_SYNC_FAILED, message: the supplier feed answered 503 }
```

The console at the default `info`, tracing off. One checkout is declined, one succeeds and its receipt fails twice, then the sync fails. Start-up and shutdown lines and an error's stack lines, which this plan does not change, are left out here.

**Before** — nothing ties the lines of a checkout together, the decline's reason and the user are nowhere, and the first failed receipt attempt is silent:

```
12:34:56.752 INFO  Log.Emit.emit  charging the customer
12:34:56.789 INFO  HttpServer.Server.server  Request completed  http.request.method=POST http.route=/checkout http.response.status_code=402 http.server.request.duration=0.041 httpserver.request_id=req-1
12:35:02.110 INFO  Log.Emit.emit  charging the customer
12:35:02.171 INFO  HttpServer.Server.server  Request completed  http.request.method=POST http.route=/checkout http.response.status_code=201 http.server.request.duration=0.066 httpserver.request_id=req-2
12:35:03.205 WARN  Queues.Worker.receiptWorker  Queue.Worker "receiptWorker": message dead-lettered — the mail relay refused the receipt  telo.queue.message.id=0199a1 telo.queue.delivery.attempt=2 error.type=ERR_RECEIPT_REFUSED
12:35:26.004 ERROR Scheduler.Interval.supplierSync  Tick failed
  ERR_SYNC_FAILED: the supplier feed answered 503
```

**After** — one record answers "which checkouts failed for this user, and why"; every other line names its unit:

```
12:34:56.752 INFO  Log.Emit.emit  charging the customer  telo.unit.id=3f9a1c0e5b7d2a64
12:34:56.789 INFO  HttpServer.Server.server  Request completed  http.request.method=POST http.route=/checkout user.id=user_456 http.response.status_code=402 telo.unit.id=3f9a1c0e5b7d2a64 telo.unit.outcome=rejected telo.unit.duration=0.041 error.type=ERR_PAYMENT_DECLINED
  ERR_PAYMENT_DECLINED: the payment provider answered 402
12:35:02.110 INFO  Log.Emit.emit  charging the customer  telo.unit.id=3f9a1c0e5b7d2a65
12:35:02.171 INFO  HttpServer.Server.server  Request completed  http.request.method=POST http.route=/checkout user.id=user_456 http.response.status_code=201 telo.unit.id=3f9a1c0e5b7d2a65 telo.unit.outcome=ok telo.unit.duration=0.066
12:35:02.190 WARN  Queues.Worker.receiptWorker  Attempt failed; it will be retried  telo.queue.message.id=0199a1 telo.queue.delivery.attempt=1 user.id=user_456 telo.queue.delivery.disposition=retried telo.unit.id=3f9a1c0e5b7d2a66 telo.unit.outcome=rejected telo.unit.duration=0.004 error.type=ERR_RECEIPT_REFUSED
  ERR_RECEIPT_REFUSED: the mail relay refused the receipt
12:35:03.205 WARN  Queues.Worker.receiptWorker  Message dead-lettered  telo.queue.message.id=0199a1 telo.queue.delivery.attempt=2 user.id=user_456 telo.queue.delivery.disposition=dead telo.unit.id=3f9a1c0e5b7d2a67 telo.unit.outcome=rejected telo.unit.duration=0.003 error.type=ERR_RECEIPT_REFUSED
  ERR_RECEIPT_REFUSED: the mail relay refused the receipt
12:35:26.004 ERROR Scheduler.Interval.supplierSync  Tick failed  telo.unit.id=3f9a1c0e5b7d2a68 telo.unit.outcome=rejected telo.unit.duration=0.003 error.type=ERR_SYNC_FAILED
  ERR_SYNC_FAILED: the supplier feed answered 503
```

Three requests whose response never completed or closed too early, as a `json` sink writes them (`stack`, `frames` and `host_stack` of an `err` left out).

**Before**, a client leaving mid-request writes nothing, and a provider that drops the `/export` stream halfway writes:

```json
{"time":"2026-12-25T12:36:40.127000000Z","level":"ERROR","severity":17,"msg":"Http.Api stream failed after response headers were flushed","resource":{"kind":"HttpServer.Server","name":"server","id":"HttpServer.Server.server"},"attributes":{"httpserver.request_id":"req-4","method":"GET","mime":"application/octet-stream","path":"/export","status":200},"err":{"type":"ECONNRESET","message":"The socket connection was closed unexpectedly."}}
```

**After**: a client that left while the `Quote` handler shown below (behind `GET /quote`) was still working; the bug that handler then hit; and the dropped stream:

```json
{"time":"2026-12-25T12:36:10.400000000Z","level":"INFO","severity":9,"msg":"Request aborted","resource":{"kind":"HttpServer.Server","name":"server","id":"HttpServer.Server.server"},"attributes":{"http.request.method":"GET","http.route":"/quote","order.id":"ord_881","telo.cancellation.reason":"client-disconnect","telo.unit.duration":5.002,"telo.unit.id":"3f9a1c0e5b7d2a69","telo.unit.outcome":"cancelled"},"event_name":"http.server.request"}
{"time":"2026-12-25T12:36:12.911000000Z","level":"ERROR","severity":17,"msg":"Request failed after its response closed","resource":{"kind":"HttpServer.Server","name":"server","id":"HttpServer.Server.server"},"attributes":{"error.type":"TypeError","telo.unit.id":"3f9a1c0e5b7d2a69"},"err":{"type":"ERR_EXECUTION_FAILED","message":"Cannot read properties of undefined (reading 'amount')","cause":{"type":"TypeError","message":"Cannot read properties of undefined (reading 'amount')"}},"event_name":"http.server.request.failed_after_close"}
{"time":"2026-12-25T12:36:40.127000000Z","level":"ERROR","severity":17,"msg":"Request aborted","resource":{"kind":"HttpServer.Server","name":"server","id":"HttpServer.Server.server"},"attributes":{"error.type":"ECONNRESET","http.request.method":"GET","http.response.status_code":200,"http.route":"/export","telo.unit.duration":2.31,"telo.unit.id":"3f9a1c0e5b7d2a6a","telo.unit.outcome":"failed"},"err":{"type":"ECONNRESET","message":"The socket connection was closed unexpectedly."},"event_name":"http.server.request"}
```

With `Ndjson.Encoder` under `application/x-ndjson` in place of `Octet.Encoder` on `/export`, the encoder ends the reply cleanly with an error frame. **Before**, the request reads as a success:

```json
{"time":"2026-12-25T12:37:02.080000000Z","level":"ERROR","severity":17,"msg":"Upstream failed mid-stream; emitted a terminal error record","resource":{"kind":"NdjsonCodec.Encoder","name":"shopApi_routes_1_returns_0_content_application_x_ndjson_encoder","id":"NdjsonCodec.Encoder.shopApi_routes_1_returns_0_content_application_x_ndjson_encoder"},"err":{"type":"ECONNRESET","message":"The socket connection was closed unexpectedly."}}
{"time":"2026-12-25T12:37:02.081000000Z","level":"INFO","severity":9,"msg":"Request completed","resource":{"kind":"HttpServer.Server","name":"server","id":"HttpServer.Server.server"},"attributes":{"http.request.method":"GET","http.response.status_code":200,"http.route":"/export","http.server.request.duration":0.335763,"httpserver.request_id":"req-5"},"event_name":"http.server.request"}
```

**After**:

```json
{"time":"2026-12-25T12:37:02.080000000Z","level":"ERROR","severity":17,"msg":"Upstream failed mid-stream; emitted a terminal error record","resource":{"kind":"NdjsonCodec.Encoder","name":"shopApi_routes_1_returns_0_content_application_x_ndjson_encoder","id":"NdjsonCodec.Encoder.shopApi_routes_1_returns_0_content_application_x_ndjson_encoder"},"attributes":{"telo.unit.id":"3f9a1c0e5b7d2a6b"},"err":{"type":"ECONNRESET","message":"The socket connection was closed unexpectedly."}}
{"time":"2026-12-25T12:37:02.081000000Z","level":"ERROR","severity":17,"msg":"Request completed","resource":{"kind":"HttpServer.Server","name":"server","id":"HttpServer.Server.server"},"attributes":{"error.type":"ECONNRESET","http.request.method":"GET","http.response.status_code":200,"http.route":"/export","telo.unit.duration":0.335763,"telo.unit.id":"3f9a1c0e5b7d2a6b","telo.unit.outcome":"failed"},"err":{"type":"ECONNRESET","message":"The socket connection was closed unexpectedly."},"event_name":"http.server.request"}
```

A desktop stock tool: an MCP server over stdio and HTTP, a tray menu and a broadcast subscription, logging everything to a file.

```yaml
kind: Telo.Application
metadata: { name: StockDesk }
lang: en
imports:
  Broadcast: ../../modules/broadcast
  Desktop: ../../modules/desktop
  Http: ../../modules/http-server
  Log: ../../modules/log
  Mcp: ../../modules/mcp-server
  Timer: ../../modules/timer
ports: { http: { env: PORT, protocol: http } }
needs:
  desktopHost:
    kind: Telo.DesktopHost
    parameters: { identifier: com.acme.stock, productName: Stock, port: http }
logging:
  level: debug
  sinks:
    - { kind: Telo.FileSink, destination: ./desk.jsonl }
targets:
  - !ref server
  - !ref onStockChanged
  - !ref tray
  - !ref mcpServer
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - { path: /mcp, mount: !ref mcpEndpoint }
---
kind: Mcp.HttpEndpoint
metadata: { name: mcpEndpoint }
serverInfo: { name: stock, version: 1.0.0 }
tools: [!ref StockTools]
---
kind: Broadcast.MemoryChannel
metadata: { name: stockEvents }
name: stock
messageType:
  kind: Telo.JsonSchema
  schema: { type: object, required: [sku], properties: { sku: { type: string } } }
---
kind: Broadcast.Publish
metadata: { name: announce }
channel: !ref stockEvents
---
kind: Broadcast.Subscription
metadata: { name: onStockChanged }
channel: !ref stockEvents
topics: [stock.changed]
buffer: 1
invoke:
  kind: Telo.Sequence
  steps:
    - { name: open, invoke: { kind: Timer.Delay }, inputs: { duration: 200ms } }
    - name: reload
      throw: { code: ERR_CATALOG_LOCKED, message: the catalog file is locked }
onGap:
  invoke: !ref Log.emit
  inputs: { level: warn, message: stock changes were missed }
---
kind: Desktop.TrayIcon
metadata: { name: tray }
host: !ref desktopHost
tooltip: Stock
menu:
  - type: item
    label: Reload all
    action:
      invoke:
        kind: Telo.Sequence
        steps:
          - { name: first, invoke: !ref announce, inputs: { topic: stock.changed, message: { sku: A-1 } } }
          - { name: second, invoke: !ref announce, inputs: { topic: stock.changed, message: { sku: A-2 } } }
          - { name: third, invoke: !ref announce, inputs: { topic: stock.changed, message: { sku: A-3 } } }
  - type: item
    label: Print label
    action:
      invoke:
        kind: Telo.Sequence
        steps:
          - name: print
            throw: { code: ERR_PRINTER_OFFLINE, message: the label printer is offline }
---
kind: Mcp.StdioServer
metadata: { name: mcpServer }
serverInfo: { name: stock, version: 1.0.0 }
tools: [!ref StockTools]
---
kind: Mcp.Tools
metadata: { name: StockTools }
entries:
  - name: look_up_stock
    description: Get the stock level of an item.
    argumentsSchema: { type: object, properties: { sku: { type: string } }, required: [sku] }
    handler: { kind: Telo.Value, value: { known: false } }
    inputs: {}
    result:
      content:
        - { type: text, text: The warehouse does not answer. }
      isError: !cel "!result.known"
```

The user chooses "Reload all", whose three messages overflow a buffer of one, then "Print label"; an MCP client connects over stdio and calls the tool, and another calls it over HTTP, which is stateless and needs no `initialize`. What `./desk.jsonl` holds about how each piece of work ended (an `err`'s `stack`, `frames` and `host_stack` left out), **before**:

```json
{"time":"2026-12-25T12:40:01.304000000Z","level":"ERROR","severity":17,"msg":"Broadcast.Subscription \"onStockChanged\": [ERR_CATALOG_LOCKED] the catalog file is locked","resource":{"kind":"Broadcast.Subscription","name":"onStockChanged","id":"Broadcast.Subscription.onStockChanged"},"attributes":{"telo.broadcast.error.code":"ERR_CATALOG_LOCKED","telo.broadcast.topic":"stock.changed"}}
{"time":"2026-12-25T12:40:07.530000000Z","level":"ERROR","severity":17,"msg":"Action failed","resource":{"kind":"Desktop.TrayIcon","name":"tray","id":"Desktop.TrayIcon.tray"},"attributes":{"desktop.action":"tray menu item 1"},"err":{"type":"ERR_PRINTER_OFFLINE","message":"the label printer is offline"}}
{"time":"2026-12-25T12:40:20.650000000Z","level":"INFO","severity":9,"msg":"Request completed","resource":{"kind":"HttpServer.Server","name":"server","id":"HttpServer.Server.server"},"attributes":{"http.request.method":"POST","http.response.status_code":200,"http.route":"/mcp","http.server.request.duration":0.006,"httpserver.request_id":"req-3"},"event_name":"http.server.request"}
```

**After**:

```json
{"time":"2026-12-25T12:40:01.105000000Z","level":"DEBUG","severity":5,"msg":"Gap handled","resource":{"kind":"Broadcast.Subscription","name":"onStockChanged","id":"Broadcast.Subscription.onStockChanged"},"attributes":{"telo.broadcast.gap":"the buffer of 1 messages overflowed and 2 were dropped","telo.unit.duration":0.001,"telo.unit.id":"71c2e09ab4d6f352","telo.unit.outcome":"ok"},"event_name":"broadcast.gap"}
{"time":"2026-12-25T12:40:01.106000000Z","level":"DEBUG","severity":5,"msg":"Action completed","resource":{"kind":"Desktop.TrayIcon","name":"tray","id":"Desktop.TrayIcon.tray"},"attributes":{"desktop.action":"tray menu item 0","telo.unit.duration":0.004,"telo.unit.id":"71c2e09ab4d6f350","telo.unit.outcome":"ok"},"event_name":"desktop.action"}
{"time":"2026-12-25T12:40:01.304000000Z","level":"ERROR","severity":17,"msg":"Delivery failed","resource":{"kind":"Broadcast.Subscription","name":"onStockChanged","id":"Broadcast.Subscription.onStockChanged"},"attributes":{"error.type":"ERR_CATALOG_LOCKED","telo.broadcast.topic":"stock.changed","telo.unit.duration":0.201,"telo.unit.id":"71c2e09ab4d6f351","telo.unit.outcome":"rejected"},"err":{"type":"ERR_CATALOG_LOCKED","message":"the catalog file is locked"},"event_name":"broadcast.delivery"}
{"time":"2026-12-25T12:40:07.530000000Z","level":"ERROR","severity":17,"msg":"Action failed","resource":{"kind":"Desktop.TrayIcon","name":"tray","id":"Desktop.TrayIcon.tray"},"attributes":{"desktop.action":"tray menu item 1","error.type":"ERR_PRINTER_OFFLINE","telo.unit.duration":0.001,"telo.unit.id":"71c2e09ab4d6f353","telo.unit.outcome":"rejected"},"err":{"type":"ERR_PRINTER_OFFLINE","message":"the label printer is offline"},"event_name":"desktop.action"}
{"time":"2026-12-25T12:40:11.840000000Z","level":"DEBUG","severity":5,"msg":"Request completed","resource":{"kind":"McpServer.StdioServer","name":"mcpServer","id":"McpServer.StdioServer.mcpServer"},"attributes":{"mcp.method.name":"initialize","telo.unit.duration":0.003,"telo.unit.id":"71c2e09ab4d6f354","telo.unit.outcome":"ok"},"event_name":"mcp.server.operation"}
{"time":"2026-12-25T12:40:12.018000000Z","level":"INFO","severity":9,"msg":"Request completed","resource":{"kind":"McpServer.StdioServer","name":"mcpServer","id":"McpServer.StdioServer.mcpServer"},"attributes":{"error.type":"tool_error","gen_ai.tool.name":"look_up_stock","mcp.method.name":"tools/call","telo.unit.duration":0.002,"telo.unit.id":"71c2e09ab4d6f355","telo.unit.outcome":"rejected"},"event_name":"mcp.server.operation"}
{"time":"2026-12-25T12:40:20.650000000Z","level":"INFO","severity":9,"msg":"Request completed","resource":{"kind":"HttpServer.Server","name":"server","id":"HttpServer.Server.server"},"attributes":{"error.type":"tool_error","gen_ai.tool.name":"look_up_stock","http.request.method":"POST","http.response.status_code":200,"http.route":"/mcp","mcp.method.name":"tools/call","telo.unit.duration":0.006,"telo.unit.id":"71c2e09ab4d6f356","telo.unit.outcome":"rejected"},"err":{"type":"tool_error","message":"the tool look_up_stock answered isError"},"event_name":"http.server.request"}
```

With a trace sink listed, the same work as spans, by name, outcome and attributes; each root's `span_id` is its record's `telo.unit.id`. **Before**, the queue's and the broadcast's spans are `failed`, a queue span has no `error.type`, and a tick, a tray choice and a stdio request have only the spans of what they call. **After**:

```
receiptWorker deliver              rejected  telo.queue.message.id=0199a1 telo.queue.delivery.attempt=1 user.id=user_456 telo.queue.delivery.disposition=retried error.type=ERR_RECEIPT_REFUSED
supplierSync tick                  rejected  error.type=ERR_SYNC_FAILED
onStockChanged deliver             rejected  telo.broadcast.topic=stock.changed error.type=ERR_CATALOG_LOCKED
onStockChanged gap                 ok        telo.broadcast.gap="the buffer of 1 messages overflowed and 2 were dropped"
tray menu item 1                   rejected  desktop.action="tray menu item 1" error.type=ERR_PRINTER_OFFLINE
tools/call look_up_stock           rejected  mcp.method.name=tools/call gen_ai.tool.name=look_up_stock error.type=tool_error
```

A reserved name is refused before the app runs:

```yaml
kind: Telo.Application
metadata: { name: Shop }
imports: { Log: ../../modules/log }
targets:
  - { name: tag, invoke: !ref Log.setUnitAttributes, inputs: { attributes: { telo.unit.id: checkout-1 } } }
```

```
$ telo check ./telo.yaml
telo.yaml:5:92  error  Telo.Application/Shop: inputs at 'targets[0].inputs.attributes["telo.unit.id"]' do not satisfy setUnitAttributes's declared inputType: /attributes/telo.unit.id is not allowed here  CONTRACT_INPUTS_MISMATCH

1 error
```

A transport: a listener's controller opens a unit per message, runs the handler, drains the reply it streams, then settles.

```ts
import { outcomeOf, SEVERITY, type InvokeContext, type ResourceContext } from "@telorun/sdk";

interface InboxMessage {
  id: string;
  traceparent: string;
  reply(chunk: Uint8Array): Promise<void>;
}

export async function receive(
  ctx: ResourceContext,
  message: InboxMessage,
  handle: (message: InboxMessage, context: InvokeContext) => Promise<AsyncIterable<Uint8Array>>,
): Promise<void> {
  const cancellation = ctx.createCancellationSource();
  const unit = await ctx.openUnit({
    ref: { kind: "Acme.Listener", name: "inbox" },
    label: "orders.created receive",
    attributes: { "messaging.destination.name": "orders.created" },
    cancellation,
    inbound: { traceparent: message.traceparent },
  });
  ctx.log.debug(
    "Message received",
    { "messaging.message.id": message.id },
    { eventName: "acme.listener.message.received", context: unit.context },
  );
  try {
    const answer = await handle(message, unit.context);
    for await (const chunk of ctx.bindStream(unit.context, answer)) await message.reply(chunk);
    await unit.settle("ok", {
      completionRecord: { severity: SEVERITY.debug, message: "Message handled", eventName: "acme.listener.message" },
    });
  } catch (error) {
    const outcome = outcomeOf(error);
    const broken = outcome === "rejected" || outcome === "failed";
    await unit.settle(outcome, {
      error,
      completionRecord: {
        severity: broken ? SEVERITY.error : SEVERITY.debug,
        message: broken ? "Message failed" : "Message stopped",
        eventName: "acme.listener.message",
      },
    });
  } finally {
    cancellation.dispose();
  }
}
```

A mount that renders its own failures reports each to the request, whose record then says `rejected` or `failed`; a throw it had no answer for is `error` even though the reply is a 200:

```ts
import type { RequestScope } from "@telorun/http-dispatch";

export async function answer<TRequest>(
  scope: RequestScope<TRequest>,
  request: TRequest,
  call: () => Promise<object>,
  renderClaimed: (error: unknown) => object | undefined,
): Promise<object> {
  try {
    return await call();
  } catch (error) {
    const claimed = renderClaimed(error);
    scope.forRequest(request).reject(error, { unclaimed: claimed === undefined });
    return claimed ?? { error: { code: -32603, message: "Internal error" } };
  }
}
```

A handler's controller adding a field. It does not watch its cancellation, so when the client has left and `quote` is undefined, its `TypeError` is the `http.server.request.failed_after_close` record above:

```ts
import type { InvokeContext, ResourceContext } from "@telorun/sdk";

export class Quote {
  constructor(
    private readonly ctx: ResourceContext,
    private readonly fetchQuote: (order: string) => Promise<{ amount: number } | undefined>,
  ) {}

  async invoke(inputs: { order: string }, context: InvokeContext): Promise<{ amount: number }> {
    this.ctx.setUnitAttributes(context, { "order.id": inputs.order });
    const quote = await this.fetchQuote(inputs.order);
    return { amount: quote!.amount };
  }
}
```

Giving it a name the runtime sets, `{ "error.type": "late" }`, throws:

```
ERR_INVALID_VALUE: setUnitAttributes: 'error.type' is set by the runtime and cannot be given
```

The same over the controller protocol:

```json
{"type":"Unit.Open","instance":"listener-1","ref":{"kind":"Acme.Listener","name":"inbox"},"label":"orders.created receive","attributes":{"messaging.destination.name":"orders.created"},"cancellation":{"source":"c-12"},"inbound":{"traceparent":"00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"}}
{"unit":"9c04e1d7a2b35f80","context":{"cancellation":{"source":"c-12"},"unit":"9c04e1d7a2b35f80"}}
{"type":"Log.Write","instance":"listener-1","severity":9,"message":"Order parsed","eventName":"acme.listener.message.parsed","context":{"cancellation":{"source":"c-12"},"unit":"9c04e1d7a2b35f80"}}
{"type":"Meter.Record","instance":"listener-1","instrument":"m1","value":1,"attributes":{"acme.channel":"orders"},"context":{"cancellation":{"source":"c-12"},"unit":"9c04e1d7a2b35f80"}}
{"type":"Unit.SetAttributes","instance":"listener-1","context":{"cancellation":{"source":"c-12"},"unit":"9c04e1d7a2b35f80"},"attributes":{"order.id":"ord_881"}}
{}
{"type":"Unit.Settle","instance":"listener-1","unit":"9c04e1d7a2b35f80","outcome":"rejected","error":{"code":"ERR_ORDER_REJECTED","message":"order total is negative"},"completionRecord":{"severity":17,"message":"Message failed","eventName":"acme.listener.message"}}
{}
```

## Verify

- An SSE and an NDJSON route whose upstream drops mid-body each write one `error` `http.server.request`, 200, "Request completed", with the error, and one encoder `error` line with the same `telo.unit.id`; the client gets a well-formed stream ending in the error frame. An agent's finish line carries that id too; two concurrent streams do not swap ids.
- An Octet route whose upstream drops, and a plain-text route given an item it cannot write, each yield one `error` record with its error and no `client-disconnect`. A stream delivering an error part as a value is `ok`.
- A live request replaying, through SSE, NDJSON or Octet, a journal whose producer was cancelled writes one `info`, `cancelled` record with the `ERR_INVOKE_CANCELLED` error and no `telo.cancellation.reason`; the SSE and NDJSON encoders write their `error` line, also when the replay goes to a file. A client that leaves yields the `info` abort record, plus one `http.server.request.failed_after_close` with the same id only when the handler then throws an uncoded or unclaimed error. A client leaving a healthy `HttpClient`-backed Octet, SSE or NDJSON stream yields one `info` abort record and no `error` line from anything, both while a pull is pending and while the encoder is idle; so does one leaving while a handler collects an `HttpClient` stream. A route's 400, 401 and 403 refusals are `info`.
- An API-key store first used inside a request: a later failing sweep's warning carries no `telo.unit.id`.
- A route that starts a `DurableLocal.Workflow` writes its request's id on its own lines and none on the body's; `Log.setUnitAttributes` in the body raises nothing.
- A message that fails once and is then dead-lettered writes `retried` then `dead`; one whose `onDead` throws writes `dying`; with the store failing at the dead-letter mark, no record says `dead`. A `Queue.Drain`'s four counts equal its records grouped by disposition.
- An application with an observable gauge and an alert dispatcher writes no completion record for either. A tool answering `isError: true` is `rejected`, `tool_error`, at `info`, over stdio and over `Mcp.HttpEndpoint`, and its dispatch span is `ok`.
- Over `Mcp.HttpEndpoint` a tool throwing a `TypeError` writes one `http.server.request`, 200, `error`, `failed`, also under a mount at `level: warn`; a coded throw no entry matches is `rejected` at `error` there too, while a matched one, an unknown tool (`ERR_MCP_UNKNOWN_TOOL`) and `isError: true` are `info`, the same severities as over stdio; a two-request batch with one failure is `rejected` and carries no method or tool name.
- Each of the desk's seven completion records above is written as shown by its own module's tests (`scheduler`, `queue`, `broadcast`, `desktop`, `mcp-server`, `http-server`); the desk is not run as a whole. The shop's request, delivery and tick records and its "charging the customer" lines are the After console above, ids and times aside, with tracing off.
- Two concurrent requests' lines carry two `telo.unit.id`s; a detached task's lines carry none. A line logged during a request is on the console before the request settles; a file sink can lose up to its `flush_interval` to `SIGKILL`.
- `user.id` is on the completion record and the unit's span and on no other line. With the server declared in the root, one of the root's `secrets:` values or `logging.redact` paths set through `Log.setUnitAttributes` is `[redacted]` on the record, the span and the debug wire, also under a quieted mount; so is a library controller's own secret, and an import's `logging.redact` path set by that library's handler.
- With tracing on, a completion record's `telo.unit.id` equals its `span_id`; `http-server` span names and parents are unchanged. An already published `http-server` keeps its parent because `openSpan` still continues an `inbound` carrier: the kernel's `open-span` tests open one under an upstream parent.
- The server prints a handler error once, for an uncoded 500, a coded 500 and a caught 4xx.
- A root `logging.level: warn`, or a mount with `logging.level: warn`, writes nothing for a 200 and one `error` record for a 500.
- A client that disconnects mid-handler yields exactly one `http.server.request`, `info`, `telo.unit.outcome: cancelled`; its span is `cancelled`.
- A message that fails once then succeeds writes one `warn` at `info`, and at `debug` also its success. `Queue.Drain`'s test opens one unit per message, and the kernel's gives every unit an id of its own; a crawl page visit is one such message, so it has exactly one.
- A broadcast failure whose `onError` never returns is on the console at once; the `onError` span is a child of its delivery's.
- With tracing on, `scheduler`, `mcp-server` stdio and `desktop` each export one root span per tick, request or action with its dispatch beneath it; a tick its gate skipped exports none.
- A client that writes a request to an `Mcp.StdioServer` and closes stdin reads the answer of a tool taking 200 ms, and the application exits with code 0, under either isolation; a tool still running one second after stdin ended writes one `cancelled` record at `info`, `client-disconnect`.
- A literal `error.type` or `telo.unit.id` fails `telo check`; the same key from a controller throws `ERR_INVALID_VALUE`; setting attributes with no open unit raises nothing.
- Through a controller over a carrier, two concurrent requests' lines each carry their own unit and span ids though the controller's code passes nothing; a `Log.Write` with no `context` carries neither, and a measurement's exemplar follows its message's `context`.
- With tracing on, a gap raised by an in-memory publish and a lease lost from a renewal timer carry their own unit's `telo.unit.id` and an equal `span_id`; a `telo.span` record carries no `telo.unit.id`.
- A trace carried from one kernel into an `App.Instance` child yields distinct span ids.
- A handler throwing a `TypeError` inside a `Telo.Sequence` behind a route gives `error.type: TypeError` on the handler's span, the Sequence's span, the request's span, its completion record and its `telo.dispatch.duration` points; the record's `err.type` is `ERR_EXECUTION_FAILED` with frames and its `err.cause.type` is `TypeError`.

## Decisions

- **The completion record is the one record per unit; ordinary records are not folded into it.** Folding every line into one wide record would hold a request's lines in memory until it ends: a killed container loses the error lines that explain its death, long requests stay silent on the terminal, and bounding that memory takes parts, a budget, weighted sink buffers and a second sampling model. A per-sink switch for it keeps all of that for a mode few turn on. Stamping the id alone never answers the operator's question in one query. A line logged during the request that neither decided it nor set an attribute is found by `telo.unit.id`.
- **No error count and no first error on the completion record.** The count is a query over the id, and a hoisted error would blame the request for a failure its handler dealt with.
- **A unit is one call for both signals; the span is its tracing half.** A log-only call doubled every transport's lifecycle and left three transports outside the tracing spec's rule; an `openSpan` option would be a mode switch whose name is untrue with tracing off; inferring units from parentless spans would make an agent run on a detached context a unit; a callback form cannot express a request that ends on a socket event. `ctx.rootContext()` has no end to write at and is also a plain fallback context.
- **`openUnit` takes no base.** A boundary that can start under something is not a boundary.
- **`inbound` stays on `openSpan` too.** Removing it would break the upstream trace of every published transport and prevent nothing.
- **A `trigger.inbound` slot is necessary for the obligation, not sufficient.** Its holder must also be handed the piece, since verifiers, normalizers and renderers carry the mark and receive no work. "Work from outside any dispatch" alone would demand a record per metric collection; a list of modules would bind no third party.
- **One attribute map for the record and the span.** A logs-only set existed for the framework's request id and a duration the span already has; `telo.unit.id` and `telo.unit.duration` replace both.
- **The record and the span read one redacted map.** Redacting them apart would export what the log censors; the opener's redaction alone would lose a library's own secret and `logging.redact`, and the setter's alone misses the root's secrets set through `Log`.
- **One context decides a record's unit and span ids.** Falling back to the ambient span would write lines naming two pieces of work.
- **`SetUnitAttributes` lives in `log`.** Its always-present effect is on a log record. A module of its own would be a second import for one job; a kernel built-in would be vocabulary every author carries; `x-telo-span-attribute` promises the resource's own dispatch span.
- **The transport picks the severity.** One derived from the outcome would make every coded 4xx a warning or hide a failed attempt; `info` for every healthy ending would print a line per tick forever.
- **A transport classifies an ending nothing threw; a throw means the same everywhere.** Sending every ending through `outcomeOf` would turn an HTTP 415 into `failed` and has nothing to read for a lapsed lease.
- **An aborted request writes its record.** Otherwise an outage of client timeouts is invisible with tracing off.
- **A broadcast delivery settles before `onError`.** Holding its failure for the hook would hide it behind one that hangs; a root span of its own would put a failure and its handling in two traces. A gap belongs to no delivered message, so it is its own unit.
- **A tick its gate skips is no unit.** Every non-leader replica would emit an empty root span per interval.
- **Carried on the invocation context, beside `zones`.** A parallel ambient store would need its own clearing at every site.
- **The kernel opens no fallback unit.** One at the kernel's dispatch point would split a request into several units (verifiers, policy, handler, catches).
- **The transport binds the stream it drains.** Wrapping every returned stream in the kernel would cost every dispatch and pull a stream under a transaction that has ended; narrowing the promise would leave the only report of a failed chat stream without its request.
- **A root context carries no unit, with no fallback to the ambient one.** A fallback would give work registered during a request that request's id, and would not reach a workflow's body, which is detached.
- **`disposition` is an attribute, not an event name per ending.** Counting deliveries would otherwise need every name.
- **What outlives its call detaches itself; the kernel does not guess.** It cannot tell a lifetime effect from a per-call one. Clearing the context of every `background` timer would strip the id from lease renewals that belong to their call; dropping the id once a unit settled would lose what a cancelled handler logs.
- **An HTTP error after the record was written gets a line of its own.** Settling only once the handler returned would never record a handler that hangs.
- **A mount reports into the request's unit.** A nested unit per JSON-RPC message would give one piece of work two records and two ids, and take a handler's attributes off the request's; reporting nothing would record every failed tool call as a success.
- **A streamed reply is watched before its encoder.** After it, an SSE or NDJSON failure has already become a clean end and reads as a success; waiting for the whole transfer to fail reports it after the record says the client left. Asking encoders to report would be a rule each author can forget, and lowering their own line would silence a failed export to a file.
- **An encoder judges its own call, not the error.** The thrown value alone cannot tell a client that left from a replayed cancellation; staying silent on both would leave a truncated export without a line, and staying silent on neither would write an error for every client that stops a chat.
- **The signal carries the cancellation error.** Guessing a cancellation from the reason's text in `outcomeOf` would misread an unrelated error, and mapping it in `http-client` alone would leave every other user of the signal throwing a string.
- **The mount says whether an error was claimed.** A JSON-RPC failure is a 200, so the server cannot tell; judging by status alone would hide a tool whose database is down under `level: warn`, and a line of the endpoint's own would print the error twice.
- **`isError` is a rejection.** An `ok` outcome would contradict the protocol's own statement that the call failed.
- **A record names its context; no logger hangs off the unit.** Passing the context into the log call is what `slog` and the OTel Logs API do.
- **A reserved name is an error, not a warning.** Dropping it silently hides a field the author expects; a once-per-name warning needs state to say what a throw says for free.

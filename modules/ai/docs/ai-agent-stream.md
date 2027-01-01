---
description: "Ai.AgentStream: a streaming tool-use loop over any Ai.ModelStream. Same config as Ai.Agent, but emits a Stream of Ai.AgentStreamPart records — deltas, tool calls with stable ids, per-call usage, tool results with the tool's own output, every appended message as a record to persist, approval decisions and requests, every subagent's run at any depth, provider state and a terminal finish marked when the step budget ended the run or it stopped to wait for approval — for live SSE, and traces the run."
sidebar_label: Ai.AgentStream
---

# `Ai.AgentStream`

> Examples assume aliases `Ai` (this module), `Http` (`http-server`), and `Sse` (`sse-codec`). Substitute if you import under different names.

`Ai.AgentStream` is the streaming counterpart of [`Ai.Agent`](./ai-agent.md): it stands to `Ai.Agent` as [`Ai.TextStream`](./ai-text-stream.md) stands to [`Ai.Text`](./ai-text.md). Same tool-use loop, same configuration — but instead of returning a buffered object, it forwards the run as a `Stream` on `result.output` (the streaming-Invocable convention), so the assistant's text streams token-by-token and every tool call surfaces the moment it happens.

Its schema is identical to `Ai.Agent` — `model`, `system`, `options`, `maxSteps`, `onMaxSteps`, `conclusionPrompt`, `onToolError`, `maxToolResultBytes`, `maxParallelTools`, `maxBackgroundTasks`, `toolProviders`, `subagents`, `approver`, `resolver`, `textTools` — and tool assembly, dispatch, approval and the recorded conversation are literally shared code, so the two agents never diverge on tool semantics. Only the output shape differs.

## The event stream

`result.output` is a `Stream` of **`Ai.AgentStreamPart`** records — an exported `Telo.JsonSchema`, flat like `Ai.StreamPart`, discriminated by `type`:

| `type`            | Fields                                              | Meaning                                                                 |
| ----------------- | --------------------------------------------------- | ----------------------------------------------------------------------- |
| `text-delta`      | `delta`                                             | A chunk of assistant text.                                              |
| `reasoning-delta` | `delta`                                             | A chunk of the model's reasoning, when the provider exposes it.         |
| `content-part`    | `part`                                              | A completed content part (an image, a citation, …).                    |
| `tool-call-delta` | `toolCallId`, `toolName`, `delta`                   | A fragment of a tool call's arguments, as the model writes them. Advisory — see [Tool-call argument deltas](#tool-call-argument-deltas). |
| `tool-call`       | `toolCall: { id, name, arguments \| argumentsError }`, `origin?` | The model requested a tool. The id is fixed for the rest of the run. `origin: text` on a [text call](#text-tools); `argumentsError` in place of `arguments` on a [call that could not be read](./ai-agent.md#a-call-with-broken-arguments). |
| `provider-state`  | `providerState`                                     | Opaque provider state, forwarded as produced (see below).              |
| `step-finish`     | `model?`, `usage`, `finishReason`                   | One model call ended: the model that answered it (its published id, absent when it publishes none), that call's usage and finish reason. |
| `tool-result`     | `toolResult: { toolCallId, name, content, output?, error?, code?, denied?, origin? }` | A tool the agent executed: `content` is what the model was told, `output` what the tool returned. `error: true` on a failed call, with the failure's `code` when it had one; `denied: true` on a call that was decided against and never ran; `origin: text` on a [text call](#text-tools). |
| `message`         | `message`                                           | A message the run appended to the conversation — see [The `message` part is the record](#the-message-part-is-the-record). |
| `tool-approval-decision` | `approvalDecision: { toolCallId, name, decision, reason? }` | What the agent's approver answered for one call — see [Tool approval](#tool-approval). |
| `tool-approval-request` | `toolCall: { id, name, arguments }`          | A call waiting for a decision; the run ends after these.               |
| `task-finish`     | `task: { id, state, toolCall, content }`            | A background task the run holds ended; the `message` telling the model follows. Its start is the call's own `tool-result` — see [Background tasks](#background-tasks). |
| `task-start`      | `task: { id, state: running, toolCall }`            | Only with the `tasks` input: a new task for the caller to record and run. |
| `task-cancel`     | `taskId`                                            | Only with the `tasks` input: the task the caller is asked to stop.      |
| `subagent-start`  | `subagentRun: { id, name, toolCallId, parentId?, state: running }` | A subagent's run began, before its first model call — see [Subagents](#subagents). |
| `subagent-part`   | `subagentRun`, `subagentPart`                       | One part of that run, as in this table, unchanged.                      |
| `subagent-finish` | `subagentRun: { …, state, error? }`                 | The run ended: `state` is `completed`, `failed` (with `error: { code?, message }`) or `cancelled`. |
| `finish`          | `usage`, `finishReason`, `limit?`, `interrupt?`     | Terminal — the sum of every `step-finish` in the stream, subagents' included; `limit: max-steps` when the step budget ended the run; `interrupt: approval` when it ended with calls waiting for a decision (never both). |

For a run that calls one tool and then answers, the order is:

```
tool-call-delta(id)… · tool-call(id) · step-finish(u1) · message(assistant) · tool-result(id) · message(tool) · text-delta… · step-finish(u2) · message(assistant) · finish(u1+u2)
```

- **Tools run side by side.** The tool calls of one model call run concurrently, up to `maxParallelTools` (default `4`), so their **`tool-result` parts arrive in completion order** — match one to its call by `toolCallId`, never by position. The next model call is still given the results in the order the model asked for them. `maxParallelTools: 1` runs one call at a time, in call order; see [`Ai.Agent` → Tools run side by side](./ai-agent.md#tools-run-side-by-side).

- **`step-finish`** closes each model call when its stream ends and **before** that call's tools run, so a consumer can account for spend call by call — including a run that is cancelled or fails later. A call interrupted by a cancellation before its provider's `finish` reports none; one whose `finish` arrived reports it even when the cancellation lands first.
- **Usage detail.** When the model reports them, a `step-finish` carries that call's `cachedPromptTokens` (the part of `promptTokens` read from a cache), `cacheWritePromptTokens` (the part written to one) and `reasoningTokens` (the part of `completionTokens` spent reasoning), and `finish` carries their sums. Each is absent when the model does not report it — on `finish`, when no call did — and absent is not zero.
- **`finish`** is the only terminator, and its `usage` is the sum of every `step-finish` in the stream, those inside a [`subagent-part`](#subagents) included. It carries `limit: max-steps` when the run ended because `maxSteps` was reached (`onMaxSteps: return` or `conclude`) and no `limit` when the model finished on its own; `finishReason` stays the last model call's own reason.
- **Tool call ids** are assigned by the model and never change: a call's `tool-call-delta` parts (`toolCallId`), its `tool-call` part (`toolCall.id`), a `tool-approval-request` (`toolCall.id`) and a `tool-approval-decision` (`approvalDecision.toolCallId`) about it, the assistant message replayed to the next model call, its `tool-result` (`toolResult.toolCallId`), its tool message and a caller's `approvals` entry all carry the same string. On a resume the ids come from the recorded messages and are never generated again. A whole `tool-call` that arrives with no id gets a generated `call_<uuid>` where it is first seen, unique across calls, runs and processes, so a stored transcript never has two calls under one id.
- The `tool-result` record is an entry of `Ai.Agent`'s `toolResults` plus `output` (see [Tool results](#tool-results)), so a streaming consumer is never a poorer signal than the buffered output.

A consumer that stores the parts types them by reference — `items: !ref Ai.AgentStreamPart` — and `telo check` then reports a misspelled field (`inputs.records[0].usge`) as `CEL_UNKNOWN_FIELD`.

### Text tools

[`textTools`](./ai-agent.md#text-tools) work as for `Ai.Agent` — the block extractor, the ids and the dispatch are shared code. A reply's blocks stream out as `text-delta` parts as the model writes them; nothing runs until the model call has finished, since a block is gathered only once its closing fence arrives and a reply that ends inside one runs none. After the call's `step-finish`, one `tool-call` part with `origin: text` announces each text call of the reply, before any call of it runs, carrying the arguments as evaluated or `argumentsError`. Then comes the assistant `message`, whose `textCalls` holds the same calls; the JSON calls run as above, then each text call in order, each reporting its own `tool-result` with `origin: text` and the call's `block_` id as `toolCallId`; once the reply's text calls have run, one `message` part carries the user message of their `kind: text-tool-result` parts. A text call waiting for a decision is named by a `tool-approval-request` and ends the run, as a JSON call is.

```
text-delta… · step-finish · tool-call(block_…, origin: text) · message(assistant) · tool-result(block_…, origin: text) · message(user: text results) · text-delta… · step-finish · message(assistant) · finish
```

### Tool-call argument deltas

A model that streams a tool call's arguments reports them as `tool-call-delta` parts ahead of the call: each carries the call's `toolCallId`, its `toolName`, and `delta`, the next fragment of the argument text. The fragments of one call, joined in order, are the JSON of its arguments. They let an interface show a call being written — a file's contents arriving, a query taking shape — before the tool runs.

They are **advisory**. The whole `tool-call` always follows, with the parsed `arguments`, and it is the only part a consumer has to handle; a consumer that ignores every `tool-call-delta` loses nothing. Not every model emits them, and the concluding call of `onMaxSteps: conclude` never does. The agent forwards them unchanged; one that names no call id is a broken model contract and rejects the run with `ERR_CONTRACT_VIOLATION`.

### Provider state

A provider that keeps its reasoning server-side reports it as `provider-state` parts. The agent **forwards** each one in order and also **replays** the latest to the next model call, so reasoning survives the tool loop. To continue a conversation's reasoning across runs, keep the last `providerState` a run emitted and pass it back as the next run's `providerState` input: it reaches the first model call unchanged. The value is opaque — nothing in `ai` looks inside it.

## Tool approval

Gating, the `approver` and resuming work exactly as for [`Ai.Agent`](./ai-agent.md#tool-approval) — the code is shared. What is the stream's own is how it reports them.

**A gated call nobody decided** keeps its `tool-call` part and the model call's `step-finish`; the calls beside it run and report as usual; then, once every other call of the response has settled, one `tool-approval-request` per waiting call (carrying the call as `toolCall`), and the terminal `finish` with `finishReason: tool-calls` and `interrupt: approval`:

```
tool-call(c1) · tool-call(c2) · step-finish · message(assistant) · tool-result(c2) · message(tool c2) · tool-approval-request(c1) · finish(interrupt: approval)
```

**An approver's answer** is a `tool-approval-decision` part, one per ask, carrying `approvalDecision: { toolCallId, name, decision, reason? }`:

- `approve` — the decision, then that call's `tool-result` when the tool finishes;
- `reject` — the decision, then a `tool-result` with `denied: true` and its `message`;
- `defer` — the decision, then the `tool-approval-request` and `finish` above.

A decision part is not a message, and a human decision passed in `approvals` emits none. A decision on a [subagent's](./ai-agent.md#approval) call is a part of that subagent's run, inside a `subagent-part`. A failed ask rejects the iteration, whatever `onToolError` says.

**Resuming** is another invocation, with `messages` (your stored input followed by every `message` part) and `approvals`. It settles the pending calls first — `tool-result` and `message` parts, no `tool-call` parts for JSON or text calls, since they were reported by the run that asked — and makes its first model call only once nothing is waiting. A run given [`tasks`](./background-tasks.md#holding-the-tasks-for-module-authors) and no `approvals` runs none of them: it records each as interrupted. `approvals` that cannot be placed (`ERR_INVALID_INPUT`) reject the **call**, so a route's `catches:` answers them.

### The `message` part is the record

Every message the run appends to the conversation is emitted as a `message` part, where it is appended: an assistant turn right after its `step-finish`, a tool message right after its `tool-result`, the final answer before `finish`. The input messages and the system prompt are not repeated.

**The caller's input messages followed by every `message` part, in order, is the conversation to pass to the next invocation.** A consumer that persists the conversation stores exactly these parts and nothing else — it does not rebuild messages from deltas, tool calls and results. That holds for a run that ends asking, a run that answers, and a run that fails part-way: a tool that ran before the failure has already emitted its `message`.

A route serving a browser can drop `message` parts from what it forwards — the browser renders from the deltas, tool calls and results, and has no use for the record. Persist them on the server: resuming runs the tool calls recorded in `messages`, with the arguments recorded there, so the conversation must come from your own store and never from the client — see [`Ai.Agent` → Resuming](./ai-agent.md#resuming-a-run-that-ended-asking).

Only top-level `message` parts count. A `message` inside a `subagent-part` belongs to the subagent's own conversation, so a consumer that does not know the `subagent-*` types keeps a correct record.

## Background tasks

The model starts the tools an entry's `background` enables and goes on, exactly as with [`Ai.Agent`](./ai-agent.md#background-tasks). A task that ended is reported by `task-finish` before the next model call, and the run waits for its tasks before `finish`. When a call waits for approval while a task runs, the `tool-approval-request` comes at once, then the `task-finish` parts, then `finish`.

A module that keeps tasks past the run passes the `tasks` input and runs each with `Ai.RunTask`; such a run emits `task-start` and `task-cancel` instead and never waits. See [Holding the tasks](./background-tasks.md#holding-the-tasks-for-module-authors).

## Subagents

[`subagents`](./ai-agent.md#subagents) works as on `Ai.Agent`: general and [named](./ai-agent.md#named-subagents) subagents, the same tools, typed calls, guards, depth, approval, answers and failures. What the stream adds is that every subagent's run is reported in it, while the subagent works:

```
tool-call(c1) · step-finish · message(assistant)
  · subagent-start(run_A) · subagent-part(run_A: text-delta)… · subagent-part(run_A: step-finish) · subagent-part(run_A: message)…
  · subagent-part(run_A: finish) · subagent-finish(run_A)
  · tool-result(c1) · message(tool) · …
```

```json
{"type":"subagent-part","subagentRun":{"id":"run_7Qm2xVb0LrT9sKdYfHwN3a","name":"build_page","toolCallId":"c1","state":"running"},"subagentPart":{"type":"step-finish","model":"claude-sonnet-5-5","finishReason":"tool-calls","usage":{"promptTokens":1900,"completionTokens":990,"totalTokens":2890,"unit":"tokens","total":2890}}}
{"type":"subagent-finish","subagentRun":{"id":"run_7Qm2xVb0LrT9sKdYfHwN3a","name":"build_page","toolCallId":"c1","state":"failed","error":{"code":"ERR_MODEL_RATE_LIMITED","message":"the provider refused the request; retry after 20 seconds."}}}
```

- **`subagent-start`** comes once, before the run's first model call, and **`subagent-finish`** once, when it ended: `completed`, `failed` with its `error`, or `cancelled`. Between them each `subagent-part` holds one part of the run as `subagentPart`, unchanged — its `message`, `step-finish` and `finish`, its approver's decisions, a correction of its [typed answer](./ai-agent.md#a-typed-answer) and its concluding call included. All of them precede the `tool-result` of the call that started the run. A run suspended by a durable body (`ERR_DURABLE_SUSPENDED`) has not ended and has no `subagent-finish`.
- **`subagentRun`** says which run a part belongs to. `id` is `run_` and 22 letters and digits. `name` is the name the subagent is listed under; a general one has its agent's name. `toolCallId` is the call that started it, in the run that made that call: call ids may repeat across runs, so join it within the run `parentId` names, or within the caller's own run where `parentId` is absent.
- **Deeper runs arrive flat.** A `subagentPart` is never itself a `subagent-*` part; the run of a subagent's subagent is reported beside its starter's, with `parentId` leading to it. Runs side by side interleave and are told apart by `id`.
- **A refused start reports no run**: a call with bad arguments, one its [guard](./ai-agent.md#the-guard) refused or one past `maxPerRun` is only a `tool-result` with `error: true`.
- **A `subagents.model` or a subagent's `model` may be an `Ai.Model` or an `Ai.ModelStream`.** A streaming one's parts are handed on as they arrive; a buffered one's come together once the call has ended, its text as a single `text-delta`.
- **The reader sets the pace.** A subagent waits until its last part was read, so a paused reader pauses it, and no more than one part per run is ever waiting. Stopping the stream releases them and stops every subagent.

A call that names a gated tool inside a subagent produces no `tool-approval-request`: it is [denied](./ai-agent.md#approval).

An `Ai.Agent` mounted as a tool through [`Ai.Tools`](./ai-tool-provider.md#aitools) is not a subagent: its call and result are all the stream shows of it. Declare one to keep work out of the stream.

### What a run cost

Every completed model call of the tree is one `step-finish` naming its `model`, in the stream as it completes: top-level for the agent's own, inside a `subagent-part` for a subagent's. Whoever charges adds up every `step-finish`, **or** takes `finish.usage` — never both, since the second is the sum of the first. A subagent's own `finish` sums its run and the runs beneath it, so it is a subtotal and never added either.

A run that fails or is cancelled has no `finish`, so its cost is its `step-finish` parts. It first hands on what its subagents still report, until its running tools have returned, and only then rejects — a tool that fails under `onToolError: throw` included. What the stream cannot promise:

- a call cut off before the provider's own `finish` reports no usage, though the provider may bill it;
- a consumer that stops reading gets nothing more;
- a process that dies loses what was not yet read;
- the model calls of an `Ai.Agent` or `Ai.Text` run as a tool, of a guard and of an approver are not in the stream;
- a sum over different models is not a price: price each `step-finish` by its `model`.

### Keeping subagents out of a browser

A route that forwards the stream sends its subagents' text, tool calls and results with it. Drop those parts, and `provider-state`, which holds the thinking of the run, before the encoder:

```yaml
kind: Telo.Sequence
metadata: { name: Chat }
inputType:
  kind: Telo.JsonSchema
  schema: { type: object, required: [prompt], properties: { prompt: { type: string } } }
steps:
  - { name: turn, invoke: !ref Author, inputs: { prompt: !cel "inputs.prompt" } }
  - name: visible
    invoke:
      kind: Stream.FlatMap
      values: !cel "item.type in ['subagent-start', 'subagent-part', 'subagent-finish', 'provider-state'] ? [] : [item]"
    inputs: { input: !cel "steps.turn.result.output" }
outputs:
  output: !cel "steps.visible.result.output"
```

Two texts of a subagent need care whatever is dropped. The `toolResult.output` of the call that started it still holds its **whole** answer, a structured one with every member, whatever its `result:` mapping gave the model; map the `tool-result` parts too where the browser must not see that. And where `subagent-finish` parts are forwarded, `subagentRun.error` holds a failure's own text. Read the `step-finish` parts for the cost on the server, before this stage.

## Serving over SSE

Pipe `result.output` through an encoder in an [`Http.Api`](https://hub.telo.run/module/oci/ghcr.io/telorun/http-server/) `mode: stream` route. `Ndjson.Encoder` takes the parts as they are; [`Sse.Encoder`](https://hub.telo.run/module/oci/ghcr.io/telorun/sse-codec/) takes frames, so a `Stream.Map` makes each part one — its `type` as the SSE `event:` and the whole part as `data:`. Declaring `elementType: !ref Sse.Frame` checks the frame shape before the app runs. (`Stream` is the `stream` module.)

```yaml
kind: Ai.AgentStream
metadata: { name: Author }
model: !ref Gpt4o
system: |
  You author Telo manifests. Use write_file / edit_file to make changes and
  `run` to validate with `telo check`. Keep replies brief.
maxSteps: 12
toolProviders:
  - provider: !ref WorkspaceTools
---
kind: Telo.Sequence
metadata: { name: Chat }
inputType:
  kind: Telo.JsonSchema
  schema: { type: object, required: [prompt], properties: { prompt: { type: string } } }
steps:
  - { name: turn, invoke: !ref Author, inputs: { prompt: !cel "inputs.prompt" } }
  - name: frames
    invoke: { kind: Stream.Map, elementType: !ref Sse.Frame, value: { event: !cel "item.type", data: !cel "item" } }
    inputs: { input: !cel "steps.turn.result.output" }
outputs:
  output: !cel "steps.frames.result.output"
---
kind: Http.Api
metadata: { name: Api }
routes:
  - request:
      path: /chat
      method: POST
      schema:
        body:
          type: object
          required: [prompt]
          properties:
            prompt: { type: string }
    handler: !ref Chat
    inputs:
      prompt: !cel "request.body.prompt"
    returns:
      - status: 200
        mode: stream
        content:
          text/event-stream:
            encoder: { kind: Sse.Encoder }
```

Wire output for a turn that writes one file, then replies:

```
event: tool-call
data: {"type":"tool-call","toolCall":{"id":"call_6f1c2a9e-4b7d-4c3a-9e2f-8d5b1a7c0e34","name":"write_file","arguments":{"path":"health.yaml","content":"..."}}}

event: step-finish
data: {"type":"step-finish","usage":{"promptTokens":180,"completionTokens":40,"totalTokens":220,"unit":"tokens","total":220},"finishReason":"tool-calls"}

event: message
data: {"type":"message","message":{"role":"assistant","content":"","toolCalls":[{"id":"call_6f1c2a9e-4b7d-4c3a-9e2f-8d5b1a7c0e34","name":"write_file","arguments":{"path":"health.yaml","content":"..."}}]}}

event: tool-result
data: {"type":"tool-result","toolResult":{"toolCallId":"call_6f1c2a9e-4b7d-4c3a-9e2f-8d5b1a7c0e34","name":"write_file","content":"wrote health.yaml","output":{"path":"health.yaml","bytesWritten":142}}}

event: message
data: {"type":"message","message":{"role":"tool","content":"wrote health.yaml","toolCallId":"call_6f1c2a9e-4b7d-4c3a-9e2f-8d5b1a7c0e34"}}

event: text-delta
data: {"type":"text-delta","delta":"Added "}

event: text-delta
data: {"type":"text-delta","delta":"a health endpoint."}

event: step-finish
data: {"type":"step-finish","usage":{"promptTokens":220,"completionTokens":8,"totalTokens":228,"unit":"tokens","total":228},"finishReason":"stop"}

event: message
data: {"type":"message","message":{"role":"assistant","content":"Added a health endpoint."}}

event: finish
data: {"type":"finish","usage":{"promptTokens":400,"completionTokens":48,"totalTokens":448,"unit":"tokens","total":448},"finishReason":"stop"}
```

## Invocation inputs

`prompt` xor `messages`, `system`, `options`, `context` — the caller data the tools and the resolver read, typed by the mounted providers' `contextType` and the resolver's — `approvals` and `providerState`, as for [`Ai.Agent`](./ai-agent.md#invocation-inputs):

| Field           | Type  | Purpose                                                                             |
| --------------- | ----- | ----------------------------------------------------------------------------------- |
| `approvals`     | array | Decisions on the tool calls `messages` leaves pending: `{ toolCallId, approved, reason? }` each. |
| `providerState` | any   | State a previous run's `provider-state` part carried; handed to the first model call. |
| `tasks`         | object | `{ pending, ended }`, from a module that [holds the run's background tasks](./background-tasks.md#holding-the-tasks-for-module-authors). |

## Referenced content

The `resolver` field is [`Ai.Agent`'s](./ai-agent.md#referenced-content): a media part whose `uri` scheme it lists is replaced, in what the model is sent, by the resolver's answer — each distinct `uri` once per run, at most `concurrency` at a time — and every `message` and `tool-result` part keeps the reference as written. The messages the run is given are resolved when the agent is invoked, so a resolver failure there, and `ERR_CONTENT_RESOLUTION_INVALID`, reject **the call**; a tool result carrying a reference is resolved when its `message` part is emitted, and a failure there rejects the iteration. `maxToolResultBytes` bounds what a tool returns, not what its references resolve to: the resolver bounds the content it fetches.

## Published reading

`resources.<agent>.accepts` is the held model's [`accepts`](./ai-model.md#accepts--what-a-model-takes-beside-text) — `[]` for text only — so a caller can tell what media the agent takes without knowing the provider behind it.

## Cancellation

The first model call is made when the agent is invoked — unless the run settles or records calls its `messages` leave unanswered, or tells of a task that ended, which it does first, as the stream is read; everything after it runs as the consumer pulls the stream, and each tool call is a real side effect. A consumer that received the stream reads it to its `finish` or stops it — stopping it before the first read stops that first model call just as stopping mid-run stops the one in flight. Stopping is immediate even while a read is pending: the run has a cancellation of its own, linked to the invocation's, which a consumer that stops cancels — so the model request or the tools that read is waiting on are aborted at once, the pending read rejects with `ERR_INVOKE_CANCELLED` — or answers the last part a [subagent](#subagents) at work reported — and no further model call is made. The invocation's context is handed to every model call **and to every tool** (a provider passes it on — `Ai.Tools` into the tool's invocation, `AiMcp.ToolProvider` into its `tools/call`), and cancellation is re-checked after every part, between calls and before each tool. A cancelled turn therefore stops the running model call or every running tool and rejects the stream with `ERR_INVOKE_CANCELLED` — whatever `onToolError` says, since a cancellation is not a tool failure. A durable suspension (`ERR_DURABLE_SUSPENDED`) passes through the same way.

## Terminal & error semantics

These mirror [`Ai.Agent`](./ai-agent.md#when-the-step-budget-runs-out). A failure never becomes a record. *When* it arrives decides who can answer it:

- **Before the stream exists** — the call resolves the referenced content it was given and makes the first model call, and what that call is refused with (a content part the model cannot carry, for one) rejects **this call**, unchanged; so do a malformed call — an `approvals` list that cannot be placed included — a tool-name collision, an `approval.include` name the entry does not expose and an `approver` whose target cannot be resolved, which is resolved for every run whether or not a call is gated. A run resuming pending calls makes no model call from the invocation: the calls are settled, and the first model call made, as the stream is read. In a `mode: stream` route nothing has been sent yet, so the route's `catches:` renders it. Which refusals a model raises from the call is its contract's: [every one it can decide from the request alone](./ai-model.md#when-a-streaming-call-fails).
- **During the run** — anything later **rejects** the iteration, the endpoint's own refusal of the first request included, where a `try:` step that drains the stream sees it. Parts already emitted still reach the consumer, and an encoder frames the rejection for the wire; a route's `catches:` cannot, since the response is under way.

The kind declares `throws: { inherit: true }`: its model's codes — the same [thirteen](../README.md#catching-a-models-errors) for every provider — and its approver's and resolver's are part of its own throw union beside the agent's, so a `catches:` list may name them and one with no catch-all must cover them (`UNCOVERED_THROW_CODE`). See [Ai.Text → Errors](./ai-text.md#errors).

- **`onToolError: feedback`** (default) — a failed tool emits a `tool-result` with `error: true`; the tools running beside it finish, and the loop continues so the model can react.
- **`onToolError: throw`** — the first tool error cancels the tools still running, and rejects the iteration once they have returned; what a running [subagent](#subagents) still reports is emitted before that. For a [call with broken arguments](./ai-agent.md#a-call-with-broken-arguments) the reply's `step-finish` has been emitted by then.
- **`onMaxSteps: return`** — a terminal `finish` with the last call's `finishReason` and `limit: max-steps`.
- **`onMaxSteps: conclude`** — one more model call beyond `maxSteps`, declaring the same tools but forbidden to use one (`toolChoice: none`) and ending with `conclusionPrompt` as a user message. Its text and reasoning parts are emitted like any call's and closed by a `step-finish`; a tool call or a text-tool block it returns anyway is neither emitted nor run, and neither are its argument deltas. Then the terminal `finish`, with `limit: max-steps` and that call's usage in the total.
- **`onMaxSteps: throw`** (default) — rejects with `ERR_AGENT_MAX_STEPS`.
- A model stream that ends without a `finish` part, that carries a `tool-call-delta` naming no call id, or that carries two tool calls sharing an id, rejects with `ERR_CONTRACT_VIOLATION`.

## Tool results

A `tool-result` carries two views of one call:

- **`content`** — what was fed back to the model: the tool's `result:` mapping when the tool entry declares one, otherwise the tool's result written as plain JSON (or passed through as a string or content parts).
- **`output`** — what the tool itself returned, before any `result:` mapping, as plain JSON (a timestamp, duration or bytes in its plain encoding). For an MCP tool it is the call's structured content when the server returns one, otherwise its content parts. It is **never sent to the model**; it is there for a consumer — a UI pulling the path a `write_file` tool wrote, a check's exit code — that would otherwise parse the rendering back.

`output` is present on a call that ran and succeeded (a tool that returns nothing reports `null`) and absent when `error` or `denied` is `true`: a failed call has no result, only the error text in `content`, and a denied call never ran — its `content` is what the model was told. `Ai.Agent`'s buffered `toolResults` keep the record the model saw, without `output`.

A tool that returns content parts (e.g. an image) flows through as `MessageContent` on `content`, mirroring `Ai.Agent`. Encoding non-text content parts onto the SSE wire is not yet defined — text/JSON tool results are the supported path today.

## Tracing

With tracing on (a trace sink in the application's `tracing.sinks`, or a debugger attached), a run opens:

| Span | Covers | Attributes |
| --- | --- | --- |
| `invoke_agent <name>` | the whole run, until its `finish` (or failure, or the consumer stops reading) | `gen_ai.operation.name`, `gen_ai.agent.name` (the name in the label), `ai.agent.depth` (a subagent's run only, from 1), `ai.agent.steps` (model calls made), `gen_ai.usage.input_tokens` / `gen_ai.usage.output_tokens` summed over this run's own model calls |
| `chat <model>` | one model call, until its stream ends | `gen_ai.operation.name`, `gen_ai.request.model`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `gen_ai.response.finish_reasons` |
| `execute_tool <name>` | one tool call | `gen_ai.operation.name`, `gen_ai.tool.name`, `gen_ai.tool.call.id`, `error.type` when it failed, `ai.tool.background: true` for a background task, whose whole length it covers |

`chat` and `execute_tool` spans are children of `invoke_agent`, which is a child of the dispatch that started the run. The tool resource's own dispatch span nests under its `execute_tool` span (see [`Ai.Tools`](./ai-tool-provider.md#aitools)). `<model>` is the model resource's published `model` (the provider's model id), else the resource's name. A [subagent](#subagents)'s run is an `invoke_agent` span under its `execute_tool run_subagent` span: a named one is labelled with the name it is listed under, a general one with the agent's. Each carries its own model calls only, so the spans of a tree add up to the run's `usage`, and `gen_ai.agent.name` gives the cost of each type. The prompt and the description are never recorded.

```
invoke_agent assistant                    gen_ai.agent.name: assistant
├ chat claude-sonnet-5-5
├ execute_tool run_subagent
│ └ invoke_agent researcher               gen_ai.agent.name: researcher   ai.agent.depth: 1
│   ├ chat claude-haiku-5-5
│   └ execute_tool wikipedia_lookup
└ execute_tool run_subagent
  └ invoke_agent assistant                gen_ai.agent.name: assistant    ai.agent.depth: 1
    └ chat claude-haiku-5-5
```

A span that ends because the consumer stopped reading is `cancelled`. No span carries message content, tool arguments or tool results.

With `maxToolResultBytes` set, `content` is bounded — at most that many UTF-8 bytes of text, cut at a character boundary, with media parts untouched — and a cut result ends with the marker

```
[truncated: <omitted> of <total> bytes cut; a tool result passes at most <limit> bytes to the model]
```

on its own line (a final text part for a part result). Error results are bounded the same way. `output` is never bounded. The full rules are [`Ai.Agent` → Bounded tool results](./ai-agent.md#bounded-tool-results).

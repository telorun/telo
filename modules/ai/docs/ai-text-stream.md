---
description: "Ai.TextStream: chunked LLM output as Stream<StreamPart>. Encoding is the consumer's job — pair with a format codec (ndjson, sse, plain-text)."
sidebar_label: Ai.TextStream
---

# `Ai.TextStream`

> Examples below assume this module is imported with an `imports:` entry under alias `Ai`. Kind references (`Ai.TextStream`, `Ai.Model`, …) follow that alias.

`Ai.TextStream` is a `Telo.Operation` that drives `Ai.Model.stream(...)` and exposes the resulting `StreamPart` sequence on `result.output` as a `Stream<StreamPart>`. It is the streaming counterpart of [Ai.Text](./ai-text.md): same `model` reference, same `system`/`options` semantics, different output shape.

`Ai.TextStream` is a thin configured wrapper — it validates inputs, prepends a system prompt, merges options, and forwards the model's iterable. Encoding (NDJSON / SSE / plain text / raw bytes) is the consumer's responsibility: pipe `result.output` through a format-codec encoder kind (`Ndjson.Encoder`, `Sse.Encoder`, `PlainText.Encoder`, `Octet.Encoder`) to turn `StreamPart` records into bytes, or drain the stream in a step with `Stream.Collect` and read the parts in CEL.

```yaml
kind: Telo.Application
metadata: { name: chat, version: 1.0.0 }
imports:
  Ai: oci://ghcr.io/telorun/ai@0.10.0
  OpenAI: oci://ghcr.io/telorun/openai@0.3.0
  Http: oci://ghcr.io/telorun/http-client@0.22.0
---
kind: Http.BearerToken
metadata: { name: openaiKey }
token: !cel "secrets.openaiApiKey"
---
kind: Http.Client
metadata: { name: openaiClient }
baseUrl: https://api.openai.com/v1
credential: !ref openaiKey
---
kind: Http.Request
metadata: { name: openaiRequest }
client: !ref openaiClient
---
kind: OpenAI.ChatModel
metadata: { name: Gpt4o }
model: gpt-4o
request: !ref openaiRequest
---
kind: Ai.TextStream
metadata: { name: ChatStream }
model: !ref Gpt4o
system: "You are a helpful assistant."
```

---

## Manifest fields

| Field     | Type   | Required | Purpose                                                                                            |
| --------- | ------ | -------- | -------------------------------------------------------------------------------------------------- |
| `model`   | ref    | yes      | Reference to any `Ai.Model` implementation. Typed `x-telo-ref: Self.Model`.                    |
| `system`  | string or text parts | no | Default system prompt — a string, or a non-empty list of text parts when one marks a [prompt-cache breakpoint](../README.md#prompt-caching). Runtime `inputs.system` wins when set. In this field a text part is exactly `{ type: text, text, cacheBreakpoint? }`; any other key is refused. |
| `options` | object | no       | Resource-level option defaults. Merged beneath `inputs.options` (downstream wins).                 |
| `resolver` | object | no      | Fetches referenced content for the model — see [Referenced content](#referenced-content). |

## Invocation inputs

Identical to [Ai.Text](./ai-text.md): `prompt` (shorthand) **or** `messages` (full turns, whose `content` is a string or content parts), plus optional `system` / `options` overrides and the `context` the resolver reads. Same validation rules.

## Referenced content

The `resolver` field and the `context` input are [Ai.Text's](./ai-text.md#referenced-content): a media part whose `uri` scheme the resolver lists is replaced, in what the model is sent, by the resolver's answer — each distinct `uri` once per call — and any other `uri` reaches the model as written. Resolution happens before the model call, so what the resolver throws, and `ERR_CONTENT_RESOLUTION_INVALID` for an answer that is not a part a caller may send, reject **this call** rather than the iteration.

## Errors

Like `Ai.Text`, this kind declares `throws: { inherit: true }`: its model's codes — the same [thirteen](../README.md#catching-a-models-errors) for every provider — are part of its own throw union, so a `catch:` step or a route's `catches:` may name them (see [Ai.Text → Errors](./ai-text.md#errors)). *When* a failure arrives decides who can answer it:

- **The call resolves referenced content and makes the model call.** What the resolver throws, `ERR_CONTENT_RESOLUTION_INVALID`, and what the model refuses that call with — a content part it cannot carry, for one — rejects **this call**, unchanged. In a `mode: stream` route nothing has been sent yet, so `catches:` renders it.
- **Anything later rejects the iteration** — the endpoint refusing the request, or a failure during generation. The response is already under way, so the encoder frames it in-band and `catches:` cannot.

Which refusals a model raises from the call is its contract's: [every one it can decide from the request alone](./ai-model.md#when-a-streaming-call-fails). A caller that received the stream reads it to its `finish` or cancels it.

## Output

`Ai.TextStream.invoke(...)` resolves to `{ output: Stream<StreamPart> }`. The `output` property is marked `x-telo-stream: true` in the schema — CEL passes it through by reference, the analyzer treats it as opaque (no member access past `result.output`). Consumers iterate with `for await` or pipe into another stream-typed Invocable.

The provider's `stream()` yields a sequence of tagged `StreamPart` records:

```ts
type StreamPart =
  | { type: "text-delta"; delta: string }
  | { type: "finish"; usage: Usage; finishReason: FinishReason }
  | { type: "reasoning-delta"; delta: string }
  | { type: "content-part"; part: ContentPart }
  | { type: "provider-state"; providerState: unknown };

// A FAILURE is not a part. `finish` is the only terminator; a mid-stream
// failure rejects the iteration with a structured error, which a `catch:` can
// name and an encoder frames for the wire.
```

`StreamPart.error` is a JSON-serializable object (not a native `Error`) so generic encoders can frame it without a bespoke serialization step. Provider controllers translate native errors to this shape at yield time.

## Encoding for the wire

Pipe `result.output` through a format-codec encoder. Each encoder produces `{ output: Stream<Uint8Array> }`; consumers either pipe those bytes to a transport or collect them via `PlainText.Decoder` (UTF-8) or `Octet.Decoder` (raw `Uint8Array`).

### NDJSON

```yaml
kind: Telo.Application
metadata: { name: chat, version: 1.0.0 }
imports:
  Ndjson: oci://ghcr.io/telorun/ndjson-codec@0.6.0
---
kind: Ndjson.Encoder
metadata: { name: NdjsonEnc }
---
kind: Telo.Sequence
steps:
  - name: Stream
    inputs: { prompt: "Hello" }
    invoke: !ref ChatStream
  - name: Encode
    inputs:
      input: !cel "steps.Stream.result.output"
    invoke: !ref NdjsonEnc
  # steps.Encode.result.output is now Stream<Uint8Array>, one line per StreamPart.
```

```
{"type":"text-delta","delta":"hello"}
{"type":"text-delta","delta":" world"}
{"type":"finish","usage":{"promptTokens":3,"completionTokens":2,"totalTokens":5},"finishReason":"stop"}
```

NDJSON is lossless: every `StreamPart` field travels on the wire, including structured `error` metadata. Pair with `Content-Type: application/x-ndjson`.

### Server-Sent Events

`Sse.Encoder` writes frames (`Sse.Frame`: `{ data, event?, id?, retry? }`), so a `Stream.Map` makes each `StreamPart` one first:

```yaml
- name: Frames
  inputs:
    input: !cel "steps.Stream.result.output"
  invoke:
    kind: Stream.Map
    elementType: !ref Sse.Frame
    value: { event: !cel "item.type", data: !cel "item" }
- name: Encode
  inputs:
    input: !cel "steps.Frames.result.output"
  invoke: { kind: Sse.Encoder }
```

Each `StreamPart` becomes `event: <type>\ndata: <json>\n\n`:

```
event: text-delta
data: {"type":"text-delta","delta":"hello"}

event: text-delta
data: {"type":"text-delta","delta":" world"}

event: finish
data: {"type":"finish","usage":{"promptTokens":3,"completionTokens":2,"totalTokens":5},"finishReason":"stop"}

```

Pair with `Content-Type: text/event-stream`. Browser `EventSource` is GET-only; POST chat UIs parse SSE manually via `fetch` + a `ReadableStream` reader.

### Plain text

```yaml
kind: PlainText.Encoder
metadata: { name: PlainEnc }
```

Each `text-delta`'s `delta` becomes UTF-8 bytes. `finish` is silently dropped (plain text has no representation for usage / finishReason). `error` parts throw — the consumer aborts the transport.

```
hello world
```

Pair with `Content-Type: text/plain; charset=utf-8`.

**Loses:** `usage`, `finishReason`, structured error metadata.

## Reading the stream in a step

To consume the parts yourself, skip the encoder pipeline and drain `result.output` with `Stream.Collect` (the `stream` module). It returns every part as `items`, which CEL then filters and joins:

```yaml
- name: collect
  invoke: !ref collectParts          # a Stream.Collect
  inputs:
    input: !cel "steps.stream.result.output"
- name: text
  value: !cel "steps.collect.result.items.filter(p, p.type == 'text-delta').map(p, p.delta).join('')"
```

`Stream.Collect` buffers the whole stream, so it suits a finite response you want as one value; for an unbounded one, pipe through an encoder instead.

## Cancellation

When the consumer stops iterating (drops the iterator, the HTTP client disconnects, etc.), the iterator's `.return()` propagates back through any encoder in the pipeline to the model's own generator, and from there to the provider's underlying request. Provider controllers honour the abort signal — failing to do so leaves connections open after the consumer is gone.

## Pairing with `Http.Api`

The HTTP-server integration (single source operation + format-codec response, with `Accept`-based negotiation) is documented in the http-server module. The current minimum: handlers that return `{ output: Stream<...> }` paired with a format encoder.

## What's NOT here

- **Backpressure-aware error catching mid-stream.** Once headers are flushed, errors are surfaced in-band (NDJSON / SSE error frames) — `catches:` only fires for pre-stream throws.
- **Multi-consumer streams.** A single model invocation's stream is consumed by one `Ai.TextStream` invocation; teeing is not supported.
- **Tool use / function calling.** Future `Ai.Agent` / `Ai.Worker` kinds.

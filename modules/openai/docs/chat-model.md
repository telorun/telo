---
description: "OpenAI.ChatModel and OpenAI.ChatModelStream: OpenAI-compatible chat providers, buffered and streaming, over the /chat/completions HTTP API directly (no vendor SDK). Schema, options, redaction."
sidebar_label: OpenAI.ChatModel
---

# `OpenAI.ChatModel`

> Examples below assume this module is imported with an `imports:` entry under alias `OpenAI` (and `ai` as `Ai`). Kind references (`OpenAI.ChatModel`, `Ai.Text`, `Ai.TextStream`, …) follow those aliases — if you import either module under a different name, substitute accordingly.

OpenAI-compatible provider for the model abstracts, as **two kinds**: `OpenAI.ChatModel` implements `Ai.Model` (buffered) and `OpenAI.ChatModelStream` implements `Ai.ModelStream`. Both are `Telo.Operation` with one declared, kernel-bound `invoke`, and they share their request translation so it cannot drift between them. They call the OpenAI `POST /chat/completions` HTTP API **directly** — no vendor SDK, no `zod`, nothing beyond `@telorun/ai`. Because the wire protocol is the de-facto standard, the same controller serves OpenAI and every OpenAI-compatible endpoint (Azure OpenAI, Ollama, vLLM, Groq, Together, OpenRouter, …) via the client's `baseUrl`.

For reasoning — especially reasoning with tools — use [`OpenAI.ResponsesModel`](./responses-model.md) instead: `/chat/completions` refuses a non-`none` reasoning effort alongside function tools.

The account is an `OpenAI.Client` — an `Http.Client` preset with OpenAI's endpoint and a ten-minute timeout — so the key and the base URL are declared once for every OpenAI kind in the app and the 401 re-acquire-and-retry is inherited rather than re-implemented here.

```yaml
kind: Http.BearerToken
metadata: { name: openaiKey }
token: !cel "secrets.openaiApiKey"
---
kind: OpenAI.Client
metadata: { name: openaiClient }
credential: !ref openaiKey
---
kind: Http.Request
metadata: { name: openaiRequest }
client: !ref openaiClient
---
kind: OpenAI.ChatModel
metadata: { name: gpt4o }
model: gpt-4o
request: !ref openaiRequest
options:
  temperature: 0.2
  maxTokens: 800
```

The resource is then referenced from any `Ai.Model` consumer:

```yaml
kind: Ai.Text
metadata: { name: summarizer }
model: !ref gpt4o
```

---

## Schema

| Field     | Type   | Required | Description |
| --------- | ------ | -------- | ----------- |
| `model`   | string | yes      | Model identifier (e.g. `gpt-4o`, `gpt-4o-mini`). |
| `request` | ref    | yes      | The `Http.Request` every call goes through. Its client carries the base URL and the credential. |
| `options` | object | no       | camelCase OpenAI request params, normalized to snake_case and merged into the request body. Merged beneath the caller's options. |

`model` and `options` are `x-telo-eval: compile`, so they resolve at load time from `variables.*` / `secrets.*`.

There is no `apiKey` and no `baseUrl`: both belong to the account. Point `request` at a client whose `baseUrl` is the endpoint and whose `credential` carries the key — one declaration serves every OpenAI kind in the app.

## Invoke / stream

Both kinds POST to `/chat/completions` through the injected request. Each has one declared, kernel-bound `invoke`:

- `OpenAI.ChatModel.invoke({messages, options, tools?, toolChoice?, responseFormat?})` → a buffered request → `{content, text, usage, finishReason, toolCalls?}`. `responseFormat` (an `Ai.ResponseFormat`: `{ name?, description?, schema }`) is sent as `response_format` in this API's nested `{type: json_schema, json_schema: {name, schema, strict?}}` form — the responses kinds send the same value flat under `text.format`, and each API refuses the other's shape. `name` defaults to `response`, and `strict` is set only for a schema its strict mode accepts (closed objects listing every property as required).
- `OpenAI.ChatModelStream.invoke({messages, options, tools?, toolChoice?})` → a `stream: true` request, parsed from the SSE `data:` frames → `{output}`, an `AsyncIterable<StreamPart>`. `stream_options.include_usage` is set so the terminal `finish` part carries token usage.

`toolChoice` (`auto` | `none`, legal only beside `tools`) is sent as `tool_choice` on both kinds. `none` keeps the `tools` in the request — a conversation holding earlier tool calls is only valid while they are described — and tells the model to answer without calling one; this is what an agent's concluding call sends. It is written after the merged `options`, so the call's own choice is what goes out.

OpenAI `finish_reason` values map into the Ai contract:

| OpenAI `finish_reason` | Ai.Model `finishReason` |
| ---------------------- | ----------------------- |
| `stop`                 | `stop`                  |
| `length`               | `length`                |
| `tool_calls`           | `tool-calls`            |
| `function_call`        | `tool-calls`            |
| `content_filter`       | `content-filter`        |
| anything else / absent | `other`                 |

`tool-calls` is preserved (not flattened to `other`): `Ai.Agent` drives the tool-use loop on it — when the model requests tools, the returned `toolCalls` are executed and replayed. `Ai.Text` / `Ai.TextStream` never pass `tools`, so they never see this reason.

Tool calls are advertised as OpenAI `tools: [{ type: "function", function: { name, description, parameters } }]` (no `execute` — the agent runs tools itself). The model's `tool_calls` come back with `arguments` as a JSON string; the provider parses each into the `ToolCall.arguments` object. Arguments that are not a JSON object — or not JSON text — do not fail the answer and are never a silent empty object: the call carries `argumentsError` in place of `arguments`, on both kinds, beside its siblings and the usage. A recorded call with `argumentsError` is sent back with `"{}"`.

On the **streaming** path, OpenAI splits each tool call across many `delta.tool_calls[]` fragments keyed by `index` — the first carries `id` and `function.name`, later ones append `function.arguments` string fragments. The provider accumulates per index and, at the finish boundary (arguments are only valid JSON once fully joined), emits one `{ type: "tool-call", toolCall }` `StreamPart` per assembled call before the terminal `finish`.

Each argument fragment is also reported as it arrives, as `{ type: "tool-call-delta", toolCallId, toolName, delta }` — `toolCallId` being the `id` the call's `tool-call` part then carries, and a call's `delta`s joining to its argument JSON. Nothing is reported for a call until the endpoint has sent both its `id` and its name: an OpenAI-compatible endpoint that sends the id after the first fragment has those fragments held and released as one delta when the id arrives. An endpoint that never sends an id gets one generated for the call, `call_<uuid>`, carried by its deltas (released immediately before the call) and by the call alike. A generated id is unique: the positional `call_<index>` this kind used to fall back to repeated on every model call of one agent run.

This is what lets [`Ai.AgentStream`](https://hub.telo.run/module/oci/ghcr.io/telorun/ai/) drive a tool-use loop with live token streaming; `Ai.TextStream` never passes `tools`, so it never observes these parts.

## Multimodal content

Message `content` may be a string or [content parts](https://hub.telo.run/module/oci/ghcr.io/telorun/ai/).

Declare what the model takes with [`accepts`](https://hub.telo.run/module/oci/ghcr.io/telorun/ai/); with none it takes text only, and a part outside it is refused before anything is sent. This kind narrows it to what chat completions can carry at all: images of any `image/…` type and files of any media type (audio and video have no input shape here), so an entry outside that is a `SCHEMA_VIOLATION` under `telo check`.

```yaml
kind: OpenAI.ChatModel
metadata: { name: vision }
model: gpt-4o
request: !ref openaiRequest
accepts:
  - { type: image, mediaTypes: [image/png, image/jpeg, image/webp], maxBytes: 20971520 }
  - { type: file, mediaTypes: [application/pdf], maxBytes: 33554432 }
```

The endpoint decides which media types it really reads: `accepts` states what *you* declare and the provider enforces. Beyond `accepts`, these stay call-time rules of the dialect:

- an image goes by bytes (a `data:` URL) or by an `http:` / `https:` `uri`, sent as written;
- a file goes by bytes under its `name`, sent as its filename; a file with no `name` is refused, and so is one by `uri` (the responses kinds take one);
- any other `uri` scheme (`file:`, `s3:`, …) is refused with `error.data.scheme` set;
- a part a model produces (`reasoning`, `citation`, `refusal`, `tool-call`) sent as input is refused.

The model publishes its list as `resources.<name>.accepts`.

`ERR_MODEL_CONTENT_UNSUPPORTED` is raised while the request is built — by the call itself, on the streaming kind too, and before anything is sent. Its message names the part type, its media type and what the endpoint takes instead; `error.data.partType` is the refused part's `type`, `error.data.mediaType` its media type when it has one, and `error.data.scheme` the `uri`'s scheme when the scheme is the reason. A `uri` is passed to the endpoint exactly as written and never fetched here: the endpoint must be able to reach it. A part that is *malformed* never gets this far — its shape is [`Ai.ContentPart`'s](https://hub.telo.run/module/oci/ghcr.io/telorun/ai/), refused by the contract (`ERR_INPUT_INVALID`).

A file with no `name` is refused with `error.data.partType: file` and no `scheme`. At OpenAI's own endpoint a file by bytes on chat completions is a PDF; a type the endpoint does not read is its to refuse, under the code its status and error name (usually `ERR_MODEL_REQUEST_REJECTED`).

How a carried part lands on this API's wire:

- A **user** message with parts becomes an OpenAI content array. Text → `{ type: "text", text }`. An image → `{ type: "image_url", image_url: { url } }`, where `url` is the part's `uri`, or a `data:<mediaType>;base64,…` URL built from its bytes (or its base64 string). A file → `{ type: "file", file: { filename, file_data } }`, `filename` being the part's `name` (required for a file by bytes) and `file_data` the same `data:` URL form. **System** messages can't carry media, so any parts are flattened to their text.
- A **tool** message is sent with `tool_call_id` set to its `toolCallId`; one with none, or an empty one, is refused before anything is sent — by the `Ai.Model` contract (`ERR_INPUT_INVALID`) when dispatched, and as `ERR_MODEL_REQUEST_REJECTED` naming its index in `messages` for a caller that bypasses it.
- A **tool** message can't carry media in OpenAI chat completions. When a tool answered with an image or a file, the provider emits the `tool` message with its text parts (or a short placeholder when it has none) and then a **synthetic follow-up `user` message** holding the media parts — flushed after the whole run of tool messages, never between them. The Ai contract stays provider-neutral; only this translation differs. A tool result's media part this API cannot carry — audio, video, a `uri` it cannot be handed, a file by bytes with no `name` — is refused like any other; a part a model produces inside a tool result is left out, not refused. The follow-up message and the placeholder are this API's alone: the [responses kinds](./responses-model.md#content-parts) put a tool's media in the tool's own output.

## Usage

`usage` carries `promptTokens`, `completionTokens` and `totalTokens`, plus `cachedPromptTokens` (from `prompt_tokens_details.cached_tokens`) and `reasoningTokens` (from `completion_tokens_details.reasoning_tokens`) when the endpoint reports them. A compatible endpoint that omits the detail objects leaves both absent, which is not zero. These endpoints cache a repeated prefix on their own: a part's `cacheBreakpoint` is dropped before the request is built, and no cache-write count is reported. The streaming kind asks for usage (`stream_options.include_usage`) and reports it on `finish`.

## Options

`options` use **camelCase** (the Telo manifest convention). Each top-level key is normalized to the OpenAI snake_case wire parameter before the request is sent (`maxTokens` → `max_tokens`, `topP` → `top_p`):

- `temperature: number`
- `maxTokens: number` (or `maxCompletionTokens` for reasoning models like `o1`/`o3`)
- `topP: number`
- `frequencyPenalty: number`
- `presencePenalty: number`
- `seed: number`
- `stop: string | string[]`

Any other field OpenAI (or your compatible gateway) accepts flows through — `logitBias`, provider-specific extensions, etc. Only top-level keys are converted; nested object values (a `logitBias` token map) keep their own casing. Keys already written in snake_case are passed through unchanged.

## Snapshot

The model id and options are visible in the CEL-visible snapshot — useful for telemetry and debugging:

```yaml
inputs:
  modelName: !cel "resources.gpt4o.model"
```

Nothing needs redacting here: the key belongs to the client's credential, whose own output is marked `x-telo-sensitive` and omitted from trace payloads.

## Errors

This kind raises only the failures [`Ai.Model` declares](https://hub.telo.run/module/oci/ghcr.io/telorun/ai/) — the thirteen codes every provider raises — and restates the whole list in its `throws:`. How a status, the endpoint's own error object, a transport failure or an unreadable answer becomes one of them is the same for all four language kinds: [Errors](../README.md#errors).

| Code | On this API |
| ---- | ---- |
| `ERR_MODEL_CONTENT_UNSUPPORTED` | A well-formed content part this API cannot carry — see [the table above](#multimodal-content). Raised by the call, before any request; `error.data` is `{ partType, scheme?, mediaType? }`. |
| `ERR_MODEL_TOOL_ARGUMENTS_INVALID` | Not raised for a call the answer holds, which carries `argumentsError` instead. |
| `ERR_MODEL_REQUEST_REJECTED` | Beside the endpoint's own refusals: the request could not be built (`cause` holds the original). |
| `ERR_MODEL_RESPONSE_INVALID` | A 2xx body that is not a JSON object or carries no `choices[0].message`; on the streaming kind, a malformed or oversized frame, a body that breaks mid-stream, or a stream that ends with neither a `finish_reason` nor `[DONE]`. On both: a member of the answer or of a frame has the wrong shape (`choices`, `message`, `delta`, `tool_calls`, a call's `function`), or it could not be read for any other reason (`cause` holds the original). |
| `ERR_INVALID_REFERENCE` | `request` did not resolve to a live `Http.Request` — a ref slot on a `with:`-scoped resource is not an injection site. |
| the other eight | By the endpoint's status and its own error object — a rate limit is `ERR_MODEL_RATE_LIMITED` with `error.data.retryAfterSeconds`, a bad key `ERR_MODEL_ACCESS_DENIED`, an over-long prompt `ERR_MODEL_CONTEXT_TOO_LONG`, and so on. |

Every `Ai` operation holding this kind passes the codes on, so a route over an `Ai.Text` or an `Ai.AgentStream` names them in `catches:` exactly as a route over the model does:

```yaml
catches:
  - when: !cel "error.code == 'ERR_MODEL_CONTENT_UNSUPPORTED'"
    status: 422
    content:
      application/json:
        body: { unsupported: !cel "error.data.partType" }
  - status: 502
    content: { application/problem+json: {} }
```

A failed status carries the provider's explanation even on a streamed call: the body is read, under a bound, before the error is raised.

The request this kind is handed is asked for its body as text (as a stream on the streaming kind), never as parsed JSON, so a `success:` / `retryOn:` rule on that request sees `body` undecoded.

## Azure OpenAI / OpenAI-compatible gateways

Point the client at the endpoint — the controller appends `/chat/completions`. A server that requires no auth needs no `credential`:

```yaml
kind: OpenAI.Client
metadata: { name: localClient }
baseUrl: http://localhost:11434/v1        # Ollama, vLLM, LM Studio, …; no credential
---
kind: Http.Request
metadata: { name: localRequest }
client: !ref localClient
---
kind: OpenAI.ChatModel
metadata: { name: localLlama }
model: llama3.1
request: !ref localRequest
```

These endpoints serve `/chat/completions`; almost none serve `/v1/responses`, which is why this pair is the portable one and the [responses kinds](./responses-model.md) are reached for deliberately, when reasoning is what you need.

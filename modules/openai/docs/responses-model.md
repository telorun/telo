---
description: "OpenAI.ResponsesModel and OpenAI.ResponsesModelStream: the /v1/responses API, buffered and streaming. Reasoning that survives a tool loop, the input-item translation, the named-event stream, and when to prefer these over the completions kinds."
sidebar_label: OpenAI.ResponsesModel
---

# `OpenAI.ResponsesModel`

> Examples assume this module is imported under alias `OpenAI` and `ai` under `Ai`. Substitute your own aliases.

Two kinds over OpenAI's `POST /v1/responses` API: `OpenAI.ResponsesModel` implements `Ai.Model` (buffered) and `OpenAI.ResponsesModelStream` implements `Ai.ModelStream`. They are the siblings of [`OpenAI.ChatModel` / `OpenAI.ChatModelStream`](./chat-model.md), which speak `/chat/completions`.

## Which pair to use

**Use the responses kinds when you want reasoning, especially with tools.** `/chat/completions` refuses the combination outright:

```
400: Function tools with reasoning_effort are not supported for <model> in
/v1/chat/completions. To use function tools, use /v1/responses or set
reasoning_effort to 'none'.
```

An agent is nothing but tools, so on the completions kinds it runs with reasoning off. These kinds are how a reasoning model drives a tool loop.

**Use the completions kinds for everything else**, and for every OpenAI-*compatible* endpoint. Azure OpenAI, Ollama, vLLM, Groq and OpenRouter serve `/chat/completions`; almost none serve `/v1/responses`.

They are separate kinds rather than one kind with a dialect switch because they share a vendor and little else — `input` items against `messages`, `instructions` against a system role, flat tools against nested ones, an `output` array against `choices`, named events against `[DONE]`-terminated chunks. Under one kind, `reasoning` would be a field that is sometimes a hard 400.

## Declaring one

The account is an `OpenAI.Client` — an `Http.Client` preset with OpenAI's endpoint and a ten-minute timeout: it carries the base URL and the credential, so the key is declared once for every OpenAI kind in the app and the 401 re-acquire-and-retry is inherited rather than re-implemented.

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
kind: OpenAI.ResponsesModelStream
metadata: { name: model }
model: gpt-5-nano
request: !ref openaiRequest
reasoning: { effort: low }
```

Referenced from any `Ai.ModelStream` consumer:

```yaml
kind: Ai.AgentStream
metadata: { name: assistant }
model: !ref model
toolProviders:
  - provider: !ref tools
```

## Schema

Both kinds take the same fields.

| Field       | Type   | Required | Description |
| ----------- | ------ | -------- | ----------- |
| `model`     | string | yes      | Model identifier (`gpt-5-nano`, `gpt-5.2`, …). |
| `request`   | ref    | yes      | The `Http.Request` every call goes through. Its client carries the base URL and the credential. |
| `reasoning` | object | no       | `effort` (`minimal` \| `low` \| `medium` \| `high`) and `summary` (`auto` \| `concise` \| `detailed`). |
| `options`   | object | no       | camelCase request params, normalized to snake_case and merged into the body. Merged beneath the caller's options; downstream wins. The bag is open, so an unknown name is refused by the endpoint rather than caught here — the token cap is `maxOutputTokens` here and `maxTokens` on the chat kinds. |

`model`, `reasoning` and `options` are `x-telo-eval: compile`, so they resolve at load time from `variables.*` / `secrets.*`.

## Reasoning across a tool loop

Reasoning comes back **encrypted** and is replayed on later requests. That is what lets a model keep its chain of thought across the turns of a tool loop, and it is handled for you: the provider reports it as the contract's `providerState`, `Ai.Agent` / `Ai.AgentStream` carry it to the next turn, and the provider replays it.

The state holds **every turn of the run** that reasoned, not only the newest: each turn's output items in their order, a message with its `phase`, and a `function_call` without its arguments, which the assistant message holds. So the `input` of each request begins with the `input` of the one before, which is what the endpoint's own cache reads; a cache hit is not guaranteed.

The state is **tagged with the dialect, the model and the declaring resource**. The
resource is part of it because a model id alone is not identity: two resources can name
the same model over different accounts — a direct endpoint and a gateway — and an opaque
item minted by one is refused by the other. A transcript legitimately moves between models — a variable changed between deployments, an app declaring both pairs — and an item minted elsewhere is meaningless here, so a state whose tag does not match is dropped. The cost is that reasoning; replaying a foreign item is a 400.

Nothing needs to be asked for: the encrypted reasoning arrives under default settings, with no `include` and no `store` flag.

`reasoning.summary` additionally asks for a readable précis of the thinking. That is what produces `reasoning-delta` parts on the streaming kind and `reasoning` content parts on the buffered one; without it, the reasoning is only ever replayed, never shown.

## What the endpoint receives

The translation from the provider-neutral contract:

| Contract | `/v1/responses` |
| -------- | --------------- |
| a `system` message | hoisted into `instructions` (several are joined) |
| a `user` message | `{role: user, content: [{type: input_text, …}, {type: input_image, …}, {type: input_file, …}]}` |
| an `assistant` message's text | `{role: assistant, content: [{type: output_text, …}]}` |
| an `assistant` message's `toolCalls` | one `{type: function_call, call_id, name, arguments}` item each |
| a `tool` message | `{type: function_call_output, call_id, output}` — `call_id` is its `toolCallId`; one with none, or an empty one, is refused before anything is sent — by the `Ai.Model` contract (`ERR_INPUT_INVALID`) when dispatched, and as `ERR_MODEL_REQUEST_REJECTED` naming its index in `messages` for a caller that bypasses it |
| `tools` | flat — `{type: function, name, description, parameters}` |
| `toolChoice` | `tool_choice` (`auto` \| `none`), sent only beside `tools`; `none` keeps the tools declared and forbids a new call |
| `responseFormat` | `text.format`, and the VALUE is reshaped too — see below |
| `providerState` | each carried turn's items, in place of the assistant message it is |

Two details are load-bearing:

- **A tool call carries `call_id` AND `id`, and they are different values.** The contract's `ToolCall.id` is the `call_id` — the value a `function_call_output` answers. Keying on the item's own `id` produces a request the endpoint accepts and answers wrongly.
- **A carried turn stands where it happened.** The endpoint requires a reasoning item to precede what it reasoned its way to, and the contract hands state over out-of-band, so each turn is found again: by its call ids, or by its text where it made none (turns that read alike in the order they happened). Its items replace what would be rebuilt from that message, each `function_call` given the message's arguments — `{}` for a call with `argumentsError`. A turn the conversation no longer holds is ignored and dropped from the state.

**`responseFormat` differs in shape, not only in key.** The contract value is `{ name?, description?, schema }` (an `Ai.ResponseFormat`). It is sent flat — `text.format: {type: json_schema, name, description?, schema, strict?}` — and nested on the chat kinds (`{type, json_schema: {name, schema, strict?}}`); each API refuses the other's form (`Missing required parameter: 'text.format.name'` one way, `'response_format.json_schema'` the other), so each kind builds its own from the one value and swapping providers under `Ai.Model` does not turn into a 400. `name` defaults to `response`; `strict` is set only for a schema its strict mode accepts (closed objects listing every property as required).

### Content parts

[Content parts](https://hub.telo.run/module/oci/ghcr.io/telorun/ai/) in a message are carried as follows.

Declare what the model takes with [`accepts`](https://hub.telo.run/module/oci/ghcr.io/telorun/ai/); with none it takes text only, and a part outside it is refused before anything is sent. This kind narrows it to what the responses API can carry at all: images of any `image/…` type and files of any media type (audio and video have no input shape here), so an entry outside that is a `SCHEMA_VIOLATION` under `telo check`.

```yaml
kind: OpenAI.ResponsesModel
metadata: { name: vision }
model: gpt-4o
request: !ref openaiRequest
accepts:
  - { type: image, mediaTypes: [image/png, image/jpeg, image/webp], maxBytes: 20971520 }
  - { type: file, mediaTypes: [application/pdf], maxBytes: 33554432 }
```

The endpoint decides which media types it really reads: `accepts` states what *you* declare and the provider enforces. Beyond `accepts`, these stay call-time rules of the dialect:

- an image goes by bytes (a `data:` URL) or by an `http:` / `https:` `uri`, sent as written;
- a file goes by bytes under its `name`, sent as its filename, and a file with no `name` is refused; a file by `http:` / `https:` `uri` goes as written and needs none;
- any other `uri` scheme (`file:`, `s3:`, …) is refused with `error.data.scheme` set;
- a part a model produces (`reasoning`, `citation`, `refusal`, `tool-call`) sent as input is refused.

The model publishes its list as `resources.<name>.accepts`.

`ERR_MODEL_CONTENT_UNSUPPORTED` is raised while the request is built — by the call itself, on the streaming kind too, and before anything is sent. Its message names the part type, its media type and what the endpoint takes instead; `error.data.partType` is the refused part's `type`, `error.data.mediaType` its media type when it has one, and `error.data.scheme` the `uri`'s scheme when the scheme is the reason. A `uri` is passed to the endpoint exactly as written and never fetched here: the endpoint must be able to reach it. A part that is *malformed* never gets this far — its shape is [`Ai.ContentPart`'s](https://hub.telo.run/module/oci/ghcr.io/telorun/ai/), refused by the contract (`ERR_INPUT_INVALID`).

On this API's wire an image is `{type: input_image, image_url}` — the part's `uri`, or a `data:<mediaType>;base64,…` URL built from its bytes — and a file is `{type: input_file, filename, file_data}` by bytes (`filename` the part's `name`, `file_data` the same `data:` URL form) or `{type: input_file, file_url}` by reference.

A file by bytes with no `name` is refused with `error.data.partType: file` and no `scheme`. Which types the endpoint reads is its to say, and its refusal is the code its status and error name (usually `ERR_MODEL_REQUEST_REJECTED`).

Media in a **tool result** rides the tool result itself. A tool that answered with a string, or with parts holding no media, is sent as a `function_call_output` whose `output` is a string. A tool that answered with media is sent with `output` as an array, in the tool's own part order: its text, image and file parts, each translated exactly as a user message's would be — so the same encoding applies, and so does every refusal above (audio, video, a `uri` scheme the endpoint cannot reach, a file by bytes with no `name`). Nothing is added: no placeholder text, and no `user` message after the outputs. The [chat kinds](./chat-model.md#multimodal-content) differ here, since their tool message is text only.

## What comes back

The buffered kind reads the `output` array: `message` items become `text` (and `refusal`) content parts, `function_call` items become `toolCalls`, and a turn holding a `reasoning` item, a message with a `phase` or an item of another type is kept in `providerState` — plus a `reasoning` content part when a summary was asked for. A call whose arguments cannot be read carries `argumentsError` in place of `arguments` and fails nothing.

The endpoint reports no `finish_reason`. It reports a run status, so — the first row that holds, which makes a cut-off reply say so even when it holds calls:

| Observed | `finishReason` |
| -------- | -------------- |
| `incomplete_details.reason: max_output_tokens` | `length` |
| `incomplete_details.reason: content_filter` | `content-filter` |
| the turn asked for tools | `tool-calls` |
| `status: completed` | `stop` |
| anything else | `other` |

A run the endpoint answered `200` for and then reported as **failed** does not get a
finish reason at all — it raises the failure its `error` names (`ERR_MODEL_UNAVAILABLE`
when it names none), carrying the endpoint's own message. `Ai.FinishReason` has no `error` member, deliberately: a failure rejects, and a
reason code saying "the answer failed" competes with the mechanism that already reports
failure. Both halves behave the same way here.

Usage is renamed off `input_tokens` / `output_tokens` / `total_tokens`, and carries `cachedPromptTokens` (from `input_tokens_details.cached_tokens`) and `reasoningTokens` (from `output_tokens_details.reasoning_tokens`) when the endpoint reports them — absent otherwise, which is not zero. Each is a share of the count it belongs to. The endpoint caches a repeated prefix on its own: a part's `cacheBreakpoint` is dropped before the request is built, and no cache-write count is reported.

## The stream

Named events, not positional deltas, and no `[DONE]` sentinel:

| Event | Part |
| ----- | ---- |
| `response.output_text.delta` | `{type: text-delta, delta}` |
| `response.reasoning_summary_text.delta` | `{type: reasoning-delta, delta}` |
| `response.output_item.added` (a `function_call`) | nothing — it announces the call, and is where its `call_id` and name are learned |
| `response.function_call_arguments.delta` | `{type: tool-call-delta, toolCallId, toolName, delta}` |
| `response.output_item.done` (a `function_call`) | `{type: tool-call, toolCall}` |
| `response.output_item.done` (any item) | kept for the turn's state, emitted once as `{type: provider-state, providerState}` |
| `response.completed` / `.incomplete` | `{type: finish, usage, finishReason}` |

Lifecycle frames (`response.created`, `.in_progress`, `.content_part.*`, the `.done` twin of every delta) carry nothing the contract reports and are passed over — the vocabulary grows, and an unknown frame is not an error.

**A tool call's arguments arrive as they are written.** An argument delta names only its output *item* (`item_id`), not the call, so each is reported under the `call_id` the item's `added` event announced — the same value its `tool-call` part carries as `toolCall.id` and a later `function_call_output` answers. A call's `delta`s join to its argument JSON. Deltas for an item whose `call_id` or name is not yet known are held and released as one once it is, at the latest immediately before the `tool-call`; a call the endpoint never names — no `call_id` and no item id — gets a generated `call_<uuid>`, on its deltas and the call alike.

**A call the reply was cut off inside** never gets its `done` event. It is reported when the stream ends, from the arguments written so far, with `argumentsError` where they do not parse. A turn whose text was not all finished as `message` items is not carried.

**A turn that calls a tool may emit no text delta at all**, so a consumer must not wait for text to know a turn is under way.

**A stream fails by rejecting.** `finish` is the only terminator; a mid-stream `error` or `response.failed` frame raises the failure its error names — `ERR_MODEL_RATE_LIMITED` for `rate_limit_exceeded`, `ERR_MODEL_UNAVAILABLE` when it names nothing known — carrying the provider's own words. Parts already emitted still reach the consumer. Rejecting is what makes the failure reachable from a manifest — a `catch:` can name it, which a data part never could.

## Errors

This kind raises only the failures [`Ai.Model` declares](https://hub.telo.run/module/oci/ghcr.io/telorun/ai/) — the thirteen codes every provider raises — and restates the whole list in its `throws:`. How a status, the endpoint's own error object, a transport failure or an unreadable answer becomes one of them is the same for all four language kinds: [Errors](../README.md#errors).

| Code | On this API |
| ---- | ---- |
| `ERR_MODEL_CONTENT_UNSUPPORTED` | A well-formed content part this API cannot carry — see [the table above](#content-parts). Raised by the call, before any request; `error.data` is `{ partType, scheme?, mediaType? }`. |
| `ERR_MODEL_TOOL_ARGUMENTS_INVALID` | Not raised for a call the answer holds, which carries `argumentsError` instead. |
| `ERR_MODEL_REQUEST_REJECTED` | Beside the endpoint's own refusals: the request could not be built (`cause` holds the original). |
| `ERR_MODEL_RESPONSE_INVALID` | A 2xx body that is not a JSON object or carries no `output` list; on the streaming kind, a malformed or oversized frame, a body that breaks mid-stream, or a stream that ends with no terminal event — an interrupted answer is reported as interrupted rather than as a clean stop. On both: a member of the answer or of a frame has the wrong shape (`output`, an item's `content` or `summary`, a frame's `item` or `response`), or it could not be read for any other reason (`cause` holds the original). |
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

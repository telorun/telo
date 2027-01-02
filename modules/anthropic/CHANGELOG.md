# Changelog

## 0.22.0 - 2027-01-02
### Added
* A broken tool call no longer fails the answer, and a tool loop replays the thinking of every turn, so the growing conversation is read from the prompt cache.
  - Breaking: a call whose arguments cannot be read carries `argumentsError` in place of `arguments` and is no longer raised as `ERR_MODEL_TOOL_ARGUMENTS_INVALID`; check it before reading `arguments`.
  - `providerState` holds every turn that had thinking, not only the newest, and leaves out the calls' inputs.
  - Breaking: this version needs the telo release it ships with; upgrade telo before upgrading the module.

## 0.20.0 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.19.0 - 2026-12-26
### Added
* `ERR_MODEL_UNREACHABLE` also reports a lost connection (`ERR_NETWORK_CONNECTION_LOST`), and model calls state `idempotent: true`, so they stay retryable after any failure.

## 0.17.0 - 2026-12-21
### Added
* Anthropic models take an Http.Proxy and Http.Tls through their http-client.
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.15.0 - 2026-12-13
### Added
* Re-export the ai module's operations and shapes (Text, TextStream, Agent, AgentStream, Buffered, Tools, StructuredOutput, Message, ContentPart, AcceptedContent and more) under this module's alias, so an application calling a Claude model imports this module alone. The provider's own ceiling shape is renamed AnthropicAcceptedContent, so that AcceptedContent under this alias is ai's shape; a manifest naming Anthropic.AcceptedContent for the provider ceiling now writes Anthropic.AnthropicAcceptedContent.

## 0.14.0 - 2026-12-07
### Added
* A request failing with ERR_NETWORK_TIMEOUT is ERR_MODEL_TIMEOUT and one failing with ERR_NETWORK_UNREACHABLE is ERR_MODEL_UNREACHABLE, following Http.Request's network failure codes, which replace the bare TIMEOUT, CONNECTION_REFUSED, DNS_RESOLUTION_FAILED and SSL_ERROR. A client's reading carries maxRedirects instead of followRedirects.
* `Anthropic.MessagesModel` and `Anthropic.MessagesModelStream` accept `responseFormat` and send it as `output_config.format` (`type: json_schema`) with every object closed and the constraints the endpoint cannot enforce removed, instead of refusing it with `ERR_MODEL_REQUEST_REJECTED`. A schema typing an object's additional properties (a map) is refused before sending as `ERR_MODEL_REQUEST_REJECTED` naming its path, since closing it would return it empty.

## 0.10.0 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.9.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.9.0 - 2026-11-06
### Added
* The Messages model kinds declare `accepts`, narrowed to JPEG, PNG, GIF and WebP images and PDF and plain-text files, and refuse a part outside it (wrong type, media type not listed, bytes over `maxBytes`, tool-result media included) with `ERR_MODEL_CONTENT_UNSUPPORTED` before anything is sent; each publishes it as `resources.<name>.accepts`. Breaking for an application that sends images or files without declaring `accepts`: a model with none takes text only.

## 0.7.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.4.0 - 2026-10-23
### Fixed
* `Anthropic.MessagesModel` and `Anthropic.MessagesModelStream` refuse a `tool` message with no `toolCallId`, or an empty one, before anything is sent — by the `Ai.Model` contract (`ERR_INPUT_INVALID`) when dispatched, and as `ERR_MODEL_REQUEST_REJECTED` naming its index in `messages` for a caller that bypasses it — instead of sending an empty `tool_use_id`.

## 0.3.0 - 2026-10-23
### Added
* Anthropic.Client: an Http.Client preset with Anthropic's endpoint as the default baseUrl, a ten-minute timeout and a required credential, so a long answer is no longer cut off by the HTTP client's 10-second default.

## 0.2.0 - 2026-10-10
### Added
* New kind `Anthropic.MessagesModelStream`, an `Ai.ModelStream` over the Messages API's event stream, with the configuration, request translation and thirteen failure codes of `Anthropic.MessagesModel`. Parts arrive in contract order: `text-delta` and `reasoning-delta` as they are written, `tool-call-delta` fragments under the call's own id and name from the first one, the whole `tool-call`, one `provider-state` when the answer holds thinking to carry, then one `finish` with usage and the finish reason. The request is sent when the stream is first read, so a stream nobody reads contacts nothing and a consumer that stops reading cancels the transport. What the request alone decides — an unsupported content part, a `responseFormat`, a structural option — rejects the call before anything is sent; everything the endpoint does rejects the iteration: a refused status by status and error type, an `error` event by its type, and a frame that is not a JSON object, a line or frame over 1 MiB, a body that breaks, or a stream ending with neither a stop reason nor `message_stop`, as `ERR_MODEL_RESPONSE_INVALID`. The answer is complete on the `message_delta` carrying its stop reason or on `message_stop`; a block still open then is closed, a tool call only when its arguments are whole JSON. In both kinds a tool call carries the endpoint's id, and one the endpoint returned with no id gets a minted `call_<uuid>`, which is also the id in the carried `providerState`; no call leaves either kind with an empty id. The module imports `sse-codec`, whose frame reader the stream kind reads through.
* New module. `Anthropic.MessagesModel` is an `Ai.Model` over Anthropic's Messages API, called through an injected `Http.Request` whose client carries the base URL and the `x-api-key` credential — no vendor SDK and no key on the kind. Configuration is closed: `model`, `request`, `maxTokens` (required; the API has no default), `cacheLifetime` (`5m` default, or `1h`), `betas` (sent as `anthropic-beta`) and `options` (camelCase request parameters, which may not name `model`, `messages`, `system`, `tools`, `toolChoice` or `stream`, nor — on the resource — `maxTokens`, which a call's own options may still override). The controller sends `anthropic-version: 2023-06-01`. Every system message is hoisted in order; images go by bytes or http(s) URL (JPEG, PNG, GIF, WebP), PDF files by bytes or http(s) URL and plain-text files by bytes, and anything else is refused before the request as `ERR_MODEL_CONTENT_UNSUPPORTED`; consecutive tool messages are one user turn; `toolChoice: none` is sent with the tools still declared. A content part's `cacheBreakpoint` becomes a cache breakpoint at the configured lifetime — the last four in a request are honoured and earlier ones dropped — and usage reports `cachedPromptTokens` and `cacheWritePromptTokens`, with `promptTokens` the whole prompt. Thinking is returned as `reasoning` parts and carried through a tool loop as `providerState`. The kind restates the thirteen failure codes `Ai.Model` declares and raises nothing else, classifying by HTTP status and the API's error type. A call carrying `responseFormat`, or a structural key in its `options`, is `ERR_MODEL_REQUEST_REJECTED`. Requires telo >=0.114.0.
